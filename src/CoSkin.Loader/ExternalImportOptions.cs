using System.Text.Json.Nodes;
namespace CoSkin;

internal static class ExternalImportOptions
{
    internal static bool ShowLibrary(JsonObject command)
    {
        JsonContract.Fields(command, "op", "path", "port", "codexPid", "showLibrary", "previewDiagnostics", "compatibilityDiagnostics", "domProbe");
        if (command.ContainsKey("domProbe") &&
            (command["op"]?.GetValue<string>() != "health" ||
             command["domProbe"] is not JsonValue probe || !probe.TryGetValue<bool>(out _)))
            throw new InvalidDataException("화면 구조 진단은 상태 읽기의 참·거짓 옵션이어야 합니다.");
        if (command.ContainsKey("compatibilityDiagnostics") &&
            (command["op"]?.GetValue<string>() != "health" ||
             command["compatibilityDiagnostics"] is not JsonValue compatibility || !compatibility.TryGetValue<bool>(out _)))
            throw new InvalidDataException("앱 호환 진단은 상태 읽기의 참·거짓 옵션이어야 합니다.");
        if (command.ContainsKey("previewDiagnostics") &&
            (command["op"]?.GetValue<string>() != "health" ||
             command["previewDiagnostics"] is not JsonValue diagnostics || !diagnostics.TryGetValue<bool>(out _)))
            throw new InvalidDataException("미리보기 진단은 상태 읽기의 참·거짓 옵션이어야 합니다.");
        if (!command.ContainsKey("showLibrary")) return true;
        if (command["op"]?.GetValue<string>() != "import" ||
            command["showLibrary"] is not JsonValue value || !value.TryGetValue<bool>(out var show))
            throw new InvalidDataException("화면 표시 옵션은 가져오기 요청의 참·거짓 값이어야 합니다.");
        return show;
    }
}
