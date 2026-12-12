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
    }
}
