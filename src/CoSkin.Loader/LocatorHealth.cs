namespace CoSkin;

/// <summary>One window's locator health, read from the renderer's <c>locatorHealth()</c> summary.</summary>
internal sealed record LocatorHealthStatus(string AppVersion, string Profile, int Core, int CoreFound,
    string[] Missing, string[] Ambiguous, string[] Fallback, string[] Episodes, bool PageOpen, bool Pending = false)
{
    internal static LocatorHealthStatus? Parse(JsonNode? node)
    {
        if (node is not JsonObject health || health["summary"] is not JsonObject summary) return null;
        static string Text(JsonNode? value) =>
            value is JsonValue text && text.TryGetValue<string>(out var result) ? Bounded(result) : "";
        static int Count(JsonNode? value, int limit = 1000) =>
            value is JsonValue number && number.TryGetValue<int>(out var result) ? Math.Clamp(result, 0, limit) : 0;
        static string[] Names(JsonNode? value) => value is JsonArray list
            ? list.Select(Text).Where(name => name.Length > 0).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).Take(32).ToArray()
            : [];
        var profile = Text(health["profile"]);
        var missing = Names(summary["missing"]);
        var losses = health["losses"] as JsonObject;
        return new(Text(health["appVersion"]), profile, Count(summary["core"]), Count(summary["coreFound"]),
            missing, Names(summary["ambiguous"]), Names(summary["fallback"]),
            missing.Select(name => $"{profile};{name};{Count(losses?[name], int.MaxValue)}").ToArray(),
            health["pageOpen"] is JsonValue page && page.TryGetValue<bool>(out var open) && open);
    }
    // Page data: keep log lines short and free of separators and control characters.
    private static string Bounded(string value)
    {
        var clean = new string(value.Where(c => !char.IsControl(c) && c is not (';' or '=' or ',')).Take(64).ToArray());
        return clean.Trim();
    }
    /// <summary>What changes when the page changes in a way worth one log line.</summary>
    internal string Key => string.Join(";", Profile, PageOpen, Pending, string.Join(",", Episodes), string.Join(",", Missing), string.Join(",", Ambiguous), string.Join(",", Fallback));
    // The renderer includes ambiguous core targets in Missing. Optional
    // duplicates (e.g. two composers) belong only in diagnostics.
    internal bool Degraded => Lost > 0;
    internal int Lost => Missing.Length;
}

// A tab switch can hide a core surface for several seconds. Require the
// same loss across samples, then keep checking until the tray can clear it.
internal sealed class LocatorHealthCheck
{
    private Dictionary<string, TimeSpan> since = [];
    internal TimeSpan Next { get; private set; } = TimeSpan.MinValue;

    internal void Reset(TimeSpan next)
    {
        since.Clear();
        Next = next;
    }

    internal LocatorHealthStatus? Observe(LocatorHealthStatus? status, TimeSpan now)
    {
        if (status is null || !status.Degraded)
        {
            Reset(now + TimeSpan.FromSeconds(status is null && since.Count > 0 ? 5 : 60));
            return status;
        }
        since = status.Episodes.ToDictionary(key => key, key => since.GetValueOrDefault(key, now));
        var confirmed = status.Missing.Where((_, i) => now - since[status.Episodes[i]] >= TimeSpan.FromSeconds(10)).ToArray();
        Next = now + TimeSpan.FromSeconds(confirmed.Length == status.Lost ? 5 : 2);
        if (confirmed.Length == 0) return status with { Pending = true };
        return confirmed.Length == status.Lost ? status : status with { Missing = confirmed };
    }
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
            DiagnosticLog.Record(status.Pending ? "locator-health-pending" : status.Degraded ? "locator-health-degraded" : "locator-health",
                reason: "id=" + window + ";app=" + status.AppVersion + ";profile=" + status.Profile + ";core=" + status.CoreFound + "/" + status.Core +
                    ";pageOpen=" + status.PageOpen + ";missing=" + string.Join(",", status.Missing) + ";ambiguous=" + string.Join(",", status.Ambiguous) + ";fallback=" + string.Join(",", status.Fallback));
        Publish();
    }
    internal void Remove(string window)
    {
        if (windows.TryRemove(window, out _)) Publish();
    }
    internal LocatorHealthStatus? Worst() => windows.Values
        .OrderByDescending(status => status.Lost)
        .FirstOrDefault(status => status.Degraded && !status.Pending);
    internal string? Tip() => Worst() is { } worst ? Tip(Locale(), worst) : null;
    private static readonly Lazy<JsonNode> Labels = new(() =>
    {
        using var input = typeof(LocatorHealthBoard).Assembly.GetManifestResourceStream("CoSkin.Tray.json")!;
        return JsonNode.Parse(input)!;
    });
    internal static string Tip(string locale, LocatorHealthStatus status)
    {
        var language = UiLocale.Normalize(locale) switch { "ko" => 0, "ja" => 2, "zh-CN" => 3, _ => 1 };
        string? Label(string key) => Labels.Value[key]?[language]?.ToString();
        var app = status.AppVersion.Length > 0 ? status.AppVersion : "?";
        var message = status.Lost == 1 && Label(status.Missing[0]) is { } name
            ? string.Format(Label("searching")!, name)
            : string.Format(Label("missing")!, status.Lost, Math.Max(status.Core, status.Lost));
        var text = $"CoSkin · Codex {app}{message}";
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
