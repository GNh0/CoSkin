using System.Text;
using CoSkin;

internal static class LibraryCompactionTests
{
    private static string Hash(char c) => new(c, 64);

    internal static void Run(Action<bool, string> check, string scratch)
    {
        var root = Path.Combine(scratch, "compaction-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "drafts"));
        var assets = Directory.CreateDirectory(Path.Combine(root, "assets")).FullName;
        const string live = "11111111111111111111111111111111", gone = "22222222222222222222222222222222";
        void Write(string name, string json) => File.WriteAllText(Path.Combine(root, name), json, new UTF8Encoding(false));
        string Doc(char asset) => "{\"manifest\":{\"id\":\"x\"},\"theme\":{},\"assets\":{\"assets/a.png\":\"" + Hash(asset) + "\"}}";
        Write("library.json", "{\"themes\":{\"theme\":{\"key\":\"" + live + "\",\"name\":\"t\",\"revision\":4}},\"bindings\":{\"app\":{\"id\":\"theme\",\"revision\":2}},\"enabled\":true}");
        Write($"revision-{live}-1.json", Doc('1')); // superseded
        Write($"revision-{live}-2.json", Doc('2')); // applied
        Write($"revision-{live}-3.json", Doc('3')); // base of a draft
        Write($"revision-{live}-4.json", Doc('4')); // latest
        Write($"revision-{gone}-1.json", Doc('5')); // deleted theme
        File.WriteAllText(Path.Combine(root, "drafts", Guid.NewGuid().ToString("N") + ".json"),
            "{\"id\":\"theme\",\"baseRevision\":3,\"document\":{\"assets\":{\"assets/new.png\":\"" + Hash('6') + "\"}}}");
        var now = DateTimeOffset.UtcNow;
        foreach (var c in "1234567")
        {
            var path = Path.Combine(assets, Hash(c) + ".bin");
            File.WriteAllBytes(path, [1, 2, 3]);
            File.SetLastWriteTimeUtc(path, now.UtcDateTime.AddDays(-3));
        }
        File.SetLastWriteTimeUtc(Path.Combine(assets, Hash('7') + ".bin"), now.UtcDateTime); // just uploaded

        LibraryCompactionResult result;
        using (var library = new Library(root)) result = library.Compact(now).GetAwaiter().GetResult();
        bool Present(string name) => File.Exists(Path.Combine(root, name));
        bool Asset(char c) => File.Exists(Path.Combine(assets, Hash(c) + ".bin"));
        check(result.Revisions == 2 && !Present($"revision-{live}-1.json") && !Present($"revision-{gone}-1.json"),
            "정리: 대체된 저장본과 삭제된 테마의 파일만 옮김");
        check(Present($"revision-{live}-2.json") && Present($"revision-{live}-3.json") && Present($"revision-{live}-4.json"),
            "정리: 최신·적용 중·초안 기준 저장본은 보존");
        check(result.Assets == 2 && !Asset('1') && !Asset('5') && Asset('2') && Asset('3') && Asset('4') && Asset('6') && Asset('7'),
            "정리: 남은 저장본·초안·방금 올린 자산은 보존");
        check(result.Backup is not null && File.Exists(Path.Combine(result.Backup, $"revision-{gone}-1.json")) &&
              result.AssetBackup == Path.Combine(assets, Library.AssetBackupFolder, Path.GetFileName(result.Backup)) &&
              File.Exists(Path.Combine(result.AssetBackup, Hash('1') + ".bin")),
            "정리: 옮긴 파일은 백업 폴더에 그대로 남음");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult() is { Revisions: 0, Assets: 0 }, "정리: 두 번째 실행은 아무것도 옮기지 않음");

        // A draft that cannot be read stops the pass before anything moves.
        Write($"revision-{gone}-2.json", Doc('8'));
        var broken = Path.Combine(root, "drafts", Guid.NewGuid().ToString("N") + ".json");
        File.WriteAllText(broken, "{not json");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().Revisions == 0 && Present($"revision-{gone}-2.json"),
                "정리: 읽을 수 없는 초안이 있으면 아무것도 옮기지 않음");
        File.Delete(broken);

        // Moved files come back when something asks for them.
        check(File.Exists(Path.Combine(result.Backup!, Library.BackupManifest)) && File.Exists(Path.Combine(result.AssetBackup!, Library.BackupManifest)),
            "정리: 백업 폴더마다 무엇을 어디서 옮겼는지 기록");
        using (var library = new Library(root))
        {
            var read = library.Handle(new System.Text.Json.Nodes.JsonObject { ["op"] = "read", ["id"] = "theme", ["revision"] = 1 }, _ => Task.CompletedTask, (_, _) => Task.CompletedTask).GetAwaiter().GetResult();
            check(read["assets"]?["assets/a.png"]?.GetValue<string>() == Hash('1') && Present($"revision-{live}-1.json") && !File.Exists(Path.Combine(result.Backup!, $"revision-{live}-1.json")),
                "정리: 옮긴 저장본을 열면 백업에서 자동 복구");
        }
        // A version that must stay but is missing stops the pass.
        var latest = Path.Combine(root, $"revision-{live}-4.json");
        File.Move(latest, latest + ".hidden");
        using (var library = new Library(root))
        {
            var skipped = library.Compact(now).GetAwaiter().GetResult();
            check(skipped.Revisions == 0 && skipped.Skipped?.StartsWith("missing=") == true && Present($"revision-{live}-1.json") && Present($"revision-{gone}-2.json"),
                "정리: 남겨야 할 저장본이 없으면 아무것도 옮기지 않음");
        }
        File.Move(latest + ".hidden", latest);

        // An empty library is treated as damaged, not as "delete everything".
        var library0 = File.ReadAllText(Path.Combine(root, "library.json"));
        Write("library.json", "{\"themes\":{},\"bindings\":{},\"enabled\":true}");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().Revisions == 0 && Present($"revision-{live}-4.json"),
                "정리: 빈 라이브러리 기록이면 저장본을 옮기지 않음");
        Write("library.json", library0);

        // Old backups expire, recent ones stay; only folders cleanup wrote are removed.
        var parent = Path.Combine(root, Library.CompactionBackupFolder);
        System.IO.DirectoryInfo Expired(string under, int days)
        {
            var directory = Directory.CreateDirectory(Path.Combine(under, now.ToLocalTime().AddDays(-days).ToString("yyyyMMdd-HHmmss")));
            File.WriteAllText(Path.Combine(directory.FullName, Library.BackupManifest), "{}");
            return directory;
        }
        var expired = Expired(parent, 31);
        var expiredAssets = Expired(Path.Combine(assets, Library.AssetBackupFolder), 40);
        var foreign = Directory.CreateDirectory(Path.Combine(parent, "keep-me"));
        var unmarked = Directory.CreateDirectory(Path.Combine(parent, now.ToLocalTime().AddDays(-50).ToString("yyyyMMdd-HHmmss")));
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().PrunedBackups == 2 && !Directory.Exists(expired.FullName) && !Directory.Exists(expiredAssets.FullName) &&
                  Directory.Exists(foreign.FullName) && Directory.Exists(unmarked.FullName) && Directory.Exists(result.Backup!) && Directory.Exists(result.AssetBackup!),
                "정리: 30일 지난 정리 백업만 삭제");
        // Expired backups are kept while the library cannot be checked.
        var expiredAgain = Expired(parent, 32);
        File.Move(latest, latest + ".hidden");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().PrunedBackups == 0 && Directory.Exists(expiredAgain.FullName),
                "정리: 저장소 검사에 실패하면 오래된 백업도 지우지 않음");
        File.Move(latest + ".hidden", latest);

        // A custom asset folder is cleaned only by the store that claimed it.
        var shared = Directory.CreateDirectory(Path.Combine(scratch, "compaction-shared-" + Guid.NewGuid().ToString("N"))).FullName;
        var orphan = Path.Combine(shared, Hash('9') + ".bin");
        File.WriteAllBytes(orphan, [1]);
        File.SetLastWriteTimeUtc(orphan, now.UtcDateTime.AddDays(-3));
        File.WriteAllText(Path.Combine(root, "runtime-preferences.json"), "{\"formatVersion\":1,\"launchWithCodex\":true,\"exitWithCodex\":false,\"assetStoragePath\":" + System.Text.Json.JsonSerializer.Serialize(shared) + "}", new UTF8Encoding(false));
        using (var library = new Library(root))
        {
            var first = library.Compact(now).GetAwaiter().GetResult();
            check(first.Skipped == "asset-folder-not-owned" && File.Exists(orphan) && File.Exists(Path.Combine(shared, Library.AssetOwnerMarker)),
                "정리: 처음 보는 사용자 지정 자산 폴더는 표시만 하고 건드리지 않음");
            var second = library.Compact(now).GetAwaiter().GetResult();
            check(second.Assets == 1 && !File.Exists(orphan), "정리: 표시가 맞는 사용자 지정 자산 폴더는 정리");
        }
        File.WriteAllBytes(orphan, [1]);
        File.SetLastWriteTimeUtc(orphan, now.UtcDateTime.AddDays(-3));
        File.WriteAllText(Path.Combine(shared, Library.AssetOwnerMarker), "someone-else");
        using (var library = new Library(root))
            check(library.Compact(now).GetAwaiter().GetResult().Assets == 0 && File.Exists(orphan),
                "정리: 다른 저장소가 쓰는 자산 폴더는 정리하지 않음");
    }
}
