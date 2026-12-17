using System.Text.Json.Nodes;

namespace CoSkin;

internal static class RendererSelection
{
    /// <summary>How long one window may take to answer the main-shell query.</summary>
    internal static readonly TimeSpan QueryTimeout = TimeSpan.FromSeconds(2);
    /// <summary>How long a request waits for any window to be able to host the library.</summary>
    internal static readonly TimeSpan WaitLimit = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan RetryDelay = TimeSpan.FromMilliseconds(250);

    // Detached windows may connect before the main shell. They have no sidebar
    // navigation and cannot host the library, so dictionary order is not a UI
    // preference. The renderer decides with the same check its library page
    // uses; the rail selector only covers renderers older than canHostLibrary
    // (protocol query mainShellState).
    internal static Task<Cdp?> MainShell(IEnumerable<Cdp> windows) =>
        MainShell(windows, (window, timeout) => window.Query(RendererQuery.MainShellState, timeout), QueryTimeout);

    /// <summary>Asks every window at once; a window that fails or does not answer within
    /// <paramref name="timeout"/> counts as unable to host the library. A focused ready
    /// window wins, otherwise the first ready one in the given order.</summary>
    internal static async Task<T?> MainShell<T>(IEnumerable<T> windows, Func<T, TimeSpan, Task<JsonNode?>> query, TimeSpan timeout) where T : class
    {
        var candidates = windows.ToArray();
        var states = await Task.WhenAll(candidates.Select(async window =>
        {
            try
            {
                var answer = query(window, timeout);
                return await answer.WaitAsync(timeout);
            }
            // A loading, closing or stalled window is simply not a candidate this round.
            catch (Exception error) when (error is not OutOfMemoryException) { return null; }
        }));
        T? fallback = null;
        for (var index = 0; index < candidates.Length; index++)
        {
            var state = states[index];
            if (state?["ready"] is not JsonValue ready || !ready.TryGetValue<bool>(out var isReady) || !isReady) continue;
            if (state["focused"] is JsonValue focused && focused.TryGetValue<bool>(out var isFocused) && isFocused) return candidates[index];
            fallback ??= candidates[index];
        }
        return fallback;
    }

    /// <summary>Waits, up to <see cref="WaitLimit"/>, for a window that can host the library.
    /// Throws <c>not-connected</c> when no window is connected at the end, and a distinct
    /// message when windows are connected but none of them can show the library.</summary>
    internal static Task<Cdp> WaitForMainShell(Func<Cdp[]> windows, CancellationToken cancellationToken) =>
        WaitForMainShell(windows, MainShell, WaitLimit, cancellationToken);

    internal static async Task<T> WaitForMainShell<T>(Func<T[]> windows, Func<IEnumerable<T>, Task<T?>> select, TimeSpan limit, CancellationToken cancellationToken) where T : class
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var current = windows();
            if (current.Length > 0 && await select(current) is { } selected) return selected;
            if (clock.Elapsed >= limit)
            {
                if (windows().Length == 0) throw new TrayActionException("not-connected");
                throw MainShellUnavailable();
            }
            await Task.Delay(RetryDelay, cancellationToken);
        }
    }

    /// <summary>True when a request failed only because no Codex main window can take it yet.</summary>
    internal static bool IsWaitingForCodex(Exception error) =>
        error is TrayActionException { Code: "not-connected" } || (error is InvalidDataException && error.Data[WaitingForCodex] is true);

    private const string WaitingForCodex = "CoSkin.WaitingForCodex";

    /// <summary>Windows are connected, but none of them can show the library yet.</summary>
    internal static InvalidDataException MainShellUnavailable()
    {
        var error = new InvalidDataException("테마 목록을 표시할 수 있는 Codex 메인 창을 찾지 못했습니다. 메인 창에서 로그인과 화면 로딩을 마친 뒤 다시 시도해 주세요. 테마와 이미지는 보존됩니다.");
        error.Data[WaitingForCodex] = true;
        return error;
    }

    /// <summary>
    /// Runs <paramref name="run"/> until a Codex main window takes it or <paramref name="cancellationToken"/>
    /// stops CoSkin. Only "no main window yet" is retried; every other failure, such as a file that
    /// went missing, ends it. Nothing is held between attempts: each one opens the file again.
    /// <paramref name="waiting"/> is told once, the first time the request has to wait.
    /// </summary>
    internal static async Task<T> RetryUntilMainShell<T>(Func<CancellationToken, Task<T>> run, Action<Exception>? waiting, TimeSpan retryDelay, CancellationToken cancellationToken)
    {
        var reported = false;
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try { return await run(cancellationToken); }
            catch (Exception error) when (IsWaitingForCodex(error))
            {
                if (!reported) { reported = true; waiting?.Invoke(error); }
            }
            await Task.Delay(retryDelay, cancellationToken);
        }
    }
}

