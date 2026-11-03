using System.Text;
using System.Text.Json.Nodes;

namespace CoSkin;

internal interface ICompatibilityUpdateFeed
{
    Task<UpdateFeedResult> Check(string? etag, CancellationToken cancellationToken);
}
internal sealed class GitHubCompatibilityFeed : ICompatibilityUpdateFeed, IDisposable
{
    private readonly GitHubUpdateFeed transport;
    internal GitHubCompatibilityFeed(HttpMessageHandler? handler = null) { transport = new(handler); }
    public Task<UpdateFeedResult> Check(string? etag, CancellationToken cancellationToken) => transport.CheckCompatibility(etag, cancellationToken);
    public void Dispose() => transport.Dispose();
}

/// <summary>Fetch/verification and application are independent of core updates and theme packages.</summary>
internal sealed class CompatibilityUpdateService
{
    private readonly string root;
    private readonly ICompatibilityUpdateFeed feed;
    private readonly byte[]? publisherKey;
    private readonly StableVersion engine;
    private readonly Func<JsonObject?> current;
    private readonly Func<JsonObject, CancellationToken, Task<JsonObject>> apply;
    private readonly Func<DateTimeOffset> clock;
    private readonly SemaphoreSlim gate = new(1, 1);
    private TrustedCompatibilityUpdate? catalog;
    private JsonObject? applied;
    private string? etag;
    private DateTimeOffset nextCheck;
    private int failures;
    private JsonObject status = new() { ["state"] = "waiting" };
    private string CatalogPath => Path.Combine(root, "feed.json");
    private string AppliedPath => Path.Combine(root, "applied.json");
    internal JsonObject Status => (JsonObject)Volatile.Read(ref status).DeepClone();
    internal CompatibilityUpdateService(string store, ICompatibilityUpdateFeed feed, byte[]? publisherKey, StableVersion engine,
        Func<JsonObject?> current, Func<JsonObject, CancellationToken, Task<JsonObject>> apply, Func<DateTimeOffset>? clock = null)
    {
        root = Path.Combine(Path.GetFullPath(store), "compatibility-updates");
        this.feed = feed; this.publisherKey = publisherKey?.ToArray(); this.engine = engine;
        this.current = current; this.apply = apply; this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        try
        {
            if (File.Exists(CatalogPath) && publisherKey is not null)
                catalog = CompatibilityUpdateContract.Verify(Read(CatalogPath, CompatibilityUpdateContract.MaximumEnvelopeBytes), publisherKey);
            if (File.Exists(AppliedPath))
            {
                applied = JsonContract.Read(Read(AppliedPath, 4096), 4096);
                JsonContract.Fields(applied, "formatVersion", "revision", "appVersion", "rejected");
                if (applied["formatVersion"]?.GetValue<int>() != 1 || applied["revision"]?.GetValue<long>() is not > 0 ||
                    !Version.TryParse(JsonContract.String(applied, "appVersion"), out _) || applied["rejected"] is not JsonValue flag || !flag.TryGetValue<bool>(out _))
                    throw new InvalidDataException("화면 호환 수정 기록 오류");
            }
        }
        catch (Exception error) when (error is IOException or InvalidDataException or System.Text.Json.JsonException or InvalidOperationException or FormatException or UnauthorizedAccessException)
        { applied = null; DiagnosticLog.Record("compatibility-cache-load", error); }
    }
    internal async Task<string> Check(Func<bool> enabled, string appVersion, Func<Task<bool>> editing, CancellationToken cancellationToken)
    {
        if (!enabled()) return SetStatus("disabled");
        if (publisherKey is null) return SetStatus("unavailable");
        if (!Version.TryParse(appVersion, out _)) return SetStatus("waiting");
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (!enabled()) return SetStatus("disabled");
            if (failures > 0 && clock() < nextCheck && !PendingCached(appVersion)) return SetStatus("retry-pending");
            if (clock() >= nextCheck)
            {
                try
                {
                var response = await feed.Check(etag, cancellationToken);
                if (!response.Available) { nextCheck = clock().AddMinutes(5); return SetStatus("unavailable"); }
                if (response.Manifest is not null)
                {
                    var next = CompatibilityUpdateContract.Verify(response.Manifest, publisherKey);
                    if (catalog is not null && (next.Revision < catalog.Revision ||
                        (next.Revision == catalog.Revision && !next.Envelope.SequenceEqual(catalog.Envelope))))
                        throw new InvalidDataException("이전 또는 같은 번호로 바뀐 화면 호환 수정 거절");
                    if (catalog is null || next.Revision > catalog.Revision) Atomic(CatalogPath, next.Envelope);
                    catalog = next;
                    etag = response.ETag;
                }
                failures = 0;
                nextCheck = clock().AddMinutes(5);
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
                catch (Exception error) when (PendingCached(appVersion))
                {
                    failures = Math.Min(failures + 1, 6);
                    nextCheck = clock().AddSeconds(Math.Min(900, 30 * Math.Pow(2, failures - 1)));
                    DiagnosticLog.Record("compatibility-cached-fallback", error);
                }
            }
            if (catalog is null) return SetStatus("unavailable");
            if (catalog.MinimumEngine.CompareTo(engine) > 0) return SetStatus("core-update-required");
            var patch = catalog.Select(appVersion);
            if (patch is null) return SetStatus("not-applicable");
            if (applied?["revision"]?.GetValue<long>() == catalog.Revision && applied["appVersion"]?.GetValue<string>() == appVersion)
                return SetStatus(applied["rejected"]?.GetValue<bool>() == true ? "rejected" : "current");
            if (await editing()) return SetStatus("deferred");
            cancellationToken.ThrowIfCancellationRequested();
            if (!enabled()) return SetStatus("disabled");
            var success = JsonNode.DeepEquals(current(), patch);
            if (!success)
            {
                var result = await apply(patch, cancellationToken);
                if (result["retryable"]?.GetValue<bool>() == true) throw new IOException("화면 호환 수정 알림이 지연되었습니다.");
                success = result["ok"]?.GetValue<bool>() == true;
            }
            var record = new JsonObject { ["formatVersion"] = 1, ["revision"] = catalog.Revision, ["appVersion"] = appVersion, ["rejected"] = !success };
            Atomic(AppliedPath, Encoding.UTF8.GetBytes(record.ToJsonString()));
            applied = record;
            return SetStatus(success ? "applied" : "rejected");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch
        {
            failures = Math.Min(failures + 1, 6);
            nextCheck = clock().AddSeconds(Math.Min(900, 30 * Math.Pow(2, failures - 1)));
            SetStatus("retry-pending");
            throw;
        }
        finally { gate.Release(); }
    }
    private bool PendingCached(string appVersion) => catalog is not null && catalog.MinimumEngine.CompareTo(engine) <= 0 &&
        catalog.Select(appVersion) is not null && !(applied?["revision"]?.GetValue<long>() == catalog.Revision && applied["appVersion"]?.GetValue<string>() == appVersion);
    private string SetStatus(string state)
    {
        Volatile.Write(ref status, new JsonObject { ["state"] = state, ["revision"] = catalog?.Revision,
            ["appliedRevision"] = applied?["revision"]?.DeepClone(), ["nextCheck"] = nextCheck.ToUnixTimeSeconds() });
        return state;
    }
    private static byte[] Read(string path, int maximum)
    {
        RejectLinks(path);
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (file.Length is < 2 || file.Length > maximum) throw new InvalidDataException("화면 호환 수정 캐시 크기 제한");
        var bytes = new byte[file.Length]; file.ReadExactly(bytes); return bytes;
    }
    private static void RejectLinks(string path)
    {
        for (var cursor = Path.GetFullPath(path); cursor is not null; cursor = Path.GetDirectoryName(cursor))
            if ((File.Exists(cursor) || Directory.Exists(cursor)) && File.GetAttributes(cursor).HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidDataException("화면 호환 수정 캐시에 파일 연결을 사용할 수 없습니다.");
    }
    private static void Atomic(string path, byte[] bytes)
    {
        RejectLinks(path); Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllBytes(temporary, bytes); File.Move(temporary, path, true); }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
