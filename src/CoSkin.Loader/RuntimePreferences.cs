namespace CoSkin;

internal sealed record RuntimePreferences(bool LaunchWithCodex = true, bool ExitWithCodex = false, bool AutomaticUpdates = false, bool StartAtSignIn = false, string? AssetStoragePath = null,
    int MaxConnectedWindows = WindowCapacity.DefaultConnected, int MaxPlayingWindows = WindowCapacity.DefaultPlaying, bool HideStartGreeting = true, bool AutomaticCompatibilityUpdates = true)
{
    internal JsonObject Document() => new()
    {
        ["launchWithCodex"] = LaunchWithCodex, ["exitWithCodex"] = ExitWithCodex,
        ["automaticUpdates"] = AutomaticUpdates, ["startAtSignIn"] = StartAtSignIn,
        ["assetStoragePath"] = AssetStoragePath, ["maxConnectedWindows"] = MaxConnectedWindows,
        ["maxPlayingWindows"] = MaxPlayingWindows, ["hideStartGreeting"] = HideStartGreeting,
        ["automaticCompatibilityUpdates"] = AutomaticCompatibilityUpdates
    };

    // Reading the small startup record should not load the reflection serializer.
    // A missing patch key preserves the old value. Explicit null can reset the path.
    internal static RuntimePreferences Parse(JsonObject data, RuntimePreferences? baseline = null, bool partial = false)
    {
        var defaults = baseline ?? new();
        var remaining = data.Count;
        T Read<T>(string key, T fallback, bool required = false)
        {
            bool present = data.TryGetPropertyValue(key, out var node);
            if (present) remaining--;
            if (node is JsonValue value && value.TryGetValue<T>(out var result)) return result;
            if (node is not null) throw Invalid("실행 설정 형식이 올바르지 않습니다.");
            if (!partial && required) throw Invalid("실행 설정의 필수 항목이 없습니다.");
            if (present && key == "assetStoragePath") return default!;
            if (present && baseline is not null && (partial || key != "startAtSignIn"))
                throw Invalid("실행 설정 값이 비어 있습니다.");
            return fallback;
        }

        var preferences = new RuntimePreferences(
            Read("launchWithCodex", defaults.LaunchWithCodex, true),
            Read("exitWithCodex", defaults.ExitWithCodex, true),
            Read("automaticUpdates", defaults.AutomaticUpdates, baseline is not null),
            Read("startAtSignIn", defaults.StartAtSignIn),
            Read("assetStoragePath", defaults.AssetStoragePath),
            Read("maxConnectedWindows", defaults.MaxConnectedWindows),
            Read("maxPlayingWindows", defaults.MaxPlayingWindows),
            Read("hideStartGreeting", defaults.HideStartGreeting),
            Read("automaticCompatibilityUpdates", defaults.AutomaticCompatibilityUpdates));
        if (remaining != 0) throw Invalid("알 수 없는 실행 설정입니다.");
        preferences.ValidateWindowLimits();
        return preferences;
    }

    internal void ValidateWindowLimits()
    {
        if (MaxConnectedWindows is < 1 or > WindowCapacity.Maximum || MaxPlayingWindows < 1 || MaxPlayingWindows > MaxConnectedWindows)
            throw Invalid("연결 창 수는 1~10개, 동시 재생 창 수는 연결 창 수 이하로 지정해 주세요.");
    }
}

/// <summary>User lifecycle choices are independent of theme revisions and never control Codex shutdown.</summary>
internal sealed class RuntimePreferenceStore
{
    private readonly string path;
    private readonly object gate = new();
    internal RuntimePreferenceStore(string root)
    {
        var directory = Path.GetFullPath(root);
        Directory.CreateDirectory(directory);
        path = Path.Combine(directory, "runtime-preferences.json");
        RejectLink(directory);
    }
    internal RuntimePreferences Read()
    {
        lock (gate)
        {
            if (!File.Exists(path)) return new();
            RejectLink(path);
            const int limit = 16 * 1024;
            var data = JsonContract.Read(AtomicFile.Read(path, limit), limit);
            if (data["formatVersion"] is not JsonValue version || !version.TryGetValue<int>(out var number) || number != 1)
                throw Invalid("실행 설정 버전을 지원하지 않습니다.");
            data.Remove("formatVersion");
            var result = RuntimePreferences.Parse(data);
            ValidateAssetPath(result.AssetStoragePath);
            return result;
        }
    }
    internal void Write(RuntimePreferences preferences)
    {
        lock (gate)
        {
            if (!string.Equals(Read().AssetStoragePath, preferences.AssetStoragePath, StringComparison.OrdinalIgnoreCase))
                throw Invalid("테마 전체 보관 폴더는 파일 확인을 마친 뒤 변경할 수 있습니다.");
            WriteCore(preferences);
        }
    }
    /// <summary>Called only after the asset migration is verified; a concurrent preference change is never overwritten.</summary>
    internal void CommitAssetStorage(RuntimePreferences expected, RuntimePreferences preferences)
    {
        lock (gate)
        {
            if (Read() != expected)
                throw Invalid("설정이 변경되었습니다. 현재 설정을 다시 확인해 주세요.");
            WriteCore(preferences);
        }
    }
    private void WriteCore(RuntimePreferences preferences)
    {
        preferences.ValidateWindowLimits();
        ValidateAssetPath(preferences.AssetStoragePath);
        RejectLink(path);
        var data = preferences.Document();
        data["formatVersion"] = 1;
        if (preferences.AssetStoragePath is null) data.Remove("assetStoragePath");
        AtomicFile.Write(path, JsonContract.Utf8(data));
    }
    private static void ValidateAssetPath(string? value)
    {
        if (value is not null && (value.Length is < 1 or > 2048 || value.Any(char.IsControl) || !Path.IsPathFullyQualified(value)))
            throw Invalid("테마 전체 보관 폴더의 절대 경로를 확인해 주세요.");
    }
    private static void RejectLink(string candidate) =>
        AtomicFile.RejectLinks(candidate, "실행 설정 경로에 파일 연결을 사용할 수 없습니다.");
}

/// <summary>Only verified targets count; one window closing cannot stop another connected process.</summary>
internal sealed class TargetLifetime
{
    private readonly object gate = new();
    private readonly HashSet<int> processes = [];
    private bool hadTarget;
    internal void Connected(int process)
    {
        if (process <= 0)
            throw new ArgumentOutOfRangeException(nameof(process));
        lock (gate)
        {
            processes.Add(process);
            hadTarget = true;
        }
    }
    internal bool Exited(int process, RuntimePreferences preferences)
    {
        lock (gate)
        {
            if (!processes.Remove(process))
                return false;
            return preferences.ExitWithCodex && hadTarget && processes.Count == 0;
        }
    }
}
