namespace CoSkin;

/// <summary>One window's locator health, read from the renderer's <c>locatorHealth()</c> summary.</summary>
internal sealed record LocatorHealthStatus(string AppVersion, string Profile, int Core, int CoreFound,
    string[] Missing, string[] Ambiguous, string[] Fallback, int LossRevision = 0, bool Pending = false)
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
        return new(Text(health["appVersion"]), Text(health["profile"]), Count(summary["core"]), Count(summary["coreFound"]),
            Names(summary["missing"]), Names(summary["ambiguous"]), Names(summary["fallback"]), Count(health["lossRevision"], int.MaxValue));
    }
    // Page data: keep log lines short and free of separators and control characters.
    private static string Bounded(string value)
    {
        var clean = new string(value.Where(c => !char.IsControl(c) && c is not (';' or '=' or ',')).Take(64).ToArray());
        return clean.Trim();
    }
    /// <summary>What changes when the page changes in a way worth one log line.</summary>
    internal string Key => string.Join(";", LossKey, Pending, string.Join(",", Ambiguous), string.Join(",", Fallback));
    internal string LossKey => string.Join(";", Profile, LossRevision, string.Join(",", Missing));
    // The renderer includes ambiguous core targets in Missing. Optional
    // duplicates (e.g. two composers) belong only in diagnostics.
    internal bool Degraded => Lost > 0;
    internal int Lost => Missing.Length;
}

// A tab switch can hide a core surface for several seconds. Require the
// same loss across samples, then keep checking until the tray can clear it.
internal sealed class LocatorHealthCheck
{
    private string? loss;
    private TimeSpan since;
    internal TimeSpan Next { get; private set; } = TimeSpan.MinValue;

    internal void Reset(TimeSpan next)
    {
        loss = null;
        Next = next;
    }

    internal LocatorHealthStatus? Observe(LocatorHealthStatus? status, TimeSpan now)
    {
        if (status is null)
        {
            Reset(now + TimeSpan.FromSeconds(loss is null ? 60 : 5));
            return null;
        }
        if (!status.Degraded)
        {
            Reset(now + TimeSpan.FromMinutes(1));
            return status;
        }
        var key = status.LossKey;
        if (loss != key)
        {
            loss = key;
            since = now;
        }
        var confirmed = now - since >= TimeSpan.FromSeconds(10);
        Next = now + TimeSpan.FromSeconds(confirmed ? 5 : 2);
        return confirmed ? status : status with { Pending = true };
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
                    ";missing=" + string.Join(",", status.Missing) + ";ambiguous=" + string.Join(",", status.Ambiguous) + ";fallback=" + string.Join(",", status.Fallback));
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
    internal static string Tip(string locale, LocatorHealthStatus status)
    {
        var lost = status.Lost;
        var total = Math.Max(status.Core, lost);
        var app = "Codex " + (status.AppVersion.Length > 0 ? status.AppVersion : "?");
        var language = locale.Split('-', '_')[0].ToLowerInvariant();
        if (lost == 1)
        {
            var (ko, ja, zh, en) = status.Missing[0] switch
            {
                "main.surface" => ("대화 영역", "会話エリア", "对话区", "chat area"),
                "app.background" => ("앱 배경", "アプリの背景", "应用背景", "app background"),
                "workspace.row" => ("작업 영역", "ワークスペース", "工作区", "workspace"),
                "sidebar.surface" => ("사이드바", "サイドバー", "侧边栏", "sidebar"),
                "sidebar.nav" => ("사이드바 메뉴", "サイドバーメニュー", "侧边栏菜单", "sidebar menu"),
                "sidebar.entry-anchor" => ("테마 버튼 위치", "テーマボタンの位置", "主题按钮位置", "theme button location"),
                _ => default
            };
            if (ko is not null)
                return $"CoSkin · {app} · " + (language switch
                {
                    "ko" => $"{ko} 다시 찾는 중",
                    "ja" => $"{ja}を再検出中",
                    "zh" => $"正在重新查找{zh}",
                    _ => $"Looking for the {en}"
                });
        }
        var text = language switch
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
