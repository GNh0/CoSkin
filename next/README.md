# CoSkin Next

Windows x64용 독립 실행형 정적 테마 편집기입니다. 소스는 Rust로 작성했고 Windows 창, 이미지 처리, 테마 변환을 분리했습니다. 앱마다 제공하는 테마 파일과 플러그인 형식을 사용합니다. 다른 프로그램의 화면을 읽거나 창 위에 반투명 이미지를 띄우지 않습니다.

**0.2.0-alpha.1은 전환을 시험하는 별도 배포본입니다.** 기존 0.1.25 자동 업데이트와 설치 위치를 공유하지 않습니다. 0.1.25의 영상 재생, 폴더·개별 채팅 설정, 라이브러리 편집, 아이콘·효과를 그대로 쓰려면 [정식 버전](https://github.com/GNh0/CoSkin/releases/tag/v0.1.25)을 유지하세요.

## 사용 방법

1. ZIP을 풀고 `CoSkin.exe`를 엽니다. 설치나 관리자 권한이 필요하지 않습니다.
2. ‘파일 선택’으로 .coskin, PNG, JPG, WebP 또는 GIF를 선택합니다. 기존 보관함의 전체 테마가 켜져 있으면 처음 열 때 읽어 옵니다. ‘현재 테마’로 다시 불러올 수 있습니다.
3. 바탕색과 강조색을 정하고 오른쪽에서 앱을 고릅니다. 구분하기 어려운 색은 조정합니다. 초록색 점은 실행 창 감지 결과입니다. 오른쪽 문구는 출시 전 검증 범위입니다.
4. 저장할 폴더를 고르면 새 하위 폴더를 만듭니다. 각 앱에 맞는 파일을 불러오는 방법은 저장 폴더의 [안내문](IMPORT.txt)을 참고하세요. 앱 안에서 테마를 선택해야 변경됩니다.

Tab과 Shift+Tab으로 이동하고 Enter 또는 Space로 선택할 수 있습니다. 창이 닫히면 실행이 끝납니다. 설정 화면은 한국어로 제공됩니다. 현재 직접 그린 버튼과 체크 상태는 Windows 화면 읽기 도구에 개별 컨트롤로 노출되지 않습니다.

## 앱별 시험 범위

| 앱 | 변환 범위 | Windows에서 확인한 결과 |
| --- | --- | --- |
| T3 Code 0.1.18 | [테마와 대화 배경](https://t3.codes/docs/appearance) | 임시 프로필에서 서버 테마 선택 후 대화창 배경 표시 |
| Paseo 0.23.0 | [색상 플러그인](https://paseo.sh/docs/reference/plugins) | 임시 프로필에서 플러그인 등록과 선택, 실제 화면 색 변경 |
| Claude 데스크톱 20.3155.2.0 | [Code 탭의 로컬 세션 배경](https://code.claude.com/docs/en/plugins/mods/interface#put-a-backdrop-behind-the-conversation) | 창 감지, Claude Code 2.1.358 엄격 검사, 명령·렌더 콜백 모의 시험. 실제 Code 탭 렌더링 미확인 |
| Orca 1.4.324 | [색상 데이터](https://orca.dev/docs/settings) | 창 감지와 공식 플러그인 형식 검사. 실제 테마 선택 미확인 |
| Codex | 자체 색상 문자열과 정적 .coskin | 창 감지, 0.1.25 패키지 검사와 테마 엔진 검증. 자체 색상 가져오기 미확인 |
| Antigravity 2.43.1 | [홈·대화 배경과 색상](https://antigravity.google/docs/themes/?tab=2-0) | 창 감지와 파일 생성. 실제 앱 가져오기 미확인 |

## 파일과 개인정보

원본 보관함은 읽기만 합니다. 로컬 드라이브에서 지원하는 기본 프로필의 바탕·본문·강조색과 배경 이미지를 가져옵니다. 기존 보관함의 동영상은 캐시된 포스터를 쓰며 포스터가 없거나 패키지에 동영상만 있으면 색상만 가져옵니다. GIF는 첫 프레임, 이미지는 최대 1920×1200으로 줄인 사본을 사용합니다. .coskin은 최대 64MiB, 정적 이미지는 최대 32MiB입니다. 새 .coskin은 정적 테마로 재구성하므로 원본을 보관하세요. 출력에 포함된 이미지는 공유 전 확인하세요.

창 인식은 앱 이름과 설치 경로, 창 클래스, 표시 상태에 기초합니다. 제목과 채팅 내용을 읽지 않습니다. 목록은 실행 및 다시 활성화할 때 갱신합니다. 임의로 실행 파일 이름이나 설치 위치를 바꾼 프로그램은 표시되지 않을 수 있습니다. 감지 여부는 출력에 영향을 주지 않습니다.

## 빌드와 검증

Windows x64 MSVC, Windows SDK, Rust stable이 필요합니다. 빌드는 원본 저장소의 아이콘 두 파일을 참조합니다. 실행에는 .NET, Node, WebView2가 필요하지 않습니다. 아래 통합 테스트에는 Node 22 이상이 필요합니다.

```powershell
cd next
cargo test --release --locked
cargo build --release --locked
node tools/smoke.mjs target/release/coskin.exe
python tools/package.py ../dist/next-build
```

명령줄에서 `CoSkin.exe --scan`은 창을 나열하고, `--inspect`는 사용 중인 색과 미디어 종류를 확인합니다. `--export 새폴더 [이미지또는패키지]`는 여섯 형식을 내보냅니다. 입력 파일을 생략하면 기존 전체 테마를 읽습니다.

배포 ZIP과 같은 위치에 .sig를 내려받은 뒤 저장소 루트에서 `node next/tools/verify.mjs 다운로드경로/CoSkin-Next-win-x64.zip`을 실행하면 저장소에 고정된 공개키로 ZIP 서명을 확인합니다. 이 서명은 Windows Authenticode와 별개입니다.
