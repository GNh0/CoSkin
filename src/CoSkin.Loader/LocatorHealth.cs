using System.Collections.Concurrent;
using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>One window's locator health, read from the renderer's <c>locatorHealth()</c> summary.</summary>
internal sealed record LocatorHealthStatus(string AppVersion, string Profile, int Core, int CoreFound,
    string[] Missing, string[] Ambiguous, string[] Fallback)
{
    internal static LocatorHealthStatus? Parse(JsonNode? node)
    {
        if (node is not JsonObject health || health["summary"] is not JsonObject summary) return null;
        static string Text(JsonNode? value) =>
            value is JsonValue text && text.TryGetValue<string>(out var result) ? Bounded(result) : "";
        static int Count(JsonNode? value) =>
            value is JsonValue number && number.TryGetValue<int>(out var result) ? Math.Clamp(result, 0, 1000) : 0;
        static string[] Names(JsonNode? value) => value is JsonArray list
            ? list.Select(Text).Where(name => name.Length > 0).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).Take(32).ToArray()
            : [];
        return new(Text(health["appVersion"]), Text(health["profile"]), Count(summary["core"]), Count(summary["coreFound"]),
            Names(summary["missing"]), Names(summary["ambiguous"]), Names(summary["fallback"]));
    }
    // Page data: keep log lines short and free of separators and control characters.
    private static string Bounded(string value)
    {
        var clean = new string(value.Where(c => !char.IsControl(c) && c is not (';' or '=' or ',')).Take(64).ToArray());
        return clean.Trim();
    }
    /// <summary>What changes when the page changes in a way worth one log line.</summary>
    internal string Key => string.Join(";", Profile, string.Join(",", Missing), string.Join(",", Ambiguous), string.Join(",", Fallback));
    internal bool Degraded => Missing.Length > 0 || Ambiguous.Length > 0;
    /// <summary>Targets not usable: an ambiguous core target is also listed as missing, so count it once.</summary>
    internal int Lost => Missing.Union(Ambiguous, StringComparer.Ordinal).Count();
}

/// <summary>
/// Collects locator health per window, records a diagnostic line when a window's
/// result changes, and produces the tray tooltip that names missing targets.
/// </summary>
internal sealed class LocatorHealthBoard
{
    private readonly ConcurrentDictionary<string, LocatorHealthStatus> windows = new(StringComparer.Ordinal);
    private string? lastTip;
    /// <summary>Raised with the new tooltip text (null means the plain product name).</summary>
    internal event Action<string?>? TipChanged;
    internal Func<string> Locale { get; set; } = () => "en";

    internal void Update(string window, LocatorHealthStatus? status)
    {
        if (status is null) return;
        var previous = windows.TryGetValue(window, out var known) ? known : null;
        windows[window] = status;
        if (previous?.Key != status.Key)
            DiagnosticLog.Record(status.Degraded ? "locator-health-degraded" : "locator-health",
                reason: "id=" + window + ";app=" + status.AppVersion + ";profile=" + status.Profile + ";core=" + status.CoreFound + "/" + status.Core +
                    ";missing=" + string.Join(",", status.Missing) + ";ambiguous=" + string.Join(",", status.Ambiguous) + ";fallback=" + string.Join(",", status.Fallback));
        Publish();
    }
    internal void Remove(string window)
    {
        if (windows.TryRemove(window, out _)) Publish();
    }
    internal LocatorHealthStatus? Worst() => windows.Values
        .OrderByDescending(status => status.Lost)
        .FirstOrDefault(status => status.Degraded);
    internal string? Tip() => Worst() is { } worst ? Tip(Locale(), worst) : null;
    internal static string Tip(string locale, LocatorHealthStatus status)
    {
        var lost = status.Lost;
        var total = Math.Max(status.Core, lost);
        var app = "Codex " + (status.AppVersion.Length > 0 ? status.AppVersion : "?");
        var text = locale.Split('-', '_')[0].ToLowerInvariant() switch
        {
            "ko" => $"CoSkin · {app}: {total}개 중 {lost}개 대상 못 찾음",
            "ja" => $"CoSkin · {app}: {total}個中{lost}個の対象が見つかりません",
            "zh" => $"CoSkin · {app}: {total} 个目标中有 {lost} 个未找到",
            _ => $"CoSkin · {app}: {lost} of {total} targets not found",
        };
        return text.Length > 127 ? text[..127] : text;
    }
    private void Publish()
    {
        var tip = Tip();
        if (tip == Volatile.Read(ref lastTip)) return;
        Volatile.Write(ref lastTip, tip);
        TipChanged?.Invoke(tip);
    }
}
