namespace CoSkin;

/// <summary>Best-effort cleanup of abandoned update downloads, tickets and stages.</summary>
internal static class UpdateStorage
{
    internal static void TryDelete(string directory)
    {
        try { if (Directory.Exists(directory)) Directory.Delete(directory, true); }
        catch (Exception error) { DiagnosticLog.Record("update-cleanup", error); }
    }

    /// <summary>Deletes update working folders untouched for longer than <paramref name="age"/>.</summary>
    internal static int Sweep(string root, TimeSpan age, DateTime nowUtc)
    {
        if (!Directory.Exists(root)) return 0;
        var removed = 0;
        foreach (var directory in Directory.EnumerateDirectories(root))
        {
            var info = new DirectoryInfo(directory);
            if ((info.Attributes & FileAttributes.ReparsePoint) != 0) continue;
            // Only folders the updater named: anything else in here is not ours to delete.
            if (!Guid.TryParseExact(info.Name, "N", out _)) continue;
            if (nowUtc - info.LastWriteTimeUtc < age) continue;
            TryDelete(directory);
            if (!Directory.Exists(directory)) removed++;
        }
        return removed;
    }
}
