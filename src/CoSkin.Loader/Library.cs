using System.Text.Json.Nodes;
using System.Collections.Concurrent;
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
    private readonly VerifiedAssetCache verifiedAssets = new();
    internal Func<string, string, long, string, Task<JsonObject>>? OpenAssetMedia { get; set; }
    internal Func<string, Task>? ReleaseAssetMedia { get; set; }
    private sealed record MediaLease(string? Owner, Func<string, Task> Release);
    private readonly ConcurrentDictionary<string, MediaLease> mediaLeases = new(StringComparer.Ordinal);
    private async Task ReleaseMedia(string token)
    {
        if (mediaLeases.TryRemove(token, out var lease))
            try { await lease.Release(token); } catch { }
    }
    internal async Task ReleaseOwner(string owner)
    {
        drafts.Detach(owner);
        transfers.CancelOwner(owner);
        foreach (var lease in mediaLeases.Where(pair => pair.Value.Owner == owner).ToArray()) await ReleaseMedia(lease.Key);
    }
    internal async Task ReleaseAllMedia()
    {
        foreach (var token in mediaLeases.Keys.ToArray()) await ReleaseMedia(token);
    }
    internal Func<string?, string?>? PickAssetStoragePath { get; set; }
    internal Func<string, string, string?>? PickBackgroundExportPath { get; set; }
    internal Func<string, string?>? PickThemeExportPath { get; set; }
    internal Func<string?>? PickBackgroundConverter { get; set; }
    internal BackgroundExport BackgroundExports { get; }
    internal Func<bool, Task<UpdateResult>>? CheckUpdate { get; set; }
    internal Func<Task<UpdateResult>>? ApplyUpdate { get; set; }
    internal Action<bool>? SetStartup { get; set; }
    internal RuntimePreferenceStore Preferences
    {
        get;
    }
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
    private void Write(string name, JsonObject value)
    {
        var dest = FilePath(name);
        var serialized = JsonContract.Serialize(value);
        if (name == "library.json" && System.Text.Encoding.UTF8.GetByteCount(serialized) > LibraryJsonLimit)
            throw new InvalidDataException("라이브러리 분류 정보의 크기 제한을 초과했습니다.");
        AtomicFile.Write(dest, System.Text.Encoding.UTF8.GetBytes(serialized));
        if (name == "library.json")
            foreach (Action<JsonObject> listener in StateChanged?.GetInvocationList() ?? [])
                try { listener(new JsonObject { ["themes"] = value["themes"]!.DeepClone(), ["bindings"] = value["bindings"]!.DeepClone(), ["enabled"] = value["enabled"]!.DeepClone() }); }
                catch (Exception error) { Console.Error.WriteLine("CoSkin 저장 후 알림 실패: " + error.Message); }
    }
    private async Task CommitPlan(JsonObject state, JsonObject previous, Func<JsonObject, JsonObject, Task>? applyPlan)
    {
        var next = Summary(state);
        if (applyPlan is not null) await applyPlan(next, previous);
        try { Write("library.json", state); }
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
        // A verified file copy must not block liveness requests from other windows.
        if (request["op"]?.GetValue<string>() == "list") return Summary(State());
        if (request["op"]?.GetValue<string>() == "runtime-settings-read") return RuntimeSettingsDocument();
        if (request["op"]?.GetValue<string>() is "background-export-info" or "background-export-start" or
            "background-export-status" or "background-export-cancel" or "background-export-converter-pick" or
            "background-export-list" or "background-export-limit" or "background-export-queue-cancel" or
            "background-export-retry" or "background-export-clear")
            return await HandleBackgroundExport(request);
        if (request["op"]?.GetValue<string>() == "theme-export-save")
            return await HandleThemeExport(request, validate);
        if (request["op"]?.GetValue<string>() == "background-media-info")
        {
            JsonObject document;
            await gate.WaitAsync();
            try
            {
                var id = JsonContract.String(request, "id");
                var entry = State()["themes"]?[id]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
                var revision = request["revision"]?.GetValue<int>() ?? entry["revision"]!.GetValue<int>();
                if (revision < 1 || revision > entry["revision"]!.GetValue<int>()) throw new InvalidDataException("테마 리비전 오류");
                document = JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{entry["key"]}-{revision}.json")));
            }
            finally { gate.Release(); }
            return await Task.Run(() => BackgroundMediaInfo.Read(document, request["profile"]?.GetValue<string>(), hash => MediaMetadata.Read(AssetPath(hash))));
        }
        if (request["op"]?.GetValue<string>() is "asset-storage-read" or "asset-storage-pick")
        {
            var storageRequest = new JsonObject();
            foreach (var property in request.Where(p => p.Key is not ("contractVersion" or "sessionId" or "requestId")))
                storageRequest[property.Key] = property.Value?.DeepClone();
            return await Task.Run(() => assetStorage.Handle(storageRequest, PickAssetStoragePath));
        }
        var ownerMatch = System.Text.RegularExpressions.Regex.Match(request["requestId"]?.GetValue<string>() ?? "", "^([a-f0-9]{32}):[0-9]+$");
        var transferOwner = ownerMatch.Success ? ownerMatch.Groups[1].Value : null;
        switch (request["op"]?.GetValue<string>())
        {
            case "transfer-begin":
                var chunkBytes = request["chunkBytes"]?.GetValue<int>() ?? TransferStore.ChunkBytes;
                return new JsonObject { ["token"] = transfers.Begin(request["length"]!.GetValue<long>(), chunkBytes, transferOwner), ["chunkBytes"] = chunkBytes };
            case "transfer-append":
                var encoded = JsonContract.String(request, "data");
                if (encoded.Length > (TransferStore.LargeChunkBytes + 2) / 3 * 4)
                    throw new InvalidDataException("전송 조각 크기 제한");
                transfers.Append(JsonContract.String(request, "token"), request["offset"]!.GetValue<long>(), Convert.FromBase64String(encoded));
                return new JsonObject { ["ok"] = true };
            case "transfer-read":
                return new JsonObject { ["data"] = Convert.ToBase64String(transfers.Read(JsonContract.String(request, "token"), request["offset"]!.GetValue<long>())) };
            case "transfer-cancel":
                transfers.Cancel(JsonContract.String(request, "token"));
                return new JsonObject { ["ok"] = true };
            case "transfer-cancel-owner":
                if (transferOwner is null) throw new InvalidDataException("전송 소유자 계약 오류");
                await ReleaseOwner(transferOwner);
                return new JsonObject { ["ok"] = true };
        }
        byte[] InputBytes(long maxBytes = Package.MaxPackage) => request["token"] is not null ? transfers.Consume(JsonContract.String(request, "token"), maxBytes) : Convert.FromBase64String(JsonContract.String(request, "data"));
        // A package is parsed straight from the transfer file: only its entries are held, not a second whole-package copy.
        Stream InputStream() => request["token"] is not null ? transfers.ConsumeStream(JsonContract.String(request, "token")) : new MemoryStream(Convert.FromBase64String(JsonContract.String(request, "data")), writable: false);
        if (request["op"]?.GetValue<string>() == "asset-media-release")
        {
            await ReleaseMedia(JsonContract.String(request, "token"));
            return new JsonObject { ["ok"] = true };
        }
        if (request["op"]?.GetValue<string>() == "asset-open")
        {
            var open = OpenAssetMedia;
            var release = ReleaseAssetMedia;
            if (open is null || release is null) return new JsonObject { ["available"] = false };
            if (transfers.IsOwnerCanceled(transferOwner)) throw new InvalidDataException("이 창의 전송 요청은 취소되었습니다.");
            var hash = JsonContract.String(request, "hash");
            if (!System.Text.RegularExpressions.Regex.IsMatch(hash, "^[a-f0-9]{64}$")) throw new InvalidDataException("자산 해시 오류");
            var path = AssetPath(hash);
            var descriptor = await verifiedAssets.Read(path, hash);
            if (transfers.IsOwnerCanceled(transferOwner)) throw new InvalidDataException("이 창의 전송 요청은 취소되었습니다.");
            var source = await open(path, descriptor.Mime, descriptor.Length, hash);
            source["verificationCacheHit"] = descriptor.CacheHit;
            source["verificationMs"] = descriptor.VerificationMs;
            source["verificationBytes"] = descriptor.VerificationBytes;
            var mediaToken = JsonContract.String(source, "token");
            mediaLeases[mediaToken] = new MediaLease(transferOwner, release);
            if (transfers.IsOwnerCanceled(transferOwner) || !ReferenceEquals(open, OpenAssetMedia) || !ReferenceEquals(release, ReleaseAssetMedia))
            {
                await ReleaseMedia(mediaToken);
                throw new InvalidDataException("이 창의 미디어 요청은 취소되었습니다.");
            }
            return source;
        }
        if (request["op"]?.GetValue<string>() is "asset-poster-read" or "asset-poster-write")
        {
            var hash = JsonContract.String(request, "hash");
            if (!File.Exists(AssetPath(hash))) throw new InvalidDataException("미리보기의 원본 자산이 없습니다.");
            return await Task.Run<JsonNode>(() => {
                var cache = new PosterCache(assetStorage.CurrentPath);
                if (request["op"]!.GetValue<string>() == "asset-poster-write")
                {
                    if (request["token"] is null) throw new InvalidDataException("미리보기 전송이 필요합니다.");
                    cache.Write(hash, transfers.Consume(JsonContract.String(request, "token"), PosterCache.MaxPosterBytes));
                    return new JsonObject { ["ok"] = true };
                }
                var bytes = cache.Read(hash);
                if (bytes is null) return new JsonObject { ["available"] = false };
                var chunkBytes = TransferStore.LargeChunkBytes;
                var token = transfers.Stage(bytes, chunkBytes, transferOwner);
                return new JsonObject { ["available"] = true, ["token"] = token, ["length"] = bytes.Length, ["mime"] = "image/png", ["chunkBytes"] = chunkBytes };
            });
        }
        if (request["op"]?.GetValue<string>() == "asset-read")
        {
            var hash = JsonContract.String(request, "hash");
            if (!System.Text.RegularExpressions.Regex.IsMatch(hash, "^[a-f0-9]{64}$")) throw new InvalidDataException("자산 해시 오류");
            var path = AssetPath(hash);
            var chunkBytes = request["largeChunks"]?.GetValue<bool>() == true ? TransferStore.LargeChunkBytes : TransferStore.ChunkBytes;
            return await Task.Run<JsonNode>(() => {
                using var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan);
                if (source.Length < 1 || source.Length > MediaLimits.VideoBytes) throw new InvalidDataException("미디어 파일 크기 제한을 초과했습니다.");
                var header = new byte[(int)Math.Min(64 * 1024, source.Length)];
                source.ReadExactly(header);
                var mime = ImageProbe.Mime(header);
                source.Position = 0;
                var token = transfers.StageAsset(source, hash, chunkBytes, transferOwner);
                return new JsonObject { ["token"] = token, ["length"] = source.Length, ["mime"] = mime, ["chunkBytes"] = chunkBytes };
            });
        }
        // The locale is a plain field: an import holding the library lock must
        // not delay the tray language behind it.
        if (request["op"]?.GetValue<string>() == "runtime-locale")
        {
            var locale = JsonContract.String(request, "locale");
            if (locale is not ("ko" or "en" or "ja" or "zh-CN"))
                throw new InvalidDataException("지원 언어 설정 오류");
            Locale = locale;
            return new JsonObject { ["locale"] = Locale };
        }
        if (request["op"]?.GetValue<string>() == "export")
            return await HandleExport(request, validate, transferOwner);
        if (request["op"]?.GetValue<string>() == "apply")
            return await HandleApply(request, validate, applyPlan, windowApply);
        // Work that needs no library state runs before the lock. Decoding and
        // validating a large import or asset takes a renderer round trip per
        // file, and every other window's request would queue behind it. Only
        // the content-addressed store and the library record are written inside.
        // An import or asset upload holds a whole media file in memory while a
        // renderer decodes it, and an import keeps its extracted media on disk
        // until stored: both take a shared heavy-work slot for their duration.
        using var heavyWork = request["op"]?.GetValue<string>() is "import" or "asset-write" ? await MediaLimits.EnterHeavyWork() : null;
        StagedPackage? importPackage = null;
        if (request["op"]?.GetValue<string>() == "import")
            using (var input = InputStream())
                importPackage = Package.ReadStaged(input, transfers.CreateScratch);
        using var importFiles = importPackage;
        JsonObject? importDocument = null;
        byte[]? assetBytes = null;
        string? assetMime = null;
        switch (request["op"]?.GetValue<string>())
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
                    throw new InvalidDataException("미디어 파일 크기 제한을 초과했습니다.");
                ImageProbe.Validate("assets/image" + ImageProbe.Extension(assetMime), assetBytes);
                await decode(assetBytes, assetMime);
                break;
            case "save":
            case "create":
                await validate(request["document"]?.AsObject() ?? throw new InvalidDataException("테마 문서가 필요합니다."));
                break;
            case "draft":
                await validate(request["document"]?.AsObject() ?? throw new InvalidDataException("초안 문서가 필요합니다."));
                break;
        }
        await gate.WaitAsync();
        try
        {
            var op = JsonContract.String(request, "op");
            var state = State();
            var themes = state["themes"]!.AsObject();
            string Id() => JsonContract.String(request, "id");
            JsonObject Entry() => themes[Id()]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
            JsonObject Revision(JsonObject e, int rev) => JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{e["key"]}-{rev}.json")));
            switch (op)
            {
                case "organization-write":
                    ThemeOrganization.WriteTheme(state, Id(), request["metadata"]?.AsObject() ?? throw new InvalidDataException("분류 정보가 필요합니다."));
                    Write("library.json", state);
                    return Summary(state);
                case "organization-batch":
                    var changes = request["changes"]?.AsArray() ?? throw new InvalidDataException("일괄 분류 목록이 필요합니다.");
                    if (changes.Count is < 1 or > 2048) throw new InvalidDataException("한 번에 1~2048개 테마를 정리할 수 있습니다.");
                    var changedIds = new HashSet<string>(StringComparer.Ordinal);
                    foreach (var item in changes)
                    {
                        var change = item?.AsObject() ?? throw new InvalidDataException("일괄 분류 항목을 확인해 주세요.");
                        JsonContract.Fields(change, "id", "metadata");
                        var changedId = JsonContract.String(change, "id");
                        if (!changedIds.Add(changedId)) throw new InvalidDataException("일괄 분류 목록에 같은 테마가 중복되었습니다.");
                        ThemeOrganization.WriteTheme(state, changedId, change["metadata"]?.AsObject() ?? throw new InvalidDataException("분류 정보가 필요합니다."));
                    }
                    Write("library.json", state);
                    return Summary(state);
                case "group-write":
                    var groupId = ThemeOrganization.WriteGroup(state, request["groupId"]?.GetValue<string>(), JsonContract.String(request, "name"),
                        request["parentId"]?.GetValue<string>(), request.ContainsKey("parentId"));
                    Write("library.json", state);
                    return new JsonObject { ["groupId"] = groupId };
                case "group-delete":
                    ThemeOrganization.DeleteGroup(state, JsonContract.String(request, "groupId"));
                    Write("library.json", state);
                    return Summary(state);
                case "effect-import":
                case "effect-register":
                    {
                        // An effect file is at most 64 KiB of JSON; a larger transfer is refused before it is read.
                        var definition = op == "effect-import" ? EffectLibrary.Parse(InputBytes(64 * 1024)) : request["definition"]?.DeepClone() as JsonObject ?? throw new InvalidDataException("사용자 효과 정의가 필요합니다.");
                        var result = await EffectLibrary.Register(state, definition, request["replace"]?.GetValue<bool>() == true,
                            request["rename"]?.GetValue<string>(), validate);
                        if (result["ok"]?.GetValue<bool>() == true)
                            Write("library.json", state);
                        return result;
                    }
                case "effect-delete":
                    {
                        var definitions = state["effects"]?.AsArray();
                        var definition = definitions?.FirstOrDefault(value => value?["id"]?.GetValue<string>() == JsonContract.String(request, "effectId"));
                        if (definition is not null)
                            definitions!.Remove(definition);
                        Write("library.json", state);
                        return Summary(state);
                    }
                case "asset-write":
                    {
                        var hash = StoreAsset(assetBytes!);
                        return new JsonObject { ["hash"] = hash, ["mime"] = assetMime, ["extension"] = ImageProbe.Extension(assetMime!) };
                    }
                case "runtime-settings-read":
                    return RuntimeSettingsDocument();
                case "runtime-update-check":
                    return UpdateDocument(CheckUpdate is null ? new(UpdateState.Unavailable) : await CheckUpdate(true));
                case "runtime-update-apply":
                    return UpdateDocument(ApplyUpdate is null ? new(UpdateState.Unavailable) : await ApplyUpdate());
                case "runtime-settings-write":
                    var settings = request["settings"]?.AsObject() ?? throw new InvalidDataException("실행 설정이 필요합니다.");
                    JsonContract.Fields(settings, "launchWithCodex", "exitWithCodex", "automaticUpdates", "startAtSignIn", "assetStoragePath", "maxConnectedWindows", "maxPlayingWindows", "hideStartGreeting", "automaticCompatibilityUpdates");
                    var before = Preferences.Read();
                    var preferences = new RuntimePreferences(settings["launchWithCodex"]!.GetValue<bool>(), settings["exitWithCodex"]!.GetValue<bool>(), settings["automaticUpdates"]!.GetValue<bool>(), settings["startAtSignIn"]?.GetValue<bool>() ?? before.StartAtSignIn,
                        settings.ContainsKey("assetStoragePath") ? settings["assetStoragePath"]?.GetValue<string>() : before.AssetStoragePath,
                        settings.ContainsKey("maxConnectedWindows") ? settings["maxConnectedWindows"]!.GetValue<int>() : before.MaxConnectedWindows,
                        settings.ContainsKey("maxPlayingWindows") ? settings["maxPlayingWindows"]!.GetValue<int>() : before.MaxPlayingWindows,
                        settings.ContainsKey("hideStartGreeting") ? settings["hideStartGreeting"]!.GetValue<bool>() : before.HideStartGreeting,
                        settings.ContainsKey("automaticCompatibilityUpdates") ? settings["automaticCompatibilityUpdates"]!.GetValue<bool>() : before.AutomaticCompatibilityUpdates);
                    preferences.ValidateWindowLimits();
                    preferences = preferences with { AssetStoragePath = assetStorage.Normalize(preferences.AssetStoragePath) };
                    var startupChanged = before.StartAtSignIn != preferences.StartAtSignIn;
                    if (startupChanged && SetStartup is null) throw new TrayActionException("not-installed");
                    if (startupChanged) SetStartup!(preferences.StartAtSignIn);
                    AssetStorageStatus storageStatus;
                    try { storageStatus = await Task.Run(() => assetStorage.Change(before, preferences)); }
                    catch { if (startupChanged) SetStartup!(before.StartAtSignIn); throw; }
                    // Entries are keyed by path, so a moved store already misses; drop them anyway.
                    if (before.AssetStoragePath != preferences.AssetStoragePath) validatedAssets.Clear();
                    var settingsResult = PreferenceDocument(preferences);
                    settingsResult["assetStorage"] = storageStatus.Document();
                    return settingsResult;
                case "motion-policy":
                    var policy = JsonContract.String(request, "policy");
                    if (policy is not ("system" or "allow" or "off"))
                        throw new InvalidDataException("움직임 정책 오류");
                    state["motionPolicy"] = policy;
                    Write("library.json", state);
                    return Summary(state);
                case "list":
                    return Summary(state);
                case "read":
                case "read-snapshot":
                    {
                        var e = Entry();
                        var revision = request["revision"]?.GetValue<int>() ?? e["revision"]!.GetValue<int>();
                        if (revision < 1 || revision > e["revision"]!.GetValue<int>()) throw new InvalidDataException("테마 리비전 오류");
                        var document = Revision(e, revision);
                        return op == "read" ? document : new JsonObject { ["id"] = Id(), ["revision"] = revision, ["document"] = document };
                    }
                case "import":
                    {
                        var package = importPackage!;
                        var doc = importDocument!;
                        var id = JsonContract.String(package.Manifest, "id");
                        if (themes[id] is JsonObject existing)
                        {
                            if (existing["packageHash"]?.GetValue<string>() == package.Hash)
                                return new JsonObject { ["duplicate"] = true, ["id"] = id };
                            throw new InvalidDataException("같은 테마 ID의 다른 내용입니다. 복제본으로 가져와 주세요.");
                        }
                        foreach (var entry in package.Media)
                            StoreAsset(entry.File, entry.Length, entry.Sha256);
                        var key = Guid.NewGuid().ToString("N");
                        var e = new JsonObject { ["key"] = key, ["name"] = package.Manifest["name"]!.DeepClone(), ["revision"] = 1, ["packageHash"] = package.Hash };
                        Write($"revision-{key}-1.json", doc);
                        themes[id] = e;
                        Write("library.json", state);
                        return Summary(state);
                    }
                case "seed":
                    {
                        if (state["seedVersion"]?.GetValue<int>() == 3)
                            return Summary(state);
                        var documents = request["documents"]?.AsArray() ?? throw new InvalidDataException("기본 테마 문서가 필요합니다.");
                        if (documents.Count is < 1 or > 8)
                            throw new InvalidDataException("기본 테마 개수 오류");
                        foreach (var node in documents)
                        {
                            var document = node?.AsObject() ?? throw new InvalidDataException("기본 테마 문서 오류");
                            await validate(document);
                            ValidateStoredAssets(document);
                            if (!JsonContract.String(document["manifest"], "id").StartsWith("builtin.", StringComparison.Ordinal))
                                throw new InvalidDataException("기본 테마 ID 오류");
                        }
                        foreach (var node in documents)
                        {
                            var document = node!.AsObject();
                            var id = JsonContract.String(document["manifest"], "id");
                            if (themes[id] is JsonObject existing)
                            {
                                var legacy = request["legacyDocuments"]?.AsArray().FirstOrDefault(candidate => candidate?["manifest"]?["id"]?.GetValue<string>() == id);
                                var revision = existing["revision"]!.GetValue<int>();
                                if (legacy is null || !JsonNode.DeepEquals(Revision(existing, revision), legacy))
                                    continue;
                                Write($"revision-{existing["key"]}-{revision + 1}.json", document);
                                existing["revision"] = revision + 1;
                                continue;
                            }
                            var key = Guid.NewGuid().ToString("N");
                            Write($"revision-{key}-1.json", document);
                            themes[id] = new JsonObject { ["key"] = key, ["name"] = document["manifest"]!["name"]!.DeepClone(), ["revision"] = 1 };
                        }
                        state["seedVersion"] = 3;
                        Write("library.json", state);
                        return Summary(state);
                    }
                case "save":
                case "create":
                    {
                        var doc = request["document"]!.AsObject(); // validated before the lock
                        ValidateStoredAssets(doc);
                        var id = JsonContract.String(doc["manifest"], "id");
                        JsonObject e;
                        int rev;
                        if (op == "create")
                        {
                            if (themes.ContainsKey(id))
                                throw new InvalidDataException("이미 존재하는 테마 ID입니다.");
                            // New themes only: renderer code may key plain objects by theme ID.
                            // Imported and stored "__proto__" themes keep working (see Package).
                            if (id == "__proto__")
                                throw new InvalidDataException("새 테마에는 __proto__ ID를 사용할 수 없습니다.");
                            e = new JsonObject { ["key"] = Guid.NewGuid().ToString("N"), ["name"] = doc["manifest"]!["name"]!.DeepClone(), ["revision"] = 0 };
                            rev = 1;
                        }
                        else
                        {
                            if (request.ContainsKey("metadata"))
                                throw new InvalidDataException("분류 복사는 새 테마를 만들 때만 사용할 수 있습니다.");
                            e = themes[id]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
                            if (request["baseRevision"]?.GetValue<int>() != e["revision"]!.GetValue<int>())
                                throw new InvalidDataException("다른 창에서 저장했습니다. 새 리비전을 읽거나 복제본을 저장하세요.");
                            rev = e["revision"]!.GetValue<int>() + 1;
                        }
                        if (op == "create" && request.ContainsKey("metadata"))
                        {
                            themes[id] = e;
                            ThemeOrganization.WriteTheme(state, id, request["metadata"]?.AsObject()
                                ?? throw new InvalidDataException("분류 정보가 필요합니다."));
                        }
                        Write($"revision-{e["key"]}-{rev}.json", doc);
                        e["revision"] = rev;
                        e["name"] = doc["manifest"]!["name"]!.DeepClone();
                        themes[id] = e;
                        Write("library.json", state);
                        return new JsonObject { ["revision"] = rev, ["id"] = id };
                    }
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
                case "inherit":
                    state["bindings"]!.AsObject().Remove(Scope(request));
                    Write("library.json", state);
                    return Summary(state);
                case "enable":
                case "disable":
                    state["enabled"] = request["op"]!.GetValue<string>() == "enable";
                    Write("library.json", state);
                    return Summary(state);
                case "delete":
                    {
                        var id = Id();
                        var previous = Summary(state);
                        var bindings = state["bindings"]!.AsObject();
                        var associated = bindings.Where(b => b.Value?["id"]?.GetValue<string>() == id).Select(b => b.Key).ToArray();
                        if (associated.Length > 0 && request["releaseBindings"]?.GetValue<bool>() != true)
                            throw new InvalidDataException("적용 중인 테마입니다. 먼저 상속 또는 기본 화면으로 복원하세요.");
                        foreach (var scope in associated)
                            bindings.Remove(scope);
                        themes.Remove(id);
                        ThemeOrganization.DeleteTheme(state, id);
                        await CommitPlan(state, previous, applyPlan);
                        return Summary(state);
                    }
                default:
                    throw new InvalidDataException("지원하지 않는 요청입니다.");
            }
        }
        finally { gate.Release(); }
    }
    // Revision files are immutable and assets content-addressed, so only the
    // revision lookup needs the lock; reading and zipping the assets does not.
    private async Task<JsonNode> HandleExport(JsonObject request, Func<JsonObject, Task> validate, string? transferOwner)
    {
        JsonObject doc;
        await gate.WaitAsync();
        try
        {
            var id = JsonContract.String(request, "id");
            var e = State()["themes"]![id]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
            doc = JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{e["key"]}-{request["revision"]?.GetValue<int>() ?? e["revision"]!.GetValue<int>()}.json")));
        }
        finally { gate.Release(); }
        await validate(doc);
        if (request["chunked"]?.GetValue<bool>() == true)
        {
            // Written straight into the transfer file the renderer downloads in chunks.
            var exportChunkBytes = request["largeChunks"]?.GetValue<bool>() == true ? TransferStore.LargeChunkBytes : TransferStore.ChunkBytes;
            return await Task.Run(() =>
            {
                long length = 0;
                var token = transfers.StageWritten(output => length = WritePackage(doc, output, limited: true), exportChunkBytes, transferOwner);
                return new JsonObject { ["token"] = token, ["length"] = length, ["chunkBytes"] = exportChunkBytes };
            });
        }
        // The inline reply needs the whole package as base64 anyway; only that one copy is held,
        // in a heavy-work slot (which also covers the validation inside, so none is nested).
        using var slot = await MediaLimits.EnterHeavyWork();
        return await Task.Run(() =>
        {
            using var scratch = transfers.CreateScratch();
            var bytes = new byte[WritePackage(doc, scratch, limited: false)];
            scratch.Position = 0;
            scratch.ReadExactly(bytes);
            return new JsonObject { ["data"] = Convert.ToBase64String(bytes) };
        });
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
            string key;
            int rev;
            JsonObject doc;
            await gate.WaitAsync();
            try
            {
                var e = State()["themes"]![id]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
                key = e["key"]!.GetValue<string>();
                rev = request["revision"]?.GetValue<int>() ?? e["revision"]!.GetValue<int>();
                doc = JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{key}-{rev}.json")));
            }
            finally { gate.Release(); }
            await validate(doc);
            await Task.Run(() => ValidateStoredAssets(doc, limited: true));
            var profile = request["profile"]?.GetValue<string>() ?? JsonContract.String(doc["manifest"], "defaultProfile");
            if (!doc["theme"]!["profiles"]!.AsArray().Any(p => p?["id"]?.GetValue<string>() == profile))
                throw new InvalidDataException("선택한 테마 구성을 찾지 못했습니다.");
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
                    try { Write("library.json", candidate); }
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
    // Streams a stored revision into a package without holding its assets: each asset is
    // copied from the content-addressed store while its SHA-256 is checked, and the result
    // is re-read and checked the way Package.Read checks an import. Media content is admitted
    // first by ValidateStoredAssets (one asset in memory at a time, skipped for assets already
    // validated and unchanged); the hash check ties the copied bytes to what was validated.
    // Returns the written length. Throws on a corrupted asset; the caller discards the output.
    private long WritePackage(JsonObject document, Stream output, bool limited)
    {
        ValidateStoredAssets(document, limited);
        var assets = document["assets"]!.AsObject().Select(pair =>
        {
            var hash = pair.Value!.GetValue<string>();
            if (!System.Text.RegularExpressions.Regex.IsMatch(hash, "^[a-f0-9]{64}$"))
                throw new InvalidDataException("자산 해시 오류");
            var path = AssetPath(hash);
            var length = new FileInfo(path).Length;
            if (length > MediaLimits.VideoBytes)
                throw new InvalidDataException("미디어 파일 크기 제한을 초과했습니다.");
            return new PackageAsset(pair.Key, length, hash, () => new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan));
        }).ToArray();
        Package.ExportTo(output, document["manifest"]!.AsObject(), document["theme"]!.AsObject(), assets);
        if (output is FileStream file) file.Flush(flushToDisk: true);
        else output.Flush();
        Package.Verify(output);
        return output.Length;
    }
    private static string Scope(JsonObject request)
    {
        var kind = JsonContract.String(request, "scope");
        if (kind == "global")
            return kind;
        if (kind is not "project" and not "thread")
            throw new InvalidDataException("적용 범위 오류");
        var id = JsonContract.String(request, "contextId");
        if (id.Length is < 1 or > 512 || id.Any(char.IsControl))
            throw new InvalidDataException("안정적인 범위 ID를 확인하지 못했습니다.");
        return kind + ":" + id;
    }
    internal static JsonObject PreferenceDocument(RuntimePreferences value) => new() { ["launchWithCodex"] = value.LaunchWithCodex, ["exitWithCodex"] = value.ExitWithCodex, ["automaticUpdates"] = value.AutomaticUpdates, ["startAtSignIn"] = value.StartAtSignIn, ["assetStoragePath"] = value.AssetStoragePath,
        ["maxConnectedWindows"] = value.MaxConnectedWindows, ["maxPlayingWindows"] = value.MaxPlayingWindows, ["hideStartGreeting"] = value.HideStartGreeting, ["automaticCompatibilityUpdates"] = value.AutomaticCompatibilityUpdates };
    private JsonObject RuntimeSettingsDocument()
    {
        var snapshot = Preferences.Read();
        var result = PreferenceDocument(snapshot);
        result["assetStorage"] = assetStorage.Describe(snapshot).Document();
        return result;
    }
    private async Task<JsonNode> HandleBackgroundExport(JsonObject request)
    {
        var operation = JsonContract.String(request, "op");
        var match = System.Text.RegularExpressions.Regex.Match(request["requestId"]?.GetValue<string>() ?? "", "^([a-f0-9]{32}):[0-9]+$");
        if (!match.Success) throw new InvalidDataException("배경 추출 소유자 계약 오류");
        var owner = match.Groups[1].Value;
        if (operation == "background-export-list") return BackgroundExports.List(request["offset"]?.GetValue<int>() ?? 0);
        if (operation == "background-export-limit") { BackgroundExports.SetConcurrency(request["limit"]?.GetValue<int>() ?? 0); return BackgroundExports.List(0); }
        if (operation == "background-export-queue-cancel") { BackgroundExports.CancelListed(JsonContract.String(request, "jobId")); return new JsonObject { ["ok"] = true }; }
        if (operation == "background-export-retry") { BackgroundExports.Retry(owner, JsonContract.String(request, "jobId")); return new JsonObject { ["ok"] = true }; }
        if (operation == "background-export-clear") { BackgroundExports.ClearFinished(); return new JsonObject { ["ok"] = true }; }
        if (operation == "background-export-status") return BackgroundExports.Status(owner, JsonContract.String(request, "jobId"));
        if (operation == "background-export-cancel") return BackgroundExports.Cancel(owner, JsonContract.String(request, "jobId"));
        if (operation == "background-export-converter-pick")
        {
            if (PickBackgroundConverter is null) throw new InvalidDataException("변환기 선택 창을 사용할 수 없습니다.");
            var path = await Task.Run(PickBackgroundConverter);
            if (path is not null) await BackgroundExports.ConfigureConverter(path);
            return new JsonObject { ["converterAvailable"] = BackgroundExports.FindConverter() is not null };
        }
        JsonObject document;
        await gate.WaitAsync();
        try
        {
            var entry = State()["themes"]?[JsonContract.String(request, "id")]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
            var revision = request["revision"]?.GetValue<int>() ?? entry["revision"]!.GetValue<int>();
            if (revision < 1 || revision > entry["revision"]!.GetValue<int>()) throw new InvalidDataException("테마 리비전 오류");
            document = JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{entry["key"]}-{revision}.json")));
        }
        finally { gate.Release(); }
        var asset = BackgroundMediaInfo.ResolveAsset(document, request["profile"]?.GetValue<string>())
            ?? throw new InvalidDataException("이 테마 구성에는 추출할 배경이 없습니다.");
        var source = AssetPath(asset.Hash);
        var metadata = await Task.Run(() => MediaMetadata.Read(source));
        if (operation == "background-export-info") return new JsonObject { ["kind"] = metadata.Kind,
            ["mime"] = metadata.Mime, ["durationSeconds"] = metadata.DurationSeconds,
            ["originalFormat"] = BackgroundExport.Extension("original", metadata.Mime),
            ["converterAvailable"] = BackgroundExports.FindConverter() is not null };
        var options = BackgroundExport.Options.Read(request, metadata);
        if (BackgroundExports.Existing(owner, source, options) is string existing)
            return new JsonObject { ["jobId"] = existing, ["duplicate"] = true };
        if (options.Format != "original" && BackgroundExports.FindConverter() is null)
            throw new InvalidDataException("배경 변환에 사용할 FFmpeg를 먼저 선택해 주세요.");
        if (PickBackgroundExportPath is null) throw new InvalidDataException("배경 저장 창을 사용할 수 없습니다.");
        var extension = BackgroundExport.Extension(options.Format, metadata.Mime);
        var title = document["manifest"]?["name"]?.GetValue<string>() ?? "CoSkin";
        var destination = await Task.Run(() => PickBackgroundExportPath(ExportFilename(title, "background", extension), extension));
        if (destination is null) return new JsonObject { ["canceled"] = true };
        return new JsonObject { ["jobId"] = BackgroundExports.Start(owner, source, metadata, options, destination) };
    }
    private static string ExportFilename(string title, string fallback, string extension)
    {
        var name = string.Concat(title.Take(140).Select(character => Path.GetInvalidFileNameChars().Contains(character) ? '_' : character)).Trim(' ', '.');
        return (name.Length == 0 ? fallback : name) + "." + extension;
    }
    private async Task<JsonNode> HandleThemeExport(JsonObject request, Func<JsonObject, Task> validate)
    {
        var picker = PickThemeExportPath ?? throw new InvalidDataException("테마 저장 창을 사용할 수 없습니다.");
        JsonObject document;
        await gate.WaitAsync();
        try
        {
            var entry = State()["themes"]?[JsonContract.String(request, "id")]?.AsObject() ?? throw new InvalidDataException("테마를 찾지 못했습니다.");
            var revision = request["revision"]?.GetValue<int>() ?? entry["revision"]!.GetValue<int>();
            if (revision < 1 || revision > entry["revision"]!.GetValue<int>()) throw new InvalidDataException("테마 리비전 오류");
            document = JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{entry["key"]}-{revision}.json")));
        }
        finally { gate.Release(); }
        await validate(document);
        var filename = ExportFilename(document["manifest"]?["name"]?.GetValue<string>() ?? "CoSkin", "theme", "coskin");
        var selected = await Task.Run(() => picker(filename));
        if (selected is null) return new JsonObject { ["canceled"] = true };
        var destination = Path.GetFullPath(selected);
        if (!Path.IsPathFullyQualified(selected) || !string.Equals(Path.GetExtension(destination), ".coskin", StringComparison.OrdinalIgnoreCase) ||
            destination.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
            !Directory.Exists(Path.GetDirectoryName(destination)))
            throw new InvalidDataException("테마 내보내기 저장 위치를 확인해 주세요.");
        void CheckDestination()
        {
            for (var path = destination; path is not null; path = Path.GetDirectoryName(path))
                if ((Directory.Exists(path) || File.Exists(path)) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
                    throw new InvalidDataException("테마 저장 경로에 파일 연결을 사용할 수 없습니다.");
        }
        CheckDestination();
        // Streamed into a temporary file beside the destination; a corrupted asset or any
        // other failure deletes it and leaves the destination untouched.
        var temporary = Path.Combine(Path.GetDirectoryName(destination)!, ".coskin-export-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            await Task.Run(() =>
            {
                using var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1024 * 1024);
                WritePackage(document, output, limited: true);
            });
            CheckDestination();
            File.Move(temporary, destination, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
        return new JsonObject { ["saved"] = true, ["path"] = destination };
    }
    internal static JsonObject UpdateDocument(UpdateResult value) => new() { ["status"] = value.State.ToString().ToLowerInvariant(), ["version"] = value.Update?.Version.ToString() };
    internal async Task<JsonObject> TrayState()
    {
        await gate.WaitAsync();
        try
        {
            var state = State();
            return new JsonObject { ["themes"] = state["themes"]!.DeepClone(), ["bindings"] = state["bindings"]!.DeepClone(), ["enabled"] = state["enabled"]!.DeepClone() };
        }
        finally { gate.Release(); }
    }
    private JsonObject Summary(JsonObject state)
    {
        var result = (JsonObject)state.DeepClone();
        var documents = new JsonObject();
        foreach (var b in state["bindings"]!.AsObject())
        {
            var e = state["themes"]![b.Value!["id"]!.GetValue<string>()]!.AsObject();
            documents[b.Key] = JsonContract.Read(File.ReadAllBytes(RevisionPath($"revision-{e["key"]}-{b.Value["revision"]}.json")));
        }
        result["documents"] = documents;
        result["runtimeSettingsAvailable"] = true;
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
    // Applying or saving a theme re-checked every asset by reading and hashing
    // all of it (hundreds of MB). A content-addressed file that was fully verified
    // for the same file extension needs no second read while it is provably the
    // same file: same path, and the same FileStamp (volume, file ID, length, write
    // and change times). A restore, replacement, rename-over or storage move gives
    // another path or stamp; a volume without file IDs is always read again.
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, ValidatedAsset> validatedAssets = new(StringComparer.OrdinalIgnoreCase);
    private sealed record ValidatedAsset(FileStamp Stamp, string Hash, string Mime);
    /// <param name="limited">Takes a heavy-work slot for each asset read in full. Only for
    /// callers outside the library lock (see <see cref="MediaLimits.EnterHeavyWork"/>).</param>
    private void ValidateStoredAssets(JsonObject document, bool limited = false)
    {
        var assets = document["assets"]?.AsObject() ?? throw new InvalidDataException("자산 목록이 필요합니다.");
        long totalBytes = 0;
        foreach (var asset in assets)
        {
            var hash = asset.Value?.GetValue<string>() ?? throw new InvalidDataException("자산 해시가 필요합니다.");
            var path = AssetPath(hash);
            var cacheKey = Path.GetFullPath(path) + "|" + Path.GetExtension(asset.Key).ToLowerInvariant();
            if (ValidatedUnchanged(path, hash, cacheKey) is { } known)
            {
                totalBytes += known.Stamp.Length;
                if (totalBytes > Package.MaxExpanded)
                    throw new InvalidDataException("테마 자산의 총 용량 제한을 초과했습니다.");
                continue;
            }
            using var slot = limited ? MediaLimits.EnterHeavyWorkSync() : null;
            using var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan);
            if (source.Length > MediaLimits.VideoBytes)
                throw new InvalidDataException("미디어 파일 크기 제한을 초과했습니다.");
            var stamp = FileStamp.Of(source);
            var bytes = new byte[source.Length];
            source.ReadExactly(bytes);
            if (Package.Hash(bytes) != hash)
                throw new InvalidDataException("내부 자산이 손상되었습니다.");
            var mime = ImageProbe.Mime(bytes);
            totalBytes += bytes.Length;
            if (bytes.LongLength > MediaLimits.Bytes(mime) || totalBytes > Package.MaxExpanded)
                throw new InvalidDataException("테마 자산의 총 용량 제한을 초과했습니다.");
            ImageProbe.Validate(asset.Key, bytes);
            // Only remember the read if nothing wrote the file while it was being read.
            if (stamp is not null && stamp == FileStamp.Of(source))
                validatedAssets[cacheKey] = new(stamp, hash, mime);
        }
    }
    private ValidatedAsset? ValidatedUnchanged(string path, string hash, string cacheKey)
    {
        if (!validatedAssets.TryGetValue(cacheKey, out var known)) return null;
        try
        {
            if (known.Hash == hash && FileStamp.Of(path) == known.Stamp && known.Stamp.Length <= MediaLimits.Bytes(known.Mime))
                return known;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException) { }
        validatedAssets.TryRemove(cacheKey, out _);
        return null;
    }
    private string StoreAsset(byte[] bytes) => StoreAsset(new MemoryStream(bytes, writable: false), bytes.LongLength, Package.Hash(bytes), verify: false);
    // Copies a content-addressed asset into the store through a temporary file. With verify,
    // the copied bytes must match the expected length and SHA-256 (an extracted import entry).
    private string StoreAsset(Stream source, long length, string hash, bool verify = true)
    {
        var directory = assetStorage.CurrentPath;
        Directory.CreateDirectory(directory);
        var destination = AssetPath(hash);
        if (File.Exists(destination))
        {
            using var existing = new FileStream(destination, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (existing.Length != length || Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(existing)).ToLowerInvariant() != hash)
                throw new InvalidDataException("같은 자산 주소의 기존 파일이 손상되었습니다. 원본을 보존했습니다.");
            existing.Dispose();
            // A reused asset counts as new for cleanup's grace period: the edit
            // that uploaded it again may not be saved yet.
            try { File.SetLastWriteTimeUtc(destination, DateTime.UtcNow); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { DiagnosticLog.Record("asset-touch", error); }
        }
        if (!File.Exists(destination))
        {
            var temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1024 * 1024))
                {
                    source.Position = 0;
                    using var digest = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);
                    var buffer = new byte[256 * 1024];
                    long count = 0;
                    int n;
                    while ((n = source.Read(buffer)) > 0)
                    {
                        if ((count += n) > length)
                            throw new InvalidDataException("가져온 자산이 손상되었습니다.");
                        if (verify) digest.AppendData(buffer, 0, n);
                        output.Write(buffer, 0, n);
                    }
                    if (count != length || (verify && Convert.ToHexString(digest.GetHashAndReset()).ToLowerInvariant() != hash))
                        throw new InvalidDataException("가져온 자산이 손상되었습니다.");
                    output.Flush(flushToDisk: true);
                }
                File.Move(temporary, destination, false);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }
        return hash;
    }
}





