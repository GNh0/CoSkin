namespace CoSkin;

/// <summary>The publisher has no CoSkin store to log into; shared sources record nothing here.</summary>
internal static class DiagnosticLog
{
    internal static void Record(string stage, Exception? error = null, int? requests = null, long? elapsedMs = null, int? targetPid = null, int? targetExitCode = null, string? reason = null) { }
}
