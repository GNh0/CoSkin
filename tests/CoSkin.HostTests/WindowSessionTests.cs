using System.Net;
using System.Net.Sockets;
using System.Text.Json.Nodes;
using CoSkin;

/// <summary>Per-window session state and the resident pass, without a browser.</summary>
internal static class WindowSessionTests
{
    internal static async Task Run(Action<bool, string> check, string scratch)
    {
        CheckPlayback(check);
        CheckInjectionSlot(check);
        CheckEffects(check);
        var probe = RendererProbe.Read(JsonValue.Create(false));
        check(probe.NeedsInjection && probe.Epoch is null, "컨트롤러가 없다는 probe 응답은 주입 필요");
        probe = RendererProbe.Read(JsonValue.Create("0123456789abcdef0123456789abcdef"));
        check(!probe.NeedsInjection && probe.Epoch == "0123456789abcdef0123456789abcdef", "probe의 요청 세대는 소유 등록에 사용");
        probe = RendererProbe.Read(null);
        check(!probe.NeedsInjection && probe.Epoch is null, "세대 없는 컨트롤러는 주입도 등록도 하지 않음");

        var root = Path.Combine(scratch, "window-sessions");
        Directory.CreateDirectory(root);
        using var library = new Library(root);
        var replies = new RendererReplies();
        var owners = new RendererOwners(_ => Task.CompletedTask);
        var sessions = new WindowSessions(library, new AppCompatibilityHost(root), replies, owners, Guid.NewGuid().ToString("N"), "void 0", (_, _, _, _) => { });

        var window = new WindowSession(sessions, "7", Target("7", null));
        var now = DateTimeOffset.UtcNow;
        window.RecordMiss(now);
        window.RecordMiss(now);
        check(window.Misses == 2 && window.Available(now), "두 번까지의 누락은 다음 주기에 바로 재시도");
        window.RecordMiss(now);
        check(window.Misses == 3 && !window.Available(now) && window.Available(now + TimeSpan.FromSeconds(5)), "연속 세 번째 누락부터 창 단위로 물러남");
        var other = new WindowSession(sessions, "8", Target("8", null));
        check(other.Misses == 0 && other.Available(now), "한 창의 누락은 다른 창의 재시도 일정에 영향 없음");
        window.Uncertain = true;
        window.RecordSuccess();
        check(window.Misses == 0 && window.Available(now) && !window.Uncertain, "성공한 동기화는 누락·불확실 상태를 초기화");

        check(sessions.TryBeginAttach(1, uncertain: false) && !sessions.TryBeginAttach(1, uncertain: false),
            "진행 중인 연결도 연결 창 한도에 포함");
        check(sessions.TryBeginAttach(1, uncertain: true), "불확실 상태 창의 재연결은 한도 예외 유지");
        sessions.EndAttach(); sessions.EndAttach();
        check(sessions.TryBeginAttach(1, uncertain: false), "연결 시도가 끝나면 한도 자리를 반환");
        sessions.EndAttach();

        // A target that fails in a way no window-level retry covers is a
        // connection-wide failure: the pass surfaces it to the resident loop.
        var invalid = Target("9", "ws://example.invalid:1/devtools");
        try
        {
            await sessions.Pass(new JsonArray(invalid.DeepClone()), [invalid], Environment.ProcessId, 9222, null, "1.0", new RuntimePreferences(), CancellationToken.None);
            check(false, "잘못된 연결 주소 거절");
        }
        catch (InvalidDataException error) { check(error.Message == "잘못된 연결 주소", "잘못된 연결 주소는 창 단위 재시도가 아닌 연결 중지로 전달"); }

        // A window that hangs during attach must not hold up the pass or the next one.
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var accepted = listener.AcceptTcpClientAsync();
        var slow = Target("10", $"ws://127.0.0.1:{port}/devtools/page/10");
        var list = new JsonArray(slow.DeepClone());
        var clock = System.Diagnostics.Stopwatch.StartNew();
        await sessions.Pass(list, [slow], Environment.ProcessId, port, null, "1.0", new RuntimePreferences(), CancellationToken.None);
        var first = clock.Elapsed;
        var stalled = sessions.Find("10");
        check(stalled?.IsBusy == true && first < WindowSessions.SyncWait + TimeSpan.FromSeconds(2),
            "응답 없는 창의 연결은 대기 한도 뒤 배경에서 계속되고 주기는 진행");
        clock.Restart();
        await sessions.Pass(list, [slow], Environment.ProcessId, port, null, "1.0", new RuntimePreferences(), CancellationToken.None);
        check(clock.Elapsed < TimeSpan.FromSeconds(1) && stalled!.IsBusy, "아직 동기화 중인 창은 다음 주기를 기다리게 하지 않고 건너뜀");
        await sessions.Detach(TimeSpan.FromMilliseconds(100));
        (await accepted).Dispose();
        listener.Stop();
        await stalled!.Completion.WaitAsync(TimeSpan.FromSeconds(10));
        await sessions.Pass(new JsonArray(), [], Environment.ProcessId, port, null, "1.0", new RuntimePreferences(), CancellationToken.None);
        check(!stalled.IsBusy && sessions.Connections.IsEmpty && sessions.Find("10") is null,
            "연결 해제 전 세대의 늦은 실패는 새 주기를 중단하지 않고 닫힌 창은 정리");
    }

    private static void CheckPlayback(Action<bool, string> check)
    {
        var ledger = new PlaybackLedger();
        check(ledger.Reserve("a", wanted: true, maxPlaying: 1) == (true, null), "빈 재생 예산에서 첫 창이 예약");
        check(ledger.Reserve("b", wanted: true, maxPlaying: 1) == (false, null), "재생 예산이 차면 다음 창은 재생하지 않음");
        check(ledger.Reserve("a", wanted: true, maxPlaying: 1) == (true, true), "이미 재생 중인 창은 자기 자리를 유지");
        check(ledger.Reserve("a", wanted: false, maxPlaying: 1) == (false, true) && ledger.IsPlaying("a"),
            "재생 중지는 효과 전달이 확인된 뒤에만 예약을 반환");
        ledger.Set("a", false);
        check(ledger.Reserve("b", wanted: true, maxPlaying: 1).Playing && ledger.PlayingCount == 1, "반환된 자리는 다른 창이 사용");
        var concurrent = new PlaybackLedger();
        var granted = Enumerable.Range(0, 64).AsParallel().Count(index => concurrent.Reserve("w" + index, wanted: true, maxPlaying: 2).Playing);
        check(granted == 2 && concurrent.PlayingCount == 2, "동시에 동기화하는 창들도 재생 예산을 초과하지 않음");
    }

    private static void CheckInjectionSlot(Action<bool, string> check)
    {
        var slot = new InjectionSlot();
        check(!slot.Busy && slot.TryEnter() && slot.Busy && !slot.TryEnter(), "한 주기에 렌더러 주입은 하나");
        slot.Exit();
        check(slot.Busy && !slot.TryEnter(), "주입이 끝나도 같은 주기에는 다음 주입을 시작하지 않음");
        slot.BeginPass();
        check(slot.TryEnter(), "다음 주기에는 다시 주입 가능");
        slot.BeginPass();
        check(slot.Busy && !slot.TryEnter(), "이전 주기의 주입이 아직 진행 중이면 새 주입을 겹치지 않음");
        slot.Exit();
        check(slot.TryEnter(), "진행 중이던 주입이 끝나면 같은 주기에 한 번 주입 가능");
    }

    private static void CheckEffects(Action<bool, string> check)
    {
        var resync = WindowEffects.Plan(resync: true, previousPlaying: false, playing: false, previousVisible: true, visible: true);
        check(resync.SendMotion && resync.SendVisibility && resync.Paused && !resync.Suspended && resync.Timeout == TimeSpan.FromSeconds(5),
            "재연결·재주입·실패한 주기 뒤에는 재생과 표시 상태를 모두 다시 보내고 5초를 허용");
        var steady = WindowEffects.Plan(resync: false, previousPlaying: true, playing: true, previousVisible: true, visible: true);
        check(steady.IsEmpty, "바뀐 것이 없으면 효과 호출을 생략");
        var hidden = WindowEffects.Plan(resync: false, previousPlaying: false, playing: false, previousVisible: true, visible: false);
        check(!hidden.SendMotion && hidden.SendVisibility && hidden.Suspended && hidden.Timeout == TimeSpan.FromSeconds(2),
            "표시 상태만 바뀌면 suspend만 2초 제한으로 전달");
        var unknown = WindowEffects.Plan(resync: false, previousPlaying: null, playing: true, previousVisible: true, visible: true);
        check(unknown.SendMotion && !unknown.Paused && !unknown.SendVisibility, "예약 기록이 없는 창은 재생 상태를 보냄");
    }

    private static JsonObject Target(string id, string? webSocket)
    {
        var target = new JsonObject { ["id"] = id, ["type"] = "page", ["url"] = "app://-/index.html" };
        if (webSocket is not null) target["webSocketDebuggerUrl"] = webSocket;
        return target;
    }
}
