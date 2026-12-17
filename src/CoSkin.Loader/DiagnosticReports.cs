using System.Collections.Frozen;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace CoSkin;

/// <summary>
/// Renderer diagnostics written beside the diagnostics log (DOM probe,
/// compatibility report). The files may be shared, so everything passes an
/// allow-list first: page text and labels survive only as placeholders or as
/// the profiles' own UI strings, URLs keep scheme, host and marker-like path
/// parts, conversation and project ids and file paths are masked. Each file is
/// named after the window (CDP target id, or the native renderer id) and the
/// page document, so windows and reloads never overwrite each other's reports;
/// the command reply carries only a summary and the path.
/// </summary>
internal static class DiagnosticReports
{
    private const int MaxDepth = 72, MaxNodes = 250_000, MaxString = 600, KeptFiles = 24;
    private static readonly Regex Ids = new(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{12,}", RegexOptions.CultureInvariant);
    private static readonly Regex Paths = new(@"(?:\b[A-Za-z]:[\\/]|\\\\[^\\\s]|(?<![\w.])/(?:Users|home|mnt|Volumes)/)[^\s""'<>|]*", RegexOptions.CultureInvariant);
    private static readonly Regex Key = new(@"^(?:::)?[A-Za-z_$][\w$:.\-]{0,79}$", RegexOptions.CultureInvariant);
    private static readonly Regex Placeholder = new(@"^(?:x{0,64}|#\d{1,9})$", RegexOptions.CultureInvariant);
    private static readonly Regex Tag = new(@"^[a-z][a-z0-9-]{0,63}$", RegexOptions.CultureInvariant);
    private static readonly Regex Segment = new(@"^[\w.:#=@+-]{0,64}$", RegexOptions.CultureInvariant);
    private static readonly Regex Url = new(@"^([a-zA-Z][a-zA-Z0-9+.-]{0,15}:)(//[^/?#]*)?([^?#]*)(\?[^#]*)?(#.*)?$", RegexOptions.CultureInvariant | RegexOptions.Singleline);
    private static readonly Regex Properties = new(@"^[A-Za-z0-9\s-]{0,400}$", RegexOptions.CultureInvariant);
    private static readonly Regex FileToken = new(@"[^A-Za-z0-9-]", RegexOptions.CultureInvariant);
    private static readonly FrozenSet<string> LabelKeys = new[] { "aria-label", "title" }.ToFrozenSet(StringComparer.Ordinal);
    private static readonly FrozenSet<string> TextKeys = new[] { "text", "content", "textContent", "label" }.ToFrozenSet(StringComparer.Ordinal);
    private static readonly FrozenSet<string> UrlKeys = new[] { "url", "src", "href", "currentSrc" }.ToFrozenSet(StringComparer.Ordinal);
    private static readonly FrozenSet<string> KnownLabels = AppProfileTargets.Apps.Values.SelectMany(app => app.Labels).ToFrozenSet(StringComparer.Ordinal);

    /// <summary>An allow-listed copy of a renderer diagnostics value.</summary>
    internal static JsonNode? Sanitize(JsonNode? node)
    {
        var budget = MaxNodes;
        return Clean(node, "", 0, ref budget);
    }
    private static JsonNode? Clean(JsonNode? node, string key, int depth, ref int budget)
    {
        if (node is null || depth > MaxDepth || --budget < 0) return null;
        switch (node)
        {
            case JsonObject obj:
            {
                var copy = new JsonObject();
                foreach (var (name, value) in obj)
                {
                    if (!Key.IsMatch(name) || copy.ContainsKey(name)) continue;
                    // A DOM fingerprint's body is a list of [tag, attributes, ...text and child nodes].
                    if (key == "fingerprint" && name == "body" && value is JsonArray nodes)
                    {
                        var body = new JsonArray();
                        foreach (var item in nodes) body.Add(item is JsonArray element ? Element(element, depth + 2, ref budget) : null);
                        copy[name] = body;
                    }
                    else copy[name] = Clean(value, name, depth + 1, ref budget);
                }
                return copy;
            }
            case JsonArray list:
            {
                var copy = new JsonArray();
                foreach (var item in list) copy.Add(Clean(item, key, depth + 1, ref budget));
                return copy;
            }
            case JsonValue value when value.TryGetValue<string>(out var text):
                return Text(key, text);
            default:
                return node.DeepClone();
        }
    }
    private static JsonNode? Element(JsonArray element, int depth, ref int budget)
    {
        if (depth > MaxDepth || --budget < 0) return null;
        var copy = new JsonArray();
        for (var index = 0; index < element.Count; index++)
        {
            var item = element[index];
            if (index == 0) copy.Add(item is JsonValue tag && tag.TryGetValue<string>(out var name) && Tag.IsMatch(name) ? name : "unknown");
            else if (item is JsonValue value && value.TryGetValue<string>(out var text)) copy.Add(PageText(text));
            else if (item is JsonArray child) copy.Add(Element(child, depth + 1, ref budget));
            else copy.Add(Clean(item, "attributes", depth + 1, ref budget));
        }
        return copy;
    }
    private static string Text(string key, string text)
    {
        if (LabelKeys.Contains(key)) return Placeholder.IsMatch(text) && text.StartsWith('#') || KnownLabels.Contains(text.Trim()) ? text : "#" + text.Length;
        if (TextKeys.Contains(key)) return PageText(text);
        if (UrlKeys.Contains(key)) return RedactUrl(text);
        if (key == "inline") return Properties.IsMatch(text) ? text : "#" + text.Length;
        return Mask(text.Length > MaxString ? text[..MaxString] + "…" : text);
    }
    private static string PageText(string text) =>
        Placeholder.IsMatch(text) || KnownLabels.Contains(text.Trim()) ? text : new string('x', Math.Min(text.Trim().Length, 64));
    private static string Mask(string text) => Paths.Replace(Ids.Replace(text, match => "#" + match.Length), match => "#" + match.Length);
    /// <summary>Scheme, host and marker-like path segments; query and fragment keep only their length.</summary>
    internal static string RedactUrl(string value)
    {
        if (value.Length == 0 || Placeholder.IsMatch(value)) return value;
        var match = Url.Match(value);
        if (!match.Success) return "#" + value.Length;
        var host = match.Groups[2].Value;
        var segments = match.Groups[3].Value.Split('/').Select(segment => segment.Length == 0 || Segment.IsMatch(segment) ? Ids.Replace(segment, id => "#" + id.Length) : "#" + segment.Length);
        var query = match.Groups[4].Value;
        var fragment = match.Groups[5].Value;
        return match.Groups[1].Value.ToLowerInvariant() + Ids.Replace(host.Length > 66 ? host[..2] + "#" + (host.Length - 2) : host, id => "#" + id.Length) + string.Join('/', segments) +
            (query.Length > 0 ? "?#" + (query.Length - 1) : "") + (fragment.Length > 0 ? "#" + (fragment.Length - 1) : "");
    }

    /// <summary>
    /// The window part of a report file name: the CDP target id of a directly
    /// attached page, the native renderer id otherwise, the request slot last.
    /// </summary>
    internal static async Task<string> WindowKey(Cdp window, int slot)
    {
        if (window.RendererId != 0) return "r" + window.RendererId;
        try
        {
            var reply = await window.Send("Target.getTargetInfo", timeout: TimeSpan.FromSeconds(1));
            if (reply["targetInfo"]?["targetId"] is JsonValue id && id.TryGetValue<string>(out var target) && FileName(target) is { Length: > 0 } clean)
                return "t" + clean;
        }
        catch (Exception error) when (error is IOException or TimeoutException or InvalidDataException or InvalidOperationException or ObjectDisposedException or OperationCanceledException)
        { DiagnosticLog.Record("diagnostics-target-id", error); }
        return "w" + slot;
    }
    /// <summary>The page document a report belongs to, as the renderer named it.</summary>
    internal static string Document(JsonNode? value) =>
        value is JsonValue text && text.TryGetValue<string>(out var name) && FileName(name) is { Length: > 0 } clean ? clean : "doc";
    private static string FileName(string value)
    {
        var clean = FileToken.Replace(value, "");
        return clean.Length > 40 ? clean[..40] : clean;
    }
    /// <summary>Writes a sanitized report and keeps only the newest few of its kind.</summary>
    internal static async Task<string> Write(string store, string kind, string window, string document, JsonNode? report, CancellationToken cancellationToken)
    {
        var directory = Path.Combine(store, "diagnostics");
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, kind + "-" + window + "-" + document + ".json");
        var text = Sanitize(report)?.ToJsonString(new System.Text.Json.JsonSerializerOptions { WriteIndented = true }) ?? "null";
        await File.WriteAllTextAsync(path, text, cancellationToken);
        try
        {
            foreach (var old in new DirectoryInfo(directory).EnumerateFiles(kind + "-*.json").OrderByDescending(file => file.LastWriteTimeUtc).Skip(KeptFiles))
                old.Delete();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("diagnostics-prune", error); }
        return path;
    }
    /// <summary>What fits in the command reply: versions, profile, policy and the locator's target names.</summary>
    internal static JsonObject CompatibilitySummary(JsonNode? diagnostics)
    {
        var policy = diagnostics?["policy"];
        var summary = diagnostics?["locator"]?["summary"];
        static JsonNode? Name(JsonNode? value) => value is JsonValue text && text.TryGetValue<string>(out var name) ? Mask(name.Length > 96 ? name[..96] : name) : null;
        static JsonArray Names(JsonNode? value) => new((value as JsonArray ?? []).Take(32).Select(Name).Where(name => name is not null).ToArray());
        static JsonNode? Flag(JsonNode? value) => value is JsonValue flag && flag.TryGetValue<bool>(out var result) ? result : null;
        static JsonNode? Count(JsonNode? value) => value is JsonValue number && number.TryGetValue<int>(out var result) ? Math.Clamp(result, 0, 100_000) : null;
        return new JsonObject
        {
            ["appVersion"] = Name(policy?["appVersion"]),
            ["profile"] = Name(policy?["profile"]),
            ["profileReason"] = Name(policy?["profileReason"]),
            ["verified"] = Flag(policy?["verified"]),
            ["hotfix"] = Name(policy?["hotfix"]),
            ["applicable"] = Flag(policy?["applicable"]),
            ["rejectedHotfix"] = Name(policy?["rejected"]?["id"]),
            ["core"] = Count(summary?["core"]),
            ["coreFound"] = Count(summary?["coreFound"]),
            ["missing"] = Names(summary?["missing"]),
            ["ambiguous"] = Names(summary?["ambiguous"]),
            ["fallback"] = Names(summary?["fallback"]),
            ["disabled"] = Names(summary?["disabled"]),
        };
    }
}
