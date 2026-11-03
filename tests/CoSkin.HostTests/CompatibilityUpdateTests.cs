using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using CoSkin;

internal static class CompatibilityUpdateTests
{
    internal static async Task Run(Action<bool, string> check, Action<Action, string> reject, string scratch)
    {
        using var publisher = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var key = publisher.ExportSubjectPublicKeyInfo();
        JsonObject Patch(string id = "automatic-test") => JsonNode.Parse("""
            {"format":"coskin.app-compatibility","formatVersion":1,"id":"automatic-test","appId":"openai.codex.desktop","minAppVersion":"26.1013","maxAppVersion":"26.1013.65535.65535","surfaceFixes":[{"locator":{"classToken":"native-separator"},"clear":["border","shadow"]}]}
            """)!.AsObject().Also(d => d["id"] = id);
        byte[] Sign(long revision, JsonObject? policy = null, string minimum = "0.1.20")
        {
            var payload = Encoding.UTF8.GetBytes(new JsonObject { ["formatVersion"] = 1, ["patches"] = new JsonArray(policy ?? Patch()) }.ToJsonString());
            var hash = Convert.ToHexString(SHA256.HashData(payload)).ToLowerInvariant();
            var signature = publisher.SignData(Encoding.UTF8.GetBytes(CompatibilityUpdateContract.Canonical(revision, minimum, payload.Length, hash)), HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
            return Encoding.UTF8.GetBytes(new JsonObject { ["formatVersion"] = 1, ["revision"] = revision, ["minimumEngineVersion"] = minimum,
                ["bytes"] = payload.Length, ["sha256"] = hash, ["payload"] = Convert.ToBase64String(payload), ["signature"] = Convert.ToBase64String(signature) }.ToJsonString());
        }
        var signed = Sign(1);
        var verified = CompatibilityUpdateContract.Verify(signed, key);
        check(verified.Select("26.1013.40934")?["id"]?.GetValue<string>() == "automatic-test" && verified.Select("26.1014.1") is null,
            "서명된 화면 수정은 해당 실제 앱 버전에만 선택");
        foreach (var mutate in new Action<JsonObject>[] {
            d => d["revision"] = 2, d => d["minimumEngineVersion"] = "0.1.19", d => d["bytes"] = 1,
            d => d["sha256"] = new string('0',64), d => d["signature"] = Convert.ToBase64String(new byte[64]), d => d["script"] = "alert(1)"
        }) {
            var invalid = JsonNode.Parse(signed)!.AsObject(); mutate(invalid);
            reject(() => CompatibilityUpdateContract.Verify(Encoding.UTF8.GetBytes(invalid.ToJsonString()), key), "변조되거나 실행 코드가 섞인 화면 수정 거절");
        }
        var invalidPatch = Patch(); invalidPatch["surfaceFixes"]![0]!["clear"] = new JsonArray("display");
        reject(() => CompatibilityUpdateContract.Verify(Sign(2, invalidPatch), key), "서명된 데이터도 지원하지 않는 스타일 기능 거절");
        reject(() => CompatibilityUpdateContract.Verify(new byte[CompatibilityUpdateContract.MaximumEnvelopeBytes+1], key), "화면 수정 안내 파일 크기 제한");

        var now = DateTimeOffset.UtcNow;
        JsonObject? active = null;
        var applied = 0;
        var root = Path.Combine(scratch, "compatibility-auto");
        var feed = new Feed { Document = signed };
        Task<JsonObject> Apply(JsonObject policy, CancellationToken token) { token.ThrowIfCancellationRequested(); active = (JsonObject)policy.DeepClone(); applied++; return Task.FromResult(new JsonObject { ["ok"] = true }); }
        var service = new CompatibilityUpdateService(root, feed, key, StableVersion.Parse("0.1.20"), () => active, Apply, () => now);
        check(await service.Check(() => false, "26.1013.40934", () => Task.FromResult(false), default) == "disabled" && feed.Checks == 0,
            "화면 수정 자동 수신 opt-out은 네트워크 없음");
        var untrusted = new CompatibilityUpdateService(root, feed, null, StableVersion.Parse("0.1.20"), () => active, Apply);
        check(await untrusted.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "unavailable" && feed.Checks == 0,
            "게시자 신뢰키가 없으면 자동 수정 다운로드 없음");
        check(await service.Check(() => true, "unknown", () => Task.FromResult(false), default) == "waiting" && feed.Checks == 0,
            "앱 버전 확인 전에는 자동 수정 대기");
        check(await service.Check(() => true, "26.1013.40934", () => Task.FromResult(true), default) == "deferred" && applied == 0 && feed.Checks == 1,
            "테마 편집 중에는 서명 검증까지만 하고 적용 보류");
        check(await service.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "applied" && applied == 1 && feed.Checks == 1,
            "편집 종료 후 재시작·재다운로드 없이 자동 적용");
        active = null;
        check(await service.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "current" && applied == 1,
            "같은 배포 번호는 수동 되돌리기를 다시 덮어쓰지 않음");
        now = now.AddMinutes(6); feed.Document = Sign(2, Patch("second"));
        check(await service.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "applied" && applied == 2 && feed.LastETag == "\"compatibility-fixture\"",
            "독립 새 배포는 ETag 확인 후 실행 중 적용");
        feed.Document = null;
        var resumed = new CompatibilityUpdateService(root, feed, key, StableVersion.Parse("0.1.20"), () => active, Apply, () => now);
        check(await resumed.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "current" && applied == 2,
            "재실행 후 검증 캐시·적용 기록으로 중복 적용 방지");
        now = now.AddMinutes(6); feed.Document = Sign(1);
        try { await resumed.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default); check(false,"이전 배포 거절"); }
        catch (InvalidDataException) { check(active?["id"]?.GetValue<string>() == "second", "오래된 서명 배포가 현재 화면 정책을 되돌리지 않음"); }
        var checks = feed.Checks;
        check(await resumed.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "retry-pending" && feed.Checks == checks,
            "실패한 수신은 지수 대기로 네트워크 반복 방지");
        now = now.AddMinutes(16); feed.Document = Sign(3, Patch("future"), "9.0.0");
        check(await resumed.Check(() => true, "26.1013.40934", () => Task.FromResult(false), default) == "core-update-required" && applied == 2,
            "새 코어가 필요한 규칙은 구형 코어에서 실행하지 않음");
        var rejectedFeed = new Feed { Document = Sign(4) }; var attempts = 0;
        var rejected = new CompatibilityUpdateService(Path.Combine(scratch,"compatibility-rejected"),rejectedFeed,key,StableVersion.Parse("0.1.20"),()=>null,
            (_,_)=>{ attempts++; return Task.FromResult(new JsonObject { ["ok"] = false }); });
        await rejected.Check(()=>true,"26.1013.40934",()=>Task.FromResult(false),default);
        check(await rejected.Check(()=>true,"26.1013.40934",()=>Task.FromResult(false),default)=="rejected"&&attempts==1,
            "출력 실패로 복원한 배포는 같은 규칙을 무한 재적용하지 않음");
        var settings = new RuntimePreferenceStore(Path.Combine(scratch,"compatibility-preferences"));
        check(settings.Read().AutomaticCompatibilityUpdates && !settings.Read().AutomaticUpdates,"화면 자동 수정은 기능·코어 자동 업데이트와 독립 기본값");
        settings.Write(settings.Read() with { AutomaticCompatibilityUpdates = false });
        check(!settings.Read().AutomaticCompatibilityUpdates,"화면 자동 수정 opt-out 저장·재읽기");
        var transientFeed = new Feed { Document = Sign(5) }; var deliveryAttempts = 0;
        var transient = new CompatibilityUpdateService(Path.Combine(scratch,"compatibility-transient"),transientFeed,key,StableVersion.Parse("0.1.20"),()=>null,
            (_,_)=>Task.FromResult(++deliveryAttempts == 1 ? new JsonObject { ["ok"] = false, ["retryable"] = true } : new JsonObject { ["ok"] = true }),()=>now);
        try { await transient.Check(()=>true,"26.1013.40934",()=>Task.FromResult(false),default); check(false,"전송 장애 주입"); }
        catch (IOException) { check(deliveryAttempts==1,"일시 전송 실패는 배포 영구 거절로 기록하지 않음"); }
        now=now.AddMinutes(1);
        check(await transient.Check(()=>true,"26.1013.40934",()=>Task.FromResult(false),default)=="applied"&&deliveryAttempts==2,
            "같은 서명 배포도 일시 전송 실패 후 자동 재적용");
        var cachedFeed = new Feed { Document=Sign(6) }; var cachedCalls=0;
        var cacheRoot=Path.Combine(scratch,"compatibility-offline");
        var cacheWriter=new CompatibilityUpdateService(cacheRoot,cachedFeed,key,StableVersion.Parse("0.1.20"),()=>null,(_,_)=>{cachedCalls++;return Task.FromResult(new JsonObject{["ok"]=true});},()=>now);
        await cacheWriter.Check(()=>true,"26.1013.40934",()=>Task.FromResult(true),default);
        cachedFeed.Failure=new IOException("offline");
        var cacheReader=new CompatibilityUpdateService(cacheRoot,cachedFeed,key,StableVersion.Parse("0.1.20"),()=>null,(_,_)=>{cachedCalls++;return Task.FromResult(new JsonObject{["ok"]=true});},()=>now);
        check(await cacheReader.Check(()=>true,"26.1013.40934",()=>Task.FromResult(false),default)=="applied"&&cachedCalls==1,
            "오프라인이어도 이전에 검증한 대기 규칙은 편집 종료 후 재시작 없이 적용");
    }
    private sealed class Feed : ICompatibilityUpdateFeed
    {
        internal byte[]? Document; internal int Checks; internal string? LastETag; internal Exception? Failure;
        public Task<UpdateFeedResult> Check(string? etag, CancellationToken cancellationToken)
        { cancellationToken.ThrowIfCancellationRequested(); Checks++; LastETag=etag; return Failure is null ? Task.FromResult(new UpdateFeedResult(Document?.ToArray(), "\"compatibility-fixture\"")) : Task.FromException<UpdateFeedResult>(Failure); }
    }
    private static T Also<T>(this T value, Action<T> action) { action(value); return value; }
}
