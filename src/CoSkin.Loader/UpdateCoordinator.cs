using System.Diagnostics;
using System.Text.Json.Nodes;
namespace CoSkin;

/// <summary>Updates only CoSkin. A verified worker takes over after the resident releases its library.</summary>
internal sealed class UpdateCoordinator : IAsyncDisposable
{
    private readonly Library library;
    private readonly Func<Cdp[]> windows;
    private readonly Action stopHost;
    private readonly GitHubUpdateFeed feed = new();
    private readonly UpdateService service;
    private readonly bool installed;
    private readonly SemaphoreSlim gate = new(1, 1);
    private readonly CancellationTokenSource stop = new();
    private readonly Task loop;
    private TrustedUpdate? candidate;
    private string? downloaded;
    private bool switching;
    // A candidate whose worker keeps failing its pre-ready checks is not retried
    // automatically every 5 minutes (each attempt copied the payload again).
    private string? failedHash;
    private int failedAttempts;
    internal const int AutomaticAttemptsPerCandidate = 2;
    internal UpdateCoordinator(Library library, Func<Cdp[]> windows, Action stopHost, bool installed)
    {
        this.library = library; this.windows = windows; this.stopHost = stopHost; this.installed = installed;
        service = new(feed, UpdateTrust.PublisherKey(), ReleaseVersion.Parse(ProductVersion.Display));
        library.CheckUpdate = Check;
        library.ApplyUpdate = Apply;
        UpdateStorage.Sweep(Path.Combine(library.StorePath, "updates"), TimeSpan.FromDays(1), DateTime.UtcNow);
        loop = Loop();
    }
    private async Task<bool> Editing()
    {
        foreach (var window in windows())
            if (!RendererCalls.IsFalse(await window.Query(RendererQuery.UpdateEditing)))
                return true;
        return false;
    }
    internal async Task<UpdateResult> Check(bool manual)
    {
        await gate.WaitAsync(stop.Token);
        try
        {
            if (!installed) return new(UpdateState.Unavailable);
            if (switching) return new(UpdateState.Updating, candidate);
            var result = await service.Check(library.Preferences.Read(), manual, await Editing(), stop.Token);
            if (result.State == UpdateState.Current) { candidate = null; DropDownload(); }
            if (result.Update is not null && result.Update.Hash != candidate?.Hash) { candidate = result.Update; DropDownload(); }
            return result;
        }
        finally { gate.Release(); }
    }
    internal async Task<UpdateResult> Apply() => await Apply(false);
    private async Task<UpdateResult> Apply(bool automatic)
    {
        await gate.WaitAsync(stop.Token);
        var acquired = new List<Cdp>();
        var handoff = false;
        string? ticketDirectory = null;
        try
        {
            if (!installed || candidate is null) return new(UpdateState.Unavailable);
            if (automatic && !library.Preferences.Read().AutomaticUpdates) return new(UpdateState.Disabled);
            if (switching) return new(UpdateState.Updating, candidate);
            if (automatic && failedHash == candidate.Hash && failedAttempts >= AutomaticAttemptsPerCandidate)
                return new(UpdateState.Deferred, candidate);
            if (await Editing()) return new(UpdateState.Deferred, candidate);
            if (downloaded is null)
            {
                var directory = Path.Combine(library.StorePath, "updates", Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(directory);
                var output = Path.Combine(directory, "payload.zip");
                try { await service.Download(candidate, output, null, stop.Token); }
                catch { UpdateStorage.TryDelete(directory); throw; }
                downloaded = output;
            }
            if (automatic && !library.Preferences.Read().AutomaticUpdates) return new(UpdateState.Disabled);
            foreach (var window in windows())
            {
                if (!RendererCalls.IsTrue(await window.Call(RendererMethod.BeginExternalUpdate.With(true))))
                    return new(UpdateState.Deferred, candidate);
                acquired.Add(window);
            }
            if (await Editing() || windows().Any(window => !acquired.Contains(window))) return new(UpdateState.Deferred, candidate);
            ticketDirectory = Path.Combine(library.StorePath, "updates", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(ticketDirectory);
            File.Copy(downloaded, Path.Combine(ticketDirectory, "payload.zip"), false);
            var ticket = UpdateTickets.Create(library.StorePath, ticketDirectory, candidate);
            var start = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true };
            start.ArgumentList.Add("--apply-update"); start.ArgumentList.Add(ticket);
            start.ArgumentList.Add("--store"); start.ArgumentList.Add(library.StorePath);
            using var worker = Process.Start(start) ?? throw new IOException("업데이트 작업을 시작하지 못했습니다.");
            var readyPath = Path.Combine(Path.GetDirectoryName(ticket)!, "worker-ready.json");
            using var readyDeadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            readyDeadline.CancelAfter(TimeSpan.FromSeconds(30));
            while (!File.Exists(readyPath))
            {
                if (worker.HasExited) throw new IOException("업데이트 작업이 준비 전에 종료되었습니다.");
                await Task.Delay(100, readyDeadline.Token);
            }
            var ready = JsonContract.Read(AtomicFile.Read(readyPath, 4096), 4096);
            if (ready["pid"]?.GetValue<int>() != worker.Id || ready["origin"]?.GetValue<int>() != Environment.ProcessId)
                throw new InvalidDataException("업데이트 준비 응답이 다릅니다.");
            switching = handoff = true;
            failedHash = null; failedAttempts = 0;
            _ = Task.Run(async () => { await Task.Delay(1500); stopHost(); });
            return new(UpdateState.Updating, candidate);
        }
        catch (Exception error) when (error is not OperationCanceledException && candidate is not null && ticketDirectory is not null)
        {
            // The worker never became ready: count the attempt and drop its ticket copy.
            failedAttempts = failedHash == candidate.Hash ? failedAttempts + 1 : 1;
            failedHash = candidate.Hash;
            DiagnosticLog.Record("update-apply-failure", error, reason: "attempt=" + failedAttempts);
            throw;
        }
        finally
        {
            if (!handoff && ticketDirectory is not null) UpdateStorage.TryDelete(ticketDirectory);
            if (!handoff)
                foreach (var window in acquired)
                    try { await window.Call(RendererMethod.EndExternalUpdate); }
                    catch (Exception error) { Console.Error.WriteLine(error); }
            gate.Release();
        }
    }
    private void DropDownload()
    {
        if (downloaded is not null) UpdateStorage.TryDelete(Path.GetDirectoryName(downloaded)!);
        downloaded = null;
    }
    private async Task Loop()
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(30), stop.Token);
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    var result = await Check(false);
                    if (result.State == UpdateState.Ready && library.Preferences.Read().AutomaticUpdates)
                        await Apply(true);
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
                catch (Exception error) { Console.Error.WriteLine("CoSkin 업데이트 대기: " + error); }
                await Task.Delay(TimeSpan.FromMinutes(5), stop.Token);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }
    public async ValueTask DisposeAsync()
    {
        library.CheckUpdate = null; library.ApplyUpdate = null;
        await stop.CancelAsync();
        await loop;
        await gate.WaitAsync();
        try { feed.Dispose(); }
        finally { gate.Release(); }
        stop.Dispose();
    }
}
