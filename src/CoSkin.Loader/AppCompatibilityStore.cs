using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace CoSkin;

/// <summary>Data-only app policy, independent of themes and the installed core bundle.</summary>
internal sealed class AppCompatibilityStore(string root)
{
    internal const int MaximumBytes = 64 * 1024;
    private string CurrentPath => Path.Combine(Path.GetFullPath(root), "app-compatibility.json");
    private string PreviousPath => Path.Combine(Path.GetFullPath(root), "app-compatibility.previous.json");
    private static bool Pattern(string value, string pattern) => Regex.IsMatch(value, pattern, RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);
    private static Version VersionValue(JsonObject document, string key)
    {
        var text = JsonContract.String(document, key);
        if (!Pattern(text, @"^\d{1,5}(?:\.\d{1,5}){1,3}$")) throw new InvalidDataException("앱 호환 버전 오류");
        var parts = text.Split('.').Select(int.Parse).ToList();
        if (parts.Any(value => value > 65535)) throw new InvalidDataException("앱 호환 버전 범위 오류");
        while (parts.Count < 4) parts.Add(0);
        return new Version(parts[0], parts[1], parts[2], parts[3]);
    }
    internal static bool Supports(JsonObject document, string appVersion)
    {
        if (!Version.TryParse(appVersion, out var app)) return false;
        var normalized = new Version(app.Major, app.Minor, Math.Max(0, app.Build), Math.Max(0, app.Revision));
        return VersionValue(document, "minAppVersion") <= normalized && normalized <= VersionValue(document, "maxAppVersion");
    }
    internal static JsonObject Validate(JsonObject document)
    {
        try { return ValidateCore(document); }
        catch (Exception error) when (error is InvalidOperationException or FormatException or ArgumentException)
        { throw new InvalidDataException("앱 호환 핫픽스 값 형식 오류", error); }
    }
    private static JsonObject ValidateCore(JsonObject document)
    {
        JsonContract.Fields(document, "format", "formatVersion", "id", "appId", "minAppVersion", "maxAppVersion", "strategies", "anchors", "protect", "messageAnchors", "surfaceFixes", "targets");
        if (JsonContract.String(document, "format") != "coskin.app-compatibility" || document["formatVersion"]?.GetValue<int>() != 1 ||
            JsonContract.String(document, "appId") != "openai.codex.desktop" ||
            !Pattern(JsonContract.String(document, "id"), @"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$")) throw new InvalidDataException("앱 호환 핫픽스 계약 오류");
        if (VersionValue(document, "minAppVersion") > VersionValue(document, "maxAppVersion")) throw new InvalidDataException("앱 호환 버전 순서 오류");
        if (document.ContainsKey("strategies"))
        {
            var strategies = document["strategies"] as JsonObject ?? throw new InvalidDataException("호환 전략 형식 오류");
            JsonContract.Fields(strategies, "shell", "pseudo", "composerMask");
            foreach (var entry in strategies)
            {
                var strategy = entry.Value as JsonObject ?? throw new InvalidDataException("호환 전략 형식 오류");
                var ranges = entry.Key == "shell"
                    ? new Dictionary<string, (double Min, double Max)> { ["minCoverage"] = (.75, 1), ["maxDepth"] = (2, 24), ["maxNodes"] = (16, 160) }
                    : entry.Key == "pseudo"
                        ? new Dictionary<string, (double Min, double Max)> { ["minCoverage"] = (.75, 1) }
                        : new Dictionary<string, (double Min, double Max)> { ["maxFadePx"] = (32, 192) };
                JsonContract.Fields(strategy, ["enabled", .. ranges.Keys]);
                if (strategy.ContainsKey("enabled") && strategy["enabled"] is not JsonValue) throw new InvalidDataException("호환 전략 활성 값 오류");
                if (strategy.ContainsKey("enabled") && !strategy["enabled"]!.AsValue().TryGetValue<bool>(out _)) throw new InvalidDataException("호환 전략 활성 값 오류");
                foreach (var range in ranges)
                    if (strategy.ContainsKey(range.Key))
                    {
                        if (strategy[range.Key] is not JsonValue number || !double.TryParse(number.ToJsonString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var value) || !double.IsFinite(value) || value < range.Value.Min || value > range.Value.Max ||
                            (range.Key != "minCoverage" && Math.Truncate(value) != value)) throw new InvalidDataException("호환 전략 범위 오류: " + range.Key);
                    }
            }
        }
        foreach (var key in new[] { "anchors", "protect", "messageAnchors" })
            if (document.ContainsKey(key))
            {
                var locators = document[key] as JsonArray ?? throw new InvalidDataException("호환 표식 형식 오류");
                if (locators.Count > 16) throw new InvalidDataException("호환 표식 개수 제한");
                foreach (var node in locators)
                {
                    var locator = node as JsonObject ?? throw new InvalidDataException("호환 표식 형식 오류");
                    ValidateLocator(locator);
                }
            }
        if (document.ContainsKey("surfaceFixes"))
        {
            if (document["surfaceFixes"] is not JsonArray fixes || fixes.Count > 16) throw new InvalidDataException("호환 표면 수정 개수 제한");
            foreach (var node in fixes)
            {
                var fix = node as JsonObject ?? throw new InvalidDataException("호환 표면 수정 형식 오류");
                JsonContract.Fields(fix, "locator", "clear");
                ValidateLocator(fix["locator"] as JsonObject ?? throw new InvalidDataException("호환 표면 표식 오류"));
                if (fix["clear"] is not JsonArray properties || properties.Count is < 1 or > 4) throw new InvalidDataException("호환 표면 수정 속성 오류");
                var unique = new HashSet<string>(StringComparer.Ordinal);
                foreach (var property in properties)
                {
                    var name = property?.GetValue<string>() ?? "";
                    if (name is not ("background" or "backgroundImage" or "border" or "shadow") || !unique.Add(name)) throw new InvalidDataException("지원하지 않는 표면 수정 속성");
                }
            }
        }
        if (document.ContainsKey("targets")) ValidateTargets(document["targets"]);
        return (JsonObject)document.DeepClone();
    }
    private static readonly HashSet<string> TargetTags = new(StringComparer.Ordinal) { "div", "main", "section", "aside", "nav", "button", "header", "form" };
    private static readonly HashSet<string> TargetRoles = new(StringComparer.Ordinal)
    {
        "main", "navigation", "complementary", "banner", "region", "dialog", "tooltip", "group",
        "button", "textbox", "form", "menuitem", "list", "listitem", "tab", "tabpanel",
    };
    // Extra markers for the renderer's app-profile targets (see app-compatibility.js
    // targetLocators). The host checks shape only; the renderer also rejects
    // target names its profiles do not define.
    private static void ValidateTargets(JsonNode? node)
    {
        var targets = node as JsonObject ?? throw new InvalidDataException("호환 대상 형식 오류");
        if (targets.Count > 16) throw new InvalidDataException("호환 대상 개수 제한");
        foreach (var entry in targets)
        {
            if (!Pattern(entry.Key, @"^[a-z][a-zA-Z0-9.-]{0,63}$")) throw new InvalidDataException("지원하지 않는 호환 대상: " + entry.Key);
            if (entry.Value is not JsonArray list || list.Count is < 1 or > 8) throw new InvalidDataException("호환 대상 표식 개수 제한");
            foreach (var item in list)
            {
                var locator = item as JsonObject ?? throw new InvalidDataException("호환 대상 표식 형식 오류");
                JsonContract.Fields(locator, "tag", "attribute", "value", "classToken", "classPrefix", "role", "label");
                var kinds = new[] { "attribute", "classToken", "classPrefix", "role", "label" }.Count(locator.ContainsKey);
                if (kinds != 1) throw new InvalidDataException("호환 대상 표식 종류 오류");
                if (locator.ContainsKey("tag") && !TargetTags.Contains(JsonContract.String(locator, "tag"))) throw new InvalidDataException("호환 표식 요소 오류");
                if (locator.ContainsKey("value") && !locator.ContainsKey("attribute")) throw new InvalidDataException("호환 표식 값 오류");
                if (locator.ContainsKey("attribute") || locator.ContainsKey("classToken"))
                {
                    var plain = (JsonObject)locator.DeepClone();
                    plain.Remove("tag");
                    ValidateLocator(plain);
                }
                else if (locator.ContainsKey("classPrefix"))
                {
                    if (!Pattern(JsonContract.String(locator, "classPrefix"), @"^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$")) throw new InvalidDataException("호환 표식 클래스 오류");
                }
                else if (locator.ContainsKey("role"))
                {
                    if (!TargetRoles.Contains(JsonContract.String(locator, "role"))) throw new InvalidDataException("호환 표식 역할 오류");
                }
                else
                {
                    var label = JsonContract.String(locator, "label");
                    if (string.IsNullOrWhiteSpace(label) || label.Length > 64 || label.Any(char.IsControl)) throw new InvalidDataException("호환 표식 이름 오류");
                }
            }
        }
    }
    private static void ValidateLocator(JsonObject locator)
    {
        JsonContract.Fields(locator, "tag", "attribute", "value", "classToken");
        if (locator.ContainsKey("tag") && JsonContract.String(locator, "tag") is not ("div" or "main" or "section" or "aside")) throw new InvalidDataException("호환 표식 요소 오류");
        if (locator.ContainsKey("classToken"))
        {
            if (!Pattern(JsonContract.String(locator, "classToken"), @"^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$") || locator.ContainsKey("attribute") || locator.ContainsKey("value")) throw new InvalidDataException("호환 표식 클래스 오류");
            return;
        }
        if (!Pattern(JsonContract.String(locator, "attribute"), @"^data-[a-z][a-z0-9-]{0,63}$")) throw new InvalidDataException("호환 표식 속성 오류");
        if (locator.ContainsKey("value") && !Pattern(JsonContract.String(locator, "value"), @"^[a-zA-Z0-9_.:-]{1,64}$")) throw new InvalidDataException("호환 표식 값 오류");
    }
    internal static JsonObject ReadFile(string path)
    {
        var fullPath = Path.GetFullPath(path);
        using var stream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length is < 2 or > MaximumBytes) throw new InvalidDataException("앱 호환 핫픽스 크기 제한");
        var bytes = new byte[stream.Length]; stream.ReadExactly(bytes);
        return Validate(JsonContract.Read(bytes, MaximumBytes));
    }
    internal JsonObject? Read() => File.Exists(CurrentPath) ? ReadFile(CurrentPath) : null;
    internal JsonObject? Previous()
    {
        if (!File.Exists(PreviousPath)) throw new InvalidDataException("되돌릴 앱 호환 핫픽스가 없습니다.");
        if (new FileInfo(PreviousPath).Length == 4 && File.ReadAllText(PreviousPath) == "null") return null;
        return ReadFile(PreviousPath);
    }
    internal void Commit(JsonObject? candidate)
    {
        if (candidate is not null) Validate(candidate);
        Directory.CreateDirectory(Path.GetFullPath(root));
        using var gate = new FileStream(Path.Combine(Path.GetFullPath(root), "app-compatibility.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        var previous = Read();
        Atomic(PreviousPath, previous?.ToJsonString() ?? "null");
        if (candidate is null) { if (File.Exists(CurrentPath)) File.Delete(CurrentPath); }
        else Atomic(CurrentPath, candidate.ToJsonString());
    }
    private static void Atomic(string path, string value)
    {
        AtomicFile.Write(path, System.Text.Encoding.UTF8.GetBytes(value));
    }
}
