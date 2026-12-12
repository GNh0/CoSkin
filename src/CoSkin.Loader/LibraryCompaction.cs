using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
namespace CoSkin;

internal sealed record LibraryCompactionResult(int Revisions, int Assets, long Bytes, string? Backup, string? AssetBackup, int PrunedBackups, string? Skipped = null);

/// <summary>
/// Moves theme data that nothing can reach any more into a dated backup folder:
/// files of deleted themes, saved versions that are neither the latest nor
/// applied nor the base of a draft, and assets only those files used.
/// A read of a moved file restores it from the backup (<see cref="RestoreFromCompaction"/>),
/// and backups are removed after <see cref="CompactionBackupRetention"/>.
/// Anything uncertain stops the pass: nothing moves unless every file that
/// stays could be read and every reference could be resolved.
/// </summary>
internal sealed partial class Library
{
    internal const string CompactionBackupFolder = "Cleanup Backup";
    // Assets are backed up beside the asset folder so the move never crosses drives.
    internal const string AssetBackupFolder = ".coskin-cleanup-backup";
    // A custom asset folder can be shared by several stores (a test store, a
    // second profile). Only the store named in this marker may clean it.
    internal const string AssetOwnerMarker = ".coskin-store-id";
    internal const string BackupManifest = "manifest.json";
    internal static readonly TimeSpan CompactionBackupRetention = TimeSpan.FromDays(30);
    // An asset written this recently may belong to an edit that is not saved yet.
    internal static readonly TimeSpan CompactionAssetGrace = TimeSpan.FromDays(1);
    private const string BackupStampFormat = "yyyyMMdd-HHmmss";
    private static readonly Regex RevisionFileName = new("^revision-([0-9A-Za-z._-]+)-([0-9]+)\\.json$", RegexOptions.CultureInvariant);
    private static readonly Regex ThemeKey = new("^[0-9A-Za-z._-]{1,128}$", RegexOptions.CultureInvariant);
    private static readonly Regex AssetFileName = new("^([a-f0-9]{64})\\.bin$", RegexOptions.CultureInvariant);
    private static readonly Regex HashValue = new("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);

    internal async Task<LibraryCompactionResult> Compact(DateTimeOffset nowUtc)
    {
        await gate.WaitAsync();
        try { return CompactLocked(nowUtc); }
        finally { gate.Release(); }
    }

    private LibraryCompactionResult CompactLocked(DateTimeOffset nowUtc)
    {
        LibraryCompactionResult Skip(string reason, Exception? error = null)
        {
            DiagnosticLog.Record("library-compaction-skipped", error, reason: reason);
            return new LibraryCompactionResult(0, 0, 0, null, null, 0, reason);
        }
        if (!File.Exists(FilePath("library.json"))) return Skip("no-library");
        var state = State();
        var themes = state["themes"] as JsonObject;
        // An empty library next to revision files more likely means a damaged
        // record than a user who deleted everything. Leave it alone.
        if (themes is null || themes.Count == 0) return Skip("empty-library");

        var keep = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string? KeyOf(string? id) => id is not null && themes[id]?["key"] is JsonValue key && key.TryGetValue<string>(out var text) ? text : null;
        bool Keep(string? key, JsonNode? revision)
        {
            if (key is null || !ThemeKey.IsMatch(key) || revision is not JsonValue value || !value.TryGetValue<int>(out var number) || number < 1)
                return false;
            keep.Add($"revision-{key}-{number}.json");
            return true;
        }
        foreach (var theme in themes)
        {
            var key = theme.Value?["key"] is JsonValue keyValue && keyValue.TryGetValue<string>(out var text) ? text : null;
            if (!Keep(key, theme.Value?["revision"])) return Skip("theme=" + theme.Key);
            keys.Add(key!);
        }
        foreach (var binding in state["bindings"] as JsonObject ?? [])
        {
            var id = binding.Value?["id"] is JsonValue idValue && idValue.TryGetValue<string>(out var text) ? text : null;
            if (!Keep(KeyOf(id), binding.Value?["revision"])) return Skip("binding=" + binding.Key);
        }

        var referenced = new HashSet<string>(StringComparer.Ordinal);
        CollectHashes(state, referenced);
        // Drafts may point at a saved version and at uploaded assets that no
        // saved version uses yet. One unreadable draft stops the whole pass.
        var draftFiles = new List<string>();
        var draftDirectory = FilePath("drafts");
        if (Directory.Exists(draftDirectory)) draftFiles.AddRange(Directory.EnumerateFiles(draftDirectory, "*.json"));
        if (File.Exists(FilePath("draft.json"))) draftFiles.Add(FilePath("draft.json"));
        foreach (var draftFile in draftFiles)
        {
            JsonNode draft;
            try { draft = JsonContract.Read(File.ReadAllBytes(draftFile)); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
            { return Skip("draft=" + Path.GetFileName(draftFile), error); }
            var themeId = draft["id"] is JsonValue id && id.TryGetValue<string>(out var text) ? text : null;
            // A draft of a theme that still exists must name its base version.
            if (KeyOf(themeId) is string draftKey && !Keep(draftKey, draft["baseRevision"]))
                return Skip("draft=" + Path.GetFileName(draftFile));
            CollectHashes(draft, referenced);
        }

        // Every version that stays must exist and be readable before anything moves.
        foreach (var name in keep)
        {
            var path = FilePath(name);
            if (!File.Exists(path)) return Skip("missing=" + name);
            try
            {
                var document = JsonContract.Read(File.ReadAllBytes(path));
                if (document["assets"] is not JsonObject) return Skip("assets=" + name);
                CollectHashes(document, referenced);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
            { return Skip("revision=" + name, error); }
        }

        // Expired backups go only once the library itself is known to be sound:
        // a damaged library may still need them.
        var backupParent = FilePath(CompactionBackupFolder);
        var assetDirectory = assetStorage.CurrentPath;
        var assetBackupParent = Path.Combine(assetDirectory, AssetBackupFolder);
        var ownsAssets = OwnsAssetFolder(assetDirectory);
        var pruned = PruneCompactionBackups(backupParent, nowUtc) + (ownsAssets ? PruneCompactionBackups(assetBackupParent, nowUtc) : 0);

        var stamp = nowUtc.ToLocalTime().ToString(BackupStampFormat, CultureInfo.InvariantCulture);
        var backup = Path.Combine(backupParent, stamp);
        var assetBackup = Path.Combine(assetBackupParent, stamp);
        var revisionMoves = new JsonArray();
        var assetMoves = new JsonArray();
        long bytes = 0;
        bool Move(string source, string target, JsonArray record, string reason)
        {
            try
            {
                Directory.CreateDirectory(target);
                var length = new FileInfo(source).Length;
                var name = Path.GetFileName(source);
                File.Move(source, Path.Combine(target, name), overwrite: false);
                bytes += length;
                record.Add(new JsonObject { ["name"] = name, ["from"] = Path.GetDirectoryName(source), ["reason"] = reason, ["bytes"] = length });
                return true;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                DiagnosticLog.Record("library-compaction", error, reason: Path.GetFileName(source));
                return false;
            }
        }
        foreach (var path in Directory.EnumerateFiles(root, "revision-*.json"))
        {
            var name = Path.GetFileName(path);
            var match = RevisionFileName.Match(name);
            if (!match.Success || keep.Contains(name)) continue;
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) continue;
            Move(path, backup, revisionMoves, keys.Contains(match.Groups[1].Value) ? "superseded" : "deleted-theme");
        }
        WriteBackupManifest(backup, revisionMoves, nowUtc);

        if (ownsAssets)
        {
            foreach (var path in Directory.EnumerateFiles(assetDirectory, "*.bin"))
            {
                var match = AssetFileName.Match(Path.GetFileName(path));
                if (!match.Success || referenced.Contains(match.Groups[1].Value)) continue;
                var info = new FileInfo(path);
                if (info.Attributes.HasFlag(FileAttributes.ReparsePoint) || nowUtc - info.LastWriteTimeUtc < CompactionAssetGrace) continue;
                Move(path, assetBackup, assetMoves, "unreferenced");
            }
            WriteBackupManifest(assetBackup, assetMoves, nowUtc);
        }
        return new LibraryCompactionResult(revisionMoves.Count, assetMoves.Count, bytes,
            revisionMoves.Count > 0 ? backup : null, assetMoves.Count > 0 ? assetBackup : null, pruned,
            ownsAssets ? null : "asset-folder-not-owned");
    }

    /// <summary>
    /// The store's default folder is always its own. A custom folder is claimed
    /// by the first store that cleans it; a folder claimed by another store, or
    /// one that is not a plain local directory, is never cleaned.
    /// </summary>
    private bool OwnsAssetFolder(string assetDirectory)
    {
        if (!Directory.Exists(assetDirectory) || File.GetAttributes(assetDirectory).HasFlag(FileAttributes.ReparsePoint)) return false;
        if (string.Equals(Path.GetFullPath(assetDirectory), Path.GetFullPath(assetStorage.DefaultPath), StringComparison.OrdinalIgnoreCase)) return true;
        if (assetDirectory.StartsWith("\\\\", StringComparison.Ordinal)) return false;
        var marker = Path.Combine(assetDirectory, AssetOwnerMarker);
        var id = StoreId();
        if (File.Exists(marker))
            return string.Equals(File.ReadAllText(marker).Trim(), id, StringComparison.Ordinal);
        AtomicFile.Write(marker, System.Text.Encoding.UTF8.GetBytes(id));
        // Claimed now; clean from the next start so a store that shares the
        // folder without knowing it has had a chance to see the marker first.
        return false;
    }

    private string StoreId()
    {
        var path = FilePath("store-id");
        if (File.Exists(path) && Guid.TryParseExact(File.ReadAllText(path).Trim(), "N", out var existing)) return existing.ToString("N");
        var id = Guid.NewGuid().ToString("N");
        AtomicFile.Write(path, System.Text.Encoding.UTF8.GetBytes(id));
        return id;
    }

    private static void WriteBackupManifest(string backup, JsonArray moves, DateTimeOffset nowUtc)
    {
        if (moves.Count == 0) return;
        var path = Path.Combine(backup, BackupManifest);
        // Two passes in the same second share a folder: keep the earlier record.
        try
        {
            if (File.Exists(path) && JsonContract.Read(File.ReadAllBytes(path))["files"] is JsonArray earlier)
                moves = new JsonArray([.. earlier.Select(item => item?.DeepClone()), .. moves.Select(item => item?.DeepClone())]);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
        { DiagnosticLog.Record("library-compaction", error, reason: "manifest"); }
        var manifest = new JsonObject
        {
            ["format"] = "coskin.cleanup-backup",
            ["formatVersion"] = 1,
            ["createdUtc"] = nowUtc.ToString("O"),
            ["note"] = "CoSkin restores a file from here automatically when it is needed. To restore by hand, move the file back to 'from'.",
            ["files"] = moves,
        };
        AtomicFile.Write(path, System.Text.Encoding.UTF8.GetBytes(manifest.ToJsonString(new System.Text.Json.JsonSerializerOptions { WriteIndented = true })));
    }

    /// <summary>Moves a cleaned-up file back to <paramref name="destination"/> if a backup holds it.</summary>
    private static bool RestoreFromCompaction(string backupParent, string destination)
    {
        if (File.Exists(destination) || !Directory.Exists(backupParent)) return false;
        var name = Path.GetFileName(destination);
        foreach (var directory in new DirectoryInfo(backupParent).EnumerateDirectories().OrderByDescending(d => d.Name, StringComparer.Ordinal))
        {
            if (directory.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
            var candidate = Path.Combine(directory.FullName, name);
            if (!File.Exists(candidate)) continue;
            try
            {
                File.Move(candidate, destination, overwrite: false);
                DiagnosticLog.Record("library-compaction-restored", reason: name);
                return true;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                DiagnosticLog.Record("library-compaction-restore", error, reason: name);
                return File.Exists(destination);
            }
        }
        return false;
    }

    private string RevisionPath(string name)
    {
        var path = FilePath(name);
        RestoreFromCompaction(FilePath(CompactionBackupFolder), path);
        return path;
    }

    private string AssetPath(string hash)
    {
        var path = assetStorage.PathForHash(hash);
        RestoreFromCompaction(Path.Combine(Path.GetDirectoryName(path)!, AssetBackupFolder), path);
        return path;
    }

    private static void CollectHashes(JsonNode? node, HashSet<string> hashes)
    {
        switch (node)
        {
            case JsonObject value:
                foreach (var property in value) CollectHashes(property.Value, hashes);
                break;
            case JsonArray items:
                foreach (var item in items) CollectHashes(item, hashes);
                break;
            case JsonValue leaf when leaf.TryGetValue<string>(out var text) && HashValue.IsMatch(text):
                hashes.Add(text);
                break;
        }
    }

    private static int PruneCompactionBackups(string backupParent, DateTimeOffset nowUtc)
    {
        if (!Directory.Exists(backupParent) || new DirectoryInfo(backupParent).Attributes.HasFlag(FileAttributes.ReparsePoint)) return 0;
        var pruned = 0;
        foreach (var directory in new DirectoryInfo(backupParent).EnumerateDirectories())
        {
            if (directory.Attributes.HasFlag(FileAttributes.ReparsePoint) ||
                !DateTime.TryParseExact(directory.Name, BackupStampFormat, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out var created) ||
                nowUtc - new DateTimeOffset(created) < CompactionBackupRetention) continue;
            // Only folders this feature wrote: a manifest, files and nothing nested.
            if (!File.Exists(Path.Combine(directory.FullName, BackupManifest)) || directory.EnumerateDirectories().Any()) continue;
            try { directory.Delete(recursive: true); pruned++; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            { DiagnosticLog.Record("library-compaction", error, reason: "backup=" + directory.Name); }
        }
        return pruned;
    }
}
