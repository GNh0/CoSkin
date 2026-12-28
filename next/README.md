# CoSkin Next

한 번 고른 색과 배경으로 여섯 앱의 테마 파일을 만듭니다. **0.2.0-alpha.4**는 Windows x64용 독립 실행형 시험판입니다. 기존에 설치한 CoSkin이나 자동 업데이트 설정을 변경하지 않습니다. Codex 배경 적용, 채팅·폴더별 설정, 보관함 편집과 효과는 [CoSkin 0.1.28](https://github.com/GNh0/CoSkin/releases/tag/v0.1.28)에서 계속 사용할 수 있습니다.

## 시작하기

1. [시험판 ZIP](https://github.com/GNh0/CoSkin/releases/tag/v0.2.0-alpha.4)을 풀고 `CoSkin.exe`를 엽니다. 설치와 관리자 권한은 필요 없습니다.
2. **파일 선택**에서 .coskin, PNG, JPG, WebP, GIF, MP4 또는 WebM을 엽니다. 기존 보관함에서 사용 중인 전체 테마가 있으면 처음 실행할 때 자동으로 불러옵니다. **현재 테마 열기**로 다시 불러올 수 있습니다.
3. 바탕색과 강조색을 고릅니다. 대비가 낮으면 읽기 쉬운 색으로 조정합니다. 초록색 점은 실행 중인 앱입니다. 감지된 앱이 처음에 선택되며 다른 앱도 자유롭게 선택할 수 있습니다.
4. 영상은 **미리보기 재생**으로 소리 없이 최대 30초까지 미리 봅니다. Esc 또는 **미리보기 중지**로 멈출 수 있습니다. Codex를 선택하면 아래 체크 상자에서 원본을 포함할지 정할 수 있습니다. 미리보기만으로는 영상이 저장되지 않습니다.
5. 저장할 위치를 고릅니다. 새 하위 폴더가 만들어지며 저장한 경로를 창 하단에서 확인할 수 있습니다. [가져오기 안내](IMPORT.txt)에 따라 각 앱에서 파일을 불러오고 테마를 선택합니다.

Tab과 Shift+Tab으로 이동하고 Enter 또는 Space로 선택합니다. 한국어 화면이며 직접 그린 개별 버튼과 체크 상태를 Windows 화면 읽기 도구에 아직 제공하지 않습니다.

## 앱별 지원과 검증 범위

| 앱 | 내보내는 내용 | Windows에서 확인한 범위 |
| --- | --- | --- |
| Codex | 자체 색상 문자열과 .coskin | CoSkin 0.1.28의 가져오기 및 테마 엔진 검사에서 정적·원본 유지 두 형식 통과. Codex 자체 색상 가져오기 화면 미확인 |
| Claude 데스크톱 20.3155.2.0 | [Code 탭의 로컬 세션 배경](https://code.claude.com/docs/en/plugins/mods/interface#put-a-backdrop-behind-the-conversation) | Claude Code 2.1.358 플러그인 검사, [공식 테스트](https://code.claude.com/docs/en/plugins/mods/test)에서 명령과 Desktop Backdrop 표시 요청 통과. 실제 세션 화면 미확인 |
| Orca 1.4.324 | [색상 테마](https://orca.dev/docs/settings) | 공식 검사 및 데이터 플러그인 임시 등록·제거. 실제 테마 선택 미확인 |
| T3 Code 0.1.18 | [테마와 대화 배경](https://t3.codes/docs/appearance) | 임시 프로필에서 서버 테마 선택 후 대화창 배경 확인 |
| Paseo 0.23.0 | [색상 플러그인](https://paseo.sh/docs/reference/plugins) | 임시 프로필에서 플러그인 등록·선택 후 화면 색 변경 확인 |
| Antigravity 2.43.1 | [홈·대화 배경과 색상](https://antigravity.google/docs/themes/?tab=2-0) | 공식 CLI에서 테마 인식 확인. 앱 가져오기 화면 미확인 |

T3 Code와 Paseo의 화면 확인, Orca의 임시 등록은 alpha.1에서 진행했습니다. 이 세 앱의 변환 규칙은 동일합니다. Claude Code는 사진을 단순화한 벡터 배경을 사용합니다. 원본의 세부 묘사나 색이 달라질 수 있습니다. 이미지가 없으면 그라데이션을 만듭니다.

## 무엇이 저장되나요?

- 기본값은 정적 변환입니다. 기본 프로필의 색과 배경을 사용합니다. GIF는 첫 프레임, 보관함 영상은 캐시된 포스터를 사용합니다. 포스터가 없거나 영상 파일 또는 동영상만 든 패키지를 열면 색상만 변환합니다. 정적 이미지는 최대 1920×1200으로 줄입니다.
- ‘Codex용 파일에 원본 포함’은 **Codex/CoSkin.coskin**에만 적용됩니다. 다른 프로필과 모든 선언된 미디어, 아이콘, 효과 규칙을 복사합니다. 다른 앱은 정적 변환을 사용합니다. 별도 영상이나 보관함의 영상은 **Codex 테마에 원본 영상 포함**을 켜면 영상만 추가됩니다. 프로젝트·채팅별 연결은 이전되지 않습니다.
- 색을 바꾸면 기본 프로필에서 대응하는 색상 규칙을 변경하고 새 테마 ID를 만듭니다. 색을 대응시킬 수 없거나 원본이 바뀌면 저장을 중단합니다. 원본을 덮어쓰지 않습니다.
- 로컬 드라이브의 일반 ZIP 형식 .coskin을 사용합니다. 단일 디스크, ZIP64 제외, 최대 512개 항목, 중앙 디렉터리 512KiB, 전체 768MiB, 이미지당 25MiB, 영상당 512MiB입니다. 별도 이미지 파일은 32MiB 이내여야 합니다. 패키지 내 미디어를 저장할 때 길이와 SHA-256을 확인합니다. 개별 규칙의 적용 가능 여부는 정식판에서도 확인하세요.
- 앱 감지는 실행 및 창 활성화 시 파일명, 설치 경로, 창 클래스와 표시 상태를 확인합니다. 창 제목과 대화 내용은 읽지 않습니다. 설치 위치나 실행 파일명이 다르면 표시되지 않을 수 있습니다.

## 영상 미리보기

로컬 파일과 패키지, 기존 보관함에서 기본 배경 영상을 재생합니다. 미리보기는 Windows의 디코더와 임시 공간을 사용합니다. 코덱과 Media Foundation이 없거나 해상도 또는 형식이 지원되지 않으면 미리보기가 제한됩니다. Codex에서 지원되는지는 정식판의 가져오기 검사로 확인하세요.

최대 30초, 긴 변 640픽셀, 초당 최대 약 20프레임으로 표시합니다. 색상과 밝기는 실제 앱과 다를 수 있습니다. 원본 파일은 다시 인코딩하지 않습니다. 창을 최소화하거나 다른 파일을 고르면 재생이 중지됩니다.

## 빌드와 검증

Windows x64 MSVC, Windows SDK, Rust stable을 사용합니다. 저장소의 `assets`에 있는 ICO, SVG, PNG를 참조합니다. 실행에는 .NET, Node, WebView2가 필요 없습니다. 통합 테스트에는 Node 22 이상, 패키징에는 Python 3이 필요합니다.

```powershell
cd next
cargo test --release --locked
cargo build --release --locked
node tools/smoke.mjs target/release/coskin.exe
python tools/package.py ../dist/next-build
```

움직이는 테스트 영상의 경로를 `COSKIN_MOVIE` 환경 변수로 지정하고 `cargo test --release --locked real_decoder -- --ignored --nocapture`로 Windows 디코더까지 검사할 수 있습니다.

Claude Code가 설치되어 있으면 통합 테스트에 `--claude`를 추가해 임시 폴더에서 공식 테스트를 실행합니다.

| 명령 | 동작 |
| --- | --- |
| `CoSkin.exe --scan` | 실행 중인 지원 앱 표시 |
| `CoSkin.exe --inspect [입력파일]` | 색과 미디어 종류 확인 |
| `CoSkin.exe --export 새폴더 [입력파일]` | 여섯 앱의 정적 테마 저장 |
| `CoSkin.exe --preserve 새폴더 입력파일` | Codex 패키지에만 원본 프로필과 미디어 또는 선택한 MP4·WebM 유지 |

원본을 포함한 상태에서 Codex를 해제하거나 다른 이미지를 고르면 원본 포함 옵션도 해제됩니다. 제거는 편집기에서 선택을 취소하고 파일은 디스크에 보관합니다.

입력을 생략하면 보관함의 현재 전체 테마를 읽습니다. 배포 ZIP과 .sig를 함께 내려받고 저장소 루트에서 `node next/tools/verify.mjs 다운로드경로/CoSkin-Next-win-x64.zip`을 실행하면 고정된 공개키로 ZIP 서명을 확인합니다. Windows Authenticode와는 별개의 서명입니다.
