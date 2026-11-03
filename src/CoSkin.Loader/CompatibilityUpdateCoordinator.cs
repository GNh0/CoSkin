using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>One owned timer and HTTP session; policy changes reuse existing renderer connections.</summary>
internal sealed class CompatibilityUpdateCoordinator : IAsyncDisposable
{
    private readonly GitHubCompatibilityFeed feed = new();
    private readonly CompatibilityUpdateService service;
    private readonly CancellationTokenSource stop = new();
    private readonly Task loop;
    internal JsonObject Status => service.Status;
    internal CompatibilityUpdateCoordinator(Library library, AppCompatibilityHost host, Func<Cdp[]> windows, Func<string> appVersion, bool installed)
    {
        service = new(library.StorePath, feed, UpdateTrust.PublisherKey(), ReleaseVersion.Parse(ProductVersion.Display).Core,
            () => host.Current, (policy, token) => host.ApplyDocument(policy, windows(), true, token));
        loop = Run();
        async Task Run()
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(10), stop.Token);
                while (!stop.IsCancellationRequested)
                {
                    try
                    {
                        await service.Check(() => installed && library.Preferences.Read().AutomaticCompatibilityUpdates, appVersion(), async () =>
                        {
                            foreach (var window in windows())
                                if ((await window.Evaluate("!window.__coskin || window.__coskin.connectionProtected()", TimeSpan.FromSeconds(2)))?.GetValue<bool>() != false)
                                    return true;
                            return false;
                        }, stop.Token);
                    }
                    catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
                    catch (Exception error) { DiagnosticLog.Record("compatibility-update-deferred", error); }
                    await Task.Delay(TimeSpan.FromSeconds(30), stop.Token);
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }
    }
    public async ValueTask DisposeAsync()
    {
        await stop.CancelAsync();
        await loop;
        feed.Dispose(); stop.Dispose();
    }
}
