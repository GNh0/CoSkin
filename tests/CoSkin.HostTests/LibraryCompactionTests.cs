using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using CoSkin;

internal static class LibraryCompactionTests
{
    // A GIF header so the asset reads as media.
    private static byte[] Content(char c) => Encoding.UTF8.GetBytes("GIF89a asset-" + c);
    private static string Hash(char c) => Convert.ToHexString(SHA256.HashData(Content(c))).ToLowerInvariant();

    internal static void Run(Action<bool, string> check, string scratch)
    {
        var root = Path.Combine(scratch, "compaction-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "drafts"));
        var assets = Directory.CreateDirectory(Path.Combine(root, "assets")).FullName;
        const string live = "11111111111111111111111111111111", gone = "22222222222222222222222222222222";
        void Write(string name, string json) => File.WriteAllText(Path.Combine(root, name), json, new UTF8Encoding(false));
        string Doc(char asset) => "{\"manifest\":{\"id\":\"x\"},\"theme\":{},\"assets\":{\"assets/a.png\":\"" + Hash(asset) + "\"}}";
        Write("library.json", "{\"themes\":{\"theme\":{\"key\":\"" + live + "\",\"name\":\"t\",\"revision\":4}},\"bindings\":{\"app\":{\"id\":\"theme\",\"revision\":2}},\"enabled\":true}");
        Write($"revision-{live}-1.json", Doc('1')); // an old version: kept for good
        Write($"revision-{live}-2.json", Doc('2')); // applied
        Write($"revision-{live}-3.json", Doc('3')); // base of a draft
        Write($"revision-{live}-4.json", Doc('4')); // latest
        Write($"revision-{gone}-1.json", Doc('5')); // deleted theme
        File.WriteAllText(Path.Combine(root, "drafts", Guid.NewGuid().ToString("N") + ".json"),
            "{\"id\":\"theme\",\"baseRevision\":3,\"document\":{\"assets\":{\"assets/new.png\":\"" + Hash('6') + "\"}}}");
        var now = DateTimeOffset.UtcNow;
        string AssetFile(char c) => Path.Combine(assets, Hash(c) + ".bin");
        void PutAsset(string directory, char c, int daysOld = 3)
        {
            var path = Path.Combine(directory, Hash(c) + ".bin");
            File.WriteAllBytes(path, Content(c));
            File.SetLastWriteTimeUtc(path, now.UtcDateTime.AddDays(-daysOld));
        }
        foreach (var c in "1234567") PutAsset(assets, c);
        File.SetLastWriteTimeUtc(AssetFile('7'), now.UtcDateTime); // just uploaded

        LibraryCompactionResult result;
        using (var library = new Library(root)) result = library.Compact(now).GetAwaiter().GetResult();
        bool Present(string name) => File.Exists(Path.Combine(root, name));
        bool Asset(char c) => File.Exists(AssetFile(c));
        check(result.Revisions == 1 && !Present($"revision-{gone}-1.json"), "정리: 삭제된 테마의 저장본만 옮김");
        check(Enumerable.Range(1, 4).All(n => Present($"revision-{live}-{n}.json")),
            "정리: 남아 있는 테마의 과거 저장본은 전부 그대로 보존");
        check(result.Assets == 1 && !Asset('5') && "123467".All(Asset),
            "정리: 과거 저장본·초안·방금 올린 자산은 보존하고 아무도 쓰지 않는 자산만 옮김");
        check(result.Backup is not null && File.Exists(Path.Combine(result.Backup, $"revision-{gone}-1.json")) &&
              result.AssetBackup == Path.Combine(assets, Library.AssetBackupFolder, Path.GetFileName(result.Backup)) &&
              File.Exists(Path.Combine(result.AssetBackup, Hash('5') + ".bin")),
            "정리: 옮긴 파일은 백업 폴더에 그대로 남음");
        var manifest = JsonNode.Parse(File.ReadAllText(Path.Combine(result.Backup!, Library.BackupManifest)))!;
        check(manifest["complete"]?.GetValue<bool>() == true && manifest["files"]!.AsArray().Count == 1,
            "정리: 백업 기록은 옮긴 파일만 담고 완료로 표시");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult() is { Revisions: 0, Assets: 0 }, "정리: 두 번째 실행은 아무것도 옮기지 않음");

        // Old versions stay usable through the library itself.
        using (var library = new Library(root))
        {
            var read = library.Handle(new JsonObject { ["op"] = "read", ["id"] = "theme", ["revision"] = 1 }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask).GetAwaiter().GetResult();
            check(read["assets"]?["assets/a.png"]?.GetValue<string>() == Hash('1') && Asset('1'), "정리: 가장 오래된 저장본과 그 자산을 계속 열 수 있음");
        }

        // A draft that cannot be read stops the pass before anything moves.
        Write($"revision-{gone}-2.json", Doc('8'));
        var broken = Path.Combine(root, "drafts", Guid.NewGuid().ToString("N") + ".json");
        File.WriteAllText(broken, "{not json");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().Revisions == 0 && Present($"revision-{gone}-2.json"),
                "정리: 읽을 수 없는 초안이 있으면 아무것도 옮기지 않음");
        File.Delete(broken);

        // A version that must stay but is missing stops the pass.
        var latest = Path.Combine(root, $"revision-{live}-4.json");
        File.Move(latest, latest + ".hidden");
        using (var library = new Library(root))
        {
            var skipped = library.Compact(now).GetAwaiter().GetResult();
            check(skipped.Revisions == 0 && skipped.Skipped?.StartsWith("missing=") == true && Present($"revision-{gone}-2.json"),
                "정리: 남겨야 할 저장본이 없으면 아무것도 옮기지 않음");
        }
        File.Move(latest + ".hidden", latest);

        // An asset a version names but the folder lacks stops the pass too.
        File.Move(AssetFile('4'), AssetFile('4') + ".hidden");
        using (var library = new Library(root))
        {
            var skipped = library.Compact(now).GetAwaiter().GetResult();
            check(skipped.Revisions == 0 && skipped.Skipped == "asset=" + Hash('4') && Present($"revision-{gone}-2.json"),
                "정리: 저장본이 쓰는 자산이 없으면 아무것도 옮기지 않음");
        }
        File.Move(AssetFile('4') + ".hidden", AssetFile('4'));

        // A binding to a version that does not exist means a damaged record.
        var library0 = File.ReadAllText(Path.Combine(root, "library.json"));
        Write("library.json", library0.Replace("\"revision\":2", "\"revision\":9"));
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult() is { Revisions: 0, Skipped: "binding=app" } && Present($"revision-{gone}-2.json"),
                "정리: 없는 저장본을 가리키는 적용 기록이 있으면 아무것도 옮기지 않음");
        // An empty library is treated as damaged, not as "delete everything".
        Write("library.json", "{\"themes\":{},\"bindings\":{},\"enabled\":true}");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().Revisions == 0 && Present($"revision-{live}-4.json"),
                "정리: 빈 라이브러리 기록이면 저장본을 옮기지 않음");
        Write("library.json", library0);

        // What an earlier cleanup set aside from a theme that still exists comes back,
        // an asset only when its content still matches its name.
        var parent = Path.Combine(root, Library.CompactionBackupFolder);
        var assetParent = Path.Combine(assets, Library.AssetBackupFolder);
        DirectoryInfo Legacy(string under, int days, params string[] names)
        {
            var directory = Directory.CreateDirectory(Path.Combine(under, now.ToLocalTime().AddDays(-days).ToString("yyyyMMdd-HHmmss")));
            var files = new JsonArray();
            foreach (var name in names) files.Add(new JsonObject { ["name"] = name, ["from"] = under, ["reason"] = "superseded", ["bytes"] = 1 });
            File.WriteAllText(Path.Combine(directory.FullName, Library.BackupManifest),
                new JsonObject { ["format"] = "coskin.cleanup-backup", ["formatVersion"] = 1, ["files"] = files }.ToJsonString());
            return directory;
        }
        var oldPass = Legacy(parent, 40, $"revision-{live}-1.json");
        File.Move(Path.Combine(root, $"revision-{live}-1.json"), Path.Combine(oldPass.FullName, $"revision-{live}-1.json"));
        var oldAssets = Legacy(assetParent, 40, Hash('1') + ".bin");
        File.Move(AssetFile('1'), Path.Combine(oldAssets.FullName, Hash('1') + ".bin"));
        var tampered = Legacy(assetParent, 41, Hash('2') + ".bin");
        File.Move(AssetFile('2'), Path.Combine(tampered.FullName, Hash('2') + ".bin"));
        File.WriteAllText(Path.Combine(tampered.FullName, Hash('2') + ".bin"), "not the original bytes");
        using (var library = new Library(root))
        {
            var healed = library.Compact(now).GetAwaiter().GetResult();
            check(healed.Skipped == "asset=" + Hash('2') && healed.Restored == 2 && Present($"revision-{live}-1.json") && Asset('1') && !Asset('2'),
                "정리: 예전 정리가 옮긴 저장본과 자산을 되돌리되 내용이 바뀐 자산은 되돌리지 않음");
            check(File.Exists(Path.Combine(tampered.FullName, Hash('2') + ".bin")) && Directory.Exists(oldPass.FullName),
                "정리: 검사에 실패하면 오래된 백업도 지우지 않음");
        }
        File.WriteAllBytes(Path.Combine(tampered.FullName, Hash('2') + ".bin"), Content('2'));
        using (var library = new Library(root))
        {
            var healed = library.Compact(now).GetAwaiter().GetResult();
            check(healed.Restored == 1 && healed.Skipped is null && Asset('2') && healed.Revisions == 1 && !Present($"revision-{gone}-2.json"),
                "정리: 되돌린 뒤 저장소가 온전하면 정리를 이어감");
            check(!Directory.Exists(oldPass.FullName) && !Directory.Exists(oldAssets.FullName) && !Directory.Exists(tampered.FullName),
                "정리: 되돌려서 빈 오래된 백업 폴더는 정리");
        }

        // Expired backups lose only files their record names and nothing still needs.
        var expired = Legacy(parent, 31, $"revision-{gone}-9.json");
        File.WriteAllText(Path.Combine(expired.FullName, $"revision-{gone}-9.json"), "{}");
        var mixed = Legacy(parent, 32, $"revision-{gone}-8.json");
        File.WriteAllText(Path.Combine(mixed.FullName, $"revision-{gone}-8.json"), "{}");
        File.WriteAllText(Path.Combine(mixed.FullName, "notes.txt"), "user file");
        var history = Legacy(parent, 33, $"revision-{live}-2.json");
        File.WriteAllText(Path.Combine(history.FullName, $"revision-{live}-2.json"), Doc('2'));
        var expiredAssets = Legacy(assetParent, 40, Hash('9') + ".bin", Hash('3') + ".bin");
        File.WriteAllBytes(Path.Combine(expiredAssets.FullName, Hash('9') + ".bin"), Content('9'));
        File.WriteAllBytes(Path.Combine(expiredAssets.FullName, Hash('3') + ".bin"), Content('3'));
        var recent = Legacy(parent, 3, $"revision-{gone}-7.json");
        File.WriteAllText(Path.Combine(recent.FullName, $"revision-{gone}-7.json"), "{}");
        var unmarked = Directory.CreateDirectory(Path.Combine(parent, now.ToLocalTime().AddDays(-50).ToString("yyyyMMdd-HHmmss")));
        File.WriteAllText(Path.Combine(unmarked.FullName, $"revision-{gone}-6.json"), "{}");
        var foreign = Directory.CreateDirectory(Path.Combine(parent, "keep-me"));
        using (var library = new Library(root))
        {
            var pruned = library.Compact(now).GetAwaiter().GetResult();
            check(pruned.PrunedBackups == 1 && !Directory.Exists(expired.FullName), "정리: 30일 지난 삭제 테마 백업만 삭제");
            check(Directory.Exists(mixed.FullName) && !File.Exists(Path.Combine(mixed.FullName, $"revision-{gone}-8.json")) && File.Exists(Path.Combine(mixed.FullName, "notes.txt")),
                "정리: 백업 폴더 안의 기록되지 않은 파일은 지우지 않음");
            check(File.Exists(Path.Combine(history.FullName, $"revision-{live}-2.json")), "정리: 남아 있는 테마의 저장본은 백업에서도 지우지 않음");
            check(!File.Exists(Path.Combine(expiredAssets.FullName, Hash('9') + ".bin")) && File.Exists(Path.Combine(expiredAssets.FullName, Hash('3') + ".bin")),
                "정리: 쓰이는 자산은 오래된 백업에서도 지우지 않음");
            check(Directory.Exists(recent.FullName) && Directory.Exists(unmarked.FullName) && Directory.Exists(foreign.FullName),
                "정리: 최근 백업과 기록 없는 폴더는 보존");
        }

        // A pass cut short keeps a record of what was about to move, and the next start completes it.
        var interrupted = Directory.CreateDirectory(Path.Combine(parent, now.ToLocalTime().AddMinutes(-5).ToString("yyyyMMdd-HHmmss")));
        File.WriteAllText(Path.Combine(interrupted.FullName, $"revision-{gone}-5.json"), "{}");
        File.WriteAllText(Path.Combine(interrupted.FullName, Library.BackupManifest), new JsonObject
        {
            ["format"] = "coskin.cleanup-backup", ["formatVersion"] = 1, ["complete"] = false,
            ["files"] = new JsonArray(new JsonObject { ["name"] = $"revision-{gone}-5.json" }, new JsonObject { ["name"] = $"revision-{gone}-4.json" }),
        }.ToJsonString());
        var empty = Directory.CreateDirectory(Path.Combine(parent, now.ToLocalTime().AddMinutes(-6).ToString("yyyyMMdd-HHmmss")));
        File.WriteAllText(Path.Combine(empty.FullName, Library.BackupManifest), new JsonObject
        {
            ["format"] = "coskin.cleanup-backup", ["formatVersion"] = 1, ["complete"] = false,
            ["files"] = new JsonArray(new JsonObject { ["name"] = $"revision-{gone}-3.json" }),
        }.ToJsonString());
        using (var library = new Library(root)) library.Compact(now).GetAwaiter().GetResult();
        var recovered = JsonNode.Parse(File.ReadAllText(Path.Combine(interrupted.FullName, Library.BackupManifest)))!;
        check(recovered["complete"]?.GetValue<bool>() == true && recovered["files"]!.AsArray().Count == 1 &&
              recovered["files"]![0]!["name"]!.GetValue<string>() == $"revision-{gone}-5.json" && !Directory.Exists(empty.FullName),
            "정리: 중단된 정리는 다음 실행에서 실제로 옮겨진 파일만 기록해 마무리");

        // A folder chosen in settings is never cleaned: another store may share it.
        var shared = Directory.CreateDirectory(Path.Combine(scratch, "compaction-shared-" + Guid.NewGuid().ToString("N"))).FullName;
        foreach (var c in "12346") File.Copy(AssetFile(c), Path.Combine(shared, Hash(c) + ".bin"));
        var orphan = Path.Combine(shared, Hash('9') + ".bin");
        File.WriteAllBytes(orphan, Content('9'));
        File.SetLastWriteTimeUtc(orphan, now.UtcDateTime.AddDays(-3));
        var preferences = Path.Combine(root, "runtime-preferences.json");
        File.WriteAllText(preferences, "{\"formatVersion\":1,\"launchWithCodex\":true,\"exitWithCodex\":false,\"assetStoragePath\":" + System.Text.Json.JsonSerializer.Serialize(shared) + "}", new UTF8Encoding(false));
        using (var library = new Library(root))
        {
            var first = library.Compact(now).GetAwaiter().GetResult();
            check(first.Skipped == "asset-folder-not-owned" && File.Exists(orphan) && !File.Exists(Path.Combine(shared, Library.AssetOwnerMarker)),
                "정리: 사용자 지정 자산 폴더는 소유 표시도 하지 않고 건드리지 않음");
        }
        // Even one an earlier build marked as this store's own.
        File.WriteAllText(Path.Combine(shared, Library.AssetOwnerMarker), AssetStorageLocation.StoreIdentity(root));
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().Assets == 0 && File.Exists(orphan),
                "정리: 예전에 표시한 사용자 지정 폴더도 정리하지 않음");
        // What an earlier build set aside there still comes back, so one missing asset
        // does not stop the pass for good.
        var sharedBackup = Legacy(Path.Combine(shared, Library.AssetBackupFolder), 5, Hash('4') + ".bin");
        File.Move(Path.Combine(shared, Hash('4') + ".bin"), Path.Combine(sharedBackup.FullName, Hash('4') + ".bin"));
        using (var library = new Library(root))
        {
            var healed = library.Compact(now).GetAwaiter().GetResult();
            check(healed is { Restored: 1, Assets: 0, Skipped: "asset-folder-not-owned" } && File.Exists(Path.Combine(shared, Hash('4') + ".bin")) && File.Exists(orphan),
                "정리: 사용자 지정 폴더에서도 예전 정리가 옮긴 필요한 자산은 되돌리고 다른 파일은 그대로 둠");
        }
        File.Delete(preferences);

        // The store's own folder, once another store adopted it, is left alone too.
        PutAsset(assets, '9');
        File.WriteAllText(Path.Combine(assets, Library.AssetOwnerMarker), "shared");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult() is { Assets: 0, Skipped: "asset-folder-not-owned" } && Asset('9'),
                "정리: 다른 저장소가 함께 쓰는 기본 자산 폴더는 정리하지 않음");
        File.Delete(Path.Combine(assets, Library.AssetOwnerMarker));

        // Moving the asset folder carries what a cleanup set aside, and reads still find it.
        var carried = Legacy(assetParent, 2, Hash('1') + ".bin");
        File.Move(AssetFile('1'), Path.Combine(carried.FullName, Hash('1') + ".bin"));
        var destination = Path.Combine(scratch, "compaction-moved-" + Guid.NewGuid().ToString("N"));
        using (var library = new Library(root))
        {
            JsonNode Request(JsonObject request) => library.Handle(request, _ => Task.CompletedTask, (_, _) => Task.CompletedTask).GetAwaiter().GetResult();
            var settings = Library.PreferenceDocument(library.Preferences.Read());
            settings["assetStoragePath"] = destination;
            Request(new JsonObject { ["op"] = "runtime-settings-write", ["settings"] = settings });
            var moved = Path.Combine(destination, Library.AssetBackupFolder, carried.Name, Hash('1') + ".bin");
            check(library.Preferences.Read().AssetStoragePath == destination && File.Exists(moved) &&
                  Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(moved))).ToLowerInvariant() == Hash('1') &&
                  File.Exists(Path.Combine(destination, Library.AssetBackupFolder, carried.Name, Library.BackupManifest)),
                "자산 폴더 이전: 정리 백업의 자산도 해시를 확인해 새 위치로 옮김");
            var staged = Request(new JsonObject { ["op"] = "asset-read", ["hash"] = Hash('1') });
            Request(new JsonObject { ["op"] = "transfer-cancel", ["token"] = staged["token"]!.GetValue<string>() });
            check(File.Exists(Path.Combine(destination, Hash('1') + ".bin")) && File.Exists(Path.Combine(carried.FullName, Hash('1') + ".bin")),
                "자산 폴더 이전: 옮긴 뒤에도 과거 자산을 새 위치의 백업에서 복원하고 원래 위치는 보존");
        }
    }
}
