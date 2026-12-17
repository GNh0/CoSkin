using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace CoSkin;

/// <summary>Data-only app policy, independent of themes and the installed core bundle.</summary>
internal sealed class AppCompatibilityStore(string root)
{
    internal const int MaximumBytes = 64 * 1024;
    private string CurrentPath => Path.Combine(Path.GetFullPath(root), "app-compatibility.json");
    private string PreviousPath => Path.Combine(Path.GetFullPath(root), "app-compatibility.previous.json");
    internal string QuarantinePath => Path.Combine(Path.GetFullPath(root), "app-compatibility.quarantine.json");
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
    // Profile target and anchor changes (see app-compatibility.js targetLocators).
    // Names, step ids and context keys come from the table generated from the
    // bundled profiles (AppTargets.g.cs), the same one the renderer checks.
    private static readonly string[] MarkerKinds = ["attribute", "classToken", "classPrefix", "role", "label"];
    private static readonly string[] SelectorMarkerKinds = ["attribute", "classToken", "role"];
    private static readonly string[] OverrideFields = ["markers", "position", "disable", "order", "cardinality", "within", "exclude", "item", "context", "verified", "minAppVersion", "maxAppVersion"];
    private static void ValidateTargets(JsonNode? node)
    {
        var known = AppProfileTargets.Apps["openai.codex.desktop"].Targets;
        var targets = node as JsonObject ?? throw new InvalidDataException("호환 대상 형식 오류");
        if (targets.Count > 16) throw new InvalidDataException("호환 대상 개수 제한");
        foreach (var target in targets)
        {
            if (!known.TryGetValue(target.Key, out var entry)) throw new InvalidDataException("지원하지 않는 호환 대상: " + target.Key);
            if (target.Value is JsonArray markers) { ValidateMarkers(markers, MarkerKinds); continue; }
            var change = target.Value as JsonObject ?? throw new InvalidDataException("호환 대상 형식 오류");
            JsonContract.Fields(change, OverrideFields);
            if (change.Count == 0) throw new InvalidDataException("호환 대상 변경 없음: " + target.Key);
            if (change.ContainsKey("markers")) ValidateMarkers(change["markers"], MarkerKinds);
            if (change.ContainsKey("position") && (JsonContract.String(change, "position") is not ("first" or "afterPrimary" or "last" or "only") ||
                (JsonContract.String(change, "position") != "only" && !change.ContainsKey("markers")))) throw new InvalidDataException("호환 대상 순서 오류");
            foreach (var key in new[] { "disable", "order" })
                if (change.ContainsKey(key))
                {
                    if (change[key] is not JsonArray ids || ids.Count is < 1 or > 16) throw new InvalidDataException("호환 대상 단계 오류");
                    var seen = new HashSet<string>(StringComparer.Ordinal);
                    foreach (var id in ids)
                        if (id is not JsonValue value || !value.TryGetValue<string>(out var text) || !entry.Steps.Contains(text) || !seen.Add(text)) throw new InvalidDataException("호환 대상 단계 오류");
                }
            if (change.ContainsKey("cardinality") && JsonContract.String(change, "cardinality") is not ("first" or "unique" or "all")) throw new InvalidDataException("호환 대상 개수 조건 오류");
            if (change.ContainsKey("within") && change["within"] is not null)
            {
                var within = JsonContract.String(change, "within");
                if (within == target.Key || !known.TryGetValue(within, out var scope) || !scope.Anchor) throw new InvalidDataException("호환 대상 범위 오류");
            }
            if (change.ContainsKey("exclude")) ValidateMarkers(change["exclude"], SelectorMarkerKinds);
            if (change.ContainsKey("item"))
            {
                if (change["item"] is not JsonArray rules || rules.Count is < 1 or > 4) throw new InvalidDataException("호환 대상 식별 규칙 오류");
                foreach (var ruleNode in rules)
                {
                    var rule = ruleNode as JsonObject ?? throw new InvalidDataException("호환 대상 식별 규칙 오류");
                    JsonContract.Fields(rule, "attribute", "prefix", "maxLength");
                    if (!Pattern(JsonContract.String(rule, "attribute"), DataAttribute) ||
                        (rule.ContainsKey("prefix") && !Pattern(JsonContract.String(rule, "prefix"), @"^[a-zA-Z0-9_.:-]{1,32}$")) ||
                        (rule.ContainsKey("maxLength") && !Integer(rule["maxLength"], 1, 512))) throw new InvalidDataException("호환 대상 식별 규칙 오류");
                }
            }
            if (change.ContainsKey("context"))
            {
                var context = change["context"] as JsonObject ?? throw new InvalidDataException("호환 대상 문맥 규칙 오류");
                JsonContract.Fields(context, [.. entry.Context]);
                if (context.Count == 0) throw new InvalidDataException("호환 대상 문맥 규칙 오류");
                foreach (var source in context)
                {
                    if (source.Value is JsonValue item && item.TryGetValue<string>(out var text) && text == "item") continue;
                    var lookup = source.Value as JsonObject ?? throw new InvalidDataException("호환 대상 문맥 규칙 오류");
                    JsonContract.Fields(lookup, "closest", "attribute");
                    ValidateMarker(lookup["closest"] as JsonObject ?? throw new InvalidDataException("호환 대상 문맥 규칙 오류"), SelectorMarkerKinds);
                    if (!Pattern(JsonContract.String(lookup, "attribute"), DataAttribute)) throw new InvalidDataException("호환 대상 문맥 규칙 오류");
                }
            }
            if (change.ContainsKey("verified") && (change["verified"] is not JsonValue verified || !verified.TryGetValue<bool>(out _))) throw new InvalidDataException("호환 대상 검증 값 오류");
            if (change.ContainsKey("minAppVersion") || change.ContainsKey("maxAppVersion"))
            {
                var min = change.ContainsKey("minAppVersion") ? VersionValue(change, "minAppVersion") : new Version(0, 0, 0, 0);
                var max = change.ContainsKey("maxAppVersion") ? VersionValue(change, "maxAppVersion") : new Version(65535, 65535, 65535, 65535);
                if (min > max) throw new InvalidDataException("앱 호환 버전 순서 오류");
            }
        }
    }
    private const string DataAttribute = @"^data-[a-z][a-z0-9-]{0,63}$";
    private static bool Integer(JsonNode? node, int min, int max) =>
        node is JsonValue number && number.GetValueKind() == System.Text.Json.JsonValueKind.Number &&
        double.TryParse(number.ToJsonString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var value) &&
        Math.Truncate(value) == value && value >= min && value <= max;
    private static void ValidateMarkers(JsonNode? node, string[] kinds)
    {
        if (node is not JsonArray list || list.Count is < 1 or > 8) throw new InvalidDataException("호환 대상 표식 개수 제한");
        foreach (var item in list) ValidateMarker(item as JsonObject ?? throw new InvalidDataException("호환 대상 표식 형식 오류"), kinds);
    }
    private static void ValidateMarker(JsonObject locator, string[] kinds)
    {
        JsonContract.Fields(locator, "tag", "attribute", "value", "classToken", "classPrefix", "role", "label");
        var present = MarkerKinds.Where(locator.ContainsKey).ToArray();
        if (present.Length != 1 || !kinds.Contains(present[0])) throw new InvalidDataException("호환 대상 표식 종류 오류");
        if (locator.ContainsKey("tag") && !TargetTags.Contains(JsonContract.String(locator, "tag"))) throw new InvalidDataException("호환 표식 요소 오류");
        if (locator.ContainsKey("value") && present[0] != "attribute") throw new InvalidDataException("호환 표식 값 오류");
        if (present[0] is "attribute" or "classToken")
        {
            var plain = (JsonObject)locator.DeepClone();
            plain.Remove("tag");
            ValidateLocator(plain);
        }
        else if (present[0] == "classPrefix")
        {
            if (!Pattern(JsonContract.String(locator, "classPrefix"), @"^[a-zA-Z_][a-zA-Z0-9_-]{0,95}$")) throw new InvalidDataException("호환 표식 클래스 오류");
        }
        else if (present[0] == "role")
        {
            if (!TargetRoles.Contains(JsonContract.String(locator, "role"))) throw new InvalidDataException("호환 표식 역할 오류");
        }
        else
        {
            var label = JsonContract.String(locator, "label");
            if (string.IsNullOrWhiteSpace(label) || label.Length > 64 || label.Any(char.IsControl)) throw new InvalidDataException("호환 표식 이름 오류");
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
    /// <summary>
    /// The stored policy, or null. A stored policy that no longer validates (an
    /// older CoSkin wrote it, or a profile update renamed a target it names) is
    /// moved aside so every later start uses the built-in profiles; the error
    /// still reaches this caller once.
    /// </summary>
    internal JsonObject? Read()
    {
        if (!File.Exists(CurrentPath)) return null;
        try { return ReadFile(CurrentPath); }
        catch (Exception error) when (error is InvalidDataException or System.Text.Json.JsonException)
        {
            Quarantine(error);
            throw;
        }
    }
    private void Quarantine(Exception reason)
    {
        try
        {
            File.Move(CurrentPath, QuarantinePath, overwrite: true);
            DiagnosticLog.Record("compatibility-quarantine", reason);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("compatibility-quarantine-failure", error); }
    }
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
        JsonObject? previous;
        try { previous = Read(); }
        catch (Exception error) when (error is InvalidDataException or System.Text.Json.JsonException) { previous = null; }
        Atomic(PreviousPath, previous?.ToJsonString() ?? "null");
        if (candidate is null) { if (File.Exists(CurrentPath)) File.Delete(CurrentPath); }
        else Atomic(CurrentPath, candidate.ToJsonString());
    }
    private static void Atomic(string path, string value)
    {
        AtomicFile.Write(path, System.Text.Encoding.UTF8.GetBytes(value));
    }
}
