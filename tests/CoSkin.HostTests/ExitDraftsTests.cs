using CoSkin;
using System.Text.Json.Nodes;

internal static class ExitDraftsTests
{
    internal static async Task Run(Action<bool, string> check)
    {
        var unconfirmed = new List<string>();
        Task<JsonNode?> Answer(string window) => window switch
        {
            "saved" => Task.FromResult<JsonNode?>(JsonValue.Create(true)),
            "failed" => Task.FromResult<JsonNode?>(JsonValue.Create(false)),
            "undefined" => Task.FromResult<JsonNode?>(null),
            "text" => Task.FromResult<JsonNode?>(JsonValue.Create("true")),
            "timeout" => Task.FromException<JsonNode?>(new TimeoutException()),
            _ => throw new InvalidOperationException("synchronous failure")
        };
        var count = await ExitDrafts.Persist(["saved", "failed", "undefined", "text", "timeout", "throws"], Answer, (window, _) => unconfirmed.Add(window));
        check(count == 5 && unconfirmed.Order().SequenceEqual(["failed", "text", "throws", "timeout", "undefined"]), "종료 전 초안은 명시적 true 응답만 저장 완료로 인정");
        check(await ExitDrafts.Persist(["saved", "saved"], Answer, (_, _) => { }) == 0, "모든 창이 저장을 확인하면 미저장 창 없음");
        var asked = 0;
        check(ExitDrafts.Decide(0, _ => { asked++; return false; }) && asked == 0, "모두 저장되면 사용자에게 묻지 않고 종료");
        check(!ExitDrafts.Decide(2, unsaved => { asked = unsaved; return false; }) && asked == 2, "저장 실패 시 사용자가 폐기를 고르지 않으면 종료하지 않음");
        check(ExitDrafts.Decide(1, _ => true), "사용자가 명시적으로 폐기를 고른 경우에만 저장 실패 후 종료");
        foreach (var locale in new[] { "ko-KR", "en-US", "ja", "zh-CN", "fr" })
            check(ExitDrafts.Prompt(locale, 3).Contains('3'), "초안 저장 실패 종료 확인 문구 " + locale);
    }
}
