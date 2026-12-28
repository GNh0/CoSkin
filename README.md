<img src="assets/coskin.svg" alt="CoSkin" width="64">

# CoSkin

CoSkin은 Windows용 Codex의 배경, 아이콘, 글꼴과 채팅 화면을 꾸미는 테마 편집기입니다. 테마를 미리 보고 앱 전체, 프로젝트 또는 채팅별로 적용할 수 있습니다.

[한국어](README.md) · [English](README.en.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

[Windows용 다운로드](https://github.com/GNh0/CoSkin/releases/latest) · [테마 제작·파일 사양](docs/theme-package-spec.md) · [테마 요청문](docs/theme-request-template.md) · [사용자 지정 효과](docs/custom-effects.md) · [호환성 안내](docs/support-matrix.md)

> **여러 앱에서 테마를 쓰려면** [CoSkin Next 시험판](https://github.com/GNh0/CoSkin/releases/tag/v0.2.0-alpha.11)에서 Codex, Claude, Orca, T3 Code, Paseo, Antigravity용 테마를 내보낼 수 있습니다. 앱 하나를 골라 사진이나 영상을 창 전체에 옅게 띄울 수도 있습니다. 글자 위에도 배경이 겹칩니다. Codex의 패널별 투명도와 채팅별 설정은 아래 정식판에서 지원합니다.

![테마 보관함에서 기본 테마 Slate, Aurora, Paper 비교](docs/preview/library-ko.png)

## 시작하기

1. [최신 릴리스](https://github.com/GNh0/CoSkin/releases/latest)에서 ZIP을 내려받아 압축을 풉니다.
2. **CoSkin.Loader.exe**를 실행하고 설치 옵션을 선택합니다.
3. Codex와 CoSkin을 실행하고, 왼쪽 아이콘 바에서 **CoSkin**을 엽니다.
4. 테마를 가져오거나 만든 뒤 **미리보기 → 적용**을 누릅니다.

CoSkin을 먼저 켜면 트레이에서 Codex를 기다립니다. 바탕화면의 **CoSkin**으로 독립 실행하거나 시작 메뉴의 **Codex + CoSkin**으로 함께 실행할 수 있습니다. 별도 개발 도구 설치는 필요 없습니다.

**Windows x64**에서 Codex와 CoSkin을 같은 Windows 권한으로 실행하세요. 연결 시 원본 서명과 실제 연결 기능을 확인합니다. 현재 소스는 **CoSkin 0.1.29**이며, 예시 캡처의 버전은 [화면 정보](docs/media/current/README.md)에 정리되어 있습니다. 검증 환경과 연결 방식은 [지원 환경](docs/support-matrix.md)을 참고하세요.

앱 업데이트로 화면 구조가 바뀌면 기본 탐색이 대응하며, 표식 보완은 코어 재설치 없이 적용·되돌릴 수 있는 [앱 호환 핫픽스](docs/app-compatibility.md)로 분리했습니다.

## 무엇을 꾸밀 수 있나요?

| 기능 | 할 수 있는 일 |
| --- | --- |
| 배경 | PNG·JPEG·GIF·MP4·WebM, 음소거 반복 재생, 위치·맞춤·투명도·영상 배속 조절 |
| 아이콘·행 | 탐색 버튼과 프로젝트·채팅 행의 이미지·색·테두리·장식 변경 |
| 글자와 가독성 | 자동 글자색 또는 직접 지정한 색·글꼴·굵기, 본문 배경과 영상 투명도 조절 |
| 효과 | 호버·클릭·선택 상태, 진입·종료·반복 효과, 움직임 없는 프로필 |
| 적용 범위 | 앱 전체·프로젝트·채팅별 적용, 같은 종류 전체 또는 특정 항목만 편집 |
| 라이브러리 | 중첩 폴더·태그·즐겨찾기·검색·정렬·다중 선택, 카드·한 줄 목록 |
| 공유와 저장 | 테마 가져오기·복제·내보내기, 배경 원본 추출·변환·다운로드 대기열 |
| 실행 관리 | 연결·영상 재생 창 수 제한, 공통 미디어 폴더, 시작·종료·업데이트 설정 |

## 테마 적용 예시

세 예시는 배경에 맞춰 아이콘과 프로젝트·채팅 행을 각각 디자인했습니다. **프로젝트는 윤곽이 있는 카드**, **채팅은 장식을 줄인 간결한 행**으로 구분됩니다.

| 하늘 비눗방울 | 비 오는 밤 | 속삭이는 별빛 |
| :---: | :---: | :---: |
| ![하늘 비눗방울](docs/media/current/aemeath-bubble-sky.png) | ![비 오는 밤](docs/media/current/aemeath-rainy-memories.png) | ![속삭이는 별빛](docs/media/current/aemeath-whispering-stars.png) |
| 둥근 펄·비눗방울·청록색 | 네온·빗줄기·보랏빛 | 금빛 별·날개·고요한 궤도 |

![세 테마의 서로 다른 아이콘과 프로젝트·채팅 행](docs/media/current/aemeath-signatures.png)

<details>
<summary>움직이는 테마 예시 보기</summary>

![에이메스 · 비 오는 밤 — 움직이는 배경과 행 효과 예시](docs/media/current/aemeath-rainy-memories.webp)

*명조 에이메스 2D 영상 테마 예시. 실제 CoSkin 렌더러를 샘플 작업 화면에 적용했습니다. [화면·소재 정보](docs/media/current/README.md)*

**하늘 비눗방울**

![하늘 비눗방울 — 움직이는 예시](docs/media/current/aemeath-bubble-sky.webp)

**속삭이는 별빛**

![속삭이는 별빛 — 움직이는 예시](docs/media/current/aemeath-whispering-stars.webp)

</details>

각 예시는 반복 재생하는 영상 프로필과 정지 이미지의 **효과 없음** 프로필을 함께 제공합니다. 예시 테마는 비공식 팬 테마이며, 기본 설치에 포함된 테마 목록을 뜻하지 않습니다. [소재 출처](docs/media/current/ASSET-NOTES.md)

<details>
<summary>표정과 몸이 움직이는 추가 2D 테마 · 푸른 공명</summary>

**푸른 공명**은 눈·입 표정, 고개·상체와 머리카락이 움직이는 2D 원화 영상에 청록색 공명 아이콘과 파형 행 장식을 맞춘 예시입니다.

![에이메스 · 푸른 공명 — 2D 캐릭터 움직임](docs/media/current/aemeath-blue-resonance.webp)

</details>

## 테마 고르고 정리하기

카드의 **미리보기**는 실제 Codex 화면에서 테마를 보여 줍니다. **적용**으로 원하는 범위에 반영하고, 미리보기를 취소하면 이전 테마로 돌아갑니다. 상세에서는 정보 수정·편집·복제·내보내기·배경 추출을 할 수 있습니다.

| 테마 목록 | 상세·미리보기 |
| :---: | :---: |
| ![현재 테마 목록](docs/media/current/theme-library.png) | ![현재 테마 상세](docs/media/current/theme-detail.png) |

폴더를 **더블 클릭 또는 Enter**로 열고, 경로·뒤로·앞으로·상위 이동으로 탐색하세요. **폴더 보기/트리 보기**와 **미리보기 카드/한 줄 목록**을 각각 전환할 수 있습니다. 한 줄 목록은 미디어 미리보기를 불러오지 않습니다.

검색·태그·즐겨찾기·정렬, 하위 폴더 포함 검색, 다중 선택 이동을 지원합니다. 테마를 폴더로 드래그하면 분류만 이동하며 파일은 옮기지 않습니다. 페이지당 **24/48/96개**와 직접 페이지 이동을 제공하고 상세에서 돌아와도 목록 위치가 유지됩니다. [목록 관리 안내](docs/theme-library.md)

## 화면 편집과 채팅 가독성

**편집**을 누르고 꾸미려는 영역을 **우클릭**하세요. 전체 배경·본문·입력창·버튼·프로젝트·채팅 행의 이미지, 효과, 글자 스타일을 조절할 수 있습니다. 같은 종류 전체를 편집하거나 **개별 지정**으로 하나만 바꿀 수 있습니다.

밝은 배경에서는 **영상 투명도**를 낮추거나 **본문 배경의 불투명도**를 높여 보세요. 상세의 **글자색 자동 맞춤**은 대비를 우선합니다. 직접 지정 모드에서는 글자색·설치된 글꼴·굵기를 선택할 수 있습니다.

<details>
<summary>영상·투명도 편집 화면 보기</summary>

![배경 영상·투명도·재생 배속 편집](docs/media/current/image-editor.png)

</details>

**저장**은 테마 변경을 보관하고, **적용**은 선택한 범위에 반영합니다. 복제본은 원본의 폴더·태그·즐겨찾기를 이어받습니다. AI에게 제작을 맡길 때는 [테마 요청문](docs/theme-request-template.md)과 [파일 사양](docs/theme-package-spec.md)을 함께 전달하세요.

## 움직이는 배경과 배경만 보기

MP4·WebM은 음소거로 반복 재생합니다. 편집에서 **0.1~4배속**, 위치, **화면 채우기/전체 보이기**, 투명도를 조절하세요. 최소화했다 복원하면 재생 위치를 이어갑니다. 영상은 파일당 **512MiB·10분**까지 지원하며 실제 해상도·길이·디코딩을 검사합니다.

제목 표시줄의 **배경만 보기** 또는 **Alt+Shift+B**로 작업 화면을 숨기고 배경을 감상할 수 있습니다. 내장 브라우저까지 숨기는 보완은 **v0.1.18 이후의 main**에 포함됩니다. **화면 복구**, 같은 단축키 또는 **Esc**로 돌아오세요.

GIF나 효과가 움직이지 않으면 테마의 움직임 설정과 Windows의 **움직임 줄이기**를 확인하세요. 큰 GIF는 메모리와 스크롤 성능에 영향을 줄 수 있어 긴 영상에는 MP4·WebM을 권장합니다.

## 배경 저장과 다운로드 관리

상세의 **배경 추출 → 원본 화질 그대로 받기**는 등록된 배경을 재압축 없이 저장합니다. JPG·PNG·MP4·WebM·GIF 변환, **720p·1080p·원본 해상도·직접 입력**도 지원합니다.

다운로드 목록에 작업을 추가하고 **동시 실행 수 1~4개**를 정하세요. 같은 배경과 같은 설정은 중복 추가하지 않으며, CoSkin이 실행 중이면 추출 창을 닫아도 작업이 이어집니다. [배경 저장과 다운로드 관리](docs/background-downloads.md)

## 실행·저장소 설정

트레이에서 테마를 바꾸거나 **CoSkin 설정**을 여세요.

- **연결 창/영상 재생 창 제한**: 기본 5개/2개. 연결 수는 1~10개로, 재생 수는 연결 수 이내로 설정합니다. 활성·최근 사용 창을 우선하며 최소화된 창은 재생을 멈춥니다.
- **시작 인사말 숨기기**: 새 대화의 시작 인사말을 숨기며 입력창은 그대로 둡니다.
- **테마 전체 보관 폴더**: 모든 테마 이미지·영상의 공통 경로와 사용 용량을 확인합니다. 폴더를 바꾸면 파일을 복사하고 SHA256을 검증하며 원래 파일은 보존합니다.
- **Windows 로그인 시 시작 / Codex 종료 시 함께 종료**: 로그인 때 대기하거나 마지막 연결 Codex의 종료에 맞춰 종료합니다.
- **자동 업데이트 / 수동 확인**: GitHub의 새 안정 버전을 확인하고 설치합니다.

같은 미디어는 SHA256 주소로 중복 저장하지 않습니다. 테마 목록·리비전·설정은 기존 CoSkin 저장소에 유지됩니다. 화면이 제대로 그려지지 않으면 트레이의 **테마 새로고침**을 사용하세요.

<details>
<summary>현재 설정 화면 보기</summary>

![연결 창·재생 창·시작 인사말·공통 미디어 폴더 설정](docs/media/current/runtime-settings.png)

</details>

## 더 알아보기

[개발·빌드](docs/development.md) · [사용자 지정 효과](docs/custom-effects.md) · [지원 환경](docs/support-matrix.md) · [업데이트 배포](docs/updates.md)

CoSkin 소스 라이선스는 아직 미지정입니다. 외부 구성요소는 [제3자 고지](THIRD-PARTY-NOTICES.txt)를 참고하세요.
