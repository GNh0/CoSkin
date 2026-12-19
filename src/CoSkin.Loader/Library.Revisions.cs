namespace CoSkin;

internal sealed partial class Library
{
    private JsonObject Revision(JsonObject entry, int revision)
    {
        var file = RevisionPath($"revision-{entry["key"]}-{revision}.json");
        return JsonContract.Read(AtomicFile.Read(file, RevisionLimit));
    }

    private (string Key, int Revision, JsonObject Document) Snapshot(JsonObject request, JsonObject themes)
    {
        var entry = themes[JsonContract.String(request, "id")]?.AsObject() ?? throw Invalid("테마를 찾지 못했습니다.");
        var latest = entry["revision"]!.GetValue<int>();
        var revision = request["revision"]?.GetValue<int>() ?? latest;
        if (revision < 1 || revision > latest) throw Invalid("테마 리비전 오류");
        return (JsonContract.String(entry, "key"), revision, Revision(entry, revision));
    }

    private async Task<(string Key, int Revision, JsonObject Document)> ReadRevision(JsonObject request)
    {
        await gate.WaitAsync();
        try { return Snapshot(request, State()["themes"]!.AsObject()); }
        finally { gate.Release(); }
    }

    // An apply validates the revision, its stored assets and every window's preparation
    // (media decoding, up to minutes per window) without the library lock, so other
    // windows can save drafts, change settings and read the library meanwhile:
    //   1. under the lock, take the theme entry and the revision document;
    //   2. outside it, validate them and build the binding;
    //   3. under the lock, compute the next summary from the current library;
    //   4. outside it, prepare the windows for that summary;
    //   5. under the lock, check that what was prepared (every binding and the stored
    //      key of each bound theme) is still what the library would bind, then write.
    // If another request changed that in between, the apply starts over (a few times).
    // With windowApply, step 4 only prepares and the committed summary is published after
    // the lock is released. Without it, applyPlan shows the next summary in step 4 and is
    // undone if the commit does not happen.
    private const int ApplyAttempts = 3;
    private async Task<JsonNode> HandleApply(JsonObject request, Func<JsonObject, Task> validate, Func<JsonObject, JsonObject, Task>? applyPlan, WindowApply? windowApply)
    {
        var id = JsonContract.String(request, "id");
        for (var attempt = 1; ; attempt++)
        {
            var (key, rev, doc) = await ReadRevision(request);
            await validate(doc);
            await Task.Run(() => ValidateStoredAssets(doc, limited: true));
            var profile = request["profile"]?.GetValue<string>() ?? JsonContract.String(doc["manifest"], "defaultProfile");
            if (!doc["theme"]!["profiles"]!.AsArray().Any(p => p?["id"]?.GetValue<string>() == profile))
                throw Invalid("선택한 테마 구성을 찾지 못했습니다.");
            var scope = Scope(request);
            JsonObject Bind(JsonObject state)
            {
                state["bindings"]![scope] = new JsonObject { ["id"] = id, ["revision"] = rev, ["profile"] = profile };
                state["enabled"] = true;
                return state;
            }
            bool SameTheme(JsonObject state) => state["themes"]?[id]?["key"]?.GetValue<string>() == key;

            JsonObject next, previous, prepared;
            await gate.WaitAsync();
            try
            {
                var state = State();
                if (!SameTheme(state)) { if (attempt < ApplyAttempts) continue; throw ApplyConflict(); }
                previous = Summary(state);
                prepared = Bind(state);
                next = Summary(prepared);
            }
            finally { gate.Release(); }

            if (windowApply is not null) await windowApply.Prepare(next);
            else if (applyPlan is not null) await applyPlan(next, previous);

            JsonObject? committed = null, undo = null;
            await gate.WaitAsync();
            try
            {
                var current = State();
                var candidate = Bind((JsonObject)current.DeepClone());
                if (SameTheme(current) && JsonNode.DeepEquals(Bound(candidate), Bound(prepared)))
                {
                    try { SaveState(candidate); }
                    catch
                    {
                        if (windowApply is null && applyPlan is not null)
                            try { await applyPlan(Summary(current), next); }
                            catch (Exception error) { Console.Error.WriteLine("CoSkin 화면 복구 실패: " + error.Message); }
                        throw;
                    }
                    committed = Summary(candidate);
                }
                else undo = Summary(current);
            }
            finally { gate.Release(); }

            if (committed is null)
            {
                // Only a legacy plan showed the uncommitted summary; prepared windows show nothing yet.
                if (windowApply is null && applyPlan is not null)
                    try { await applyPlan(undo!, next); }
                    catch (Exception error) { Console.Error.WriteLine("CoSkin 화면 복구 실패: " + error.Message); }
                if (attempt < ApplyAttempts) continue;
                throw ApplyConflict();
            }
            if (windowApply is not null)
                try { await windowApply.Publish(committed); }
                catch (Exception error) { DiagnosticLog.Record("apply-publish-deferred", error); }
            return committed;
        }
    }
    private static InvalidDataException ApplyConflict() => new("다른 창에서 테마 적용 상태를 바꿨습니다. 다시 적용해 주세요.");
    // What a summary's documents depend on: every binding and the stored key of each bound theme.
    private static JsonObject Bound(JsonObject state)
    {
        var bound = new JsonObject { ["enabled"] = state["enabled"]?.DeepClone() };
        foreach (var binding in state["bindings"]!.AsObject())
            bound[binding.Key] = new JsonObject
            {
                ["binding"] = binding.Value?.DeepClone(),
                ["key"] = state["themes"]?[binding.Value?["id"]?.GetValue<string>() ?? ""]?["key"]?.DeepClone(),
            };
        return bound;
    }
}
