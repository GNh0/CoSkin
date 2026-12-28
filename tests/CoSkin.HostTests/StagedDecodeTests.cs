using System.Text.Json.Nodes;
using CoSkin;

internal static class StagedDecodeTests
{
    internal static async Task Run(Action<bool, string> check, Action<Action, string> reject, string scratch, byte[] large, byte[] package)
    {
        var dir = Path.Combine(scratch, "staged-decode");
        using var library = new Library(dir);
        var expected = Package.Hash(large);
        var opened = 0;
        var released = 0;
        string? lastPath = null;
        library.OpenAssetMedia = (path, mime, length, hash) =>
        {
            opened++;
            check(mime == "image/png" && Path.GetDirectoryName(path) == library.TransferFolder, "decode uses the original staging folder");
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            check(stream.Length == length && Package.Hash(stream) == hash, "a second reader sees the verified file");
            if (OperatingSystem.IsWindows())
            {
                try
                {
                    using var writer = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
                    throw new Exception("staged media open for write");
                }
                catch (IOException) { check(true, "staged media rejects other writers"); }
            }
            lastPath = path;
            return Task.FromResult(new JsonObject { ["token"] = "fixture" });
        };
        library.ReleaseAssetMedia = token =>
        {
            check(token == "fixture" && File.Exists(lastPath), "release runs before staging cleanup");
            released++;
            return Task.CompletedTask;
        };
        static Task Unexpected(JsonObject _) => throw new Exception("wrong decode route");
        Task<JsonNode> Submit(string op, byte[] data, Func<StagedEntry, string, Task> decode)
        {
            using var stream = new MemoryStream(data);
            var token = library.StageTransfer(stream, TransferStore.LargeChunkBytes);
            return library.Handle(new JsonObject { ["op"] = op, ["token"] = token }, _ => Task.CompletedTask, decode);
        }
        Task<JsonNode> Transfer(string op, string token, long offset = 0) =>
            library.Handle(new JsonObject { ["op"] = op, ["token"] = token, ["offset"] = offset }, _ => Task.CompletedTask, (_, _) => throw new Exception("nested decode"));
        foreach (var (op, data) in new[] { ("import", package), ("asset-write", large) })
        {
            try
            {
                await Submit(op, data, (item, mime) => library.DecodeStaged(item, mime, () => Task.FromResult(true),
                    _ => Task.FromException(new InvalidDataException("bad frame")), Unexpected));
                throw new Exception("failed decode accepted");
            }
            catch (InvalidDataException error) when (error.Message == "bad frame") { }
            check(opened == released && released > 0 && !File.Exists(lastPath) && !Directory.EnumerateFiles(library.TransferFolder).Any(),
                "decoder failure releases the URL, file and transfer");
            check(!Directory.Exists(Path.Combine(dir, "assets")) || !Directory.EnumerateFiles(Path.Combine(dir, "assets")).Any(),
                "decoder failure publishes no assets");
        }
        var before = opened;
        string? borrowed = null;
        foreach (var fail in new[] { true, false })
        {
            try
            {
                var stored = await Submit("asset-write", large, (item, mime) => library.DecodeStaged(item, mime, () => Task.FromResult(false),
                    Unexpected, async transfer =>
                    {
                        borrowed = transfer["token"]!.GetValue<string>();
                        check(Directory.EnumerateFiles(library.TransferFolder).Count() == 1 && transfer["length"]!.GetValue<long>() == large.Length,
                            "fallback reuses the same file");
                        var step = transfer["chunkBytes"]!.GetValue<int>();
                        for (var offset = 0; offset < large.Length; offset += step)
                        {
                            var result = await Transfer("transfer-read", borrowed, offset);
                            var bytes = Convert.FromBase64String(result["data"]!.GetValue<string>());
                            if (!bytes.AsSpan().SequenceEqual(large.AsSpan(offset, Math.Min(step, large.Length - offset))))
                                throw new Exception("wrong transfer chunk");
                        }
                        if (fail) throw new InvalidDataException("bad stream");
                        await Transfer("transfer-cancel", borrowed);
                        check(item.File.CanRead, "consumer cancellation does not close the producer file");
                    }));
                check(!fail && stored["hash"]!.GetValue<string>() == expected, "fallback commits only a successful decode");
            }
            catch (InvalidDataException error) when (fail && error.Message == "bad stream") { }
            reject(() => Transfer("transfer-read", borrowed!).GetAwaiter().GetResult(), "fallback token cannot outlive decode");
            check(opened == before && !Directory.EnumerateFiles(library.TransferFolder).Any(), "CSP refusal never opens direct media");
        }
        await Submit("import", package, (item, mime) => library.DecodeStaged(item, mime, () => Task.FromResult(true),
            _ => Task.CompletedTask, Unexpected));
        check(opened == before + 2 && opened == released && !Directory.EnumerateFiles(library.TransferFolder).Any(), "all package entries decoded and released");
        library.ReleaseAssetMedia = _ => throw new IOException("release after disconnect");
        var saved = await Submit("asset-write", large, (item, mime) => library.DecodeStaged(item, mime,
            () => Task.FromResult(true), _ => Task.CompletedTask, Unexpected));
        check(saved["hash"]!.GetValue<string>() == expected && !File.Exists(lastPath),
            "disconnect during release keeps a verified asset and closes staging");

        using var transfers = new TransferStore(scratch);
        if (OperatingSystem.IsWindows())
        {
            // An existing read-only attribute prevents DeleteOnClose, even for this process.
            var blocked = transfers.Stage(new byte[1024]);
            var path = Path.Combine(transfers.Folder, blocked);
            File.SetAttributes(path, FileAttributes.ReadOnly);
            try
            {
                using var unexpected = transfers.ConsumeStream(blocked, media: true);
                throw new Exception("reopening a read-only transfer must fail");
            }
            catch (UnauthorizedAccessException) { }
            finally { if (File.Exists(path)) File.SetAttributes(path, FileAttributes.Normal); }
            GC.Collect();
            GC.WaitForPendingFinalizers();
            check(transfers.ReservedBytes == 0, "failed stream construction releases the reservation exactly once");
        }
        var next = transfers.Stage(new byte[16384]);
        using (var lease = transfers.ConsumeStream(next, media: true))
        {
            check(transfers.ReservedBytes == lease.Length, "successful open holds the full reservation after a failed transfer");
            await lease.DisposeAsync();
        }
        check(transfers.ReservedBytes == 0, "async and sync disposal share a single release");

        using var file = transfers.CreateScratch(media: true);
        file.Write(large);
        string key = transfers.Borrow(file);
        reject(() => transfers.Consume(key), "borrowed file cannot be consumed as an upload");
        reject(() => transfers.Append(key, large.Length, new byte[]{1}), "borrowed file cannot be appended");
        reject(() => transfers.Read(key, -1), "negative offset rejected");
        transfers.Cancel(key);
        check(transfers.ReservedBytes == 0 && file.CanRead && Package.Hash(file) == expected, "borrowed file cancellation preserves ownership and budget");
    }
}
