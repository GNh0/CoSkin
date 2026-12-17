using System.Net;
using System.Text.Json.Nodes;
using System.Collections.Concurrent;
namespace CoSkin;

internal static partial class Program
{
#if COSKIN_INTEGRATION
    internal static Func<Cdp[]> IntegrationWindows { get; private set; } = () => [];
    internal static Func<Cdp?> IntegrationMain { get; private set; } = () => null;
#endif
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(5) };
    internal static async Task<int> Main(string[] args)
    {
        try
        {
            if (args.Length == 0 && WindowsInstaller.ShouldOfferSetup())
            {
                WindowsInstaller.Install(false);
                return 0;
            }
            var options = LaunchOptions.Parse(args);
            var store = options.Store;
            DiagnosticLog.Configure(store);
            DiagnosticLog.Record("start");
            if (options.Command == LaunchCommand.Update)
            {
                await UpdateWorker.Run(store, options.ImportPath!);
                return 0;
            }
            if (options.Command == LaunchCommand.Prepare)
            {
                await WindowsLauncher.Launch(store, true);
                return 0;
            }
            if (options.Command == LaunchCommand.Install)
            {
                WindowsInstaller.Install(options.Associate);
                return 0;
            }
            if (options.Command == LaunchCommand.Uninstall)
            {
                WindowsInstaller.Uninstall();
                return 0;
            }
            await using var instance = new InstanceChannel(store);
            var compatibility = new AppCompatibilityHost(store);
            var launchOperation = options.Command switch {
                LaunchCommand.Quit => "quit", LaunchCommand.Import => "import", LaunchCommand.Coupled => "launch",
                LaunchCommand.CompatibilityHotfix => "compatibility-hotfix", LaunchCommand.CompatibilityRollback => "compatibility-rollback", _ => "open"
            };
            var launchRequest = new JsonObject { ["op"] = launchOperation, ["port"] = options.Port };
            if (options.CodexProcess is not null) launchRequest["codexPid"] = options.CodexProcess;
            if (options.ImportPath is not null)
                launchRequest["path"] = options.ImportPath;
            if (options.CompatibilityPath is not null)
                launchRequest["path"] = options.CompatibilityPath;
            if (!instance.IsOwner)
            {
                using var deadline = new CancellationTokenSource(InstanceChannel.CommandTimeout(launchRequest) + TimeSpan.FromSeconds(5));
                var reply = await instance.Send(launchRequest, deadline.Token);
                if (reply["ok"]?.GetValue<bool>() != true)
                    throw new TrayActionException(reply["code"]?.GetValue<string>() ?? "startup");
                Console.WriteLine(options.Command is LaunchCommand.CompatibilityHotfix or LaunchCommand.CompatibilityRollback ? reply.ToJsonString() : reply["queued"]?.GetValue<bool>() == true ? "Codex 메인 창이 준비되면 테마를 가져옵니다." : reply["deferred"]?.GetValue<bool>() == true ? "편집 상태를 보존했습니다. 가져온 테마는 목록에서 확인할 수 있습니다." : "기존 CoSkin 창으로 요청을 전달했습니다.");
                return 0;
            }
            if (options.Command == LaunchCommand.Quit) return 0;
            if (options.Command is LaunchCommand.CompatibilityHotfix or LaunchCommand.CompatibilityRollback)
            {
                var result = await compatibility.Apply(options.CompatibilityPath, options.Command == LaunchCommand.CompatibilityRollback, []);
                Console.WriteLine(result.ToJsonString());
                return 0;
            }
            var port = options.Port?.ToString(System.Globalization.CultureInfo.InvariantCulture);
            var number = 0;
            if (port is not null && (!int.TryParse(port, out number) || number < 1024 || number > 65535))
                throw new InvalidDataException("포트 범위 오류");
            var bundle = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "renderer.js"));
            using var library = new Library(store);
            library.PickAssetStoragePath = initial => NativeFolderPicker.Pick(initial, UiLocale.Normalize(System.Globalization.CultureInfo.CurrentUICulture.Name) == "ko" ? "테마 전체 보관 폴더" : "Theme storage folder");
            library.PickBackgroundExportPath = (name, extension) => NativeFilePicker.SaveBackground(name, extension, library.Locale == "ko" ? "배경 추출 파일 저장" : "Save exported background");
            library.PickThemeExportPath = name => NativeFilePicker.SaveTheme(name, library.Locale == "ko" ? "CoSkin 테마 내보내기" : "Export CoSkin theme");
            library.PickBackgroundConverter = () => NativeFilePicker.Converter(library.Locale == "ko" ? "FFmpeg 변환기 선택" : "Select FFmpeg converter");
            bool installed;
            try { installed = WindowsInstaller.IsInstalledStore(library); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
            {
                DiagnosticLog.Record("installation-record-unreadable", error);
                installed = false;
            }
            _ = Task.Run(async () =>
            {
                try
                {
                    var nativeModules = NativeAttachment.ModuleHash() is string module ? StoreMaintenance.SweepNativeModules(store, module) : 0;
                    if (nativeModules > 0)
                        DiagnosticLog.Record("store-maintenance", reason: $"native={nativeModules}");
                }
                catch (Exception error) { DiagnosticLog.Record("store-maintenance", error); }
                try
                {
                    var compacted = await library.Compact(DateTimeOffset.UtcNow);
                    if (compacted.Revisions + compacted.Assets + compacted.PrunedBackups + compacted.Restored > 0)
                        DiagnosticLog.Record("library-compaction", reason: $"revisions={compacted.Revisions} assets={compacted.Assets} bytes={compacted.Bytes} pruned={compacted.PrunedBackups} restored={compacted.Restored}");
                }
                catch (Exception error) { DiagnosticLog.Record("library-compaction", error); }
            });
            if (installed) library.SetStartup = enabled => new InstallationService(store, new WindowsInstallationPlatform()).SetStartup(enabled);
            using var stop = new CancellationTokenSource();
            var requests = new ConcurrentDictionary<long, Task>();
            var replies = new RendererReplies();
            var rendererOwners = new RendererOwners(library.ReleaseOwner);
            long nextRequest = 0;
            var sessionId = Guid.NewGuid().ToString("N");
            WindowSessions windows = null!;
            var rendererRequests = new RendererRequestQueue();
            windows = new WindowSessions(library, compatibility, replies, rendererOwners, sessionId, bundle, (current, replyTarget, currentWindow, payload) =>
            {
                // Called on the connection's receive loop, in arrival order. Parsing a
                // multi-megabyte request or reading the library synchronously there
                // stalls every CDP reply behind it, so the queue runs the work on the
                // pool: bounded, and ordered per window for requests that change state.
                rendererRequests.Enqueue(replyTarget, payload, () => Handle(current, library, payload, sessionId, windows.Snapshot,
                    replies, rendererOwners, replyTarget, currentWindow, stop.Token));
            });
#if COSKIN_INTEGRATION
            IntegrationWindows = windows.Snapshot;
#endif
            const int exitCode = 0;
            int? verifiedProcess = null;
            string? verifiedAppVersion = null;
            NativeRendererSession? nativeSession = null;
            var runtimeSwept = false;
#if COSKIN_INTEGRATION
            IntegrationMain = () => nativeSession?.Main;
#endif
            var nativeDiscovery = new NativeConnectionDiscovery(store, options.CodexProcess);
            using var connectionSignal = new ResidentConnectionSignal(store, options.Port, async token =>
            {
                if (NativeAttachment.Available && await nativeDiscovery.Find(token) is int nativePort) return nativePort;
                if (options.CodexProcess is not null || !File.Exists(Path.Combine(store, "managed-connection.json"))) return null;
                return await WindowsLauncher.ManagedConnection(store, await WindowsLauncher.Discover());
            }, () => nativeDiscovery.RetryPending);
            async Task LaunchOrAttach()
            {
                nativeDiscovery.Retry();
                if (NativeAttachment.Available && await nativeDiscovery.Find(stop.Token) is int attached) number = attached;
                else number = await WindowsLauncher.Launch(store, false);
                verifiedProcess = null; connectionSignal.Connected(number); connectionSignal.Wake();
            }
            // .coskin imports that arrive before Codex can show the library wait here: retried
            // until a main window takes them or CoSkin exits, holding no file in between, and
            // tracked with the renderer requests so exit waits for a running one briefly.
            var pendingImports = 0;
            void DeferImport(JsonObject command)
            {
                if (Interlocked.Increment(ref pendingImports) > MaxPendingImports)
                {
                    Interlocked.Decrement(ref pendingImports);
                    throw new InvalidDataException("가져오기 대기 중인 파일이 너무 많습니다. Codex 메인 창이 준비된 뒤 다시 열어 주세요.");
                }
                var import = Task.Run(async () =>
                {
                    try
                    {
                        await RendererSelection.RetryUntilMainShell(token =>
                        {
                            // A port named on the command line belongs to a Codex that is gone while disconnected.
                            if (windows.Snapshot().Length == 0) throw new TrayActionException("not-connected");
                            return ExternalRequest(command, number, library, windows.Snapshot, token);
                        }, error => DiagnosticLog.Record("import-waiting", error), ImportRetryDelay, stop.Token);
                        DiagnosticLog.Record("import-completed");
                    }
                    catch (OperationCanceledException) { }
                    catch (Exception error)
                    {
                        DiagnosticLog.Record("import-failure", error);
                        Console.Error.WriteLine(Failure.Describe(error).Message);
                    }
                    finally { Interlocked.Decrement(ref pendingImports); }
                });
                var importNumber = Interlocked.Increment(ref nextRequest);
                requests[importNumber] = import;
                _ = import.ContinueWith(_ => requests.TryRemove(importNumber, out var _), TaskScheduler.Default);
            }
            using var tray = new TrayController(library, await library.TrayState(), windows.Snapshot,
                (renderer, request) => ExecuteRequest(renderer, library, request, windows.Snapshot), () => stop.Cancel(), LaunchOrAttach,
                async renderer =>
                {
                    NativeWindow.Activate(windows.HandleOf(renderer), verifiedProcess ?? 0);
                    await renderer.Send("Page.bringToFront");
                }, connectionSignal.Wake);
            await tray.Ready;
            windows.Health.Locale = () => library.Locale;
            windows.Health.TipChanged += tray.SetTip;
            await using var updates = new UpdateCoordinator(library, windows.Snapshot, () => stop.Cancel(), installed);
            await using var compatibilityUpdates = new CompatibilityUpdateCoordinator(library, compatibility, windows.Snapshot, () => verifiedAppVersion ?? "unknown", installed);
            instance.Start((command, cancellationToken) => ExternalRequest(command, number, library, windows.Snapshot, cancellationToken, LaunchOrAttach, requested => { number = requested; verifiedProcess = null; connectionSignal.RequestPort(requested); return Task.CompletedTask; }, () =>
            {
                var preferences = library.Preferences.Read();
                var connected = windows.Connections.Count;
                var playing = windows.Playback.PlayingCount;
                return new JsonObject { ["connectedPid"] = verifiedProcess, ["targetPid"] = options.CodexProcess, ["windows"] = connected, ["port"] = number,
                    ["maxConnectedWindows"] = preferences.MaxConnectedWindows, ["maxPlayingWindows"] = preferences.MaxPlayingWindows,
                    ["playingWindows"] = playing, ["playbackLimitDeferred"] = playing > preferences.MaxPlayingWindows,
                    ["waitingWindows"] = Math.Max(0, windows.Discovered - connected), ["connectionLimitDeferred"] = connected > preferences.MaxConnectedWindows,
                    ["compatibilityUpdates"] = compatibilityUpdates.Status,
                    ["initializingWindows"] = windows.Initializing, ["pendingAttaches"] = windows.PendingAttaches, ["pendingRequests"] = rendererRequests.Pending };
            }, () => { _ = Task.Run(async () => { await Task.Delay(250); stop.Cancel(); }); }, compatibility, DeferImport));
            var initialLaunch = await ResidentLaunch.Try(options.Command == LaunchCommand.Coupled, library.Preferences.Read(), async () => { await LaunchOrAttach(); return number; });
            if (initialLaunch.Port is int launchedPort)
            {
                number = launchedPort;
                connectionSignal.Connected(number);
            }
            if (initialLaunch.Error is Exception launchError)
            {
                Console.Error.WriteLine(launchError);
                tray.ReportConnectionFailure(launchError);
            }
            // A file opened together with CoSkin waits for Codex like a forwarded one.
            if (options.Command == LaunchCommand.Import)
            {
                // A wrong file fails now rather than after Codex starts.
                try { ImportFile.Open(options.ImportPath!).Dispose(); DeferImport(launchRequest); }
                catch (Exception error) when (error is not OutOfMemoryException)
                {
                    DiagnosticLog.Record("import-failure", error);
                    Console.Error.WriteLine(Failure.Describe(error).Message);
                }
            }
            // Heartbeats run on their own timer and reach every window concurrently,
            // so neither the scan loop nor a stalled window delays them.
            var heartbeatPump = Task.Run(async () =>
            {
                using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
                try
                {
                    while (await timer.WaitForNextTickAsync(stop.Token))
                        await RendererNotifications.Broadcast(windows.Snapshot(), RendererMethod.Heartbeat,
                            (window, error) => DiagnosticLog.Record("renderer-heartbeat-deferred", error, reason: "id=" + window.RendererId));
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
            });
            async Task Disconnect()
            {
                await windows.Detach(TimeSpan.FromSeconds(5));
                library.OpenAssetMedia = null; library.ReleaseAssetMedia = null;
                await library.ReleaseAllMedia();
                if (nativeSession is not null) { await nativeSession.DisposeAsync(); nativeSession = null; }
                verifiedProcess = null;
                number = 0;
            }
            Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
            Console.WriteLine("CoSkin 연결을 기다립니다. 종료하려면 Ctrl+C를 누르세요.");
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    if (number == 0)
                    {
                        tray.RefreshDetection();
                        var discoveryClock = System.Diagnostics.Stopwatch.StartNew();
                        number = await connectionSignal.FindReadyPort(stop.Token) ?? 0;
                        if (number == 0)
                        {
                            await connectionSignal.Wait(stop.Token);
                            continue;
                        }
                        DiagnosticLog.Record("endpoint-ready", elapsedMs: discoveryClock.ElapsedMilliseconds);
                    }
                    var owner = NativeWindow.ListenerProcess(number);
                    if (verifiedProcess != owner)
                    {
                        var executable = NativeWindow.VerifyExecutable(owner);
                        var installation = nativeDiscovery.VerifiedInstallation(owner, number) ?? await WindowsLauncher.VerifyRunning(executable);
                        verifiedAppVersion = installation.AppVersion;
                        verifiedProcess = owner;
                        DiagnosticLog.Record("connected", targetPid: owner, reason: nativeDiscovery.VerifiedConnection(owner, number) is null ? "renderer-cdp" : "authenticated-pipe");
                        tray.WatchVerifiedProcess(owner);
                        await windows.ChangeOwner(owner);
                    }
                    var list = JsonNode.Parse(await Http.GetStringAsync($"http://127.0.0.1:{number}/json/list", stop.Token))!.AsArray();
                    if (list.Any(target => target?["type"]?.GetValue<string>() == "node"))
                        throw new InvalidDataException("Node 디버거 연결은 사용할 수 없습니다. CoSkin 직접 연결로 다시 시도하세요.");
                    if (list.Any(target => target?["type"]?.GetValue<string>() == "coskin-native"))
                    {
                        if (nativeSession is null)
                        {
                            nativeSession = new NativeRendererSession();
                            await nativeSession.Initialize(nativeDiscovery.VerifiedConnection(owner, number) ?? throw new InvalidDataException("검증된 CoSkin 연결이 아닙니다."));
                            library.OpenAssetMedia = nativeSession.OpenMedia;
                            library.ReleaseAssetMedia = nativeSession.ReleaseMedia;
                        }
                        list = await nativeSession.List();
                    }
                    var supported = list.Where(target => target?["type"]?.GetValue<string>() == "page" && CodexPageContract.Supports(target?["url"]?.GetValue<string>()))
                        .Select(target => target!.AsObject()).ToArray();
                    await windows.Pass(list, supported, owner, number, nativeSession, verifiedAppVersion, library.Preferences.Read(), stop.Token);
                    connectionSignal.Connected(number);
                    // The copied runtime serves only the legacy launch. Remove it once the
                    // native bridge has actually connected, never while a fallback may use it.
                    if (nativeSession is not null && !runtimeSwept)
                    {
                        runtimeSwept = true;
                        _ = Task.Run(() =>
                        {
                            try
                            {
                                var removed = StoreMaintenance.SweepRuntimeCopies(store, nativeAvailable: true);
                                if (removed > 0) DiagnosticLog.Record("store-maintenance", reason: $"runtime={removed}");
                            }
                            catch (Exception error) { DiagnosticLog.Record("store-maintenance", error); }
                        });
                    }
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
                catch (Exception ex) when (ex is InvalidDataException or TrayActionException)
                {
                    DiagnosticLog.Record("connection-blocked", ex);
                    connectionSignal.Block();
                    nativeDiscovery.Invalidate();
                    Console.Error.WriteLine("연결을 중지했습니다. 테마스킨 목록은 보존합니다. " + ex.Message);
                    await Disconnect();
                    try
                    {
                        await connectionSignal.Wait(stop.Token);
                    }
                    catch (OperationCanceledException) { break; }
                    continue;
                }
                catch (Exception ex)
                {
                    DiagnosticLog.Record("connection-recovery", ex);
                    connectionSignal.BeginRecovery(number);
                    nativeDiscovery.Invalidate();
                    Console.Error.WriteLine("연결 대기: " + ex.Message);
                    await Disconnect();
                    try
                    {
                        await connectionSignal.Wait(stop.Token);
                    }
                    catch (OperationCanceledException) { break; }
                    continue;
                }
                try
                {
                    await Task.Delay(2000, stop.Token);
                }
                catch (OperationCanceledException) { break; }
            }
            stop.Cancel();
            try { await heartbeatPump.WaitAsync(TimeSpan.FromSeconds(3)); }
            catch (TimeoutException) { DiagnosticLog.Record("renderer-heartbeat-cleanup-pending"); }
            await instance.StopServer();
            // A window sync still running must not race the restore below.
            await windows.WaitForSyncs(TimeSpan.FromSeconds(5));
            await Task.WhenAll(windows.Snapshot().Select(async cdp =>
            {
                try
                {
                    await cdp.Call(RendererMethod.Dispose);
                }
                catch (Exception ex) { Console.Error.WriteLine("복원 확인 실패: " + ex.Message); }
            }));
            try { await Task.WhenAll(requests.Values.Concat(rendererRequests.Running)).WaitAsync(TimeSpan.FromSeconds(2)); }
            catch (TimeoutException) { DiagnosticLog.Record("request-cleanup-pending"); }
            foreach (var cdp in windows.Snapshot()) await cdp.DisposeAsync();
            await rendererOwners.Clear();
            await library.ReleaseAllMedia();
            if (nativeSession is not null) await nativeSession.DisposeAsync();
            DiagnosticLog.Record("exit");
            return exitCode;
        }
        catch (Exception ex)
        {
            DiagnosticLog.Record("startup-failure", ex);
            Console.Error.WriteLine(ex);
            ApplicationNotice.Failure(ex);
            return 1;
        }
    }
}
