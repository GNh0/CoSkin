using System.Diagnostics;
using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>
/// One Codex window (renderer target). It owns the window's connection state,
/// visibility, retry back-off and miss count, and syncs independently of the
/// other windows: a slow or failing window costs only its own pass.
/// Only its own sync mutates it while <see cref="IsBusy"/>; the coordinator
/// touches it between syncs.
/// </summary>
internal sealed class WindowSession
{
    private readonly WindowSessions host;
    internal WindowSession(WindowSessions host, string id, JsonObject target)
    {
        this.host = host; Id = id; Target = target;
    }
    internal string Id { get; }
    /// <summary>The latest discovery entry for this window.</summary>
    internal JsonObject Target { get; set; }
    internal string? PageUrl => Target["url"]?.GetValue<string>();
    internal Cdp? Connection => host.Connections.TryGetValue(Id, out var connection) ? connection : null;
    /// <summary>The native top-level window; zero until matched.</summary>
    internal IntPtr Handle { get; set; }
    /// <summary>Visibility the renderer last acknowledged; null forces a full resync.</summary>
    internal bool? LastVisible { get; set; }
    /// <summary>A connection lost by a transport failure; its reservation is kept until the window closes.</summary>
    internal bool Uncertain { get; set; }
    internal DateTimeOffset? RetryAfter { get; private set; }
    internal int Misses { get; private set; }
    private Task<Exception?>? running;
    private DateTimeOffset nextHealth = DateTimeOffset.MinValue;
    private long runningGeneration;
    internal bool IsBusy => running is { IsCompleted: false };
    internal bool Available(DateTimeOffset now) => RetryAfter is not DateTimeOffset retry || retry <= now;
    internal string ReplyTarget(int owner) => owner + ":" + Id;

    internal void RecordMiss(DateTimeOffset now)
    {
        Misses++;
        RetryAfter = now + RendererRetryPolicy.Delay(Misses);
    }
    internal void RecordSuccess()
    {
        Uncertain = false;
        RetryAfter = null;
        Misses = 0;
    }
    internal void ForgetRetry()
    {
        RetryAfter = null;
        Misses = 0;
    }

    /// <summary>Starts a sync in the background; a fatal (connection-wide) failure is returned, never thrown.</summary>
    internal Task<Exception?> Start(WindowPass pass)
    {
        if (IsBusy) throw new InvalidOperationException("창 동기화가 이미 실행 중입니다.");
        runningGeneration = pass.Generation;
        var task = Task.Run(async () =>
        {
            try { await Sync(pass); return null; }
            catch (Exception error) { return error; }
        });
        running = task;
        return task;
    }
    /// <summary>The finished sync's fatal failure, once, if it belongs to <paramref name="generation"/>.</summary>
    internal Exception? TakeFailure(long generation)
    {
        if (running is not { IsCompleted: true } finished) return null;
        running = null;
        var error = finished.Result;
        if (error is null) return null;
        if (runningGeneration == generation) return error;
        DiagnosticLog.Record("renderer-stale-failure", error, reason: "id=" + Id);
        return null;
    }
    internal Task Completion => running ?? Task.CompletedTask;

    /// <summary>Reads whether the renderer must keep its connection. A lost reply counts as one miss.</summary>
    internal async Task<(bool Protected, bool Missed)> ProbeProtection(Cdp connection, WindowPass pass)
    {
        try { return (RendererCalls.IsTrue(await connection.Call(RendererMethod.ConnectionProtected, TimeSpan.FromSeconds(2))), false); }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(PageUrl, error, pass.SharedConnectionClosed))
        {
            DiagnosticLog.Record("renderer-retry", error, reason: "id=" + Id + ";step=capacity-state");
            RecordMiss(DateTimeOffset.UtcNow);
            // A lost reply does not prove that the window or its video stopped.
            // Keep its connection and playback reservation until closure is confirmed.
            return (true, true);
        }
    }

    /// <summary>Asks the renderer to release its connection; it checks again atomically so no new draft is lost.</summary>
    internal async Task<bool?> TryRelease(Cdp connection, WindowPass pass)
    {
        try
        {
            if (!RendererCalls.IsTrue(await connection.Call(RendererMethod.TryReleaseConnection.With().OrElse(true), TimeSpan.FromSeconds(2))))
                return false;
            host.Connections.TryRemove(Id, out _);
            await connection.DisposeAsync();
            LastVisible = null;
            host.Playback.Remove(Id);
            host.Replies.Forget(ReplyTarget(pass.Owner));
            await host.Owners.Forget(ReplyTarget(pass.Owner));
            DiagnosticLog.Record("renderer-capacity-release", reason: "id=" + Id);
            return true;
        }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(PageUrl, error, pass.SharedConnectionClosed))
        {
            // If release cannot be confirmed, retain ownership and stop its motion instead of attaching a duplicate.
            DiagnosticLog.Record("renderer-capacity-release-deferred", error, reason: "id=" + Id);
            return null;
        }
    }

    /// <summary>Pauses a window that left the playback budget. A timed-out pause keeps its reservation.</summary>
    internal async Task PauseForBudget(Cdp connection, WindowPass pass)
    {
        try
        {
            await connection.Call(RendererMethod.PauseMotion.With(true), TimeSpan.FromSeconds(2));
            host.Playback.Set(Id, false);
        }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(PageUrl, error, pass.SharedConnectionClosed))
        {
            DiagnosticLog.Record("renderer-playback-pause-deferred", error, reason: "id=" + Id);
        }
    }

    /// <summary>Releases this window's connection and every reservation tied to it.</summary>
    internal async Task Close(int owner, string reason)
    {
        if (host.Connections.TryRemove(Id, out var ended)) await ended.DisposeAsync();
        Handle = IntPtr.Zero;
        LastVisible = null;
        host.Playback.Remove(Id);
        host.Health.Remove(Id);
        RetryAfter = null;
        host.Replies.Forget(ReplyTarget(owner));
        await host.Owners.Forget(ReplyTarget(owner));
        DiagnosticLog.Record(reason, reason: "id=" + Id);
    }

    // Locator health changes only with the page, so it is read a while after the
    // renderer's first render and then once a minute. It never fails the sync.
    private async Task ReadLocatorHealth(Cdp cdp, bool injected)
    {
        var now = DateTimeOffset.UtcNow;
        if (injected) { nextHealth = now.AddSeconds(15); return; }
        if (now < nextHealth) return;
        nextHealth = now.AddMinutes(1);
        try { host.Health.Update(Id, LocatorHealthStatus.Parse(await cdp.Call(RendererMethod.LocatorHealth, TimeSpan.FromSeconds(2)))); }
        catch (Exception error) when (error is not OperationCanceledException) { DiagnosticLog.Record("locator-health-read", error, reason: "id=" + Id); }
    }

    // The isolated renderer cannot call Electron's webview methods; a page-world
    // helper runs the fixed MCP guest paint for it. Without the helper only MCP
    // app guest paint is lost, so a failure is recorded and the sync continues.
    private async Task InstallGuestBridge(Cdp cdp)
    {
        try
        {
            if ((await cdp.Call(RendererMethod.GuestBridgeSource, TimeSpan.FromSeconds(2)))?.GetValue<string>() is string source && source.Length is > 0 and < 64 * 1024)
                await cdp.EvaluateMainWorld(source, TimeSpan.FromSeconds(2));
        }
        catch (Exception error) when (error is not OperationCanceledException) { DiagnosticLog.Record("guest-bridge-install", error, reason: "id=" + Id); }
    }

    private async Task Sync(WindowPass pass)
    {
        var target = Target;
        var pageUrl = PageUrl;
        var owner = pass.Owner;
        var replyTarget = ReplyTarget(owner);
        var rendererClock = Stopwatch.StartNew();
        var newlyConnected = false;
        var injecting = false;
        var attaching = false;
        Cdp? pendingSession = null;
        var rendererStage = "attach";
        try
        {
            if (!host.Connections.TryGetValue(Id, out var cdp))
            {
                if (host.Injection.Busy || !host.TryBeginAttach(pass.MaxConnected, Uncertain)) return;
                attaching = true;
                newlyConnected = true;
                if (pass.Native is not null) cdp = new Cdp(pass.Native.Main, int.Parse(Id, System.Globalization.CultureInfo.InvariantCulture));
                else
                {
                    var uri = new Uri(target["webSocketDebuggerUrl"]!.GetValue<string>());
                    if (uri.Host != "127.0.0.1" || uri.Port != pass.Port || uri.Scheme != "ws" || uri.UserInfo.Length != 0)
                        throw new InvalidDataException("잘못된 연결 주소");
                    cdp = new Cdp();
                    pendingSession = cdp;
                    await cdp.Connect(uri);
                }
                pendingSession = cdp;
                var current = cdp;
                var id = Id;
                Cdp? CurrentWindow() => host.Owner == owner && host.Connections.TryGetValue(id, out var active) ? active : null;
                cdp.Event += message =>
                {
                    if (message["method"]?.GetValue<string>() != "Runtime.bindingCalled" || message["params"]?["name"]?.GetValue<string>() != ProtocolContract.RequestBinding) return;
                    var payload = message["params"]!["payload"]!.GetValue<string>();
                    // This callback runs on the connection's receive loop; the handler
                    // moves the work to the pool so a large request cannot stall replies.
                    host.OnRequest(current, replyTarget, CurrentWindow, payload);
                };
                await cdp.Send("Runtime.enable");
                if (host.IsolateRenderer) await cdp.TryUseIsolatedWorld(TimeSpan.FromSeconds(3));
                await cdp.Send("Runtime.addBinding", cdp.BindingParameters(ProtocolContract.RequestBinding));
                if (!host.TryRegister(Id, cdp, pass.Generation))
                {
                    await cdp.DisposeAsync();
                    return;
                }
                pendingSession = null;
                host.EndAttach(); attaching = false;
            }
            // A page reload keeps the connection but loses every window global,
            // so the metadata goes again whenever the renderer has to be injected.
            async Task SendMetadata()
            {
                rendererStage = "metadata";
                await cdp.Run(new RendererScript()
                    .Set(RendererGlobal.NativeMotionPaused, true).Set(RendererGlobal.NativeSuspended, true)
                    .Call(RendererMethod.PauseMotion.With(true)).Call(RendererMethod.Suspend.With(true))
                    .Set(RendererGlobal.HostVersion, pass.AppVersion)
                    .Set(RendererGlobal.EngineVersion, ProductVersion.Display.Split('+')[0]));
                host.Playback.Set(Id, false);
                await cdp.Run(new RendererScript().Set(RendererGlobal.SessionId, host.SessionId).SetField(RendererField.SessionId, host.SessionId));
                await cdp.Run(new RendererScript().Set(RendererGlobal.CompatibilityHotfix, host.Compatibility.Current));
                var appLanguage = (await cdp.Query(RendererQuery.AppLanguage))?.GetValue<string>();
                await host.Library.Handle(new JsonObject { ["op"] = "runtime-locale", ["locale"] = UiLocale.Normalize(appLanguage) }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);
            }
            if (newlyConnected) await SendMetadata();
            // One round trip per pass: presence, the request epoch and the heartbeat.
            rendererStage = "probe";
            var probe = RendererProbe.Read(await cdp.Query(RendererQuery.Probe, TimeSpan.FromSeconds(2)));
            if (probe.Epoch is string liveEpoch)
                await host.Owners.Register(replyTarget, liveEpoch);
            if (probe.NeedsInjection)
            {
                if (!host.Injection.TryEnter()) return;
                injecting = true;
                if (!newlyConnected) await SendMetadata();
                rendererStage = "initialize";
                var epoch = Guid.NewGuid().ToString("N");
                await host.Owners.Register(replyTarget, epoch);
                await cdp.Run(new RendererScript().Set(RendererGlobal.RequestEpoch, epoch));
                await cdp.Run(new RendererScript().Set(RendererGlobal.SessionId, host.SessionId));
                await cdp.InjectBundle(host.Bundle, TimeSpan.FromSeconds(5));
                await RendererReadiness.Wait((expression, timeout) => cdp.Evaluate(expression, timeout), TimeSpan.FromSeconds(10));
                if (!RendererCalls.IsTrue(await cdp.Query(RendererQuery.Present)))
                    throw new InvalidDataException("화면 초기화를 완료하지 못했습니다.");
                if (cdp.Isolated) await InstallGuestBridge(cdp);
                Console.WriteLine("Codex 창에 CoSkin 테마스킨 목록을 연결했습니다.");
            }
            if (newlyConnected || probe.NeedsInjection)
            {
                var backendId = pass.Native?.BackendId ?? "cdp";
                await cdp.Run(new RendererScript().Set(RendererGlobal.MediaBackend, backendId).Call(RendererMethod.ReceiveMediaBackend.With(backendId)));
                DiagnosticLog.Record("renderer-ready", elapsedMs: rendererClock.ElapsedMilliseconds, reason: "id=" + Id + ";page=" + (CodexPageContract.IsDetached(pageUrl) ? "detached" : "main"));
            }
            rendererStage = "compatibility";
            // The same connection after a reload still counts as delivered; force it.
            await host.Compatibility.Synchronize(cdp, force: probe.NeedsInjection && !newlyConnected);
            if (probe.NeedsInjection)
            {
                // A freshly injected renderer has not had the probe's heartbeat yet.
                rendererStage = "heartbeat";
                await cdp.Call(RendererMethod.Heartbeat, TimeSpan.FromSeconds(2));
            }
            await ReadLocatorHealth(cdp, newlyConnected || probe.NeedsInjection);
            rendererStage = "pending-response";
            await host.Replies.Deliver(replyTarget, (function, arguments) => cdp.Invoke(function, arguments, TimeSpan.FromSeconds(2)));
            var window = Handle;
            if (window == IntPtr.Zero)
            {
                if (pass.Native is not null) window = NativeWindow.RendererWindow(owner, target);
                else
                {
                    var geometry = (await cdp.Query(RendererQuery.WindowGeometry))?.AsObject();
                    window = geometry is null ? IntPtr.Zero : NativeWindow.MatchWindow(owner, geometry);
                }
                Handle = window;
            }
            var nativeVisible = NativeWindow.Visible(window, owner);
            rendererStage = "visibility";
            if (window == IntPtr.Zero)
            {
                await cdp.Run(new RendererScript().Call(RendererMethod.PauseMotion.With(true)).Call(RendererMethod.Suspend.With(false)), TimeSpan.FromSeconds(2));
                host.Playback.Set(Id, false);
                return;
            }
            var (playing, previousPlaying) = host.Playback.Reserve(Id, nativeVisible && pass.Plan.Playing.Contains(Id), pass.MaxPlaying);
            // A failed pass clears LastVisible: its effect may not have arrived,
            // so both states are sent again rather than trusting the reservation.
            var resync = newlyConnected || probe.NeedsInjection || LastVisible is null;
            var effects = WindowEffects.Plan(resync, previousPlaying, playing, LastVisible, nativeVisible);
            if (!effects.IsEmpty) await cdp.Run(effects.Script(), effects.Timeout);
            LastVisible = nativeVisible;
            host.Playback.Set(Id, playing);
            RecordSuccess();
        }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(pageUrl, error, pass.SharedConnectionClosed))
        {
            DiagnosticLog.Record("renderer-retry", error, elapsedMs: rendererClock.ElapsedMilliseconds, reason: "id=" + Id + ";step=" + rendererStage + ";page=" + (CodexPageContract.IsDetached(pageUrl) ? "detached" : "main"));
            RecordMiss(DateTimeOffset.UtcNow);
            var closedTarget = error.Message.Contains("target closed while handling command", StringComparison.Ordinal);
            if (closedTarget || !host.Connections.ContainsKey(Id))
            {
                try
                {
                    if (host.Connections.TryRemove(Id, out var failed)) await failed.DisposeAsync();
                    if (pendingSession is not null) await pendingSession.DisposeAsync();
                }
                catch (Exception cleanupError) { DiagnosticLog.Record("renderer-cleanup", cleanupError, reason: "id=" + Id); }
                Handle = IntPtr.Zero;
                host.Playback.Remove(Id);
                Uncertain = false;
                host.Replies.Forget(replyTarget);
                if (closedTarget) await host.Owners.Forget(replyTarget);
            }
            LastVisible = null;
        }
        finally
        {
            if (attaching) host.EndAttach();
            if (injecting) host.Injection.Exit();
        }
    }
}
