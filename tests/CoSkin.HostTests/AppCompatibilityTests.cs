using CoSkin;
using System.Text.Json.Nodes;

internal static class AppCompatibilityTests
{
    internal static void Run(Action<bool,string> check, Action<Action,string> reject, string scratch)
    {
        JsonObject Document() => JsonNode.Parse("""
            {"format":"coskin.app-compatibility","formatVersion":1,"id":"native-test","appId":"openai.codex.desktop","minAppVersion":"26.1013","maxAppVersion":"26.1013.65535.65535","strategies":{"shell":{"maxDepth":22}},"anchors":[{"tag":"section","attribute":"data-future-main","value":"true"}],"messageAnchors":[{"tag":"div","classToken":"future-message"}]}
            """)!.AsObject();
        var root = Path.Combine(scratch, "compatibility"); Directory.CreateDirectory(root);
        var store = new AppCompatibilityStore(root);
        check(store.Read() is null, "호환 핫픽스 미설치는 기본 자동 탐색으로 시작");
        var first = Document(); store.Commit(first);
        check(store.Read()!["id"]!.GetValue<string>() == "native-test", "호환 핫픽스는 코어 번들·라이브러리와 독립 저장");
        check(store.Previous() is null, "첫 핫픽스도 미설치 상태로 복원 가능");
        var second = Document(); second["id"] = "second"; store.Commit(second);
        store.Commit(store.Previous());
        check(store.Read()!["id"]!.GetValue<string>() == "native-test", "이전 호환 규칙의 정확한 되돌리기");
        var before = File.ReadAllBytes(Path.Combine(root,"app-compatibility.json"));
        foreach (var mutation in new Action<JsonObject>[] {
            d=>d["script"]="alert(1)", d=>d["formatVersion"]="1", d=>d["appId"]="other", d=>d["maxAppVersion"]="26.1012",
            d=>d["strategies"]!["shell"]!["maxNodes"]=1000000, d=>d["strategies"]!["shell"]!["maxDepth"]=3.5,
            d=>d["anchors"]![0]!["tag"]="script", d=>d["anchors"]![0]!["value"]="true\"] *",
            d=>d["messageAnchors"]![0]!["tag"]="script", d=>d["messageAnchors"]![0]!["classToken"]="message,body", d=>d["messageAnchors"]![0]!["attribute"]="data-conflict",
            d=>d["strategies"]!["pseudo"]=new JsonObject {["enabled"]="true"}
        }) {
            var invalid=Document(); mutation(invalid);
            reject(()=>store.Commit(invalid),"유효하지 않은 호환 핫픽스는 원본 저장 전에 거절");
            check(before.SequenceEqual(File.ReadAllBytes(Path.Combine(root,"app-compatibility.json"))),"거절한 핫픽스가 현재 규칙을 바꾸지 않음");
        }
        var withTargets = Document();
        withTargets["targets"] = JsonNode.Parse("""{"main.surface":[{"role":"main"},{"tag":"div","classPrefix":"_WorkspaceContent_"}],"navigation.search":[{"label":"Search chats"},{"tag":"button","attribute":"data-search","value":"true"}]}""");
        store.Commit(withTargets);
        check(store.Read()!["targets"]!["main.surface"]!.AsArray().Count == 2, "프로파일 대상 표식(targets)을 가진 서명 핫픽스 허용");
        foreach (var bad in new[] {
            """{"main.surface":[{"selector":"main *"}]}""", """{"main.surface":[{"role":"main","label":"x"}]}""",
            """{"main.surface":[{"role":"presentation"}]}""", """{"main.surface":[{"tag":"script","role":"main"}]}""",
            """{"main.surface":[{"classPrefix":"a b"}]}""", """{"main.surface":[]}""", """{"Main Surface!":[{"role":"main"}]}""",
            """{"main.surface":[{"label":"bad\u0001"}]}""", """{"main.surface":[{"role":"main","value":"x"}]}""" })
        {
            var invalid = Document(); invalid["targets"] = JsonNode.Parse(bad);
            reject(() => store.Commit(invalid), "잘못된 대상 표식 거절: " + bad);
        }
        var repository = new DirectoryInfo(AppContext.BaseDirectory);
        while (repository is not null && !File.Exists(Path.Combine(repository.FullName, "tests", "fixtures", "compatibility-targets.json"))) repository = repository.Parent;
        var cases = JsonNode.Parse(File.ReadAllText(Path.Combine(repository!.FullName, "tests", "fixtures", "compatibility-targets.json")))!;
        foreach (var valid in cases["valid"]!.AsArray())
        {
            var document = Document(); document["targets"] = valid!.DeepClone();
            AppCompatibilityStore.Validate(document);
            check(true, "렌더러와 같은 대상 핫픽스 허용: " + valid.ToJsonString());
        }
        foreach (var invalid in cases["invalid"]!.AsArray())
        {
            var document = Document(); document["targets"] = invalid!.DeepClone();
            reject(() => AppCompatibilityStore.Validate(document), "렌더러와 같은 대상 핫픽스 거절: " + invalid.ToJsonString());
        }
        check(AppProfileTargets.Apps["openai.codex.desktop"].Targets["workspace.row"].Anchor && AppProfileTargets.Apps["openai.codex.desktop"].Targets["workspace.row"].Steps.Contains("sidebar-and-main"), "호스트 대상 이름표는 번들 프로파일에서 생성");
        // A stored policy that no longer validates is moved aside once; later starts use the built-in profiles.
        File.WriteAllText(Path.Combine(root, "app-compatibility.json"), """{"format":"coskin.app-compatibility","formatVersion":1,"id":"stale","appId":"openai.codex.desktop","minAppVersion":"26.1013","maxAppVersion":"26.1013.65535.65535","targets":{"retired.panel":[{"role":"main"}]}}""");
        reject(() => store.Read(), "저장된 정책이 현재 대상 이름표와 맞지 않으면 오류 보고");
        check(File.Exists(store.QuarantinePath) && store.Read() is null, "잘못된 저장 정책은 격리하고 기본 프로파일로 시작");
        store.Commit(withTargets);
        check(store.Read()!["targets"] is not null, "격리 뒤에도 새 핫픽스 설치 가능");
        File.WriteAllText(Path.Combine(root, "app-compatibility.json"), "{");
        store.Commit(withTargets);
        check(store.Read()!["targets"] is not null && File.ReadAllText(store.QuarantinePath) == "{", "읽을 수 없는 현재 정책이 새 핫픽스 설치를 막지 않음");
        // Renderer reports written to diagnostics files keep structure and drop private page content.
        var report = JsonNode.Parse("""
            {"document":"k3-9f","url":"app://codex/C:/Users/me/Secret Project/index.html?thread=Trip#plan",
             "rows":[{"aria-label":"Trip to Lisbon","title":"Search","text":"Draft the budget","inline":"color: red; background: url(C:/Users/me/a.png)"}],
             "error":"read C:\\Users\\me\\Secret\\notes.txt for 6a0b1fdb-8088-4c4e-9e2f-0123456789ab",
             "fingerprint":{"body":[["div",{"data-app-action-sidebar-thread-id":"local:01a0","aria-label":"Trip to Lisbon"},"Draft the budget",["script\"",{},"Search"]]]},
             "bad key!":"x"}
            """)!;
        var clean = DiagnosticReports.Sanitize(report)!.ToJsonString();
        foreach (var secret in new[] { "Lisbon", "Draft the budget", "Secret", "notes.txt", "6a0b1fdb", "thread=Trip", "url(C:", "script", "bad key" })
            check(!clean.Contains(secret, StringComparison.Ordinal), "진단 파일에 개인 내용 없음: " + secret);
        check(clean.Contains("\"title\":\"Search\"") && clean.Contains("\"app://codex/") && clean.Contains("data-app-action-sidebar-thread-id"), "진단 파일은 프로파일 문구·URL 구조·표식 이름 유지");
        check(DiagnosticReports.RedactUrl("https://chatgpt.com/c/6a0b1fdb-8088-4c4e-9e2f-0123456789ab?model=x#top") == "https://chatgpt.com/c/#36?#7#3", "URL은 경로 표식과 길이만 보존");
        check(DiagnosticReports.Document(JsonValue.Create("k3-9f/../x")) == "k3-9fx" && DiagnosticReports.Document(null) == "doc", "문서 세대 이름은 파일 이름 문자만 사용");
        var reports = Path.Combine(scratch, "reports");
        var firstWindow = DiagnosticReports.Write(reports, "compatibility", "tA1", "d1", report, CancellationToken.None).GetAwaiter().GetResult();
        var secondWindow = DiagnosticReports.Write(reports, "compatibility", "tB2", "d1", report, CancellationToken.None).GetAwaiter().GetResult();
        var reload = DiagnosticReports.Write(reports, "compatibility", "tA1", "d2", report, CancellationToken.None).GetAwaiter().GetResult();
        check(new[] { firstWindow, secondWindow, reload }.Distinct().Count() == 3 && File.ReadAllText(firstWindow).Contains("rows"), "renderer id가 같아도 창·문서별 진단 파일 분리");
        for (var index = 0; index < 30; index++) DiagnosticReports.Write(reports, "dom-probe", "w" + index, "d", null, CancellationToken.None).GetAwaiter().GetResult();
        check(Directory.GetFiles(Path.Combine(reports, "diagnostics"), "dom-probe-*.json").Length == 24, "진단 파일은 종류별 최신 몇 개만 유지");
        var summary = DiagnosticReports.CompatibilitySummary(JsonNode.Parse("""
            {"policy":{"appVersion":"27.1.2","profile":"26.1209","profileReason":"newer","verified":false,"hotfix":null,"applicable":false,"rejected":{"id":"stale"}},
             "locator":{"summary":{"core":12,"coreFound":11,"missing":["main.surface"],"ambiguous":[],"fallback":["workspace.row"],"disabled":["navigation.bar"]},"targets":{"main.surface":{"status":"missing"}}}}
            """));
        check(summary["verified"]!.GetValue<bool>() == false && summary["rejectedHotfix"]!.GetValue<string>() == "stale" && summary["missing"]![0]!.GetValue<string>() == "main.surface" && summary["disabled"]!.AsArray().Count == 1 && summary.Count < 16, "명령 응답은 호환 진단 요약만 포함");
        store.Commit(null); check(store.Read() is null,"호환 규칙 제거는 코어의 기본 전략 복원");
        var oversized=Path.Combine(root,"oversized.json"); File.WriteAllText(oversized,new string(' ',AppCompatibilityStore.MaximumBytes+1));
        reject(()=>AppCompatibilityStore.ReadFile(oversized),"호환 핫픽스 파일 크기 제한");
        var duplicate=Path.Combine(root,"duplicate.json"); File.WriteAllText(duplicate,"{\"format\":\"x\",\"format\":\"y\"}");
        reject(()=>AppCompatibilityStore.ReadFile(duplicate),"호환 규칙의 중복 JSON 키 거절");
        var options=LaunchOptions.Parse(["--compatibility-hotfix",duplicate,"--store",root]);
        check(options.Command==LaunchCommand.CompatibilityHotfix&&options.CompatibilityPath==Path.GetFullPath(duplicate),"독립 호환 핫픽스 CLI 경로");
        check(LaunchOptions.Parse(["--compatibility-rollback","--store",root]).Command==LaunchCommand.CompatibilityRollback,"독립 호환 핫픽스 롤백 CLI");
        reject(()=>LaunchOptions.Parse(["--compatibility-hotfix",duplicate,"--import",duplicate]),"테마 가져오기와 호환 업데이트 명령 혼용 거절");
        check(ExternalImportOptions.ShowLibrary(new JsonObject{["op"]="health",["compatibilityDiagnostics"]=true}),"호환 진단은 작은 상태 읽기로 분리");
        reject(()=>ExternalImportOptions.ShowLibrary(new JsonObject{["op"]="import",["compatibilityDiagnostics"]=true}),"호환 진단 옵션의 테마 가져오기 혼용 거절");
    }
}
