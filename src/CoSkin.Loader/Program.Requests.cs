using System.Net;
namespace CoSkin;

// Requests from the tray, the instance pipe and the renderer binding.
internal static partial class Program
{
    /// <summary>
    /// Asks every window to store its draft before CoSkin exits. Returns true
    /// when every window confirmed, or when the user explicitly chose to discard
    /// the edits that could not be confirmed; false means CoSkin keeps running.
    /// </summary>
    internal static async Task<bool> PersistDraftsForExit(IEnumerable<Cdp> windows, string locale) =>
        ExitDrafts.Decide(await StoreDraftsForExit(windows), unsaved => ExitDrafts.AskDiscard(locale, unsaved));
    /// <summary>Returns how many windows did not confirm a stored draft.</summary>
    private static Task<int> StoreDraftsForExit(IEnumerable<Cdp> windows) =>
        ExitDrafts.Persist(windows.ToArray(),
            async window => await window.Call(RendererMethod.PersistDraftForExit.With().OrElse(true), TimeSpan.FromSeconds(5)),
            (window, error) => DiagnosticLog.Record("draft-exit-unsaved", error, reason: "id=" + window.RendererId));
    private static async Task<JsonObject> ExternalRequest(JsonObject command, int port, Library library, Func<Cdp[]> windows, CancellationToken cancellationToken, Func<Task>? launch = null, Func<int, Task>? requestPort = null, Func<JsonObject>? connectionStatus = null, Action? quit = null, AppCompatibilityHost? compatibility = null, Action<JsonObject>? deferImport = null)
    {
        var showLibrary = ExternalImportOptions.ShowLibrary(command);
        if (command["codexPid"] is not null && connectionStatus is not null)
        {
            var requestedPid = command["codexPid"]!.GetValue<int>();
            var status = connectionStatus();
            if (requestedPid <= 0 || (status["targetPid"]?.GetValue<int>() ?? status["connectedPid"]?.GetValue<int>()) != requestedPid)
                throw Invalid("실행 중인 CoSkin의 대상 Codex와 요청한 프로세스가 다릅니다.");
        }
        if (command["op"]?.GetValue<string>() == "open" && command["port"] is not null && port == 0 && requestPort is not null)
        {
            var requested = command["port"]!.GetValue<int>();
            if (requested < 1024 || requested > 65535)
                throw Invalid("연결 포트 범위 오류");
            await requestPort(requested);
            return new JsonObject { ["ok"] = true, ["waiting"] = true };
        }
        if (command["port"] is not null && command["port"]!.GetValue<int>() != port)
            throw Invalid("이 저장소는 다른 Codex 창에 연결되어 있습니다.");
        var operation = JsonContract.String(command, "op");
        if (operation is "compatibility-hotfix" or "compatibility-rollback")
        {
            if (compatibility is null) throw Invalid("앱 호환 핫픽스를 지원하지 않는 호스트입니다.");
            return await compatibility.Apply(command["path"]?.GetValue<string>(), operation == "compatibility-rollback", windows(), cancellationToken);
        }
#if COSKIN_INTEGRATION
        // Test builds only: reload every connected page (as a Codex reload would)
        // and read back what the host must have re-sent to it.
        if (operation is "integration-reload" or "integration-state")
        {
            var states = new JsonArray();
            foreach (var window in windows())
            {
                var state = (await window.Query(operation == "integration-reload" ? RendererQuery.IntegrationReload : RendererQuery.IntegrationState))?.DeepClone();
                if (operation == "integration-reload") { states.Add(state); continue; }
                // What the page's own scripts can see: nothing of CoSkin when isolated.
                var pageWorld = await window.EvaluateMainWorld("[typeof window.__coskin, typeof window.__coskinRequest, typeof window.__coskinGuestBridge].join('/')", TimeSpan.FromSeconds(2));
                states.Add(new JsonObject { ["isolated"] = window.Isolated, ["reducedSecurity"] = window.ReducedSecurity, ["attachGeneration"] = window.AttachGeneration,
                    ["mediaProxy"] = window.MediaProxy, ["pageWorld"] = pageWorld?.DeepClone(), ["state"] = state });
            }
            return new JsonObject { ["ok"] = true, ["windows"] = states };
        }
#endif
        if (operation == "quit" && quit is not null)
        {
            // The user's choice may outlast the requesting process's wait, so a
            // quit that needs it is answered now and decided by the dialog here.
            var unsaved = await StoreDraftsForExit(windows());
            if (unsaved == 0) quit();
            else _ = Task.Run(() =>
            {
                if (ExitDrafts.Decide(unsaved, count => ExitDrafts.AskDiscard(library.Locale, count))) quit();
            });
            return new JsonObject { ["ok"] = true, ["exiting"] = unsaved == 0 };
        }
        if (operation == "health")
        {
            var health = connectionStatus?.Invoke() ?? new JsonObject();
            health["compatibility"] = compatibility?.Status();
            health["isolatedWindows"] = windows().Count(window => window.Isolated);
            // Windows whose debugger has no isolated worlds run CoSkin in the page's own world.
            health["reducedSecurityWindows"] = windows().Count(window => window.ReducedSecurity);
            if (command["compatibilityDiagnostics"]?.GetValue<bool>() == true)
            {
                // Full reports go to sanitized files (see DiagnosticReports); the 16 KiB reply carries a summary and the path.
                var policies = new JsonArray();
                var slot = 0;
                foreach (var window in windows())
                    try {
                        var report = (await window.Call(RendererMethod.CompatibilityDiagnostics, TimeSpan.FromSeconds(2)))?.DeepClone();
                        var key = await DiagnosticReports.WindowKey(window, slot++);
                        var path = await DiagnosticReports.Write(library.StorePath, "compatibility", key, DiagnosticReports.Document(report?["policy"]?["document"]), report, cancellationToken);
                        policies.Add(new JsonObject { ["rendererId"] = window.RendererId, ["window"] = key, ["path"] = path, ["summary"] = DiagnosticReports.CompatibilitySummary(report) });
                    } catch (Exception error) { policies.Add(new JsonObject { ["rendererId"] = window.RendererId, ["error"] = Failure.Describe(error).Code }); }
                health["compatibilityDiagnostics"] = policies;
            }
            bool preview = command["previewDiagnostics"]?.GetValue<bool>() == true;
            if (preview || command["playbackDiagnostics"]?.GetValue<bool>() == true)
            {
                var diagnostics = new JsonArray();
                foreach (var window in windows())
                {
                    try
                    {
                        var report = await window.Call(RendererMethod.PreviewDiagnostics, TimeSpan.FromSeconds(2));
                        // A playback sample must fit the command channel even with ten connected windows.
                        diagnostics.Add(new JsonObject { ["rendererId"] = window.RendererId,
                            [preview ? "preview" : "playback"] = (preview ? report : report?["playback"])?.DeepClone() });
                    }
                    catch (Exception error)
                    {
                        diagnostics.Add(new JsonObject { ["rendererId"] = window.RendererId, ["error"] = Failure.Describe(error).Code });
                    }
                }
                health["rendererDiagnostics"] = diagnostics;
            }
            if (command["domProbe"]?.GetValue<bool>() == true)
            {
                // The fingerprint can exceed the 16 KiB command reply, so it is written beside the diagnostics log,
                // allow-list sanitized and named per window and page document.
                var probes = new JsonArray();
                var slot = 0;
                foreach (var window in windows())
                {
                    try
                    {
                        var probe = await window.Call(RendererMethod.DomProbe, TimeSpan.FromSeconds(15));
                        var key = await DiagnosticReports.WindowKey(window, slot++);
                        var path = await DiagnosticReports.Write(library.StorePath, "dom-probe", key, DiagnosticReports.Document(probe?["document"]), probe, cancellationToken);
                        probes.Add(new JsonObject { ["rendererId"] = window.RendererId, ["window"] = key, ["path"] = path });
                    }
                    catch (Exception error)
                    {
                        DiagnosticLog.Record("dom-probe-failure", error, reason: "id=" + window.RendererId + ";message=" + new string(error.Message.Where(c => !char.IsControl(c)).Take(400).ToArray()));
                        probes.Add(new JsonObject { ["rendererId"] = window.RendererId, ["error"] = Failure.Describe(error).Code });
                    }
                }
                health["domProbe"] = probes;
            }
            health["ok"] = true; health["pid"] = Environment.ProcessId; health["version"] = ProductVersion.Display;
            return health;
        }
        if (operation is not ("open" or "import" or "launch"))
            throw Invalid("지원하지 않는 실행 요청입니다.");
        if (operation == "launch")
        {
            if (launch is null)
                throw Invalid("실행 요청을 처리할 수 없습니다.");
            await launch();
            return new JsonObject { ["ok"] = true, ["waiting"] = true };
        }
        if (operation == "open" && windows().Length == 0)
            return new JsonObject { ["ok"] = true, ["waiting"] = true };
        // The path and size are checked at once, so a wrong file fails without waiting. The
        // file is opened again only when a window can take the import: no handle is held
        // while waiting. The checked file then stays open (no writers) and is streamed into
        // the transfer store, so an import never holds the whole package as an array.
        if (operation == "import")
            ImportFile.Open(JsonContract.String(command, "path")).Dispose();
        // An import that arrives before Codex can show the library is kept and retried
        // until a main window takes it, instead of failing after the wait.
        JsonObject Deferred()
        {
            deferImport!(command);
            return new JsonObject { ["ok"] = true, ["queued"] = true };
        }
        if (windows().Length == 0)
        {
            if (operation == "import" && deferImport is not null) return Deferred();
            throw new TrayActionException("not-connected");
        }
        Cdp renderer;
        try { renderer = await RendererSelection.WaitForMainShell(windows, cancellationToken); }
        catch (Exception error) when (operation == "import" && deferImport is not null && RendererSelection.IsWaitingForCodex(error)) { return Deferred(); }
        await using var file = operation == "import" ? ImportFile.Open(JsonContract.String(command, "path")) : null;
        if (file is not null)
        {
            var token = library.StageTransfer(file);
            try
            {
                await ExecuteRequest(renderer, library, new JsonObject { ["op"] = "import", ["token"] = token }, windows);
            }
            finally { library.CancelTransfer(token); }
            var summary = await library.Handle(new JsonObject { ["op"] = "list" }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);
            await RendererNotifications.Broadcast(windows(), RendererMethod.ReceiveSummary.With(summary),
                (window, error) => DiagnosticLog.Record("summary-notification-failure", error, reason: "id=" + window.RendererId));
            if (!showLibrary) return new JsonObject { ["ok"] = true, ["background"] = true };
        }
        try
        {
            var opened = await renderer.Call(RendererMethod.OpenLibrary.With().Required());
            return new JsonObject { ["ok"] = true, ["deferred"] = opened?.GetValue<bool>() != true };
        }
        catch (Exception error) when (file is not null)
        {
            // Import is already committed. Opening a closing window cannot undo it.
            DiagnosticLog.Record("import-interface-deferred", error, reason: "id=" + renderer.RendererId);
            return new JsonObject { ["ok"] = true, ["deferred"] = true };
        }
    }
    private static async Task<JsonNode> ExecuteRequest(Cdp cdp, Library library, JsonObject request, Func<Cdp[]> windows)
    {
        NativeRendererSession.Requester.Value = cdp.RendererId;
        if (request["op"]?.GetValue<string>() == "background-view")
            return await cdp.SetBackgroundView(request["active"]?.GetValue<bool>() ?? throw Invalid("배경만 보기 상태가 필요합니다."));
        return await library.Handle(request,
                async doc => { await cdp.Call(RendererMethod.Validate.With(doc)); },
                async (bytes, mime) =>
                {
                    var openMedia = library.OpenAssetMedia;
                    var releaseMedia = library.ReleaseAssetMedia;
                    // Validation must obey the same CSP admission as playback.
                    // A connected pipe can offer HTTP media even when this renderer forbids it.
                    var directMedia = openMedia is not null && releaseMedia is not null &&
                        RendererCalls.IsTrue(await cdp.Query(RendererQuery.DirectMediaAvailable));
                    if (directMedia)
                    {
                        var temporaryDirectory = Path.Combine(Path.GetTempPath(), "coskin-media-validation-" + Guid.NewGuid().ToString("N"));
                        var temporaryFile = Path.Combine(temporaryDirectory, "media.bin");
                        JsonObject? source = null;
                        Directory.CreateDirectory(temporaryDirectory);
                        try
                        {
                            await File.WriteAllBytesAsync(temporaryFile, bytes);
                            var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
                            source = await openMedia!(temporaryFile, mime, bytes.LongLength, hash);
                            await cdp.Call(RendererMethod.DecodeURL.With(source), TimeSpan.FromMinutes(5));
                        }
                finally
                        {
                            if (source?["token"]?.GetValue<string>() is string mediaToken)
                                try { await releaseMedia!(mediaToken); } catch { }
                            if (File.Exists(temporaryFile)) File.Delete(temporaryFile);
                            Directory.Delete(temporaryDirectory);
                        }
                        return;
                    }
                    var token = library.StageTransfer(bytes, TransferStore.LargeChunkBytes);
                    try
                    {
                        var transfer = new JsonObject { ["token"] = token, ["length"] = bytes.Length, ["chunkBytes"] = TransferStore.LargeChunkBytes };
                        await cdp.Call(RendererMethod.Decode.With(transfer, mime), TimeSpan.FromMinutes(5));
                    }
                    finally { library.CancelTransfer(token); }
                },
                async (next, previous) =>
                {
                    var participants = windows();
                    try
                    {
                        foreach (var window in participants)
                            await window.Call(RendererMethod.Prepare.With(next).Required(), TimeSpan.FromMinutes(5));
                        foreach (var window in participants)
                            await window.Call(RendererMethod.ReceiveSummary.With(next).Required());
                    }
                    catch
                    {
                        foreach (var window in participants)
                            try
                            {
                                await window.Call(RendererMethod.ReceiveSummary.With(previous));
                            }
                            catch (Exception rollback) { Console.Error.WriteLine("창 복구 대기: " + rollback.Message); }
                        throw Invalid("일부 창에서 적용하지 못해 이전 적용 상태로 복원했습니다.");
                    }
                },
                new WindowApply(next => PrepareWindows(windows(), next), committed => PublishSummary(windows(), committed)));
    }
    /// <summary>How many windows decode an apply's media at the same time.</summary>
    private const int ParallelPreparations = 3;
    /// <summary>Imports waiting for a Codex main window at once; more are refused.</summary>
    private const int MaxPendingImports = 8;
    /// <summary>Pause between attempts while no window is connected (a connected one is polled by the selection itself).</summary>
    private static readonly TimeSpan ImportRetryDelay = TimeSpan.FromSeconds(2);
    /// <summary>Readies every open window for an apply without showing it, a few windows at a time.
    /// Any open window that cannot prepare stops the apply; one that closed meanwhile no longer
    /// takes part. Nothing is shown yet, so there is nothing to roll back.</summary>
    internal static async Task PrepareWindows(IEnumerable<Cdp> participants, JsonObject next)
    {
        using var limit = new SemaphoreSlim(ParallelPreparations);
        var failed = await Task.WhenAll(participants.Where(window => !window.IsClosed).Select(async window =>
        {
            await limit.WaitAsync();
            try
            {
                await window.Call(RendererMethod.Prepare.With(next).Required(), TimeSpan.FromMinutes(5));
                return false;
            }
            catch (Exception error)
            {
                if (window.IsClosed) return false;
                DiagnosticLog.Record("apply-prepare-failure", error, reason: "id=" + window.RendererId);
                return true;
            }
            finally { limit.Release(); }
        }));
        if (failed.Any(value => value))
            throw Invalid("일부 창에서 적용하지 못해 이전 적용 상태로 복원했습니다.");
    }
    /// <summary>Shows a committed summary in every open window at once. A window that misses it
    /// is recorded and resynchronized by the summary broadcast that follows every apply.</summary>
    internal static async Task PublishSummary(IEnumerable<Cdp> participants, JsonObject committed)
    {
        await Task.WhenAll(participants.Where(window => !window.IsClosed).Select(async window =>
        {
            try { await window.Call(RendererMethod.ReceiveSummary.With(committed).Required()); }
            catch (Exception error) { DiagnosticLog.Record("apply-publish-deferred", error, reason: "id=" + window.RendererId); }
        }));
    }
    private static async Task Handle(Cdp cdp, Library library, string payload, string sessionId, Func<Cdp[]> windows,
        RendererReplies replies, RendererOwners rendererOwners, string replyTarget, Func<Cdp?> currentWindow, CancellationToken shuttingDown)
    {
        string? requestId = null;
        var operationCompleted = false;
        async Task DeliverReply()
        {
            var active = currentWindow();
            if (active is null || active.IsClosed || shuttingDown.IsCancellationRequested) return;
            await replies.Deliver(replyTarget, (function, arguments) => active.Invoke(function, arguments, TimeSpan.FromSeconds(2)));
        }
        async Task CompleteReply(JsonNode? value, JsonNode? error)
        {
            if (replies.TryEnqueue(replyTarget, requestId!, value, error))
            {
                await DeliverReply();
                return;
            }
            // Existing responses remain intact. Still try the newly completed
            // response directly rather than leaving a healthy caller busy.
            DiagnosticLog.Record("response-backlog-capacity", reason: "id=" + cdp.RendererId);
            var active = currentWindow();
            if (active is not null && !active.IsClosed && !shuttingDown.IsCancellationRequested)
                await active.Invoke(RendererReplies.ResponseFunction,
                    new JsonArray(JsonValue.Create(requestId), value?.DeepClone(), error?.DeepClone()), TimeSpan.FromSeconds(2));
        }
        try
        {
            var request = JsonContract.Read(System.Text.Encoding.UTF8.GetBytes(payload), 4 * 1024 * 1024);
            requestId = JsonContract.String(request, "requestId");
            if (request["sessionId"]?.GetValue<string>() != sessionId || request["contractVersion"]?.GetValue<int>() != ProtocolContract.RequestContractVersion)
                throw Invalid("연결 계약 오류");
            // Checked when the request runs, after any wait in its window's queue:
            // a request from a replaced connection or renderer never acts on the new one.
            if (!ReferenceEquals(currentWindow(), cdp) || cdp.IsClosed || !rendererOwners.Accepts(replyTarget, requestId))
                throw Invalid("종료되거나 교체된 화면의 요청입니다.");
            // A round trip the host asks for after each setup; it touches nothing.
            var result = request["op"]?.GetValue<string>() == "ping"
                ? new JsonObject { ["ok"] = true }
                : await ExecuteRequest(cdp, library, request, windows);
            operationCompleted = true;
            try
            {
                await CompleteReply(result, null);
            }
            finally
            {
                if (RendererRequests.NotifiesRuntimeSettings(request["op"]?.GetValue<string>()))
                    try
                    {
                        await RendererNotifications.Broadcast(windows(), RendererMethod.ReceiveRuntimeSettings.With(result),
                            (window, error) => DiagnosticLog.Record("settings-notification-failure", error, reason: "id=" + window.RendererId));
                    }
                    catch (Exception error) { DiagnosticLog.Record("settings-notification-failure", error, reason: "id=" + cdp.RendererId); }
                if (RendererRequests.NotifiesSummary(request["op"]?.GetValue<string>()))
                    try
                    {
                        var summary = await library.Handle(new JsonObject { ["op"] = "list" }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);
                        await RendererNotifications.Broadcast(windows(), RendererMethod.ReceiveSummary.With(summary),
                            (window, error) => DiagnosticLog.Record("summary-notification-failure", error, reason: "id=" + window.RendererId));
                    }
                    catch (Exception error) { DiagnosticLog.Record("summary-notification-failure", error, reason: "id=" + cdp.RendererId); }
            }
        }
        catch (Exception ex)
        {
            if (operationCompleted)
            {
                DiagnosticLog.Record("completed-request-delivery-failure", ex, reason: "id=" + cdp.RendererId);
                return;
            }
            if (shuttingDown.IsCancellationRequested) return;
            var failure = Failure.Describe(ex);
            Console.Error.WriteLine($"{failure.Code}: {ex}");
            if (requestId is not null)
                try
                {
                    await CompleteReply(null, new JsonObject { ["code"] = failure.Code, ["message"] = failure.Message, ["line"] = failure.Line, ["column"] = failure.Column });
                }
                catch (Exception reply) { Console.Error.WriteLine("요청 응답 실패: " + reply.Message); }
        }
    }
}
