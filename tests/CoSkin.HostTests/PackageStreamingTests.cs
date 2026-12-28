using CoSkin;
using System.IO.Compression;
using System.Text.Json.Nodes;

// Streaming package export/import: byte compatibility with the in-memory ZIP, corrupted
// stored assets, and round trips through the file, transfer and import paths.
internal static class PackageStreamingTests
{
    internal static async Task Run(Action<bool, string> check, Action<Action, string> reject, string scratch)
    {
        var root = Path.Combine(scratch, "package-streaming");
        var outputRoot = Path.Combine(scratch, "package-streaming-files");
        Directory.CreateDirectory(Path.Combine(root, "assets")); Directory.CreateDirectory(outputRoot);
        var manifest = new JsonObject { ["format"] = "coskin.theme", ["formatVersion"] = 1, ["id"] = "stream.export",
            ["name"] = "Streaming", ["version"] = "1.0.0", ["entry"] = "theme.json", ["defaultProfile"] = "default" };
        var theme = new JsonObject { ["profiles"] = new JsonArray(new JsonObject { ["id"] = "default", ["name"] = "기본", ["rules"] = new JsonArray() }) };
        var small = File.ReadAllBytes(Path.Combine(Directory.GetCurrentDirectory(), "docs/examples/assets/search.png"));
        var large = LargePng(small, 12 * 1024 * 1024 + 12345);
        var assets = new Dictionary<string, byte[]> { ["assets/large.png"] = large, ["assets/search.png"] = small };

        // 1. The streamed ZIP is byte-identical to the former single-write in-memory ZIP.
        var reference = LegacyZip(manifest, theme, assets);
        var exported = Package.Export(manifest, theme, assets);
        check(exported.SequenceEqual(reference), "스트리밍 내보내기 ZIP은 기존 메모리 ZIP과 바이트 단위로 동일");
        var streamedPath = Path.Combine(outputRoot, "streamed.coskin");
        using (var file = new FileStream(streamedPath, FileMode.CreateNew, FileAccess.ReadWrite))
        {
            Package.ExportTo(file, manifest, theme, assets.Select(p => new PackageAsset(p.Key, p.Value.LongLength, Package.Hash(p.Value), () => new MemoryStream(p.Value, false))));
            Package.Verify(file);
        }
        check(File.ReadAllBytes(streamedPath).SequenceEqual(reference), "파일 스트림 대상 내보내기도 같은 바이트");
        using (var file = File.OpenRead(streamedPath))
        {
            var package = Package.Read(file);
            check(package.Files["assets/large.png"].SequenceEqual(large) && package.Hash == Package.Hash(reference),
                "스트림 가져오기 읽기는 자산 바이트와 패키지 해시를 보존");
        }

        // 2. A source whose bytes do not match its declared hash or length fails the export.
        var corrupt = (byte[])large.Clone(); corrupt[corrupt.Length / 2] ^= 0xff;
        reject(() => Package.ExportTo(new MemoryStream(), manifest, theme, new[] { new PackageAsset("assets/large.png", large.LongLength, Package.Hash(large), () => new MemoryStream(corrupt, false)) }),
            "스트리밍 중 해시가 다른 자산은 내보내기 실패");
        reject(() => Package.ExportTo(new MemoryStream(), manifest, theme, new[] { new PackageAsset("assets/large.png", large.LongLength, Package.Hash(large), () => new MemoryStream(large[..^1], false)) }),
            "스트리밍 중 길이가 짧은 자산은 내보내기 실패");
        reject(() => Package.ExportTo(new MemoryStream(), manifest, theme, new[] { new PackageAsset("theme.json", small.LongLength, Package.Hash(small), () => new MemoryStream(small, false)) }),
            "자산 경로로 theme.json 덮어쓰기 거절");
        var tampered = File.ReadAllBytes(streamedPath);
        var at = IndexOf(tampered, large.AsSpan(1_000_000, 64));
        tampered[at] ^= 0xff;
        reject(() => Package.Verify(new MemoryStream(tampered)), "저장 후 검증은 변조된 패키지 항목 거절");

        // 3. Library file export: streams the stored asset, matches the in-memory bytes.
        var largeHash = Package.Hash(large);
        var largePath = Path.Combine(root, "assets", largeHash + ".bin");
        File.WriteAllBytes(largePath, large);
        File.WriteAllBytes(Path.Combine(root, "assets", Package.Hash(small) + ".bin"), small);
        var document = new JsonObject { ["manifest"] = manifest.DeepClone(), ["theme"] = theme.DeepClone(),
            ["assets"] = new JsonObject { ["assets/large.png"] = largeHash, ["assets/search.png"] = Package.Hash(small) } };
        File.WriteAllText(Path.Combine(root, "revision-stream-1.json"), document.ToJsonString());
        File.WriteAllText(Path.Combine(root, "library.json"), """{"themes":{"stream.export":{"key":"stream","revision":1}},"bindings":{},"enabled":false}""");
        using var library = new Library(root);
        Task<JsonNode> Request(JsonObject request) => library.Handle(request, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);
        var destination = Path.Combine(outputRoot, "library.coskin");
        library.PickThemeExportPath = _ => destination;
        var saved = await Request(new JsonObject { ["op"] = "theme-export-save", ["id"] = "stream.export", ["revision"] = 1 });
        check(saved["saved"]!.GetValue<bool>() && File.ReadAllBytes(destination).SequenceEqual(reference),
            "라이브러리 파일 내보내기는 저장 자산을 스트리밍해 같은 패키지를 기록");

        // 4. Renderer export: chunked transfer and inline base64 carry the same package.
        var staged = await Request(new JsonObject { ["op"] = "export", ["id"] = "stream.export", ["revision"] = 1, ["chunked"] = true, ["largeChunks"] = true });
        var length = staged["length"]!.GetValue<long>();
        var downloaded = new MemoryStream();
        for (long offset = 0; offset < length;)
        {
            var chunk = Convert.FromBase64String((await Request(new JsonObject { ["op"] = "transfer-read", ["token"] = staged["token"]!.DeepClone(), ["offset"] = offset }))["data"]!.GetValue<string>());
            downloaded.Write(chunk); offset += chunk.Length;
        }
        await Request(new JsonObject { ["op"] = "transfer-cancel", ["token"] = staged["token"]!.DeepClone() });
        check(downloaded.ToArray().SequenceEqual(reference) && staged["chunkBytes"]!.GetValue<int>() == TransferStore.LargeChunkBytes,
            "렌더러 조각 내보내기는 전송 파일에 직접 쓴 같은 패키지");
        var inline = await Request(new JsonObject { ["op"] = "export", ["id"] = "stream.export", ["revision"] = 1 });
        check(Convert.FromBase64String(inline["data"]!.GetValue<string>()).SequenceEqual(reference), "렌더러 base64 내보내기도 같은 패키지");

        // 5. A corrupted stored asset with the same length and timestamp is caught (the
        // validation cache compares file identity, and the streaming hash checks again):
        // no file, no temp, old destination kept.
        var written = File.GetLastWriteTimeUtc(largePath);
        var stored = File.ReadAllBytes(largePath); stored[stored.Length - 100] ^= 0x5a;
        File.WriteAllBytes(largePath, stored);
        File.SetLastWriteTimeUtc(largePath, written);
        var before = File.ReadAllBytes(destination);
        foreach (var target in new[] { destination, Path.Combine(outputRoot, "fresh.coskin") })
        {
            library.PickThemeExportPath = _ => target;
            var existed = File.Exists(target);
            try { await Request(new JsonObject { ["op"] = "theme-export-save", ["id"] = "stream.export", ["revision"] = 1 }); throw new Exception("손상 자산 내보내기 승인"); }
            catch (InvalidDataException error)
            {
                // The rewrite changed the file's change time, so the validation cache no longer
                // trusts it and the stored-asset check reports it before any byte is written.
                check(error.Message == "내부 자산이 손상되었습니다." &&
                    (existed ? File.ReadAllBytes(target).SequenceEqual(before) : !File.Exists(target)) &&
                    Directory.GetFiles(outputRoot, ".coskin-export-*").Length == 0,
                    existed ? "손상 자산 내보내기 실패는 기존 대상 파일을 보존하고 임시 파일을 남기지 않음" : "손상 자산 내보내기 실패는 대상·임시 파일을 만들지 않음");
            }
        }
        try { await Request(new JsonObject { ["op"] = "export", ["id"] = "stream.export", ["revision"] = 1, ["chunked"] = true }); throw new Exception("손상 자산 전송 승인"); }
        catch (InvalidDataException) { check(true, "손상 자산은 렌더러 조각 내보내기도 실패"); }
        File.WriteAllBytes(largePath, large);

        // 6. Import from a staged file stream: no whole-package array, same package hash.
        var importRoot = Path.Combine(scratch, "package-streaming-import");
        using (var importer = new Library(importRoot))
        {
            Task<JsonNode> Import(string token) => importer.Handle(new JsonObject { ["op"] = "import", ["token"] = token }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);
            string token;
            using (var source = ImportFile.Open(destination)) token = importer.StageTransfer(source);
            var summary = await Import(token);
            check(summary["themes"]?["stream.export"]?["packageHash"]?.GetValue<string>() == Package.Hash(reference) &&
                File.ReadAllBytes(Path.Combine(importRoot, "assets", largeHash + ".bin")).SequenceEqual(large),
                "파일 스트림 가져오기는 패키지 해시·대형 자산을 보존");
            try { await Import(token); throw new Exception("소비된 가져오기 전송 재사용"); }
            catch (InvalidDataException) { check(true, "스트림으로 소비한 가져오기 전송은 재사용 불가"); }
            using (var source = ImportFile.Open(destination)) token = importer.StageTransfer(source);
            check((await Import(token))["duplicate"]?.GetValue<bool>() == true, "같은 패키지를 다시 가져오면 스트림 해시로 중복 인식");
            check(MediaLimits.HeavyWorkAvailable == MediaLimits.HeavyWorkSlots, "가져오기가 끝나면 대용량 작업 슬롯을 모두 반환");
            check(TransferFolderFiles(importer).Length == 0, "가져오기 추출 임시 파일은 완료 후 모두 삭제");

            // A package whose entry is corrupted after its manifest was written is refused while
            // extracting, before any asset reaches the store, and leaves no scratch file.
            var broken = File.ReadAllBytes(destination);
            broken[IndexOf(broken, large.AsSpan(2_000_000, 64))] ^= 0xff;
            var brokenPath = Path.Combine(outputRoot, "broken.coskin");
            File.WriteAllBytes(brokenPath, broken);
            using (var brokenRoot = new Library(Path.Combine(scratch, "package-streaming-broken")))
            {
                using (var source = ImportFile.Open(brokenPath)) token = brokenRoot.StageTransfer(source);
                try { await brokenRoot.Handle(new JsonObject { ["op"] = "import", ["token"] = token }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask); throw new Exception("손상 패키지 가져오기 승인"); }
                catch (InvalidDataException)
                {
                    check(!Directory.Exists(Path.Combine(scratch, "package-streaming-broken", "assets")) || Directory.GetFiles(Path.Combine(scratch, "package-streaming-broken", "assets")).Length == 0,
                        "추출 중 해시가 다른 항목은 자산을 저장하기 전에 거절");
                }
                check(TransferFolderFiles(brokenRoot).Length == 0 && MediaLimits.HeavyWorkAvailable == MediaLimits.HeavyWorkSlots,
                    "거절한 가져오기도 추출 임시 파일과 작업 슬롯을 남기지 않음");
            }
        }

        await StagedDecodeTests.Run(check, reject, scratch, large, reference);

        // 7. Transfer budget: a consumed stream keeps its reservation until it is closed, and
        // written output is reserved ahead of the bytes, failing before it passes the budget.
        using (var transfers = new TransferStore(scratch))
        {
            var token = transfers.Stage(new byte[4096]);
            var consumed = transfers.ConsumeStream(token);
            check(transfers.ReservedBytes == 4096, "소비 중인 전송 스트림은 닫힐 때까지 예산을 유지");
            await consumed.DisposeAsync();
            check(transfers.ReservedBytes == 0, "소비한 전송 스트림을 닫으면 예산 반환");
            // Two held uploads leave 32 MiB of the 1536 MiB budget (their files stay empty).
            const long free = 32L * 1024 * 1024;
            var heldA = transfers.Begin(ProtocolLimits.TransferBytes);
            var heldB = transfers.Begin(1536L * 1024 * 1024 - ProtocolLimits.TransferBytes - free);
            var accepted = 0L;
            try
            {
                transfers.StageWritten(output =>
                {
                    var block = new byte[1024 * 1024];
                    while (true) { output.Write(block); accepted += block.Length; }
                });
                throw new Exception("예산 초과 출력 승인");
            }
            catch (InvalidDataException)
            {
                check(accepted == free && transfers.ReservedBytes == 1536L * 1024 * 1024 - free,
                    "출력 전송은 기록 전에 예산을 확보하고 한도에서 멈춘 뒤 예약을 되돌림");
            }
            transfers.Cancel(heldA);
            transfers.Cancel(heldB);
            var exact = transfers.StageWritten(output => output.Write(new byte[12345]));
            check(transfers.ReservedBytes == 12345 && transfers.Read(exact, 0).Length == 12345, "완료한 출력 전송은 실제 길이만 예약");
            transfers.Cancel(exact);
            check(transfers.ReservedBytes == 0, "취소한 출력 전송은 예약을 모두 반환");
        }
        using (var transfers = new TransferStore(scratch))
        {
            var token = transfers.Stage(new byte[] { 1, 2, 3 });
            string consumedPath;
            using (var consumed = transfers.ConsumeStream(token))
            {
                consumedPath = consumed.Name;
                check(consumed.Length == 3 && consumed.ReadByte() == 1, "전송 스트림 소비는 완료된 파일을 그대로 제공");
            }
            check(!File.Exists(consumedPath), "소비한 전송 스트림을 닫으면 임시 파일 삭제");
            reject(() => transfers.StageWritten(_ => { }), "빈 출력 전송 준비 거절");
            check(Directory.GetFiles(Path.GetDirectoryName(consumedPath)!).Length == 0, "거절한 출력 전송은 임시 파일을 남기지 않음");
        }
    }

    // The former Package.Export body: one Write per entry into a MemoryStream ZIP.
    private static byte[] LegacyZip(JsonObject manifest, JsonObject theme, Dictionary<string, byte[]> assets)
    {
        var files = new SortedDictionary<string, byte[]>(StringComparer.Ordinal) { ["theme.json"] = System.Text.Encoding.UTF8.GetBytes(JsonContract.Serialize(theme)) };
        foreach (var p in assets) files.Add(p.Key, p.Value);
        manifest = (JsonObject)manifest.DeepClone();
        manifest["files"] = new JsonArray(files.Select(p => (JsonNode)new JsonObject { ["path"] = p.Key, ["bytes"] = p.Value.Length, ["sha256"] = Package.Hash(p.Value) }).ToArray());
        files["manifest.json"] = System.Text.Encoding.UTF8.GetBytes(JsonContract.Serialize(manifest));
        using var output = new MemoryStream();
        using (var zip = new ZipArchive(output, ZipArchiveMode.Create, true))
            foreach (var p in files)
            {
                var e = zip.CreateEntry(p.Key, CompressionLevel.NoCompression);
                e.LastWriteTime = new DateTimeOffset(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
                using var stream = e.Open();
                stream.Write(p.Value);
            }
        return output.ToArray();
    }

    // A valid static PNG grown with an ancillary chunk, so it spans many copy buffers.
    private static byte[] LargePng(byte[] png, int padding)
    {
        var data = new byte[padding];
        new Random(7).NextBytes(data);
        var chunk = new byte[padding + 12];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(chunk, (uint)padding);
        "teSt"u8.CopyTo(chunk.AsSpan(4));
        data.CopyTo(chunk, 8);
        return [.. png.AsSpan(0, 33), .. chunk, .. png.AsSpan(33)];
    }

    private static int IndexOf(byte[] haystack, ReadOnlySpan<byte> needle) => haystack.AsSpan().IndexOf(needle);
    private static string[] TransferFolderFiles(Library library) => Directory.GetFiles(library.TransferFolder);
}
