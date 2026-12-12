using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>What one resident pass decided for every window, captured when the pass starts.</summary>
internal sealed record WindowPass(int Owner, int Port, NativeRendererSession? Native, string? AppVersion,
    int MaxConnected, int MaxPlaying, WindowCapacityPlan Plan, long Generation)
{
    internal bool SharedConnectionClosed => Native?.Main.IsClosed == true;
}

/// <summary>
/// Which windows hold a playback reservation. Windows sync concurrently, so
/// checking the budget and reserving a slot is one atomic step.
/// </summary>
internal sealed class PlaybackLedger
{
    private readonly object sync = new();
    private readonly Dictionary<string, bool> playing = new(StringComparer.Ordinal);
    internal int PlayingCount { get { lock (sync) return playing.Count(pair => pair.Value); } }
    internal bool IsPlaying(string id) { lock (sync) return playing.GetValueOrDefault(id); }
    internal bool? Previous(string id) { lock (sync) return playing.TryGetValue(id, out var value) ? value : null; }
    internal void Set(string id, bool value) { lock (sync) playing[id] = value; }
    internal void Remove(string id) { lock (sync) playing.Remove(id); }
    internal void Clear() { lock (sync) playing.Clear(); }
    /// <summary>
    /// A window may play when it wants to and either already plays or a slot is
    /// free. The slot is reserved before the effect is sent, because its reply may be lost.
    /// </summary>
    internal (bool Playing, bool? Previous) Reserve(string id, bool wanted, int maxPlaying)
    {
        lock (sync)
        {
            bool? previous = playing.TryGetValue(id, out var value) ? value : null;
            var allowed = wanted && (value || playing.Count(pair => pair.Value) < maxPlaying);
            if (allowed) playing[id] = true;
            return (allowed, previous);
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
        if (SendMotion) script.Call(RendererMethod.PauseMotion.With(Paused));
        if (SendVisibility) script.Call(RendererMethod.Suspend.With(Suspended));
        return script;
    }
}

/// <summary>The probe answers false without a controller, otherwise the controller's request epoch.</summary>
internal readonly record struct RendererProbe(bool NeedsInjection, string? Epoch)
{
    internal static RendererProbe Read(JsonNode? value)
    {
        var needsInjection = value is JsonValue present && present.TryGetValue<bool>(out var flag) && !flag;
        var epoch = !needsInjection && value is JsonValue text && text.TryGetValue<string>(out var current) ? current : null;
        return new(needsInjection, epoch);
    }
}
