using CoSkin;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

internal static class DraftLifecycleTests
{
    internal static async Task Run(Action<bool, string> check, Action<Action, string> reject, string scratch)
    {
        var root = Path.Combine(scratch, "draft-lifecycle");
        Directory.CreateDirectory(root);
        const string a = "abababababababababababababababab";
        const string b = "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
        const string theme = "local.draft-fixture";
        var drafts = new DraftStore(root);
        var opened = drafts.Open(a, theme, 1);
        var id = opened["draftId"]!.GetValue<string>();
        JsonObject Request(long generation, string name = "first") => new() {
            ["draftId"] = id, ["generation"] = generation,
            ["document"] = new JsonObject { ["manifest"] = new JsonObject { ["id"] = theme, ["name"] = name } },
            ["editor"] = new JsonObject { ["profile"] = "default" }
        };
        drafts.Write(a, Request(1));
        drafts.Write(a, Request(1));
        check(drafts.List()["drafts"]!.AsArray().Single()!["active"]!.GetValue<bool>(), "동일 초안 저장 재시도는 중복 파일 없이 활성 상태 보존");
        reject(() => drafts.Write(a, Request(1, "changed")), "같은 초안 세대에 다른 내용 저장 거절");
        reject(() => drafts.Clear(b, id, 1), "다른 창의 초안 삭제 거절");
        drafts.Detach(a);
        check(!drafts.List()["drafts"]!.AsArray().Single()!["active"]!.GetValue<bool>(), "창 종료 후 저장된 초안은 복구 가능 상태 유지");
        reject(() => drafts.Write(a, Request(2, "late")), "종료된 창의 늦은 쓰기가 복구 초안을 덮어쓰지 않음");
        reject(() => drafts.Clear(a, id, 1), "종료된 창의 늦은 삭제가 복구 초안을 지우지 않음");
        var resumed = new DraftStore(root);
        var restored = resumed.Open(b, theme, 1, id);
        check(restored["document"]?["manifest"]?["name"]?.GetValue<string>() == "first", "호스트 재실행 후 마지막 확정 초안 복구");
        resumed.Write(b, Request(2, "resumed"));
        reject(() => resumed.Clear(b, id, 1), "오래된 삭제 요청은 최신 초안을 보존");
        resumed.Clear(b, id, 2);
        check(resumed.List()["drafts"]!.AsArray().Count == 0, "저장 완료한 초안만 정확한 세대로 제거");
        var mediaPath = Path.Combine(root, "sample.gif");
        var bytes = Convert.FromBase64String("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7");
        File.WriteAllBytes(mediaPath, bytes);
        var hash = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var cache = new VerifiedAssetCache();
        var first = await cache.Read(mediaPath, hash);
        var second = await cache.Read(mediaPath, hash);
        check(!first.CacheHit && second.CacheHit && cache.Verifications == 1, "같은 파일의 자산 검증 결과만 재사용");
        var stamp = File.GetLastWriteTimeUtc(mediaPath);
        bytes[^1] ^= 1;
        File.WriteAllBytes(mediaPath, bytes);
        File.SetLastWriteTimeUtc(mediaPath, stamp);
        var rejected = false;
        try { await cache.Read(mediaPath, hash); } catch (InvalidDataException) { rejected = true; }
        check(rejected, "크기와 수정 시각이 같아도 변경된 파일은 다시 검증하여 손상 거절");
    }
}
