using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace CoSkin;

/// <summary>
/// CoSkin exits only when every window confirmed that its unsaved edits are
/// stored as a recoverable draft, or when the user explicitly chose to discard
/// them. A window that answers false, fails or times out has not confirmed.
/// </summary>
internal static class ExitDrafts
{
    /// <summary>True only for an explicit <c>true</c> answer.</summary>
    internal static bool Confirmed(JsonNode? reply) => reply is JsonValue value && value.TryGetValue<bool>(out var stored) && stored;

    /// <summary>Asks every window at once; returns how many did not confirm.</summary>
    internal static async Task<int> Persist<T>(IReadOnlyCollection<T> windows, Func<T, Task<JsonNode?>> persist, Action<T, Exception?> unconfirmed)
    {
        var results = await Task.WhenAll(windows.Select(async window =>
        {
            try
            {
                if (Confirmed(await persist(window))) return true;
                unconfirmed(window, null);
            }
            catch (Exception error) { unconfirmed(window, error); }
            return false;
        }));
        return results.Count(stored => !stored);
    }

    /// <summary>
    /// Whether exit may continue. <paramref name="confirmDiscard"/> is asked only
    /// when some window did not confirm, and only its explicit yes discards.
    /// </summary>
    internal static bool Decide(int unsaved, Func<int, bool> confirmDiscard)
    {
        if (unsaved == 0) return true;
        var discard = confirmDiscard(unsaved);
        DiagnosticLog.Record(discard ? "draft-exit-discarded" : "draft-exit-cancelled", reason: "windows=" + unsaved);
        return discard;
    }

    internal static string Prompt(string locale, int windows) => UiLocale.Normalize(locale) switch
    {
        "ko" => $"Codex 창 {windows}개의 편집 중인 내용을 초안으로 저장했는지 확인하지 못했습니다.\n\n지금 종료하면 저장하지 않은 편집 내용이 사라질 수 있습니다. 저장하지 않고 종료할까요?\n\n[아니요]를 누르면 CoSkin이 계속 실행됩니다. 편집기에서 저장한 뒤 다시 종료해 주세요.",
        "ja" => $"{windows}個のCodexウィンドウで編集中の内容を下書きとして保存できたか確認できませんでした。\n\n今終了すると、保存していない編集内容が失われる可能性があります。保存せずに終了しますか?\n\n[いいえ]を選ぶとCoSkinは実行を続けます。エディターで保存してから再度終了してください。",
        "zh-CN" => $"无法确认 {windows} 个 Codex 窗口中正在编辑的内容已保存为草稿。\n\n现在退出可能会丢失未保存的编辑内容。是否不保存并退出?\n\n选择[否]时 CoSkin 将继续运行。请在编辑器中保存后再退出。",
        _ => $"CoSkin could not confirm that the edits in {windows} Codex window(s) were saved as drafts.\n\nExiting now may lose unsaved edits. Exit without saving?\n\nChoose No to keep CoSkin running, save in the editor, then exit again."
    };

    /// <summary>A Yes/No warning whose default is No: Enter keeps CoSkin and the edits.</summary>
    internal static bool AskDiscard(string locale, int windows) =>
        MessageBox(IntPtr.Zero, Prompt(locale, windows), "CoSkin", MbYesNo | MbIconWarning | MbDefaultButton2 | MbSetForeground | MbTopmost) == IdYes;

    private const uint MbYesNo = 0x4, MbIconWarning = 0x30, MbDefaultButton2 = 0x100, MbSetForeground = 0x10000, MbTopmost = 0x40000;
    private const int IdYes = 6;
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBox(IntPtr window, string text, string caption, uint type);
}
