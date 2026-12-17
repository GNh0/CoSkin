using CoSkin;

internal static class UpdateStorageTests
{
    internal static void Run(Action<bool, string> check, string scratch)
    {
        var root = Path.Combine(scratch, "update-storage-" + Guid.NewGuid().ToString("N"));
        var old = Directory.CreateDirectory(Path.Combine(root, Guid.NewGuid().ToString("N")));
        File.WriteAllText(Path.Combine(old.FullName, "payload.zip"), "x");
        Directory.CreateDirectory(Path.Combine(old.FullName, "stage-1"));
        var fresh = Directory.CreateDirectory(Path.Combine(root, Guid.NewGuid().ToString("N")));
        var now = DateTime.UtcNow;
        Directory.SetLastWriteTimeUtc(old.FullName, now.AddDays(-3));
        Directory.SetLastWriteTimeUtc(fresh.FullName, now.AddMinutes(-5));
        var foreign = Directory.CreateDirectory(Path.Combine(root, "user-notes"));
        Directory.SetLastWriteTimeUtc(foreign.FullName, now.AddDays(-30));
        check(UpdateStorage.Sweep(root, TimeSpan.FromDays(1), now) == 1, "하루 넘은 업데이트 작업 폴더만 정리");
        check(!Directory.Exists(old.FullName), "오래된 다운로드·준비 폴더는 내용째 삭제");
        check(Directory.Exists(fresh.FullName), "진행 중일 수 있는 최근 업데이트 폴더는 보존");
        check(Directory.Exists(foreign.FullName), "업데이트가 만들지 않은 이름의 폴더는 건드리지 않음");
        check(UpdateStorage.Sweep(Path.Combine(root, "missing"), TimeSpan.FromDays(1), now) == 0, "업데이트 폴더가 없으면 아무것도 하지 않음");
        UpdateStorage.TryDelete(fresh.FullName);
        check(!Directory.Exists(fresh.FullName), "실패한 적용의 티켓 폴더 즉시 정리");

        // A folder an install or update job holds is never deleted, however old.
        var held = Directory.CreateDirectory(Path.Combine(root, Guid.NewGuid().ToString("N")));
        File.WriteAllText(Path.Combine(held.FullName, "payload.zip"), "x");
        using (var job = UpdateStorage.Claim(held.FullName))
        using (var worker = UpdateStorage.Claim(held.FullName))
        {
            Directory.SetLastWriteTimeUtc(held.FullName, now.AddDays(-3));
            check(UpdateStorage.Sweep(root, TimeSpan.FromDays(1), now) == 0 && File.Exists(Path.Combine(held.FullName, "payload.zip")),
                "작업이 쥐고 있는 업데이트 폴더는 오래돼도 정리하지 않음");
            UpdateStorage.TryDelete(held.FullName);
            check(Directory.Exists(held.FullName), "작업 중인 티켓 폴더는 즉시 삭제 요청도 거절");
            job.Dispose();
            UpdateStorage.TryDelete(held.FullName);
            check(Directory.Exists(held.FullName), "다른 작업이 아직 쥐고 있으면 보존");
        }
        UpdateStorage.TryDelete(held.FullName);
        check(!Directory.Exists(held.FullName), "모든 작업이 놓은 뒤에는 정리");

        // A link anywhere on the path stops the cleanup instead of following it.
        var target = Path.Combine(scratch, "update-link-target-" + Guid.NewGuid().ToString("N"));
        var victim = Directory.CreateDirectory(Path.Combine(target, "updates", Guid.NewGuid().ToString("N")));
        File.WriteAllText(Path.Combine(victim.FullName, "keep.txt"), "x");
        Directory.SetLastWriteTimeUtc(victim.FullName, now.AddDays(-3));
        var link = Path.Combine(scratch, "update-link-" + Guid.NewGuid().ToString("N"));
        if (Junction(link, target))
        {
            check(UpdateStorage.Sweep(Path.Combine(link, "updates"), TimeSpan.FromDays(1), now) == 0 && File.Exists(Path.Combine(victim.FullName, "keep.txt")),
                "상위 경로가 연결(junction)이면 업데이트 폴더를 정리하지 않음");
            UpdateStorage.TryDelete(Path.Combine(link, "updates", victim.Name));
            check(File.Exists(Path.Combine(victim.FullName, "keep.txt")), "연결을 거친 경로의 즉시 삭제도 거절");
            Directory.Delete(link);
        }

        // Preparation running past its limit is a counted failure; only shutdown is not.
        var ready = Path.Combine(scratch, "worker-ready-" + Guid.NewGuid().ToString("N") + ".json");
        Exception? waited = null;
        try { UpdatePreparation.WaitForReady(ready, () => false, TimeSpan.FromMilliseconds(300), CancellationToken.None).GetAwaiter().GetResult(); }
        catch (Exception error) { waited = error; }
        check(waited is TimeoutException && UpdatePreparation.CountsAsFailure(waited, stopping: false), "준비 시간 초과는 실패 횟수에 포함");
        using (var stopping = new CancellationTokenSource())
        {
            stopping.CancelAfter(200);
            waited = null;
            try { UpdatePreparation.WaitForReady(ready, () => false, TimeSpan.FromSeconds(30), stopping.Token).GetAwaiter().GetResult(); }
            catch (Exception error) { waited = error; }
            check(waited is OperationCanceledException && !UpdatePreparation.CountsAsFailure(waited, stopping: true), "상주 프로그램 종료로 인한 취소는 실패로 세지 않음");
        }
        waited = null;
        try { UpdatePreparation.WaitForReady(ready, () => true, TimeSpan.FromSeconds(30), CancellationToken.None).GetAwaiter().GetResult(); }
        catch (Exception error) { waited = error; }
        check(waited is IOException && UpdatePreparation.CountsAsFailure(waited, stopping: false), "준비 전에 끝난 작업은 실패로 셈");
        File.WriteAllText(ready, "{}");
        UpdatePreparation.WaitForReady(ready, () => false, TimeSpan.FromSeconds(30), CancellationToken.None).GetAwaiter().GetResult();
        check(true, "준비 파일이 있으면 바로 진행");
    }

    internal static bool Junction(string link, string target)
    {
        using var process = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe")
        {
            ArgumentList = { "/c", "mklink", "/J", link, target },
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
        });
        if (process is null) return false;
        process.WaitForExit();
        return process.ExitCode == 0 && Directory.Exists(link);
    }
}
