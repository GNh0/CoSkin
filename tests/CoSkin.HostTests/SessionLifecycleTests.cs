using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
namespace CoSkin;

/// <summary>
/// The whole window setup over the authenticated pipe, against the fixture's
/// window 3, which runs real JavaScript worlds: transient isolation failures,
/// bindings from a foreign context, navigation during setup and a debugger
/// re-attachment.
/// </summary>
internal static class SessionLifecycleTests
{
    // A minimal controller: enough protocol for every setup step, and a real
    // request/response round trip through the binding for confirmHost.
    private const string FakeBundle = """
        (()=>{window.__fixtureInjected=(window.__fixtureInjected||0)+1;window.__coskinReadyState='pending';
        const pending=new Map();let next=0;
        const c={requestEpoch:window.__coskinRequestEpoch,sessionId:window.__coskinSessionId,pending,
        request(op){const id=this.requestEpoch+':'+(++next);return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});window.__coskinRequest(JSON.stringify({op,requestId:id,sessionId:this.sessionId,contractVersion:1}));});},
        response(id,value,error){const p=pending.get(id);if(!p)return;pending.delete(id);if(error)p.reject(new Error(String(error.message??error)));else p.resolve(value);},
        async confirmHost(){window.__fixtureConfirmations=(window.__fixtureConfirmations||0)+1;try{const r=await this.request('ping');return r?.ok===true;}catch{return false;}},
        heartbeat(){},connectionProtected(){return false;},tryReleaseConnection(){return false;},pauseMotion(){},suspend(){},
        receiveMediaBackend(id){return true;},
        receiveCompatibility(h){window.__fixtureHotfixDocument=window.__coskinDocument??null;return {applied:true,policy:h?.id??null,document:window.__coskinDocument??null};},
        guestBridgeSource(){return '';},dispose(){delete window.__coskin;}};
        window.__coskin=c;Promise.resolve().then(()=>{window.__coskinReadyState='fulfilled';});})()
        """;

    internal static async Task Run(Action<bool, string> check, string scratch, string? repositoryRoot = null)
    {
        var repository = repositoryRoot ?? Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../"));
        var directory = Path.Combine(scratch, "session-lifecycle");
        Directory.CreateDirectory(directory);
        var output = Path.Combine(directory, "pipe-response.json");
        var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        var nameId = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        var start = new ProcessStartInfo("node") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true };
        foreach (var value in new[] { Path.Combine(repository, "tests/helpers/native-pipe-child.cjs"), Path.Combine(repository, "src/CoSkin.Loader/native-pipe-session.js"), Path.Combine(directory, "pipe-request.json"), output, nonce, Environment.ProcessId.ToString(), nameId })
            start.ArgumentList.Add(value);
        using var child = Process.Start(start)!;
        var errors = child.StandardError.ReadToEndAsync();
        try
        {
            using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10)))
                while (!File.Exists(output) && !child.HasExited) await Task.Delay(20, timeout.Token);
            if (child.HasExited) throw new Exception("Owned Node fixture: " + await errors);
            var response = JsonNode.Parse(await File.ReadAllTextAsync(output))!.AsObject();
            var connection = new NativeConnection(new Uri(response["url"]!.GetValue<string>()).Port, child.Id, child.StartTime.ToUniversalTime().Ticks,
                new CodexInstallation("test", "1.0.0.0", "1.0.0", directory), response["pipeName"]!.GetValue<string>(), nonce);
            await using var native = new NativeRendererSession();
            await native.Initialize(connection);
            check(native.Main.Features.Contains("attach-generation") && native.Main.Features.Contains("media-owner"),
                "인증 응답이 디버거 부착 세대와 미디어 소유권 기능을 알림");
            await using var control = new Cdp(native.Main, 1);
            await Lifecycle(check, native, control, directory);
        }
        finally
        {
            // This is the Node child created by this test, never a Codex process.
            if (!child.HasExited) { child.Kill(); await child.WaitForExitAsync(); }
            await errors;
        }
    }

    private static async Task Lifecycle(Action<bool, string> check, NativeRendererSession native, Cdp control, string directory)
    {
        using var library = new Library(Path.Combine(directory, "library"));
        var replies = new RendererReplies();
        var owners = new RendererOwners(_ => Task.CompletedTask);
        var requests = new ConcurrentQueue<string>();
        var pings = 0;
        var sessions = new WindowSessions(library, new AppCompatibilityHost(Path.Combine(directory, "compatibility")), replies, owners,
            Guid.NewGuid().ToString("N"), FakeBundle, (current, _, _, payload) =>
            {
                requests.Enqueue(payload);
                _ = Task.Run(async () =>
                {
                    var request = JsonNode.Parse(payload)!.AsObject();
                    if (request["op"]?.GetValue<string>() != "ping" || request["requestId"]?.GetValue<string>() is not string requestId) return;
                    Interlocked.Increment(ref pings);
                    try { await current.Invoke(RendererReplies.ResponseFunction, new JsonArray(JsonValue.Create(requestId), new JsonObject { ["ok"] = true }, null), TimeSpan.FromSeconds(2)); }
                    catch (Exception error) { Console.Error.WriteLine("fixture ping reply: " + error.Message); }
                });
            });
        var owner = Environment.ProcessId;
        await sessions.ChangeOwner(owner);
        var target = new JsonObject { ["id"] = "3", ["type"] = "page", ["url"] = "app://-/index.html" };
        async Task Pass()
        {
            await sessions.Pass(new JsonArray(target.DeepClone()), [target], owner, 0, native, "1.0", new RuntimePreferences(), CancellationToken.None);
            if (sessions.Find("3") is WindowSession running) await running.Completion.WaitAsync(TimeSpan.FromSeconds(15));
        }
        async Task<JsonObject> State() => (await control.Evaluate("fixture-w3:state"))!.AsObject();
        JsonObject? World(JsonObject state) => state["worlds"]!.AsArray().LastOrDefault()?.AsObject();

        // N1: a transient isolation failure retries isolation; the binding never reaches the page world.
        await control.Evaluate("fixture-w3:isolation-failures:" + (Cdp.IsolationAttempts + 1));
        await Pass();
        var window = sessions.Find("3")!;
        var state = await State();
        check(sessions.Connections.IsEmpty && window.Misses == 1 && state["bindings"]!.AsArray().Count == 0 &&
            (await control.Evaluate("fixture-w3:page-binding"))?.GetValue<string>() == "undefined",
            "일시적인 격리 실패는 메인 월드 전환 없이 창 단위 재시도로 남고 바인딩을 노출하지 않음");
        await Pass();
        state = await State();
        var cdp = window.Connection;
        var world = World(state);
        check(cdp is { Isolated: true, ReducedSecurity: false } && state["bindings"]!.AsArray().All(binding => binding?["context"]?.GetValue<string>() == Cdp.WorldName),
            "격리 재시도가 성공하면 CoSkin 실행 공간에만 바인딩을 등록");
        check(window.Stage == WindowInitStage.FeaturesReady && world?["injections"]?.GetValue<int>() == 1 && world["ready"]?.GetValue<string>() == "fulfilled" &&
            world["document"]?.GetValue<string>() == window.ReadyDocument && world["hotfixDocument"]?.GetValue<string>() == window.ReadyDocument &&
            state["pageCoSkin"]?.GetValue<string>() == "undefined",
            "초기화 단계가 문서 식별자와 함께 FeaturesReady까지 확인되고 페이지 월드에는 노출되지 않음");
        check(world?["confirmations"]?.GetValue<int>() == 1 && Volatile.Read(ref pings) == 1,
            "초기화 끝에 바인딩을 통한 실제 요청·응답 왕복으로 연결을 확인");

        // N1: a binding call from another context is dropped.
        var before = requests.Count;
        await control.Evaluate("fixture-w3:foreign-binding");
        await Task.Delay(200);
        check(requests.Count == before, "CoSkin 실행 공간이 아닌 컨텍스트의 bindingCalled는 호스트 요청으로 처리하지 않음");

        // N3: the page navigates while the renderer bundle is being injected.
        await control.Evaluate("fixture-w3:navigate");
        await control.Evaluate("fixture-w3:navigate-before:__fixtureInjected");
        var navigations = (await State())["navigations"]!.GetValue<int>();
        await Pass();
        state = await State();
        world = World(state);
        var aliveWorlds = state["worlds"]!.AsArray().Count;
        check(state["navigations"]!.GetValue<int>() == navigations + 1 && aliveWorlds == 1 && world?["injections"]?.GetValue<int>() == 1 &&
            world["host"]?.GetValue<string>() == "1.0" && world["document"]?.GetValue<string>() == window.ReadyDocument &&
            window.Stage == WindowInitStage.FeaturesReady && world["confirmations"]?.GetValue<int>() == 1,
            "초기화 도중 내비게이션되면 새 문서에 부분 초기화 없이 전체 초기화를 처음부터 다시 실행");

        // N2: the debugger was detached and attached again; bindings of the old attachment are gone.
        var enables = state["runtimeEnables"]!.GetValue<int>();
        var pingsBefore = Volatile.Read(ref pings);
        await control.Evaluate("fixture-w3:reattach");
        check((await control.Evaluate("fixture-w3:world-binding"))?.GetValue<int>() == 0, "디버거 재부착 시 이전 바인딩이 사라진 상태를 재현");
        await Pass();
        state = await State();
        world = World(state);
        check(cdp!.AttachGeneration == 2 && state["runtimeEnables"]!.GetValue<int>() == enables + 1 &&
            state["bindings"]!.AsArray().Any(binding => binding?["attach"]?.GetValue<int>() == 2 && binding["context"]?.GetValue<string>() == Cdp.WorldName) &&
            (await control.Evaluate("fixture-w3:world-binding"))?.GetValue<int>() == 1,
            "디버거 부착 세대가 바뀌면 Runtime.enable과 격리 바인딩을 다시 설정");
        check(world?["confirmations"]?.GetValue<int>() == 2 && Volatile.Read(ref pings) == pingsBefore + 1 && window.Stage == WindowInitStage.FeaturesReady &&
            world["injections"]?.GetValue<int>() == 1,
            "재부착 뒤 기존 controller를 유지한 채 실제 왕복으로 연결 복구를 확인");

        // N14 / N13: ending the generation closes the connection and clears the window's locator health.
        sessions.Health.Update("3", LocatorHealthStatus.Parse(JsonNode.Parse("""{"appVersion":"1.0","profile":"p","summary":{"core":1,"coreFound":0,"missing":["main.surface"]}}""")));
        var degraded = sessions.Health.Worst() is not null;
        await sessions.Detach(TimeSpan.FromSeconds(2));
        check(degraded && sessions.Connections.IsEmpty && sessions.PendingAttaches == 0 && sessions.Health.Worst() is null,
            "연결 해제는 등록·진행 중 연결과 창의 locator 상태를 함께 정리");
    }
}
