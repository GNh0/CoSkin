namespace CoSkin;

internal sealed partial class Library
{
    private const int RevisionLimit = 2 * 1024 * 1024;

    // Write immutable history first. Only publish the new revision with the library commit.
    private int StoreRevision(JsonObject entry, JsonObject document)
    {
        var revision = checked((entry["revision"]?.GetValue<int>() ?? 0) + 1);
        var bytes = JsonContract.Utf8(document);
        if (bytes.Length > RevisionLimit) throw Invalid("테마 문서 크기 제한을 초과했습니다.");
        var key = JsonContract.String(entry, "key");
        AtomicFile.Write(FilePath($"revision-{key}-{revision}.json"), bytes);
        entry["revision"] = revision;
        return revision;
    }

    private static JsonObject NewEntry(JsonObject document) => new()
    {
        ["key"] = Guid.NewGuid().ToString("N"),
        ["name"] = document["manifest"]!["name"]!.DeepClone()
    };

    private JsonObject SaveTheme(JsonObject state, JsonObject request, bool create)
    {
        var document = request["document"]!.AsObject(); // validated before the lock
        ValidateStoredAssets(document);
        var themes = state["themes"]!.AsObject();
        var id = JsonContract.String(document["manifest"], "id");
        JsonObject entry;
        if (create)
        {
            if (themes.ContainsKey(id)) throw Invalid("이미 존재하는 테마 ID입니다.");
            // Imported and stored themes stay compatible with legacy identifiers.
            if (id == "__proto__") throw Invalid("새 테마에는 __proto__ ID를 사용할 수 없습니다.");
            themes[id] = entry = NewEntry(document);
            if (request.ContainsKey("metadata")) ThemeOrganization.WriteTheme(state, id, Metadata(request));
        }
        else
        {
            if (request.ContainsKey("metadata")) throw Invalid("분류 복사는 새 테마를 만들 때만 사용할 수 있습니다.");
            entry = themes[id]?.AsObject() ?? throw Invalid("테마를 찾지 못했습니다.");
            if (request["baseRevision"]?.GetValue<int>() != entry["revision"]!.GetValue<int>())
                throw Invalid("다른 창에서 저장했습니다. 새 리비전을 읽거나 복제본을 저장하세요.");
            entry["name"] = document["manifest"]!["name"]!.DeepClone();
        }
        var revision = StoreRevision(entry, document);
        SaveState(state);
        return new JsonObject { ["revision"] = revision, ["id"] = id };
    }

    private JsonObject ImportTheme(JsonObject state, StagedPackage package, JsonObject document)
    {
        var themes = state["themes"]!.AsObject();
        var id = JsonContract.String(package.Manifest, "id");
        if (themes[id] is JsonObject existing)
        {
            if (existing["packageHash"]?.GetValue<string>() == package.Hash)
                return new JsonObject { ["duplicate"] = true, ["id"] = id };
            throw Invalid("같은 테마 ID의 다른 내용입니다. 복제본으로 가져와 주세요.");
        }
        foreach (var item in package.Media) StoreAsset(item.File, item.Length, item.Sha256);
        var entry = NewEntry(document);
        entry["packageHash"] = package.Hash;
        StoreRevision(entry, document);
        themes[id] = entry;
        return Commit(state);
    }

    private async Task<JsonObject> SeedThemes(JsonObject state, JsonObject request, Func<JsonObject, Task> validate)
    {
        if (state["seedVersion"]?.GetValue<int>() == 3) return Summary(state);
        var themes = state["themes"]!.AsObject();
        var documents = request["documents"]?.AsArray() ?? throw Invalid("기본 테마 문서가 필요합니다.");
        if (documents.Count is < 1 or > 8) throw Invalid("기본 테마 개수 오류");
        foreach (var node in documents)
        {
            var doc = node?.AsObject() ?? throw Invalid("기본 테마 문서 오류");
            await validate(doc);
            ValidateStoredAssets(doc);
            if (!JsonContract.String(doc["manifest"], "id").StartsWith("builtin.", StringComparison.Ordinal))
                throw Invalid("기본 테마 ID 오류");
        }
        foreach (var node in documents)
        {
            var doc = node!.AsObject();
            var id = JsonContract.String(doc["manifest"], "id");
            if (themes[id] is JsonObject entry)
            {
                var legacy = request["legacyDocuments"]?.AsArray().FirstOrDefault(d => d?["manifest"]?["id"]?.GetValue<string>() == id);
                if (legacy is null || !JsonNode.DeepEquals(Revision(entry, entry["revision"]!.GetValue<int>()), legacy)) continue;
            }
            else themes[id] = entry = NewEntry(doc);
            StoreRevision(entry, doc);
        }
        state["seedVersion"] = 3;
        return Commit(state);
    }
}
