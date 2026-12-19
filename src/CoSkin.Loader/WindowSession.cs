namespace CoSkin;

/// <summary>
/// How far one window's setup has come. Every step is confirmed before the next
/// one starts; a debugger re-attachment falls back to <see cref="Attached"/>, a
/// new document (reload, navigation) to <see cref="BindingReady"/>.
/// </summary>
internal enum WindowInitStage { Detached, Attached, WorldReady, BindingReady, MetadataReady, ControllerReady, FeaturesReady }

/// <summary>
/// One Codex window (renderer target). It owns the window's connection state,
/// visibility, retry back-off and miss count, and syncs independently of the
/// other windows: a slow or failing window costs only its own pass.
/// Only its own sync mutates it while <see cref="IsBusy"/>; the coordinator
/// touches it between syncs.
/// </summary>
internal sealed class WindowSession
{
    /// <summary>How long one attach (connect, isolation, binding) may take before it is abandoned.</summary>
    internal static readonly TimeSpan AttachTimeout = TimeSpan.FromSeconds(10);
    /// <summary>How long a controller may stay in its start before it is replaced.</summary>
    internal static readonly TimeSpan StartLimit = TimeSpan.FromSeconds(30);
    /// <summary>How often one sync restarts a setup that a navigation interrupted.</summary>
    internal const int InitRestarts = 2;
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
    /// <summary>Monotonic time (<see cref="MonotonicClock"/>) before which the window sits out.</summary>
    internal TimeSpan? RetryAfter { get; private set; }
    internal int Misses { get; private set; }
    internal WindowInitStage Stage { get; private set; }
    /// <summary>The document whose setup finished; null until then and after a reload or re-attachment.</summary>
    internal string? ReadyDocument { get; private set; }
    private string? metadataDocument;
    private string? guestBridgeDocument;
    private int guestBridgeAttempts;
    private string? startingDocument;
    private TimeSpan startingSince;
    private (bool Protected, TimeSpan At)? protection;
    private Task<Exception?>? running;
    private Task? maintenance;
    private TimeSpan nextHealth = TimeSpan.MinValue;
    private long runningGeneration;
    internal bool IsBusy => running is { IsCompleted: false } || maintenance is { IsCompleted: false };
    internal bool Available(TimeSpan now) => RetryAfter is not TimeSpan retry || retry <= now;
    internal string ReplyTarget(int owner) => owner + ":" + Id;

    internal void RecordMiss(TimeSpan now)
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
    /// <summary>
    /// Runs a short coordinator step (capacity probe, release, pause) for this
    /// window. Until it finishes the window counts as busy, so a step that outlives
    /// the pass's time budget never overlaps the window's next sync.
    /// </summary>
    internal Task<T> Maintain<T>(Func<Task<T>> work)
    {
        var task = Task.Run(work);
        maintenance = task;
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
    internal Task Completion => Task.WhenAll(running ?? Task.CompletedTask, maintenance ?? Task.CompletedTask);

    /// <summary>The protection state the last sync's probe read, while it is recent enough to plan capacity with.</summary>
    internal bool? RecentProtection(TimeSpan now, TimeSpan maximumAge) =>
        protection is var (value, at) && now - at <= maximumAge ? value : null;

    /// <summary>Reads whether the renderer must keep its connection. A lost reply counts as one miss.</summary>
    internal async Task<(bool Protected, bool Missed)> ProbeProtection(Cdp connection, WindowPass pass)
    {
        try { return (RendererCalls.IsTrue(await connection.Call(RendererMethod.ConnectionProtected, TimeSpan.FromSeconds(2))), false); }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(PageUrl, error, pass.SharedConnectionClosed))
        {
            DiagnosticLog.Record("renderer-retry", error, reason: "id=" + Id + ";step=capacity-state");
            RecordMiss(MonotonicClock.Now);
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
            ResetInitialization(WindowInitStage.Detached);
            host.Playback.Remove(Id);
            host.Health.Remove(Id);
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

    /// <summary>
    /// Pauses a window that left the playback budget. A confirmed pause frees the
    /// slot; an unconfirmed one keeps the reservation and marks the acknowledged
    /// state unknown, so the window's next sync sends its motion state again.
    /// </summary>
    internal async Task<bool> PauseForBudget(Cdp connection, WindowPass pass)
    {
        try
        {
            // A hidden window leaves the budget before its next normal sync.
            // Send both changes together so minimizing pauses without seeking.
            if (Handle != IntPtr.Zero && !NativeWindow.Visible(Handle, pass.Owner))
            {
                var effects = WindowEffects.Plan(false, true, false, true, false);
                LastVisible = null;
                await connection.Run(effects.Script(), effects.Timeout);
                LastVisible = false;
            }
            else await connection.Call(RendererMethod.PauseMotion.With(true), TimeSpan.FromSeconds(2));
            host.Playback.Set(Id, false);
            return true;
        }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(PageUrl, error, pass.SharedConnectionClosed))
        {
            host.Playback.MarkUnknown(Id);
            DiagnosticLog.Record("renderer-playback-pause-deferred", error, reason: "id=" + Id);
            return false;
        }
    }

    /// <summary>Releases this window's connection and every reservation tied to it.</summary>
    internal async Task Close(int owner, string reason)
    {
        if (host.Connections.TryRemove(Id, out var ended)) await ended.DisposeAsync();
        Handle = IntPtr.Zero;
        LastVisible = null;
        ResetInitialization(WindowInitStage.Detached);
        host.Playback.Remove(Id);
        host.Health.Remove(Id);
        RetryAfter = null;
        host.Replies.Forget(ReplyTarget(owner));
        await host.Owners.Forget(ReplyTarget(owner));
        DiagnosticLog.Record(reason, reason: "id=" + Id);
    }

    /// <summary>Forgets which document finished its setup, so the next sync runs every step again.</summary>
    internal void ResetInitialization(WindowInitStage stage)
    {
        Stage = stage;
        ReadyDocument = null;
        metadataDocument = null;
        guestBridgeDocument = null;
        guestBridgeAttempts = 0;
        startingDocument = null;
        protection = null;
    }

    // A restored window needs a layout pass before geometry-dependent hooks are reliable.
    internal static TimeSpan AfterRestore(TimeSpan due, TimeSpan now)
    {
        var settled = now + TimeSpan.FromSeconds(5);
        return due < settled ? settled : due;
    }

    // Locator health changes only with the page, so it is read a while after the
    // renderer's first render and then once a minute. It never fails the sync.
    private async Task ReadLocatorHealth(Cdp cdp)
    {
        var now = MonotonicClock.Now;
        if (now < nextHealth) return;
        nextHealth = now + TimeSpan.FromMinutes(1);
        try { host.Health.Update(Id, LocatorHealthStatus.Parse(await cdp.Call(RendererMethod.LocatorHealth, TimeSpan.FromSeconds(2)))); }
        catch (Exception error) when (error is not OperationCanceledException) { DiagnosticLog.Record("locator-health-read", error, reason: "id=" + Id); }
    }

    // The isolated renderer cannot call Electron's webview methods; a page-world
    // helper runs the fixed MCP guest paint for it. Without the helper only MCP
    // app guest paint is lost, so a failure is recorded and later syncs of the
    // same document try again a few times instead of failing the window.
    private async Task InstallGuestBridge(Cdp cdp, string document)
    {
        guestBridgeAttempts++;
        try
        {
            if ((await cdp.Run(new RendererScript().Guard(document).Call(RendererMethod.GuestBridgeSource), TimeSpan.FromSeconds(2)))?.GetValue<string>() is string source && source.Length is > 0 and < 64 * 1024)
                await cdp.EvaluateMainWorld(source, TimeSpan.FromSeconds(2));
            guestBridgeDocument = document;
        }
        catch (RendererDocumentChangedException) { throw; }
        catch (Exception error) when (error is not OperationCanceledException) { DiagnosticLog.Record("guest-bridge-install", error, reason: "id=" + Id + ";attempt=" + guestBridgeAttempts); }
    }

    /// <summary>Runtime, the isolated world and the request binding: everything one debugger attachment holds.</summary>
    private async Task PrepareConnection(Cdp cdp)
    {
        Stage = WindowInitStage.Detached;
        await cdp.Send("Runtime.enable");
        Stage = WindowInitStage.Attached;
        // A transient failure throws: the binding is never added to the page's
        // main world while isolation is still possible.
        if (host.IsolateRenderer && !cdp.Isolated && !cdp.ReducedSecurity)
            await cdp.TryUseIsolatedWorld(TimeSpan.FromSeconds(3));
        Stage = WindowInitStage.WorldReady;
        await cdp.Send("Runtime.addBinding", cdp.BindingParameters(ProtocolContract.RequestBinding));
        Stage = WindowInitStage.BindingReady;
        if (cdp.ReducedSecurity) DiagnosticLog.Record("renderer-reduced-security", reason: "id=" + Id);
    }

    private async Task<string> ClaimDocument(Cdp cdp)
    {
        var claimed = (await cdp.Run(new RendererScript().Claim(RendererGlobal.Document, Guid.NewGuid().ToString("N")), TimeSpan.FromSeconds(2)))?.GetValue<string>();
        if (claimed is null || !System.Text.RegularExpressions.Regex.IsMatch(claimed, "^[a-f0-9]{32}$"))
            throw new RendererInitializationException("Codex 화면 문서를 식별하지 못했습니다.");
        return claimed;
    }

    private async Task Sync(WindowPass pass)
    {
        var target = Target;
        var pageUrl = PageUrl;
        var owner = pass.Owner;
        var replyTarget = ReplyTarget(owner);
        var rendererClock = Stopwatch.StartNew();
        var newlyConnected = false;
        var initialized = false;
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
                ResetInitialization(WindowInitStage.Detached);
                Uri? uri = null;
                if (pass.Native is null)
                {
                    uri = new Uri(target["webSocketDebuggerUrl"]!.GetValue<string>());
                    if (uri.Host != "127.0.0.1" || uri.Port != pass.Port || uri.Scheme != "ws" || uri.UserInfo.Length != 0)
                        throw Invalid("잘못된 연결 주소");
                }
                // The attach belongs to this pass's connection generation. A
                // Detach or owner change cancels it, and so does its own deadline;
                // either closes the half-made connection so every step fails fast.
                using var abort = CancellationTokenSource.CreateLinkedTokenSource(host.AttachCancellation(pass.Generation));
                abort.CancelAfter(AttachTimeout);
                cdp = pass.Native is not null ? new Cdp(pass.Native.Main, int.Parse(Id, System.Globalization.CultureInfo.InvariantCulture)) : new Cdp();
                pendingSession = cdp;
                host.TrackAttach(cdp);
                var closing = cdp;
                var cancelRegistration = abort.Token.Register(() => _ = closing.DisposeAsync().AsTask());
                try
                {
                    if (uri is not null) await cdp.Connect(uri, abort.Token, TimeSpan.FromSeconds(5));
                    var current = cdp;
                    var id = Id;
                    Cdp? CurrentWindow() => host.Owner == owner && host.Connections.TryGetValue(id, out var active) ? active : null;
                    cdp.Event += message =>
                    {
                        if (message["method"]?.GetValue<string>() != "Runtime.bindingCalled" || message["params"]?["name"]?.GetValue<string>() != ProtocolContract.RequestBinding) return;
                        // Only CoSkin's own world may call the host while isolated.
                        if (!current.AcceptsBinding(message))
                        {
                            DiagnosticLog.Record("renderer-binding-foreign-context", reason: "id=" + id + ";context=" + (message["params"]?["executionContextId"]?.ToJsonString() ?? "none"));
                            return;
                        }
                        if (message["params"]?["payload"] is not JsonValue payloadValue || !payloadValue.TryGetValue<string>(out var payload)) return;
                        // This callback runs on the connection's receive loop; the handler
                        // moves the work to the pool so a large request cannot stall replies.
                        host.OnRequest(current, replyTarget, CurrentWindow, payload);
                    };
                    await PrepareConnection(cdp);
                    cdp.TakeReattached();
                }
                catch (Exception error) when (abort.IsCancellationRequested && error is not InvalidDataException)
                {
                    if (host.AttachCancellation(pass.Generation).IsCancellationRequested)
                    {
                        DiagnosticLog.Record("renderer-attach-cancelled", reason: "id=" + Id);
                        return;
                    }
                    throw new TimeoutException("Codex 창 연결 준비 시간이 초과되었습니다.", error);
                }
                finally { await cancelRegistration.DisposeAsync(); }
                if (abort.IsCancellationRequested || cdp.IsClosed || !host.TryRegister(Id, cdp, pass.Generation)) return;
                host.UntrackAttach(cdp);
                pendingSession = null;
                host.EndAttach(); attaching = false;
            }
            for (var restart = 0; ; restart++)
            {
                try
                {
                    var outcome = await Initialize(cdp, pass, replyTarget, newlyConnected, stage => rendererStage = stage);
                    initialized |= outcome.Initialized;
                    if (!outcome.Proceed) return;
                    break;
                }
                // The page navigated in the middle of the setup. The new document
                // never received a partial setup (every step is guarded), so the
                // whole sequence starts again against it.
                catch (RendererDocumentChangedException) when (restart < InitRestarts)
                {
                    DiagnosticLog.Record("renderer-init-restart", reason: "id=" + Id + ";step=" + rendererStage);
                    ResetInitialization(WindowInitStage.BindingReady);
                    initialized = true;
                }
            }
            var document = ReadyDocument!;
            rendererStage = "compatibility";
            await host.Compatibility.Synchronize(cdp, document: document);
            if (cdp.Isolated && guestBridgeDocument != document && guestBridgeAttempts < 3)
            {
                rendererStage = "guest-bridge";
                await InstallGuestBridge(cdp, document);
            }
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
            var resync = newlyConnected || initialized || LastVisible is null;
            var effects = WindowEffects.Plan(resync, previousPlaying, playing, LastVisible, nativeVisible);
            if (!effects.IsEmpty) await cdp.Run(effects.Script(), effects.Timeout);
            if (nativeVisible && LastVisible != true)
                nextHealth = AfterRestore(nextHealth, MonotonicClock.Now);
            LastVisible = nativeVisible;
            host.Playback.Set(Id, playing);
            // Minimized windows have no reliable surface geometry. Leave the
            // sample due until visibility has actually been restored.
            if (nativeVisible) await ReadLocatorHealth(cdp);
            RecordSuccess();
        }
        catch (Exception error) when (CodexPageContract.IsRecoverableRendererFailure(pageUrl, error, pass.SharedConnectionClosed))
        {
            DiagnosticLog.Record("renderer-retry", error, elapsedMs: rendererClock.ElapsedMilliseconds, reason: "id=" + Id + ";step=" + rendererStage + ";stage=" + Stage + ";page=" + (CodexPageContract.IsDetached(pageUrl) ? "detached" : "main"));
            RecordMiss(MonotonicClock.Now);
            host.Playback.MarkUnknown(Id);
            var closedTarget = error.Message.Contains("target closed while handling command", StringComparison.Ordinal);
            if (closedTarget || !host.Connections.ContainsKey(Id))
            {
                try
                {
                    if (host.Connections.TryRemove(Id, out var failed)) await failed.DisposeAsync();
                }
                catch (Exception cleanupError) { DiagnosticLog.Record("renderer-cleanup", cleanupError, reason: "id=" + Id); }
                Handle = IntPtr.Zero;
                ResetInitialization(WindowInitStage.Detached);
                host.Playback.Remove(Id);
                host.Health.Remove(Id);
                Uncertain = false;
                host.Replies.Forget(replyTarget);
                if (closedTarget) await host.Owners.Forget(replyTarget);
            }
            LastVisible = null;
        }
        finally
        {
            // An attach that never registered owns its half-made connection; nothing else will close it.
            if (pendingSession is not null)
            {
                host.UntrackAttach(pendingSession);
                try { await pendingSession.DisposeAsync(); }
                catch (Exception cleanupError) { DiagnosticLog.Record("renderer-cleanup", cleanupError, reason: "id=" + Id); }
            }
            if (attaching) host.EndAttach();
            if (holdsInjection)
            {
                holdsInjection = false;
                host.Injection.Exit();
            }
        }
    }

    private readonly record struct InitOutcome(bool Proceed, bool Initialized);
    // Set while this window's sync holds the pass's injection slot, including
    // across a restarted setup; the sync's finally block gives it back.
    private bool holdsInjection;

    /// <summary>
    /// Brings the window's current document to <see cref="WindowInitStage.FeaturesReady"/>.
    /// Each step runs behind the document guard and is confirmed before the next;
    /// a settled document costs only the probe. Not proceeding means a controller
    /// is still starting (or the injection slot is taken): the window waits for a later pass.
    /// </summary>
    private async Task<InitOutcome> Initialize(Cdp cdp, WindowPass pass, string replyTarget, bool newlyConnected, Action<string> step)
    {
        var initialized = false;
        // The debugger was attached anew (another debugger detached ours, or the
        // native bridge recovered): Runtime, the binding and every per-document
        // step are set up again before the window is trusted.
        if (cdp.TakeReattached())
        {
            step("reattach");
            ResetInitialization(WindowInitStage.Detached);
            await PrepareConnection(cdp);
            cdp.TakeReattached();
            LastVisible = null;
            initialized = true;
        }
        step("probe");
        var probe = RendererProbe.Read(await cdp.Query(RendererQuery.Probe, TimeSpan.FromSeconds(2)));
        if (cdp.TakeReattached())
        {
            step("reattach");
            ResetInitialization(WindowInitStage.Detached);
            await PrepareConnection(cdp);
            cdp.TakeReattached();
            LastVisible = null;
            initialized = true;
            probe = RendererProbe.Read(await cdp.Query(RendererQuery.Probe, TimeSpan.FromSeconds(2)));
        }
        protection = (probe.Protected, MonotonicClock.Now);
        if (probe.Epoch is string liveEpoch)
            await host.Owners.Register(replyTarget, liveEpoch);
        step("document");
        var document = probe.Document ?? await ClaimDocument(cdp);
        if (document == ReadyDocument && probe.IsReady) return new(true, initialized);
        if (ReadyDocument is not null && document != ReadyDocument)
        {
            // A reload or navigation: the old document's setup says nothing about this one.
            DiagnosticLog.Record("renderer-document-changed", reason: "id=" + Id);
            ResetInitialization(WindowInitStage.BindingReady);
        }
        if (Stage < WindowInitStage.BindingReady) Stage = WindowInitStage.BindingReady;
        initialized = true;
        if (metadataDocument != document)
        {
            step("metadata");
            await SendMetadata(cdp, pass, document);
            metadataDocument = document;
            Stage = WindowInitStage.MetadataReady;
        }
        if (probe.NeedsInjection)
        {
            if (!holdsInjection && !host.Injection.TryEnter()) return new(false, initialized);
            holdsInjection = true;
            step("initialize");
            var epoch = Guid.NewGuid().ToString("N");
            await host.Owners.Register(replyTarget, epoch);
            await cdp.Run(new RendererScript().Guard(document).Set(RendererGlobal.RequestEpoch, epoch).Set(RendererGlobal.SessionId, host.SessionId));
            startingDocument = document;
            startingSince = MonotonicClock.Now;
            await cdp.InjectBundle(host.Bundle, document, TimeSpan.FromSeconds(5));
            await RendererReadiness.Wait((_, timeout) => cdp.Run(new RendererScript().Guard(document).Query(RendererQuery.ReadyState), timeout), TimeSpan.FromSeconds(10));
            if (!RendererCalls.IsTrue(await cdp.Run(new RendererScript().Guard(document).Query(RendererQuery.Present))))
                throw new RendererInitializationException("화면 초기화를 완료하지 못했습니다.");
            Console.WriteLine("Codex 창에 CoSkin 테마스킨 목록을 연결했습니다.");
        }
        else if (probe.IsStarting)
        {
            // A start still running: ours after its readiness wait timed out, or
            // one that began before this host. Its remaining steps run once it
            // finishes; a start that never finishes is replaced.
            if (startingDocument != document)
            {
                startingDocument = document;
                startingSince = MonotonicClock.Now;
            }
            if (MonotonicClock.Now - startingSince < StartLimit)
            {
                DiagnosticLog.Record("renderer-start-pending", reason: "id=" + Id);
                return new(false, initialized);
            }
            step("start-stalled");
            await cdp.Run(new RendererScript().Guard(document).Call(RendererMethod.Dispose));
            startingDocument = null;
            throw new RendererInitializationException("화면 초기화가 끝나지 않아 다시 시작합니다.");
        }
        else if (!probe.IsReady)
        {
            step("start-rejected");
            await cdp.Run(new RendererScript().Guard(document).Call(RendererMethod.Dispose));
            throw new RendererInitializationException("화면 초기화를 완료하지 못했습니다.");
        }
        startingDocument = null;
        Stage = WindowInitStage.ControllerReady;
        // A real request and its reply through the binding: the renderer can reach
        // this host and this host can answer it. An older controller without the
        // method answers undefined and is accepted as before.
        step("confirm");
        var confirmed = await cdp.Run(new RendererScript().Guard(document).Call(RendererMethod.ConfirmHost), TimeSpan.FromSeconds(4));
        if (RendererCalls.IsFalse(confirmed)) throw new RendererInitializationException("CoSkin 요청 연결을 확인하지 못했습니다.");
        if (!RendererCalls.IsTrue(confirmed)) DiagnosticLog.Record("renderer-confirm-unsupported", reason: "id=" + Id);
        if (cdp.Isolated)
        {
            step("guest-bridge");
            await InstallGuestBridge(cdp, document);
        }
        step("media");
        var backendId = pass.Native?.BackendId ?? "cdp";
        await cdp.Run(new RendererScript().Guard(document).Set(RendererGlobal.MediaBackend, backendId).Call(RendererMethod.ReceiveMediaBackend.With(backendId)));
        step("compatibility");
        await host.Compatibility.Synchronize(cdp, document: document);
        // A freshly started renderer has not had a heartbeat yet.
        step("heartbeat");
        await cdp.Run(new RendererScript().Guard(document).Call(RendererMethod.Heartbeat), TimeSpan.FromSeconds(2));
        ReadyDocument = document;
        Stage = WindowInitStage.FeaturesReady;
        nextHealth = MonotonicClock.Now + TimeSpan.FromSeconds(15);
        DiagnosticLog.Record("renderer-ready", reason: "id=" + Id + ";page=" + (CodexPageContract.IsDetached(PageUrl) ? "detached" : "main") +
            ";isolation=" + cdp.Isolation + (newlyConnected ? ";new" : ""));
        return new(true, initialized);
    }

    // Everything a document needs before its controller starts: paused motion,
    // versions, the session and the current policy. One guarded round trip.
    private async Task SendMetadata(Cdp cdp, WindowPass pass, string document)
    {
        await cdp.Run(new RendererScript().Guard(document)
            .Set(RendererGlobal.NativeMotionPaused, true).Set(RendererGlobal.NativeSuspended, true)
            .Call(RendererMethod.PauseMotion.With(true)).Call(RendererMethod.Suspend.With(true))
            .Set(RendererGlobal.HostVersion, pass.AppVersion)
            .Set(RendererGlobal.EngineVersion, ProductVersion.Display.Split('+')[0])
            .Set(RendererGlobal.SessionId, host.SessionId).SetField(RendererField.SessionId, host.SessionId)
            .Set(RendererGlobal.CompatibilityHotfix, host.Compatibility.Current));
        host.Playback.Set(Id, false);
        LastVisible = null;
        var appLanguage = (await cdp.Run(new RendererScript().Guard(document).Query(RendererQuery.AppLanguage)))?.GetValue<string>();
        await host.Library.Handle(new JsonObject { ["op"] = "runtime-locale", ["locale"] = UiLocale.Normalize(appLanguage) }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);
    }
}
