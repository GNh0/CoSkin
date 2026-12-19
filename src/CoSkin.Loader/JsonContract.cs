namespace CoSkin;

internal static class JsonContract
{
    internal static JsonObject Read(byte[] bytes, int maximumBytes = 2 * 1024 * 1024)
    {
        if (bytes.Length > maximumBytes)
            throw Invalid("JSON 크기 제한을 초과했습니다.");
        try
        {
            return JsonNode.Parse(bytes, documentOptions: new() { MaxDepth = 32, AllowDuplicateProperties = false })
                as JsonObject ?? throw Invalid("JSON 객체가 필요합니다.");
        }
        catch (JsonException error)
        {
            throw Invalid("JSON 형식 또는 중복 키를 확인해 주세요.", error);
        }
    }

    internal static string String(JsonNode? n, string key) => n?[key]?.GetValue<string>() ?? throw Invalid("필수 문자열: " + key);
    internal static void Fields(JsonObject obj, params string[] fields)
    {
        foreach (var p in obj)
            if (!fields.Contains(p.Key))
                throw Invalid("알 수 없는 필드: " + p.Key);
    }
    private static readonly JsonSerializerOptions Indented = new() { WriteIndented = true };
    internal static byte[] Utf8(JsonNode node) => JsonSerializer.SerializeToUtf8Bytes(node, Indented);
    internal static string Serialize(JsonNode node) => node.ToJsonString(Indented);
}
