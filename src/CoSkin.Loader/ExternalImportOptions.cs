namespace CoSkin;

internal static class ExternalImportOptions
{
    internal static bool ShowLibrary(JsonObject command)
    {
        JsonContract.Fields(command, "op", "path", "port", "codexPid", "showLibrary", "previewDiagnostics", "compatibilityDiagnostics", "domProbe", "playbackDiagnostics");
        foreach (var field in command)
            if (field.Key is "domProbe" or "compatibilityDiagnostics" or "previewDiagnostics" or "playbackDiagnostics" &&
                (command["op"]?.GetValue<string>() != "health" ||
                 field.Value is not JsonValue option || !option.TryGetValue<bool>(out _)))
                throw Invalid("진단은 상태 읽기의 참·거짓 옵션이어야 합니다.");
        if (!command.ContainsKey("showLibrary")) return true;
        if (command["op"]?.GetValue<string>() != "import" ||
            command["showLibrary"] is not JsonValue value || !value.TryGetValue<bool>(out var show))
            throw Invalid("화면 표시 옵션은 가져오기 요청의 참·거짓 값이어야 합니다.");
        return show;
    }
}
