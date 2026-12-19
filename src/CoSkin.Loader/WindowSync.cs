namespace CoSkin;

/// <summary>
/// Elapsed time from a monotonic source. Retry back-off and refresh schedules use
/// it so that a wall-clock change or a resume from sleep cannot expire or freeze them.
/// </summary>
internal static class MonotonicClock
{
    internal static TimeSpan Now => System.Diagnostics.Stopwatch.GetElapsedTime(0);
}

/// <summary>What one resident pass decided for every window, captured when the pass starts.</summary>
internal sealed record WindowPass(int Owner, int Port, NativeRendererSession? Native, string? AppVersion,
    int MaxConnected, int MaxPlaying, WindowCapacityPlan Plan, long Generation)
{
    internal bool SharedConnectionClosed => Native?.Main.IsClosed == true;
}

/// <summary>
/// Which windows hold a playback reservation. Windows sync concurrently, so
/// checking the budget and reserving a slot is one atomic step.
/// Two states per window: <em>scheduled</em> is the reservation that counts
/// against the budget (kept while a pause is unconfirmed); <em>acknowledged</em>
/// is what the renderer last confirmed, or unknown after a lost reply. Effects
/// are planned from the acknowledged state, so a pause whose reply was lost is
/// sent again instead of being assumed.
/// </summary>
internal sealed class PlaybackLedger
{
    private readonly object sync = new();
    private readonly Dictionary<string, (bool Scheduled, bool? Acknowledged)> playing = new(StringComparer.Ordinal);
    internal int PlayingCount { get { lock (sync) return playing.Count(pair => pair.Value.Scheduled); } }
    internal bool IsPlaying(string id) { lock (sync) return playing.TryGetValue(id, out var value) && value.Scheduled; }
    /// <summary>The state the renderer last confirmed; null when unknown or never sent.</summary>
    internal bool? Acknowledged(string id) { lock (sync) return playing.TryGetValue(id, out var value) ? value.Acknowledged : null; }
    /// <summary>The renderer confirmed <paramref name="value"/>: both states agree.</summary>
    internal void Set(string id, bool value) { lock (sync) playing[id] = (value, value); }
    /// <summary>A motion change was sent but not confirmed. Its reservation stays; the next sync sends the state again.</summary>
    internal void MarkUnknown(string id)
    {
        lock (sync)
            if (playing.TryGetValue(id, out var value)) playing[id] = (value.Scheduled, null);
    }
    internal void Remove(string id) { lock (sync) playing.Remove(id); }
    internal void Clear() { lock (sync) playing.Clear(); }
    /// <summary>
    /// A window may play when it wants to and either already holds a slot or a
    /// slot is free. The slot is reserved before the effect is sent, because its
    /// reply may be lost. <c>Previous</c> is the acknowledged state the effect is planned from.
    /// </summary>
    internal (bool Playing, bool? Previous) Reserve(string id, bool wanted, int maxPlaying)
    {
        lock (sync)
        {
            var known = playing.TryGetValue(id, out var value);
            var allowed = wanted && (value.Scheduled || playing.Count(pair => pair.Value.Scheduled) < maxPlaying);
            if (allowed) playing[id] = (true, known ? value.Acknowledged : null);
            return (allowed, known ? value.Acknowledged : null);
        }
    }
}

/// <summary>
/// At most one renderer injection per pass and never two at once. A window that
/// connects while an injection runs waits for a later pass.
/// </summary>
internal sealed class InjectionSlot
{
    private int usedThisPass;
    private int running;
    internal bool Busy => Volatile.Read(ref usedThisPass) != 0 || Volatile.Read(ref running) != 0;
    internal void BeginPass() => Volatile.Write(ref usedThisPass, 0);
    internal bool TryEnter()
    {
        if (Interlocked.CompareExchange(ref running, 1, 0) != 0) return false;
        if (Interlocked.CompareExchange(ref usedThisPass, 1, 0) == 0) return true;
        Volatile.Write(ref running, 0);
        return false;
    }
    internal void Exit() => Volatile.Write(ref running, 0);
}

/// <summary>Motion and visibility changes share one round trip.</summary>
internal readonly record struct WindowEffects(bool SendMotion, bool Paused, bool SendVisibility, bool Suspended, TimeSpan Timeout)
{
    internal bool IsEmpty => !SendMotion && !SendVisibility;
    /// <summary>
    /// A resync (new connection, reinjection, or a failed previous pass) sends
    /// both states again rather than trusting the last reservation. A
    /// just-injected renderer starts its first video and paint here; give that call room.
    /// </summary>
    internal static WindowEffects Plan(bool resync, bool? previousPlaying, bool playing, bool? previousVisible, bool visible) =>
        new(resync || previousPlaying != playing, !playing, resync || previousVisible != visible, !visible,
            TimeSpan.FromSeconds(resync ? 5 : 2));
    internal RendererScript Script()
    {
        var script = new RendererScript();
        // Freeze a hidden player before revoking its slot. On restore grant
        // the slot first so the player never restarts at the poster frame.
        if (SendVisibility && Suspended) script.Call(RendererMethod.Suspend.With(true));
        if (SendMotion) script.Call(RendererMethod.PauseMotion.With(Paused));
        if (SendVisibility && !Suspended) script.Call(RendererMethod.Suspend.With(false));
        return script;
    }
}

/// <summary>
/// One round trip per pass: the document token, whether a controller exists,
/// its request epoch, whether its start finished, and whether it must keep its
/// connection. Older replies (false, or the epoch string) are still understood.
/// </summary>
internal readonly record struct RendererProbe(bool NeedsInjection, string? Epoch, string? Document = null, string? Ready = null, bool Protected = false)
{
    /// <summary>A controller whose start has finished (an older reply without a state counts as ready).</summary>
    internal bool IsReady => !NeedsInjection && Ready is null or "fulfilled";
    internal bool IsStarting => !NeedsInjection && Ready == "pending";
    internal static RendererProbe Read(JsonNode? value)
    {
        if (value is JsonObject state)
        {
            static string? Text(JsonNode? node) => node is JsonValue text && text.TryGetValue<string>(out var current) ? current : null;
            var controller = state["controller"] is JsonValue present && present.TryGetValue<bool>(out var exists) && exists;
            var document = Text(state["document"]);
            if (document is not null && !System.Text.RegularExpressions.Regex.IsMatch(document, "^[a-f0-9]{32}$")) document = null;
            return new(!controller, controller ? Text(state["epoch"]) : null, document, controller ? Text(state["ready"]) : null,
                controller && state["protected"] is JsonValue guarded && guarded.TryGetValue<bool>(out var flag) && flag);
        }
        var needsInjection = value is JsonValue legacy && legacy.TryGetValue<bool>(out var missing) && !missing;
        var epoch = !needsInjection && value is JsonValue epochText && epochText.TryGetValue<string>(out var current) ? current : null;
        return new(needsInjection, epoch);
    }
}
