using System.Collections.Concurrent;
using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>
/// The resident loop's window registry. Each pass plans connection and playback
/// capacity for all windows, then lets every window sync on its own. A window
/// still syncing from an earlier pass sits the next one out instead of holding
/// the others back.
/// </summary>
internal sealed class WindowSessions(Library library, AppCompatibilityHost compatibility, RendererReplies replies, RendererOwners owners,
    string sessionId, string bundle, Action<Cdp, string, Func<Cdp?>, string> onRequest)
{
    /// <summary>How long a pass waits for window syncs before the slow ones continue in the background.</summary>
    internal static readonly TimeSpan SyncWait = TimeSpan.FromSeconds(3);
    private readonly ConcurrentDictionary<string, WindowSession> windows = new(StringComparer.Ordinal);
    private readonly object attachSync = new();
    private int attaching;
    private WindowCapacity capacity = new();
    private long generation;
    internal Library Library { get; } = library;
    internal AppCompatibilityHost Compatibility { get; } = compatibility;
    internal RendererReplies Replies { get; } = replies;
    internal RendererOwners Owners { get; } = owners;
    internal string SessionId { get; } = sessionId;
    internal string Bundle { get; } = bundle;
    internal Action<Cdp, string, Func<Cdp?>, string> OnRequest { get; } = onRequest;
    /// <summary>Connected renderers by target ID. The tray and request handlers read this.</summary>
    internal ConcurrentDictionary<string, Cdp> Connections { get; } = new(StringComparer.Ordinal);
    internal PlaybackLedger Playback { get; } = new();
    /// <summary>Which profile targets each window's renderer could not find.</summary>
    internal LocatorHealthBoard Health { get; } = new();
    /// <summary>Run the renderer in its own isolated world (falls back to the main world when unavailable).</summary>
    internal bool IsolateRenderer { get; init; } = true;
    internal InjectionSlot Injection { get; } = new();
    /// <summary>The Codex process whose windows the reservations belong to.</summary>
    internal int? Owner { get; private set; }
    internal int Discovered { get; private set; }
    internal Cdp[] Snapshot() => Connections.Values.ToArray();
    internal IntPtr HandleOf(Cdp renderer)
    {
        var id = Connections.FirstOrDefault(pair => ReferenceEquals(pair.Value, renderer)).Key;
        return id is not null && windows.TryGetValue(id, out var window) ? window.Handle : IntPtr.Zero;
    }
    internal WindowSession? Find(string id) => windows.GetValueOrDefault(id);

    internal bool TryBeginAttach(int maxConnected, bool uncertain)
    {
        lock (attachSync)
        {
            if (Connections.Count + attaching >= maxConnected && !uncertain) return false;
            attaching++;
            return true;
        }
    }
    internal void EndAttach() { lock (attachSync) attaching--; }
    /// <summary>
    /// Publishes a new connection unless the shared connection was torn down since
    /// <paramref name="passGeneration"/>: a late attach must not leave a dead renderer registered.
    /// </summary>
    internal bool TryRegister(string id, Cdp connection, long passGeneration)
    {
        lock (attachSync)
        {
            if (generation != passGeneration) return false;
            Connections[id] = connection;
            return true;
        }
    }

    /// <summary>A different Codex process owns the windows now: drop every reservation of the previous one.</summary>
    internal async Task ChangeOwner(int owner)
    {
        if (Owner == owner) return;
        await Owners.Clear();
        foreach (var window in windows.Values)
        {
            window.Handle = IntPtr.Zero;
            window.LastVisible = null;
            window.Uncertain = false;
        }
        Playback.Clear();
        capacity = new WindowCapacity();
        Owner = owner;
    }

    /// <summary>
    /// The shared connection failed. Connected windows become uncertain: they keep
    /// their playback reservation until the window is confirmed closed.
    /// </summary>
    internal async Task Detach(TimeSpan wait)
    {
        lock (attachSync) generation++;
        foreach (var id in Connections.Keys)
            if (windows.TryGetValue(id, out var window)) window.Uncertain = true;
        var connected = Connections.Values.ToArray();
        // Disposing first makes in-flight syncs fail fast instead of waiting out their timeouts.
        foreach (var session in connected)
            await session.DisposeAsync();
        await WaitForSyncs(wait);
        Connections.Clear();
    }

    internal async Task WaitForSyncs(TimeSpan wait)
    {
        var syncs = windows.Values.Select(window => window.Completion).Where(task => !task.IsCompleted).ToArray();
        if (syncs.Length == 0) return;
        try { await Task.WhenAll(syncs).WaitAsync(wait); }
        catch (TimeoutException) { DiagnosticLog.Record("renderer-sync-cleanup-pending", reason: "count=" + syncs.Count(task => !task.IsCompleted)); }
    }

    /// <summary>Runs one pass over the supported page targets of <paramref name="list"/>.</summary>
    internal async Task Pass(JsonArray list, JsonObject[] supported, int owner, int port, NativeRendererSession? native, string? appVersion,
        RuntimePreferences limits, CancellationToken stop)
    {
        long currentGeneration;
        lock (attachSync) currentGeneration = generation;
        // A sync that finished since the last pass may have hit a connection-wide failure.
        foreach (var window in windows.Values)
            if (window.TakeFailure(currentGeneration) is Exception fatal)
                System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(fatal);
        var now = DateTimeOffset.UtcNow;
        var alive = supported.Select(target => target["id"]!.GetValue<string>()).ToHashSet(StringComparer.Ordinal);
        Discovered = alive.Count;
        foreach (var ended in windows.Values.Where(window => window.Uncertain && !alive.Contains(window.Id) && !window.IsBusy).ToArray())
        {
            ended.Uncertain = false;
            Playback.Remove(ended.Id);
            Replies.Forget(ended.ReplyTarget(owner));
            await Owners.Forget(ended.ReplyTarget(owner));
        }
        foreach (var target in supported)
        {
            var id = target["id"]!.GetValue<string>();
            windows.AddOrUpdate(id, key => new WindowSession(this, key, target), (_, existing) => { existing.Target = target; return existing; });
        }
        var pass = new WindowPass(owner, port, native, appVersion, limits.MaxConnectedWindows, limits.MaxPlayingWindows, new(System.Collections.Frozen.FrozenSet<string>.Empty, System.Collections.Frozen.FrozenSet<string>.Empty), currentGeneration);
        // A window that already missed a reply this pass sits out the rest of it,
        // so one slow moment counts as one miss, not two.
        var missedThisPass = new HashSet<string>(StringComparer.Ordinal);
        var probes = new List<Task<(string Id, bool Protected, bool Available, bool Missed)>>();
        foreach (var target in supported)
        {
            var window = windows[target["id"]!.GetValue<string>()];
            var available = window.Available(now);
            var busy = window.IsBusy;
            var connection = window.Connection;
            probes.Add(Task.Run(async () =>
            {
                // A window still syncing keeps its connection and reservation like an unanswered one.
                if (busy || window.Uncertain) return (window.Id, true, false, false);
                if (connection is null) return (window.Id, false, available, false);
                if (!available) return (window.Id, true, false, false);
                var (protectedWindow, missed) = await window.ProbeProtection(connection, pass);
                return (window.Id, protectedWindow, !missed, missed);
            }));
        }
        var candidates = new List<WindowCandidate>();
        foreach (var (id, protectedWindow, available, missed) in await Task.WhenAll(probes))
        {
            var window = windows[id];
            if (missed) missedThisPass.Add(id);
            if (native is not null) window.Handle = NativeWindow.RendererWindow(owner, window.Target);
            var handle = window.Handle;
            candidates.Add(new(id, NativeWindow.Visible(handle, owner), NativeWindow.Focused(handle, owner),
                Connections.ContainsKey(id) || window.Uncertain, protectedWindow, available));
        }
        foreach (var stale in Connections.Keys.Where(id => !alive.Contains(id)).ToArray())
        {
            var window = windows.GetValueOrDefault(stale);
            if (window?.IsBusy == true) continue; // Its own sync fails on the closed target; remove it next pass.
            if (window is not null) await window.Close(owner, "renderer-removed");
            else if (Connections.TryRemove(stale, out var orphan)) await orphan.DisposeAsync();
        }
        var plan = capacity.Select(candidates, limits.MaxConnectedWindows, limits.MaxPlayingWindows);
        pass = pass with { Plan = plan };
        var releases = candidates.Where(candidate => candidate.Connected && !plan.Connected.Contains(candidate.Id))
            .Select(candidate => (Candidate: candidate, Window: windows[candidate.Id]))
            .Where(item => !item.Window.IsBusy && item.Window.Connection is not null)
            .Select(async item => (item.Candidate.Id, Released: await item.Window.TryRelease(item.Window.Connection!, pass)))
            .ToArray();
        foreach (var (id, released) in await Task.WhenAll(releases))
            if (released != true)
            {
                var index = candidates.FindIndex(item => item.Id == id);
                candidates[index] = candidates[index] with { Protected = true };
            }
        candidates = candidates.Select(candidate => candidate with { Connected = Connections.ContainsKey(candidate.Id) || windows[candidate.Id].Uncertain }).ToList();
        plan = capacity.Select(candidates, limits.MaxConnectedWindows, limits.MaxPlayingWindows);
        pass = pass with { Plan = plan };
        // Pause the previous budget first; starting the next window must not briefly exceed the playback limit.
        await Task.WhenAll(Connections.ToArray()
            .Where(pair => Playback.IsPlaying(pair.Key) && !plan.Playing.Contains(pair.Key) && windows.TryGetValue(pair.Key, out var window) && !window.IsBusy)
            .Select(pair => windows[pair.Key].PauseForBudget(pair.Value, pass)));
        Injection.BeginPass();
        var syncs = new List<Task<Exception?>>();
        foreach (var target in supported)
        {
            var window = windows[target["id"]!.GetValue<string>()];
            if (!plan.Connected.Contains(window.Id) || !window.Available(DateTimeOffset.UtcNow) || missedThisPass.Contains(window.Id) || window.IsBusy) continue;
            syncs.Add(window.Start(pass));
        }
        if (syncs.Count > 0)
        {
            using var delay = CancellationTokenSource.CreateLinkedTokenSource(stop);
            await Task.WhenAny(Task.WhenAll(syncs), Task.Delay(SyncWait, delay.Token));
            await delay.CancelAsync();
            stop.ThrowIfCancellationRequested();
        }
        foreach (var window in windows.Values)
            if (window.TakeFailure(currentGeneration) is Exception fatal)
                System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(fatal);
        foreach (var missing in windows.Values.Where(window => !list.Any(target => target?["id"]?.GetValue<string>() == window.Id)).ToArray())
        {
            missing.ForgetRetry();
            if (!missing.IsBusy && !missing.Uncertain && !Connections.ContainsKey(missing.Id))
                windows.TryRemove(missing.Id, out _);
        }
    }
}
