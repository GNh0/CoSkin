# CoSkin 0.1.21

## 한국어

Codex 26.1209 화면을 지원합니다. 아이콘 레일이 사라진 화면에서는 사이드바 목록에 CoSkin 버튼을 두고, 테마 목록이 레일 없이 열립니다. 메인 영역 배경이 가려지던 문제와 고정 스레드 아이콘 위치가 어긋나던 문제를 고쳤습니다.

CoSkin 코드는 Codex 페이지와 분리된 실행 공간에서 동작해 페이지 스크립트가 CoSkin 기능에 접근할 수 없습니다. 창마다 연결을 따로 관리하고, 새로고침·재연결 뒤에는 처음부터 다시 초기화해 왕복 응답으로 확인합니다. CoSkin 패널은 실제 사용자 입력만 받습니다.

저장소 정리는 이제 남아 있는 테마의 과거 저장본을 옮기지 않고, 예전 정리가 옮긴 저장본과 자산은 해시를 확인해 되돌립니다. 사용자 지정 자산 폴더에서도 필요한 자산은 되돌립니다. 저장소 전체가 온전할 때만 정리합니다.

Codex가 준비되기 전에 연 `.coskin` 파일은 메인 창이 준비될 때까지 기다렸다가 가져옵니다. 초안 저장을 확인하지 못하면 종료 전에 묻습니다. 큰 가져오기는 임시 파일로 처리하고, 화면 대상은 서명된 핫픽스로 끄거나 바꿀 수 있습니다.

## English

Supports the Codex 26.1209 layout. Without the icon rail, the CoSkin button sits in the sidebar list and the theme library opens without the rail. Fixed main-area backgrounds being covered and misplaced pinned-thread icons.

CoSkin runs in an execution world isolated from the Codex page, so page scripts cannot reach CoSkin. Each window has its own session; after a reload or reconnect, initialization restarts from scratch and is confirmed by a round trip. The CoSkin panel accepts only genuine user input.

Store cleanup no longer moves past versions of existing themes, and versions and assets an earlier cleanup moved are restored after hash checks, including in a custom asset folder. Cleanup runs only when the whole store checks out.

A `.coskin` file opened before Codex is ready now waits for a main window instead of failing. Exiting asks first when a draft could not be confirmed. Large imports stream through temporary files, and UI targets can be disabled or replaced by signed hotfixes.

## 日本語

Codex 26.1209の画面に対応しました。アイコンレールがない画面では、サイドバー一覧にCoSkinボタンを置き、テーマ一覧をレールなしで開きます。メイン領域の背景が隠れる問題と、固定スレッドのアイコン位置のずれを修正しました。

CoSkinはCodexページから分離された実行環境で動作し、ページのスクリプトからはアクセスできません。ウィンドウごとに接続を管理し、再読み込み後は初期化をやり直します。保存領域の整理は既存テーマの過去版を移動せず、以前の整理で移したファイルはハッシュを確認して戻します。Codexの準備前に開いた`.coskin`ファイルは、メインウィンドウの準備を待って取り込みます。

## 简体中文

支持Codex 26.1209界面。没有图标栏时，CoSkin按钮位于侧边栏列表中，主题列表无需图标栏即可打开。修复了主区域背景被遮挡和置顶会话图标错位的问题。

CoSkin在与Codex页面隔离的执行环境中运行，页面脚本无法访问CoSkin。每个窗口单独管理连接，重新加载后从头初始化。存储清理不再移动现有主题的历史版本，之前清理移走的文件经哈希校验后恢复。Codex就绪前打开的`.coskin`文件会等待主窗口就绪后导入。

## Validation

460 renderer tests, 936 C# host tests, 85 asset-storage checks and 25 poster-cache checks passed, together with lint, type checking, the protocol contract check and the self-contained Windows x64 build with a native module rebuilt from source. On Codex 26.1209 the page world could not see CoSkin, two reloads restored the background and video with no failures, and the library opened, navigated and closed with all themes intact. The installed build reported one isolated window and all six core UI targets found.
