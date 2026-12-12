namespace CoSkin;

/// <summary>
/// How long a renderer that missed a reply sits out of the scan loop. A single
/// slow reply usually means Codex was busy (streaming, layout), not that the
/// window is gone, so the first misses retry on the next 2s scan and only a
/// run of consecutive misses backs off, capped at 30s.
/// </summary>
internal static class RendererRetryPolicy
{
    internal const int ToleratedMisses = 2;
    internal static readonly TimeSpan Maximum = TimeSpan.FromSeconds(30);

    internal static TimeSpan Delay(int consecutiveMisses)
    {
        if (consecutiveMisses <= ToleratedMisses) return TimeSpan.Zero;
        var steps = Math.Min(4, consecutiveMisses - ToleratedMisses - 1);
        var delay = TimeSpan.FromSeconds(5 * (1 << steps));
        return delay < Maximum ? delay : Maximum;
    }

    internal static DateTimeOffset RecordMiss(IDictionary<string, int> misses, string id, DateTimeOffset now)
    {
        var count = misses.TryGetValue(id, out var previous) ? previous + 1 : 1;
        misses[id] = count;
        return now + Delay(count);
    }
}
