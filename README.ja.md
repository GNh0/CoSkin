<img src="assets/coskin.svg" alt="CoSkin" width="64">

# CoSkin

CoSkin は Windows 版 Codex のテーマエディターです。背景やアイコン、フォント、チャット画面をカスタマイズできます。テーマをプレビューして、アプリ全体、プロジェクト、チャットごとに適用できます。

[한국어](README.md) · [English](README.en.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

[Windows版](https://github.com/GNh0/CoSkin/releases/latest) · [テーマ形式](docs/theme-package-spec.md) · [依頼テンプレート](docs/theme-request-template.md) · [カスタム効果](docs/custom-effects.md) · [互換性](docs/support-matrix.md)

> **複数のアプリでテーマを使うには** [CoSkin Next 試験版](https://github.com/GNh0/CoSkin/releases/tag/v0.2.0-alpha.17)から Codex、Claude、Orca、T3 Code、Paseo、Antigravity 用のテーマを書き出せます。一度に一つのアプリに画像や動画を重ねられます。自動調整では、検出した文字や入力欄の周りで背景が薄くなります。T3 Code と Paseo では初期設定でウィンドウ全体を同じ濃さにします。検出できない文字には背景が濃く重なることがあります。Codex では会話の左右の余白やサイドバーだけにも表示できます。試験版の画面は韓国語です。Codex のパネル別の透明度やチャット別の設定には、以下の正式版をお使いください。

![テーマ一覧で標準テーマの Slate、Aurora、Paper を比較](docs/preview/library-ja.png)

## はじめに

1. [最新リリース](https://github.com/GNh0/CoSkin/releases/latest)のZIPを展開します。
2. **CoSkin.Loader.exe**を実行し、インストールオプションを選びます。
3. CodexとCoSkinを起動し、左側のアイコンバーから**CoSkin**を開きます。
4. テーマを読み込むか作成し、**プレビュー → 適用**を選びます。

CoSkinを先に起動するとトレイでCodexを待機します。デスクトップの**CoSkin**で単独起動するか、スタートメニューの**Codex + CoSkin**で両方を起動できます。開発ツールは不要です。

**Windows x64**で同じWindows権限を使用してください。原本の署名と実際の接続機能を確認します。現在のソースは**CoSkin 0.1.29**です。画面例のバージョンは[素材情報](docs/media/current/README.md)、独立した画面互換ホットフィックスは[互換性の設計](docs/app-compatibility.md)を参照してください。[対応環境](docs/support-matrix.md)もご確認ください。

## カスタマイズできること

| 機能 | 内容 |
| --- | --- |
| 背景 | PNG・JPEG・GIF・MP4・WebM、無音ループ、位置・フィット・不透明度・動画速度 |
| アイコンと行 | ナビゲーション、プロジェクト・チャット行の画像・色・枠線・装飾 |
| 読みやすさ | 自動文字色、手動の色・フォント・太さ、本文背景と動画の不透明度 |
| 効果 | ホバー・クリック・選択、開始・終了・ループ、静止プロファイル |
| 適用範囲 | アプリ全体・プロジェクト・チャット、同じ種類全体または個別項目 |
| ライブラリ | 階層フォルダー・タグ・お気に入り・検索・並べ替え・複数選択 |
| 共有と保存 | 読み込み・複製・書き出し、背景の原本保存・変換・ダウンロードキュー |
| 実行管理 | 接続・再生ウィンドウ数、共通メディア保存先、起動・終了・更新 |

## テーマの使用例

背景ごとにアイコンと行をデザインしました。**プロジェクトは枠付きカード**、**チャットは装飾を抑えた行**で見分けられます。

| 空とシャボン玉 | 雨の夜 | ささやく星 |
| :---: | :---: | :---: |
| ![空とシャボン玉](docs/media/current/aemeath-bubble-sky.png) | ![雨の夜](docs/media/current/aemeath-rainy-memories.png) | ![ささやく星](docs/media/current/aemeath-whispering-stars.png) |
| パール・シャボン玉・水色 | ネオン・雨・紫 | 金色の星・翼・軌道 |

![3つのアイコンとプロジェクト・チャット行](docs/media/current/aemeath-signatures.png)

<details>
<summary>動くテーマの例を見る</summary>

![エイメス・雨の夜 — 動画背景と行の効果](docs/media/current/aemeath-rainy-memories.webp)

*鳴潮エイメスの2D動画テーマ。実際のCoSkinレンダラーをサンプルの作業画面に適用しています。[画面について](docs/media/current/README.md)*

**空とシャボン玉**

![空とシャボン玉の動き](docs/media/current/aemeath-bubble-sky.webp)

**ささやく星**

![ささやく星の動き](docs/media/current/aemeath-whispering-stars.webp)

</details>

動画と静止画像の**効果なし**プロファイルがあります。非公式ファンテーマの例であり、インストーラー付属テーマの一覧ではありません。[素材情報](docs/media/current/ASSET-NOTES.md)

<details>
<summary>表情と体が動く追加2Dテーマ・青い共鳴</summary>

**青い共鳴**は目・口・頭・上半身・髪が動く2D原画動画に、水色の共鳴アイコンと波形の行装飾を合わせた例です。

![エイメス・青い共鳴の2Dアニメーション](docs/media/current/aemeath-blue-resonance.webp)

</details>

## 選択と整理

**プレビュー**は実際のCodexに表示し、**適用**で選んだ範囲に反映します。キャンセルすると元のテーマに戻ります。詳細では情報編集・複製・書き出し・背景抽出ができます。

| ライブラリ | 詳細 |
| :---: | :---: |
| ![現在の一覧](docs/media/current/theme-library.png) | ![現在の詳細](docs/media/current/theme-detail.png) |

フォルダーは**ダブルクリックまたはEnter**で開きます。パス・戻る・進む・上へ移動に対応します。フォルダー/ツリーとカード/一行表示は別々に切り替えられ、一行表示はメディアを読み込みません。

検索・タグ・お気に入り・並べ替え・下位フォルダー検索・複数選択に対応します。ドラッグは分類だけを変更します。**24/48/96件**表示とページ直接移動ができ、詳細から戻っても一覧位置を保持します。[一覧ガイド](docs/theme-library.md)

## 編集と読みやすさ

**編集**を選び、対象を**右クリック**します。背景・本文・入力欄・ボタン・プロジェクト・チャット行の画像、効果、文字を変更できます。同じ種類全体または**個別指定**を選べます。

明るい背景では**動画の不透明度を下げる**か**本文背景の不透明度を上げる**と読みやすくなります。自動文字色はコントラストを優先し、手動では色・インストール済みフォント・太さを指定できます。

<details>
<summary>動画・不透明度の編集画面</summary>

![動画、不透明度、再生速度の編集](docs/media/current/image-editor.png)

</details>

**保存**は変更を保管し、**適用**は選んだ範囲に反映します。複製はフォルダー・タグ・お気に入りを引き継ぎます。AIには[依頼テンプレート](docs/theme-request-template.md)と[ファイル仕様](docs/theme-package-spec.md)を渡してください。

## 動画背景と背景のみ表示

MP4・WebMは無音ループ再生します。**0.1～4倍速**、位置、**画面を埋める/画像全体を表示**、不透明度を調整できます。最小化から戻ると再生を再開します。動画は1ファイル**512MiB・10分**までで、解像度・長さ・デコードを検証します。

タイトルバーの**背景のみ表示**または**Alt+Shift+B**で作業画面を隠します。内蔵ブラウザーも隠す修正は**v0.1.18以降のmain**に含まれます。復元ボタン・同じショートカット・**Esc**で戻れます。

動かないGIFや効果はテーマとWindowsの**動きを減らす**設定を確認してください。大きいGIFはメモリーとスクロールに影響するため、長いアニメーションにはMP4・WebMを推奨します。

## 背景保存とダウンロード管理

**背景抽出 → 原本の品質で保存**は再圧縮せず保存します。JPG・PNG・MP4・WebM・GIF変換と**720p・1080p・元の解像度・任意サイズ**に対応します。

キューと**同時実行1～4件**を使用でき、同じ背景と設定は重複追加されません。CoSkin起動中は抽出画面を閉じても処理が続きます。[保存ガイド](docs/background-downloads.md)

## 実行・保存先の設定

トレイからテーマを切り替えるか**CoSkin設定**を開きます。

- **接続/動画再生数**：初期値5/2。接続は1～10、再生は接続数以内。アクティブ・最近使用した画面を優先し、最小化中は停止します。
- **開始時の挨拶を隠す**：新規チャットの挨拶を隠し、入力欄は残します。
- **共通メディア保存先**：パスと容量を表示。変更時はコピーとSHA256検証を行い、元のファイルを保管します。
- **Windowsログイン時に起動 / Codexと一緒に終了**：待機起動と最後の接続Codexに合わせた終了。
- **自動更新 / 手動確認**：GitHubの安定版を確認・インストールします。

メディアはSHA256で重複保存を避けます。一覧・リビジョン・設定は従来の保存先に残ります。描画に問題がある場合はトレイの**テーマを再読み込み**を使ってください。

<details>
<summary>現在の設定画面</summary>

![接続・再生数、挨拶、共通保存先](docs/media/current/runtime-settings.png)

</details>

## 詳細

[開発とビルド](docs/development.md) · [カスタム効果](docs/custom-effects.md) · [対応環境](docs/support-matrix.md) · [更新](docs/updates.md)

CoSkinソースのライセンスは未指定です。外部構成要素は[第三者通知](THIRD-PARTY-NOTICES.txt)をご覧ください。
