namespace CoSkin;

internal static class ImportFile
{
    internal static async Task<byte[]> Read(string path, CancellationToken cancellationToken)
    {
        await using var input = Open(path);
        var bytes = new byte[checked((int)input.Length)];
        await input.ReadExactlyAsync(bytes, cancellationToken);
        return bytes;
    }
    /// <summary>Opens a user's .coskin file after the same path and size checks as <see cref="Read"/>.
    /// The handle denies writers, so the checked file is the one later staged from the stream.</summary>
    internal static FileStream Open(string path)
    {
        var absolute = Path.GetFullPath(path);
        if (!Path.GetExtension(absolute).Equals(".coskin", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException(".coskin 테마 파일을 선택해 주세요.");
        for (var current = absolute; current is not null; current = Path.GetDirectoryName(current))
            if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("연결된 경로에서는 테마 파일을 가져올 수 없습니다.");
        var input = new FileStream(absolute, FileMode.Open, FileAccess.Read, FileShare.Read,
            64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
        try
        {
            if (input.Length is <= 0 or > Package.MaxPackage)
                throw new InvalidDataException($"테마 파일의 크기 제한은 {Package.MaxPackage / (1024 * 1024)}MiB입니다.");
            return input;
        }
        catch { input.Dispose(); throw; }
    }
}
