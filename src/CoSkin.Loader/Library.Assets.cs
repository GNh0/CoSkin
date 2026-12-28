namespace CoSkin;

internal sealed partial class Library
{
    private readonly VerifiedAssetCache verifiedAssets = new();
    internal Func<string, string, long, string, Task<JsonObject>>? OpenAssetMedia { get; set; }
    internal Func<string, Task>? ReleaseAssetMedia { get; set; }
    // The renderer must actually decode the candidate before it can enter the library.
    // Keep the same file open and write-locked throughout, including the fallback.
    internal async Task DecodeStaged(StagedEntry entry, string mime, Func<Task<bool>> acceptsUrl,
        Func<JsonObject, Task> decodeUrl, Func<JsonObject, Task> decodeTransfer)
    {
        var open = OpenAssetMedia;
        var release = ReleaseAssetMedia;
        if (open is not null && release is not null && await acceptsUrl())
        {
            var source = await open(entry.File.Name, mime, entry.Length, entry.Sha256);
            try { await decodeUrl(source); }
            finally
            {
                if (source["token"]?.GetValue<string>() is string mediaToken)
                    try { await release(mediaToken); } catch (Exception error) { DiagnosticLog.Record("media-release", error); }
            }
            return;
        }
        var token = transfers.Borrow(entry.File);
        try { await decodeTransfer(new() { ["token"] = token, ["length"] = entry.Length, ["chunkBytes"] = TransferStore.LargeChunkBytes }); }
        finally { transfers.Cancel(token); }
    }
    private sealed record MediaLease(string? Owner, Func<string, Task> Release);
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, MediaLease> mediaLeases = new(StringComparer.Ordinal);
    private async Task ReleaseMedia(string token)
    {
        if (mediaLeases.TryRemove(token, out var lease))
            try { await lease.Release(token); } catch { }
    }
    internal async Task ReleaseOwner(string owner)
    {
        drafts.Detach(owner);
        transfers.CancelOwner(owner);
        foreach (var lease in mediaLeases.Where(pair => pair.Value.Owner == owner).ToArray()) await ReleaseMedia(lease.Key);
    }
    internal async Task ReleaseAllMedia()
    {
        foreach (var token in mediaLeases.Keys.ToArray()) await ReleaseMedia(token);
    }

    private async Task<JsonNode> HandleMedia(JsonObject request, string op, string? transferOwner)
    {
        if (op == "asset-media-release")
        {
            await ReleaseMedia(JsonContract.String(request, "token"));
            return new JsonObject { ["ok"] = true };
        }
        if (op == "asset-open")
        {
            var open = OpenAssetMedia;
            var release = ReleaseAssetMedia;
            if (open is null || release is null) return new JsonObject { ["available"] = false };
            if (transfers.IsOwnerCanceled(transferOwner)) throw Invalid("이 창의 전송 요청은 취소되었습니다.");
            var hash = JsonContract.String(request, "hash");
            var path = AssetPath(hash);
            var descriptor = await verifiedAssets.Read(path, hash);
            if (transfers.IsOwnerCanceled(transferOwner)) throw Invalid("이 창의 전송 요청은 취소되었습니다.");
            var source = await open(path, descriptor.Mime, descriptor.Length, hash);
            source["verificationCacheHit"] = descriptor.CacheHit;
            source["verificationMs"] = descriptor.VerificationMs;
            source["verificationBytes"] = descriptor.VerificationBytes;
            var mediaToken = JsonContract.String(source, "token");
            mediaLeases[mediaToken] = new MediaLease(transferOwner, release);
            if (transfers.IsOwnerCanceled(transferOwner) || !ReferenceEquals(open, OpenAssetMedia) || !ReferenceEquals(release, ReleaseAssetMedia))
            {
                await ReleaseMedia(mediaToken);
                throw Invalid("이 창의 미디어 요청은 취소되었습니다.");
            }
            return source;
        }
        if (op is "asset-poster-read" or "asset-poster-write")
        {
            var hash = JsonContract.String(request, "hash");
            var asset = AssetPath(hash);
            if (!File.Exists(asset)) throw Invalid("미리보기의 원본 자산이 없습니다.");
            return await Task.Run<JsonNode>(() => {
                var cache = new PosterCache(Path.GetDirectoryName(asset)!);
                if (op == "asset-poster-write")
                {
                    if (request["token"] is null) throw Invalid("미리보기 전송이 필요합니다.");
                    cache.Write(hash, transfers.Consume(JsonContract.String(request, "token"), PosterCache.MaxPosterBytes));
                    return new JsonObject { ["ok"] = true };
                }
                var bytes = cache.Read(hash);
                if (bytes is null) return new JsonObject { ["available"] = false };
                var chunkBytes = TransferStore.LargeChunkBytes;
                var token = transfers.Stage(bytes, chunkBytes, transferOwner);
                return new JsonObject { ["available"] = true, ["token"] = token, ["length"] = bytes.Length, ["mime"] = "image/png", ["chunkBytes"] = chunkBytes };
            });
        }
        if (op == "asset-read")
        {
            var hash = JsonContract.String(request, "hash");
            var path = AssetPath(hash);
            var chunkBytes = request["largeChunks"]?.GetValue<bool>() == true ? TransferStore.LargeChunkBytes : TransferStore.ChunkBytes;
            return await Task.Run<JsonNode>(() => {
                using var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan);
                if (source.Length < 1 || source.Length > MediaLimits.VideoBytes) throw Invalid("미디어 파일 크기 제한을 초과했습니다.");
                var header = new byte[(int)Math.Min(64 * 1024, source.Length)];
                source.ReadExactly(header);
                var mime = ImageProbe.Mime(header);
                source.Position = 0;
                var token = transfers.StageAsset(source, hash, chunkBytes, transferOwner);
                return new JsonObject { ["token"] = token, ["length"] = source.Length, ["mime"] = mime, ["chunkBytes"] = chunkBytes };
            });
        }
        throw Invalid("지원하지 않는 미디어 요청입니다.");
    }

    // Applying or saving a theme re-checked every asset by reading and hashing
    // all of it (hundreds of MB). A content-addressed file that was fully verified
    // for the same file extension needs no second read while it is provably the
    // same file: same path, and the same FileStamp (volume, file ID, length, write
    // and change times). A restore, replacement, rename-over or storage move gives
    // another path or stamp; a volume without file IDs is always read again.
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, ValidatedAsset> validatedAssets = new(StringComparer.OrdinalIgnoreCase);
    private sealed record ValidatedAsset(FileStamp Stamp, string Hash, string Mime);
    /// <param name="limited">Takes a heavy-work slot for each asset read in full. Only for
    /// callers outside the library lock (see <see cref="MediaLimits.EnterHeavyWork"/>).</param>
    private void ValidateStoredAssets(JsonObject document, bool limited = false)
    {
        var assets = document["assets"]?.AsObject() ?? throw Invalid("자산 목록이 필요합니다.");
        long totalBytes = 0;
        foreach (var asset in assets)
        {
            var hash = asset.Value?.GetValue<string>() ?? throw Invalid("자산 해시가 필요합니다.");
            var path = AssetPath(hash);
            var cacheKey = Path.GetFullPath(path) + "|" + Path.GetExtension(asset.Key).ToLowerInvariant();
            if (ValidatedUnchanged(path, hash, cacheKey) is { } known)
            {
                totalBytes += known.Stamp.Length;
                if (totalBytes > Package.MaxExpanded)
                    throw Invalid("테마 자산의 총 용량 제한을 초과했습니다.");
                continue;
            }
            using var slot = limited ? MediaLimits.EnterHeavyWorkSync() : null;
            using var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan);
            if (source.Length > MediaLimits.VideoBytes)
                throw Invalid("미디어 파일 크기 제한을 초과했습니다.");
            var stamp = FileStamp.Of(source);
            totalBytes += source.Length;
            if (totalBytes > Package.MaxExpanded)
                throw Invalid("테마 자산의 총 용량 제한을 초과했습니다.");
            if (Package.Hash(source) != hash)
                throw Invalid("내부 자산이 손상되었습니다.");
            var mime = ImageProbe.Validate(source, asset.Key);
            // Only remember the read if nothing wrote the file while it was being read.
            if (stamp is not null && stamp == FileStamp.Of(source))
                validatedAssets[cacheKey] = new(stamp, hash, mime);
        }
    }
    private ValidatedAsset? ValidatedUnchanged(string path, string hash, string cacheKey)
    {
        if (!validatedAssets.TryGetValue(cacheKey, out var known)) return null;
        try
        {
            if (known.Hash == hash && FileStamp.Of(path) == known.Stamp && known.Stamp.Length <= MediaLimits.Bytes(known.Mime))
                return known;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException) { }
        validatedAssets.TryRemove(cacheKey, out _);
        return null;
    }
    // Copies a content-addressed asset into the store through a temporary file.
    // The copied bytes must match the expected length and SHA-256 (an extracted import entry).
    private string StoreAsset(StagedEntry entry)
    {
        var (_, length, hash, source) = entry;
        var directory = assetStorage.CurrentPath;
        Directory.CreateDirectory(directory);
        var destination = AssetPath(hash);
        if (File.Exists(destination))
        {
            using var existing = new FileStream(destination, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (existing.Length != length || Package.Hash(existing) != hash)
                throw Invalid("같은 자산 주소의 기존 파일이 손상되었습니다. 원본을 보존했습니다.");
            existing.Dispose();
            // A reused asset counts as new for cleanup's grace period: the edit
            // that uploaded it again may not be saved yet.
            try { File.SetLastWriteTimeUtc(destination, DateTime.UtcNow); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("asset-touch", error); }
        }
        if (!File.Exists(destination))
        {
            var temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1024 * 1024))
                {
                    source.Position = 0;
                    if (Package.CopyHashed(source, output, length) != hash)
                        throw Invalid("가져온 자산이 손상되었습니다.");
                    output.Flush(flushToDisk: true);
                }
                File.Move(temporary, destination, false);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }
        return hash;
    }
}
