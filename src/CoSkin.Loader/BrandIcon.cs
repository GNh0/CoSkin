namespace CoSkin;

internal static class BrandIcon
{
    internal static IntPtr Load(int size)
    {
        // The .NET apphost embeds the icon group as IDI_APPLICATION.
        // Reuse the loaded resource instead of opening the single-file EXE.
        var loaded = LoadImage(GetModuleHandle(0), 32512, 1, size, size, 0);
        if (loaded != 0) return loaded;
        var path = Environment.ProcessPath ?? throw new IOException("앱 아이콘 경로를 확인하지 못했습니다.");
        if (PrivateExtractIcons(path, 0, size, size, out var icon, 0, 1, 0) == 1 && icon != 0) return icon;
        var icons = new IntPtr[1];
        var small = new IntPtr[1];
        if (ExtractIconEx(path, 0, icons, small, 1) == 0)
            throw new IOException("앱 아이콘 리소스를 찾지 못했습니다.");
        var selected = size <= 24 ? small[0] : icons[0];
        var unused = size <= 24 ? icons[0] : small[0];
        if (unused != IntPtr.Zero)
            DestroyIcon(unused);
        return selected;
    }
    [DllImport("kernel32.dll", EntryPoint = "GetModuleHandleW")] private static extern nint GetModuleHandle(nint name);
    [DllImport("user32.dll", EntryPoint = "LoadImageW")] private static extern nint LoadImage(nint module, nint id, uint kind, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint PrivateExtractIcons(string file, int index, int width, int height, out IntPtr icon, IntPtr ids, uint count, uint flags);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern uint ExtractIconEx(string file, int index, IntPtr[] large, IntPtr[] small, uint count);
    [DllImport("user32.dll")] internal static extern bool DestroyIcon(IntPtr icon);
}
