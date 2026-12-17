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
    /// <summary>
    /// How long a pass waits for its coordinator steps together (capacity probes,
    /// releases, closes and budget pauses). A slower window finishes in the
    /// background and sits out until it does; it never holds the scan.
    /// </summary>
    internal static readonly TimeSpan ScanBudget = TimeSpan.FromSeconds(4);
    /// <summary>How old a sync's protection reading may be to plan capacity without asking again.</summary>
    internal static readonly TimeSpan ProtectionAge = TimeSpan.FromSeconds(5);
    private readonly ConcurrentDictionary<string, WindowSession> windows = new(StringComparer.Ordinal);
    private readonly object attachSync = new();
    private int attaching;
    // Attaches in flight belong to one connection generation. Ending it cancels
    // them and closes their unregistered connections.
    private CancellationTokenSource attachAbort = new();
    private readonly ConcurrentDictionary<Cdp, byte> pendingAttaches = new();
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
    /// <summary>The cancellation of attaches started in <paramref name="passGeneration"/>; already cancelled for an ended one.</summary>
    internal CancellationToken AttachCancellation(long passGeneration)
    {
        lock (attachSync) return generation == passGeneration ? attachAbort.Token : new CancellationToken(true);
    }
    internal void TrackAttach(Cdp connection) => pendingAttaches[connection] = 0;
    internal void UntrackAttach(Cdp connection) => pendingAttaches.TryRemove(connection, out _);
    internal int PendingAttaches => pendingAttaches.Count;
    /// <summary>Connected windows whose current document has not finished its setup.</summary>
    internal int Initializing => Connections.Keys.Count(id => windows.TryGetValue(id, out var window) && window.Stage != WindowInitStage.FeaturesReady);
    /// <summary>Ends the current connection generation: in-flight attaches are cancelled and their connections closed.</summary>
    private async Task EndGeneration()
    {
        CancellationTokenSource ended;
        lock (attachSync)
        {
            generation++;
            ended = attachAbort;
            attachAbort = new CancellationTokenSource();
        }
        await ended.CancelAsync();
        foreach (var pending in pendingAttaches.Keys.ToArray())
            try { await pending.DisposeAsync(); }
            catch (Exception error) { DiagnosticLog.Record("renderer-cleanup", error); }
        ended.Dispose();
    }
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
        // Attaches still running for the previous process must not register later.
        await EndGeneration();
        await Owners.Clear();
        foreach (var window in windows.Values)
        {
            window.Handle = IntPtr.Zero;
            window.LastVisible = null;
            window.Uncertain = false;
            Health.Remove(window.Id);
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
        await EndGeneration();
        foreach (var id in Connections.Keys)
            if (windows.TryGetValue(id, out var window)) window.Uncertain = true;
        foreach (var window in windows.Values) Health.Remove(window.Id);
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

    /// <summary>
    /// Waits for coordinator steps until the pass's remaining <paramref name="budget"/>.
    /// A step that failed in a way no window-level retry covers is rethrown, as
    /// before; a step still running is left to finish in the background (its
    /// window stays busy) and only a later failure of it is recorded.
    /// </summary>
    private static async Task Settle(IReadOnlyCollection<Task> steps, TimeSpan budget)
    {
        if (steps.Count == 0) return;
        try { await Task.WhenAll(steps).WaitAsync(budget > TimeSpan.Zero ? budget : TimeSpan.Zero); }
        catch (Exception) { } // Inspected per step below.
        foreach (var step in steps)
        {
            if (step.IsFaulted) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(step.Exception!.InnerException ?? step.Exception);
            if (!step.IsCompleted)
                _ = step.ContinueWith(late => DiagnosticLog.Record("renderer-maintenance-failure", late.Exception?.InnerException),
                    CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
        }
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
        var scan = System.Diagnostics.Stopwatch.StartNew();
        TimeSpan Remaining() => ScanBudget - scan.Elapsed;
        var now = MonotonicClock.Now;
        var alive = supported.Select(target => target["id"]!.GetValue<string>()).ToHashSet(StringComparer.Ordinal);
        Discovered = alive.Count;
        foreach (var ended in windows.Values.Where(window => window.Uncertain && !alive.Contains(window.Id) && !window.IsBusy).ToArray())
        {
            ended.Uncertain = false;
            Playback.Remove(ended.Id);
            Health.Remove(ended.Id);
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
        var probes = new List<(string Id, Task<(bool Protected, bool Available, bool Missed)> Probe)>();
        foreach (var target in supported)
        {
            var window = windows[target["id"]!.GetValue<string>()];
            var available = window.Available(now);
            var connection = window.Connection;
            // A window still syncing keeps its connection and reservation like an unanswered one.
            if (window.IsBusy || window.Uncertain) probes.Add((window.Id, Task.FromResult((true, false, false))));
            else if (connection is null) probes.Add((window.Id, Task.FromResult((false, available, false))));
            else if (!available) probes.Add((window.Id, Task.FromResult((true, false, false))));
            // The last sync's probe already read the protection state; ask only when it is stale.
            else if (window.RecentProtection(now, ProtectionAge) is bool recent) probes.Add((window.Id, Task.FromResult((recent, true, false))));
            else probes.Add((window.Id, window.Maintain(async () =>
            {
                var (protectedWindow, missed) = await window.ProbeProtection(connection, pass);
                return (protectedWindow, !missed, missed);
            })));
        }
        await Settle(probes.Select(probe => (Task)probe.Probe).ToArray(), Remaining());
        var candidates = new List<WindowCandidate>();
        foreach (var (id, probe) in probes)
        {
            var window = windows[id];
            // An unanswered probe keeps the window's connection and reservation, like a busy window.
            var (protectedWindow, available, missed) = probe.IsCompletedSuccessfully ? probe.Result : (true, false, false);
            if (missed) missedThisPass.Add(id);
            if (native is not null) window.Handle = NativeWindow.RendererWindow(owner, window.Target);
            var handle = window.Handle;
            candidates.Add(new(id, NativeWindow.Visible(handle, owner), NativeWindow.Focused(handle, owner),
                Connections.ContainsKey(id) || window.Uncertain, protectedWindow, available));
        }
        var closes = new List<Task>();
        foreach (var stale in Connections.Keys.Where(id => !alive.Contains(id)).ToArray())
        {
            var window = windows.GetValueOrDefault(stale);
            if (window?.IsBusy == true) continue; // Its own sync fails on the closed target; remove it next pass.
            if (window is not null) closes.Add(window.Maintain(async () => { await window.Close(owner, "renderer-removed"); return true; }));
            else if (Connections.TryRemove(stale, out var orphan)) closes.Add(orphan.DisposeAsync().AsTask());
        }
        await Settle(closes, Remaining());
        var plan = capacity.Select(candidates, limits.MaxConnectedWindows, limits.MaxPlayingWindows);
        pass = pass with { Plan = plan };
        var releases = candidates.Where(candidate => candidate.Connected && !plan.Connected.Contains(candidate.Id))
            .Select(candidate => (Candidate: candidate, Window: windows[candidate.Id]))
            .Where(item => !item.Window.IsBusy && item.Window.Connection is not null)
            .Select(item => (item.Candidate.Id, Release: item.Window.Maintain(() => item.Window.TryRelease(item.Window.Connection!, pass))))
            .ToArray();
        await Settle(releases.Select(release => (Task)release.Release).ToArray(), Remaining());
        foreach (var (id, release) in releases)
            // A release that did not answer in time is unconfirmed: the window keeps its place.
            if (!release.IsCompletedSuccessfully || release.Result != true)
            {
                var index = candidates.FindIndex(item => item.Id == id);
                candidates[index] = candidates[index] with { Protected = true };
            }
        candidates = candidates.Select(candidate => candidate with { Connected = Connections.ContainsKey(candidate.Id) || windows[candidate.Id].Uncertain }).ToList();
        plan = capacity.Select(candidates, limits.MaxConnectedWindows, limits.MaxPlayingWindows);
        pass = pass with { Plan = plan };
        // Pause the previous budget first; starting the next window must not briefly exceed the playback limit.
        // An unconfirmed pause keeps its slot reserved, so the limit still holds.
        var pauses = Connections.ToArray()
            .Where(pair => Playback.IsPlaying(pair.Key) && !plan.Playing.Contains(pair.Key) && windows.TryGetValue(pair.Key, out var window) && !window.IsBusy)
            .Select(pair => (Task)windows[pair.Key].Maintain(() => windows[pair.Key].PauseForBudget(pair.Value, pass)))
            .ToArray();
        await Settle(pauses, Remaining());
        Injection.BeginPass();
        var syncs = new List<Task<Exception?>>();
        foreach (var target in supported)
        {
            var window = windows[target["id"]!.GetValue<string>()];
            if (!plan.Connected.Contains(window.Id) || !window.Available(MonotonicClock.Now) || missedThisPass.Contains(window.Id) || window.IsBusy) continue;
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
            {
                windows.TryRemove(missing.Id, out _);
                Health.Remove(missing.Id);
            }
        }
    }
}
