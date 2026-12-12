// @ts-check
import { panelMessages } from "./panel-messages.js";
import { controlMessages } from "./control-messages.js";
import { applicationLocale } from "./locale.js";
export const messages = {
  ko: {
    fontFamily: "글꼴",
    fontDefault: "Codex 기본 글꼴",
    fontHint:
      "이 컴퓨터에 설치된 글꼴 이름을 입력하세요. 비워 두면 기본 글꼴을 사용합니다.",
    fontWeight: "글자 굵기",
    autoTextColor: "글자색 자동 맞춤",
    autoTextHint:
      "테마 색은 은은하게 반영하고 글자 대비를 우선합니다. 밝은 GIF·영상에서도 읽히도록 필요하면 글자 뒤 배경을 더 진하게 표시합니다. 코드·상태 색상은 유지합니다.",
    textColorMode: "글자색 설정",
    textColorTheme: "테마 설정 따르기",
    textColorManual: "직접 지정",
    assetRecommended: "권장 {size}px · 비율 {ratio}",
    assetCurrent: "현재 영역 {width} × {height}px",
    assetAnimated:
      "GIF 권장 {size}px 이하, 짧은 반복 구간 · 긴 고화질 배경은 MP4·WebM 추천",
    assetFitHint:
      "영역 채우기는 가장자리가 잘릴 수 있습니다. 전체 이미지를 보려면 비율 유지를 선택하세요.",
    favorites: "즐겨찾기",
    favoriteTheme: "{name} 즐겨찾기 추가",
    unfavoriteTheme: "{name} 즐겨찾기 해제",
    group: "폴더",
    tags: "태그",
    organizationTitle: "내 테마 정리",
    organizationHint:
      "태그를 한 줄에 하나씩 입력하세요. 분류를 바꿔도 테마와 적용 상태는 유지됩니다.",
    tagsPlaceholder: "러브코미디\nGIF\n치카댄스",
    saveOrganization: "분류 저장",
    ungrouped: "미분류",
    allGroups: "전체 테마",
    allTags: "모든 태그",
    filterGroup: "폴더 필터",
    filterTag: "태그 필터",
    manageGroups: "폴더 관리",
    newGroup: "폴더 만들기",
    groupName: "폴더 이름",
    renameGroup: "폴더 저장",
    deleteGroupPrompt:
      "“{name}” 폴더를 삭제할까요? 직접 들어 있는 테마는 미분류로 보존하고 하위 폴더는 상위 폴더로 올립니다.",
    clearFilters: "필터 초기화",
    firstPage: "처음",
    lastPage: "마지막",
    pageNumber: "{page}페이지",
    pageStatus: "{page} / {pages}페이지 · {count}개 결과",
    jumpToPage: "이동할 페이지 번호",
    goToPage: "이동",
    searchOptions: "{label} 검색",
    optionPages: "{label} 선택 목록 페이지",
    noOptions: "일치하는 항목이 없습니다",
    librarySearch: "이름·캐릭터·스킨·유형 검색",
    libraryFilters: "필터",
    libraryOptions: "보기·관리",
    removeLibraryFilter: "{value} 조건 해제",
    sortThemes: "테마 정렬",
    sortLibrary: "목록 순서",
    sortNameAsc: "이름 오름차순",
    sortNameDesc: "이름 내림차순",
    sortFavorites: "즐겨찾기 먼저",
    sortGroup: "폴더·이름 순",
    pageSize: "페이지당 테마 수",
    pageSizeOption: "{count}개씩 보기",
    resultCount: "전체 {total}개 중 {count}개 결과",
    characterLabel: "캐릭터",
    skinLabel: "캐릭터 스킨",
    themeTypeLabel: "테마 유형",
    allValues: "모두",
    selectThemes: "선택하여 정리",
    selectTheme: "{name} 선택",
    noResultsHint:
      "검색어를 바꾸거나 필터를 초기화하세요. 여러 검색어는 모두 일치하는 테마를 찾습니다.",
    searchGroups: "관리할 폴더 검색",
    noGroups: "일치하는 폴더가 없습니다",
    groupPages: "폴더 관리 페이지",
    folderParent: "상위 폴더",
    rootFolder: "최상위",
    folderBrowserTitle: "폴더 탐색 · {name}",
    searchFolders: "폴더 트리 검색",
    folderNavigation: "폴더 트리",
    expandFolder: "{name} 하위 폴더 펼치기",
    collapseFolder: "{name} 하위 폴더 접기",
    folderPages: "폴더 트리 페이지",
    includeSubfolders: "하위 폴더 테마도 포함",
    explorerHome: "폴더 홈",
    explorerNavigation: "폴더 탐색 이동",
    explorerPath: "현재 폴더 경로",
    explorerBack: "뒤로",
    explorerForward: "앞으로",
    explorerUp: "상위 폴더",
    explorerView: "탐색 방식",
    explorerDisplay: "표시 방식",
    explorerFolderView: "폴더 보기",
    explorerTreeView: "트리 보기",
    explorerPreview: "미리보기 카드",
    explorerList: "한 줄 목록",
    explorerSidebar: "폴더 사이드바",
    explorerContents: "폴더와 테마 내용",
    explorerHint:
      "폴더는 더블클릭 또는 Enter로 열고, 테마는 클릭해 관리하세요. 테마를 폴더로 끌어 옮길 수 있습니다.",
    explorerFolderLabel: "폴더 · {name}",
    explorerFolderContents: "폴더 {folders}개 · 직접 테마 {themes}개",
    explorerResultCount: "폴더 {folders}개 · 테마 {themes}개",
    explorerEmptyFolder: "이 폴더가 비어 있습니다",
    explorerEmptyFolderHint:
      "하위 폴더를 만들거나 다른 위치의 테마를 이 폴더로 옮겨 보세요.",
    explorerInvalidDrop:
      "현재 목록의 테마만 폴더로 옮길 수 있습니다. 다시 선택해 끌어 주세요.",
    explorerSameFolder: "선택한 테마가 이미 이 폴더에 있습니다.",
    newSubfolder: "현재 폴더 아래 만들기",
    folderCountHint:
      "폴더 옆 숫자는 하위 폴더를 포함한 테마 수입니다. 마우스를 올리면 직접 들어 있는 개수도 보입니다.",
    folderCountDetail: "직접 {direct}개 · 하위 포함 {total}개",
    noFolders: "표시할 폴더가 없습니다",
    batchMissingGroup: "선택한 폴더가 없습니다. 폴더를 다시 선택하세요.",
    batchTagLength: "태그는 제어 문자 없이 48자 이하로 입력하세요.",
    batchTagLimit:
      "“{name}”의 태그가 24개를 초과합니다. 기존 태그를 먼저 정리하세요.",
    batchProgress: "{total}개 중 {count}개 분류 저장 중",
    batchFailed: "{total}개 중 {count}개 저장 후 중단했습니다: {error}",
    batchSaved: "{count}개의 테마 분류를 저장했습니다.",
    batchRecovered:
      "연결 응답을 다시 확인하여 {count}개의 테마 분류 상태를 확인했습니다.",
    batchUncertain:
      "저장 상태를 확인하지 못했습니다. 목록을 다시 연 뒤 분류를 확인하세요: {error}",
    batchSizeLimit:
      "한 번에 2048개까지 정리할 수 있습니다. 선택 개수를 줄이세요.",
    batchPayloadLimit:
      "분류 정보가 4MiB를 초과합니다. 선택 개수나 추가할 태그를 줄이세요.",
    batchOrganization: "선택한 테마 일괄 정리",
    selectedCount: "{count}개 선택",
    selectPage: "이 페이지 선택",
    deselectPage: "이 페이지 선택 해제",
    selectResults: "검색 결과 {count}개 모두 선택",
    clearSelection: "전체 선택 해제",
    hiddenSelection: "현재 검색 결과 밖의 선택 {count}개도 함께 정리합니다.",
    batchFavorite: "즐겨찾기 추가",
    batchUnfavorite: "즐겨찾기 해제",
    batchMove: "선택한 폴더로 이동",
    batchAddTags: "태그 추가",
    batchTagsPlaceholder: "추가할 태그를 한 줄에 하나씩 입력",
    batchNoTags: "추가할 태그를 입력하세요.",
    batchHint:
      "페이지와 검색을 바꿔도 선택은 유지됩니다. 분류 변경은 테마 파일과 적용 상태를 유지합니다.",
    scope: "적용 범위",
    global: "전체",
    project: "프로젝트",
    thread: "채팅",
    library: "테마스킨 목록",
    tagline: "나만의 Codex를 만들어 보세요.",
    create: "+ 테마 만들기",
    import: "가져오기",
    requestTheme: "테마 요청문",
    requestPromptLabel: "AI에게 보낼 CoSkin 테마 요청문",
    requestPromptHint: "대괄호 부분을 고친 뒤 복사해서 AI에게 보내세요.",
    copyPrompt: "요청문 복사",
    copiedPrompt: "요청문을 복사했습니다.",
    copyPromptFailed:
      "자동 복사에 실패했습니다. 선택된 내용을 Ctrl+C로 복사하세요.",
    resetPrompt: "기본 문구로 되돌리기",
    requestPromptTemplate: `CoSkin은 Windows용 Codex 데스크톱 앱에 독립적으로 연결되는 테마 관리자입니다. 원래 Codex 앱 파일을 직접 수정하지 않고, 배경·사이드바·프로젝트/채팅 행·입력창 등을 꾸밉니다. 테마 교환 파일인 .coskin은 manifest.json, theme.json, 자산 파일을 담는 ZIP 기반 패키지입니다.

먼저 https://github.com/GNh0/CoSkin 의 README와 https://github.com/GNh0/CoSkin/blob/main/docs/theme-package-spec.md 를 읽고 현재 설치된 버전의 실제 지원 대상과 형식을 확인해 주세요. 문서와 실제 .coskin 예제 모두에 접근할 수 없다면 형식을 추측해 패키지를 만들지 말고 필요한 자료를 요청해 주세요.

아래 조건으로 새 테마를 제작해 주세요. 실행 가능한 환경이라면 완성된 테마를 실제로 가져와 미리보기·적용까지 검증하고, 확인하지 못한 부분은 밝혀 주세요.

테마 이름: [이름]
콘셉트·분위기: [예: 차분한 밤바다]
참고 이미지·영상: [첨부 파일·경로·링크 또는 없음]
배경 종류: [정지 이미지 / GIF / 무음 반복 MP4·WebM / 없음]
배경 구도: [전체 보이기 / 영역 채우기], 중요 피사체 위치 [위치]
색감·밝기: [원하는 색과 밝기]
움직임·반복 방식: [원하는 동작과 속도]
적용 범위: [앱 전체 / 프로젝트 / 채팅]
영역별 요청: 상단 컨트롤 [설정], 왼쪽 사이드바 [설정], 프로젝트 행 [설정], 채팅 행 [설정], 본문 [설정], 입력창 [설정]
피할 점: [원치 않는 색·효과·가림]

기본 컨트롤과 글자·버튼이 읽히게 하고, 프로젝트 행과 채팅 행을 구분해 주세요. 배경이 창 모서리 밖으로 삐져나오지 않게 맞춰 주세요. 참고 미디어 원본은 보존해 주세요. 가져올 수 있는 .coskin 파일과 미리보기 이미지를 제공하고, 실제 적용 화면에서 구도·모서리·영상 반복을 확인한 결과를 알려 주세요.`,
    search: "테마스킨 검색",
    count: "{count}개의 테마",
    detail: "{name} 상세보기",
    applied: "현재 적용 중",
    skin: "Codex 테마스킨",
    apply: "적용",
    preview: "미리보기",
    delete: "삭제",
    empty: "첫 테마를 만들어 보세요",
    noResults: "검색 결과가 없습니다",
    emptyDescription: "테마를 만들거나 .coskin 파일을 가져오세요.",
    previous: "이전",
    next: "다음",
    pages: "목록 페이지",
    back: "← 테마스킨 목록",
    description: "직접 만드는 Codex 테마스킨",
    edit: "편집",
    author: "제작자 · {name}",
    images: "이미지 {count}개",
    export: "내보내기",
    duplicate: "복제",
    close: "Codex 화면으로",
    loadingPreview: "미리보기 준비 중",
    previewUnavailable: "미리보기를 불러올 수 없습니다",
    previewAlt: "예시 프로젝트와 채팅으로 만든 테마 미리보기",
    previewFailed: "테마 미리보기를 준비하지 못했습니다. 다시 열어 주세요.",
    sampleProject: "예시 프로젝트",
    sampleChat: "예시 채팅",
    samplePrompt: "무엇을 만들까요?",
    sampleComposer: "예시 작성창",
  },
  en: {
    fontFamily: "Font family",
    fontDefault: "Codex default font",
    fontHint:
      "Enter a font installed on this computer. Leave empty to use the default font.",
    fontWeight: "Font weight",
    autoTextColor: "Match text colors automatically",
    autoTextHint:
      "Prioritize readable text with a subtle theme tint. Bright GIF and video scenes may need a stronger surface behind text. Code and status colors stay unchanged.",
    textColorMode: "Text color",
    textColorTheme: "Follow theme settings",
    textColorManual: "Choose manually",
    assetRecommended: "Recommended {size}px · {ratio}",
    assetCurrent: "Current region {width} × {height}px",
    assetAnimated:
      "GIF: {size}px or smaller, short loops · MP4/WebM for long high-quality backgrounds",
    assetFitHint:
      "Cover may crop the edges. Choose Contain to show the entire image.",
    favorites: "Favorites",
    favoriteTheme: "Favorite {name}",
    unfavoriteTheme: "Unfavorite {name}",
    group: "Folder",
    tags: "Tags",
    organizationTitle: "Organize your theme",
    organizationHint:
      "Enter one tag per line. Organization preserves the theme and its applied state.",
    tagsPlaceholder: "Romcom\nGIF\nChika dance",
    saveOrganization: "Save organization",
    ungrouped: "Ungrouped",
    allGroups: "All themes",
    allTags: "All tags",
    filterGroup: "Filter by folder",
    filterTag: "Filter by tag",
    manageGroups: "Manage folders",
    newGroup: "Create folder",
    groupName: "Folder name",
    renameGroup: "Save folder",
    deleteGroupPrompt:
      "Delete “{name}”? Its direct themes become ungrouped and its child folders move to its parent.",
    clearFilters: "Clear filters",
    firstPage: "First",
    lastPage: "Last",
    pageNumber: "Page {page}",
    pageStatus: "Page {page} / {pages} · {count} results",
    jumpToPage: "Page number to open",
    goToPage: "Go",
    searchOptions: "Search {label}",
    optionPages: "{label} picker pages",
    noOptions: "No matching options",
    librarySearch: "Search name, character, skin, or type",
    libraryFilters: "Filters",
    libraryOptions: "View and organize",
    removeLibraryFilter: "Remove filter: {value}",
    sortThemes: "Sort themes",
    sortLibrary: "Library order",
    sortNameAsc: "Name ascending",
    sortNameDesc: "Name descending",
    sortFavorites: "Favorites first",
    sortGroup: "Folder, then name",
    pageSize: "Themes per page",
    pageSizeOption: "{count} per page",
    resultCount: "{count} results out of {total} themes",
    characterLabel: "Character",
    skinLabel: "Character skin",
    themeTypeLabel: "Theme type",
    allValues: "All",
    selectThemes: "Select to organize",
    selectTheme: "Select {name}",
    noResultsHint:
      "Try a different search or clear the filters. Multiple search terms must all match.",
    searchGroups: "Search folders to manage",
    noGroups: "No matching folders",
    groupPages: "Folder manager pages",
    folderParent: "Parent folder",
    rootFolder: "Root",
    folderBrowserTitle: "Browse folders · {name}",
    searchFolders: "Search folder tree",
    folderNavigation: "Folder tree",
    expandFolder: "Expand {name}",
    collapseFolder: "Collapse {name}",
    folderPages: "Folder tree pages",
    includeSubfolders: "Include themes in subfolders",
    explorerHome: "Folder home",
    explorerNavigation: "Folder navigation",
    explorerPath: "Current folder path",
    explorerBack: "Back",
    explorerForward: "Forward",
    explorerUp: "Up",
    explorerView: "Browse view",
    explorerDisplay: "Display style",
    explorerFolderView: "Folder view",
    explorerTreeView: "Tree view",
    explorerPreview: "Preview cards",
    explorerList: "One-line list",
    explorerSidebar: "Folder sidebar",
    explorerContents: "Folder and theme contents",
    explorerHint:
      "Open folders with a double-click or Enter. Click a theme to manage it, or drag themes into a folder to move them.",
    explorerFolderLabel: "Folder · {name}",
    explorerFolderContents: "{folders} folders · {themes} direct themes",
    explorerResultCount: "{folders} folders · {themes} themes",
    explorerEmptyFolder: "This folder is empty",
    explorerEmptyFolderHint:
      "Create a subfolder or move themes here from another location.",
    explorerInvalidDrop:
      "Only themes from this library can be moved. Select them and drag again.",
    explorerSameFolder: "The selected themes are already in this folder.",
    newSubfolder: "Create a subfolder here",
    folderCountHint:
      "Folder counts include subfolders. Hover to see the direct count too.",
    folderCountDetail: "{direct} direct · {total} including subfolders",
    noFolders: "No folders to display",
    batchMissingGroup:
      "The selected folder is unavailable. Choose a folder again.",
    batchTagLength:
      "Tags must be at most 48 characters without control characters.",
    batchTagLimit:
      "“{name}” would exceed 24 tags. Organize its existing tags first.",
    batchProgress: "Saving organization: {count} of {total}",
    batchFailed: "Stopped after saving {count} of {total}: {error}",
    batchSaved: "Saved organization for {count} themes.",
    batchRecovered:
      "Refreshed the connection and verified organization for {count} themes.",
    batchUncertain:
      "The save state could not be verified. Reopen the library and check organization: {error}",
    batchSizeLimit:
      "Organize at most 2048 themes at once. Reduce your selection.",
    batchPayloadLimit:
      "Organization data exceeds 4MiB. Select fewer themes or add fewer tags.",
    batchOrganization: "Organize selected themes",
    selectedCount: "{count} selected",
    selectPage: "Select this page",
    deselectPage: "Deselect this page",
    selectResults: "Select all {count} results",
    clearSelection: "Clear selection",
    hiddenSelection:
      "Also organizing {count} selected themes outside the current results.",
    batchFavorite: "Add to favorites",
    batchUnfavorite: "Remove from favorites",
    batchMove: "Move to selected folder",
    batchAddTags: "Add tags",
    batchTagsPlaceholder: "Enter one tag to add per line",
    batchNoTags: "Enter tags to add.",
    batchHint:
      "Selection stays across pages and searches. Organization preserves theme files and applied state.",
    scope: "Apply to",
    global: "All",
    project: "Project",
    thread: "Chat",
    library: "Theme library",
    tagline: "Make Codex your own.",
    create: "+ Create theme",
    import: "Import",
    requestTheme: "Request a theme",
    requestPromptLabel: "CoSkin theme request for an AI assistant",
    requestPromptHint:
      "Edit the bracketed fields, then copy this request to your AI assistant.",
    copyPrompt: "Copy request",
    copiedPrompt: "Request copied.",
    copyPromptFailed:
      "Automatic copy failed. Press Ctrl+C to copy the selected text.",
    resetPrompt: "Reset template",
    requestPromptTemplate: `CoSkin is an independent theme manager for the Windows Codex desktop app. It styles backgrounds, sidebars, project and chat rows, and the composer without directly modifying the original Codex app files. A .coskin exchange file is a ZIP-based package containing manifest.json, theme.json, and assets.

First read the README at https://github.com/GNh0/CoSkin and the package specification at https://github.com/GNh0/CoSkin/blob/main/docs/theme-package-spec.md, then check the actual supported targets and format of the installed version. If neither the docs nor a real .coskin example is available, do not guess the package format; ask for the missing material.

Create a new theme with the requirements below. If the environment allows it, import the finished theme and verify its preview and applied appearance; clearly state what you could not verify.

Theme name: [name]
Concept and mood: [for example, a quiet seaside evening]
Reference images or video: [attached files, paths, links, or none]
Background media: [still image / GIF / muted looping MP4/WebM / none]
Background framing: [show entire image / fill region], important subject position [position]
Colors and brightness: [preferences]
Motion and loop: [movement and speed]
Apply to: [whole app / project / chat]
Areas: top controls [style], left sidebar [style], project rows [style], chat rows [style], main content [style], composer [style]
Avoid: [unwanted colors, effects, or occlusion]

Keep native controls, text, and buttons readable. Make project and chat rows distinguishable, and fit the background to the window corners. Preserve the original reference media. Deliver an importable .coskin file and a preview image, then report the results of checking framing, corners, and video looping in the applied theme.`,
    search: "Search themes",
    count: "{count} themes",
    detail: "View {name}",
    applied: "Currently applied",
    skin: "Codex theme",
    apply: "Apply",
    preview: "Preview",
    delete: "Delete",
    empty: "Create your first theme",
    noResults: "No themes found",
    emptyDescription: "Create a theme or import a .coskin file.",
    previous: "Previous",
    next: "Next",
    pages: "Library pages",
    back: "← Theme library",
    description: "A custom theme for Codex",
    edit: "Edit",
    author: "Created by {name}",
    images: "{count} images",
    export: "Export",
    duplicate: "Duplicate",
    close: "Return to Codex",
    loadingPreview: "Preparing preview",
    previewUnavailable: "Preview unavailable",
    previewAlt: "Theme preview with sample projects and chats",
    previewFailed:
      "The theme preview could not be prepared. Reopen it to try again.",
    sampleProject: "Sample project",
    sampleChat: "Sample chat",
    samplePrompt: "What will you create?",
    sampleComposer: "Sample composer",
  },
  ja: {
    fontFamily: "フォント",
    fontDefault: "Codexの標準フォント",
    fontHint:
      "このパソコンにインストールされたフォント名を入力してください。空欄は標準フォントです。",
    fontWeight: "文字の太さ",
    autoTextColor: "文字色を自動調整",
    autoTextHint:
      "テーマ色を控えめに反映し、文字の読みやすさを優先します。明るいGIF・動画では必要に応じて文字の背面を濃くします。コード・状態色は維持します。",
    textColorMode: "文字色の設定",
    textColorTheme: "テーマ設定に従う",
    textColorManual: "手動で指定",
    assetRecommended: "推奨 {size}px · 比率 {ratio}",
    assetCurrent: "現在の領域 {width} × {height}px",
    assetAnimated:
      "GIFは {size}px 以下の短いループを推奨。長い高画質背景にはMP4・WebMがおすすめです。",
    assetFitHint:
      "領域を埋めると端が切れる場合があります。全体を表示するには比率を維持を選びます。",
    favorites: "お気に入り",
    favoriteTheme: "{name} をお気に入りに追加",
    unfavoriteTheme: "{name} のお気に入りを解除",
    group: "フォルダー",
    tags: "タグ",
    organizationTitle: "テーマを整理",
    organizationHint:
      "タグは一行に一つ入力してください。分類を変更してもテーマと適用状態は保持されます。",
    tagsPlaceholder: "ラブコメ\nGIF\nチカダンス",
    saveOrganization: "分類を保存",
    ungrouped: "未分類",
    allGroups: "すべてのテーマ",
    allTags: "すべてのタグ",
    filterGroup: "フォルダーで絞り込む",
    filterTag: "タグで絞り込む",
    manageGroups: "フォルダー管理",
    newGroup: "フォルダーを作成",
    groupName: "フォルダー名",
    renameGroup: "フォルダーを保存",
    deleteGroupPrompt:
      "「{name}」を削除しますか？直接含むテーマは未分類となり、子フォルダーは親へ移動します。",
    clearFilters: "絞り込みを解除",
    firstPage: "最初",
    lastPage: "最後",
    pageNumber: "{page}ページ",
    pageStatus: "{page} / {pages}ページ · {count}件",
    jumpToPage: "移動先のページ番号",
    goToPage: "移動",
    searchOptions: "{label}を検索",
    optionPages: "{label}の選択ページ",
    noOptions: "一致する項目がありません",
    librarySearch: "名前・キャラクター・スキン・種類を検索",
    libraryFilters: "絞り込み",
    libraryOptions: "表示・整理",
    removeLibraryFilter: "{value} の絞り込みを解除",
    sortThemes: "テーマの並び順",
    sortLibrary: "一覧の順序",
    sortNameAsc: "名前の昇順",
    sortNameDesc: "名前の降順",
    sortFavorites: "お気に入りを先に",
    sortGroup: "フォルダー・名前順",
    pageSize: "ページごとのテーマ数",
    pageSizeOption: "{count}件ずつ表示",
    resultCount: "全{total}件中{count}件",
    characterLabel: "キャラクター",
    skinLabel: "キャラクタースキン",
    themeTypeLabel: "テーマの種類",
    allValues: "すべて",
    selectThemes: "選択して整理",
    selectTheme: "{name}を選択",
    noResultsHint:
      "検索語を変えるか、絞り込みを解除してください。複数の検索語はすべて一致する必要があります。",
    searchGroups: "管理するフォルダーを検索",
    noGroups: "一致するフォルダーがありません",
    groupPages: "フォルダー管理ページ",
    folderParent: "親フォルダー",
    rootFolder: "最上位",
    folderBrowserTitle: "フォルダー一覧 · {name}",
    searchFolders: "フォルダーツリーを検索",
    folderNavigation: "フォルダーツリー",
    expandFolder: "{name}を展開",
    collapseFolder: "{name}を折りたたむ",
    folderPages: "フォルダーツリーのページ",
    includeSubfolders: "子フォルダーのテーマも含む",
    explorerHome: "フォルダーホーム",
    explorerNavigation: "フォルダー移動",
    explorerPath: "現在のフォルダーパス",
    explorerBack: "戻る",
    explorerForward: "進む",
    explorerUp: "親フォルダーへ",
    explorerView: "閲覧方式",
    explorerDisplay: "表示形式",
    explorerFolderView: "フォルダー表示",
    explorerTreeView: "ツリー表示",
    explorerPreview: "プレビューカード",
    explorerList: "一行リスト",
    explorerSidebar: "フォルダーサイドバー",
    explorerContents: "フォルダーとテーマの内容",
    explorerHint:
      "フォルダーはダブルクリックまたはEnterで開きます。テーマをクリックして管理するか、フォルダーへドラッグして移動できます。",
    explorerFolderLabel: "フォルダー · {name}",
    explorerFolderContents: "フォルダー{folders}件 · 直属テーマ{themes}件",
    explorerResultCount: "フォルダー{folders}件 · テーマ{themes}件",
    explorerEmptyFolder: "このフォルダーは空です",
    explorerEmptyFolderHint:
      "子フォルダーを作成するか、別の場所からテーマを移動してください。",
    explorerInvalidDrop:
      "このライブラリのテーマのみ移動できます。選択してもう一度ドラッグしてください。",
    explorerSameFolder: "選択したテーマは既にこのフォルダーにあります。",
    newSubfolder: "ここに子フォルダーを作成",
    folderCountHint:
      "数字は子フォルダーを含むテーマ数です。マウスを重ねると直接含む数も表示します。",
    folderCountDetail: "直接{direct}件 · 子を含む{total}件",
    noFolders: "表示するフォルダーがありません",
    batchMissingGroup:
      "選択したフォルダーがありません。もう一度選択してください。",
    batchTagLength: "タグは制御文字を含めず48文字以内で入力してください。",
    batchTagLimit:
      "「{name}」のタグが24個を超えます。既存のタグを先に整理してください。",
    batchProgress: "{total}件中{count}件の分類を保存中",
    batchFailed: "{total}件中{count}件を保存して停止しました: {error}",
    batchSaved: "{count}件のテーマ分類を保存しました。",
    batchRecovered:
      "接続を再確認し、{count}件のテーマ分類の状態を確認しました。",
    batchUncertain:
      "保存状態を確認できませんでした。一覧を開き直して分類を確認してください: {error}",
    batchSizeLimit:
      "一度に整理できるテーマは2048件までです。選択を減らしてください。",
    batchPayloadLimit:
      "分類情報が4MiBを超えます。選択するテーマや追加するタグを減らしてください。",
    batchOrganization: "選択したテーマを一括整理",
    selectedCount: "{count}件を選択",
    selectPage: "このページを選択",
    deselectPage: "このページの選択を解除",
    selectResults: "検索結果{count}件をすべて選択",
    clearSelection: "すべての選択を解除",
    hiddenSelection: "現在の検索結果に含まれない選択{count}件も整理します。",
    batchFavorite: "お気に入りに追加",
    batchUnfavorite: "お気に入りを解除",
    batchMove: "選択したフォルダーに移動",
    batchAddTags: "タグを追加",
    batchTagsPlaceholder: "追加するタグを一行に一つ入力",
    batchNoTags: "追加するタグを入力してください。",
    batchHint:
      "ページと検索を変えても選択は保持されます。分類を変更してもテーマファイルと適用状態は保持されます。",
    scope: "適用範囲",
    global: "全体",
    project: "プロジェクト",
    thread: "チャット",
    library: "テーマスキン一覧",
    tagline: "自分だけの Codex を作りましょう。",
    create: "+ テーマを作成",
    import: "読み込む",
    requestTheme: "テーマを依頼",
    requestPromptLabel: "AIに送るCoSkinテーマの依頼文",
    requestPromptHint:
      "角括弧の項目を編集してから、AIに依頼文を送ってください。",
    copyPrompt: "依頼文をコピー",
    copiedPrompt: "依頼文をコピーしました。",
    copyPromptFailed:
      "自動コピーに失敗しました。選択された文章をCtrl+Cでコピーしてください。",
    resetPrompt: "ひな形に戻す",
    requestPromptTemplate: `CoSkinはWindows版Codexデスクトップアプリに独立して接続するテーマ管理ツールです。元のCodexアプリのファイルを直接変更せず、背景、サイドバー、プロジェクト・チャット行、入力欄などを装飾します。交換用の.coskinファイルはmanifest.json、theme.json、素材を含むZIP形式のパッケージです。

まず https://github.com/GNh0/CoSkin のREADMEと https://github.com/GNh0/CoSkin/blob/main/docs/theme-package-spec.md を読み、インストール済みバージョンで実際に対応する箇所と形式を確認してください。文書と実際の.coskinファイルのどちらも入手できない場合は形式を推測してパッケージを作らず、必要な資料を求めてください。

以下の条件で新しいテーマを作成してください。実行可能な環境なら完成したテーマを読み込み、プレビューと適用画面を確認し、確認できなかった点は明記してください。

テーマ名: [名前]
コンセプト・雰囲気: [例: 静かな夕暮れの海]
参考画像・動画: [添付ファイル、パス、リンク、またはなし]
背景メディア: [静止画 / GIF / 無音ループMP4・WebM / なし]
背景の表示: [全体を表示 / 領域を埋める]、重要な被写体の位置 [位置]
色と明るさ: [希望]
動きとループ: [動作と速度]
適用範囲: [アプリ全体 / プロジェクト / チャット]
箇所別の希望: 上部の操作部 [設定]、左サイドバー [設定]、プロジェクト行 [設定]、チャット行 [設定]、本文 [設定]、入力欄 [設定]
避けたいもの: [不要な色、効果、遮り]

標準の操作部、文字、ボタンを読みやすくしてください。プロジェクト行とチャット行を区別できるようにし、背景がウィンドウの角からはみ出ないようにしてください。参考メディアの原本は保存してください。読み込み可能な.coskinファイルとプレビュー画像を渡し、適用画面で構図、角、動画のループを確認した結果を報告してください。`,
    search: "テーマを検索",
    count: "{count} 件のテーマ",
    detail: "{name} の詳細",
    applied: "適用中",
    skin: "Codex テーマスキン",
    apply: "適用",
    preview: "プレビュー",
    delete: "削除",
    empty: "最初のテーマを作りましょう",
    noResults: "テーマが見つかりません",
    emptyDescription:
      "テーマを作成するか .coskin ファイルを読み込んでください。",
    previous: "前へ",
    next: "次へ",
    pages: "一覧のページ",
    back: "← テーマスキン一覧",
    description: "Codex 用のカスタムテーマ",
    edit: "編集",
    author: "作者 · {name}",
    images: "画像 {count} 枚",
    export: "書き出す",
    duplicate: "複製",
    close: "Codex に戻る",
    loadingPreview: "プレビューを準備中",
    previewUnavailable: "プレビューを読み込めません",
    previewAlt: "サンプルのプロジェクトとチャットを使ったテーマプレビュー",
    previewFailed:
      "テーマのプレビューを準備できませんでした。開き直してください。",
    sampleProject: "サンプルプロジェクト",
    sampleChat: "サンプルチャット",
    samplePrompt: "何を作りましょうか？",
    sampleComposer: "サンプル入力欄",
  },
  "zh-CN": {
    fontFamily: "字体",
    fontDefault: "Codex默认字体",
    fontHint: "输入此电脑上安装的字体名称。留空则使用默认字体。",
    fontWeight: "字体粗细",
    autoTextColor: "自动匹配文字颜色",
    autoTextHint:
      "轻微融入主题色，优先保证文字可读。明亮GIF和视频可能需要加深文字背后的表面。代码和状态颜色保持不变。",
    textColorMode: "文字颜色",
    textColorTheme: "跟随主题设置",
    textColorManual: "手动指定",
    assetRecommended: "建议 {size}px · 比例 {ratio}",
    assetCurrent: "当前区域 {width} × {height}px",
    assetAnimated:
      "GIF建议 {size}px 以下的短循环；长时间高清背景建议使用MP4或WebM",
    assetFitHint: "填满区域可能裁剪边缘。选择保持比例可显示完整图片。",
    favorites: "收藏",
    favoriteTheme: "收藏 {name}",
    unfavoriteTheme: "取消收藏 {name}",
    group: "文件夹",
    tags: "标签",
    organizationTitle: "整理主题",
    organizationHint: "每行输入一个标签。更改分类会保留主题及其应用状态。",
    tagsPlaceholder: "恋爱喜剧\nGIF\n千花舞",
    saveOrganization: "保存分类",
    ungrouped: "未分类",
    allGroups: "全部主题",
    allTags: "所有标签",
    filterGroup: "按文件夹筛选",
    filterTag: "按标签筛选",
    manageGroups: "管理文件夹",
    newGroup: "创建文件夹",
    groupName: "文件夹名称",
    renameGroup: "保存文件夹",
    deleteGroupPrompt:
      "删除“{name}”文件夹？直属主题将保留为未分类，子文件夹移至其上级。",
    clearFilters: "清除筛选",
    firstPage: "首页",
    lastPage: "末页",
    pageNumber: "第{page}页",
    pageStatus: "第{page} / {pages}页 · {count}个结果",
    jumpToPage: "要打开的页码",
    goToPage: "跳转",
    searchOptions: "搜索{label}",
    optionPages: "{label}选择列表分页",
    noOptions: "没有匹配的选项",
    librarySearch: "搜索名称、角色、皮肤或类型",
    libraryFilters: "筛选",
    libraryOptions: "视图与整理",
    removeLibraryFilter: "移除筛选：{value}",
    sortThemes: "主题排序",
    sortLibrary: "列表顺序",
    sortNameAsc: "名称升序",
    sortNameDesc: "名称降序",
    sortFavorites: "收藏优先",
    sortGroup: "文件夹和名称顺序",
    pageSize: "每页主题数",
    pageSizeOption: "每页{count}个",
    resultCount: "全部{total}个主题中有{count}个结果",
    characterLabel: "角色",
    skinLabel: "角色皮肤",
    themeTypeLabel: "主题类型",
    allValues: "全部",
    selectThemes: "选择并整理",
    selectTheme: "选择{name}",
    noResultsHint: "请尝试其他搜索词或清除筛选。多个搜索词需要全部匹配。",
    searchGroups: "搜索要管理的文件夹",
    noGroups: "没有匹配的文件夹",
    groupPages: "文件夹管理分页",
    folderParent: "上级文件夹",
    rootFolder: "根目录",
    folderBrowserTitle: "浏览文件夹 · {name}",
    searchFolders: "搜索文件夹树",
    folderNavigation: "文件夹树",
    expandFolder: "展开{name}",
    collapseFolder: "折叠{name}",
    folderPages: "文件夹树分页",
    includeSubfolders: "包含子文件夹主题",
    explorerHome: "文件夹主页",
    explorerNavigation: "文件夹导航",
    explorerPath: "当前文件夹路径",
    explorerBack: "后退",
    explorerForward: "前进",
    explorerUp: "上级文件夹",
    explorerView: "浏览方式",
    explorerDisplay: "显示方式",
    explorerFolderView: "文件夹视图",
    explorerTreeView: "树状视图",
    explorerPreview: "预览卡片",
    explorerList: "单行列表",
    explorerSidebar: "文件夹侧栏",
    explorerContents: "文件夹和主题内容",
    explorerHint:
      "双击文件夹或按Enter打开。点击主题进行管理，或将主题拖入文件夹来移动。",
    explorerFolderLabel: "文件夹 · {name}",
    explorerFolderContents: "{folders}个文件夹 · {themes}个直属主题",
    explorerResultCount: "{folders}个文件夹 · {themes}个主题",
    explorerEmptyFolder: "此文件夹为空",
    explorerEmptyFolderHint: "创建子文件夹，或从其他位置将主题移动到这里。",
    explorerInvalidDrop: "只能移动此主题库中的主题。请重新选择并拖动。",
    explorerSameFolder: "所选主题已在此文件夹中。",
    newSubfolder: "在此创建子文件夹",
    folderCountHint: "文件夹数量包含子文件夹。悬停可查看直属数量。",
    folderCountDetail: "直属{direct}个 · 含子文件夹{total}个",
    noFolders: "没有可显示的文件夹",
    batchMissingGroup: "所选文件夹已不可用，请重新选择。",
    batchTagLength: "标签不能包含控制字符，长度最多为48个字符。",
    batchTagLimit: "“{name}”的标签将超过24个，请先整理现有标签。",
    batchProgress: "正在保存分类：{count} / {total}",
    batchFailed: "保存{count} / {total}个后已停止：{error}",
    batchSaved: "已保存{count}个主题的分类。",
    batchRecovered: "已重新连接并确认{count}个主题的分类状态。",
    batchUncertain: "无法确认保存状态。请重新打开列表并检查分类：{error}",
    batchSizeLimit: "每次最多整理2048个主题，请减少选择。",
    batchPayloadLimit: "分类信息超过4MiB。请减少所选主题或要添加的标签。",
    batchOrganization: "批量整理所选主题",
    selectedCount: "已选择{count}个",
    selectPage: "选择本页",
    deselectPage: "取消选择本页",
    selectResults: "选择全部{count}个搜索结果",
    clearSelection: "清除全部选择",
    hiddenSelection: "也将整理当前结果之外的{count}个已选主题。",
    batchFavorite: "添加收藏",
    batchUnfavorite: "取消收藏",
    batchMove: "移至所选文件夹",
    batchAddTags: "添加标签",
    batchTagsPlaceholder: "每行输入一个要添加的标签",
    batchNoTags: "请输入要添加的标签。",
    batchHint: "切换页面和搜索时保留选择。更改分类会保留主题文件及其应用状态。",
    scope: "应用范围",
    global: "全部",
    project: "项目",
    thread: "聊天",
    library: "主题皮肤库",
    tagline: "打造属于你的 Codex。",
    create: "+ 创建主题",
    import: "导入",
    requestTheme: "请求制作主题",
    requestPromptLabel: "发送给 AI 的 CoSkin 主题请求",
    requestPromptHint: "填写方括号中的内容，然后复制请求发送给 AI。",
    copyPrompt: "复制请求",
    copiedPrompt: "已复制请求。",
    copyPromptFailed: "自动复制失败。请按 Ctrl+C 复制已选中的文字。",
    resetPrompt: "恢复模板",
    requestPromptTemplate: `CoSkin 是独立连接到 Windows 版 Codex 桌面应用的主题管理器。它无需直接修改原版 Codex 应用文件，即可装饰背景、侧边栏、项目和聊天行以及输入框。.coskin 交换文件是包含 manifest.json、theme.json 和素材的 ZIP 格式包。

请先阅读 https://github.com/GNh0/CoSkin 的 README 和 https://github.com/GNh0/CoSkin/blob/main/docs/theme-package-spec.md，再确认已安装版本实际支持的区域与格式。如果既无法访问文档，也没有真实的 .coskin 示例文件，请勿猜测包格式；应请求提供所需资料。

请按以下条件制作新主题。如果环境允许，请导入完成的主题并验证预览和实际效果；无法验证的部分请明确说明。

主题名称：[名称]
概念与氛围：[例如安静的傍晚海边]
参考图片或视频：[附件、路径、链接或无]
背景媒体：[静态图片 / GIF / 静音循环 MP4或WebM / 无]
背景构图：[完整显示 / 填满区域]，重要主体的位置 [位置]
颜色与亮度：[偏好]
动态与循环：[动作和速度]
应用范围：[整个应用 / 项目 / 聊天]
区域要求：顶部控件 [样式]、左侧边栏 [样式]、项目行 [样式]、聊天行 [样式]、正文 [样式]、输入框 [样式]
避免：[不需要的颜色、效果或遮挡]

请保证原生控件、文字和按钮清晰可读，让项目行与聊天行容易区分，并确保背景不超出窗口圆角。保留参考媒体原件。提供可导入的 .coskin 文件和预览图，并报告在实际应用界面检查构图、圆角及视频循环的结果。`,
    search: "搜索主题",
    count: "{count} 个主题",
    detail: "查看 {name}",
    applied: "已应用",
    skin: "Codex 主题皮肤",
    apply: "应用",
    preview: "预览",
    delete: "删除",
    empty: "创建你的第一个主题",
    noResults: "未找到主题",
    emptyDescription: "创建主题或导入 .coskin 文件。",
    previous: "上一页",
    next: "下一页",
    pages: "主题库分页",
    back: "← 主题皮肤库",
    description: "Codex 的自定义主题",
    edit: "编辑",
    author: "作者 · {name}",
    images: "{count} 张图片",
    export: "导出",
    duplicate: "复制",
    close: "返回 Codex",
    loadingPreview: "正在准备预览",
    previewUnavailable: "无法加载预览",
    previewAlt: "使用示例项目和聊天的主题预览",
    previewFailed: "无法准备主题预览。请重新打开以重试。",
    sampleProject: "示例项目",
    sampleChat: "示例聊天",
    samplePrompt: "想创建什么？",
    sampleComposer: "示例输入框",
  },
};
/** @typedef {Record<string, Record<string, string>>} Dictionary */
/**
 * @param {string} locale
 * @param {string} key
 * @returns {string | undefined}
 */
const lookup = (locale, key) =>
  key.startsWith("panel.")
    ? /** @type {Dictionary} */ (panelMessages)[locale]?.[key.slice(6)]
    : key.startsWith("control.")
      ? /** @type {Dictionary} */ (controlMessages)[locale]?.[key.slice(8)]
      : /** @type {Dictionary} */ (messages)[locale]?.[key];
const reportedMissing = new Set();
/**
 * @param {string} key
 * @param {Record<string, unknown>} [values]
 * @returns {string}
 */
export function t(key, values = {}) {
  const locale = applicationLocale(document, navigator);
  // A missing translation must not take the whole page down with it: fall back
  // to English, then Korean, then the key, and report it once.
  let value = lookup(locale, key);
  if (value === undefined) {
    value = lookup("en", key) ?? lookup("ko", key) ?? key;
    if (!reportedMissing.has(locale + ":" + key)) {
      reportedMissing.add(locale + ":" + key);
      console.warn("CoSkin: missing UI message", locale, key);
    }
  }
  return value.replace(/\{(\w+)\}/g, (_, /** @type {string} */ name) => String(values[name] ?? ""));
}
