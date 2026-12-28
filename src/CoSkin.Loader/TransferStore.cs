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
    private sealed record Upload(string Path, long Length, int ChunkSize, FileStream Stream, string? Owner, bool Borrowed = false)
    {
        internal DateTime Touched { get; set; } = DateTime.UtcNow;
    }

    internal TransferStore(string parent, TimeProvider? time = null)
    {
        this.time = time ?? TimeProvider.System;
        var full = Path.GetFullPath(parent);
        // Transfers live in a folder of CoSkin's own inside the shared temp folder.
        // Each instance holds a claim file beside its folder while it runs; see SweepAbandoned.
        root = Path.Combine(full, OwnedFolder, "transfers-" + Guid.NewGuid().ToString("N"));
        SweepAbandoned(full, this.time.GetUtcNow().UtcDateTime);
        Directory.CreateDirectory(Path.GetDirectoryName(root)!);
        claim = new FileStream(root + ClaimSuffix, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
        Directory.CreateDirectory(root);
    }

    internal const string OwnedFolder = "CoSkin.Transfers";
    internal const string ClaimSuffix = ".lock";
    private readonly FileStream claim;
    private static readonly System.Text.RegularExpressions.Regex LegacyFile = new("^[0-9a-f]{32}(\\.scratch)?$", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>
    /// Removes transfer folders left by instances that ended without disposing.
    /// In CoSkin's own folder an instance folder goes only when its claim file is
    /// there and no running instance holds it. A "transfers-*" folder an older
    /// CoSkin left directly in the shared temp folder goes only when it is a day
    /// old and holds nothing but files named the way CoSkin named them, none of
    /// them open; anything else of that name belongs to someone else and stays.
    /// </summary>
    internal static int SweepAbandoned(string parent, DateTime nowUtc)
    {
        var removed = 0;
        var owned = Path.Combine(parent, OwnedFolder);
        foreach (var directory in Candidates(owned))
            try
            {
                var claimPath = directory.FullName + ClaimSuffix;
                if (!File.Exists(claimPath))
                {
                    // Never claimed: treat it like a folder an older CoSkin left.
                    if (SweepLegacy(directory, nowUtc)) removed++;
                    continue;
                }
                FileStream held;
                try { held = new FileStream(claimPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None); }
                catch (IOException) { continue; } // A running instance holds it.
                using (held) directory.Delete(recursive: true);
                File.Delete(claimPath);
                removed++;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
        foreach (var directory in Candidates(parent))
            try { if (SweepLegacy(directory, nowUtc)) removed++; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
        return removed;
    }

    private static IEnumerable<DirectoryInfo> Candidates(string parent)
    {
        string[] candidates;
        try
        {
            if (!Directory.Exists(parent)) return [];
            AtomicFile.RejectLinks(parent, "link");
            candidates = Directory.GetDirectories(parent, "transfers-*");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException) { return []; }
        return candidates.Select(path => new DirectoryInfo(path)).Where(info =>
            info.Name.Length == "transfers-".Length + 32 && Guid.TryParseExact(info.Name["transfers-".Length..], "N", out _) &&
            !info.Attributes.HasFlag(FileAttributes.ReparsePoint));
    }

    private static bool SweepLegacy(DirectoryInfo directory, DateTime nowUtc)
    {
        if (nowUtc - directory.LastWriteTimeUtc < TimeSpan.FromDays(1)) return false;
        if (directory.EnumerateDirectories().Any()) return false;
        var files = directory.GetFiles();
        if (files.Any(file => !LegacyFile.IsMatch(file.Name) || file.Attributes.HasFlag(FileAttributes.ReparsePoint))) return false;
        // A file still open belongs to a live instance: leave the whole folder.
        foreach (var file in files)
            try { using (new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.None)) { } }
            catch (IOException) { return false; }
        foreach (var file in files) file.Delete();
        directory.Delete(recursive: false);
        return true;
    }

    internal string Begin(long length, int chunkBytes = ChunkBytes, string? owner = null)
    {
        owner = NormalizeOwner(owner);
        lock (sync)
        {
            Expire();
            if (owner is not null && canceledOwners.ContainsKey(owner))
                throw Invalid("이 창의 전송 요청은 취소되었습니다.");
            if (length < 1 || length > ProtocolLimits.TransferBytes || uploads.Count + writing >= MaxTransfers || reserved + length > BudgetBytes || chunkBytes is not (ChunkBytes or LargeChunkBytes))
                throw Invalid("전송 크기 또는 동시 전송 제한을 초과했습니다.");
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
                throw Invalid("전송 조각의 순서 또는 크기가 올바르지 않습니다.");
            upload.Stream.Write(bytes);
            upload.Touched = UtcNow;
        }
    }

    private Upload Completed(string token, long limit)
    {
        var upload = Find(token);
        if (upload.Length > limit)
        {
            Remove(token, upload);
            throw Invalid("전송 파일이 이 작업의 크기 제한을 초과했습니다.");
        }
        if (upload.Stream.Length != upload.Length)
            throw Invalid("전송이 아직 완료되지 않았습니다.");
        return upload;
    }

    internal byte[] Consume(string token, long maxBytes = Package.MaxPackage)
    {
        lock (sync)
        {
            var upload = Completed(token, maxBytes);
            try
            {
                upload.Stream.Position = 0;
                var bytes = new byte[upload.Length];
                upload.Stream.ReadExactly(bytes);
                return bytes;
            }
            finally { Remove(token, upload); }
        }
    }

    /// <summary>Like <see cref="Consume"/>, but hands over the completed file as a read-only
    /// stream instead of a whole-file array. The file is deleted when the stream closes, and
    /// only then is its budget returned: the file keeps occupying the disk until that point.</summary>
    internal FileStream ConsumeStream(string token, long maxBytes = Package.MaxPackage, bool media = false)
    {
        lock (sync)
        {
            var upload = Completed(token, maxBytes);
            try
            {
                upload.Stream.Dispose();
                for (int attempt = 0; ; attempt++)
                    try
                    {
                        // Arm the release only after a successful open. A failed
                        // FileStream constructor can still run its finalizer.
                        var stream = new ConsumedStream(upload.Path, media) { OnClose = () => Release(upload.Length) };
                        uploads.Remove(token);
                        return stream;
                    }
                    catch (IOException e) when ((e.HResult & 65535) == 32 && attempt < 2)
                    {
                        Thread.Sleep(12 << attempt);
                    }
            }
            catch { Remove(token, upload); throw; }
        }
    }

    /// <summary>This store's own folder (transfers and scratch files).</summary>
    internal string Folder => root;

    /// <summary>Bytes currently reserved against the transfer budget.</summary>
    internal long ReservedBytes
    {
        get { lock (sync) return reserved; }
    }

    private void Release(long bytes)
    {
        lock (sync) reserved -= bytes;
    }

    // Returns its reservation once, when the read handle (and so the file) is closed.
    private sealed class ConsumedStream(string path, bool media)
        : FileStream(path, FileMode.Open, FileAccess.Read, media ? FileShare.Read : FileShare.Read | FileShare.Delete, 64 * 1024, FileOptions.DeleteOnClose | FileOptions.SequentialScan)
    {
        internal Action? OnClose;
        protected override void Dispose(bool disposing)
        {
            try { base.Dispose(disposing); }
            finally { Interlocked.Exchange(ref OnClose, null)?.Invoke(); }
        }
        public override async ValueTask DisposeAsync()
        {
            try { await base.DisposeAsync(); }
            finally { Interlocked.Exchange(ref OnClose, null)?.Invoke(); }
        }
    }

    /// <summary>An unnamed scratch file in this store's folder, deleted when closed.</summary>
    internal FileStream CreateScratch(bool media = false)
    {
        Directory.CreateDirectory(root);
        return new FileStream(Path.Combine(root, Guid.NewGuid().ToString("N") + ".scratch"), FileMode.CreateNew, FileAccess.ReadWrite, media ? FileShare.Read : FileShare.None, 64 * 1024, FileOptions.DeleteOnClose);
    }

    /// <summary>Stages content produced by <paramref name="write"/> straight into the transfer
    /// file, for output whose length is only known once written (an exported package).
    /// The limits of <see cref="Begin"/> apply while writing: a slot is taken first, and the
    /// budget is reserved ahead of every write, so an over-limit output fails before it
    /// reaches the disk rather than after.</summary>
    internal string StageWritten(Action<Stream> write, int chunkBytes = ChunkBytes, string? owner = null)
    {
        owner = NormalizeOwner(owner);
        if (chunkBytes is not (ChunkBytes or LargeChunkBytes))
            throw Invalid("전송 크기 또는 동시 전송 제한을 초과했습니다.");
        lock (sync)
        {
            Expire();
            if (owner is not null && canceledOwners.ContainsKey(owner))
                throw Invalid("이 창의 전송 요청은 취소되었습니다.");
            if (uploads.Count + writing >= MaxTransfers)
                throw Invalid("전송 크기 또는 동시 전송 제한을 초과했습니다.");
            writing++;
        }
        var token = Guid.NewGuid().ToString("N");
        var path = Path.Combine(root, token);
        BudgetedStream? output = null;
        FileStream? stream = null;
        try
        {
            Directory.CreateDirectory(root);
            stream = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1024 * 1024);
            output = new BudgetedStream(stream, this);
            write(output);
            stream.Flush();
            var length = stream.Length;
            lock (sync)
            {
                Expire();
                if (owner is not null && canceledOwners.ContainsKey(owner))
                    throw Invalid("이 창의 전송 요청은 취소되었습니다.");
                if (length < 1 || length > ProtocolLimits.TransferBytes)
                    throw Invalid("전송 크기 또는 동시 전송 제한을 초과했습니다.");
                // Keep exactly the written length reserved; the rest of the write-ahead returns.
                reserved -= output.Reserved - length;
                output.Detach();
                writing--;
                uploads.Add(token, new Upload(path, length, chunkBytes, stream, owner) { Touched = UtcNow });
                return token;
            }
        }
        catch
        {
            lock (sync)
            {
                writing--;
                if (output is not null) { reserved -= output.Reserved; output.Detach(); }
            }
            stream?.Dispose();
            try { File.Delete(path); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
            throw;
        }
    }

    private const int MaxTransfers = 8;
    // Outputs being written by StageWritten: they hold a slot before they hold a file.
    private int writing;
    private const long WriteAheadBytes = 16L * 1024 * 1024;

    // Grows the store's reservation ahead of the bytes written, in steps, and refuses a write
    // that would pass the single-transfer limit or the shared budget. Reads and seeks pass through
    // (the package is re-read for verification before it is offered).
    private sealed class BudgetedStream(FileStream inner, TransferStore store) : Stream
    {
        internal long Reserved { get; private set; }
        private bool detached;
        internal void Detach() => detached = true;
        private void Ensure(long end)
        {
            if (end <= Reserved) return;
            lock (store.sync)
            {
                if (detached) throw new ObjectDisposedException(nameof(BudgetedStream));
                var target = Math.Min(Math.Max(end, Reserved + WriteAheadBytes), ProtocolLimits.TransferBytes);
                if (end > ProtocolLimits.TransferBytes || store.reserved + (target - Reserved) > BudgetBytes)
                    throw Invalid("전송 크기 또는 동시 전송 제한을 초과했습니다.");
                store.reserved += target - Reserved;
                Reserved = target;
            }
        }
        public override bool CanRead => inner.CanRead;
        public override bool CanSeek => inner.CanSeek;
        public override bool CanWrite => inner.CanWrite;
        public override long Length => inner.Length;
        public override long Position { get => inner.Position; set => inner.Position = value; }
        public override void Flush() => inner.Flush();
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override int Read(Span<byte> buffer) => inner.Read(buffer);
        public override long Seek(long offset, SeekOrigin origin) => inner.Seek(offset, origin);
        public override void SetLength(long value)
        {
            Ensure(value);
            inner.SetLength(value);
        }
        public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));
        public override void Write(ReadOnlySpan<byte> buffer)
        {
            Ensure(inner.Position + buffer.Length);
            inner.Write(buffer);
        }
        public override void WriteByte(byte value)
        {
            Ensure(inner.Position + 1);
            inner.WriteByte(value);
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
            throw Invalid("자산 전송 스트림 오류");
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
            if (expectedHash is not null && Convert.ToHexStringLower(hash.GetHashAndReset()) != expectedHash)
                throw Invalid("내부 자산이 손상되었습니다.");
            lock (sync) { _ = Find(token); return token; }
        }
        catch { Cancel(token); throw; }
    }

    // The caller owns the handle and its lifetime. Upload reservations and
    // the heavy-work slots covering package scratch files are already held.
    // Only transfer-read is allowed for this short-lived token.
    internal string Borrow(FileStream file)
    {
        lock (sync)
        {
            Expire();
            if (file.Length is < 1 or > ProtocolLimits.TransferBytes || uploads.Count + writing >= MaxTransfers)
                throw Invalid("전송 크기 또는 동시 전송 제한을 초과했습니다.");
            var token = Guid.NewGuid().ToString("N");
            uploads.Add(token, new(file.Name, file.Length, LargeChunkBytes, file, null, true) { Touched = UtcNow });
            return token;
        }
    }
    internal byte[] Read(string token, long offset)
    {
        lock (sync)
        {
            var upload = Find(token, read: true);
            if (upload.Stream.Length != upload.Length || offset < 0 || offset >= upload.Length)
                throw Invalid("다운로드 조각 위치가 올바르지 않습니다.");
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
        owner = NormalizeOwner(owner) ?? throw Invalid("전송 창의 식별자가 올바르지 않습니다.");
        lock (sync)
        {
            Expire();
            if (!canceledOwners.ContainsKey(owner) && canceledOwners.Count >= MaxOwnerTombstones)
                throw Invalid("취소된 전송 창의 보관 한도를 초과했습니다.");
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
            throw Invalid("전송 창의 식별자가 올바르지 않습니다.");
        return owner.ToLowerInvariant();
    }

    private Upload Find(string token, bool read = false)
    {
        Expire();
        return uploads.TryGetValue(token, out var value) && (read || !value.Borrowed) ? value : throw Invalid("전송이 만료되었거나 취소되었습니다.");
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
        if (upload.Borrowed) return;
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
            claim.Dispose();
            try { if (!Directory.Exists(root)) File.Delete(root + ClaimSuffix); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("transfer-cleanup", error); }
        }
    }
}
