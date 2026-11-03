using CoSkin;
using System.Text;
using System.Text.Json.Nodes;

internal static class LibraryTransactionTests
{
    internal static async Task Run(Action<bool, string> check, string scratch)
    {
        var root = Path.Combine(scratch, "library-transactions");
        Directory.CreateDirectory(root);
        var path = Path.Combine(root, "library.json");
        AtomicFile.Write(path, Encoding.UTF8.GetBytes("{\"generation\":1}"));
        using (var oldReader = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
        {
            AtomicFile.Write(path, Encoding.UTF8.GetBytes("{\"generation\":2}"));
            using var reader = new StreamReader(oldReader);
            check(reader.ReadToEnd().Contains(":1") && JsonContract.Read(AtomicFile.Read(path, 4096))["generation"]!.GetValue<int>() == 2,
                "열린 목록 읽기는 원자 교체를 막지 않고 이전 문서 전체를 보존");
        }
        File.Delete(path);
        using var library = new Library(root);
        var manifest = JsonContract.Read(File.ReadAllBytes("docs/examples/manifest.json"));
        var theme = JsonContract.Read(File.ReadAllBytes("docs/examples/theme.json"));
        var bytes = Package.Export(manifest, theme, new Dictionary<string, byte[]> { ["assets/search.png"] = File.ReadAllBytes("docs/examples/assets/search.png") });
        Task<JsonNode> Request(JsonObject request, Func<JsonObject, JsonObject, Task>? plan = null) =>
            library.Handle(request, _ => Task.CompletedTask, (_, _) => Task.CompletedTask, plan);
        await Request(new JsonObject { ["op"] = "import", ["data"] = Convert.ToBase64String(bytes) });
        var id = manifest["id"]!.GetValue<string>();
        var applied = 0;
        JsonObject? rendered = null;
        var failed = false;
        using (var blocker = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            try
            {
                await Request(new JsonObject { ["op"] = "delete", ["id"] = id }, (next, _) => { applied++; rendered = next; return Task.CompletedTask; });
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { failed = true; }
        var persisted = await Request(new JsonObject { ["op"] = "list" });
        check(failed && applied == 2 && rendered?["themes"]?[id] is not null && persisted["themes"]?[id] is not null,
            "삭제의 디스크 저장 실패는 화면과 저장소를 모두 이전 테마로 복구");
        check(!Directory.EnumerateFiles(root, "*.tmp").Any(), "실패한 원자 저장은 자체 임시파일을 남기지 않음");
        library.StateChanged += _ => throw new InvalidOperationException("notification fixture");
        var result = await Request(new JsonObject { ["op"] = "disable" });
        check(result["enabled"]?.GetValue<bool>() == false && (await Request(new JsonObject { ["op"] = "list" }))["enabled"]?.GetValue<bool>() == false,
            "저장 후 알림 실패는 확정된 저장을 실패나 롤백으로 보고하지 않음");
        const string ownerA = "abababababababababababababababab";
        const string ownerB = "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
        var a = await Request(new JsonObject { ["op"] = "export", ["id"] = id, ["chunked"] = true, ["requestId"] = ownerA + ":1" });
        var b = await Request(new JsonObject { ["op"] = "export", ["id"] = id, ["chunked"] = true, ["requestId"] = ownerB + ":1" });
        await Request(new JsonObject { ["op"] = "transfer-cancel-owner", ["requestId"] = ownerA + ":2" });
        var canceled = false;
        try { await Request(new JsonObject { ["op"] = "transfer-read", ["token"] = a["token"]!.GetValue<string>(), ["offset"] = 0L }); }
        catch (InvalidDataException) { canceled = true; }
        var remaining = await Request(new JsonObject { ["op"] = "transfer-read", ["token"] = b["token"]!.GetValue<string>(), ["offset"] = 0L });
        check(canceled && Convert.FromBase64String(remaining["data"]!.GetValue<string>()).SequenceEqual(bytes),
            "창 종료는 그 창의 내보내기만 해제하고 다른 창의 패키지 전송을 보존");
    }
}
