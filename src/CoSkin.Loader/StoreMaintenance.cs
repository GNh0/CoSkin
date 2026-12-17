using System.Text.RegularExpressions;

namespace CoSkin;

/// <summary>
/// Removes store folders that the running build can no longer use. Everything
/// here is a cache CoSkin recreates on demand; user themes, revisions and
/// assets are never touched.
/// </summary>
internal static class StoreMaintenance
{
    /// <summary>
    /// The copied Codex runtime exists only for the legacy launch path, which a
    /// build with the native bridge never takes. Each copy is about 2 GB and a
    /// Codex update left the old one behind forever.
    /// </summary>
    internal static int SweepRuntimeCopies(string store, bool nativeAvailable, string? keepVersion = null)
    {
        if (!nativeAvailable && keepVersion is null) return 0;
        var root = Path.Combine(Path.GetFullPath(store), "runtime");
        if (RunningFrom(root)) return 0;
        var removed = 0;
        foreach (var directory in Enumerate(root))
        {
            var name = Path.GetFileName(directory);
            if (!Regex.IsMatch(name, @"^\d+(\.\d+){1,3}(\.staging-[0-9a-f]{32})?$", RegexOptions.CultureInvariant)) continue;
            if (!nativeAvailable && string.Equals(name, keepVersion, StringComparison.OrdinalIgnoreCase)) continue;
            if (Delete(directory)) removed++;
        }
        return removed;
    }

    /// <summary>Old native bridge folders; one still loaded into a running Codex stays locked and is kept.</summary>
    internal static int SweepNativeModules(string store, string currentHash)
    {
        var root = Path.Combine(Path.GetFullPath(store), "native");
        var removed = 0;
        foreach (var directory in Enumerate(root))
        {
            var name = Path.GetFileName(directory);
            if (!Regex.IsMatch(name, "^[0-9A-F]{64}$", RegexOptions.CultureInvariant) ||
                string.Equals(name, currentHash, StringComparison.OrdinalIgnoreCase)) continue;
            if (Delete(directory)) removed++;
        }
        return removed;
    }

    /// <summary>A Codex started from a copy keeps only its executables locked; deleting around it would break it.</summary>
    private static bool RunningFrom(string root)
    {
        var prefix = Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar;
        foreach (var process in System.Diagnostics.Process.GetProcessesByName("ChatGPT"))
            using (process)
            {
                try
                {
                    if (process.MainModule?.FileName?.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) == true) return true;
                }
                catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException or NotSupportedException)
                {
                    return true; // Unknown means keep.
                }
            }
        return false;
    }

    private static IEnumerable<string> Enumerate(string root)
    {
        if (!Directory.Exists(root)) return [];
        // A link anywhere on the path (the store folder included) would send the deletes elsewhere.
        try
        {
            AtomicFile.RejectLinks(root, "link");
            return Directory.GetDirectories(root);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            DiagnosticLog.Record("store-maintenance", error, reason: "root");
            return [];
        }
    }

    private static bool Delete(string directory)
    {
        try
        {
            if (new DirectoryInfo(directory).Attributes.HasFlag(FileAttributes.ReparsePoint)) return false;
            Directory.Delete(directory, recursive: true);
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            DiagnosticLog.Record("store-maintenance", error);
            return false;
        }
    }
}
