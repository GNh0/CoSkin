namespace CoSkin;

// One reusable icon handle. The system decodes the embedded PNG once per dialog.
internal sealed class SetupArt : IDisposable
{
    private readonly nint image;

    internal SetupArt(bool highContrast)
    {
        if (highContrast) return;
        using var stream = typeof(SetupArt).Assembly.GetManifestResourceStream("CoSkin.ThemePreview.png");
        if (stream is null) return;
        var data = new byte[stream.Length];
        stream.ReadExactly(data);
        image = CreateIconFromResourceEx(data, data.Length, true, 0x30000, 630, 640, 0);
    }
    internal bool Paint(nint dc, int width, int height)
    {
        int h = Math.Min(height, width * 320 / 315);
        return image != 0 && DrawIconEx(dc, 0, (height - h) / 2, image, width, h, 0, 0, 3);
    }
    public void Dispose()
    {
        if (image != 0) BrandIcon.DestroyIcon(image);
    }
    [DllImport("user32.dll")] private static extern nint CreateIconFromResourceEx(byte[] data, int length, bool icon, uint version, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool DrawIconEx(nint dc, int x, int y, nint icon, int width, int height, uint step, nint brush, uint flags);
}
