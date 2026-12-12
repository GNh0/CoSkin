using System.Linq;
using System.Text;
using CoSkin;

internal static class HostHardeningTests
{
    internal static void Run(Action<bool, string> check, string scratch)
    {
        var parent = Path.Combine(scratch, "transfer-sweep-" + Guid.NewGuid().ToString("N"));
        var now = DateTime.UtcNow;
        var stale = Directory.CreateDirectory(Path.Combine(parent, "transfers-" + Guid.NewGuid().ToString("N")));
        File.WriteAllText(Path.Combine(stale.FullName, "leftover"), "x");
        Directory.SetLastWriteTimeUtc(stale.FullName, now.AddDays(-2));
        var recent = Directory.CreateDirectory(Path.Combine(parent, "transfers-" + Guid.NewGuid().ToString("N")));
        var foreign = Directory.CreateDirectory(Path.Combine(parent, "transfers-not-ours"));
        Directory.SetLastWriteTimeUtc(foreign.FullName, now.AddDays(-2));
        check(TransferStore.SweepAbandoned(parent, now) == 1, "종료된 인스턴스의 오래된 전송 폴더만 정리");
        check(!Directory.Exists(stale.FullName) && Directory.Exists(recent.FullName) && Directory.Exists(foreign.FullName),
            "최근 전송 폴더와 CoSkin 형식이 아닌 폴더는 보존");
        using (var store = new TransferStore(parent))
        {
            var token = store.Begin(4);
            store.Append(token, 0, new byte[] { 1, 2, 3, 4 });
            check(store.Consume(token).Length == 4, "정리 후에도 새 전송은 정상 동작");
        }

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
        // Stored data with a "__proto__" key (e.g. a theme id used as a library
        // key) must stay readable; only new packages are refused.
        check(JsonContract.Read(Encoding.UTF8.GetBytes("{\"themes\":{\"__proto__\":{\"x\":1}}}"))["themes"]?["__proto__"] is not null,
            "저장된 데이터의 __proto__ 키는 그대로 읽음");
    }
}
