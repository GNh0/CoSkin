namespace CoSkin;

/// <summary>Bounded, ordered temporary transfers. Tokens never resolve arbitrary paths.</summary>
internal sealed class TransferStore : IDisposable
{
    internal const int ChunkBytes = 24 * 1024;
    internal const int LargeChunkBytes = 256 * 1024;
    private const long BudgetBytes = 1536L * 1024 * 1024;
    internal const int MaxOwnerTombstones = 4096;
    private static readonly TimeSpan TransferLifetime = TimeSpan.FromMinutes(2);
    private readonly string root;
    private readonly Dictionary<string, Upload> uploads = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTime> canceledOwners = new(StringComparer.Ordinal);
    private readonly TimeProvider time;
    private readonly object sync = new();
    private long reserved;
    private sealed record Upload(string Path, long Length, int ChunkSize, FileStream Stream, string? Owner)
    {
        internal DateTime Touched { get; set; } = DateTime.UtcNow;
    }

    internal TransferStore(string parent, TimeProvider? time = null)
    {
        this.time = time ?? TimeProvider.System;
        var full = Path.GetFullPath(parent);
        root = Path.Combine(full, "transfers-" + Guid.NewGuid().ToString("N"));
        SweepAbandoned(full, this.time.GetUtcNow().UtcDateTime);
        Directory.CreateDirectory(root);
    }

    /// <summary>Removes transfer folders left by instances that ended without disposing.
    /// Live instances keep their files open, so a folder still in use fails to delete and stays.</summary>
    internal static int SweepAbandoned(string parent, DateTime nowUtc)
    {
        var removed = 0;
        string[] candidates;
        try { candidates = Directory.GetDirectories(parent, "transfers-*"); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return 0; }
        foreach (var directory in candidates)
        {
            try
            {
                var name = Path.GetFileName(directory);
                if (name.Length != "transfers-".Length + 32 || !Guid.TryParseExact(name["transfers-".Length..], "N", out _)) continue;
                var info = new DirectoryInfo(directory);
                if (info.Attributes.HasFlag(FileAttributes.ReparsePoint) || nowUtc - info.LastWriteTimeUtc < TimeSpan.FromDays(1)) continue;
                info.Delete(recursive: true);
                removed++;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return removed;
    }

    internal string Begin(long length, int chunkBytes = ChunkBytes, string? owner = null)
    {
        owner = NormalizeOwner(owner);
        lock (sync)
        {
            Expire();
            if (owner is not null && canceledOwners.ContainsKey(owner))
                throw new InvalidDataException("이 창의 전송 요청은 취소되었습니다.");
            if (length < 1 || length > ProtocolLimits.TransferBytes || uploads.Count >= 8 || reserved + length > BudgetBytes || chunkBytes is not (ChunkBytes or LargeChunkBytes))
                throw new InvalidDataException("전송 크기 또는 동시 전송 제한을 초과했습니다.");
            var token = Guid.NewGuid().ToString("N");
            var path = Path.Combine(root, token);
            Directory.CreateDirectory(root);
            uploads.Add(token, new Upload(path, length, chunkBytes,
                new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None), owner) { Touched = UtcNow });
            reserved += length;
            return token;
        }
    }

    internal void Append(string token, long offset, ReadOnlySpan<byte> bytes)
    {
        lock (sync)
        {
            var upload = Find(token);
            if (bytes.Length < 1 || bytes.Length > upload.ChunkSize || offset != upload.Stream.Length || offset + bytes.Length > upload.Length)
                throw new InvalidDataException("전송 조각의 순서 또는 크기가 올바르지 않습니다.");
            upload.Stream.Write(bytes);
            upload.Touched = UtcNow;
        }
    }

    internal byte[] Consume(string token, long maxBytes = Package.MaxPackage)
    {
        lock (sync)
        {
            var upload = Find(token);
            // Check the reserved length before flushing or allocating a whole-file array.
            if (upload.Length > maxBytes)
            {
                Remove(token, upload);
                throw new InvalidDataException("전송 파일이 이 작업의 크기 제한을 초과했습니다.");
            }
            if (upload.Stream.Length != upload.Length)
                throw new InvalidDataException("전송이 아직 완료되지 않았습니다.");
            upload.Stream.Flush();
            upload.Stream.Dispose();
            try
            {
                return File.ReadAllBytes(upload.Path);
            }
            finally { Remove(token, upload); }
        }
    }

    /// <summary>Like <see cref="Consume"/>, but hands over the completed file as a read-only
    /// stream instead of a whole-file array. The file is deleted when the stream closes.</summary>
    internal FileStream ConsumeStream(string token, long maxBytes = Package.MaxPackage)
    {
        lock (sync)
        {
            var upload = Find(token);
            if (upload.Length > maxBytes)
            {
                Remove(token, upload);
                throw new InvalidDataException("전송 파일이 이 작업의 크기 제한을 초과했습니다.");
            }
            if (upload.Stream.Length != upload.Length)
                throw new InvalidDataException("전송이 아직 완료되지 않았습니다.");
            upload.Stream.Flush();
            upload.Stream.Dispose();
            try
            {
                return new FileStream(upload.Path, FileMode.Open, FileAccess.Read, FileShare.Delete, 64 * 1024, FileOptions.DeleteOnClose | FileOptions.SequentialScan);
            }
            catch { Remove(token, upload); throw; }
            finally
            {
                // The open handle owns the file now; only the slot and reservation are released.
                if (uploads.Remove(token)) reserved -= upload.Length;
            }
        }
    }

    /// <summary>An unnamed scratch file in this store's folder, deleted when closed.</summary>
    internal FileStream CreateScratch()
    {
        Directory.CreateDirectory(root);
        return new FileStream(Path.Combine(root, Guid.NewGuid().ToString("N") + ".scratch"), FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1024 * 1024, FileOptions.DeleteOnClose);
    }

    /// <summary>Stages content produced by <paramref name="write"/> straight into the transfer
    /// file, for output whose length is only known once written (an exported package).
    /// The limits of <see cref="Begin"/> apply to the written length.</summary>
    internal string StageWritten(Action<FileStream> write, int chunkBytes = ChunkBytes, string? owner = null)
    {
        owner = NormalizeOwner(owner);
        if (chunkBytes is not (ChunkBytes or LargeChunkBytes))
            throw new InvalidDataException("전송 크기 또는 동시 전송 제한을 초과했습니다.");
        lock (sync)
        {
            Expire();
            if (owner is not null && canceledOwners.ContainsKey(owner))
                throw new InvalidDataException("이 창의 전송 요청은 취소되었습니다.");
        }
        var token = Guid.NewGuid().ToString("N");
        var path = Path.Combine(root, token);
        Directory.CreateDirectory(root);
        var stream = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1024 * 1024);
        try
        {
            write(stream);
            stream.Flush();
            var length = stream.Length;
            lock (sync)
            {
                Expire();
                if (owner is not null && canceledOwners.ContainsKey(owner))
                    throw new InvalidDataException("이 창의 전송 요청은 취소되었습니다.");
                if (length < 1 || length > ProtocolLimits.TransferBytes || uploads.Count >= 8 || reserved + length > BudgetBytes)
                    throw new InvalidDataException("전송 크기 또는 동시 전송 제한을 초과했습니다.");
                uploads.Add(token, new Upload(path, length, chunkBytes, stream, owner) { Touched = UtcNow });
                reserved += length;
                return token;
            }
        }
        catch
        {
            stream.Dispose();
            try { File.Delete(path); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
            throw;
        }
    }

    internal string Stage(ReadOnlySpan<byte> bytes, int chunkBytes = ChunkBytes, string? owner = null)
    {
        var token = Begin(bytes.Length, chunkBytes, owner);
        try
        {
            for (var offset = 0; offset < bytes.Length; offset += chunkBytes)
                Append(token, offset, bytes.Slice(offset, Math.Min(chunkBytes, bytes.Length - offset)));
            lock (sync) { _ = Find(token); return token; }
        }
        catch { Cancel(token); throw; }
    }

    internal string StageAsset(Stream source, string expectedHash, int chunkBytes = ChunkBytes, string? owner = null) =>
        StageStream(source, chunkBytes, owner, expectedHash);

    /// <summary>Copies a seekable stream into a new transfer without a whole-content array.
    /// With <paramref name="expectedHash"/>, a SHA-256 mismatch cancels the transfer.</summary>
    internal string StageStream(Stream source, int chunkBytes = ChunkBytes, string? owner = null, string? expectedHash = null)
    {
        if (!source.CanRead || !source.CanSeek || source.Position != 0)
            throw new InvalidDataException("자산 전송 스트림 오류");
        var token = Begin(source.Length, chunkBytes, owner);
        try
        {
            using var hash = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);
            var buffer = new byte[chunkBytes];
            long offset = 0;
            while (offset < source.Length)
            {
                var count = source.Read(buffer, 0, (int)Math.Min(buffer.Length, source.Length - offset));
                if (count == 0) throw new EndOfStreamException();
                if (expectedHash is not null) hash.AppendData(buffer, 0, count);
                Append(token, offset, buffer.AsSpan(0, count));
                offset += count;
            }
            if (expectedHash is not null && Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant() != expectedHash)
                throw new InvalidDataException("내부 자산이 손상되었습니다.");
            lock (sync) { _ = Find(token); return token; }
        }
        catch { Cancel(token); throw; }
    }

    internal byte[] Read(string token, long offset)
    {
        lock (sync)
        {
            var upload = Find(token);
            if (upload.Stream.Length != upload.Length || offset < 0 || offset >= upload.Length)
                throw new InvalidDataException("다운로드 조각 위치가 올바르지 않습니다.");
            var bytes = new byte[(int)Math.Min(upload.ChunkSize, upload.Length - offset)];
            upload.Stream.Position = offset;
            upload.Stream.ReadExactly(bytes);
            upload.Touched = UtcNow;
            return bytes;
        }
    }

    internal void Cancel(string token)
    {
        lock (sync)
            if (uploads.TryGetValue(token, out var upload))
                Remove(token, upload);
    }

    internal int CancelOwner(string owner)
    {
        owner = NormalizeOwner(owner) ?? throw new InvalidDataException("전송 창의 식별자가 올바르지 않습니다.");
        lock (sync)
        {
            Expire();
            if (!canceledOwners.ContainsKey(owner) && canceledOwners.Count >= MaxOwnerTombstones)
                throw new InvalidDataException("취소된 전송 창의 보관 한도를 초과했습니다.");
            // Seal first: late Begin/Stage calls must not recreate a disposed controller's transfers.
            canceledOwners[owner] = UtcNow + TransferLifetime;
            var canceled = uploads.Where(entry => entry.Value.Owner == owner).ToArray();
            foreach (var entry in canceled)
                Remove(entry.Key, entry.Value);
            return canceled.Length;
        }
    }

    internal bool IsOwnerCanceled(string? owner)
    {
        owner = NormalizeOwner(owner);
        if (owner is null) return false;
        lock (sync)
        {
            Expire();
            return canceledOwners.ContainsKey(owner);
        }
    }

    private DateTime UtcNow => time.GetUtcNow().UtcDateTime;

    private static string? NormalizeOwner(string? owner)
    {
        if (owner is null) return null;
        if (owner.Length != 32 || owner.Any(value => value is not (>= '0' and <= '9' or >= 'a' and <= 'f' or >= 'A' and <= 'F')))
            throw new InvalidDataException("전송 창의 식별자가 올바르지 않습니다.");
        return owner.ToLowerInvariant();
    }

    private Upload Find(string token)
    {
        Expire();
        return uploads.TryGetValue(token, out var value) ? value : throw new InvalidDataException("전송이 만료되었거나 취소되었습니다.");
    }
    private void Expire()
    {
        var now = UtcNow;
        foreach (var entry in canceledOwners.Where(entry => now >= entry.Value).ToArray())
            canceledOwners.Remove(entry.Key);
        foreach (var entry in uploads.Where(entry => now - entry.Value.Touched > TransferLifetime).ToArray())
            Remove(entry.Key, entry.Value);
    }
    private void Remove(string token, Upload upload)
    {
        // Release the reservation first: a file that cannot be deleted must not
        // keep its budget and slot forever and wedge every later transfer.
        uploads.Remove(token);
        reserved -= upload.Length;
        upload.Stream.Dispose();
        try { File.Delete(upload.Path); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
    }
    public void Dispose()
    {
        lock (sync)
        {
            foreach (var entry in uploads.ToArray())
                Remove(entry.Key, entry.Value);
            canceledOwners.Clear();
            try { Directory.Delete(root, recursive: true); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
        }
    }
}
