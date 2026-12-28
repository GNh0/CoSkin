namespace CoSkin;

/// <summary>Event-driven native painting; the real checkbox retains keyboard and accessibility behavior.</summary>
internal sealed class SetupDrawing(bool completed, bool settingsOnly, string caption) : IDisposable
{
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    private static readonly nint brush = GetStockObject(18); // DC_BRUSH is owned by Windows.
    private readonly Dictionary<(int Size, int Weight, bool Icon), IntPtr> fonts = [];
    private readonly SetupArt art = new(highContrast);
    private uint dpi = 96;
    private IntPtr brand, hotButton;
    private static readonly bool highContrast = HighContrastMode();
    private static readonly int background = Palette(5, 0x15161b), sidebar = Palette(5, 0x1d1e25),
        edge = Palette(8, 0x30313b), foreground = Palette(8, 0xf6f6fb), muted = Palette(8, 0xabb2bf),
        accent = Palette(13, 0xabaeff), accentInk = Palette(14, 0x15161b), hover = Palette(5, 0x282b32),
        offTrack = Palette(8, 0x393e48), light = Palette(5, 0xffffff);

    internal IntPtr? Handle(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam)
    {
        if (message is 0x0110 or 0x02e0)
        {
            foreach (var font in fonts.Values)
                DeleteObject(font);
            fonts.Clear();
            dpi = message == 0x02e0 ? (uint)(wParam.ToUInt64() & 0xffff) : GetDpiForWindow(window);
            if (dpi == 0)
                dpi = 96;
            var dark = 1;
            DwmSetWindowAttribute(window, 20, ref dark, 4);
            if (brand != 0) BrandIcon.DestroyIcon(brand);
            brand = BrandIcon.Load(Px(40) * (dpi < 192 && !highContrast ? 2 : 1));
            SendMessage(window, 0x0080, 1, brand);
            SendMessage(window, 0x0080, 0, brand);
            return null;
        }
        if (message == 0x0014) // WM_ERASEBKGND
        {
            GetClientRect(window, out var area);
            FillRect((IntPtr)wParam, ref area, Brush((IntPtr)wParam, background));
            return 1;
        }
        if (message == 0x0136) return Brush((IntPtr)wParam, background);
        if (message == 0x0020) // WM_SETCURSOR, also received for child controls
        {
            var target = (IntPtr)wParam;
            if (GetDlgCtrlID(target) is not (1 or 2)) target = 0;
            if (hotButton != target)
            {
                if (hotButton != 0) InvalidateRect(hotButton, 0, false);
                hotButton = target;
                if (hotButton != 0) InvalidateRect(hotButton, 0, false);
            }
        }
        if (message == 0x004e)
        {
            var draw = Marshal.PtrToStructure<CustomDraw>(lParam);
            if (draw.Header.Code != unchecked((uint)-12) || draw.Header.Id.ToUInt64() is < 11 or > 16)
                return null;
            if (draw.Stage is 1 or 3)
            {
                // Themed checkboxes can notify PREERASE without a subsequent
                // PREPAINT. Whichever stage owns the paint must draw the whole card.
                using var surface = new Surface(this, ref draw.Dc, ref draw.Rect);
                DrawOption(draw);
                SetWindowLongPtr(window, 0, new IntPtr(4));
                return new IntPtr(1);
            }
        }
        if (message == 0x002b)
        {
            var item = Marshal.PtrToStructure<DrawItem>(lParam);
            if (item.Id is not (1 or 2 or 101 or 102 or 104 or 105 or 106)) return null;
            using var surface = new Surface(this, ref item.Dc, ref item.Rect);
            if (item.Id is 101 or 102 or 105 or 106)
            {
                FillRect(item.Dc, ref item.Rect, Brush(item.Dc, background));
                if (item.Id == 106)
                {
                    Text(item.Dc, Caption(item.Window), item.Rect, 12, 400, muted, 0x4024);
                    return 1;
                }
                var help = item.Id == 102;
                Text(item.Dc, Caption(item.Window), item.Rect, help ? (completed ? 15 : 13) : (completed ? 25 : 22),
                    help ? 400 : 700, help ? muted : foreground, help ? 0x10u : 0x24u);
                return 1;
            }
            if (item.Id == 104) { DrawThemePreview(item); return 1; }
            DrawAction(item);
            return 1;
        }
        if (message == 0x0111 && (wParam.ToUInt64() & 0xffff) is >= 11 and <= 16)
            InvalidateRect(GetDlgItem(window, (int)(wParam.ToUInt64() & 0xffff)), IntPtr.Zero, false);
        return null;
    }

    private void DrawOption(CustomDraw draw)
    {
        var enabled = IsWindowEnabled(draw.Header.Window);
        var selected = SendMessage(draw.Header.Window, 0x00f0, 0, 0) == 1;
        var rect = draw.Rect;
        FillRect(draw.Dc, ref rect, Brush(draw.Dc, background));
        var focused = (draw.State & 0x110) == 0x10 && (SendMessage(draw.Header.Window, 0x0129, 0, 0) & 1) == 0;
        if (enabled && (draw.State & 0x40) != 0) Rounded(draw.Dc, rect, hover, 12);
        var line = rect;
        line.Left += Px(12);
        line.Right -= Px(12);
        line.Bottom = line.Top + Px(1);
        FillRect(draw.Dc, ref line, Brush(draw.Dc, edge));

        var glyph = draw.Header.Id.ToUInt64() switch
        {
            11 => "\uE768", 12 => "\uE7E8", 13 => "\uE895",
            14 => "\uE71B", 15 => "\uE7F4", _ => "\uE77B"
        };
        var symbol = rect;
        symbol.Left = line.Left;
        symbol.Right = symbol.Left + Px(24);
        Text(draw.Dc, glyph, symbol, 19, 400, enabled ? Palette(8, 0xc6cdd7) : muted, 0x25, true);
        var lines = Caption(draw.Header.Window).Split('\n', 2);
        var help = rect;
        help.Left = symbol.Right + Px(15);
        help.Right -= Px(70);
        var description = lines.ElementAtOrDefault(1) ?? "";
        var height = Text(draw.Dc, description, help, 13, 400, muted, 0x410); // measure wrapped text
        var title = help;
        title.Top = (rect.Bottom - Px(24) - height) / 2;
        title.Bottom = title.Top + Px(20);
        Text(draw.Dc, lines[0], title, 15, 600, enabled ? foreground : muted, 0x8024);
        help.Top = title.Bottom + Px(4);
        Text(draw.Dc, description, help, 13, 400, muted, 0x10);
        var toggle = new Rect { Left = line.Right - Px(42), Right = line.Right, Top = rect.Bottom / 2 - Px(12), Bottom = rect.Bottom / 2 + Px(12) };
        if (focused) Rounded(draw.Dc, toggle.Inset(-Px(3)), accent, 15);
        if (focused) Rounded(draw.Dc, toggle.Inset(-Px(2)), background, 14);
        Rounded(draw.Dc, toggle, selected ? accent : offTrack, 12);
        if (selected && !highContrast) Rounded(draw.Dc, toggle.Inset(Px(1)), Palette(13, 0x605bd2), 11);
        var knob = toggle.Inset(Px(3));
        knob.Left += selected ? Px(18) : 0;
        knob.Right = knob.Left + Px(18);
        Rounded(draw.Dc, knob, !enabled ? muted : selected ? light : highContrast ? background : muted, 9);
    }

    private static string Caption(IntPtr window)
    {
        var text = new System.Text.StringBuilder(512);
        GetWindowText(window, text, text.Capacity);
        return text.ToString();
    }

    private void Focus(IntPtr dc, Rect rect, uint state, int color)
    {
        if ((state & 0x10) == 0 || (state & 0x100) != 0) return;
        rect.Left += Px(4);
        rect.Top += Px(4);
        rect.Right -= Px(4);
        rect.Bottom -= Px(4);
        SetTextColor(dc, color);
        DrawFocusRect(dc, ref rect);
    }

    private void DrawAction(DrawItem item)
    {
        var rect = item.Rect;
        var primary = item.Id == 1;
        var ink = primary ? accentInk : foreground;
        FillRect(item.Dc, ref rect, Brush(item.Dc, background));
        var pressed = (item.State & 1) != 0;
        var hot = hotButton == item.Window;
        var fill = primary ? Palette(13, pressed ? 0x9396ec : hot ? 0xc2c4ff : 0xadb0ff) : hot ? edge : hover;
        Rounded(item.Dc, rect, fill, 10);
        if (pressed) rect.Top += Px(2);
        var caption = rect;
        if (primary && !completed && !settingsOnly)
        {
            var arrow = rect;
            arrow.Left = rect.Right - Px(42);
            arrow.Right -= Px(14);
            Text(item.Dc, "\uE72A", arrow, 15, 400, ink, 0x25, true);
            caption.Right -= Px(19);
        }
        Text(item.Dc, Caption(item.Window), caption, 15, 600, ink, 0x25);
        Focus(item.Dc, rect, item.State, ink);
    }

    private void DrawThemePreview(DrawItem item)
    {
        var area = item.Rect;
        FillRect(item.Dc, ref area, Brush(item.Dc, sidebar));
        if (art.Paint(item.Dc, area.Right, area.Bottom) && completed) return;
        var y = Math.Max(Px(16), (area.Bottom - area.Right) / 4 - Px(16));
        DrawIconEx(item.Dc, Px(30), y, brand, Px(40), Px(40), 0, 0, 3);
        Text(item.Dc, "CoSkin", new Rect { Left = Px(83), Top = y, Right = area.Right, Bottom = y + Px(40) },
            29, 700, foreground, 0x24);
        var bottom = area.Bottom - y;
        Text(item.Dc, caption, new Rect { Left = Px(30), Top = bottom - Px(24), Right = area.Right, Bottom = bottom },
            14, 600, foreground, 0x24);
        Text(item.Dc, "v" + ProductVersion.Display, new Rect { Left = area.Right - Px(92), Right = area.Right - Px(30),
            Top = bottom - Px(24), Bottom = bottom }, 12, 400, muted, 0x24);
    }

    private int Px(int value) => (int)Math.Round(value * scale * dpi / 96d);
    private IntPtr Font(int size, int weight, bool icon = false)
    {
        if (!fonts.TryGetValue((Px(size), weight, icon), out var font))
            fonts[(Px(size), weight, icon)] = font = CreateFont(-Px(size), 0, 0, 0, weight, 0, 0, 0, 1, 0, 0, 4, 0, icon ? "Segoe MDL2 Assets" : "Segoe UI");
        return font;
    }
    private static nint Brush(nint dc, int color)
    {
        SetDCBrushColor(dc, color);
        return brush;
    }
    // Draw a single control at double resolution on low-DPI monitors. The
    // temporary surface is released immediately, including on early returns.
    private int scale = 1;
    private readonly struct Surface : IDisposable
    {
        private readonly SetupDrawing owner;
        private readonly nint target, buffer, bitmap, old;
        private readonly int width, height, previous;

        internal Surface(SetupDrawing owner, ref nint dc, ref Rect rect)
        {
            this.owner = owner;
            previous = owner.scale;
            owner.scale = 1;
            if (highContrast || owner.dpi >= 192 || rect.Left != 0 || rect.Top != 0) return;
            width = rect.Right;
            height = rect.Bottom;
            if (width <= 0 || height <= 0) return;
            target = dc;
            buffer = CreateCompatibleDC(dc);
            if (buffer == 0) return;
            bitmap = CreateCompatibleBitmap(dc, width * 2, height * 2);
            if (bitmap == 0) return;
            old = SelectObject(buffer, bitmap);
            if (old == 0) return;
            dc = buffer;
            owner.scale = 2;
            rect.Right *= 2;
            rect.Bottom *= 2;
        }
        public void Dispose()
        {
            owner.scale = previous;
            if (old != 0)
            {
                var mode = SetStretchBltMode(target, 4);
                StretchBlt(target, 0, 0, width, height, buffer, 0, 0, 2 * width, 2 * height, 0xcc0020);
                SetStretchBltMode(target, mode);
                SelectObject(buffer, old);
            }
            if (bitmap != 0) DeleteObject(bitmap);
            if (buffer != 0) DeleteDC(buffer);
        }
    }
    private void Rounded(nint dc, Rect rect, int color, int radius)
    {
        var pen = SelectObject(dc, GetStockObject(8));
        var previous = SelectObject(dc, Brush(dc, color));
        int d = 2 * Px(radius);
        RoundRect(dc, rect.Left, rect.Top, rect.Right + 1, rect.Bottom + 1, d, d);
        SelectObject(dc, previous);
        SelectObject(dc, pen);
    }
    [DllImport("gdi32.dll")] private static extern nint GetStockObject(int id);
    [DllImport("gdi32.dll")] private static extern bool RoundRect(nint dc, int left, int top, int right, int bottom, int width, int height);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleBitmap(nint dc, int width, int height);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint dc);
    [DllImport("gdi32.dll")] private static extern int SetStretchBltMode(nint dc, int mode);
    [DllImport("gdi32.dll")] private static extern bool StretchBlt(nint dc, int x, int y, int width, int height, nint source, int a, int b, int w, int h, int mode);
    private int Text(IntPtr dc, string value, Rect rect, int size, int weight, int color, uint flags, bool icon = false)
    {
        var old = SelectObject(dc, Font(size, weight, icon));
        SetBkMode(dc, 1);
        SetTextColor(dc, color);
        var height = DrawText(dc, value, value.Length, ref rect, flags | 0x800);
        SelectObject(dc, old);
        return height;
    }
    private static int Rgb(int value) => (value & 0xff) << 16 | (value & 0xff00) | (value >> 16 & 0xff);
    private static int Palette(int systemColor, int standard) => highContrast ? GetSysColor(systemColor) : Rgb(standard);
    private static bool HighContrastMode()
    {
        var contrast = new HighContrast { Size = (uint)Marshal.SizeOf<HighContrast>() };
        return SystemParametersInfo(0x0042, contrast.Size, ref contrast, 0) && (contrast.Flags & 1) != 0;
    }
    public void Dispose()
    {
        if (brand != IntPtr.Zero)
            BrandIcon.DestroyIcon(brand);
        art.Dispose();
        foreach (var resource in fonts.Values)
            DeleteObject(resource);
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left, Top, Right, Bottom;
        public readonly Rect Inset(int amount) => new() { Left = Left + amount, Top = Top + amount, Right = Right - amount, Bottom = Bottom - amount };
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct HighContrast
    {
        public uint Size, Flags; public IntPtr Scheme;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Header
    {
        public IntPtr Window; public UIntPtr Id; public uint Code;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct CustomDraw
    {
        public Header Header; public uint Stage; public IntPtr Dc; public Rect Rect; public UIntPtr Item; public uint State; public IntPtr Parameter;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct DrawItem
    {
        public uint Type, Id, Item, Action, State; public IntPtr Window, Dc; public Rect Rect; public UIntPtr Data;
    }
    [DllImport("user32.dll")] private static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int width, int height, uint step, IntPtr brush, uint flags);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SystemParametersInfo(uint action, uint parameter, ref HighContrast value, uint flags);
    [DllImport("user32.dll")] private static extern int GetSysColor(int index);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, System.Text.StringBuilder value, int count);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool InvalidateRect(IntPtr window, IntPtr rect, bool erase);
    [DllImport("user32.dll")] private static extern int FillRect(IntPtr dc, ref Rect rect, IntPtr brush);
    [DllImport("user32.dll")] private static extern bool DrawFocusRect(IntPtr dc, ref Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int DrawText(IntPtr dc, string text, int count, ref Rect rect, uint format);
    [DllImport("gdi32.dll")] private static extern int SetDCBrushColor(nint dc, int color);
    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateFont(int height, int width, int escapement, int orientation, int weight, uint italic, uint underline, uint strikeout, uint charset, uint precision, uint clip, uint quality, uint family, string name);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr resource);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr resource);
    [DllImport("gdi32.dll")] private static extern int SetBkMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] private static extern int SetTextColor(IntPtr dc, int color);
}
