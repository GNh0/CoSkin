namespace CoSkin;

/// <summary>The window side of an apply. <see cref="Prepare"/> readies every window for a summary
/// without showing it and throws when the apply must not happen; it runs without the library
/// lock. <see cref="Publish"/> shows the committed summary and handles each window's failure
/// itself (a window that misses it is brought up to date later); the commit stands either way.</summary>
internal sealed record WindowApply(Func<JsonObject, Task> Prepare, Func<JsonObject, Task> Publish);

internal sealed partial class Library : IDisposable
{
    private const int LibraryJsonLimit = 16 * 1024 * 1024;
    private readonly TransferStore transfers;
    private readonly AssetStorageLocation assetStorage;
    private readonly DraftStore drafts;
    internal Func<string?, string?>? PickAssetStoragePath { get; set; }
    internal Func<string, string, string?>? PickBackgroundExportPath { get; set; }
    internal Func<string, string?>? PickThemeExportPath { get; set; }
    internal Func<string?>? PickBackgroundConverter { get; set; }
    internal BackgroundExport BackgroundExports { get; }
    internal Func<bool, Task<UpdateResult>>? CheckUpdate { get; set; }
    internal Func<Task<UpdateResult>>? ApplyUpdate { get; set; }
    internal Action<bool>? SetStartup { get; set; }
    internal RuntimePreferenceStore Preferences { get; }
    internal event Action<JsonObject>? StateChanged;
    internal string Locale { get; private set; } = UiLocale.Normalize(System.Globalization.CultureInfo.CurrentUICulture.Name);
    internal string StageTransfer(byte[] bytes, int chunkBytes = TransferStore.ChunkBytes) => transfers.Stage(bytes, chunkBytes);
    internal string StageTransfer(Stream source, int chunkBytes = TransferStore.ChunkBytes) => transfers.StageStream(source, chunkBytes);
    internal void CancelTransfer(string token) => transfers.Cancel(token);
    internal string TransferFolder => transfers.Folder;
    public void Dispose()
    {
        BackgroundExports.Dispose();
        transfers.Dispose();
    }
    internal string StorePath => root;
    private readonly string root; private readonly SemaphoreSlim gate = new(1, 1);
    internal Library(string root)
    {
        this.root = Path.GetFullPath(root);
        Directory.CreateDirectory(root);
        transfers = new TransferStore(Path.GetTempPath());
        Preferences = new RuntimePreferenceStore(this.root);
        assetStorage = new AssetStorageLocation(this.root, Preferences);
        drafts = new DraftStore(this.root);
        BackgroundExports = new BackgroundExport(this.root);
    }
    private string FilePath(string name) => Path.Combine(root, name);
    private JsonObject State() => File.Exists(FilePath("library.json")) ? JsonContract.Read(AtomicFile.Read(FilePath("library.json"), LibraryJsonLimit), LibraryJsonLimit) : new JsonObject { ["themes"] = new JsonObject(), ["bindings"] = new JsonObject(), ["enabled"] = true };
    private static JsonObject TraySnapshot(JsonObject state) => new()
    {
        ["themes"] = state["themes"]!.DeepClone(),
        ["bindings"] = state["bindings"]!.DeepClone(),
        ["enabled"] = state["enabled"]!.DeepClone()
    };
    private void SaveState(JsonObject state)
    {
        var bytes = JsonContract.Utf8(state);
        if (bytes.Length > LibraryJsonLimit) throw Invalid("라이브러리 분류 정보의 크기 제한을 초과했습니다.");
        AtomicFile.Write(FilePath("library.json"), bytes);
        foreach (Action<JsonObject> listener in StateChanged?.GetInvocationList() ?? [])
            try { listener(TraySnapshot(state)); }
            catch (Exception error) { Console.Error.WriteLine("CoSkin 저장 후 알림 실패: " + error.Message); }
    }
    private JsonObject Commit(JsonObject state)
    {
        SaveState(state);
        return Summary(state);
    }
    private static JsonObject Metadata(JsonObject request) =>
        request["metadata"]?.AsObject() ?? throw Invalid("분류 정보가 필요합니다.");

    private async Task<JsonObject> CommitPlan(JsonObject state, JsonObject previous, Func<JsonObject, JsonObject, Task>? applyPlan)
    {
        var next = Summary(state);
        if (applyPlan is not null) await applyPlan(next, previous);
        try { SaveState(state); return next; }
        catch
        {
            if (applyPlan is not null)
                try { await applyPlan(previous, next); }
                catch (Exception error) { Console.Error.WriteLine("CoSkin 화면 복구 실패: " + error.Message); }
            throw;
        }
    }
    /// <param name="applyPlan">Shows <c>next</c> in every window before a delete (or a legacy
    /// apply) is written; called again with the arguments swapped to undo it.</param>
    /// <param name="windowApply">The two window phases of an apply: when given, an apply prepares
    /// the windows outside the library lock and publishes only what was committed.</param>
    internal async Task<JsonNode> Handle(JsonObject request, Func<JsonObject, Task> validate, Func<byte[], string, Task> decode, Func<JsonObject, JsonObject, Task>? applyPlan = null, WindowApply? windowApply = null)
    {
        var op = JsonContract.String(request, "op");
        // A verified file copy must not block liveness requests from other windows.
        if (op == "list") return Summary(State());
        if (op == "runtime-settings-read") return RuntimeSettingsDocument(request["includeStorage"]?.GetValue<bool>() != false);
        var ownerMatch = System.Text.RegularExpressions.Regex.Match(request["requestId"]?.GetValue<string>() ?? "", "^([a-f0-9]{32}):[0-9]+$");
        var transferOwner = ownerMatch.Success ? ownerMatch.Groups[1].Value : null;
        if (op is "background-export-info" or "background-export-start" or
            "background-export-status" or "background-export-cancel" or "background-export-converter-pick" or
            "background-export-list" or "background-export-limit" or "background-export-queue-cancel" or
            "background-export-retry" or "background-export-clear")
            return await HandleBackgroundExport(request, op, transferOwner ?? throw Invalid("배경 추출 소유자 계약 오류"));
        if (op == "theme-export-save")
            return await HandleThemeExport(request, validate);
        if (op == "background-media-info")
        {
            var document = (await ReadRevision(request)).Document;
            return await Task.Run(() => BackgroundMediaInfo.Read(document, request["profile"]?.GetValue<string>(), hash => MediaMetadata.Read(AssetPath(hash))));
        }
        if (op is "asset-storage-read" or "asset-storage-pick")
        {
            var storageRequest = new JsonObject();
            foreach (var property in request.Where(p => p.Key is not ("contractVersion" or "sessionId" or "requestId")))
                storageRequest[property.Key] = property.Value?.DeepClone();
            return await Task.Run(() => assetStorage.Handle(storageRequest, PickAssetStoragePath));
        }
        switch (op)
        {
            case "transfer-begin":
                var chunkBytes = request["chunkBytes"]?.GetValue<int>() ?? TransferStore.ChunkBytes;
                return new JsonObject { ["token"] = transfers.Begin(request["length"]!.GetValue<long>(), chunkBytes, transferOwner), ["chunkBytes"] = chunkBytes };
            case "transfer-append":
                var encoded = JsonContract.String(request, "data");
                if (encoded.Length > (TransferStore.LargeChunkBytes + 2) / 3 * 4)
                    throw Invalid("전송 조각 크기 제한");
                transfers.Append(JsonContract.String(request, "token"), request["offset"]!.GetValue<long>(), Convert.FromBase64String(encoded));
                return new JsonObject { ["ok"] = true };
            case "transfer-read":
                return new JsonObject { ["data"] = Convert.ToBase64String(transfers.Read(JsonContract.String(request, "token"), request["offset"]!.GetValue<long>())) };
            case "transfer-cancel":
                transfers.Cancel(JsonContract.String(request, "token"));
                return new JsonObject { ["ok"] = true };
            case "transfer-cancel-owner":
                if (transferOwner is null) throw Invalid("전송 소유자 계약 오류");
                await ReleaseOwner(transferOwner);
                return new JsonObject { ["ok"] = true };
        }
        byte[] InputBytes(long maxBytes = Package.MaxPackage) => request["token"] is not null ? transfers.Consume(JsonContract.String(request, "token"), maxBytes) : Convert.FromBase64String(JsonContract.String(request, "data"));
        // A package is parsed straight from the transfer file: only its entries are held, not a second whole-package copy.
        Stream InputStream() => request["token"] is not null ? transfers.ConsumeStream(JsonContract.String(request, "token")) : new MemoryStream(Convert.FromBase64String(JsonContract.String(request, "data")), writable: false);
        if (op is "asset-open" or "asset-media-release" or "asset-read" or "asset-poster-read" or "asset-poster-write")
            return await HandleMedia(request, op, transferOwner);
        // The locale is a plain field: an import holding the library lock must
        // not delay the tray language behind it.
        if (op == "runtime-locale")
        {
            var locale = JsonContract.String(request, "locale");
            if (locale is not ("ko" or "en" or "ja" or "zh-CN"))
                throw Invalid("지원 언어 설정 오류");
            Locale = locale;
            return new JsonObject { ["locale"] = Locale };
        }
        if (op == "export")
            return await HandleExport(request, validate, transferOwner);
        if (op == "apply")
            return await HandleApply(request, validate, applyPlan, windowApply);
        // Work that needs no library state runs before the lock. Decoding and
        // validating a large import or asset takes a renderer round trip per
        // file, and every other window's request would queue behind it. Only
        // the content-addressed store and the library record are written inside.
        // An import or asset upload holds a whole media file in memory while a
        // renderer decodes it, and an import keeps its extracted media on disk
        // until stored: both take a shared heavy-work slot for their duration.
        using var heavyWork = op is "import" or "asset-write" ? await MediaLimits.EnterHeavyWork() : null;
        StagedPackage? importPackage = null;
        if (op == "import")
            using (var input = InputStream())
                importPackage = Package.ReadStaged(input, transfers.CreateScratch);
        using var importFiles = importPackage;
        JsonObject? importDocument = null;
        byte[]? assetBytes = null;
        string? assetMime = null;
        switch (op)
        {
            case "import":
                // One media entry is in memory at a time; the package waits in scratch files.
                foreach (var entry in importPackage!.Media)
                {
                    var bytes = Package.ReadMedia(entry);
                    await decode(bytes, ImageProbe.Mime(bytes));
                }
                importDocument = Document(importPackage);
                await validate(importDocument);
                break;
            case "asset-write":
                assetBytes = InputBytes(MediaLimits.VideoBytes);
                assetMime = ImageProbe.Mime(assetBytes);
                if (assetBytes.LongLength > MediaLimits.Bytes(assetMime))
                    throw Invalid("미디어 파일 크기 제한을 초과했습니다.");
                ImageProbe.Validate("assets/image" + ImageProbe.Extension(assetMime), assetBytes);
                await decode(assetBytes, assetMime);
                break;
            case "save":
            case "create":
                await validate(request["document"]?.AsObject() ?? throw Invalid("테마 문서가 필요합니다."));
                break;
            case "draft":
                await validate(request["document"]?.AsObject() ?? throw Invalid("초안 문서가 필요합니다."));
                break;
        }
        await gate.WaitAsync();
        try
        {
            string Id() => JsonContract.String(request, "id");
            // None of these requests need to parse the complete library file.
            switch (op)
            {
                case "runtime-settings-write": return await SaveSettings(request);
                case "asset-write":
                    {
                        var hash = StoreAsset(assetBytes!);
                        return new JsonObject { ["hash"] = hash, ["mime"] = assetMime, ["extension"] = ImageProbe.Extension(assetMime!) };
                    }
                case "runtime-update-check":
                    return UpdateDocument(CheckUpdate is null ? new(UpdateState.Unavailable) : await CheckUpdate(true));
                case "runtime-update-apply":
                    return UpdateDocument(ApplyUpdate is null ? new(UpdateState.Unavailable) : await ApplyUpdate());
                case "draft-open":
                    var openedDraft = drafts.Open(transferOwner, Id(), request["baseRevision"]!.GetValue<int>(), request["restoreDraftId"]?.GetValue<string>());
                    try { if (openedDraft["document"] is JsonObject restoredDraft) await validate(restoredDraft); }
                    catch { drafts.DetachHandle(transferOwner, JsonContract.String(openedDraft, "draftId")); throw; }
                    return openedDraft;
                case "draft":
                    return drafts.Write(transferOwner, request); // validated before the lock
                case "draft-list":
                    return drafts.List();
                case "draft-detach":
                    return drafts.DetachHandle(transferOwner, JsonContract.String(request, "draftId"));
                case "draft-read":
                    return File.Exists(FilePath("draft.json")) ? JsonContract.Read(File.ReadAllBytes(FilePath("draft.json"))) : new JsonObject();
                case "draft-clear":
                    return drafts.Clear(transferOwner, JsonContract.String(request, "draftId"), request["expectedGeneration"]!.GetValue<long>());
            }
            var state = State();
            var themes = state["themes"]!.AsObject();
            switch (op)
            {
                case "organization-write":
                    ThemeOrganization.WriteTheme(state, Id(), Metadata(request));
                    return Commit(state);
                case "organization-batch":
                    var changes = request["changes"]?.AsArray() ?? throw Invalid("일괄 분류 목록이 필요합니다.");
                    if (changes.Count is < 1 or > 2048) throw Invalid("한 번에 1~2048개 테마를 정리할 수 있습니다.");
                    var changedIds = new HashSet<string>(StringComparer.Ordinal);
                    foreach (var item in changes)
                    {
                        var change = item?.AsObject() ?? throw Invalid("일괄 분류 항목을 확인해 주세요.");
                        JsonContract.Fields(change, "id", "metadata");
                        var changedId = JsonContract.String(change, "id");
                        if (!changedIds.Add(changedId)) throw Invalid("일괄 분류 목록에 같은 테마가 중복되었습니다.");
                        ThemeOrganization.WriteTheme(state, changedId, Metadata(change));
                    }
                    return Commit(state);
                case "group-write":
                    var groupId = ThemeOrganization.WriteGroup(state, request["groupId"]?.GetValue<string>(), JsonContract.String(request, "name"),
                        request["parentId"]?.GetValue<string>(), request.ContainsKey("parentId"));
                    SaveState(state);
                    return new JsonObject { ["groupId"] = groupId };
                case "group-delete":
                    ThemeOrganization.DeleteGroup(state, JsonContract.String(request, "groupId"));
                    return Commit(state);
                case "effect-import":
                case "effect-register":
                    {
                        // An effect file is at most 64 KiB of JSON; a larger transfer is refused before it is read.
                        var definition = op == "effect-import" ? EffectLibrary.Parse(InputBytes(64 * 1024)) : request["definition"]?.DeepClone() as JsonObject ?? throw Invalid("사용자 효과 정의가 필요합니다.");
                        var result = await EffectLibrary.Register(state, definition, request["replace"]?.GetValue<bool>() == true,
                            request["rename"]?.GetValue<string>(), validate);
                        if (result["ok"]?.GetValue<bool>() == true)
                            SaveState(state);
                        return result;
                    }
                case "effect-delete":
                    {
                        var definitions = state["effects"]?.AsArray();
                        var definition = definitions?.FirstOrDefault(value => value?["id"]?.GetValue<string>() == JsonContract.String(request, "effectId"));
                        if (definition is not null)
                            definitions!.Remove(definition);
                        return Commit(state);
                    }
                case "motion-policy":
                    var policy = JsonContract.String(request, "policy");
                    if (policy is not ("system" or "allow" or "off"))
                        throw Invalid("움직임 정책 오류");
                    state["motionPolicy"] = policy;
                    return Commit(state);
                case "read":
                case "read-snapshot":
                    {
                        var (_, revision, document) = Snapshot(request, themes);
                        return op == "read" ? document : new JsonObject { ["id"] = Id(), ["revision"] = revision, ["document"] = document };
                    }
                case "import": return ImportTheme(state, importPackage!, importDocument!);
                case "seed": return await SeedThemes(state, request, validate);
                case "save":
                case "create": return SaveTheme(state, request, op == "create");
                case "inherit":
                    state["bindings"]!.AsObject().Remove(Scope(request));
                    return Commit(state);
                case "enable":
                case "disable":
                    state["enabled"] = op == "enable";
                    return Commit(state);
                case "delete":
                    {
                        var id = Id();
                        var previous = Summary(state);
                        var bindings = state["bindings"]!.AsObject();
                        var associated = bindings.Where(b => b.Value?["id"]?.GetValue<string>() == id).Select(b => b.Key).ToArray();
                        if (associated.Length > 0 && request["releaseBindings"]?.GetValue<bool>() != true)
                            throw Invalid("적용 중인 테마입니다. 먼저 상속 또는 기본 화면으로 복원하세요.");
                        foreach (var scope in associated)
                            bindings.Remove(scope);
                        themes.Remove(id);
                        ThemeOrganization.DeleteTheme(state, id);
                        return await CommitPlan(state, previous, applyPlan);
                    }
                default:
                    throw Invalid("지원하지 않는 요청입니다.");
            }
        }
        finally { gate.Release(); }
    }
    private static string Scope(JsonObject request)
    {
        var kind = JsonContract.String(request, "scope");
        if (kind == "global")
            return kind;
        if (kind is not "project" and not "thread")
            throw Invalid("적용 범위 오류");
        var id = JsonContract.String(request, "contextId");
        if (id.Length is < 1 or > 512 || id.Any(char.IsControl))
            throw Invalid("안정적인 범위 ID를 확인하지 못했습니다.");
        return kind + ":" + id;
    }
    internal static JsonObject PreferenceDocument(RuntimePreferences value) => value.Document();

    private JsonObject RuntimeSettingsDocument(bool includeStorage)
    {
        var snapshot = Preferences.Read();
        var result = snapshot.Document();
        if (includeStorage) result["assetStorage"] = assetStorage.Describe(snapshot).Document();
        return result;
    }

    private async Task<JsonObject> SaveSettings(JsonObject request)
    {
        var settings = request["settings"]?.AsObject() ?? throw Invalid("실행 설정이 필요합니다.");
        var before = Preferences.Read();
        var next = RuntimePreferences.Parse(settings, before, request["partial"]?.GetValue<bool>() == true);
        next = next with { AssetStoragePath = assetStorage.Normalize(next.AssetStoragePath) };
        var startupChanged = before.StartAtSignIn != next.StartAtSignIn;
        if (startupChanged && SetStartup is null) throw new TrayActionException("not-installed");
        if (startupChanged) SetStartup!(next.StartAtSignIn);
        AssetStorageStatus status;
        try { status = await Task.Run(() => assetStorage.Change(before, next)); }
        catch { if (startupChanged) SetStartup!(before.StartAtSignIn); throw; }
        if (before.AssetStoragePath != next.AssetStoragePath) validatedAssets.Clear();
        var result = next.Document();
        result["assetStorage"] = status.Document();
        return result;
    }

    internal static JsonObject UpdateDocument(UpdateResult value) => new() { ["status"] = value.State.ToString().ToLowerInvariant(), ["version"] = value.Update?.Version.ToString() };
    internal async Task<JsonObject> TrayState()
    {
        await gate.WaitAsync();
        try { return TraySnapshot(State()); }
        finally { gate.Release(); }
    }
    private JsonObject Summary(JsonObject state)
    {
        var result = (JsonObject)state.DeepClone();
        var documents = new JsonObject();
        var loaded = new Dictionary<(string, int), JsonObject>();
        foreach (var b in state["bindings"]!.AsObject())
        {
            var e = state["themes"]![b.Value!["id"]!.GetValue<string>()]!.AsObject();
            var revision = b.Value["revision"]!.GetValue<int>();
            var key = (JsonContract.String(e, "key"), revision);
            // Several scopes often point to the same revision. Never share parented JSON nodes.
            if (loaded.TryGetValue(key, out var doc)) documents[b.Key] = doc.DeepClone();
            else documents[b.Key] = loaded[key] = Revision(e, revision);
        }
        result["documents"] = documents;
        result["runtimeSettingsAvailable"] = true;
        result["runtimeSettingsPatchAvailable"] = true;
        result["startupSettingsAvailable"] = SetStartup is not null;
        result["assetStoragePickerAvailable"] = PickAssetStoragePath is not null;
        result["backgroundExportAvailable"] = PickBackgroundExportPath is not null;
        result["themeExportAvailable"] = PickThemeExportPath is not null;
        return result;
    }
    private static JsonObject Document(StagedPackage p)
    {
        var assets = new JsonObject();
        foreach (var entry in p.Media)
            assets[entry.Path] = entry.Sha256;
        return new JsonObject { ["manifest"] = p.Manifest.DeepClone(), ["theme"] = p.Theme.DeepClone(), ["assets"] = assets };
    }
}
