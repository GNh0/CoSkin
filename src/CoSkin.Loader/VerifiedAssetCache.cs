using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

namespace CoSkin;

internal sealed record VerifiedAsset(string Mime, long Length, bool CacheHit, long VerificationMs, long VerificationBytes);

/// <summary>Shares verification work, never media capabilities. A changed/replaced file must be hashed again.</summary>
internal sealed class VerifiedAssetCache
{
    [StructLayout(LayoutKind.Sequential)] private struct BasicInfo { internal long Creation, Access, Write, Change; internal uint Attributes; }
    [StructLayout(LayoutKind.Sequential)] private struct IdInfo { internal ulong Volume, Low, High; }
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int infoClass, out BasicInfo info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int infoClass, out IdInfo info, uint size);
    private sealed record Stamp(ulong Volume, ulong Low, ulong High, long Length, long Written, long Changed);
    private sealed record Cached(Stamp Stamp, string Hash, string Mime, long Access);
    private readonly object sync = new();
    private readonly Dictionary<string, Cached> cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, Lazy<Task<VerifiedAsset>>> pending = new(StringComparer.OrdinalIgnoreCase);
    private long sequence;
    private long verifications;
    internal long Verifications => Interlocked.Read(ref verifications);
    private static Stamp? Identity(FileStream source)
    {
        if (!OperatingSystem.IsWindows()) return null; // Unavailable identity never permits a cache hit.
        if (!GetFileInformationByHandleEx(source.SafeFileHandle, 0, out BasicInfo basic, (uint)Marshal.SizeOf<BasicInfo>()) ||
            !GetFileInformationByHandleEx(source.SafeFileHandle, 18, out IdInfo id, (uint)Marshal.SizeOf<IdInfo>()))
            return null;
        return new(id.Volume, id.Low, id.High, source.Length, basic.Write, basic.Change);
    }
    internal async Task<VerifiedAsset> Read(string path, string hash)
    {
        path = Path.GetFullPath(path);
        var key = path + ":" + hash;
        var work = pending.GetOrAdd(key, _ => new Lazy<Task<VerifiedAsset>>(() => Task.Run(() => Verify(path, hash))));
        try { return await work.Value; }
        finally { pending.TryRemove(new KeyValuePair<string, Lazy<Task<VerifiedAsset>>>(key, work)); }
    }
    private VerifiedAsset Verify(string path, string hash)
    {
        var clock = Stopwatch.StartNew();
        using var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan);
        if (source.Length < 1 || source.Length > MediaLimits.VideoBytes) throw new InvalidDataException("미디어 파일 크기 제한을 초과했습니다.");
        var stamp = Identity(source);
        lock (sync)
            if (stamp is not null && cache.TryGetValue(path, out var existing) && existing.Stamp == stamp && existing.Hash == hash)
            {
                cache[path] = existing with { Access = ++sequence };
                return new(existing.Mime, source.Length, true, clock.ElapsedMilliseconds, 0);
            }
        var header = new byte[(int)Math.Min(64 * 1024, source.Length)];
        source.ReadExactly(header);
        var mime = ImageProbe.Mime(header);
        source.Position = 0;
        Interlocked.Increment(ref verifications);
        if (Convert.ToHexString(SHA256.HashData(source)).ToLowerInvariant() != hash || (stamp is not null && stamp != Identity(source)))
        {
            lock (sync) cache.Remove(path);
            throw new InvalidDataException("내부 자산이 손상되거나 변경되었습니다.");
        }
        lock (sync)
        {
            if (stamp is not null) cache[path] = new(stamp, hash, mime, ++sequence);
            if (cache.Count > 128) cache.Remove(cache.MinBy(pair => pair.Value.Access).Key);
        }
        return new(mime, source.Length, false, clock.ElapsedMilliseconds, source.Length);
    }
}
