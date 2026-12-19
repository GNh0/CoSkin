using System.Diagnostics;
using System.Text.Json.Nodes;
using CoSkin;

/// <summary>The typed host-to-renderer call encoder: exact strings, escaping and missing-controller semantics.</summary>
internal static class RendererCallsTests
{
    private const string Hostile = "</script><!-- '\"\\ \u2028\u2029 ${x} `tick` 한글 \u0000 ;alert(1)//";

    internal static async Task Run(Action<bool, string> check, string scratch)
    {
        check(RendererScript.Expression(RendererMethod.Heartbeat) == "window.__coskin?.heartbeat()",
            "인수 없는 렌더러 호출은 기존 optional chaining 문자열과 같음");
        check(RendererScript.Expression(RendererMethod.RefreshDecorations) == "window.__coskin?.refreshDecorations()",
            "새로고침 호출 문자열은 파이프 fixture 계약과 같음");
        check(RendererScript.Expression(RendererMethod.ReceiveSummary.With(new JsonObject())) == "window.__coskin?.receiveSummary({})",
            "요약 전달은 JSON 인수 하나로 인코딩");
        check(RendererScript.Expression(RendererMethod.OpenLibrary.With().Required()) == "window.__coskin.openLibrary()",
            "Required 호출은 컨트롤러가 없으면 페이지에서 실패하도록 optional chaining을 쓰지 않음");
        check(RendererScript.Expression(RendererMethod.PersistDraftForExit.With().OrElse(true)) == "(window.__coskin?.persistDraftForExit() ?? true)",
            "대체값은 괄호로 감싼 ?? 식으로 인코딩");
        check(RendererScript.Expression(RendererMethod.BackgroundViewToggle) == "window.__coskin?.backgroundView?.toggle()",
            "컨트롤러 속성의 메서드는 경로마다 optional chaining 유지");
        check(RendererScript.Expression(RendererMethod.DomProbe) == "window.__coskin?.domProbe?.()",
            "optionalMember 메서드는 멤버가 없을 때 호출을 건너뜀");
        check(RendererScript.Expression(RendererMethod.Decode.With(new JsonObject { ["token"] = "t" }, "image/png")) == "window.__coskinDecode({\"token\":\"t\"},\"image/png\")",
            "페이지 함수는 window 전역 함수로 인수 순서대로 호출");
        var effects = WindowEffects.Plan(resync: false, previousPlaying: true, playing: false, previousVisible: true, visible: false);
        check(effects.Script().Build() == "window.__coskin?.suspend(true);window.__coskin?.pauseMotion(true)" && effects.Timeout == TimeSpan.FromSeconds(2),
            "최소화 시 영상 위치를 보존한 뒤 슬롯을 한 번의 요청으로 반환");
        var restore = WindowEffects.Plan(false, false, true, false, true);
        check(restore.Script().Build() == "window.__coskin?.pauseMotion(false);window.__coskin?.suspend(false)",
            "창을 복원하기 전에 재생 권한을 먼저 부여");
        var compatibility = new RendererScript().Set(RendererGlobal.CompatibilityHotfix, null).Call(RendererMethod.ReceiveCompatibility.With((JsonNode?)null).OrElse(null)).Build();
        check(compatibility == "window.__coskinCompatibilityHotfix=null;(window.__coskin?.receiveCompatibility?.(null) ?? null)",
            "호환 핫픽스 전달은 전역 설정과 컨트롤러 호출을 한 식으로 유지");

        var hostile = new JsonObject { ["name"] = Hostile, ["nested"] = new JsonArray(Hostile, 1, true, null) };
        var encoded = RendererScript.Expression(RendererMethod.ReceiveSummary.With(hostile));
        check(!encoded.Contains('<') && !encoded.Contains('\'') && !encoded.Contains('\u2028') && !encoded.Contains('`') && !encoded.Contains('\0'),
            "신뢰할 수 없는 문자열의 꺾쇠·따옴표·줄 구분자·백틱·NUL은 모두 이스케이프");
        Reject(() => RendererScript.Expression(RendererMethod.ReceiveSummary), "인수 개수 불일치 거절");
        Reject(() => RendererScript.Expression(RendererMethod.PauseMotion.With("true")), "불리언 인수에 문자열 위장 거절");
        Reject(() => RendererScript.Expression(RendererMethod.ReceiveSummary.With(new JsonArray())), "객체 인수에 배열 거절");
        Reject(() => RendererScript.Expression(RendererMethod.ReceiveSummary.With((JsonNode?)null)), "필수 객체 인수에 null 거절");
        Reject(() => RendererScript.Expression(RendererMethod.ReceiveMediaBackend.With(1)), "문자열 인수에 숫자 거절");
        Reject(() => new RendererScript().Build(), "빈 스크립트 실행 거절");
        var samples = RendererMethod.All.Select(method => RendererScript.Expression(method.With(method.Arguments.Select(Sample).ToArray()))).ToArray();
        check(samples.Length == RendererMethod.All.Count && samples.All(expression => expression.StartsWith("window.", StringComparison.Ordinal) || expression.StartsWith("(typeof window.", StringComparison.Ordinal)),
            "프로토콜의 모든 렌더러 메서드가 견본 인수로 인코딩됨");

        // Evaluate the encoded expressions in a clean JavaScript context to prove
        // the runtime meaning, not only the text.
        var cases = new JsonArray
        {
            Case("roundtrip", encoded, "controller", null),
            Case("absent", encoded, "absent", null),
            Case("required-absent", RendererScript.Expression(RendererMethod.ReceiveSummary.With(hostile).Required()), "absent", null),
            Case("fallback-absent", RendererScript.Expression(RendererMethod.PersistDraftForExit.With().OrElse(true)), "absent", null),
            Case("fallback-undefined", RendererScript.Expression(RendererMethod.PersistDraftForExit.With().OrElse(true)), "controller", null),
            Case("protected-absent", RendererScript.Expression(RendererMethod.ConnectionProtected.With().OrElse(true)), "absent", null),
            Case("protected-live", RendererScript.Expression(RendererMethod.ConnectionProtected.With().OrElse(true)), "controller", null),
            Case("member-missing", RendererScript.Expression(RendererMethod.CompatibilityDiagnostics), "controller", null),
            Case("nested", RendererScript.Expression(RendererMethod.BackgroundViewToggle), "controller", null),
            Case("guarded-absent", RendererScript.Expression(RendererMethod.ValidateCompatibility.With(new JsonObject())), "absent", null),
            Case("page-absent", RendererScript.Expression(RendererMethod.Validate.With(new JsonObject())), "absent", null),
            Case("globals", new RendererScript().Set(RendererGlobal.SessionId, Hostile).SetField(RendererField.SessionId, Hostile).Build(), "controller",
                "[window.__coskinSessionId, window.__coskin.sessionId]"),
            Case("field-absent", new RendererScript().Set(RendererGlobal.SessionId, "s").SetField(RendererField.SessionId, "s").Build(), "absent", "window.__coskinSessionId"),
            Case("proto-key", RendererScript.Expression(RendererMethod.ReceiveSummary.With(Proto())), "controller", null),
            Case("proto-prototype", RendererScript.Expression(RendererMethod.ReceiveSummary.With(Proto())), "controller",
                "[Object.getPrototypeOf(window.__coskinLast.themes) === Object.prototype, Object.keys(window.__coskinLast.themes)]"),
        };
        var path = Path.Combine(scratch, "renderer-calls.json");
        await File.WriteAllTextAsync(path, cases.ToJsonString());
        var results = await Evaluate(path);
        bool Value(string name, Func<JsonNode?, bool> predicate) => results[name] is JsonObject result && result.ContainsKey("value") && predicate(result["value"]);
        bool Error(string name, string type) => results[name]?["error"]?.GetValue<string>() == type;
        bool Undefined(string name) => results[name]?["undefined"]?.GetValue<bool>() == true;
        check(Value("roundtrip", value => value?["name"]?.GetValue<string>() == Hostile && value?["nested"]?[0]?.GetValue<string>() == Hostile),
            "적대적 문자열이 렌더러에서 원래 값 그대로 복원");
        check(Undefined("absent"), "컨트롤러가 없으면 기본 호출은 예외 없이 undefined");
        check(Error("required-absent", "TypeError"), "컨트롤러가 없으면 Required 호출은 TypeError");
        check(Value("fallback-absent", value => value?.GetValue<bool>() == true) && Value("fallback-undefined", value => value?.GetValue<bool>() == true),
            "대체값은 컨트롤러가 없거나 undefined를 돌려줄 때 적용");
        check(Value("protected-absent", value => value?.GetValue<bool>() == true) && Value("protected-live", value => value?.GetValue<bool>() == false),
            "연결 보호 확인은 컨트롤러가 없을 때 보호로 보고 실제 false는 유지");
        check(Undefined("member-missing"), "선택 멤버가 없는 컨트롤러는 예외 없이 undefined");
        check(Value("nested", value => value?.GetValue<bool>() == true), "컨트롤러 속성의 메서드 호출");
        check(Undefined("guarded-absent") && Error("page-absent", "TypeError"), "보호된 페이지 함수만 없을 때 건너뜀");
        check(Value("globals", value => value?[0]?.GetValue<string>() == Hostile && value?[1]?.GetValue<string>() == Hostile),
            "전역 값과 컨트롤러 필드 설정이 적대적 문자열을 보존");
        check(Value("field-absent", value => value?.GetValue<string>() == "s"), "컨트롤러가 없으면 필드 설정을 건너뛰고 전역 값만 남김");
        check(Value("proto-key", value => value?["themes"]?["__proto__"]?["name"]?.GetValue<string>() == Hostile && value?["themes"]?["plain"]?.GetValue<int>() == 1),
            "__proto__ 키가 있는 JSON도 JSON.parse와 같이 자기 속성으로 전달");
        check(Value("proto-prototype", value => value?[0]?.GetValue<bool>() == true && value?[1]?.AsArray().Select(key => key!.GetValue<string>()).SequenceEqual(["__proto__", "plain"]) == true),
            "__proto__ 키는 전달된 객체의 프로토타입을 바꾸지 않음");
        check(RendererScript.Expression(RendererMethod.ReceiveSummary.With(Proto())).StartsWith("window.__coskin?.receiveSummary(JSON.parse(\"", StringComparison.Ordinal) &&
            RendererScript.Expression(RendererMethod.ReceiveSummary.With(hostile)) == "window.__coskin?.receiveSummary(" + hostile.ToJsonString() + ")",
            "__proto__ 키가 있는 값만 JSON.parse로 감싸고 나머지는 기존 리터럴 그대로");
        static JsonObject Proto() => new() { ["themes"] = new JsonObject { ["__proto__"] = new JsonObject { ["name"] = Hostile }, ["plain"] = 1 } };

        static JsonNode? Sample(RendererArgKind kind) => kind switch
        {
            RendererArgKind.Boolean => true,
            RendererArgKind.String => "value",
            RendererArgKind.NullableObject => null,
            _ => new JsonObject(),
        };
        void Reject(Action action, string name)
        {
            try { action(); check(false, name); }
            catch (Exception error) when (error is ArgumentException or InvalidOperationException) { check(true, name); }
        }
    }

    private static JsonObject Case(string name, string expression, string fixture, string? after) =>
        new() { ["name"] = name, ["expression"] = expression, ["fixture"] = fixture, ["after"] = after };

    private static async Task<JsonObject> Evaluate(string path)
    {
        const string Script = """
            const vm = require('node:vm');
            const cases = JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'));
            const out = {};
            for (const item of cases) {
              const context = {};
              context.window = context;
              if (item.fixture === 'controller') context.__coskin = {
                receiveSummary(value) { context.__coskinLast = value; return value; },
                persistDraftForExit() { return undefined; },
                connectionProtected() { return false; },
                backgroundView: { toggle() { return true; } },
              };
              try {
                let value = vm.runInNewContext(item.expression, context);
                if (item.after) value = vm.runInNewContext(item.after, context);
                out[item.name] = value === undefined ? { undefined: true } : { value };
              } catch (error) {
                out[item.name] = { error: error?.constructor?.name ?? 'Error' };
              }
            }
            console.log(JSON.stringify(out));
            """;
        var start = new ProcessStartInfo("node") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        start.ArgumentList.Add("-e");
        start.ArgumentList.Add(Script);
        start.ArgumentList.Add(path);
        using var child = Process.Start(start) ?? throw new Exception("렌더러 호출 검사를 시작하지 못했습니다.");
        var output = child.StandardOutput.ReadToEndAsync();
        var errors = child.StandardError.ReadToEndAsync();
        await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20));
        if (child.ExitCode != 0) throw new Exception("렌더러 호출 검사 실패: " + await errors);
        return JsonNode.Parse(await output)!.AsObject();
    }
}
