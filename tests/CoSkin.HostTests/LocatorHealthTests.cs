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

        var monitor = new LocatorHealthCheck();
        var main = LocatorHealthStatus.Parse(Health("[\"main.surface\"]"))!;
        var entry = LocatorHealthStatus.Parse(Health("[\"sidebar.entry-anchor\"]"))!;
        var healthy = LocatorHealthStatus.Parse(Health("[]"))!;
        static TimeSpan At(double seconds) => TimeSpan.FromSeconds(seconds);
        check(monitor.Observe(healthy, At(0)) == healthy && monitor.Next == At(60), "정상 화면은 분당 한 번만 확인");
        check(monitor.Observe(main, At(60)) is { Pending: true } && monitor.Next == At(62), "첫 누락은 경고 전에 2초 뒤 재검사");
        check(monitor.Observe(main, At(68)) is { Pending: true } && monitor.Observe(healthy, At(70)) == healthy &&
            monitor.Next == At(130), "8.2초 만에 돌아온 중앙 영역은 경고 없이 정상 주기로 복귀");
        check(monitor.Observe(main, At(130)) is { Pending: true } && monitor.Observe(entry, At(138)) is { Pending: true } &&
            monitor.Observe(entry, At(140)) is { Pending: true }, "서로 다른 영역의 누락 시간을 합산하지 않음");
        check(monitor.Observe(entry, At(148)) == entry && monitor.Next == At(153), "지속 누락은 실제 경고 후 5초마다 복구 확인");
        check(monitor.Observe(healthy, At(153)) == healthy && monitor.Next == At(213), "복구를 발견한 첫 검사에서 경고 해제");
        monitor.Observe(main, At(213));
        monitor.Reset(At(245));
        check(monitor.Observe(main, At(245)) is { Pending: true }, "숨긴 시간이나 이전 문서 상태가 경고에 포함되지 않음");
        check(monitor.Observe(null, At(247)) is null && monitor.Next == At(252) &&
            monitor.Observe(main, At(257)) is { Pending: true }, "응답하지 않은 검사는 누락을 확정하지 않음");

        var split = LocatorHealthStatus.Parse(Health("[]", "[\"composer.surface\"]"))!;
        check(monitor.Observe(split, At(270)) == split && !split.Degraded && split.Lost == 0 &&
            split.Ambiguous.Length == 1 && monitor.Next == At(330), "선택 영역의 중복은 진단에만 남기고 정상 검사 주기 유지");
        var doubleInput = LocatorHealthStatus.Parse(Health("[\"main.surface\"]", "[\"composer.surface\"]"))!;
        check(monitor.Observe(main, At(330)) is { Pending: true } && monitor.Observe(doubleInput, At(334)) is { Pending: true } &&
            monitor.Observe(main, At(340)) == main, "입력창 수가 바뀌어도 중앙 영역의 지속 누락은 표시");
        var later = Health("[\"main.surface\"]");
        later["losses"] = new JsonObject { ["main.surface"] = 2 };
        check(monitor.Observe(LocatorHealthStatus.Parse(later), At(345)) is { Pending: true },
            "검사 사이 복구 후 다시 발생한 누락에 이전 누락 시간을 합산하지 않음");
        var pair = LocatorHealthStatus.Parse(Health("[\"main.surface\",\"sidebar.entry-anchor\"]"))!;
        monitor.Observe(main, At(350));
        monitor.Observe(pair, At(354));
        monitor.Observe(main, At(358));
        check(monitor.Observe(pair, At(362))?.Missing is ["main.surface"] && monitor.Observe(main, At(366)) == main,
            "다른 핵심 영역이 깜빡여도 계속 누락된 대화 영역만 경고");

        check(LocatorHealthBoard.Tip("ko-KR", main).EndsWith("대화 영역 다시 찾는 중") &&
            LocatorHealthBoard.Tip("en", entry).EndsWith("theme button location") &&
            LocatorHealthBoard.Tip("zh-CN", main).EndsWith("对话区") &&
            LocatorHealthBoard.Tip("ja", main).Contains("会話エリア"), "트레이가 네 언어로 누락된 화면과 자동 재탐색을 안내");
        var board = new LocatorHealthBoard { Locale = () => "ko" };
        var tips = new List<string?>();
        board.TipChanged += tips.Add;
        board.Update("1", main with { Pending = true });
        check(tips.Count == 0 && board.Tip() is null, "일시 누락은 진단에만 남기고 경고 보류");
        board.Update("1", LocatorHealthStatus.Parse(Health("[]")));
        check(tips.Count == 0 && board.Tip() is null, "모든 대상을 찾으면 트레이 안내 없음");
        board.Update("1", LocatorHealthStatus.Parse(Health("[\"sidebar.surface\",\"main.surface\"]", "[\"main.surface\"]")));
        check(tips.LastOrDefault() == "CoSkin · Codex 26.1209: 14개 중 2개 대상 못 찾음", "못 찾은 대상 수를 트레이에 표시: " + tips.LastOrDefault());
        board.Update("1", LocatorHealthStatus.Parse(Health("[\"sidebar.surface\",\"main.surface\"]", "[\"main.surface\"]")));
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
