using System.Text.Json.Nodes;
using System.Runtime.CompilerServices;

namespace CoSkin;

/// <summary>Policy activation is explicit; no file polling, theme mutation or renderer reload.</summary>
internal sealed class AppCompatibilityHost
{
    private readonly AppCompatibilityStore store;
    private sealed record Policy(JsonObject? Document, long Revision);
    private sealed class Delivery
    {
        internal readonly SemaphoreSlim Gate = new(1, 1);
        internal long Revision;
        /// <summary>The document that acknowledged <see cref="Revision"/>; a reload needs the policy again.</summary>
        internal string? Document;
    }
    private readonly ConditionalWeakTable<Cdp, Delivery> deliveries = new();
    private readonly SemaphoreSlim changes = new(1, 1);
    private Policy policy = new(null, 1);
    internal string? LoadError { get; private set; }
    internal AppCompatibilityHost(string root)
    {
        store = new(root);
        try { policy = new(store.Read(), 1); }
        catch (Exception error) when (error is IOException or InvalidDataException or System.Text.Json.JsonException or InvalidOperationException or FormatException or ArgumentException)
        { LoadError = "invalid-hotfix"; DiagnosticLog.Record("compatibility-load-failure", error); }
    }
    internal JsonObject? Current => Volatile.Read(ref policy).Document?.DeepClone().AsObject();
    internal JsonObject Status() => new() { ["hotfix"] = Volatile.Read(ref policy).Document?["id"]?.DeepClone(), ["loadError"] = LoadError, ["formatVersion"] = 1 };
    /// <summary>
    /// Sends the current policy unless this window's document already acknowledged it.
    /// A delivery counts only when the renderer's reply names the policy and its
    /// document; a missing controller or reply leaves it "pending" for the next sync.
    /// With <paramref name="document"/>, the script runs only in that document.
    /// </summary>
    internal async Task<string> Synchronize(Cdp window, bool force = false, string? document = null)
    {
        var delivery = deliveries.GetValue(window, static _ => new Delivery());
        await delivery.Gate.WaitAsync();
        try
        {
            var selected = Volatile.Read(ref policy);
            if (!force && delivery.Revision == selected.Revision && (document is null || delivery.Document == document)) return "skipped";
            var script = document is null ? new RendererScript() : new RendererScript().Guard(document);
            var response = await window.Run(script
                .Set(RendererGlobal.CompatibilityHotfix, selected.Document)
                .Call(RendererMethod.ReceiveCompatibility.With(selected.Document).OrElse(null)), TimeSpan.FromSeconds(3));
            if (response?["reason"]?.GetValue<string>() == "busy") return "deferred";
            if (response?["reason"]?.GetValue<string>() == "render") return "failed";
            var acknowledged = response is JsonObject reply && reply["applied"] is JsonValue applied && applied.TryGetValue<bool>(out var done) && done &&
                JsonNode.DeepEquals(reply["policy"], selected.Document?["id"]) &&
                reply["document"] is JsonValue ackDocument && ackDocument.TryGetValue<string>(out var answered) &&
                (document is null || answered == document);
            if (!acknowledged)
            {
                DiagnosticLog.Record("compatibility-delivery-pending", reason: "id=" + window.RendererId);
                return "pending";
            }
            delivery.Revision = selected.Revision;
            delivery.Document = response!["document"]!.GetValue<string>();
            return "applied";
        }
        finally { delivery.Gate.Release(); }
    }
    internal async Task<JsonObject> Apply(string? path, bool rollback, Cdp[] windows, CancellationToken cancellationToken = default)
    {
        await changes.WaitAsync(cancellationToken);
        try
        {
        var candidate = rollback ? store.Previous() : AppCompatibilityStore.ReadFile(path ?? throw new InvalidDataException("핫픽스 파일이 필요합니다."));
        return await ApplyCore(candidate, windows, false, cancellationToken);
        }
        finally { changes.Release(); }
    }
    internal async Task<JsonObject> ApplyDocument(JsonObject? candidate, Cdp[] windows, bool rollbackOnFailure, CancellationToken cancellationToken = default)
    {
        await changes.WaitAsync(cancellationToken);
        try { return await ApplyCore(candidate, windows, rollbackOnFailure, cancellationToken); }
        finally { changes.Release(); }
    }
    private async Task<JsonObject> ApplyCore(JsonObject? candidate, Cdp[] windows, bool rollbackOnFailure, CancellationToken cancellationToken)
    {
        if (candidate is not null) candidate = AppCompatibilityStore.Validate(candidate);
        var previous = Current;
        cancellationToken.ThrowIfCancellationRequested();
        await Task.WhenAll(windows.Select(window => window.Call(RendererMethod.ValidateCompatibility.With(candidate), TimeSpan.FromSeconds(3))));
        cancellationToken.ThrowIfCancellationRequested();
        store.Commit(candidate);
        Volatile.Write(ref policy, new(candidate, Volatile.Read(ref policy).Revision + 1)); LoadError = null;
        // Once committed, finish the bounded broadcasts even if the caller
        // disconnects. The next renderer connection receives the same policy.
        var results = await Task.WhenAll(windows.Select(async window =>
        {
            try
            {
                return await Synchronize(window, force: true);
            }
            catch (Exception error) { DiagnosticLog.Record("compatibility-notification-failure", error, reason: "id=" + window.RendererId); return "transport"; }
        }));
        var failed = results.Count(result => result == "failed");
        var transport = results.Count(result => result == "transport");
        var restore = rollbackOnFailure && failed + transport > 0;
        if (restore)
        {
            store.Commit(previous);
            Volatile.Write(ref policy, new(previous, Volatile.Read(ref policy).Revision + 1));
            await Task.WhenAll(windows.Select(async window => {
                try { await Synchronize(window, force: true); }
                catch (Exception error) { DiagnosticLog.Record("compatibility-restore-deferred", error, reason: "id=" + window.RendererId); }
            }));
        }
        return new JsonObject { ["ok"] = !rollbackOnFailure || !restore, ["hotfix"] = candidate?["id"]?.DeepClone(), ["appliedWindows"] = results.Count(result => result == "applied"), ["skippedWindows"] = results.Count(result => result == "skipped"), ["deferredWindows"] = results.Count(result => result is "deferred" or "pending"), ["failedWindows"] = failed + transport, ["rolledBack"] = restore, ["retryable"] = transport > 0 && failed == 0 };
    }
}
