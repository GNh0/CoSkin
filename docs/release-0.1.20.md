# CoSkin 0.1.20

## 한국어

춘식이 채팅과 컴퓨터 패널을 함께 열었을 때 중간 채팅 영역의 불투명 배경이 테마를 가리는 문제를 수정했습니다. 채팅 영역을 독립적으로 탐색하고 메시지·컴퓨터 미리보기·숨겨진 채팅의 배경은 보존합니다.

편집 초안을 자동 저장하고 테마 목록에서 복구할 수 있습니다. 창이 종료되거나 다시 연결돼도 완료된 초안을 보존하며, 종료된 창의 늦은 저장·삭제 요청은 거절합니다. 여러 창의 전송과 미디어 수명을 분리하고 원자적 저장 실패 때 화면과 저장소를 복원합니다.

게시자 서명을 검증한 화면 호환 규칙을 코어 업데이트와 독립적으로 받을 수 있습니다. 편집·미리보기 중에는 적용을 미루고, 설정에서 자동 수신을 끌 수 있습니다. 미디어 검증 캐시와 렌더링 책임도 분리했습니다.

## English

Fixed opaque center-chat backgrounds hiding the theme when Dot chat and its computer panel share the window. Chat panes are discovered independently while message cards, computer previews and inactive chats retain their paint.

Edits now have recoverable autosaved drafts. Completed drafts survive window closure and reconnection; late writes and deletes from closed windows are rejected. Per-window transfers and media ownership are isolated, and failed atomic commits restore the previous library and rendered state.

Publisher-signed UI compatibility updates are independent of core updates, defer during edits or previews, and have a separate opt-out setting. Media verification caching and rendering responsibilities are separated.

## 日本語

Dotチャットとコンピューターパネルの分割表示で、中央チャットの背景がテーマを隠す問題を修正しました。メッセージ・プレビュー・非表示チャットは保護します。

編集下書きの自動保存と復元、終了したウィンドウからの遅延保存・削除の拒否、ウィンドウ別メディア管理、保存失敗時の復元を追加しました。署名付き画面互換更新はコア更新とは独立し、編集中は延期され、設定で無効にできます。

## 简体中文

修复了Dot聊天与电脑面板分屏时中央聊天背景遮挡主题的问题，同时保留消息、电脑预览和隐藏聊天的原有显示。

新增编辑草稿自动保存与恢复，拒绝已关闭窗口的延迟写入和删除，隔离各窗口的媒体与传输，并在保存失败时恢复原状态。带发布者签名的界面兼容更新独立于核心更新，编辑时延后应用，可在设置中关闭。

## Validation

The split-chat regression fails before the fix and passes afterward. Automated coverage includes draft write/recovery races, closed-window ownership, signed compatibility updates, file replacement, media lifecycle and Windows build checks. 362 renderer tests, 614 C# host tests and 80 asset-storage checks passed, together with lint, type checking and the self-contained Windows x64 build. The packaged build was installed through the transactional installation path: preferences and theme bindings were preserved, installed hashes matched, and two native Codex windows connected with one background video playing. The supplied Dot screen has not been visually rechecked after this build.
