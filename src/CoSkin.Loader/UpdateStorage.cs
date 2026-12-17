namespace CoSkin;

/// <summary>Best-effort cleanup of abandoned update downloads, tickets and stages.</summary>
internal static class UpdateStorage
{
    /// <summary>Held open by whoever works in an update folder (the resident's download
    /// and ticket, the update worker); a held folder is never deleted.</summary>
    internal const string ClaimFile = "coskin-update.lock";

    /// <summary>Marks <paramref name="directory"/> as in use until the returned stream is disposed.
    /// Several holders may share a claim (the resident hands its ticket to the worker).</summary>
    internal static FileStream Claim(string directory)
    {
        AtomicFile.RejectLinks(directory, "업데이트 경로에 파일 연결을 사용할 수 없습니다.");
        return new FileStream(Path.Combine(directory, ClaimFile), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
    }

    /// <summary>True while any process holds the folder's claim; unknown counts as in use.</summary>
    internal static bool InUse(string directory)
    {
        var claim = Path.Combine(directory, ClaimFile);
        if (!File.Exists(claim)) return false;
        try
        {
            using (new FileStream(claim, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
            return false;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return true; }
    }

    /// <summary>Deletes an update folder unless a link lies anywhere on its path or a job still holds it.</summary>
    internal static void TryDelete(string directory)
    {
        try
        {
            if (!Directory.Exists(directory)) return;
            AtomicFile.RejectLinks(directory, "업데이트 경로에 파일 연결을 사용할 수 없습니다.");
            if (InUse(directory))
            {
                DiagnosticLog.Record("update-cleanup", reason: "in-use=" + Path.GetFileName(directory));
                return;
            }
            Directory.Delete(directory, true);
        }
        catch (Exception error) { DiagnosticLog.Record("update-cleanup", error); }
    }

    /// <summary>Deletes update working folders untouched for longer than <paramref name="age"/>.</summary>
    internal static int Sweep(string root, TimeSpan age, DateTime nowUtc)
    {
        if (!Directory.Exists(root)) return 0;
        // A link anywhere on the way would send the deletes somewhere else.
        try { AtomicFile.RejectLinks(root, "link"); }
        catch (Exception error) when (error is InvalidDataException or IOException or UnauthorizedAccessException)
        {
            DiagnosticLog.Record("update-cleanup", error, reason: "root");
            return 0;
        }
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

/// <summary>How the resident waits for an update worker to become ready.</summary>
internal static class UpdatePreparation
{
    /// <summary>
    /// Waits for the worker's ready file. Running past <paramref name="limit"/> is a
    /// failed preparation (<see cref="TimeoutException"/>); only <paramref name="stopping"/>
    /// means the resident itself is shutting down.
    /// </summary>
    internal static async Task WaitForReady(string readyPath, Func<bool> exited, TimeSpan limit, CancellationToken stopping)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stopping);
        deadline.CancelAfter(limit);
        try
        {
            while (!File.Exists(readyPath))
            {
                if (exited()) throw new IOException("업데이트 작업이 준비 전에 종료되었습니다.");
                await Task.Delay(100, deadline.Token);
            }
        }
        catch (OperationCanceledException) when (!stopping.IsCancellationRequested)
        {
            throw new TimeoutException("업데이트 작업이 제한 시간 안에 준비되지 않았습니다.");
        }
    }

    /// <summary>Every failure after the ticket exists counts, except the resident shutting down.</summary>
    internal static bool CountsAsFailure(Exception error, bool stopping) => !(stopping && error is OperationCanceledException);
}
