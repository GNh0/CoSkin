using System.Text;
using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>Persistent editing sessions. Closing a renderer releases ownership, never its saved draft.</summary>
internal sealed class DraftStore(string root)
{
    private const int MaximumBytes = 2 * 1024 * 1024;
    private const int MaximumDrafts = 128;
    private sealed record Handle(string Owner, string Id, int BaseRevision, long Generation);
    private readonly object sync = new();
    private readonly Dictionary<string, Handle> handles = new(StringComparer.Ordinal);
    private readonly HashSet<string> detached = new(StringComparer.Ordinal);
    private string DirectoryPath => Path.Combine(root, "drafts");
    private string FilePath(string id)
    {
        if (!Guid.TryParseExact(id, "N", out _)) throw new InvalidDataException("초안 식별자 오류");
        return Path.Combine(DirectoryPath, id + ".json");
    }
    private JsonObject Read(string id) => JsonContract.Read(AtomicFile.Read(FilePath(id), MaximumBytes), MaximumBytes);
    private static string Owner(string? owner) => owner is not null && System.Text.RegularExpressions.Regex.IsMatch(owner, "^[a-f0-9]{32}$")
        ? owner : throw new InvalidDataException("초안 편집 세션을 확인하지 못했습니다.");
    internal JsonObject Open(string? owner, string id, int baseRevision, string? restoreId = null)
    {
        owner = Owner(owner);
        lock (sync)
        {
            if (detached.Contains(owner)) throw new InvalidDataException("종료된 편집 세션입니다.");
            if (baseRevision < 1 || id.Length is < 1 or > 256 || id.Any(char.IsControl)) throw new InvalidDataException("초안 테마 정보 오류");
            JsonObject? restored = null;
            if (restoreId is not null)
            {
                if (handles.TryGetValue(restoreId, out var active) && !detached.Contains(active.Owner))
                    throw new InvalidDataException("다른 창에서 편집 중인 초안입니다.");
                restored = Read(restoreId);
                if (restored["id"]?.GetValue<string>() != id) throw new InvalidDataException("초안의 테마가 다릅니다.");
                baseRevision = restored["baseRevision"]!.GetValue<int>();
            }
            var draftId = restoreId ?? Guid.NewGuid().ToString("N");
            var generation = restored?["generation"]?.GetValue<long>() ?? 0;
            handles[draftId] = new(owner, id, baseRevision, generation);
            return new JsonObject { ["draftId"] = draftId, ["id"] = id, ["baseRevision"] = baseRevision, ["generation"] = generation,
                ["document"] = restored?["document"]?.DeepClone(), ["editor"] = restored?["editor"]?.DeepClone() };
        }
    }
    internal JsonObject Write(string? owner, JsonObject request)
    {
        owner = Owner(owner);
        lock (sync)
        {
            var draftId = JsonContract.String(request, "draftId");
            var handle = Owned(owner, draftId);
            var generation = request["generation"]?.GetValue<long>() ?? throw new InvalidDataException("초안 세대가 필요합니다.");
            if (generation < handle.Generation || generation < 1) throw new InvalidDataException("오래된 초안 저장 요청입니다.");
            var document = request["document"]?.AsObject() ?? throw new InvalidDataException("초안 문서가 필요합니다.");
            if (document["manifest"]?["id"]?.GetValue<string>() != handle.Id) throw new InvalidDataException("초안 테마가 다릅니다.");
            var next = new JsonObject { ["formatVersion"] = 1, ["draftId"] = draftId, ["id"] = handle.Id,
                ["baseRevision"] = handle.BaseRevision, ["generation"] = generation, ["updatedUtc"] = DateTimeOffset.UtcNow.ToString("O"),
                ["document"] = document.DeepClone(), ["editor"] = request["editor"]?.DeepClone() };
            var bytes = Encoding.UTF8.GetBytes(next.ToJsonString());
            if (bytes.Length > MaximumBytes) throw new InvalidDataException("초안 크기 제한을 초과했습니다.");
            Directory.CreateDirectory(DirectoryPath);
            if (generation == handle.Generation && File.Exists(FilePath(draftId)))
            {
                var previous = Read(draftId);
                if (!JsonNode.DeepEquals(previous["document"], document) || !JsonNode.DeepEquals(previous["editor"], request["editor"]))
                    throw new InvalidDataException("같은 세대의 초안 내용이 다릅니다.");
                return new JsonObject { ["saved"] = true, ["generation"] = generation };
            }
            var files = Directory.GetFiles(DirectoryPath, "*.json");
            if ((!File.Exists(FilePath(draftId)) && files.Length >= MaximumDrafts) ||
                files.Where(path => path != FilePath(draftId)).Sum(path => new FileInfo(path).Length) + bytes.Length > 64L * 1024 * 1024)
                throw new InvalidDataException("초안 보관함이 가득 찼습니다. 복구한 초안을 저장하거나 정리해 주세요.");
            AtomicFile.Write(FilePath(draftId), bytes);
            handles[draftId] = handle with { Generation = generation };
            return new JsonObject { ["saved"] = true, ["generation"] = generation };
        }
    }
    internal JsonObject Clear(string? owner, string id, long generation)
    {
        owner = Owner(owner);
        lock (sync)
        {
            var handle = Owned(owner, id);
            if (handle.Generation != generation) throw new InvalidDataException("새로운 초안은 지우지 않았습니다.");
            File.Delete(FilePath(id));
            handles.Remove(id);
            return new JsonObject { ["cleared"] = true };
        }
    }
    private Handle Owned(string owner, string id) => !detached.Contains(owner) && handles.TryGetValue(id, out var handle) && handle.Owner == owner
        ? handle : throw new InvalidDataException("이 편집 세션의 초안이 아닙니다.");
    internal JsonObject DetachHandle(string? owner, string id)
    {
        lock (sync) { owner = Owner(owner); if (handles.ContainsKey(id)) { _ = Owned(owner, id); handles.Remove(id); } return new JsonObject { ["detached"] = true }; }
    }
    internal void Detach(string owner) { lock (sync) detached.Add(Owner(owner)); }
    internal JsonObject List()
    {
        lock (sync)
        {
            var drafts = new JsonArray();
            if (Directory.Exists(DirectoryPath))
                foreach (var path in Directory.EnumerateFiles(DirectoryPath, "*.json").Take(MaximumDrafts))
                    try
                    {
                        var id = Path.GetFileNameWithoutExtension(path);
                        var record = Read(id);
                        drafts.Add(new JsonObject { ["draftId"] = id, ["id"] = record["id"]?.DeepClone(), ["baseRevision"] = record["baseRevision"]?.DeepClone(),
                            ["generation"] = record["generation"]?.DeepClone(), ["updatedUtc"] = record["updatedUtc"]?.DeepClone(),
                            ["name"] = record["document"]?["manifest"]?["name"]?.DeepClone(),
                            ["active"] = handles.TryGetValue(id, out var handle) && !detached.Contains(handle.Owner) });
                    }
                    catch (Exception error) when (error is IOException or InvalidDataException or System.Text.Json.JsonException or InvalidOperationException)
                    { Console.Error.WriteLine("CoSkin 초안 읽기 보류: " + error.Message); }
            return new JsonObject { ["drafts"] = drafts };
        }
    }
}
