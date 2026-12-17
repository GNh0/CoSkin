using CoSkin;
using System.Text.Json.Nodes;

internal static class LocatorHealthTests
{
    internal static void Run(Action<bool, string> check)
    {
        static JsonNode Health(string missing, string ambiguous = "[]", string version = "26.1209") => JsonNode.Parse(
            "{\"appVersion\":\"" + version + "\",\"profile\":\"openai.codex.desktop@26.1209\",\"summary\":{\"core\":14,\"coreFound\":" + (14 - JsonNode.Parse(missing)!.AsArray().Count) +
            ",\"missing\":" + missing + ",\"ambiguous\":" + ambiguous + ",\"fallback\":[\"main.surface\"]}}")!;
        var parsed = LocatorHealthStatus.Parse(Health("[\"composer.surface\",\"sidebar.surface\",\"sidebar.surface\"]"));
        check(parsed is { Core: 14, CoreFound: 11 } && parsed.Missing.SequenceEqual(["composer.surface", "sidebar.surface"]),
            "대상 상태 요약을 읽고 중복 이름은 하나로 정리");
        check(LocatorHealthStatus.Parse(JsonNode.Parse("{\"summary\":null}")) is null && LocatorHealthStatus.Parse(null) is null,
            "옛 렌더러나 빈 응답은 상태 없음으로 처리");
        var hostile = LocatorHealthStatus.Parse(JsonNode.Parse("{\"appVersion\":\"1;x=y\\n\",\"summary\":{\"missing\":[\"a,b;c\"]}}"));
        check(hostile is not null && hostile.AppVersion == "1xy" && hostile.Missing.SequenceEqual(["abc"]), "페이지에서 온 이름은 로그 구분자와 제어 문자를 지움");

        var board = new LocatorHealthBoard { Locale = () => "ko" };
        var tips = new List<string?>();
        board.TipChanged += tips.Add;
        board.Update("1", LocatorHealthStatus.Parse(Health("[]")));
        check(tips.Count == 0 && board.Tip() is null, "모든 대상을 찾으면 트레이 안내 없음");
        board.Update("1", LocatorHealthStatus.Parse(Health("[\"composer.surface\"]", "[\"main.surface\"]")));
        check(tips.LastOrDefault() == "CoSkin · Codex 26.1209: 14개 중 2개 대상 못 찾음", "못 찾은 대상 수를 트레이에 표시: " + tips.LastOrDefault());
        board.Update("1", LocatorHealthStatus.Parse(Health("[\"composer.surface\"]", "[\"main.surface\"]")));
        check(tips.Count == 1, "같은 결과는 트레이를 다시 갱신하지 않음");
        board.Remove("1");
        check(tips.Count == 2 && tips[^1] is null, "창이 닫히면 기본 안내로 복원");
        check(LocatorHealthBoard.Tip("en", LocatorHealthStatus.Parse(Health("[\"a\",\"b\",\"c\"]"))!) == "CoSkin · Codex 26.1209: 3 of 14 targets not found", "영어 안내 문구");
        // A core target that matches several elements is listed as both missing and ambiguous.
        var both = LocatorHealthStatus.Parse(Health("[\"main.surface\",\"composer.surface\"]", "[\"main.surface\"]"))!;
        check(both.Lost == 2 && LocatorHealthBoard.Tip("en", both) == "CoSkin · Codex 26.1209: 2 of 14 targets not found",
            "모호한 핵심 대상은 한 번만 셈: " + LocatorHealthBoard.Tip("en", both));
    }
}
