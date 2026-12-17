using System.Linq;
using System.Text;
using CoSkin;

internal static class HostHardeningTests
{
    internal static void Run(Action<bool, string> check, string scratch)
    {
        var parent = Path.Combine(scratch, "transfer-sweep-" + Guid.NewGuid().ToString("N"));
        var now = DateTime.UtcNow;
        DirectoryInfo Folder(string under, string name, int days, params string[] files)
        {
            var directory = Directory.CreateDirectory(Path.Combine(under, name));
            foreach (var file in files) File.WriteAllText(Path.Combine(directory.FullName, file), "x");
            Directory.SetLastWriteTimeUtc(directory.FullName, now.AddDays(-days));
            return directory;
        }
        string Id() => Guid.NewGuid().ToString("N");
        // Folders an older CoSkin left directly in the shared temp folder.
        var stale = Folder(parent, "transfers-" + Id(), 2, Id(), Id() + ".scratch");
        var recent = Folder(parent, "transfers-" + Id(), 0, Id());
        var foreign = Folder(parent, "transfers-not-ours", 2);
        var lookalike = Folder(parent, "transfers-" + Id(), 2, "leftover");
        var nested = Folder(parent, "transfers-" + Id(), 2, Id());
        Directory.CreateDirectory(Path.Combine(nested.FullName, "data"));
        Directory.SetLastWriteTimeUtc(nested.FullName, now.AddDays(-2));
        var busyFile = Id();
        var busy = Folder(parent, "transfers-" + Id(), 2, busyFile, Id());
        // CoSkin's own folder: an instance folder goes once nothing holds its claim.
        var owned = Path.Combine(parent, TransferStore.OwnedFolder);
        var crashed = Folder(owned, "transfers-" + Id(), 0, Id(), "anything");
        File.WriteAllText(crashed.FullName + TransferStore.ClaimSuffix, "");
        var running = Folder(owned, "transfers-" + Id(), 2, Id());
        File.WriteAllText(running.FullName + TransferStore.ClaimSuffix, "");
        int swept;
        using (new FileStream(Path.Combine(busy.FullName, busyFile), FileMode.Open, FileAccess.Read, FileShare.None))
        using (new FileStream(running.FullName + TransferStore.ClaimSuffix, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            Directory.SetLastWriteTimeUtc(busy.FullName, now.AddDays(-2));
            swept = TransferStore.SweepAbandoned(parent, now);
        }
        check(swept == 2 && !Directory.Exists(stale.FullName) && !Directory.Exists(crashed.FullName) && !File.Exists(crashed.FullName + TransferStore.ClaimSuffix),
            "종료된 인스턴스의 전송 폴더만 정리 (이전 형식은 하루 지난 것만)");
        check(Directory.Exists(recent.FullName) && Directory.Exists(foreign.FullName) && Directory.Exists(lookalike.FullName) && Directory.Exists(nested.FullName),
            "최근 폴더와 CoSkin이 만들지 않은 내용의 같은 이름 폴더는 보존");
        check(Directory.Exists(busy.FullName) && File.Exists(Path.Combine(busy.FullName, busyFile)) && Directory.Exists(running.FullName),
            "사용 중인 파일이나 잠금이 있는 전송 폴더는 하나도 지우지 않음");
        using (var store = new TransferStore(parent))
        {
            var token = store.Begin(4);
            store.Append(token, 0, new byte[] { 1, 2, 3, 4 });
            check(store.Consume(token).Length == 4, "정리 후에도 새 전송은 정상 동작");
            var mine = Directory.GetDirectories(owned).Single(path => path != running.FullName);
            check(TransferStore.SweepAbandoned(parent, now.AddDays(3)) == 1 && Directory.Exists(mine),
                "실행 중인 인스턴스의 전송 폴더는 다른 인스턴스가 정리하지 않음");
        }
        check(Directory.GetFileSystemEntries(owned).Length == 0, "종료한 인스턴스는 자기 전송 폴더와 잠금 파일을 지움");

        var maintenanceStore = Path.Combine(scratch, "maintenance-" + Guid.NewGuid().ToString("N"));
        var oldRuntime = Directory.CreateDirectory(Path.Combine(maintenanceStore, "runtime", "26.924.2738.0"));
        File.WriteAllText(Path.Combine(oldRuntime.FullName, "ChatGPT.exe"), "x");
        var staging = Directory.CreateDirectory(Path.Combine(maintenanceStore, "runtime", "26.1209.2433.0.staging-" + Guid.NewGuid().ToString("N")));
        var unrelated = Directory.CreateDirectory(Path.Combine(maintenanceStore, "runtime", "notes"));
        check(StoreMaintenance.SweepRuntimeCopies(maintenanceStore, nativeAvailable: false) == 0 && Directory.Exists(oldRuntime.FullName),
            "기존 실행 방식에서는 Codex 실행 복사본 유지");
        check(StoreMaintenance.SweepRuntimeCopies(maintenanceStore, nativeAvailable: true) == 2, "기본 연결 모듈이 있으면 쓰지 않는 Codex 복사본 정리");
        check(!Directory.Exists(oldRuntime.FullName) && !Directory.Exists(staging.FullName) && Directory.Exists(unrelated.FullName),
            "버전 형식이 아닌 폴더는 보존");
        var current = new string('A', 64);
        Directory.CreateDirectory(Path.Combine(maintenanceStore, "native", current));
        var staleModule = Directory.CreateDirectory(Path.Combine(maintenanceStore, "native", new string('B', 64)));
        check(StoreMaintenance.SweepNativeModules(maintenanceStore, current) == 1 && Directory.Exists(Path.Combine(maintenanceStore, "native", current)) && !Directory.Exists(staleModule.FullName),
            "현재 연결 모듈만 남기고 이전 모듈 폴더 정리");

        var unsigned = Path.Combine(scratch, "unsigned-" + Guid.NewGuid().ToString("N") + ".exe");
        File.WriteAllBytes(unsigned, new byte[] { 0x4d, 0x5a, 0, 0 });
        check(AuthenticodeVerifier.VerifiedPublisher(unsigned) is null, "서명 없는 파일은 빠른 서명 확인을 통과하지 못함");
        var codex = System.Diagnostics.Process.GetProcessesByName("ChatGPT")
            .Select(process => { try { return process.MainModule?.FileName; } catch { return null; } })
            .FirstOrDefault(path => path is not null && path.Contains("OpenAI.Codex_", StringComparison.OrdinalIgnoreCase));
        // A cached result belongs to one file: a different file, or the same file
        // rewritten, is checked again even when size and times are put back.
        var signedSource = typeof(object).Assembly.Location;
        var signed = Path.Combine(scratch, "signed-" + Guid.NewGuid().ToString("N") + ".dll");
        File.Copy(signedSource, signed);
        if (AuthenticodeVerifier.VerifiedPublisher(signed) is string publisher)
        {
            check(AuthenticodeVerifier.VerifiedPublisher(signed) == publisher, "같은 파일은 서명 확인 결과를 다시 사용");
            var created = File.GetCreationTimeUtc(signed);
            var written = File.GetLastWriteTimeUtc(signed);
            var length = new FileInfo(signed).Length;
            var replacement = signed + ".new";
            File.WriteAllBytes(replacement, new byte[length]);
            File.Delete(signed);
            File.Move(replacement, signed);
            File.SetCreationTimeUtc(signed, created);
            File.SetLastWriteTimeUtc(signed, written);
            check(AuthenticodeVerifier.VerifiedPublisher(signed) is null, "크기와 시각이 같아도 다른 파일로 바꾸면 서명을 다시 확인");
            File.Copy(signedSource, signed, overwrite: true);
            check(AuthenticodeVerifier.VerifiedPublisher(signed) == publisher, "원래 내용으로 돌아오면 다시 서명 확인 통과");
            created = File.GetCreationTimeUtc(signed);
            written = File.GetLastWriteTimeUtc(signed);
            using (var rewrite = new FileStream(signed, FileMode.Open, FileAccess.Write, FileShare.None))
                rewrite.Write(new byte[4096]);
            File.SetCreationTimeUtc(signed, created);
            File.SetLastWriteTimeUtc(signed, written);
            check(AuthenticodeVerifier.VerifiedPublisher(signed) is null, "같은 파일을 덮어쓰고 시각을 되돌려도 서명을 다시 확인");
            File.Copy(signedSource, signed, overwrite: true);
            check(AuthenticodeVerifier.VerifiedPublisher(signed) == publisher, "덮어쓴 파일을 되돌리면 다시 통과");
            using (new FileStream(signed, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite))
                check(AuthenticodeVerifier.VerifiedPublisher(signed) is null, "쓰기 중인 파일은 빠른 서명 확인에서 판단하지 않음");
        }
        if (codex is not null)
        {
            check(AuthenticodeVerifier.VerifiedPublisher(codex) == WindowsLauncher.Publisher, "설치된 Codex 실행 파일의 OpenAI 서명을 프로세스 안에서 확인");
            check(AuthenticodeVerifier.VerifiedPublisher(Path.Combine(Path.GetDirectoryName(codex)!, "chrome.dll")) == WindowsLauncher.Publisher, "chrome.dll 서명도 빠른 경로로 확인");
        }

        var storageRoot = Path.Combine(scratch, "unc-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(storageRoot);
        var storage = new AssetStorageLocation(storageRoot, new RuntimePreferenceStore(storageRoot));
        foreach (var share in new[] { @"\\server\share\themes", "//server/share/themes" })
        {
            var refused = false;
            try { storage.Normalize(share); }
            catch (InvalidDataException) { refused = true; }
            check(refused, "새 테마 보관 폴더로 네트워크 공유 거부: " + share);
        }
        // A network share an older CoSkin stored stays readable while offline, the
        // picker never starts there, and moving to a local folder stays possible.
        var offline = @"\\127.0.0.1\coskin-missing-" + Guid.NewGuid().ToString("N") + @"\themes";
        File.WriteAllText(Path.Combine(storageRoot, "runtime-preferences.json"),
            "{\"formatVersion\":1,\"launchWithCodex\":true,\"exitWithCodex\":false,\"assetStoragePath\":" + System.Text.Json.JsonSerializer.Serialize(offline) + "}");
        var legacyPreferences = new RuntimePreferenceStore(storageRoot);
        var legacyStorage = new AssetStorageLocation(storageRoot, legacyPreferences);
        var described = legacyStorage.Describe();
        check(described.CurrentPath == offline && !described.Available, "연결되지 않은 기존 네트워크 보관 폴더도 상태 읽기는 가능");
        check(legacyStorage.Normalize(offline) == offline, "변경하지 않은 기존 네트워크 경로는 설정 저장을 막지 않음");
        string? started = null;
        var picked = legacyStorage.Handle(new System.Text.Json.Nodes.JsonObject { ["op"] = "asset-storage-pick", ["initialPath"] = offline }, initial => { started = initial; return null; });
        check(started == legacyStorage.DefaultPath && picked["cancelled"]!.GetValue<bool>(), "폴더 선택은 기존 네트워크 경로에서 시작하지 않음");
        var pickRefused = false;
        try { legacyStorage.Handle(new System.Text.Json.Nodes.JsonObject { ["op"] = "asset-storage-pick" }, _ => @"\\server\share\picked"); }
        catch (InvalidDataException) { pickRefused = true; }
        check(pickRefused, "폴더 선택 결과의 네트워크 경로 거부");
        var local = Path.Combine(scratch, "unc-recovery-" + Guid.NewGuid().ToString("N"));
        var expected = legacyPreferences.Read();
        var recovered = legacyStorage.Change(expected, expected with { AssetStoragePath = local });
        check(recovered.CurrentPath == local && legacyPreferences.Read().AssetStoragePath == local && Directory.Exists(local),
            "연결되지 않은 기존 네트워크 폴더에서 로컬 폴더로 옮기는 복구 경로");
        check(File.ReadAllText(Path.Combine(local, Library.AssetOwnerMarker)).Trim() == AssetStorageLocation.StoreIdentity(storageRoot),
            "새로 쓰는 보관 폴더에 이 저장소의 표시를 남김");

        // Stored data with a "__proto__" key (e.g. a theme id used as a library
        // key) must stay readable; only new packages are refused.
        check(JsonContract.Read(Encoding.UTF8.GetBytes("{\"themes\":{\"__proto__\":{\"x\":1}}}"))["themes"]?["__proto__"] is not null,
            "저장된 데이터의 __proto__ 키는 그대로 읽음");
    }
}
