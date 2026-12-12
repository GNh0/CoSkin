namespace CoSkin;

internal static class RendererNotifications
{
    // Windows are notified concurrently: a stalled renderer costs its own
    // two-second timeout, not every later window's delivery.
    internal static async Task Broadcast(IEnumerable<Cdp> windows, RendererInvocation call, Action<Cdp, Exception> failed)
    {
        var expression = RendererScript.Expression(call);
        await Task.WhenAll(windows.Where(window => !window.IsClosed).Select(async window =>
        {
            try { await window.Evaluate(expression, TimeSpan.FromSeconds(2)); }
            catch (Exception error) { failed(window, error); }
        }));
    }
}
