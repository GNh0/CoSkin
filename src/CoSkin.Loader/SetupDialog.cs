using System.Globalization;
namespace CoSkin;

internal sealed record SetupChoices(RuntimePreferences Preferences, bool Associate, bool DesktopShortcut = true);
internal sealed record SetupLabels(string Title, string Subtitle, string Launch, string LaunchHelp, string Exit, string ExitHelp, string Updates, string UpdatesHelp, string Associate, string AssociateHelp, string Install, string Cancel);
internal static class SetupMessages
{
    internal static (string Heading, string Help, string Close) Completed(string locale) => locale.Split('-', '_')[0].ToLowerInvariant() switch
    {
        "ko" => ("설치 완료", "시작 메뉴에서 ‘Codex + CoSkin’을 실행하세요.\nCodex 사이드바의 CoSkin에서 테마를 선택할 수 있습니다.", "확인"),
        "ja" => ("インストールが完了しました", "スタートメニューで Codex + CoSkin を開き、Codex の左側の CoSkin からテーマを選べます。", "完了"),
        "zh" => ("安装完成", "从开始菜单打开 Codex + CoSkin，然后在 Codex 左侧的 CoSkin 中选择主题。", "完成"),
        _ => ("You're ready to start", "Open Codex + CoSkin from the Start menu. Choose CoSkin in the Codex sidebar to find your themes.", "Done")
    };
    internal static SetupLabels For(string locale) => locale.Split('-', '_')[0].ToLowerInvariant() switch
    {
        "ko" => new("CoSkin 설치", "현재 Windows 계정에만 설치합니다. 기존 테마와 설정은 유지됩니다.", "Codex와 함께 실행", "시작 메뉴의 ‘Codex + CoSkin’에만 적용됩니다.", "Codex와 함께 종료", "마지막 Codex 창을 닫으면 CoSkin도 종료합니다.", "CoSkin 자동 업데이트", "서명이 확인된 정식 버전만 설치합니다.", ".coskin 파일 연결", "파일을 열면 테마 보관함에 추가합니다.", "설치", "취소"),
        "ja" => new("CoSkinのインストール", "現在のユーザーのみにインストール。データは保持されます。", "専用ショートカットでCodexと起動", "Codex + CoSkinのみに適用。元のショートカットは変更しません。", "Codex終了時にCoSkinも終了", "最後の接続先を閉じると終了します。", "CoSkinの自動更新", "GitHubの署名済み安定版をインストールします。", ".coskinファイルの関連付け", "テーマ一覧に取り込みます。自動適用しません。", "インストール", "キャンセル"),
        "zh" => new("安装CoSkin", "仅为当前用户安装。保留主题与Codex数据。", "通过专用快捷方式随Codex启动", "仅适用于Codex + CoSkin，不更改原来的快捷方式。", "Codex退出时同时退出CoSkin", "最后一个连接目标退出后关闭，不会强制关闭Codex。", "自动更新CoSkin", "检查并安装GitHub上的签名稳定版本。", "关联.coskin文件", "打开文件时导入主题列表，不会自动应用。", "安装 CoSkin", "取消"),
        _ => new("Install CoSkin", "Install for this user only. Your themes and Codex data are preserved.", "Start with Codex from dedicated shortcut", "Applies only to Codex + CoSkin. Your original shortcut stays unchanged.", "Exit CoSkin when Codex closes", "Exit after the last Codex session ends.", "Automatic CoSkin updates", "Check and install signed stable releases from GitHub.", "Associate .coskin files", "Import themes without applying them automatically.", "Install CoSkin", "Cancel")
    };
}

/// <summary>Dialog units keep native keyboard, DPI and accessibility handling.</summary>
internal static class SetupDialog
{
    private delegate IntPtr DialogProcedure(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam);
    internal static void Completed(string? locale = null) => Show(new(), false, locale, true);

    internal static SetupChoices? Show(RuntimePreferences initial, bool associate, string? locale = null,
        bool completed = false, bool settingsOnly = false, bool allowStartup = true)
    {
        var language = locale ?? CultureInfo.CurrentUICulture.Name;
        var labels = SetupMessages.For(language);
        var done = SetupMessages.Completed(language);
        var title = settingsOnly ? ResidentMessages.Settings(language) : labels.Title;
        var height = (short)(completed ? 154 : settingsOnly ? 226 : 262);
        var template = new DialogTemplate(title, 482, height);
        template.Label(104, "CoSkin", 0, 0, 180, height, 13); // SS_OWNERDRAW
        if (completed)
        {
            template.Label(101, done.Heading, 200, 24, 268, 24);
            template.Label(102, done.Help, 200, 50, 263, 56);
            template.Action(1, done.Close, 372, 117, 90);
        }
        else
        {
            template.Label(105, settingsOnly ? ResidentMessages.SettingsOptions(language) : ResidentMessages.Options(language), 200, 12, 262, 16);
            template.Label(102, settingsOnly ? ResidentMessages.Waiting(language) : labels.Subtitle, 200, 30, 266, 21);
            if (settingsOnly) template.Choice(11, labels.Launch, labels.LaunchHelp, initial.LaunchWithCodex);
            template.Choice(16, ResidentMessages.Startup(language), ResidentMessages.StartupHelp(language), initial.StartAtSignIn);
            template.Choice(12, labels.Exit, labels.ExitHelp, initial.ExitWithCodex);
            if (!settingsOnly)
            {
                template.Choice(15, ResidentMessages.Desktop(language), ResidentMessages.DesktopHelp(language), true);
                template.Choice(14, labels.Associate, labels.AssociateHelp, associate);
            }
            template.Choice(13, labels.Updates, labels.UpdatesHelp, initial.AutomaticUpdates);
            var y = height - 33;
            if (!settingsOnly) template.Label(106, LaunchOptions.DefaultStore, 200, y, 102, 22);
            template.Action(2, labels.Cancel, 308, y, 56);
            template.Action(1, settingsOnly ? ResidentMessages.Save(language) : labels.Install, 370, y, 92);
        }
        using var drawing = new SetupDrawing(completed, settingsOnly, ResidentMessages.ThemeEditor(language));
        SetupChoices? result = null;
        IntPtr Handle(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam)
        {
            if (drawing.Handle(window, message, wParam, lParam) is { } painted) return painted;
            if (message == 0x0110) // WM_INITDIALOG
            {
                foreach (var id in template.Checked) CheckDlgButton(window, id, 1);
                if (!allowStartup) EnableWindow(GetDlgItem(window, 16), false);
                return 1;
            }
            var command = (int)(wParam.ToUInt64() & 0xffff);
            if (message != 0x0010 && !(message == 0x0111 && command is 1 or 2)) return 0;
            bool On(int id) => IsDlgButtonChecked(window, id) == 1;
            if (message == 0x0111 && command == 1 && !completed)
                result = new(initial with {
                    LaunchWithCodex = settingsOnly ? On(11) : initial.LaunchWithCodex,
                    ExitWithCodex = On(12), AutomaticUpdates = On(13), StartAtSignIn = On(16)
                }, On(14), On(15));
            EndDialog(window, result is null ? 0 : 1);
            return 1;
        }
        var previousDpi = SetThreadDpiAwarenessContext(-4);
        try
        {
            if (DialogBoxIndirectParam(GetModuleHandle(null), template.Build(), 0, Handle, 0) == -1)
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            return result;
        }
        finally { if (previousDpi != 0) SetThreadDpiAwarenessContext(previousDpi); }
    }

    private sealed class DialogTemplate(string title, short width, short height)
    {
        private readonly List<(int Id, string Text, int X, int Y, int W, int H, ushort Class, uint Style)> controls = [];
        private int row = 51;
        internal List<int> Checked { get; } = [];
        internal void Label(int id, string text, int x, int y, int w, int h, uint style = 13) =>
            controls.Add((id, text, x, y, w, h, 0x82, style));
        internal void Action(int id, string text, int x, int y, int w) =>
            controls.Add((id, text, x, y, w, 22, 0x80, 0x1000b));
        internal void Choice(int id, string text, string help, bool selected)
        {
            controls.Add((id, text + "\n" + help, 193, row, 276, 34, 0x80, 0x12023));
            row += 34;
            if (selected) Checked.Add(id);
        }

        // DLGTEMPLATE followed by DWORD-aligned DLGITEMTEMPLATE entries.
        internal byte[] Build()
        {
            using var bytes = new MemoryStream();
            using var writer = new BinaryWriter(bytes, Encoding.Unicode);
            void Text(string value) => writer.Write(Encoding.Unicode.GetBytes(value + '\0'));
            writer.Write(0x80c808c0u); // DS_CENTER, DS_SETFONT
            writer.Write(0u);
            writer.Write((ushort)controls.Count);
            writer.Write(0u);
            writer.Write(width);
            writer.Write(height);
            writer.Write(0u);
            Text(title);
            writer.Write((ushort)10);
            Text("Segoe UI");
            foreach (var (id, text, x, y, w, h, cls, style) in controls)
            {
                while (bytes.Length % 4 != 0) writer.Write((byte)0);
                writer.Write(0x50000000u | style);
                writer.Write(0u);
                foreach (var value in new[] { x, y, w, h, id, 0xffff, cls }) writer.Write((ushort)value);
                Text(text);
                writer.Write((ushort)0);
            }
            return bytes.ToArray();
        }
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string? name);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", EntryPoint = "DialogBoxIndirectParamW", SetLastError = true)] private static extern IntPtr DialogBoxIndirectParam(IntPtr instance, byte[] template, IntPtr parent, DialogProcedure procedure, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EndDialog(IntPtr window, IntPtr result);
    [DllImport("user32.dll")] private static extern bool EnableWindow(IntPtr window, bool enable);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] private static extern bool CheckDlgButton(IntPtr window, int id, uint check);
    [DllImport("user32.dll")] private static extern uint IsDlgButtonChecked(IntPtr window, int id);
}
