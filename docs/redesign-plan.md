# CoSkin 재설계안 (2026-12-11)

전제: **단계적 교체**(매 단계 릴리스 가능, 기존 테스트 유지) + **기존 사용자 데이터 완전 호환**(.coskin 패키지, 라이브러리/리비전, 설정).
기존 문서의 방향(`docs/architecture*`)은 전제로 삼지 않고 코드·로그만 근거로 작성했다.

---

## 1. 진단: 왜 패치마다 깨지고, 왜 연결이 끊기나

### 1.1 Codex 업데이트마다 컨트롤을 못 찾는 이유

| 근거 | 내용 |
|---|---|
| 비공개 마커 의존 | 어댑터가 Codex 내부 React 마크업의 `data-app-shell-main-surface`, `data-composer-surface-variant`, `data-codex-composer` 등에 직접 의존 (`src/renderer/adapter.js:8-43`). Codex가 마크업을 바꾸면 그대로 실패. |
| 해시 클래스 + 버전 고정 핫픽스 | `compatibility/catalog.json`의 패치는 `_WorkspaceContent_etoz9_2` 같은 CSS-module 해시 클래스를 쓰고 `26.1013`, `26.1027` **정확한 버전에만** 적용. 이 PC에 설치된 Codex는 **26.1209** → 적용되는 핫픽스 0개. |
| 탐색 로직이 코드에 흩어짐 | `adapter*.js`, `surface-discovery.js`, `page-surfaces.js`, `component-discovery.js`, `mcp-*`, `native-paint.js` 등 약 1,500줄. 셀렉터 하나 바뀌어도 코드 릴리스가 필요. 커밋 이력 대부분이 "Fix … page background" 류. |
| 고장 감지 수단 없음 | 어떤 대상이 앵커를 잃었는지 보고하는 경로가 없어 사용자가 직접 발견해야 함. |

### 1.2 연결이 자주 끊기는 이유 (실제 로그: `%LOCALAPPDATA%\CoSkin\diagnostics`, 2026-10-03 ~ 12-11)

| 이벤트 | 횟수 |
|---|---|
| `renderer-retry` (Timeout) — 대부분 `step=capacity-state` | 182 |
| `renderer-playback-pause-deferred` (Timeout) | 137 |
| `renderer-heartbeat-deferred` (Timeout) | 126 |
| `completed-request-delivery-failure` (Timeout) | 67 |
| `pipe-receive` EndOfStream (대부분 정상 종료: 호출 쪽이 응답을 받고 파이프를 닫은 것) | 50 |
| 비교: `connected` | 70 |

원인(코드 확인):
1. **폴링 + 짧은 타임아웃 + 긴 페널티.** 호스트 메인 루프가 창마다 직렬로 `Evaluate`를 여러 번(각 2초 제한) 호출하고, 한 번만 늦어도 그 창을 **30초간 제외**한다 (`Program.cs:236-240`, `:397-436`). 렌더러 메인 스레드가 잠깐 바쁘면(Codex 스트리밍, CoSkin 자체 렌더) 바로 "끊김"으로 보인다.
2. **렌더러 자체 부하가 타임아웃을 키움.** 실패한 자산을 매 렌더마다 재전송·재디코드, 라이브러리 페이지가 열려 있으면 모든 DOM 변경이 전체 재탐색, 쓰지 않는 배경을 로드했다 버리기를 반복 (렌더러 분석 1·4·7번).
3. **렌더러 watchdog이 너무 공격적.** 60초 동안 하트비트가 없으면 패널을 통째로 `dispose` → 절전 복귀·호스트 쿨다운 때 UI가 사라지고 미저장 편집 손실 가능 (`controller.js:418-420`).
4. **라이브러리 잠금이 긴 작업 동안 유지.** 다운로드·디코드·prepare(최대 5분) 동안 `gate`를 쥐고 있어 다른 창의 요청이 모두 멈춤 (`Library.cs:214`, `:290-293`).
5. **디버거 독점.** DevTools가 열려 있으면 연결 자체가 실패 (`native-renderer-bridge.js:136-137`).

### 1.3 코드 구조 문제

- `Program.cs`의 `Main`이 약 540줄 단일 메서드. 세션 상태가 람다가 붙잡은 지역 변수에 흩어져 있고 다른 스레드에서도 변경됨.
- 호스트→렌더러 호출이 `"window.__coskin?.xxx(" + ... + ")"` 문자열 조합으로 61곳. 요청 종류 약 38개가 양쪽에서 타입 없는 JSON.
- 같은 한도 값이 C#(`Package.cs:10`), JS(`core/media-limits.js`), Python(`scripts/package-theme.py`)에 따로 존재.
- "Codex"가 C# 24개 파일, 렌더러 9개 파일에 하드코딩 → 다른 앱 지원 불가 구조.
- 저장소 루트에 리비전 파일 1,566개가 평면으로 쌓임.
- `window.__coskin`, `__coskinRequest`가 페이지 전역이라 페이지의 어떤 스크립트든 호스트 작업 호출 가능.
- CI 없음. `npm test`는 번들을 먼저 만들지 않으면 실패. C# 프로젝트는 .NET 10 필요.

### 1.4 확인된 버그 (우선순위 순, 상세는 부록)

호스트: 업데이트 재시도마다 최대 200MB 복사본 누적·정리 안 됨 / 적용 때마다 모든 자산을 통째로 메모리에 읽고 해시 / 원자적 쓰기에 flush 없음(정전 시 시작 불가 상태) / 렌더러가 자산 저장 경로를 UNC로 바꿀 수 있음 / 업데이트 전환 중 롤백 경쟁 / 전송 임시폴더 정리 안 됨.
렌더러: 실패 자산 무한 재시도+토스트 폭주 / 아무 데나 클릭하면 idle 애니메이션 영구 정지 / 무거운 테마 간 직접 전환 불가(예산 계산 오류) / `style: null`이 검증 통과 후 렌더 크래시 / 초안 자동저장 실패 시 저장·취소 불가 / 스크롤 중 렌더 무기한 지연 / `fit: "tile"` 미구현.

---

## 2. 목표 아키텍처

```
┌──────────────────────── Host (C#, .NET 10) ────────────────────────┐
│ CoSkin.Core      라이브러리·리비전·패키지·업데이트 (앱 무관)          │
│ CoSkin.Protocol  스키마에서 생성된 메시지 타입                        │
│ CoSkin.Session   창 하나당 Session Actor (상태·재연결·desired state)  │
│ CoSkin.Targets   IAppTarget: Codex | Claude | Orca …                  │
│ CoSkin.Shell     트레이·설치·셋업 UI                                  │
└───────────────▲──────────────────────────────────────────────────────┘
                │ typed RPC (요청/응답 + 이벤트, seq 번호)
┌───────────────┴────────── Agent (TypeScript, 렌더러 내부) ──────────┐
│ runtime   엔진·미디어·레이어·편집 UI (앱 무관)                          │
│ locator   논리 대상 → 실제 DOM 해석기 (프로파일 구동)                   │
│ health    대상별 found/missing/ambiguous 보고                          │
└───────────────▲──────────────────────────────────────────────────────┘
                │ 서명된 데이터
        profiles/<appId>/<version-range>.json   (코드 릴리스 없이 갱신)
```

### 2.1 앱 프로파일 + 로케이터 (패치 내성의 핵심)

- 테마는 지금처럼 **논리 대상**(`app.background`, `main.surface`, `message.surface`, `composer`, `sidebar.surface`, `navigation.*` …)만 가리킨다.
- 논리 대상 → DOM 매핑은 **앱별 선언형 프로파일(JSON)**로 옮긴다. 대상마다 **폴백 체인**:
  1. ARIA 역할·랜드마크·접근성 이름 (`role=main`, `aria-label` 패턴) — 앱 업데이트에도 가장 안정적
  2. 안정적인 `data-*` 속성
  3. 구조 휴리스틱 (예: 메인 영역 안 가장 큰 스크롤 컨테이너, 입력창의 contenteditable 조상)
  4. 클래스 토큰 — 최후 수단, 해시 부분은 접두 매칭(`_WorkspaceContent_`)
- 버전 범위는 정확 일치가 아니라 **"이 버전 이상"**으로 두고, 상위 프로파일이 하위를 상속 → 새 버전이 나와도 직전 프로파일이 계속 적용됨.
- 프로파일은 기존 서명 호환성 피드(`CompatibilityUpdate*`)로 배포 → 셀렉터 수정은 앱 재배포 없이 핫픽스.
- **Health report:** 연결 직후와 DOM 큰 변경 시, 에이전트가 대상별 해석 결과를 호스트에 보고. 트레이에 "Codex 26.1209: 14개 중 2개 대상 못 찾음", 로그에 상세 기록.
- **도구:** `coskin probe` — 실행 중인 앱의 DOM 지문(역할·data 속성·구조)을 덤프해 새 프로파일 초안을 만든다. 덤프는 테스트 픽스처로 저장해 **앱 버전별 DOM 스냅샷 테스트**를 돌린다.

### 2.2 연결 모델: 폴링 → 상태 동기화

- 호스트는 창마다 **desired state**(테마 요약, 재생 여부, 보임 여부)를 seq 번호와 함께 보내고, 에이전트가 적용 후 ack. 멱등이라 응답 하나 잃어도 다음 동기화에서 회복.
- 생존 확인은 **에이전트가 보내는 하트비트**로 판단하고, 단조 시계 기준 **연속 N회(예: 5초×3) 누락**일 때만 끊김으로 본다. 단일 타임아웃으로 30초 제외하는 정책 폐지.
- 창별 Session Actor가 독립 처리 → 한 창이 느려도 다른 창·트레이는 영향 없음. 긴 작업은 별도 작업 큐로 보내고 하트비트를 막지 않음.
- 라이브러리 잠금은 메타데이터 갱신 구간에만. 다운로드·디코드·해시는 잠금 밖에서 수행 후 짧게 커밋.
- 에이전트 watchdog은 `dispose` 대신 **안전 모드**(장식 유지, 모션 정지, 초안 보존)로 전환하고 재연결 시 복귀.
- 에이전트를 **isolated world**에서 실행하고 바인딩을 그 컨텍스트에만 등록 → 페이지 스크립트가 호스트 API 호출 불가. DOM은 공유되므로 꾸미기 기능은 그대로.
- 문자열 `Evaluate` 61곳 → 스키마 기반 RPC 하나로 교체(아래 2.4).

### 2.3 다중 앱 지원 (Codex, Claude 데스크톱, Orca)

이 PC에서 실행 파일을 직접 읽은 결과 (Electron fuse = 앱이 빌드 때 켜고 끄는 보안 스위치):

| 앱 | 런타임 | 설치 | 무결성/연결 관련 설정 | 판단 |
|---|---|---|---|---|
| Orca | Electron 45.6.1 | 사용자 폴더 일반 설치 | ASAR 무결성 검사 꺼짐, 디버그 인자 허용 | 가장 쉬움 |
| Antigravity | Electron 44.9.1 (VS Code 계열) | 사용자 폴더 일반 설치 | Orca와 동일하게 허용적 | 쉬움. VS Code 워크벤치 DOM(`.monaco-workbench`, `.part.*`)이 매우 안정적이라 프로파일 유지비가 가장 낮음 |
| Claude 데스크톱 | Electron 45.7.0 | MSIX | RunAsNode·NODE_OPTIONS·inspect 인자 모두 꺼짐, ASAR 무결성 검사 켜짐 | 어려움. 앱이 의도적으로 막아 둔 보호를 우회하지 않는다는 원칙상, 공식적으로 허용되는 연결 경로가 있을 때만 지원 |
| Codex 26.1209 | **Electron 아님** — `chrome.dll` 159 기반 Chromium 빌드(`ChatGPT.exe`, `elevation_service.exe`, `IwaKeyDistribution`) | MSIX, 2026-12-11 업데이트 | Electron fuse 없음 | 기존 연결 방식(Electron 메인 프로세스 + `webContents.debugger`)이 통째로 안 맞을 가능성 큼 → **최우선 spike** |

`IAppTarget` 인터페이스가 앱별 차이를 모두 흡수한다:

| 책임 | 설명 |
|---|---|
| `Discover` | 설치 위치·버전 찾기 (MSIX 패키지 / 일반 설치 경로) |
| `Verify` | 서명·게시자·패키지 패밀리 확인 (앱마다 다른 신뢰 기준) |
| `Attach` | 연결 방식. Codex는 기존 네이티브 브리지 유지, 다른 앱은 앱별 가능성 검증 후 결정 |
| `PageContract` | 어떤 URL/창이 메인·분리 창·꾸미면 안 되는 창인지 |
| `Profiles` | 해당 앱의 로케이터 프로파일 집합 |

- 원칙 유지: 앱 실행 파일·ASAR은 절대 수정하지 않고, 무결성 검증도 끄지 않는다.
- Claude·Orca는 **먼저 1~2일짜리 가능성 검증(spike)**: 연결 방식이 앱 설정(Electron fuse 등)에 막히는지, 패키지 앱에서 실행 인자를 줄 수 있는지 확인한 뒤 어댑터를 만든다.
- 테마 호환: 논리 대상 기반이라 테마 하나를 여러 앱에 적용 가능. 앱별 미세 조정은 `appId`별 오버라이드로.
- 테마 문서에 `targets: ["openai.codex.desktop", …]`를 선택 필드로 추가 — 없으면 Codex 전용으로 간주(기존 패키지 완전 호환).

### 2.4 메시지 계약 단일화

- `protocol/` 아래 스키마(JSON Schema 또는 TS 타입 정의 1곳) → C# record와 TS 타입을 **생성**.
- 각 메시지에 `v`(프로토콜 버전), `seq`, `kind`(request/response/event). 호스트·에이전트 버전이 달라도 협상.
- 한도 값(`768MiB`, 픽셀 수 등)도 `protocol/limits.json` 하나에서 생성. Python 패키저는 C# CLI 동사(`coskin pack`)로 대체.

---

## 3. 코드 관리 방식

### 3.1 저장소 구조

```
host/      CoSkin.Core, CoSkin.Protocol, CoSkin.Session, CoSkin.Targets.{Codex,Claude,Orca}, CoSkin.Shell, *.Tests
agent/     src/{runtime,locator,health,ui}, src/apps/{codex,claude,orca}  (전부 strict TS)
protocol/  schema, limits.json, 생성기
profiles/  <appId>/<from-version>.json, fixtures/<appId>/<version>/dom.json
tools/     probe, pack, release
docs/
```

### 3.2 규칙

- **브랜치:** `main` 보호, 짧은 기능 브랜치, PR 머지. 커밋은 한 가지 변경만.
- **CI (GitHub Actions, windows-latest):** `npm ci` → bundle → typecheck → lint → test → `dotnet build/test` (.NET 10) → 프로파일 서명·스키마 검증 → DOM 스냅샷 테스트. 릴리스는 태그 기반.
- **`npm test`에 `pretest` 번들 단계 추가**(지금은 번들 없으면 실패).
- **테스트 층:** 코어 단위 테스트 / 프로토콜 계약 테스트(C#↔TS 왕복) / 앱 버전별 DOM 스냅샷 테스트 / 호스트 복구 경로 테스트 / 선택적 실앱 스모크.
- **모듈 규칙:** 파일 400줄 넘으면 분리 검토, 앱 이름이 들어간 코드는 `Targets.*`·`agent/src/apps/*` 밖에 두지 않음.
- **언어:** 호스트 C# 유지, 렌더러는 TypeScript로 단계 전환. Rust 전환은 이득이 없어 하지 않음(근거: 이전 분석).
- **저장 구조:** `revisions/<앞 2글자>/…`로 분산, 기존 평면 파일은 읽기 호환 + 첫 실행 시 이동.

---

## 4. 단계별 진행 (각 단계 끝에 릴리스 가능)

| 단계 | 내용 | 규모 |
|---|---|---|
| **P-1 Codex 런타임 확인** (완료: 26.1209에서 네이티브 브리지로 연결 확인) | 12-11 업데이트로 Chromium 기반이 된 Codex에 현재 CoSkin이 붙는지 확인, 안 되면 새 연결 방식 설계 (이 결과가 `IAppTarget` 설계의 첫 입력) | 2~3일 |
| **P0 안정화** (완료) | 하트비트 누락 N회 정책·30초 제외 폐지·watchdog 안전 모드 / Codex 26.1209 대응 / 상위 버그 수정(업데이트 누적, 실패 자산 재시도, 클릭 시 idle 정지, `style:null`, 초안 차단, 원자적 쓰기 flush, UNC 경로) / `pretest` / CI | 1~2주 |
| **P1 계약·세션** (완료: 프로토콜 정의·생성기, 타입 있는 호출, 창별 세션, 잠금 축소, isolated world) | `protocol/` 도입, 문자열 Evaluate 제거, `Program.cs`를 Session Actor로 분해, isolated world, 잠금 범위 축소 | 2~3주 |
| **P2 프로파일화** (완료: 로케이터·프로파일·핫픽스 `targets`·진단 보고·트레이 표시·`coskin probe`·DOM 스냅샷 테스트) | 로케이터 + 선언형 프로파일, health report, `coskin probe`, DOM 스냅샷 테스트, Codex 어댑터 이전 | 2~3주 |
| **P3 다중 앱** (보류: P0~P2 안정화 후 결정) | `IAppTarget` 추상화 → Claude·Orca spike → 어댑터·프로파일 | 2~4주 |
| **P4 정리** (완료: 렌더러 83개 파일 strict 타입 검사, 패키지 스트리밍 내보내기·가져오기, `build.mjs` 단일 진입점. 저장 구조 이전은 롤백 호환 때문에 하지 않음) | 렌더러 strict TS 완료, 자산 스트리밍, 저장 구조 이전, 빌드 진입점 통합 | 3~4주 |

---

## 부록: 분석 출처

- 호스트·네이티브 브리지 리뷰, 렌더러·코어 리뷰, 언어/구조 백지 평가 (Fable 5.2 에이전트) — 주요 항목은 코드로 재확인.
- 진단 로그: `%LOCALAPPDATA%\CoSkin\diagnostics\resident.jsonl(.previous)` 집계.

## 진행 기록 (2026-12-12)

- 연결: 창마다 매 주기 3~5번이던 Codex 호출을 1번 확인 + 1번 상태 전달로 줄임. 렌더러 요청 처리를 CDP 수신 루프 밖(스레드 풀)으로 옮겨 대형 요청이 응답을 막지 않게 함.
- 렌더러: 화면에 들어온 행들을 한 번에 그림(IntersectionObserver 일괄 처리), 숨겨진 창에서는 MCP 게스트 동기화를 쉬고 다시 보일 때 갱신, 번역 키 누락 시 페이지 전체가 멈추지 않도록 대체 문구 사용.
- 관리: 중복된 링크 검사 헬퍼 5개를 `AtomicFile.RejectLinks`로 통합, 요청 처리 코드를 `Program.Requests.cs`로 분리, GitHub Actions CI(lint·typecheck·test·호스트 빌드/테스트) 추가.
- 저장소 정리(사용자 승인): 시작 시 `Library.Compact`가 삭제된 테마의 저장본, 최신·적용 중·초안 기준이 아닌 저장본, 그것들만 쓰던 자산을 날짜별 백업 폴더(`<저장소>/Cleanup Backup`, `<자산 폴더>/.coskin-cleanup-backup`)로 옮기고 30일 뒤 삭제. 하루 안에 올린 자산은 보존.
  - 안전장치(Fable·astra 검토 반영): 남겨야 할 저장본이 하나라도 없거나 깨졌거나, 초안을 읽지 못하거나, 라이브러리가 비어 있으면 아무것도 옮기지 않고 오래된 백업도 지우지 않음. 백업마다 `manifest.json`(원래 위치·사유) 기록. 옮긴 저장본·자산이 다시 필요해지면 읽는 순간 백업에서 자동 복구. 사용자 지정 자산 폴더는 `.coskin-store-id` 표시로 소유 저장소를 확인하고, 처음 보는 폴더는 표시만 하고 다음 실행부터 정리, 다른 저장소 표시면 정리 안 함. 기존 자산을 재사용하면 수정 시각을 갱신해 유예 기간이 다시 적용됨.
- 연결(검토 반영): 페이지가 새로고침돼 렌더러를 다시 주입할 때 버전·세션·핫픽스 메타데이터와 호환 핫픽스를 다시 보냄. 한 주기에서 같은 창의 실패는 한 번만 셈. 실패한 주기 다음에는 재생·표시 상태를 다시 보냄(예약만 남고 재생이 멈추는 문제). 브리지 임대(90초)를 모든 명령에서 갱신. 미디어 가로채기를 `resourceType: Media`로 한정. 언어 설정 요청은 라이브러리 잠금 밖에서 처리. 트레이 열기 판정이 26.1209 사이드바에서도 동작.
- 기타: 종료 시 초안 저장 실패를 진단 로그에 남기고 다른 창은 계속 저장. 복사된 Codex 런타임 정리는 네이티브 연결이 실제로 성공한 뒤에만 실행. 업데이트 작업 폴더 정리는 업데이트가 만든 GUID 이름 폴더로 한정. 검색 버튼 라벨이 바뀌어도 사이드바 헤더의 아이콘 버튼 줄을 찾아 CoSkin 버튼을 배치. 테스트가 실제 저장소 진단 로그에 쓰지 않음. 단일 실행 파일 압축으로 74MB → 38MB.
- 보류: 실행 파일 트리밍(COM `dynamic`·리플렉션 JSON 정리 선행 필요).
- 화면(실제 Codex에서 확인): 프로필(펫) 헤더가 있는 대화에서 메인 영역 위쪽을 덮던 밝은 그라데이션 띠(표식 없는 `pointer-events-none` 요소)를 배경 투명화 대상에 추가. 폴더 밖 고정 스레드는 기본 왼쪽 여백이 0이라 테마 아이콘이 행 가장자리에 붙어 있던 문제를, 아이콘이 최소한 세로 여백만큼 안쪽에 오도록 바꿔 폴더 안 스레드와 같은 열에 정렬. DOM 진단에 `threadRows`(행 여백·아이콘·글리프 위치) 추가.
- 실제 Codex 확인(통합 테스트 빌드, `COSKIN_INTEGRATION`에서만 있는 `integration-reload`/`integration-state` 명령): 페이지를 새로고침하면 전역 값이 모두 사라지고, 같은 연결에서 약 20초 안에 렌더러가 다시 주입되며 호스트 버전·엔진 버전·세션·호환 핫픽스·미디어 백엔드가 모두 다시 전달됨(이전에는 새 연결일 때만 전달). 새로고침 뒤 테마·CoSkin 버튼·라이브러리 정상, `renderer-retry` 0건.
- 새로고침 직후 재주입 경합(실제 Codex에서 재현·수정): 렌더러가 Codex 화면 마운트 전에 주입되면 Codex가 `#root` 내용을 바꾸면서 전체 배경 장식이 빠지는데, 장식 관리자는 대상(`#root`)이 살아 있으니 장식도 살아 있다고 보고 다시 만들지 않았음. 장식 층이 대상에서 빠졌으면 다시 만들고, 앱이 장식 층을 제거한 변경도 다시 그리기 사유로 봄(CoSkin이 스스로 지운 층은 제외). 새로고침 5회 모두 배경 영상 복구 확인.
- 절전 복귀: 감시 타이머가 멈춰 있던 시간을 침묵 시간에서 뺌. 별도 headless Edge에서 페이지를 41초 얼려 확인(이전 로직 "lost", 새 로직 "silent").
- P2 프로파일화(1차): 어댑터에 박혀 있던 Codex DOM 규칙(셀렉터·라벨·속성 이름·칠하기 대상 셀렉터)을 `profiles/openai.codex.desktop/26.924.json`(기본)과 `26.1209.json`(기본을 상속, 기대값만 바꿈)으로 옮김. 프로파일은 "이 버전 이상"에 적용되고, 모르는 새 버전은 가장 최신 프로파일을 씀. 새 로케이터(`src/renderer/locator.js`)가 대상마다 정해진 순서(ARIA·data 속성·구조·클래스 접두)로 찾고, 어떤 방식으로 찾았는지 기록. 대체 경로는 기존 표식이 페이지에 하나라도 남아 있으면 돌지 않아 현재 26.1209 화면 결과는 이전과 같음(스냅샷 테스트로 고정).
- 상태 보고: `window.__coskin.locatorHealth()`와 기존 `compatibilityDiagnostics`·`domProbe`에 대상별 찾음/못 찾음/여러 개, 찾은 방식, 대체 경로 사용 여부, 핵심 대상 누락 목록, 최근 변화 기록(최대 16개)을 넣음. 트레이 표시·로그 기록 등 호스트 연결은 아직 안 함.
- 핫픽스: 서명된 호환 핫픽스에 `targets`(대상별 표식: data 속성, 클래스 토큰·접두, 역할, 접근성 이름. 셀렉터 문자열·코드 불가)를 넣을 수 있게 렌더러 쪽 검증·적용을 추가. 호스트 검증(`AppCompatibilityStore`)이 아직 이 필드를 거부하므로 호스트 수정 뒤에 쓸 수 있음.
- 테스트: 26.1209 DOM 스냅샷(`profiles/fixtures/openai.codex.desktop/26.1209/dom.json`)과 작은 가짜 DOM으로 대상 해석·대체 경로·상속·버전 선택·핫픽스 검증·상태 보고 테스트 17개 추가(전체 406개 통과).
- 남은 것: `coskin probe` 도구, `surface-discovery`·`page-surfaces`·`mutation-impact`·`component-discovery`의 세부 셀렉터 이전, 실제 Codex에서 상태 보고·대체 경로 확인.
- P1 계약·세션(진행): `protocol/protocol.json`(렌더러 메서드·페이지 함수·전역 값·고정 조회식·요청 op 목록)과 `protocol/limits.json`(용량·해상도 한도)을 단일 원본으로 두고 `node scripts/gen-protocol.mjs`가 `Protocol.g.cs`·`src/core/protocol.g.js(.d.ts)`를 생성(`npm test`가 생성물이 낡으면 실패, Python 패키저 한도 일치도 검사). 호스트→렌더러 문자열 조합 호출을 모두 `RendererScript`/`cdp.Call(RendererMethod.X.With(...))` 한 경로로 바꿔 인수는 항상 JSON 인코딩. `Program.cs`의 창별 상태·동기화를 `WindowSession`(창 하나)과 `WindowSessions`(용량 계획·주기)로 분리해 창마다 병렬로 동기화하고, 3초 안에 끝나지 않은 창은 배경에서 계속하며 다음 주기에서 건너뜀(누락 횟수·재시도도 창별). 하트비트·요약 알림은 창별 동시 전송, 첫 가져오기는 주기 밖에서 실행. 라이브러리 잠금은 가져오기·자산 쓰기의 해독·검증, 저장·초안 문서 검증, 내보내기의 자산 읽기·압축을 잠금 밖으로 옮기고 저장소·기록 쓰기만 잠금 안에 둠. 실제 Codex에서 다중 창 재연결·새로고침 재주입은 아직 확인 전.
- P2 이어서: 남은 Codex 셀렉터(`surface-discovery`·`page-surfaces`·`component-discovery`·`mutation-impact`·`background-view`·`mcp-*`·`layers` 등)를 프로필 `paint`·`labels`·`patterns`로 옮김. 옮기기 전에 찍어 둔 결과(`surfaces.golden.json`)와 비교해 세 스냅샷 모두 결과가 같음. `node scripts/coskin-probe.mjs`(읽기 전용 `health` 요청)로 상주 CoSkin에서 DOM 구조 지문(글자는 길이로만 남김)·대상 상태를 받아 스냅샷과 프로필 초안 보고서를 만듦. 실제 26.1209.22210에서 돌려 보니 프로젝트 행이 15개 있어 `legacy` 표시를 되돌렸고, 내비게이션 레일은 없어 `legacy`가 맞음. 설치된 렌더러는 아직 지문을 안 보내 스냅샷은 만들지 않음. 전체 426개 통과.
- P0 마무리: `fit: "tile"`(바둑판식) 실제 구현(이미지·GIF는 원래 크기로 반복, 영상은 프레임마다 패턴으로 칠함, 편집기에 "바둑판식" 추가). 테마 적용·저장 때 자산 전체를 잠금 안에서 다시 읽고 해시하던 것을, 한 번 검증한 파일은 크기·수정 시각이 같으면 건너뛰게 함(바뀐 파일은 다시 검증해 거절, 영상 전송 단계의 해시 검증은 그대로).
- 진단 표시: 렌더러의 대상별 진단(`locatorHealth`)을 호스트가 1분마다 읽어, 결과가 바뀔 때 로그(`locator-health`, `locator-health-degraded`)를 남기고 핵심 대상을 못 찾으면 트레이 안내에 "Codex 26.1209: 14개 중 2개 대상 못 찾음"처럼 표시. 서명 핫픽스의 `targets` 필드를 호스트 검증에서도 허용(렌더러와 같은 규칙).
- 격리 실행(isolated world): 렌더러를 페이지와 분리된 실행 공간 `CoSkin`에서 실행하고 요청 바인딩도 그 공간에만 등록 → 페이지 스크립트는 `__coskin`·`__coskinRequest`를 볼 수 없음. 새로고침으로 공간이 사라지면 한 번 새로 만들고 다시 주입. 브리지가 지원하지 않으면 기존 메인 월드 방식으로 동작. MCP 앱 웹뷰의 Electron 전용 메서드는 페이지 쪽 작은 보조 코드가 대신 실행(MCP 샌드박스 주소일 때만, 호스트 접근 없음). 실제 Codex에서 새로고침 2회 모두 배경 영상·장식 복구, 페이지 쪽에서 CoSkin 함수가 보이지 않음, 라이브러리 열기·닫기 정상 확인.
- probe 실측: 실제 26.1209 DOM 기록(`profiles/fixtures/openai.codex.desktop/26.1209.22210/dom.json`, 대화·제목·프로젝트/스레드 ID는 가림)에서 핵심 대상 모두 찾음. DOM 기록은 1.5초 시간 예산과 깊이 40 제한(호스트 JSON 64단계 한도)을 둠.
- P4 저장 구조 이전(`revisions/<앞 2글자>/`)은 하지 않음: 업데이트 롤백으로 이전 버전 CoSkin이 실행되면 옮긴 저장본을 찾지 못해 라이브러리가 깨지므로 완전한 하위 호환 원칙과 충돌. 정리 기능으로 저장본이 690개로 줄어 평면 구조의 부담도 작음.
- P4 자산 스트리밍·빌드 진입점 통합: 테마 내보내기는 저장 자산을 파일에서 ZIP 항목으로 직접 흘려 쓰며 SHA-256을 확인(손상 자산이면 실패하고 대상·임시 파일을 남기지 않음, ZIP 바이트는 기존과 동일)해 최대 메모리가 테마 크기에 비례하지 않음. 렌더러 조각 내보내기는 전송 파일에 직접 쓰고, 가져오기는 전송 파일을 스트림으로 읽어 패키지 전체 사본을 없앰. `node scripts/build.mjs`가 프로토콜 생성물 확인 → (`--native` 시 네이티브 DLL 빌드, 없으면 안내) → 렌더러 번들 → 로더 빌드/배포를 차례로 수행하고 `build.ps1`은 이를 호출하는 얇은 래퍼.
- P4 렌더러 strict TS: `tsconfig.renderer.json`(checkJs, 파일별 `// @ts-check`)로 `src/renderer` JS 83개 전부를 strict 검사에 넣고 JSDoc 타입만 추가(`npm run typecheck`가 두 설정 모두 검사). 검사로 찾은 버그 2건 수정: 전송 검증 오류 메시지가 한국어에서 비어 있던 문제, 없는 프로필을 가리키는 바인딩이 있으면 자동 글자색 계산이 예외로 렌더를 멈추던 문제. 전체 432개 통과.
