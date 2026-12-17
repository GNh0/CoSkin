using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Text.Json.Nodes;
namespace CoSkin;

internal sealed record ThemePackage(JsonObject Manifest, JsonObject Theme, Dictionary<string, byte[]> Files, string Hash);
/// <summary>A file streamed into a package. Its declared length and SHA-256 are the manifest
/// entry; the copy fails if the opened content does not match them.</summary>
internal sealed record PackageAsset(string Path, long Length, string Sha256, Func<Stream> Open);
internal static partial class Package
{
    internal const long MaxPackage = ProtocolLimits.PackageBytes, MaxExpanded = ProtocolLimits.ExpandedBytes;
    private const int CopyBufferBytes = 256 * 1024;
    private static readonly DateTimeOffset EntryTime = new(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private readonly record struct Digest(long Length, string Sha256);
    [GeneratedRegex("^[a-z0-9_./-]{1,240}$")] private static partial Regex PathPattern();
    [GeneratedRegex("^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\.|$)")] private static partial Regex Reserved();
    [GeneratedRegex("^[a-f0-9]{64}$")] private static partial Regex HashPattern();
    internal static bool SafePath(string p) => PathPattern().IsMatch(p) && (p is "manifest.json" or "theme.json" || p.StartsWith("assets/", StringComparison.Ordinal) || p.StartsWith("preview/", StringComparison.Ordinal)) && p.Split('/').All(s => s.Length > 0 && s is not "." and not ".." && !s.EndsWith('.') && !Reserved().IsMatch(s));
    internal static string Hash(byte[] data) => Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
    private static bool IsMedia(string p) => p.StartsWith("assets/", StringComparison.Ordinal) || p.StartsWith("preview/", StringComparison.Ordinal);
    private static long EntryLimit(string p) => p.EndsWith(".json", StringComparison.Ordinal) ? ProtocolLimits.PackageJsonBytes
        : Path.GetExtension(p) is ".mp4" or ".webm" ? MediaLimits.VideoBytes : MediaLimits.ImageBytes;

    internal static ThemePackage Read(byte[] data)
    {
        if (data.LongLength > MaxPackage)
            throw new InvalidDataException("패키지 크기 제한을 초과했습니다.");
        using var input = new MemoryStream(data, writable: false);
        return ReadFiles(input, Hash(data));
    }
    /// <summary>Reads a package from a seekable stream (a consumed transfer file) without
    /// first copying the whole package into memory. Only the entries are held.</summary>
    internal static ThemePackage Read(Stream input)
    {
        if (!input.CanRead || !input.CanSeek)
            throw new InvalidDataException("패키지 스트림 오류");
        if (input.Length > MaxPackage)
            throw new InvalidDataException("패키지 크기 제한을 초과했습니다.");
        input.Position = 0;
        var hash = Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant();
        input.Position = 0;
        return ReadFiles(input, hash);
    }
    private static ThemePackage ReadFiles(Stream input, string packageHash)
    {
        var files = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        var (manifest, theme, _) = Inspect(input, files);
        foreach (var p in files.Keys.Where(IsMedia))
            CheckMedia(p, files[p]);
        return new(manifest, theme, files, packageHash);
    }
    private static void CheckMedia(string path, byte[] bytes)
    {
        if (bytes.LongLength > MediaLimits.Bytes(ImageProbe.Mime(bytes)))
            throw new InvalidDataException("미디어 파일 크기 제한을 초과했습니다.");
        ImageProbe.Validate(path, bytes);
    }
    /// <summary>Reads a package like <see cref="Read(Stream)"/> without holding its media: each
    /// media entry is copied to a scratch file from <paramref name="scratch"/> while it is hashed,
    /// and the entry rules, limits and manifest contract are checked as in Read. Media content
    /// is not decoded here; <see cref="ReadMedia"/> loads and admits one entry at a time.</summary>
    internal static StagedPackage ReadStaged(Stream input, Func<FileStream> scratch)
    {
        if (!input.CanRead || !input.CanSeek)
            throw new InvalidDataException("패키지 스트림 오류");
        if (input.Length > MaxPackage)
            throw new InvalidDataException("패키지 크기 제한을 초과했습니다.");
        input.Position = 0;
        var hash = Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant();
        input.Position = 0;
        // In entry order, as Read's dictionary yields them.
        var spilled = new List<(string Path, FileStream File)>();
        try
        {
            var (manifest, theme, digests) = Inspect(input, null, path =>
            {
                if (!IsMedia(path)) return null;
                var file = scratch();
                spilled.Add((path, file));
                return file;
            });
            var media = spilled.Select(pair => new StagedEntry(pair.Path, digests[pair.Path].Length, digests[pair.Path].Sha256, pair.File)).ToArray();
            return new StagedPackage(manifest, theme, media, hash);
        }
        catch
        {
            foreach (var pair in spilled) pair.File.Dispose();
            throw;
        }
    }
    /// <summary>Loads one staged media entry and admits it as <see cref="Read(byte[])"/> does
    /// (size by detected type, then format validation). The bytes are the caller's to decode.
    /// The scratch file is exclusive to the package, so it still holds the hashed content;
    /// storing it hashes the copy again.</summary>
    internal static byte[] ReadMedia(StagedEntry entry)
    {
        var bytes = new byte[entry.Length];
        entry.File.Position = 0;
        if (entry.File.ReadAtLeast(bytes, bytes.Length, throwOnEndOfStream: false) != bytes.Length || entry.File.ReadByte() != -1)
            throw new InvalidDataException("압축 해제 길이가 선언과 다릅니다.");
        CheckMedia(entry.Path, bytes);
        return bytes;
    }
    /// <summary>Checks a written package like <see cref="Read(byte[])"/> (entry rules, limits,
    /// manifest contract, every declared length and SHA-256) while streaming each entry.
    /// Media content is not decoded: the caller admits it separately, e.g. with the
    /// content-addressed store's validation whose hashes the export copy verified.</summary>
    internal static void Verify(Stream input)
    {
        if (!input.CanRead || !input.CanSeek)
            throw new InvalidDataException("패키지 스트림 오류");
        if (input.Length > MaxPackage)
            throw new InvalidDataException("패키지 크기 제한을 초과했습니다.");
        input.Position = 0;
        Inspect(input, null);
    }
    // Shared by Read, ReadStaged and Verify. With keep, every entry is returned as bytes;
    // without it, only manifest.json and theme.json are held and the rest is hashed in
    // passing, and copied to the stream spill returns for it, if any.
    private static (JsonObject Manifest, JsonObject Theme, Dictionary<string, Digest> Digests) Inspect(Stream input, Dictionary<string, byte[]>? keep, Func<string, Stream?>? spill = null)
    {
        using var zip = new ZipArchive(input, ZipArchiveMode.Read, leaveOpen: true);
        var digests = new Dictionary<string, Digest>(StringComparer.OrdinalIgnoreCase);
        byte[]? mb = null, tb = null;
        long total = 0;
        if (zip.Entries.Count > ProtocolLimits.PackageFiles)
            throw new InvalidDataException("파일 개수 제한을 초과했습니다.");
        var buffer = new byte[CopyBufferBytes];
        foreach (var entry in zip.Entries)
        {
            if (entry.FullName.EndsWith('/'))
                throw new InvalidDataException("디렉터리 항목은 지원하지 않습니다.");
            if (!SafePath(entry.FullName) || digests.ContainsKey(entry.FullName))
                throw new InvalidDataException("패키지 경로가 잘못되었거나 중복됩니다.");
            if ((entry.ExternalAttributes >> 16 & 0xF000) == 0xA000)
                throw new InvalidDataException("심볼릭 링크를 허용하지 않습니다.");
            if (entry.Length > EntryLimit(entry.FullName))
                throw new InvalidDataException("파일 크기 제한을 초과했습니다.");
            // The declared length bounds the read: the whole entry is never buffered
            // past its limit, and content longer or shorter than declared is rejected.
            total += entry.Length;
            if (total > MaxExpanded)
                throw new InvalidDataException("압축 해제 제한을 초과했습니다.");
            using var stream = entry.Open();
            Digest digest;
            if (keep is not null || entry.FullName is "manifest.json" or "theme.json")
            {
                var bytes = new byte[entry.Length];
                if (stream.ReadAtLeast(bytes, bytes.Length, throwOnEndOfStream: false) != bytes.Length)
                    throw new InvalidDataException("압축 해제 길이가 선언과 다릅니다.");
                if (stream.Read(buffer, 0, 1) != 0)
                    throw new InvalidDataException("압축 해제 제한을 초과했습니다.");
                digest = new(bytes.LongLength, Hash(bytes));
                keep?.Add(entry.FullName, bytes);
                if (entry.FullName == "manifest.json") mb = bytes;
                else if (entry.FullName == "theme.json") tb = bytes;
            }
            else
            {
                using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                var target = spill?.Invoke(entry.FullName);
                long count = 0;
                int n;
                while ((n = stream.Read(buffer)) > 0)
                {
                    count += n;
                    if (count > entry.Length)
                        throw new InvalidDataException("압축 해제 제한을 초과했습니다.");
                    hash.AppendData(buffer, 0, n);
                    target?.Write(buffer, 0, n);
                }
                target?.Flush();
                if (count != entry.Length)
                    throw new InvalidDataException("압축 해제 길이가 선언과 다릅니다.");
                digest = new(count, Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant());
            }
            digests.Add(entry.FullName, digest);
        }
        if (mb is null || tb is null)
            throw new InvalidDataException("manifest.json과 theme.json이 필요합니다.");
        var manifest = JsonContract.Read(mb);
        var theme = JsonContract.Read(tb);
        CheckManifest(manifest, theme, digests);
        return (manifest, theme, digests);
    }
    private static void CheckManifest(JsonObject manifest, JsonObject theme, Dictionary<string, Digest> digests)
    {
        JsonContract.Fields(manifest, "format", "formatVersion", "id", "name", "version", "description", "author", "engine", "requirements", "entry", "defaultProfile", "preview", "files");
        if (JsonContract.String(manifest, "format") != "coskin.theme" || manifest["formatVersion"]?.GetValue<int>() != 1 || JsonContract.String(manifest, "entry") != "theme.json")
            throw new InvalidDataException("지원하지 않는 테마 형식입니다.");
        var id = JsonContract.String(manifest, "id");
        if (!Regex.IsMatch(id, "^[a-z0-9._-]{1,128}$"))
            throw new InvalidDataException("테마 ID 오류");
        // A "__proto__" id or key is ordinary data here, as in every earlier CoSkin package:
        // the host hands JSON to the renderer through JSON.parse (an own property, never the
        // prototype) and the engine's merge defines such keys as own properties. Refusing it
        // would strand themes an older version imported or a stored library still holds.
        foreach (var key in new[] { "version" })
            if (!Regex.IsMatch(JsonContract.String(manifest, key), "^[0-9]+\\.[0-9]+\\.[0-9]+$"))
                throw new InvalidDataException("버전 형식 오류");
        var declared = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "manifest.json" };
        foreach (var node in manifest["files"]?.AsArray() ?? throw new InvalidDataException("파일 목록이 필요합니다."))
        {
            var obj = node?.AsObject() ?? throw new InvalidDataException("파일 목록 오류");
            JsonContract.Fields(obj, "path", "bytes", "sha256");
            var p = JsonContract.String(obj, "path");
            if (!SafePath(p) || !declared.Add(p) || !digests.TryGetValue(p, out var digest) || obj["bytes"]?.GetValue<long>() != digest.Length || JsonContract.String(obj, "sha256") != digest.Sha256)
                throw new InvalidDataException("파일 해시·목록 오류: " + p);
        }
        if (declared.Count != digests.Count)
            throw new InvalidDataException("선언되지 않은 파일이 있습니다.");
    }
    /// <summary>In-memory export, validated with <see cref="Read(byte[])"/> including media decoding.</summary>
    internal static byte[] Export(JsonObject manifest, JsonObject theme, Dictionary<string, byte[]> assets)
    {
        using var output = new MemoryStream();
        ExportTo(output, manifest, theme, assets.Select(p => new PackageAsset(p.Key, p.Value.LongLength, Hash(p.Value), () => new MemoryStream(p.Value, writable: false))));
        var bytes = output.ToArray();
        Read(bytes);
        return bytes;
    }
    /// <summary>Writes a package to a seekable stream, copying each asset from its source
    /// while hashing it. The entries, manifest and ZIP bytes match <see cref="Export"/>.
    /// Throws (leaving <paramref name="output"/> partially written) when an asset's content
    /// differs from its declared length or SHA-256, or the package breaks a limit.</summary>
    internal static void ExportTo(Stream output, JsonObject manifest, JsonObject theme, IEnumerable<PackageAsset> assets)
    {
        if (!output.CanWrite || !output.CanSeek)
            throw new InvalidDataException("패키지 출력 스트림 오류");
        var themeBytes = System.Text.Encoding.UTF8.GetBytes(JsonContract.Serialize(theme));
        var files = new SortedDictionary<string, PackageAsset>(StringComparer.Ordinal) { ["theme.json"] = InMemory("theme.json", themeBytes) };
        foreach (var asset in assets)
        {
            if (!SafePath(asset.Path) || !IsMedia(asset.Path) || !files.TryAdd(asset.Path, asset))
                throw new InvalidDataException("패키지 경로가 잘못되었거나 중복됩니다.");
            if (asset.Length < 0 || !HashPattern().IsMatch(asset.Sha256))
                throw new InvalidDataException("자산 해시 오류");
        }
        manifest = (JsonObject)manifest.DeepClone();
        manifest["files"] = new JsonArray(files.Values.Select(p => (JsonNode)new JsonObject { ["path"] = p.Path, ["bytes"] = p.Length, ["sha256"] = p.Sha256 }).ToArray());
        var manifestBytes = System.Text.Encoding.UTF8.GetBytes(JsonContract.Serialize(manifest));
        files["manifest.json"] = InMemory("manifest.json", manifestBytes);
        // Everything Read checks from the declared sizes is checked before a byte is written.
        if (files.Count > ProtocolLimits.PackageFiles)
            throw new InvalidDataException("파일 개수 제한을 초과했습니다.");
        long total = 0;
        foreach (var file in files.Values)
        {
            if (file.Length > EntryLimit(file.Path))
                throw new InvalidDataException("파일 크기 제한을 초과했습니다.");
            if ((total += file.Length) > MaxExpanded)
                throw new InvalidDataException("압축 해제 제한을 초과했습니다.");
        }
        CheckManifest(JsonContract.Read(manifestBytes), JsonContract.Read(themeBytes),
            files.ToDictionary(p => p.Key, p => new Digest(p.Value.Length, p.Value.Sha256), StringComparer.OrdinalIgnoreCase));
        var buffer = new byte[CopyBufferBytes];
        using var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true);
        foreach (var file in files.Values)
        {
            var e = zip.CreateEntry(file.Path, CompressionLevel.NoCompression);
            e.LastWriteTime = EntryTime;
            using var target = e.Open();
            using var source = file.Open();
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long count = 0;
            int n;
            while ((n = source.Read(buffer)) > 0)
            {
                if ((count += n) > file.Length)
                    throw new InvalidDataException("내부 자산이 손상되었습니다: " + file.Path);
                hash.AppendData(buffer, 0, n);
                target.Write(buffer, 0, n);
            }
            if (count != file.Length || Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant() != file.Sha256)
                throw new InvalidDataException("내부 자산이 손상되었습니다: " + file.Path);
        }
    }
    private static PackageAsset InMemory(string path, byte[] bytes) => new(path, bytes.LongLength, Hash(bytes), () => new MemoryStream(bytes, writable: false));
}
/// <summary>A media entry extracted to an exclusive scratch file, with its manifest length and SHA-256.</summary>
internal sealed record StagedEntry(string Path, long Length, string Sha256, FileStream File);
/// <summary>A checked package whose media wait in scratch files; disposing deletes them.</summary>
internal sealed class StagedPackage(JsonObject manifest, JsonObject theme, IReadOnlyList<StagedEntry> media, string hash) : IDisposable
{
    internal JsonObject Manifest { get; } = manifest;
    internal JsonObject Theme { get; } = theme;
    internal IReadOnlyList<StagedEntry> Media { get; } = media;
    internal string Hash { get; } = hash;
    public void Dispose()
    {
        foreach (var entry in Media) entry.File.Dispose();
    }
}
