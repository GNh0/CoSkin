using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
namespace CoSkin;

internal sealed record LibraryCompactionResult(int Revisions, int Assets, long Bytes, string? Backup, string? AssetBackup, int PrunedBackups, string? Skipped = null, int Restored = 0);

/// <summary>
/// Moves data nothing can reach any more into a dated backup folder: saved
/// versions of deleted themes, and assets that no version of a remaining theme,
/// no draft and no library record names. Every version of a theme that still
/// exists can be opened, applied and exported, so its whole history stays where
/// it is for good; a version or asset an earlier cleanup set aside is moved back.
/// Nothing moves unless the whole store checks out: every version of every theme,
/// every binding and draft, and every asset they name must be present and readable.
/// Each backup folder records what it is about to receive before a file moves, so a
/// pass cut short is completed on the next start, and pruning removes only files
/// that record names and nothing still needs. Backups of orphaned data are removed
/// after <see cref="CompactionBackupRetention"/>.
/// </summary>
internal sealed partial class Library
{
    internal const string CompactionBackupFolder = "Cleanup Backup";
    // Assets are backed up beside the asset folder so the move never crosses drives.
    internal const string AssetBackupFolder = ".coskin-cleanup-backup";
    // A store that adopts a folder in its settings leaves its id (or "shared") here,
    // so the store whose own folder it is stops cleaning it.
    internal const string AssetOwnerMarker = ".coskin-store-id";
    internal const string BackupManifest = "manifest.json";
    internal static readonly TimeSpan CompactionBackupRetention = TimeSpan.FromDays(30);
    // An asset written this recently may belong to an edit that is not saved yet.
    internal static readonly TimeSpan CompactionAssetGrace = TimeSpan.FromDays(1);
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
        var restored = 0;
        LibraryCompactionResult Skip(string reason, Exception? error = null)
        {
            DiagnosticLog.Record("library-compaction-skipped", error, reason: reason);
            return new LibraryCompactionResult(0, 0, 0, null, null, 0, reason, restored);
        }
        if (!File.Exists(FilePath("library.json"))) return Skip("no-library");
        string assetDirectory;
        try { assetDirectory = assetStorage.CurrentPath; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or ArgumentException or NotSupportedException)
        { return Skip("asset-folder", error); }
        var backupParent = FilePath(CompactionBackupFolder);
        var assetBackupParent = Path.Combine(assetDirectory, AssetBackupFolder);
        var ownsAssets = OwnsAssetFolder(assetDirectory);
        // A pass cut short by a crash or power loss is completed before anything else.
        CleanupBackup.Recover(backupParent);
        if (ownsAssets) CleanupBackup.Recover(assetBackupParent);

        JsonObject state;
        try { state = State(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException or InvalidOperationException)
        { return Skip("library", error); }
        // An empty library next to revision files more likely means a damaged
        // record than a user who deleted everything. Leave it alone.
        if (state["themes"] is not JsonObject themes || themes.Count == 0) return Skip("empty-library");

        // Every theme that exists keeps every version it ever saved.
        var latest = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var theme in themes)
        {
            var key = theme.Value?["key"] is JsonValue keyValue && keyValue.TryGetValue<string>(out var text) ? text : null;
            if (key is null || !ThemeKey.IsMatch(key) || !TryRevision(theme.Value?["revision"], out var number) || !latest.TryAdd(key, number))
                return Skip("theme=" + theme.Key);
        }
        int? LatestOf(string? id) => id is not null && themes[id]?["key"] is JsonValue key && key.TryGetValue<string>(out var text) && latest.TryGetValue(text, out var number) ? number : null;
        foreach (var binding in state["bindings"] as JsonObject ?? [])
        {
            var id = binding.Value?["id"] is JsonValue idValue && idValue.TryGetValue<string>(out var text) ? text : null;
            if (LatestOf(id) is not int newest || !TryRevision(binding.Value?["revision"], out var number) || number > newest)
                return Skip("binding=" + binding.Key);
        }

        // "referenced" is every hash-shaped value anywhere (kept, never moved);
        // "required" are the asset lists, whose files must exist before anything moves.
        var referenced = new HashSet<string>(StringComparer.Ordinal);
        var required = new HashSet<string>(StringComparer.Ordinal);
        CollectHashes(state, referenced);
        // Drafts may point at a saved version and at uploaded assets that no
        // saved version uses yet. One unreadable draft stops the whole pass.
        var draftFiles = new List<string>();
        var draftDirectory = FilePath("drafts");
        try
        {
            if (Directory.Exists(draftDirectory)) draftFiles.AddRange(Directory.EnumerateFiles(draftDirectory, "*.json"));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return Skip("drafts", error); }
        if (File.Exists(FilePath("draft.json"))) draftFiles.Add(FilePath("draft.json"));
        foreach (var draftFile in draftFiles)
        {
            JsonNode draft;
            try { draft = JsonContract.Read(File.ReadAllBytes(draftFile)); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
            { return Skip("draft=" + Path.GetFileName(draftFile), error); }
            var themeId = draft["id"] is JsonValue id && id.TryGetValue<string>(out var text) ? text : null;
            // A draft of a theme that still exists must name one of its versions.
            if (LatestOf(themeId) is int newest && (!TryRevision(draft["baseRevision"], out var baseRevision) || baseRevision > newest))
                return Skip("draft=" + Path.GetFileName(draftFile));
            if (draft["document"] is JsonObject document && document["assets"] is not null && !Required(document["assets"], required))
                return Skip("draft-assets=" + Path.GetFileName(draftFile));
            CollectHashes(draft, referenced);
        }

        // Every version of every theme must be present and readable. One an
        // earlier cleanup set aside is moved back first.
        foreach (var (key, newest) in latest)
            for (var number = 1; number <= newest; number++)
            {
                var name = $"revision-{key}-{number}.json";
                var path = FilePath(name);
                if (!File.Exists(path) && RestoreFromCompaction(backupParent, path)) restored++;
                if (!File.Exists(path)) return Skip("missing=" + name);
                try
                {
                    if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) return Skip("link=" + name);
                    var document = JsonContract.Read(File.ReadAllBytes(path));
                    if (!Required(document["assets"], required)) return Skip("assets=" + name);
                    CollectHashes(document, referenced);
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
                { return Skip("revision=" + name, error); }
            }

        // Every asset those name must be a plain file in the current folder. One an
        // earlier cleanup set aside comes back even from a folder this store does not
        // own: putting back a file whose content matches its name removes nothing.
        foreach (var hash in required)
        {
            var path = Path.Combine(assetDirectory, hash + ".bin");
            if (!File.Exists(path) && RestoreFromCompaction(assetBackupParent, path, hash)) restored++;
            try
            {
                if (!File.Exists(path) || File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) return Skip("asset=" + hash);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return Skip("asset=" + hash, error); }
        }
        foreach (var hash in required) referenced.Add(hash);

        // Expired backups go only once the library itself is known to be sound,
        // and only files of deleted themes and assets nothing names.
        bool DeletedRevision(string name) => RevisionFileName.Match(name) is { Success: true } match && !latest.ContainsKey(match.Groups[1].Value);
        bool UnusedAsset(string name) => AssetFileName.Match(name) is { Success: true } match && !referenced.Contains(match.Groups[1].Value);
        var pruned = CleanupBackup.Prune(backupParent, nowUtc, DeletedRevision) +
            (ownsAssets ? CleanupBackup.Prune(assetBackupParent, nowUtc, UnusedAsset) : 0);

        var revisionPlan = new List<string>();
        foreach (var path in Directory.EnumerateFiles(root, "revision-*.json"))
        {
            if (!DeletedRevision(Path.GetFileName(path)) || File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) continue;
            revisionPlan.Add(path);
        }
        var assetPlan = new List<string>();
        if (ownsAssets)
            foreach (var path in Directory.EnumerateFiles(assetDirectory, "*.bin"))
            {
                if (!UnusedAsset(Path.GetFileName(path))) continue;
                var info = new FileInfo(path);
                if (info.Attributes.HasFlag(FileAttributes.ReparsePoint) || nowUtc - info.LastWriteTimeUtc < CompactionAssetGrace) continue;
                assetPlan.Add(path);
            }
        if (revisionPlan.Count + assetPlan.Count == 0)
            return new LibraryCompactionResult(0, 0, 0, null, null, pruned, ownsAssets ? null : "asset-folder-not-owned", restored);

        var stamp = CleanupBackup.NewStamp(nowUtc, backupParent, assetBackupParent);
        var backup = Path.Combine(backupParent, stamp);
        var assetBackup = Path.Combine(assetBackupParent, stamp);
        long bytes = 0;
        var revisions = CleanupBackup.Move(revisionPlan, backup, "deleted-theme", nowUtc, ref bytes);
        var assets = CleanupBackup.Move(assetPlan, assetBackup, "unreferenced", nowUtc, ref bytes);
        return new LibraryCompactionResult(revisions, assets, bytes,
            revisions > 0 ? backup : null, assets > 0 ? assetBackup : null, pruned,
            ownsAssets ? null : "asset-folder-not-owned", restored);
    }

    private static bool TryRevision(JsonNode? node, out int number)
    {
        number = 0;
        return node is JsonValue value && value.TryGetValue(out number) && number >= 1;
    }

    /// <summary>Adds an asset list's hashes; false when the list is not one.</summary>
    private static bool Required(JsonNode? assets, HashSet<string> required)
    {
        if (assets is not JsonObject list) return false;
        foreach (var asset in list)
        {
            if (asset.Value is not JsonValue value || !value.TryGetValue<string>(out var hash) || !HashValue.IsMatch(hash)) return false;
            required.Add(hash);
        }
        return true;
    }

    /// <summary>
    /// Only the store's own folder is cleaned. A folder chosen in settings may be
    /// shared with another store, another Windows account or an older CoSkin that
    /// cannot restore anything, and nothing here can prove it is not; its assets
    /// are never moved. The own folder is left alone too once another store has
    /// adopted it (its mark), or when any part of its path is a link.
    /// </summary>
    private bool OwnsAssetFolder(string assetDirectory)
    {
        try
        {
            if (!string.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(assetDirectory)), Path.TrimEndingDirectorySeparator(assetStorage.DefaultPath), StringComparison.OrdinalIgnoreCase))
                return false;
            AtomicFile.RejectLinks(assetDirectory, "link");
            if (!Directory.Exists(assetDirectory)) return false;
            var marker = Path.Combine(assetDirectory, AssetOwnerMarker);
            return !File.Exists(marker) || string.Equals(File.ReadAllText(marker).Trim(), StoreId(), StringComparison.Ordinal);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or ArgumentException or NotSupportedException)
        {
            DiagnosticLog.Record("library-compaction", error, reason: "asset-owner");
            return false;
        }
    }

    private string StoreId() => AssetStorageLocation.StoreIdentity(root);

    /// <summary>
    /// Moves a cleaned-up file back to <paramref name="destination"/> if a backup holds it.
    /// An asset comes back only when its content still matches its name.
    /// </summary>
    private static bool RestoreFromCompaction(string backupParent, string destination, string? hash = null)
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
                if (File.GetAttributes(candidate).HasFlag(FileAttributes.ReparsePoint)) continue;
                if (hash is not null)
                {
                    using var input = new FileStream(candidate, FileMode.Open, FileAccess.Read, FileShare.Read);
                    if (!string.Equals(Convert.ToHexString(SHA256.HashData(input)), hash, StringComparison.OrdinalIgnoreCase))
                    {
                        DiagnosticLog.Record("library-compaction-restore", reason: "hash=" + name);
                        continue;
                    }
                }
                File.Move(candidate, destination, overwrite: false);
                DiagnosticLog.Record("library-compaction-restored", reason: name);
                return true;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                DiagnosticLog.Record("library-compaction-restore", error, reason: name);
                if (File.Exists(destination)) return true;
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
        RestoreFromCompaction(Path.Combine(Path.GetDirectoryName(path)!, AssetBackupFolder), path, hash);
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
}

/// <summary>
/// The dated folders cleanup moves files into. Each holds a manifest naming the
/// files it holds; it is written before the first move ("complete": false) so a
/// crash never leaves a file the record does not name, and completed afterwards.
/// </summary>
internal static class CleanupBackup
{
    internal const string Format = "coskin.cleanup-backup";
    private const string StampFormat = "yyyyMMdd-HHmmss";
    private static readonly Regex Stamp = new("^([0-9]{8}-[0-9]{6})(-[0-9]{1,4})?$", RegexOptions.CultureInvariant);
    private const string Note = "CoSkin restores a file from here automatically when it is needed. To restore by hand, move the file back to 'from'.";

    /// <summary>A folder name free in every parent: two passes in one second never share a folder.</summary>
    internal static string NewStamp(DateTimeOffset nowUtc, params string[] parents)
    {
        var stamp = nowUtc.ToLocalTime().ToString(StampFormat, CultureInfo.InvariantCulture);
        var name = stamp;
        for (var n = 2; parents.Any(parent => Directory.Exists(Path.Combine(parent, name)) || File.Exists(Path.Combine(parent, name))); n++)
            name = stamp + "-" + n.ToString(CultureInfo.InvariantCulture);
        return name;
    }

    /// <summary>Moves <paramref name="sources"/> into <paramref name="backup"/>, recording them first.</summary>
    internal static int Move(IReadOnlyList<string> sources, string backup, string reason, DateTimeOffset nowUtc, ref long bytes)
    {
        if (sources.Count == 0) return 0;
        var planned = new JsonArray();
        foreach (var source in sources)
            planned.Add(Entry(Path.GetFileName(source), Path.GetDirectoryName(source)!, reason, SafeLength(source)));
        try
        {
            Directory.CreateDirectory(backup);
            Write(backup, planned, nowUtc, complete: false);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            DiagnosticLog.Record("library-compaction", error, reason: "journal");
            return 0;
        }
        var moved = new JsonArray();
        foreach (var source in sources)
        {
            var name = Path.GetFileName(source);
            try
            {
                var length = new FileInfo(source).Length;
                File.Move(source, Path.Combine(backup, name), overwrite: false);
                bytes += length;
                moved.Add(Entry(name, Path.GetDirectoryName(source)!, reason, length));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            { DiagnosticLog.Record("library-compaction", error, reason: name); }
        }
        Finish(backup, moved, nowUtc);
        return moved.Count;
    }

    /// <summary>Completes manifests a crash left open: they keep only the files that did move.</summary>
    internal static void Recover(string parent)
    {
        foreach (var directory in Folders(parent))
        {
            var manifest = Read(directory.FullName);
            if (manifest is null || manifest["complete"] is not JsonValue complete || !complete.TryGetValue<bool>(out var done) || done) continue;
            var present = new JsonArray();
            foreach (var entry in Entries(manifest))
                if (File.Exists(Path.Combine(directory.FullName, entry.Name))) present.Add(entry.Node.DeepClone());
            DateTimeOffset.TryParse(manifest["createdUtc"]?.GetValue<string>(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var created);
            Finish(directory.FullName, present, created == default ? DateTimeOffset.UtcNow : created);
            DiagnosticLog.Record("library-compaction-recovered", reason: directory.Name + " files=" + present.Count);
        }
    }

    /// <summary>
    /// Removes, from folders older than the retention, the files their manifest
    /// names and <paramref name="deletable"/> allows. A folder goes only once
    /// nothing is left in it; a file the manifest does not name is never touched.
    /// </summary>
    internal static int Prune(string parent, DateTimeOffset nowUtc, Func<string, bool> deletable)
    {
        var pruned = 0;
        foreach (var directory in Folders(parent))
        {
            var match = Stamp.Match(directory.Name);
            if (!match.Success || !DateTime.TryParseExact(match.Groups[1].Value, StampFormat, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out var created) ||
                nowUtc - new DateTimeOffset(created) < Library.CompactionBackupRetention) continue;
            var manifest = Read(directory.FullName);
            // Only folders this feature wrote and finished.
            if (manifest is null || (manifest["complete"] is JsonValue complete && complete.TryGetValue<bool>(out var done) && !done)) continue;
            var kept = 0;
            foreach (var entry in Entries(manifest))
            {
                var path = Path.Combine(directory.FullName, entry.Name);
                if (!File.Exists(path)) continue;
                try
                {
                    if (!deletable(entry.Name) || File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) { kept++; continue; }
                    File.Delete(path);
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    kept++;
                    DiagnosticLog.Record("library-compaction", error, reason: "prune=" + entry.Name);
                }
            }
            if (kept > 0) continue;
            try
            {
                File.Delete(Path.Combine(directory.FullName, Library.BackupManifest));
                if (directory.EnumerateFileSystemInfos().Any())
                {
                    DiagnosticLog.Record("library-compaction", reason: "backup-kept=" + directory.Name);
                    continue;
                }
                directory.Delete(recursive: false);
                pruned++;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            { DiagnosticLog.Record("library-compaction", error, reason: "backup=" + directory.Name); }
        }
        return pruned;
    }

    /// <summary>Adds files copied into an existing or new backup folder to its manifest.</summary>
    internal static void Append(string backup, IEnumerable<JsonObject> entries, DateTimeOffset createdUtc)
    {
        var files = new JsonArray();
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (Read(backup) is JsonObject earlier)
            foreach (var entry in Entries(earlier))
                if (names.Add(entry.Name)) files.Add(entry.Node.DeepClone());
        foreach (var entry in entries)
            if (entry["name"]?.GetValue<string>() is string name && names.Add(name)) files.Add(entry);
        if (files.Count > 0) Write(backup, files, createdUtc, complete: true);
    }

    internal static IEnumerable<DirectoryInfo> Folders(string parent)
    {
        try
        {
            if (!Directory.Exists(parent)) return [];
            AtomicFile.RejectLinks(parent, "link");
            return new DirectoryInfo(parent).GetDirectories().Where(directory => !directory.Attributes.HasFlag(FileAttributes.ReparsePoint));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            DiagnosticLog.Record("library-compaction", error, reason: "backup-folder");
            return [];
        }
    }

    internal static JsonObject Entry(string name, string from, string reason, long bytes) =>
        new() { ["name"] = name, ["from"] = from, ["reason"] = reason, ["bytes"] = bytes };

    private static long SafeLength(string path)
    {
        try { return new FileInfo(path).Length; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return 0; }
    }

    private static void Finish(string backup, JsonArray moved, DateTimeOffset createdUtc)
    {
        try
        {
            if (moved.Count > 0) { Write(backup, moved, createdUtc, complete: true); return; }
            // Nothing moved: drop the record and the folder unless something else is in it.
            File.Delete(Path.Combine(backup, Library.BackupManifest));
            if (!Directory.EnumerateFileSystemEntries(backup).Any()) Directory.Delete(backup);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { DiagnosticLog.Record("library-compaction", error, reason: "manifest"); }
    }

    private static void Write(string backup, JsonArray files, DateTimeOffset createdUtc, bool complete)
    {
        var manifest = new JsonObject
        {
            ["format"] = Format,
            ["formatVersion"] = 1,
            ["createdUtc"] = createdUtc.ToString("O"),
            ["complete"] = complete,
            ["note"] = Note,
            ["files"] = files,
        };
        AtomicFile.Write(Path.Combine(backup, Library.BackupManifest), System.Text.Encoding.UTF8.GetBytes(manifest.ToJsonString(new System.Text.Json.JsonSerializerOptions { WriteIndented = true })));
    }

    private static JsonObject? Read(string backup)
    {
        var path = Path.Combine(backup, Library.BackupManifest);
        try
        {
            if (!File.Exists(path) || File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) return null;
            return JsonContract.Read(AtomicFile.Read(path, 16 * 1024 * 1024), 16 * 1024 * 1024) as JsonObject;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
        {
            DiagnosticLog.Record("library-compaction", error, reason: "manifest=" + Path.GetFileName(backup));
            return null;
        }
    }

    /// <summary>Entries whose name is a plain file name; anything else is ignored, never followed.</summary>
    private static IEnumerable<(string Name, JsonObject Node)> Entries(JsonObject manifest)
    {
        if (manifest["files"] is not JsonArray files) yield break;
        foreach (var item in files)
            if (item is JsonObject entry && entry["name"] is JsonValue value && value.TryGetValue<string>(out var name) &&
                name.Length is > 0 and < 256 && name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && name is not ("." or "..") &&
                !string.Equals(name, Library.BackupManifest, StringComparison.OrdinalIgnoreCase))
                yield return (name, entry);
    }
}
