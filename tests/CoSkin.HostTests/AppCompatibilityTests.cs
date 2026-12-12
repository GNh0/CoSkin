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
