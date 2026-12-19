namespace CoSkin;

internal sealed partial class Library
{
    // Revision files are immutable and assets content-addressed, so only the
    // revision lookup needs the lock; reading and zipping the assets does not.
    private async Task<JsonNode> HandleExport(JsonObject request, Func<JsonObject, Task> validate, string? transferOwner)
    {
        var doc = (await ReadRevision(request)).Document;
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
                throw Invalid("자산 해시 오류");
            var path = AssetPath(hash);
            var length = new FileInfo(path).Length;
            if (length > MediaLimits.VideoBytes)
                throw Invalid("미디어 파일 크기 제한을 초과했습니다.");
            return new PackageAsset(pair.Key, length, hash, () => new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan));
        }).ToArray();
        Package.ExportTo(output, document["manifest"]!.AsObject(), document["theme"]!.AsObject(), assets);
        if (output is FileStream file) file.Flush(flushToDisk: true);
        else output.Flush();
        Package.Verify(output);
        return output.Length;
    }
    private async Task<JsonNode> HandleBackgroundExport(JsonObject request, string operation, string owner)
    {
        if (operation == "background-export-list") return BackgroundExports.List(request["offset"]?.GetValue<int>() ?? 0);
        if (operation == "background-export-limit") { BackgroundExports.SetConcurrency(request["limit"]?.GetValue<int>() ?? 0); return BackgroundExports.List(0); }
        if (operation == "background-export-queue-cancel") { BackgroundExports.CancelListed(JsonContract.String(request, "jobId")); return new JsonObject { ["ok"] = true }; }
        if (operation == "background-export-retry") { BackgroundExports.Retry(owner, JsonContract.String(request, "jobId")); return new JsonObject { ["ok"] = true }; }
        if (operation == "background-export-clear") { BackgroundExports.ClearFinished(); return new JsonObject { ["ok"] = true }; }
        if (operation == "background-export-status") return BackgroundExports.Status(owner, JsonContract.String(request, "jobId"));
        if (operation == "background-export-cancel") return BackgroundExports.Cancel(owner, JsonContract.String(request, "jobId"));
        if (operation == "background-export-converter-pick")
        {
            if (PickBackgroundConverter is null) throw Invalid("변환기 선택 창을 사용할 수 없습니다.");
            var path = await Task.Run(PickBackgroundConverter);
            if (path is not null) await BackgroundExports.ConfigureConverter(path);
            return new JsonObject { ["converterAvailable"] = BackgroundExports.FindConverter() is not null };
        }
        var document = (await ReadRevision(request)).Document;
        var asset = BackgroundMediaInfo.ResolveAsset(document, request["profile"]?.GetValue<string>())
            ?? throw Invalid("이 테마 구성에는 추출할 배경이 없습니다.");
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
            throw Invalid("배경 변환에 사용할 FFmpeg를 먼저 선택해 주세요.");
        if (PickBackgroundExportPath is null) throw Invalid("배경 저장 창을 사용할 수 없습니다.");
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
        var picker = PickThemeExportPath ?? throw Invalid("테마 저장 창을 사용할 수 없습니다.");
        var document = (await ReadRevision(request)).Document;
        await validate(document);
        var filename = ExportFilename(document["manifest"]?["name"]?.GetValue<string>() ?? "CoSkin", "theme", "coskin");
        var selected = await Task.Run(() => picker(filename));
        if (selected is null) return new JsonObject { ["canceled"] = true };
        var destination = Path.GetFullPath(selected);
        if (!Path.IsPathFullyQualified(selected) || !string.Equals(Path.GetExtension(destination), ".coskin", StringComparison.OrdinalIgnoreCase) ||
            destination.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
            !Directory.Exists(Path.GetDirectoryName(destination)))
            throw Invalid("테마 내보내기 저장 위치를 확인해 주세요.");
        void CheckDestination() => AtomicFile.RejectLinks(destination, "테마 저장 경로에 파일 연결을 사용할 수 없습니다.");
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
}
