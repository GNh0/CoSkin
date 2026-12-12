namespace CoSkin;

internal static class RendererSelection
{
    // Detached windows may connect before the main shell. They have no sidebar
    // navigation and cannot host the library, so dictionary order is not a UI
    // preference. The renderer decides with the same check its library page
    // uses; the rail selector only covers renderers older than canHostLibrary
    // (protocol query mainShellState).
    internal static async Task<Cdp?> MainShell(IEnumerable<Cdp> windows)
    {
        Cdp? fallback = null;
        foreach (var window in windows)
        {
            var state = await window.Query(RendererQuery.MainShellState);
            if (state?["ready"]?.GetValue<bool>() != true) continue;
            if (state["focused"]?.GetValue<bool>() == true) return window;
            fallback ??= window;
        }
        return fallback;
    }
}
