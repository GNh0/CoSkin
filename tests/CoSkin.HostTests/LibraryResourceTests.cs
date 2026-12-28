using CoSkin;
using System.Diagnostics;
using System.Text.Json.Nodes;

// Library locking, compatibility and resource limits: an apply prepares windows without the
// library lock, "__proto__" themes round-trip, the validation cache tracks file identity,
// and main-window selection is parallel and bounded.
internal static class LibraryResourceTests
{
    private static readonly Func<JsonObject, Task> NoValidate = _ => Task.CompletedTask;
    private static readonly Func<StagedEntry, string, Task> NoDecode = (_, _) => Task.CompletedTask;

    internal static async Task Run(Action<bool, string> check, string scratch)
    {
        var manifest = JsonContract.Read(File.ReadAllBytes("docs/examples/manifest.json"));
        var theme = JsonContract.Read(File.ReadAllBytes("docs/examples/theme.json"));
        var search = File.ReadAllBytes("docs/examples/assets/search.png");
        var package = Package.Export(manifest, theme, new Dictionary<string, byte[]> { ["assets/search.png"] = search });
        var id = manifest["id"]!.GetValue<string>();
        await ApplyWithoutLock(check, scratch, package, id);
        await ProtoCompatibility(check, scratch, search);
        await IdentityCache(check, scratch, package, id, search);
        await MainShellSelection(check);
    }

    private static async Task ApplyWithoutLock(Action<bool, string> check, string scratch, byte[] package, string id)
    {
        using var library = new Library(Path.Combine(scratch, "library-apply-phases"));
        Task<JsonNode> Request(JsonObject request, WindowApply? windows = null) => library.Handle(request, NoValidate, NoDecode, null, windows);
        await Request(new JsonObject { ["op"] = "import", ["data"] = Convert.ToBase64String(package) });

        // 1. Preparation runs outside the lock; the commit keeps what changed meanwhile.
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var prepared = new List<JsonObject>();
        var published = new List<JsonObject>();
        var windows = new WindowApply(async next =>
        {
            prepared.Add(next);
            entered.TrySetResult();
            await release.Task;
        }, committed => { published.Add(committed); return Task.CompletedTask; });
        var apply = Request(new JsonObject { ["op"] = "apply", ["id"] = id, ["scope"] = "global" }, windows);
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var motion = await Request(new JsonObject { ["op"] = "motion-policy", ["policy"] = "off" }).WaitAsync(TimeSpan.FromSeconds(10));
        check(!apply.IsCompleted && motion["motionPolicy"]?.GetValue<string>() == "off" && motion["bindings"]?["global"] is null,
            "창 준비가 끝나지 않아도 다른 창의 라이브러리 변경은 잠금 없이 진행");
        release.SetResult();
        var applied = await apply;
        check(applied["bindings"]?["global"]?["id"]?.GetValue<string>() == id && applied["motionPolicy"]?.GetValue<string>() == "off" &&
            prepared.Count == 1 && published.Count == 1 && published[0]["bindings"]?["global"] is not null && published[0]["motionPolicy"]?.GetValue<string>() == "off",
            "준비 후 커밋은 그 사이의 다른 변경을 보존하고 커밋한 요약만 한 번 게시");
        var listed = await Request(new JsonObject { ["op"] = "list" });
        check(listed["bindings"]?["global"]?["id"]?.GetValue<string>() == id && listed["documents"]?["global"] is not null, "적용 결과가 라이브러리에 저장됨");

        // 2. A binding changed by another request during preparation: prepare again, then commit.
        entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        prepared.Clear(); published.Clear();
        apply = Request(new JsonObject { ["op"] = "apply", ["id"] = id, ["scope"] = "thread", ["contextId"] = "t1" }, windows);
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        await Request(new JsonObject { ["op"] = "inherit", ["scope"] = "global" }).WaitAsync(TimeSpan.FromSeconds(10));
        release.SetResult();
        applied = await apply.WaitAsync(TimeSpan.FromSeconds(10));
        check(prepared.Count == 2 && prepared[0]["bindings"]?["global"] is not null && prepared[1]["bindings"]?["global"] is null &&
            applied["bindings"]?["thread:t1"] is not null && applied["bindings"]?["global"] is null && published.Count == 1,
            "준비 중 다른 적용 상태가 바뀌면 현재 상태로 다시 준비한 뒤 커밋");

        // 3. A window that cannot prepare stops the apply; nothing is committed or published.
        published.Clear();
        try
        {
            await Request(new JsonObject { ["op"] = "apply", ["id"] = id, ["scope"] = "global" },
                new WindowApply(_ => throw new InvalidDataException("창 준비 실패"), committed => { published.Add(committed); return Task.CompletedTask; }));
            check(false, "창 준비 실패 시 적용 중단");
        }
        catch (InvalidDataException)
        {
            var after = await Request(new JsonObject { ["op"] = "list" });
            check(after["bindings"]?["global"] is null && published.Count == 0, "창 준비 실패 시 적용 중단");
        }

        // 4. A failed publication does not undo the commit (windows resync from the broadcast).
        var committedAnyway = await Request(new JsonObject { ["op"] = "apply", ["id"] = id, ["scope"] = "global" },
            new WindowApply(_ => Task.CompletedTask, _ => throw new IOException("창 닫힘")));
        check(committedAnyway["bindings"]?["global"] is not null && (await Request(new JsonObject { ["op"] = "list" }))["bindings"]?["global"] is not null,
            "커밋 후 게시 실패는 저장된 적용을 되돌리지 않음");
    }

    private static async Task ProtoCompatibility(Action<bool, string> check, string scratch, byte[] search)
    {
        // A package an earlier CoSkin accepted: "__proto__" as the theme ID and as a theme key.
        var manifest = new JsonObject { ["format"] = "coskin.theme", ["formatVersion"] = 1, ["id"] = "__proto__",
            ["name"] = "Proto", ["version"] = "1.0.0", ["entry"] = "theme.json", ["defaultProfile"] = "default" };
        var theme = new JsonObject
        {
            ["profiles"] = new JsonArray(new JsonObject { ["id"] = "default", ["name"] = "기본", ["rules"] = new JsonArray() }),
            ["extra"] = new JsonObject { ["__proto__"] = new JsonObject { ["kept"] = true } },
        };
        var bytes = Package.Export(manifest, theme, new Dictionary<string, byte[]> { ["assets/search.png"] = search });
        check(Package.Read(bytes).Theme["extra"]?["__proto__"]?["kept"]?.GetValue<bool>() == true, "__proto__ 키가 있는 기존 형식 패키지를 읽고 씀");
        using var library = new Library(Path.Combine(scratch, "library-proto"));
        Task<JsonNode> Request(JsonObject request) => library.Handle(request, NoValidate, NoDecode);
        var imported = await Request(new JsonObject { ["op"] = "import", ["data"] = Convert.ToBase64String(bytes) });
        check(imported["themes"]?["__proto__"]?["revision"]?.GetValue<int>() == 1, "__proto__ ID 테마 가져오기 호환");
        var exported = await Request(new JsonObject { ["op"] = "export", ["id"] = "__proto__" });
        check(Convert.FromBase64String(exported["data"]!.GetValue<string>()).SequenceEqual(bytes), "__proto__ 테마를 같은 바이트의 패키지로 다시 내보냄");
        var summary = RendererScript.Expression(RendererMethod.ReceiveSummary.With(imported.AsObject()));
        check(summary.Contains("JSON.parse(", StringComparison.Ordinal), "__proto__ 테마 요약은 JSON.parse로 렌더러에 전달");

        using var fresh = new Library(Path.Combine(scratch, "library-proto-create"));
        var document = new JsonObject { ["manifest"] = manifest.DeepClone(), ["theme"] = theme.DeepClone(), ["assets"] = new JsonObject() };
        try
        {
            await fresh.Handle(new JsonObject { ["op"] = "create", ["document"] = document }, NoValidate, NoDecode);
            check(false, "새로 만드는 테마의 __proto__ ID 거절");
        }
        catch (InvalidDataException) { check(true, "새로 만드는 테마의 __proto__ ID 거절"); }
    }

    private static async Task IdentityCache(Action<bool, string> check, string scratch, byte[] package, string id, byte[] search)
    {
        var root = Path.Combine(scratch, "library-identity-cache");
        using var library = new Library(root);
        Task<JsonNode> Apply() => library.Handle(new JsonObject { ["op"] = "apply", ["id"] = id, ["scope"] = "global" }, NoValidate, NoDecode);
        await library.Handle(new JsonObject { ["op"] = "import", ["data"] = Convert.ToBase64String(package) }, NoValidate, NoDecode);
        await Apply();
        var asset = Path.Combine(root, "assets", Package.Hash(search) + ".bin");
        var written = File.GetLastWriteTimeUtc(asset);
        // Another file with the same length and timestamp replaces the validated one.
        var tampered = (byte[])search.Clone();
        tampered[^20] ^= 0x40;
        var replacement = asset + ".replacement";
        File.WriteAllBytes(replacement, tampered);
        File.SetLastWriteTimeUtc(replacement, written);
        File.Move(replacement, asset, overwrite: true);
        File.SetLastWriteTimeUtc(asset, written);
        check(new FileInfo(asset).Length == search.Length && File.GetLastWriteTimeUtc(asset) == written, "교체 파일은 길이와 수정 시각이 같음");
        try { await Apply(); check(false, "길이·수정 시각이 같은 교체 파일도 다시 검증해 거절"); }
        catch (InvalidDataException) { check(true, "길이·수정 시각이 같은 교체 파일도 다시 검증해 거절"); }
        File.WriteAllBytes(asset, search);
        check((await Apply())["bindings"]?["global"] is not null, "원본으로 복구한 자산은 다시 검증 후 적용");
        using (new FileStream(asset, FileMode.Open, FileAccess.Read, FileShare.None))
            check((await Apply())["bindings"]?["global"] is not null, "바뀌지 않은 파일은 다시 읽지 않고 식별 정보로 확인");
    }

    private sealed class Window(string name, Func<TimeSpan, Task<JsonNode?>> answer)
    {
        internal string Name { get; } = name;
        internal Task<JsonNode?> Query(TimeSpan timeout) => answer(timeout);
    }

    private static async Task MainShellSelection(Action<bool, string> check)
    {
        static Task<JsonNode?> Never(TimeSpan _) => new TaskCompletionSource<JsonNode?>().Task;
        static Func<TimeSpan, Task<JsonNode?>> State(bool ready, bool focused) => _ => Task.FromResult<JsonNode?>(new JsonObject { ["ready"] = ready, ["focused"] = focused });
        var timeout = TimeSpan.FromMilliseconds(400);
        var stalled = Enumerable.Range(0, 4).Select(index => new Window("stalled" + index, Never)).ToArray();
        var broken = new Window("broken", _ => Task.FromException<JsonNode?>(new IOException("closed")));
        var detached = new Window("detached", State(false, true));
        var ready = new Window("ready", State(true, false));
        var focused = new Window("focused", State(true, true));
        Task<Window?> Select(IEnumerable<Window> windows) => RendererSelection.MainShell(windows, (window, limit) => window.Query(limit), timeout);
        var clock = Stopwatch.StartNew();
        var chosen = await Select([.. stalled, broken, detached, ready]);
        check(chosen == ready && clock.Elapsed < TimeSpan.FromMilliseconds(1500),
            "응답하지 않는 창은 병렬 조회의 짧은 제한 시간 뒤 제외되고 실패한 창은 건너뜀");
        check(await Select([ready, focused]) == focused && await Select([detached, ready]) == ready, "초점이 있는 메인 창을 우선하고 분리 창은 제외");

        clock.Restart();
        try
        {
            await RendererSelection.WaitForMainShell<Window>(() => [detached, stalled[0]], Select, TimeSpan.FromMilliseconds(600), CancellationToken.None);
            check(false, "메인 창이 없으면 상한 뒤 표시 불가 오류");
        }
        catch (InvalidDataException error)
        {
            check(error.Message.Contains("메인 창", StringComparison.Ordinal) && clock.Elapsed < TimeSpan.FromSeconds(5), "메인 창이 없으면 상한 뒤 표시 불가 오류");
        }
        try
        {
            await RendererSelection.WaitForMainShell<Window>(() => [], Select, TimeSpan.FromMilliseconds(300), CancellationToken.None);
            check(false, "연결된 창이 없으면 연결 안 됨 오류");
        }
        catch (TrayActionException error) { check(error.Code == "not-connected", "연결된 창이 없으면 연결 안 됨 오류"); }
        var polls = 0;
        var late = await RendererSelection.WaitForMainShell<Window>(() => ++polls < 3 ? [detached] : [detached, ready], Select, TimeSpan.FromSeconds(10), CancellationToken.None);
        check(late == ready && polls >= 3, "늦게 준비된 메인 창은 대기 중에 선택");

        // A startup import outlives the selection limit: it waits for Codex instead of failing.
        var attempts = 0;
        var waited = 0;
        var imported = await RendererSelection.RetryUntilMainShell(_ => ++attempts switch
        {
            1 => throw new TrayActionException("not-connected"),
            2 => throw RendererSelection.MainShellUnavailable(),
            _ => Task.FromResult("imported"),
        }, _ => waited++, TimeSpan.FromMilliseconds(10), CancellationToken.None);
        check(imported == "imported" && attempts == 3 && waited == 1, "가져오기는 Codex 메인 창이 준비될 때까지 다시 시도하고 대기 알림은 한 번만");
        try
        {
            await RendererSelection.RetryUntilMainShell<string>(_ => throw new InvalidDataException("파일 없음"), null, TimeSpan.FromMilliseconds(10), CancellationToken.None);
            check(false, "메인 창 대기가 아닌 실패는 다시 시도하지 않음");
        }
        catch (InvalidDataException error) { check(!RendererSelection.IsWaitingForCodex(error), "메인 창 대기가 아닌 실패는 다시 시도하지 않음"); }
        using var stopping = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));
        try
        {
            await RendererSelection.RetryUntilMainShell<string>(_ => throw new TrayActionException("not-connected"), null, TimeSpan.FromMilliseconds(10), stopping.Token);
            check(false, "CoSkin이 종료되면 대기 중인 가져오기도 멈춤");
        }
        catch (OperationCanceledException) { check(true, "CoSkin이 종료되면 대기 중인 가져오기도 멈춤"); }
    }
}
