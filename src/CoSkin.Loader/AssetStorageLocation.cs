using System.Security.Cryptography;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
namespace CoSkin;

internal sealed record AssetStorageStatus(string CurrentPath, string DefaultPath, long UsedBytes, int AssetCount, bool IsDefault, bool Available)
{
    internal JsonObject Document() => new()
    {
        ["currentPath"] = CurrentPath, ["defaultPath"] = DefaultPath, ["usedBytes"] = UsedBytes,
        ["assetCount"] = AssetCount, ["isDefault"] = IsDefault, ["available"] = Available
    };
}

/// <summary>One shared media directory for all themes; library, revisions and settings stay in the base store.</summary>
internal sealed class AssetStorageLocation
{
    private static readonly Regex AssetName = new("^[a-f0-9]{64}\\.bin$", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly Regex BackupAssetName = new("^([a-f0-9]{64})\\.bin$", RegexOptions.CultureInvariant);
    private readonly RuntimePreferenceStore preferences;
    private readonly string storeRoot;
    private readonly object gate = new();
    internal string DefaultPath { get; }
    internal string CurrentPath => Resolve(preferences.Read().AssetStoragePath);

    internal AssetStorageLocation(string storeRoot, RuntimePreferenceStore preferences)
    {
        this.storeRoot = Path.GetFullPath(storeRoot);
        DefaultPath = Path.Combine(this.storeRoot, "assets");
        this.preferences = preferences;
        RejectLinks(DefaultPath);
    }

    /// <summary>
    /// A path from a settings write. The stored value coming back unchanged keeps
    /// what an older CoSkin allowed (a network share), even while that share is
    /// offline; anything else is new input and must be a local folder.
    /// </summary>
    internal string? Normalize(string? requestedPath)
    {
        var stored = preferences.Read().AssetStoragePath;
        if (requestedPath is not null && stored is not null && string.Equals(requestedPath.Trim(), stored.Trim(), StringComparison.OrdinalIgnoreCase))
        {
            var path = Stored(stored);
            return SamePath(path, DefaultPath) ? null : path;
        }
        return NormalizeNew(requestedPath);
    }

    // New folders must be local drives: a network share can vanish mid-write
    // and is checked after normalization, since "//server" becomes "\\server".
    private string? NormalizeNew(string? requestedPath)
    {
        if (string.IsNullOrWhiteSpace(requestedPath)) return null;
        var full = Syntax(requestedPath);
        if (IsNetwork(full))
            throw new InvalidDataException("테마 전체 보관 폴더는 이 PC의 드라이브에 있어야 합니다.");
        RejectLinks(full);
        if (File.Exists(full)) throw new InvalidDataException("테마 전체 보관 위치는 폴더여야 합니다.");
        return SamePath(full, DefaultPath) ? null : full;
    }

    private static string Syntax(string requestedPath)
    {
        var value = requestedPath.Trim();
        if (value.Length > 2048 || value.Any(char.IsControl) || !Path.IsPathFullyQualified(value) ||
            value.IndexOf(':', 2) >= 0)
            throw new InvalidDataException("테마 전체 보관 폴더의 절대 경로를 입력해 주세요.");
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(value));
    }

    /// <summary>
    /// The folder the settings already name. A network share an older CoSkin
    /// stored stays usable, so that library still opens and can be moved to a
    /// local folder; while the share cannot be reached the path is returned as is
    /// and every file access fails on its own.
    /// </summary>
    private string Stored(string? storedPath)
    {
        if (string.IsNullOrWhiteSpace(storedPath)) return DefaultPath;
        var full = Syntax(storedPath);
        if (!IsNetwork(full)) RejectLinks(full);
        else
            try { RejectLinks(full); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        if (File.Exists(full)) throw new InvalidDataException("테마 전체 보관 위치는 폴더여야 합니다.");
        return SamePath(full, DefaultPath) ? DefaultPath : full;
    }

    private string Resolve(string? storedPath) => Stored(storedPath);

    internal string PathForHash(string hash)
    {
        if (!Regex.IsMatch(hash, "^[a-f0-9]{64}$", RegexOptions.CultureInvariant))
            throw new InvalidDataException("자산 해시 오류");
        var path = Path.Combine(CurrentPath, hash + ".bin");
        RejectLinks(path);
        return path;
    }

    internal AssetStorageStatus Describe()
    {
        var path = CurrentPath;
        return Describe(path);
    }
    internal AssetStorageStatus Describe(RuntimePreferences snapshot) => Describe(Resolve(snapshot.AssetStoragePath));
    private AssetStorageStatus Describe(string path)
    {
        // An unreachable share reports itself as unavailable instead of failing
        // the settings page that is needed to move away from it.
        if (IsNetwork(path) && !Directory.Exists(path))
            return new(path, DefaultPath, 0, 0, false, false);
        var files = Assets(path);
        return new(path, DefaultPath, files.Sum(file => new FileInfo(file).Length), files.Length,
            SamePath(path, DefaultPath), Directory.Exists(path) || SamePath(path, DefaultPath));
    }

    /// <summary>The caller must hold the Library asset-write gate during migration and preference commit.</summary>
    internal AssetStorageStatus Change(RuntimePreferences expected, RuntimePreferences requested)
    {
        lock (gate)
        {
            if (preferences.Read() != expected)
                throw new InvalidDataException("설정이 변경되었습니다. 현재 설정을 다시 확인해 주세요.");
            var next = requested with { AssetStoragePath = Normalize(requested.AssetStoragePath) };
            var source = Resolve(expected.AssetStoragePath);
            var destination = Resolve(next.AssetStoragePath);
            if (!SamePath(source, destination))
            {
                if (IsNetwork(source) && !Directory.Exists(source))
                {
                    // Recovery: a share an older CoSkin stored is offline or gone. Moving
                    // to a local folder must stay possible; the share is not touched and
                    // its files can be copied back by hand once it is reachable again.
                    RejectLinks(destination);
                    Directory.CreateDirectory(destination);
                    RejectLinks(destination);
                    DiagnosticLog.Record("asset-storage-recovery", reason: "unreachable-share");
                }
                else
                {
                    if (!Directory.Exists(source) && expected.AssetStoragePath is not null)
                        throw new DirectoryNotFoundException("현재 테마 전체 보관 폴더를 찾을 수 없습니다.");
                    Migrate(source, destination);
                }
                if (!SamePath(destination, DefaultPath)) MarkAdopted(destination);
            }
            var status = Describe(destination);
            preferences.CommitAssetStorage(expected, next);
            return status;
        }
    }

    private static void Migrate(string source, string destination)
    {
        var files = Assets(source);
        RejectLinks(destination);
        Directory.CreateDirectory(destination);
        RejectLinks(destination);
        foreach (var file in files)
        {
            var hash = Path.GetFileNameWithoutExtension(file).ToLowerInvariant();
            Verify(file, hash);
            CopyVerified(file, Path.Combine(destination, hash + ".bin"), hash);
        }
        // Files an automatic cleanup set aside are part of the store too: a
        // saved version may still name one. Carry them into the same dated
        // backup folders at the destination, where reads restore them from.
        var backups = new List<(string Stamp, string Source, string Target, string Hash)>();
        var live = files.Select(Path.GetFileNameWithoutExtension).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var (stamp, file, hash) in BackupAssets(source))
        {
            if (live.Contains(hash)) continue;
            if (!Matches(file, hash))
            {
                // A damaged copy could never be restored anyway; the original stays where it is.
                DiagnosticLog.Record("asset-storage-backup-skipped", reason: hash);
                continue;
            }
            var target = Path.Combine(destination, Library.AssetBackupFolder, stamp, hash + ".bin");
            RejectLinks(target);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            CopyVerified(file, target, hash);
            backups.Add((stamp, file, target, hash));
        }
        if (!files.SequenceEqual(Assets(source), StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException("복사 중 테마 파일 목록이 변경되었습니다. 다시 시도해 주세요.");
        // Recheck source and target before changing the pointer. Originals and completed copies are retained on failure.
        foreach (var file in files)
        {
            var hash = Path.GetFileNameWithoutExtension(file).ToLowerInvariant();
            Verify(file, hash);
            Verify(Path.Combine(destination, hash + ".bin"), hash);
        }
        foreach (var backup in backups) Verify(backup.Target, backup.Hash);
        var now = DateTimeOffset.UtcNow;
        foreach (var group in backups.GroupBy(backup => backup.Stamp, StringComparer.Ordinal))
            CleanupBackup.Append(Path.Combine(destination, Library.AssetBackupFolder, group.Key),
                group.Select(backup => CleanupBackup.Entry(backup.Hash + ".bin", Path.GetDirectoryName(backup.Source)!, "carried-over", new FileInfo(backup.Target).Length)), now);
    }

    /// <summary>Hash-named files in the source's cleanup backup folders, named or not by a manifest.</summary>
    private static IEnumerable<(string Stamp, string File, string Hash)> BackupAssets(string source)
    {
        foreach (var directory in CleanupBackup.Folders(Path.Combine(source, Library.AssetBackupFolder)))
            foreach (var file in directory.EnumerateFiles("*.bin"))
                if (BackupAssetName.Match(file.Name) is { Success: true } match && !file.Attributes.HasFlag(FileAttributes.ReparsePoint))
                    yield return (directory.Name, file.FullName, match.Groups[1].Value);
    }

    /// <summary>
    /// Leaves this store's id in a folder it adopts (or "shared" when another
    /// store's id is already there), so a store whose own asset folder this is
    /// knows another store now uses it and stops cleaning it.
    /// </summary>
    private void MarkAdopted(string destination)
    {
        var marker = Path.Combine(destination, Library.AssetOwnerMarker);
        RejectLinks(marker);
        var id = StoreIdentity(storeRoot);
        var current = File.Exists(marker) ? File.ReadAllText(marker).Trim() : null;
        if (current == id || current == "shared") return;
        AtomicFile.Write(marker, System.Text.Encoding.UTF8.GetBytes(current is null ? id : "shared"));
    }

    /// <summary>A random id for the store, created on first use.</summary>
    internal static string StoreIdentity(string storeRoot)
    {
        var path = Path.Combine(Path.GetFullPath(storeRoot), "store-id");
        if (File.Exists(path) && Guid.TryParseExact(File.ReadAllText(path).Trim(), "N", out var existing)) return existing.ToString("N");
        var id = Guid.NewGuid().ToString("N");
        AtomicFile.Write(path, System.Text.Encoding.UTF8.GetBytes(id));
        return id;
    }

    /// <summary>Picker selection is only a draft; this handler never changes preferences or copies files.</summary>
    internal JsonObject Handle(JsonObject request, Func<string?, string?>? pickFolder = null)
    {
        switch (JsonContract.String(request, "op"))
        {
            case "asset-storage-read":
                JsonContract.Fields(request, "op");
                return Describe().Document();
            case "asset-storage-pick":
                JsonContract.Fields(request, "op", "initialPath");
                if (pickFolder is null) throw new InvalidDataException("폴더 선택을 사용할 수 없습니다. 경로를 직접 입력해 주세요.");
                // The starting folder is new input too: the dialog never opens on a
                // network path, not even the one an older CoSkin stored.
                var initial = request["initialPath"]?.GetValue<string>();
                string initialDirectory;
                try { initialDirectory = NormalizeNew(initial) ?? DefaultPath; }
                catch (Exception error) when (error is InvalidDataException or ArgumentException or NotSupportedException or IOException or UnauthorizedAccessException) { initialDirectory = LocalCurrentPath(); }
                var selected = pickFolder(initialDirectory);
                return selected is null ? new JsonObject { ["path"] = null, ["cancelled"] = true }
                    : new JsonObject { ["path"] = NormalizeNew(selected) ?? DefaultPath, ["cancelled"] = false };
            default:
                throw new InvalidDataException("지원하지 않는 테마 보관 폴더 요청입니다.");
        }
    }

    private string LocalCurrentPath()
    {
        try
        {
            var current = CurrentPath;
            return IsNetwork(current) ? DefaultPath : current;
        }
        catch (Exception error) when (error is InvalidDataException or ArgumentException or NotSupportedException or IOException or UnauthorizedAccessException)
        { return DefaultPath; }
    }

    private static bool IsNetwork(string fullPath) => fullPath.StartsWith("\\\\", StringComparison.Ordinal) || fullPath.StartsWith("//", StringComparison.Ordinal);

    private static bool Matches(string path, string hash)
    {
        try
        {
            RejectLinks(path);
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            return Hash(file) == hash;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException) { return false; }
    }

    private static string[] Assets(string directory)
    {
        RejectLinks(directory);
        if (!Directory.Exists(directory)) return [];
        return Directory.EnumerateFileSystemEntries(directory).Where(path => AssetName.IsMatch(Path.GetFileName(path)))
            .Select(path => { RejectLinks(path); if (Directory.Exists(path)) throw new InvalidDataException("자산 파일 이름과 같은 폴더가 있습니다."); return path; })
            .Order(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private static void CopyVerified(string source, string destination, string hash)
    {
        RejectLinks(destination);
        if (Directory.Exists(destination)) throw new InvalidDataException("자산 파일 이름과 같은 폴더가 있습니다.");
        if (File.Exists(destination)) { Verify(destination, hash); return; }
        var temporary = destination + ".coskin-copy-" + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            RejectLinks(source);
            using (var input = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
            {
                input.CopyTo(output);
                output.Flush(true);
                output.Position = 0;
                if (Hash(output) != hash) throw new InvalidDataException("복사한 테마 파일의 SHA256이 원본과 일치하지 않습니다.");
            }
            RejectLinks(destination);
            try { File.Move(temporary, destination, false); }
            catch (IOException) when (File.Exists(destination)) { Verify(destination, hash); }
            Verify(destination, hash);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    private static void Verify(string path, string hash)
    {
        RejectLinks(path);
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (Hash(file) != hash) throw new InvalidDataException("테마 파일의 SHA256이 일치하지 않습니다. 기존 파일과 설정을 보존했습니다.");
    }
    private static string Hash(Stream stream) => Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    private static bool SamePath(string a, string b) => string.Equals(Path.TrimEndingDirectorySeparator(a), Path.TrimEndingDirectorySeparator(b), StringComparison.OrdinalIgnoreCase);
    private static void RejectLinks(string candidate) => AtomicFile.RejectLinks(candidate, "테마 보관 경로에 파일 연결을 사용할 수 없습니다.");
}
