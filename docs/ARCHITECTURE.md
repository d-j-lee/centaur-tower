# 아키텍처

코드를 고치려는 사람을 위한 문서다. 각 부분이 어떻게 동작하는지 적는다. 왜 그렇게 정했는지는 [DECISIONS](DECISIONS.md)의 D번호, Claude Code가 무엇을 남기는지는 [GROUND-TRUTH](GROUND-TRUTH.md)의 절 번호, 무엇을 확인했고 어떤 한계를 받아들였는지는 [VERIFICATION](VERIFICATION.md), 명령과 옵션·정책 키와 기본값·화면과 터미널의 표식은 [README](../README.md)에 있다. 원칙 P1–P9는 [CHARTER](CHARTER.md)에 있다.

## 한눈에

```mermaid
flowchart LR
  subgraph CC["Claude Code"]
    S["세션 · 서브에이전트"]
  end
  subgraph CR["설정 루트 (~/.claude)"]
    T["projects/ 트랜스크립트<br/>subagents/ · tasks/<br/>sessions/ 레지스트리"]
  end
  subgraph CH["상태 디렉터리 (~/.centaur)"]
    E["events/ 텔레메트리<br/>config.json · tower.json<br/>데스크의 저널"]
  end
  HK["훅<br/>src/hooks"]
  subgraph TW["관제탑 프로세스"]
    IDX["인덱스<br/>src/store/index"]
    CORE["코어<br/>src/core"]
    DESK["데스크<br/>src/store/desk"]
    SRV["HTTP<br/>src/server"]
  end
  UI["페이지<br/>web/js"]
  WA["정제된 터미널<br/>src/cli/watch"]

  S -->|"기록"| T
  S -->|"훅 이벤트"| HK
  HK -->|"컨텍스트 · 권한 결정 · 차단"| S
  HK -->|"한 줄씩"| E
  HK -->|"/hook: 지시·북극성 받기, 승인 요청"| SRV
  T --> IDX
  E --> IDX
  IDX --> CORE
  IDX --> SRV
  DESK <--> SRV
  SRV <-->|"/api + SSE, 토큰 헤더"| UI
  T -->|"같은 인덱스와 코어, 읽기만"| WA
  E --> WA
```

흐름은 두 방향이다.

- **관측 (AI → 사람)**: 세션이 이미 쓰는 파일을 읽어 줄이고, 사람의 주의가 필요한 순서로 늘어놓는다. 보는 곳은 관제탑의 페이지와 정제된 터미널(`centaur watch`) 둘이다. Claude Code에 아무것도 하지 않고 훅이 없어도 된다(D2).
- **개입 (사람 → AI)**: 사람이 관제탑에 남긴 것을 훅이 공식 훅 출력(`additionalContext`, `permissionDecision`, `decision: "block"`)으로 세션에 넣는다(D2, GROUND-TRUTH §3). 정제된 터미널은 개입하지 않는다.

스냅샷은 같은 인덱스와 코어로 데이터를 만들어 HTML 파일 하나에 담는다([스냅샷](#스냅샷)).

## 모듈

| 경로 | 하는 일 |
|---|---|
| `bin/centaur.js` | 명령줄 입구: `tower`, `demo`, `watch`, `snapshot`, `hook`, `doctor` |
| `src/cli/args.js` | 명령마다 받는 옵션. 모르는 옵션과 남는 낱말은 오류다 |
| `src/cli/tower.js` | 관제탑 시작과 정지, 하트비트, `--open`의 일회용 주소 |
| `src/cli/watch.js` · `term.js` | 정제된 터미널: 따라갈 세션 고르기, 말과 그리기 · 터미널에 안전한 글과 칸 폭 |
| `src/cli/doctor.js` | 설치 점검 |
| `src/core/normalize.js` | 트랜스크립트 레코드 하나를 정규 레코드로. 레코드의 원시 필드를 읽는 유일한 곳 |
| `src/core/session.js` | 정규 레코드를 접어 세션 모델을 만든다. Edit·Write와 셸 명령의 변경을 기록한다 |
| `src/core/shell.js` | 명령줄 해석: 무엇이 실제로 도는지, 검사인지, 종료 코드가 가려지는지, 파일을 바꾸는지, 어디서 도는지 |
| `src/core/evidence.js` | 증거 상태 |
| `src/core/status.js` | 상태 추론 |
| `src/core/attention.js` | 주의 신호와 정렬 점수 |
| `src/core/story.js` | 턴 → 국면 → 스텝 |
| `src/core/feed.js` | 정제된 터미널이 말할 것: 지난번 본 뒤로 새로 생긴 일 |
| `src/core/gate.js` | 게이트 규칙(`SHELL_RULES`, `MCP_RULE`) |
| `src/core/redact.js` | 마스킹 |
| `src/core/tools.js` · `text.js` · `metrics.js` | 도구의 종류와 라벨, 경로와 글자 도우미(스크래치 판정 포함), 컨텍스트 사용량 |
| `src/store/paths.js` | 설정 루트(`CLAUDE_CONFIG_DIR`, 없으면 `~/.claude`)와 상태 디렉터리(`CENTAUR_HOME`, 없으면 `~/.centaur`)의 자리 |
| `src/store/tail.js` | 쓰이는 중인 JSONL을 바이트 단위로 이어 읽기 |
| `src/store/index.js` | 탐색, 레지스트리, 세션별 요약과 상세 |
| `src/store/state.js` | 상태 디렉터리: 정책 읽기(`readPolicy`), `tower.json`, 텔레메트리, 세션별 작은 파일, 저널 |
| `src/store/desk.js` | 사람이 남긴 것(지시, 고정한 북극성, 승인 결정)과 관제 여부의 권위 |
| `src/server/http.js` | `/api`, SSE, `/hook`, `/open`, 정적 파일 |
| `src/hooks/hook.js` | 훅 런타임 |
| `src/snapshot/snapshot.js` · `bundle.js` | 단일 HTML 내보내기, UI 모듈을 일반 스크립트 하나로 묶는 번들러 |
| `src/demo/fabricate.js` · `scenarios.js` | GROUND-TRUTH의 레코드 형태로 가짜 설정 트리를 쓴다(데모와 테스트 공용). 데모 함대 |
| `web/` | 빌드 없는 UI. `js/`는 ES 모듈, `vendor/`에 Preact·htm, `js/boot.js`는 첫 그리기 전에 도는 일반 스크립트 |
| `hooks/hooks.json` · `skills/` · `agents/` · `.claude-plugin/` | Claude Code 플러그인 |

의존은 한 방향이다. `core`는 `core`만 가져오고 파일·네트워크·시계를 쓰지 않는다. 시각은 부르는 쪽이 넘긴다. `inferStatus`와 `attentionScore`는 시각을 받지 못하면 예외를 낸다. `store`는 `core`를, `server`는 `store`의 `state`·`desk`를 가져오고 인덱스는 주입받는다. `hooks`는 `store`의 `state`·`paths`와 `core`의 `normalize`·`gate`·`text`를 가져온다. `cli`와 `snapshot`이 이것들과 `demo`를 엮는다. `cli/watch.js`는 페이지와 같은 문구를 쓰려고 `web/js/i18n.js`를 가져온다. 이 모듈은 문서(DOM) 없이도 읽히고, 언어는 `setLang()`으로 정한다. `web`은 HTTP API만 알고, 스냅샷에서는 페이지에 담긴 데이터만 안다. 런타임 의존성은 없다(D1).

## 읽기

### 무엇을 읽나

설정 루트(`--root`)마다 아래를 읽는다. 형태와 근거 등급은 GROUND-TRUTH §1·§2에 있다.

| 파일 | 무엇 |
|---|---|
| `projects/<encoded-cwd>/<id>.jsonl` | 세션의 트랜스크립트 |
| 세션 폴더의 `subagents/agent-<a>.jsonl`, `subagents/workflows/<run>/agent-<a>.jsonl` | 서브에이전트와 워크플로 서브에이전트의 트랜스크립트 |
| 그 옆의 `agent-<a>.meta.json` | 종류, 설명, 모델, 띄운 호출의 id, 받은 워크트리 |
| `tasks/<id>/<n>.json` | 작업 목록(덱의 작업 탭) |
| `sessions/<pid>.json` | 레지스트리: 프로세스의 생존과 상태 |

상태 디렉터리에서는 훅 텔레메트리(`events/<id>.jsonl`)와 사람이 확인한 시점(`sessions/<id>/seen.json`)을 읽는다.

### 원시 필드는 normalize만 읽는다

트랜스크립트 레코드의 필드 이름은 `normalize.js`만 다룬다(D3). `normalize`는 어떤 JSON 값을 받아도 예외를 내지 않고, 세션 모델이 기대하는 타입의 필드만 담은 정규 레코드를 낸다. 모르는 최상위 `type`은 `unknown`으로 내고 세션이 종류별로 센다(드리프트 센서). 도구 호출의 입력(`command`, `file_path` 같은 도구 자신의 인자)은 적힌 그대로 넘기고, `session.js`와 `tools.js`가 어떤 값도 믿지 않고 읽는다. 레지스트리, 서브에이전트 메타, 작업 파일은 트랜스크립트가 아니어서 `index.js`가 읽고, 쓰는 필드만 타입을 확인해 남긴다. 훅이 세션의 첫 프롬프트를 찾을 때도 `normalize`로 읽는다.

### 세션 모델

`session.js`는 정규 레코드를 차례로 접는 append-only 리듀서다. 트랜스크립트를 통째로 들고 있지 않고 요약과 줄 번호만 둔다. 글은 잘라 둔다: 프롬프트와 응답 4,000자, 명령 600자, 이름과 id 200자, 작업 id와 상태 64자. 원본 레코드는 화면이 요청할 때 `Tail`이 기억한 줄의 바이트 위치로 디스크에서 다시 읽는다(한 번에 400줄까지). 레코드 하나를 접다가 예외가 나면 그 레코드만 세고(`recordErrors`) 읽기를 계속한다. 명령줄은 200,000자까지만 해석한다. 그보다 길거나 해석기가 예외를 낸 명령은 검사가 아니고 파일을 바꿨을 수 있는 명령으로 둔다.

### 인덱스

`index.js`는 관제탑 메모리에 있는 세션 목록이다. 정제된 터미널과 스냅샷도 같은 인덱스를 저마다 만든다.

- **탐색**: `projects/` 아래의 `.jsonl`. 같은 세션 id의 파일이 두 프로젝트 폴더에 있으면 나중에 쓰인 파일을 읽는다(다른 디렉터리에서 다시 뜬 세션, GROUND-TRUTH §2).
- **보관**: `--days`보다 오래 움직이지 않았고 살아 있는 레지스트리 항목이 없는 세션은 읽지 않고 "보관된 세션"에만 둔다. 열면 읽고, 프로세스가 돌아오거나 파일이 바뀌면 다시 보드에 올린다.
- **주기**: 1초마다 최근 15분 안에 움직였거나, 프로세스가 살아 있거나, 승인 요청이 걸린 세션을 읽는다. 10초마다 디렉터리를 다시 훑는다. 식은 세션은 `stat` 한 번이고 크기나 수정 시각이 바뀌었을 때만 다시 읽는다. 아직 일하던 서브에이전트의 파일도 그렇게 본다.
- **이어 읽기**: `Tail`은 새 바이트만 읽고 끝나지 않은 줄은 다음 읽기로 넘긴다. 파일이 줄어들면 처음부터 다시 읽고 세션 모델을 새로 만든다.
- **서브에이전트**: 메타의 `toolUseId`로 부모의 `Agent` 호출에 잇는다. 어느 호출에도 이어지지 않는 트랜스크립트(워크플로 서브에이전트)는 그 워크플로 실행 아래에 둔다. 닫는 도구 호출(`SubagentHandback`, `StructuredOutput`)이 성공했거나 마지막 응답이 `end_turn`이면 완료, 2분 안에 기록했으면 실행 중, 그 밖에는 조용함이다.
- **실패**: 한 세션을 읽다 난 오류는 그 세션에 적고 다음 세션으로 넘어간다. 오류가 남은 세션은 나이와 상관없이 30초에 한 번까지 다시 읽고, 읽기가 성공하면 오류를 지운다. 요약을 만들지 못한 세션도 이유를 단 빈 세션으로 목록에 남는다(스트립의 "읽지 못함"). 서브에이전트 하나를 읽지 못해도 나머지는 읽는다.
- **건강**: `/api/health`와 `doctor`는 같은 값을 쓴다. 루트마다 `projects/`와 레지스트리가 있는지, 세션과 보관 수, 훅 신호가 보인 세션 수, 깨진 줄, 해석하지 못한 레코드, 읽지 못한 세션과 그 이유, 드리프트.

### 화면으로

`/api`는 개요, 세션 상세, 서브에이전트 상세, 원본 레코드, 타임라인, 검색, 보관된 세션, 건강, 승인 요청 목록을 JSON으로 낸다. `/api/stream`은 SSE로 바뀐 세션의 id(`change`), 새 승인 요청(`approval`), 15초마다 `tick`을 보낸다. 인덱스는 한 번 훑을 때마다 세션이 보여 줄 것(세션 모델, 레지스트리, 훅 신호, 지시의 상태, 승인 요청, 북극성 같은 것)을 한 줄로 접어 앞의 것과 비교하고, 달라진 세션만 `change`로 알린다. 페이지는 토큰을 헤더에 실어야 하므로 `EventSource` 대신 `fetch` 스트림으로 받고(D8), 끊기면 2.5초 뒤 다시 잇는다. 401이 오면 다시 잇지 않고 화면을 잠근다. 관제탑이 다시 시작해 토큰이 바뀐 것이다. 사람이 `/api`로 무언가를 바꾸면 관제탑은 그 세션을 바로 다시 읽고 알린다.

## 압축 (P2)

| 단계 | 단위 | 경계 | 한 번에 보이는 것 |
|---|---|---|---|
| 함대 | 세션 | 트랜스크립트 파일 | 랙의 구역마다 스트립 7개, 나머지는 "n개 더 보기"로 접는다. 쉬는 중 구역은 접혀 있다 |
| 세션 | 턴 | 사람의 프롬프트, 또는 사람이 시작하지 않은 턴을 여는 레코드(백그라운드 작업의 알림, 다른 세션의 메시지, 예약된 확인) | 마지막 턴만 펼친다 |
| 턴 | 국면 | AI가 도구를 쓰기 직전에 한 말, 진행 중으로 바뀐 작업 항목, 턴 도중에 사람이 넣은 메시지(중간 지시), 컨텍스트 압축, 턴을 끝냈다가 이어진 보고 | 8개를 넘으면 앞 3개와 뒤 4개, 가운데는 접는다 |
| 국면 | 스텝 | 같은 종류의 도구 호출이 이어지는 구간 | 칩 한 줄. 라벨 4개, 호출 40개까지 |
| 스텝 | 레코드 | 원본 한 줄 | 요청할 때 디스크에서 다시 읽는다 |

국면 제목은 모델을 부르지 않고 세션이 이미 한 말로 짓는다(D5). 정제된 터미널은 같은 이야기를 국면 단위로 흘린다([정제된 터미널](#정제된-터미널)).

## 상태 추론

상태는 넷이다: 나를 기다림 · 작업 중 · 내 차례 · 쉬는 중(`needs_you`, `working`, `your_turn`, `idle`). 상태마다 이유와 근거가 붙는다. 근거는 **관측**(레지스트리, 훅, 대기 중인 질문처럼 직접 본 것)과 **추론**(트랜스크립트의 꼬리와 경과 시간)이다(D4, P1, P4). 아래에서 이유는 화면의 말 뒤에 `status.js`와 `i18n.js`(`reason.<코드>`)의 코드를 붙인다.

### 생존

"프로세스가 사라졌다"는 둘 중 하나다: 마지막 레코드 뒤에 `SessionEnd` 훅이 왔다, 또는 생존을 확인할 수 있는 설정 루트에 그 세션의 살아 있는 레지스트리 항목이 없다. 레지스트리 항목(GROUND-TRUTH §1)은 이렇게 읽는다.

- pid가 신호 0에 답하면(권한 거부도 답으로 본다) 살아 있다.
- 리눅스에서 항목에 `procStart`가 있으면 `/proc/<pid>/stat`의 시작 시각과 맞대 본다. 다르면 pid가 재사용된 것이라 죽은 것으로 본다.
- 맞대 볼 수 없으면(`/proc`가 없는 Windows와 macOS, `procStart`가 없는 항목) 답하는 pid를 세션에 묶지 못하므로 그 항목이 말하는 상태는 추론이다. 항목의 `startedAt`이 기계가 부팅한 때보다 1분 넘게 이르면 죽은 것으로 본다.
- 항목의 `pidDomain`이 이 프로세스와 다른 pid 네임스페이스를 가리키면 확인할 수 없다. `/proc`가 없는 곳에서는 리눅스에서 쓰인 항목이 모두 그렇다. 그 항목으로는 아무것도 단정하지 않고, 그런 항목이 있는 루트에서는 "항목 없음"도 죽었다는 뜻이 되지 않는다.
- 같은 세션 id의 항목이 여럿이면 확인된 생존, 확인되지 않은 생존, 알 수 없음, 죽음 순으로 고르고, 같으면 나중에 시작한 것을 고른다.

### 순서

위에서부터 처음 맞는 줄이 상태를 정한다.

| # | 조건 | 상태 · 이유 | 근거 |
|---|---|---|---|
| 1 | 답을 기다리는 `AskUserQuestion`·`ExitPlanMode` 호출이 있고, 프로세스가 사라졌다 | 쉬는 중 · 중단됨(`interrupted`) | 관측 |
| | … 살아 있는 레지스트리 항목 없이 6시간이 지났다 | 쉬는 중 · 멈춤(`abandoned`) | 추론 |
| | … 그 밖 | 나를 기다림 · 질문(`question`) / 계획 검토(`plan`) | 관측. 6시간이 지나 레지스트리만 살아 있다고 말하면 그 항목의 근거 |
| 2 | 데스크에 대기 중인 승인 요청이 있다 | 나를 기다림 · 승인 대기(`approval`) | 관측 |
| 3 | 살아 있는 레지스트리 항목이 `waiting` | 나를 기다림 · 권한 요청(`permission`, 훅이 연 프롬프트가 있으면) / 입력 대기(`waiting`) | 관측 / 항목의 근거 |
| | 항목이 `busy`·`idle`인데 훅이 권한 프롬프트를 본 뒤로 바뀌지 않았다 | 나를 기다림 · 권한 요청(`permission`) | 관측 |
| | 항목이 `busy` | 작업 중 · 실행 중(`busy`) | 항목의 근거 |
| | 항목이 `idle`이고 백그라운드 작업이 돈다 | 작업 중 · 백그라운드 작업 중(`background`) | 추론 |
| | 항목이 `idle` | 내 차례 · 보고(`turn_done`), API 오류로 끝났으면 오류로 끝남(`turn_failed`). 기록이 없으면 쉬는 중 · 비어 있음(`empty`) | 항목의 근거 |
| 4 | 프로세스가 사라지지 않았고 훅이 본 권한 프롬프트가 열려 있다 | 나를 기다림 · 권한 요청(`permission`). 6시간이 지났으면 응답 없음(`maybe_blocked`) | 관측. 6시간이 지났으면 추론 |
| 5 | 꼬리가 열려 있다: 결과 없는 도구 호출, 또는 마지막 레코드가 프롬프트·깨우는 레코드·도구 결과·`tool_use`로 멈춘 응답 | 프로세스가 사라졌으면 쉬는 중 · 중단됨(`interrupted`). 2분 안에 활동이 있었으면 작업 중 · 실행 중(`recent_activity`). 결과 없는 호출이 있고 6시간이 안 됐으면 나를 기다림 · 응답 없음(`maybe_blocked`). 그 밖에는 쉬는 중 · 멈춤(`abandoned`) | 중단됨은 관측, 나머지는 추론 |
| 6 | 기록이 없다 | 쉬는 중 · 비어 있음(`empty`) | 프로세스가 사라진 것을 봤으면 관측, 아니면 추론 |
| 7 | 프로세스가 사라지지 않았고 백그라운드 작업이 돈다 | 작업 중 · 백그라운드 작업 중(`background`) | 추론 |
| 8 | 프로세스가 사라졌고 사람이 마지막 기록까지 확인했다 | 쉬는 중 · 확인함(`reviewed`) | 관측 |
| 9 | 마지막 활동이 12시간 전이다 | 쉬는 중 · 오래됨(`parked`) | 프로세스가 사라진 것을 봤으면 관측, 아니면 추론 |
| 10 | 그 밖 | 내 차례 · 보고(`turn_done`), API 오류로 끝났으면 오류로 끝남(`turn_failed`) | 프로세스가 사라진 것을 봤으면 관측, 아니면 추론 |

- "항목의 근거"는 pid를 시작 시각으로 세션에 묶었으면 관측, 묶지 못했으면 추론이다.
- 살아 있는 항목이 `waiting`·`busy`·`idle`이 아닌 상태를 말하면 3번 줄은 건너뛰고 4번 줄부터 본다.
- 사람이 다음 프롬프트를 넣거나 턴을 중단하면 답을 기다리던 호출은 대기에서 빠진다.
- 5번의 "활동"은 `Agent` 호출만 기다리는 동안이면 그 서브에이전트들의 기록도 센다. 포그라운드 서브에이전트는 세션의 트랜스크립트가 아니라 자기 트랜스크립트에 쓰기 때문이다.
- 권한 프롬프트는 훅 텔레메트리(`PreToolUse`, `PermissionRequest`, `Notification`)로 도구 호출마다, 세션과 서브에이전트를 나눠 추적한다. 훅 이벤트가 그 호출이나 턴이나 세션의 끝을 알리면(`PostToolBatch`, `UserPromptSubmit`, `Stop`, `SessionEnd`) 닫는다. 훅이 그것을 알리지 못했어도 프롬프트가 열린 트랜스크립트가 그 뒤로 이어지고 그보다 먼저 낸 호출이 모두 결과를 받았으면 닫힌 것으로 본다.
- 백그라운드 작업(백그라운드 에이전트와 워크플로 실행)은 완료 알림이 올 때까지 돈다고 본다. 그 트랜스크립트가 움직이는 동안은 늘 그렇다. 조용해진 뒤에는, 레지스트리가 살아 있는 프로세스를 보이면 그 프로세스가 시작한 뒤에 띄운 작업만, 레지스트리가 말해 주지 않으면 띄운 지 12시간까지다. 살아 있는 프로세스보다 먼저 띄운 작업은 끝난 이전 프로세스의 것이라 알림이 오지 않는다.

### 주의 신호와 정렬

`attention.js`가 세션마다 신호를 내고 등급을 매긴다. 스트립에는 가장 급한 신호 하나가 올라간다(P1). 신호의 코드는 `i18n.js`의 `sig.<코드>`다.

| 등급 | 신호 |
|---|---|
| 3 | 근거가 관측인 나를 기다림. 코드는 상태의 이유 그대로다(`question`, `plan`, `permission`, `approval`, `waiting`) |
| 2 | 근거가 추론인 나를 기다림(응답 없음(`maybe_blocked`) 같은 것), 같은 실패 n회(`error_loop`: 이번 턴의 마지막 도구 호출들이 잇달아 3번 이상 실패), 컨텍스트 92% 이상(`context_high`), 오류로 턴이 끝남(`turn_failed`), 검사 실패 중(`failing`) |
| 1 | 컨텍스트 80% 이상(`context_high`), 보고 도착(`review`: 내 차례이고 아직 확인하지 않음) |
| 0 | 수정 후 미검증(`unverified`: 증거가 검사 없음이나 수정 후 미검증), 검사 결과 가려짐(`unclear`), 중단됨(`interrupted`) |

같은 실패와 컨텍스트 신호는 작업 중이거나 나를 기다리는 세션에만, 보고와 검사 신호는 내 차례인 세션에만 붙는다. 랙은 구역 순서(나를 기다림, 작업 중, 내 차례, 쉬는 중) 안에서 점수 순으로 늘어놓고, 같으면 최근 활동 순이다. 점수는 가장 급한 신호의 등급 × 1000에 그 상태로 기다린 분(999까지)을 더한 것이다. 컨텍스트 창 크기는 트랜스크립트에 없어서(GROUND-TRUTH §2) 200k로 가정하고, 세션이 스스로 200k를 넘겼거나 모델 id에 `[1m]`이 있으면 1M으로 본다.

## 증거

증거 상태는 실제로 실행된 명령과 그 종료 코드에서만 나온다(P4, D9). "검증됨"은 검사가 통과했다는 뜻이지 코드가 옳다는 뜻이 아니다(CHARTER 4절).

### 여섯 상태

위에서부터 처음 맞는 것이다.

| 화면 | 코드 | 언제 |
|---|---|---|
| 변경 없음 | `na` | 관측된 변경이 없다. 검사가 실패했어도 이 상태다 |
| 검사 없음 | `none` | 변경은 있는데 상태를 정하는 검사가 없다 |
| 실패 중 | `failing` | 어느 한 종류라도 마지막 실행이 실패했다 |
| 검증됨 | `verified` | 한 종류 이상의 마지막 실행이 마지막 변경 뒤에 통과했다 |
| 결과 가려짐 | `unclear` | 마지막 변경 뒤에 통과한 종류는 없고, 마지막 변경 뒤에 돈 종류별 마지막 실행 가운데 결과가 가려진 것이 있다 |
| 수정 후 미검증 | `stale` | 그 밖. 검사는 마지막 변경 전에만 돌았다 |

검사의 종류는 테스트, 타입 검사, 린트, 빌드다. 종류마다 가장 늦게 돈 실행으로 판정한다(D12). 덱은 종류별 결과와 마지막 검사 뒤의 변경 수를 함께 보여 준다.

### 앞뒤

변경과 검사, 검사와 검사의 앞뒤는 `evidence.js`가 이렇게 가린다(D12).

- 한 트랜스크립트 안에서는 줄 순서다. 트랜스크립트는 일어난 순서대로 쓰이므로, 시계가 뒤로 가거나 시계가 늦은 호스트에서 재개해도 줄이 정한다.
- 서로 다른 트랜스크립트 사이(세션과 서브에이전트, 서브에이전트끼리)는 기록 시각이다. 같은 밀리초이거나 어느 한쪽에 시각이 없으면 변경이 나중이다. 서브에이전트의 변경과 서브에이전트의 검사가 같은 시각이면 검사가 나중이다. 한 명령이 바꾸고 검사한 경우(`npm install && npm test`)다.
- 서브에이전트의 검사는 자기 트랜스크립트의 순서를 지킨다. 시각이 없거나 앞 검사보다 이르게 찍힌 검사는 앞 검사의 자리에 서고, 앞 검사가 없으면 맨 앞에 서서 가장 늦은 검사가 되지 못한다. 같은 시각이면 서브에이전트의 검사가 먼저다.
- 한 명령줄 안에서 검사 뒤에 파일을 바꾸면(`npm test && prettier --write .`) 그 변경은 검사 뒤에 놓인다(D29). `shell.js`의 `changedAfter(analyzeCommand(…))`가 그 줄의 마지막 검사(그 검사가 파이프로 넘기는 명령까지 함께 돈다고 본다) 뒤에 변경이 있는지 말하고, `session.js`가 그 변경을 명령의 줄과 다음 줄 사이에 놓는다. 서브에이전트의 명령이면 결과가 온 시각에, 결과가 오기 전에는 시작 1ms 뒤에 놓는다. 검사 앞의 변경과 검사 자신의 리다이렉트(`npm test > src/out.txt`)는 그 검사가 본 것이다.

### 무엇이 검사인가

`shell.js`의 `analyzeCommand`가 명령줄을 단순 명령으로 쪼개고, 명령마다 argv로 종류를 정한다. argv는 따옴표를 벗기고, 실행기와 리다이렉트를 건너뛰고, 명령 이름을 확장자 없는 소문자 기본 이름으로 줄인 실제 낱말이다. 줄의 글자는 보지 않는다. `git commit -m "npm test"`와 `echo "npm test"`는 검사가 아니다. 줄의 종류는 줄에 든 가장 앞선 종류(테스트, 타입 검사, 린트, 빌드 순)이고, 그 종류의 마지막 명령이 검사 자신이다(`checkOf(analyzeCommand(…))`: `cd app && npm test 2>&1 | tail -5`에서는 `npm test 2>&1`). 정제된 터미널은 통과한 검사를 그 명령으로 부른다. 실패했거나 결과가 가려진 검사는 그 명령이 든 줄로 부른다. 줄의 어느 부분이 결과를 정했는지 모르기 때문이다.

- 실행기와 도구 자신의 옵션을 건너뛴 도구로 판단한다: `timeout 60 npm test`, `env CI=1 npx jest`, `pnpm --filter web test`, `python -m pytest`는 모두 테스트다. 도구별 규칙은 `shell.js`의 `KINDS`에 있다.
- 패키지 스크립트와 `make` 타깃은 이름으로만 판단한다. `test`·`e2e`·`check`, `typecheck` 계열, `lint`, `build`, 그 이름에 콜론으로 붙은 변형(`test:unit`, `build:prod`), 하이픈으로 붙은 실행 종류(`test-unit`, `lint-ci`)와 같은 일의 변형(`test-coverage`, `build-prod`)이 검사다. 다른 하이픈 이름(`check-updates`, `build-storybook`, `lint-staged`)은 검사가 아니다. `node`로 돌리는 스크립트는 `scripts/`, `script/`, `tools/` 바로 아래에 그런 이름으로 있을 때만 검사다.
- 린터는 검사만 하는 형태일 때 린트다: `ruff check`, `ruff format --check`, `prettier --check`, `golangci-lint run`, `golangci-lint fmt --diff`(`-d`, `--diff-colored`).
- Gradle의 `-x`(`--exclude-task`)는 Gradle처럼 읽는다. 테스트 작업을 이름, 경로, 대소문자, 약어 어느 쪽으로든 뺀 실행은 테스트가 아니다. `check`에서 테스트 작업만 빼면 남은 검증 작업이 돌므로 린트다. `-x :lib:test`처럼 프로젝트 경로를 단 제외는 그 프로젝트의 작업만 빼고, 경로 없는 이름은 모든 프로젝트에서 뺀다. 뿌리 경로 `:test`는 그 빌드의 유일한 프로젝트로 읽는다. `clean`으로 시작하는 작업은 검사가 아니다.
- 검사가 아닌 것:
  - `!`, `if`, `elif`, `while`, `until`이 종료 코드를 가져가는 실행.
  - 버전, 도움말, 테스트 목록, 설정만 내는 실행(`--version`, `--help`, `--listTests`, `--collect-only`, `--dry-run` 같은 것).
  - 보여 주기, 목록, 건드리기, 흉내만 하라고 시킨 빌드 도구: `gradle -m`, `mvn -v`, `make -n`·`-q`·`-t`(어떤 철자로든), `go test -c`·`-n`·`-list`, `dotnet test -t`, `swift test list`, `bazel --nobuild`, pytest의 `--fixtures`·`--setup-only` 같은 것. `make -t`는 변경으로 센다.
  - 고치라고 시킨 린터와 포매터(`--fix`, `--write`, `ruff format`, 이름에 `fix`·`format`·`fmt` 같은 말이 든 스크립트). 이것들은 변경으로 센다.
  - 다른 명령의 인자 안에서 돈 실행: `$(…)`, 백틱, 함수 본문, `sh -c`·`eval`로 넘긴 줄, 셸에 넘긴 스크립트.
- 상태를 정하는 것은 포그라운드에서 끝난 실행뿐이다. 백그라운드로 보낸 실행(`run_in_background`)과 아직 결과가 없는 실행은 세지 않는다.

### make와 MAKEFLAGS

`make` 호출은 그 호출이 실제로 받는 `MAKEFLAGS`(`GNUMAKEFLAGS` 포함)도 본다. 값에 `t`가 있으면 대상을 건드리기만 하므로 변경이고 검사가 아니다. `n`, `q`처럼 레시피를 돌리지 않는 글자가 있으면 검사가 아니다. 호출이 받는 값은 실행 순서대로 셸마다 읽는다(D28).

- 그 호출이 도는 셸이나 그 셸을 띄운 셸에서 호출보다 먼저 한 정의, 호출을 띄우는 셸이나 운반 명령의 앞붙이, 호출 자신의 낱말(`make test MAKEFLAGS=q`)을 이 순서로 읽는다. 함수 본문 안의 정의와 PowerShell의 `$env:MAKEFLAGS = …`는 그 뒤의 모든 호출에 적용된다.
- 호출 뒤의 정의, 다른 서브셸·파이프라인의 다른 원소·백그라운드·따로 띄운 `bash -c` 안의 정의, 읽기만 하는 언급(`echo $MAKEFLAGS`)은 아무것도 정하지 않는다.
- 확실히 실행되는 `=`, `unset`, `export -n`은 앞의 값을 바꾼다. `&&`·`||` 뒤나 분기·반복·조건 안의 정의는 앞의 값에 더해질 뿐이다. 호출 자신의 앞붙이(`MAKEFLAGS=-k make test`)는 환경의 값을 바꾸고, `env -u MAKEFLAGS`와 `env -i`는 지운다.
- 값은 적힌 글자로 읽는다. `$X`, `${X}`, `$(…)`, 백틱은 아무 글자도 더하지 않는다. 그래서 `MAKEFLAGS="-j$(nproc)" make test`는 테스트다.
- 내보내지 않은 `MAKEFLAGS=t;`도 정의로 읽고, `sudo`는 정의를 그대로 넘긴다고 읽는다. 실제 make와 다르게 읽는 경우는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다.

### 무엇이 변경인가

| 출처 | 변경으로 세는 것 |
|---|---|
| `Edit`, `MultiEdit`, `Write`, `NotebookEdit` | 스크래치가 아닌 파일(`session.js`). 세션이 시작한 디렉터리나 지금 있는 디렉터리 안의 파일은 그 안의 상대 경로로 판단하므로, `/tmp` 아래에 놓인 프로젝트의 파일도 변경이다. 호출할 때 세고, 결과가 오류면 되돌린다 |
| 셸 명령 | `analyzeCommand`의 `mutating`. 아래 |
| 서브에이전트 | [서브에이전트의 일](#서브에이전트의-일) |

셸 명령은 둘로 나뉜다.

- **대상을 적는 쓰기**는 대상이 모두 스크래치면 세지 않는다: 리다이렉트(`2>&1` 같은 디스크립터 이동은 쓰기가 아니다), 제자리 편집(`sed -i`, `perl -i`), `rm`·`mv`·`cp`·`ln`·`touch`·`tee`·`install`·`sponge`·`dd of=`, `rsync`의 대상(`--remove-source-files`면 원본도. `-n`, `--list-only`, 다른 호스트로 가는 것은 아니다), 내려받기와 압축 풀기(`curl -o`·`-O`, `wget`, `unzip`, `tar`의 풀기와 `-f`로 쓰는 묶기. 자리는 `--output-dir`, `-d`, `-C` 같은 옵션이 정한다), `find -delete`와 `-exec`로 부른 변경, PowerShell의 `Invoke-WebRequest -OutFile`과 `Expand-Archive`, .NET 파일 호출(`[IO.File]::WriteAllText` 같은 것).
- **늘 세는 것**: 작업 트리를 바꾸는 `git`(`checkout`, `reset --hard`, `stash pop`, `merge`, `pull` 같은 것), `patch`, JavaScript 패키지 관리자의 설치·제거·갱신과 `version <버전>`, 포매터와 고치는 린터, 편집기(`vim`, `ex`, `ed`, `nano`, `emacs` 같은 것. 스크립트를 읽지 않으므로 무엇을 적었든 센다. `--version`, `--help`만 아니다), `make -t`(어떤 철자로든, `MAKEFLAGS`로도), 파일을 쓰는 PowerShell cmdlet(`Set-Content`, `Out-File`, `Remove-Item` 같은 것), 셸이나 인터프리터에 히어독으로 준 스크립트, 인라인 코드(`node -e`, `python -c`) 안의 파일 쓰기 호출.

변경으로 세는 것은 이것뿐이다. 트랜스크립트에 남지 않는 쓰기(사람이 편집기에서 고친 것, MCP 도구나 다른 프로세스가 쓴 것)는 보이지 않는다. 셸 명령도 명령줄이 쓰기를 드러내지 않으면 세지 않는다: 스크립트 파일을 돌린 것(`python gen.py`, `bash build.sh`)은 그 스크립트가 무엇을 쓰든 변경이 아니다. 그런 변경 뒤에도 검증됨이 남는다. 이 규칙이 놓치는 것으로 확인한 표기는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다.

### 결과가 가려질 때

검사의 종료 코드가 줄 전체의 종료 코드가 되지 않으면 결과 가려짐이다(D9). 출력 텍스트는 해석하지 않는다. 다음 경우다.

- 검사 뒤의 `pipefail` 없는 파이프(`npm test | tail`). 검사 앞의 `set -o pipefail`, `set -euo pipefail`, `set -e -o pipefail`, `set +o pipefail`처럼 `set`이 어떻게 쓰든 읽는다.
- 검사 뒤의 `&&`가 아닌 연산자: `||`(`|| true` 포함), `;`, 줄바꿈.
- 줄 끝의 `&`.
- 검사를 `-w` 없는 `setsid`로 띄운 것. 기다리지 않고 0으로 끝날 수 있다.
- 검사보다 먼저 건 `trap`의 처리기가 줄의 종료 상태를 바꿀 수 있는 것. 처리기에 `exit`, `logout`, `return`, `exec`, `eval`, `source`, `.`, `trap`이나 알려진 프로그램이 아닌 명령(어딘가에 정의된 함수일 수 있다)이 있으면 그렇다. 처리기가 그 줄에서 정의한 함수를 부르면 그 본문으로 읽는다. 그 본문 안의 `return`은 함수만 끝내므로 상태를 지킨다. 본문마다 한 번만 읽는다. 맨 `exit`, 처음에 쓴 `exit $?`, `rc=$?` 뒤의 `exit $rc`는 상태를 지킨다. PowerShell의 `trap { }`은 읽지 않는다.

### 스크래치와 "다른 곳"

변경에서 빼는 스크래치 자리는 `text.js`의 `isScratchPath`가 정한다. `.`과 `..`을 푼 뒤의 경로로 판단한다.

- 임시 디렉터리: `/tmp`, `/var/tmp`, `/private/tmp`, `/dev/shm`, macOS의 `/var/folders/<x>/<y>/T`, Windows 사용자 프로필의 `AppData/Local/Temp`와 드라이브의 `Windows/Temp`.
- 홈 바로 아래의 캐시: `~/.cache`(`/home/<user>/.cache`, `/root/.cache`), macOS의 `/Users/<user>/Library/Caches`.
- 어디에 있든 `.claude/` 디렉터리. 프로젝트 자신의 `.claude/settings.json`도 여기에 든다. 그 안의 `.claude/worktrees/<name>/`은 체크아웃이라 스크래치가 아니다.
- 장치: `/dev/null`, `nul`, `$null` 같은 것.

쓰기가 스크래치에 떨어진다거나 검사가 세션의 트리 밖에서 돌았다는 판단은 같은 명령줄이 확실히 말할 때만 내린다(D14). 명령줄이 말할 수 있는 것은 다음이다.

- 그 줄이 리터럴 값을 넣은 변수. `||` 뒤, 조건·분기·반복 안, 파이프라인이나 백그라운드에서 넣은 값, `+=`, 다른 확장이 남은 값은 모르는 값이다.
- `$(mktemp …)`: 그 줄이 정한 `TMPDIR`, 없으면 임시 디렉터리 아래에 만든다고 본다. `-t` 없이 템플릿만 주면 현재 디렉터리이고, `-p`나 `--tmpdir=`로 자리를 주면 모른다.
- 임시 디렉터리 변수 `TMPDIR`, `TMP`, `TEMP`, `RUNNER_TEMP`. 그 줄이 값을 넣지 않았으면 임시 디렉터리로 읽고, `${TMPDIR:-x}`는 대체값 `x`로 판단한다. PowerShell에서는 `$env:TEMP`, `$env:TMP`, `$env:TMPDIR`(`${env:TEMP}` 꼴 포함)만 임시 디렉터리이고, 그 줄이 그 이름에 값을 넣으면 모른다. 게이트는 이 변수들을 믿지 않는다([재귀 삭제가 묻지 않고 지나가는 때](#재귀-삭제가-묻지-않고-지나가는-때)).
- 실행된 것이 확실한 `cd`. 피연산자가 하나이고 값을 알아야 한다. 서브셸 안의 `cd`는 그 서브셸에만 적용된다. `cd -`, 조건·반복 안이나 `||` 앞뒤의 `cd` 뒤에는 디렉터리를 모르고, 파이프라인이나 백그라운드에 놓인 `cd`로는 디렉터리가 정해지지 않는다. `pushd`, `popd`, `Set-Location` 뒤에도 모른다.
- 명령을 다른 디렉터리에서 띄우는 실행기: `env -C`·`--chdir`, `sudo -D`·`--chdir`은 `cd <dir> &&`처럼 그 명령을 옮기고, 그것이 띄운 셸도 거기서 돈다. `sudo -i`·`--login`은 대상 사용자의 홈에서 돌므로 다른 곳이다.
- 도구 자신의 디렉터리 옵션: `git -C`, `npm --prefix`, `pnpm -C`·`--dir`, `yarn --cwd`, `cargo --manifest-path`, `pytest --rootdir`, `make -C`.
- 그 줄이 정의하고 이름으로 부른 함수: 부르면 본문이 간 디렉터리가 적용되고, 본문이 값을 넣은 이름은 모르는 값이 된다. `( … )` 본문은 서브셸이라 아무것도 바꾸지 않는다. PowerShell의 `filter`도 함수다.

따라가지 않는 구문이 나오면 그 뒤의 명령은 따라간 읽기와 적힌 그대로의 읽기 둘 다 스크래치(또는 다른 곳)라고 할 때만 그렇게 본다. 따라가지 않는 구문은 `.`, `source`, 함수 정의, `trap`, 이름으로 대입하는 내장 명령(`read`, `mapfile`, `let`, `getopts`, `printf -v`, `declare -n`), 배열 원소 대입, 명령으로 쓴 산술 `(( ))`이다. 함수 본문은 어디서 불리든 돌므로 늘 두 읽기로 본다. 1,024자를 넘는 값과 디렉터리는 따라가지 않는다. 자리를 모르는 쓰기는 이 트리의 변경이고, 자리를 모르는 검사는 이 트리의 검사다. 그래서 `cd "$DIR" && npm test`는 이 트리의 검사로 센다.

검사가 다른 곳에서 돌았다는 것(`cd ../other && npm test`, `make -C ../other test`)은 그 줄이 세션의 디렉터리 밖(그 위 디렉터리 포함)으로 데려간 것이 확실할 때다. 줄의 종류에 드는 명령이 모두 다른 곳에서 돌아야 그 줄이 다른 곳이다(`make -C ../other test && npm test`는 이 트리의 검사다). 그런 실행은 목록에 보이기만 하고 상태도, 종류별 결과도, 마지막 검사도 정하지 않는다(D13).

### 히어독과 히어스트링

히어독 본문, `<<<` 히어스트링, PowerShell의 `@"…"@`는 명령이 아니라 그 명령이 읽는 글이다. 셸이 그것을 스크립트로 돌릴 때만 예외다.

- 따옴표 없는 구분자의 히어독에서 셸이 확장하는 `$(…)`와 백틱은 명령으로 읽는다.
- 히어독이나 히어스트링으로 시작한 파이프라인의 끝에 표준 입력에서 스크립트를 읽는 셸(`sh`, `bash`, `bash -s`, `bash -euo pipefail` 같은 것)이 있으면(`cat <<'EOF' | sh`) 본문은 그 셸의 스크립트다. 그 안의 변경은 세고, 그 안의 검사는 상태를 정하지 않는다.
- 셸이나 인터프리터(`bash`, `sh`, `python`, `node`, `ruby`, `perl`, `pwsh`)에 히어독을 직접 주면(`python <<'EOF'`) 무엇이 들었든 변경으로 센다.

### 서브에이전트의 일

서브에이전트의 변경과 검사는 서브에이전트 자신의 트랜스크립트에 있다. 인덱스가 그것을 세션의 증거에 더한다(`delegatedWork`, D13).

- 메타가 자기 워크트리를 받았다고 말하는 서브에이전트는 그 체크아웃에서 일한 것이다. 그 서브에이전트가 Edit·Write로 세션의 트리 안의 파일을 전체 경로로 고친 것만 센다.
- 그 밖의 서브에이전트는 레코드마다 그때의 작업 디렉터리로 자리를 정한다.
  - 변경은 다른 체크아웃(세션이 들어가 있지 않은 `.claude/worktrees/<name>`)이나 세션의 트리 밖 스크래치 디렉터리에 서 있을 때만 빼고 센다. 세션의 트리 안을 전체 경로로 가리킨 Edit·Write는 어디에 서 있었든 센다.
  - 검사는 세션의 트리 안이나 그 위 디렉터리에서 돌았을 때만 센다. 저장소 뿌리에서 돈 테스트는 세션이 일하는 패키지까지 덮는다.
  - 레코드에 작업 디렉터리가 없어 자리를 모르면 변경은 세고 검사는 세지 않는다.
- 서브에이전트의 변경은 시각만 넘어온다. 그래서 세션의 일과 시계로 앞뒤를 가린다([앞뒤](#앞뒤)).
- 덱의 검증 줄은 서브에이전트가 돌린 검사에 "서브에이전트가 실행"을 붙인다.

## 개입 채널

사람이 세션에 닿는 길은 셋이다: 북극성(P3), 지시(P6), 승인 게이트(P5). 사람이 관제탑에 남긴 것은 셋 모두 훅이 관제탑에 물어서 받는다.

### 데스크와 상태 디렉터리

지시, 고정한 북극성, 승인 결정, 관제 여부는 관제탑 프로세스의 **데스크**(`desk.js`)가 메모리에 들고 있다. 훅은 상태 디렉터리의 파일을 사람의 말로 받지 않고, 관제탑이 듣는 주소로 묻는다(D6). 파일은 화면과 재시작을 위한 저널이다.

| 상태 디렉터리의 파일 | 쓰는 쪽 | 읽는 쪽 |
|---|---|---|
| `tower.json` | 관제탑. 5초마다 pid, 포트, 주소, 하트비트 | 훅: 관제탑을 찾는다(묻는 주소는 [보안](#보안)의 표). 하트비트가 20초 넘게 끊겼으면 관제탑이 없다. 두 번째 관제탑: 이 디렉터리의 관제탑이 살아 있으면 시작하지 않는다 |
| `config.json` | 사람 | 훅(정책이 필요한 이벤트마다), 관제탑, `doctor` |
| `events/<id>.jsonl` | 훅. 이벤트마다 한 줄. 프롬프트와 명령 본문은 넣지 않고 길이와 입력의 해시만 넣는다 | 인덱스 |
| `sessions/<id>/meta.json` | 훅. 프롬프트 수, 재주입 예정 | 훅 |
| `sessions/<id>/inbox.json` | 데스크. 기다리는 지시 수 | 훅. 0이면 관제탑에 지시를 묻지 않는다 |
| `sessions/<id>/seen.json` | 관제탑. 사람이 확인한 시점 | 인덱스 |
| `sessions/<id>/northstar.json` | 데스크. 고정한 북극성 | 데스크가 시작할 때만 |
| `sessions/<id>/directives.json` | 데스크. 그 세션의 마지막 지시 50개 | 데스크가 시작할 때만 |
| `approvals.jsonl` | 데스크. 끝난 승인 요청 | 데스크가 시작할 때만(마지막 50줄) |
| `hook-errors.log` | 훅. 잡은 예외 | `doctor` |

지시 저널은 세션마다 마지막 50개만 남긴다. 실행 중인 관제탑의 메모리에는 그 세션의 지시가 모두 있다. 관제탑을 다시 시작하면 데스크는 지시 저널의 50개와 승인 저널의 마지막 50줄을 읽되 사람의 말로 쓰지 않는다. 기다리던 지시(대기 중·전달 중)는 무효로 표시하고("관제탑 재시작으로 무효 — 다시 보내세요"), 디스크의 고정 북극성은 사람이 이번 실행에서 확인할 때까지 보여 주기만 한다. 관제탑이 꺼져 있는 동안 누가 써 넣었을 수 있기 때문이다(D6). 정제된 터미널과 스냅샷의 데스크는 읽기 전용이라 저널을 읽어 보여 주기만 한다.

### 북극성

북극성은 세션의 첫 프롬프트다. 사람이 덱에서 고쳐 고정할 수 있다(P3). 훅은 정해진 때에 북극성을 `additionalContext`로 다시 넣는다. 관제탑이 없어도 첫 프롬프트로 그렇게 한다(D18).

| 훅 지점 | 언제 | 정책 키 |
|---|---|---|
| `SessionStart` | 재개 직후(`source: resume`), 압축 직후(`source: compact`) | `northStar.onResume`, `northStar.onCompact` |
| `PreCompact` → 다음 `UserPromptSubmit` | 압축 뒤에 `SessionStart(compact)`가 오지 않을 때를 위해 다음 프롬프트에 예약한다 | `northStar.onCompact` |
| `UserPromptSubmit` | N번째 프롬프트마다(첫 프롬프트는 빼고) | `northStar.everyPrompts` |

넣는 글은 관제탑이 내준 북극성이 있으면 그것이고, 없으면 훅이 트랜스크립트의 앞 256 KiB에서 찾은 사람의 첫 프롬프트(턴 도중에 넣은 메시지와 슬래시 명령은 빼고, 1,500자까지)다. 관제탑은 사람이 이번 실행에서 고정했거나 확인한 북극성만 내준다. 주입문은 둘 가운데 어느 쪽인지 밝힌다. 서브에이전트 안에서 발화한 훅은 넣지 않는다.

### 지시

1. 사람이 덱에서 지시를 남긴다(`POST /api/sessions/<id>/directives`). 데스크가 대기열에 넣고 `inbox.json`의 수를 올린다.
2. 훅이 다음 훅 지점에서 `inbox.json`이 0이 아니면 관제탑에 묻는다(`POST /hook/context`). 지점은 `UserPromptSubmit`, `PostToolBatch`(`directives.midTurn`), `Stop`(`directives.onStop`)이다. `Stop` 훅 때문에 이어진 턴의 끝(`stop_hook_active`)에서는 넘어간다. 턴이 끝날 수 있어야 하기 때문이다. 서브에이전트 안에서는 묻지 않는다.
3. 데스크는 기다리는 지시를 오래된 것부터 9,000자 예산 안에서(적어도 하나는) 내주고 "전달 중"으로 표시한다. 예산은 훅 컨텍스트가 10,000자를 넘으면 파일로 빠지는 것(GROUND-TRUTH §3)에 맞춘 것이다.
4. 훅은 지시마다 `[centaur:directive:<id>]` 표식을 붙여 넣는다. `UserPromptSubmit`과 `PostToolBatch`에서는 `additionalContext`, `Stop`에서는 `decision: "block"`의 `reason`이다. 넣는 글은 지시를 사용자의 지시처럼 따르되 권한을 주지 않고, 파괴적이거나 되돌릴 수 없거나 세션의 일과 무관한 것은 대화에서 사용자에게 먼저 확인하라고 적는다.
5. 인덱스가 메인 트랜스크립트의 훅 레코드(`hook_` 종류 attachment의 `content`와 `blockingError`, GROUND-TRUTH §2·§3)에서 표식을 보면 "전달됨"이다(P4). 데스크가 지시를 내줄 때와 인덱스가 표식을 볼 때 관제탑은 그 세션을 SSE `change`로 알리고, 페이지가 다시 읽는다.
6. 2분 안에 표식이 보이지 않으면 다시 대기열로 돌리고, 세 번 내준 뒤에도 보이지 않으면 "전달 확인 실패"다.

턴이 끝나 쉬는 세션에서는 훅이 돌지 않으므로 지시는 다음 프롬프트까지 기다린다. 덱은 그렇게 말하고 재개 명령을 보여 준다(D2). 기다리는 지시는 취소할 수 있다.

### 승인 요청

게이트 규칙에 걸린 호출은 이렇게 흘러간다. 무엇이 걸리는지는 [게이트](#게이트) 절에 있다.

```mermaid
sequenceDiagram
  participant CC as Claude Code
  participant H as 훅 (PreToolUse)
  participant T as 관제탑
  participant P as 페이지
  CC->>H: 도구 호출
  H->>H: gateCheck
  H->>T: POST /hook/approval
  T-->>P: SSE approval
  loop timeoutSec 동안
    H->>T: GET /hook/approval/:id?wait=
  end
  P->>T: POST /api/approvals/:id (허용·거부)
  T-->>H: 결정
  H-->>CC: deny · 출력 없음 · ask
```

훅의 분기는 다음과 같다. 위에서부터 처음 맞는 줄이 답이다.

| 경우 | 훅의 답 |
|---|---|
| 규칙에 걸리지 않았다, 또는 `gate.enabled`가 꺼져 있다 | 출력 없음. Claude Code의 평소 권한 흐름 |
| 관제탑이 없다(`tower.json`이 없거나 하트비트가 끊김) | 출력 없음(D7) |
| 정책을 적용하다 예외가 났다 | 정책 없이 내장 규칙만으로 다시 본다. 걸리면 `ask`, 걸리지 않으면 출력 없음. 내장 규칙을 보다가도 예외가 나면 `ask` |
| 명령이 60,000자를 넘는다 | `ask`. 관제탑이 통째로 보여 줄 수 없는 것은 관제탑에 묻지 않는다 |
| 관제탑이 거절했다: 모르는 세션(404), 너무 긴 명령(413), 대기 요청이 가득 참(429) | `ask` |
| 보는 사람이 없다 | 관제탑이 요청을 기록하고 바로 거둔다(사유 `unwatched`). `ask`. `gate.whenUnwatched`가 `"pass"`면 출력 없음 |
| 사람이 거부했다 | `deny`. 사유에 규칙과 사람이 적은 이유가 실린다 |
| 사람이 허용했다 | 출력 없음. 브레이크만 풀리고 Claude Code의 권한 규칙이 그대로 적용된다. `gate.approveGrants`가 켜져 있을 때만 `allow`(D7) |
| 요청이 결정 없이 끝났다(만료, 다른 곳에서 거둠) | `ask` |
| `timeoutSec` 안에 결정이 없다 | 요청을 거두고(사유 `timeout`) `ask` |
| 관제탑에 닿지 않거나 오류로 답했다 | 올라간 요청이 있으면 거두고(사유 `error`) `ask` |
| 훅이 돌지 못했다(`node`가 없는 것 같은 경우), 또는 Claude Code가 훅을 시간 초과로 끊었다 | 답이 없다. Claude Code가 평소 권한 흐름으로 간다(GROUND-TRUTH §3) |

- **관제 여부**: 페이지는 탭이 화면에 보이는 동안 10초마다, 그리고 보이게 될 때 `POST /api/presence`를 보낸다. 데스크는 마지막 신호에서 30초 동안 보는 사람이 있다고 본다. 머리글의 연결 표시("실시간")에 붙은 풀이가 이것을 알린다. 정제된 터미널은 이 신호를 보내지 않는다.
- **기다림**: 훅은 한 번에 25초까지 기다리는 요청을 되풀이한다. 관제탑은 한 요청을 30초 넘게 붙들지 않고, 기다리는 연결이 가득 차면 바로 지금 상태로 답한다. 그때 훅은 0.5초 쉬고 다시 묻는다. `gate.timeoutSec`의 상한은 기다림이 `hooks.json`이 `PreToolUse` 훅에 준 600초보다 먼저 끝나도록 정한 것이고(값은 README의 정책), 훅은 파일이 무엇이라 하든 그 상한으로 다시 자른다. 훅이 거두지 못하고 죽으면 데스크가 요청을 받은 때부터 `timeoutSec`(10초보다 짧으면 10초)에 20초를 더한 뒤 그 요청을 만료시킨다.
- **승인 요청 영역**: 기다리는 요청은 어느 화면에서든 머리글 바로 아래의 승인 요청 영역("승인을 기다리는 명령")에 뜬다. 카드에는 걸린 규칙과 그 이유, 규칙에 걸린 부분, 실행하려는 명령 전체(길이와 함께)가 있다. 허용·거부는 카드가 화면에 나타나거나 자리가 바뀐 뒤 0.8초 동안 눌리지 않고, 그 전에 시작된 누름은 늦게 떼어도 결정이 되지 않는다(D19).
- **거둔 뒤의 누름**: 훅이 이미 거둔 요청(시간 초과, 보는 사람 없음, 오류)이나 만료된 요청에 누른 결정은 409로 돌아온다. 카드는 "이 요청은 더 이상 기다리고 있지 않습니다. 방금 누른 결정은 전달되지 않았습니다."라고 말하고, 거둬진 것이면 세션이 터미널의 권한 프롬프트로 돌아갔다고, 다른 탭에서 이미 결정했으면 그 결정을 덧붙인다.

### 페이지에서 쓰기

페이지가 관제탑에 쓰는 것은 확인함으로 표시, 지시 남기기와 취소, 북극성 저장과 확인, 허용·거부, 정책 변경 알림의 "확인했음", 그리고 관제 신호다.

- 누르는 동안 스스로 꺼지는 컨트롤(지시 남기기, 취소, 저장, 확인, 허용, 거부)의 쓰기는 그 컨트롤에 묶인다. `api.js`의 `byHand`가 요청을 시작할 때 포커스가 있던 요소를 기억한다. 그 쓰기가 나가 있는 동안 포커스가 그 컨트롤에 있거나 그 컨트롤에서 페이지로 떨어졌으면 한 글자 단축키가 물러선다. 그 사이에 친 키는 그 컨트롤을 향한 것이기 때문이다. 물러섬은 요청과 함께 시작해 답이나 실패와 함께 끝난다.
- 확인함으로 표시와 확인했음은 요청하는 동안에도 켜진 채 포커스를 지키므로 보통 요청이고, 단축키를 막지 않는다. 관제 신호처럼 페이지가 스스로 보내는 요청도 그렇다.
- 텍스트 칸에 포커스가 있거나 원본 레코드 창처럼 키보드를 가져가는 대화상자가 열려 있을 때도 단축키는 물러선다(`main.js`의 `keysAreTaken`). 키 목록은 README의 키보드 절에 있다.
- `j`/`k`는 랙에 그려진 스트립 요소의 목록에서 다음을 고른다. 세션 id로 선택자를 만들지 않는다. id는 파일 이름이라 어떤 글자든 담을 수 있기 때문이다.

### 행위자와 경로

관제탑에서 무엇을 하는 길은 하나다. 요청마다 서버가 **행위자**를 붙이고, 등록된 **경로**가 그 행위자에게 그 일을 허락하는지 본다(D31). 누가 했는지는 이 행위자의 이름이고, 요청 본문에 적힌 `by`는 읽지 않는다.

| 행위자 (`kind`) | 무엇으로 | 이름 (`label`) |
|---|---|---|
| `page` | 실행 토큰, `x-centaur-token` | `page` |
| `console` | 관제탑을 품은 관제 터미널이 프로세스 안에서 받은 자격 증명(`auth.mintConsole`), `x-centaur-client` | 받을 때 준 이름(예: `관제 터미널`) |
| `terminal` | `terminal` 티켓을 내고 받은 자격 증명, `x-centaur-client` | 티켓을 만들 때 준 이름, 없으면 `terminal <n>` |
| `hook` | `/hook/*`. 자격 없이, `x-centaur-hook: 1`과 `Origin` 없음으로만(D16) | `hook` |
| `anonymous` | 자격이 없는 `/api` 요청. 이것을 받는 경로는 `POST /api/claim` 하나다 | — |

`--no-auth`면 모든 `/api` 요청이 `page`다. 이름은 화면에 나가므로 제어 문자와 방향 제어 문자를 빼고 40자로 자른다.

**경로.** `src/server/routes/`의 모듈마다 `routes()`가 경로 목록을 낸다. 경로 하나는 이름, 메서드와 경로(`:id` 같은 매개변수), 하는 일의 범위(`read`, `read-sensitive`, `act`, `decide`, `spend`, `admin`, `hook`), 부를 수 있는 행위자 종류, 그리고 관제탑이 루프백 밖에서도 닿을 때 돌아도 되는지(`remote`: `true`, `false`, 또는 `"workspace.remote"` 같은 정책 키)를 적는다. `createTower`가 파일 이름 순으로 모두 읽고, 같은 메서드와 경로를 둘이 가지면 관제탑이 시작하지 않는다(`runTower`가 `tower.ready`를 기다린다). 같은 자리에서는 매개변수보다 글자 그대로의 조각이 이긴다.

`/api` 요청은 이 순서로 걸러진다: `Host` 검사 → 행위자(없으면 401, 단 `anonymous`를 받는 경로는 통과) → 쓰기의 `Origin`(403) → 등록된 경로: 행위자 종류가 목록에 없으면 403 `not_allowed`, `remote`가 막는데 루프백 밖에서 닿을 수 있으면 403 `loopback_only` → 경로가 없으면 `http.js`의 예전 처리기. `/hook/*`는 훅 헤더 검사 → 등록된 경로 → 예전 처리기다. "루프백 밖에서 닿을 수 있다"는 관제탑이 루프백이 아닌 주소에서 듣거나, `--allow-host`로 루프백이 아닌 이름을 받거나(터널과 프록시의 요청은 로컬 소켓으로 들어온다), 요청한 쪽이 루프백이 아닐 때다. 경로는 `ctx`로 인덱스, 데스크, 상태, `auth`, 행위자, 정책, 본문 읽기, 변경 알림, SSE 방송을 받고, 거절은 `ctx.HttpError`에 `{ code }`를 붙여 던진다. 예전 처리기도 같은 행위자를 받아 지시, 북극성, 확인함, 결정에 `{ by: 행위자 이름 }`을 넘기고, 관제 신호는 `markWatching(행위자)`로 받는다.

**티켓과 자격 증명**(`src/server/auth.js`, 모두 메모리, D32):

| | 만드는 쪽 | 수명 | 내면 |
|---|---|---|---|
| `page` 티켓 | 시작할 때의 관제탑(`--open`이면 브라우저 실행기에만), 관제탑 터미널의 `t`와 숫자, `page`나 `console`의 `POST /api/tickets` | 10분, `--open`의 것은 30초. 한 번 | `{ token }` |
| `terminal` 티켓 | 관제탑 터미널의 `t`와 숫자, `page`나 `console`의 `POST /api/tickets` | 10분. 한 번 | `{ id, credential, label }` |
| 자격 증명 | 티켓을 낸 터미널, 또는 관제 터미널(`mintConsole`) | 끊거나 토큰을 바꾸거나 관제탑을 다시 시작할 때까지 | SHA-256만 보관한다 |

- **티켓 내기**(`POST /api/claim`, 헤더 `x-centaur-ticket`): 모르는 티켓은 401 `ticket_unknown`, 만료된 티켓은 410 `ticket_expired`, 기다리는 티켓이 8개를 넘어 물러난 티켓은 410 `ticket_evicted`, 쓰인 티켓은 410 `ticket_used`이고 **경보**가 된다. 경보에는 처음 쓴 쪽과 다시 쓴 쪽(주소와 user agent)이 실린다. 같은 브라우저가 같은 링크를 두 번 열어도 경보가 되므로, 관제탑 터미널의 경보 문구는 그 경우(할 일 없음)와 다른 누가 링크를 가진 경우(처음 쓴 쪽이 토큰을 쥐었으니 토큰을 바꾸거나 관제탑을 멈춘다)를 함께 말한다. 쓰이거나 물러나거나 만료된 티켓은 그때부터 10분 동안 SHA-256 다이제스트로만 기억하므로, 그동안은 새 티켓이 몇 개 만들어져도 같은 답이 나온다. 기다리는 티켓과 기억하는 티켓이 합쳐 512개면 새 티켓은 429 `ticket_limit`이고 경보가 한 번 뜬다. 틀린 티켓이 1분에 20번 오면 1분 동안 모르는 티켓은 429 `throttled`이고, 살아 있는 티켓은 그동안에도 받는다. 추측하는 쪽이 사람의 링크를 막지 못하게 하려는 것이다. 브라우저가 `Origin`을 붙이면 `http://<Host>`나 `https://<Host>`여야 하고, 아니면 403 `origin_refused`다.
- **목록과 끊기**: `GET /api/clients`(`page`, `console`)는 자격 증명마다 종류, 이름, 만든 쪽, 붙은 때, 마지막으로 본 때, 스트림이 열려 있는지와 기다리는 티켓(티켓 자체는 빼고), 경보를 준다. `DELETE /api/clients/:id`로 끊으면 그 터미널의 다음 요청은 401이고 열린 스트림이 닫힌다. 터미널은 자기 자신만 끊을 수 있다.
- **토큰 바꾸기**(`POST /api/rotate`, `page`, `console`): 새 토큰을 부른 쪽에만 주고, 모든 자격 증명과 기다리는 티켓을 무효로 하고, 열린 SSE 스트림을 모두 닫는다. 다른 탭은 다시 연결하다 401을 받고 잠긴다. 경보로 남는다.
- **경보**는 SSE `alarm`으로 페이지와 붙은 터미널에, `log`로 관제탑의 터미널에 간다. 페이지는 아직 이것을 그리지 않는다. 경보에는 티켓이나 토큰이 없다.
- `GET /api/health`는 부른 쪽이 누구인지(`you`), 데스크가 행위자별 관제 신호를 갖고 있으면 그 목록(`watchers`), 정책의 `console.presenceMinutes`(없으면 2)를 더 준다. 붙은 관제 터미널이 이것을 읽는다.

**관제탑의 터미널.** `centaur tower`와 `centaur demo`는 시작할 때 페이지 링크 하나를 만료 시각과 함께 찍는다. `--open`이면 그 대신 30초짜리 티켓을 브라우저 실행기에만 넘기고 티켓 없는 주소를 찍는다. 루프백 밖에서 들을 때 덧붙이는 `also` 주소에는 티켓이 없다. 찍히는 티켓은 모두 누가 청한 것이다. 표준 입력이 터미널이면 줄 단위로 읽는다(Ctrl-C는 그대로 시그널이다). `t`(`T`, 한글 자판의 `ㅅ`도)를 친 줄이 오면 2–9에서 무작위로 고른 서로 다른 숫자 둘을 페이지 링크용과 터미널 티켓용으로 보여 주고, 5초 안에 그 숫자 하나를 친 줄이 오면 그것을 만들어 만료 시각과 함께 찍는다. 페이지 링크는 이 기계의 주소와 `also` 주소들에 같은 티켓을 실어 찍으므로 어느 것을 열어도 한 번으로 끝난다. 숫자가 나와 있는 동안 다른 줄(빈 줄 포함)이 오면 취소하고, 5초가 지난 숫자에는 늦었다고만 알린다. 그 밖의 줄에는 키 안내만 다시 찍고 친 글은 되풀이하지 않는다. 그러니 Enter 하나나 키 하나로는 아무것도 생기지 않는다. 화면을 보지 못하고 밀어 넣은 키는 두 숫자 가운데 하나를 맞혀 한 번에 4분의 1 확률로 링크를 찍게 할 수 있지만, 그 링크는 화면에만 찍힌다. 입력은 관제탑이 그 터미널의 앞 프로세스 그룹일 때만 읽는다. 뒤에서(`&`, Ctrl-Z 뒤 `bg`) 터미널을 읽으면 SIGTTIN으로 멈춰 아무 요청에도 답하지 못하기 때문이다. 앞인지는 Linux에서 `/proc/self/stat`의 프로세스 그룹과 터미널의 앞 그룹을 견주어, 다른 POSIX에서 `ps -o pgid=,tpgid=`로 보고, 읽지 않는 동안 1초마다와 SIGCONT를 받을 때 다시 본다(bash의 `fg`는 이미 도는 작업에 SIGCONT를 보내지 않는다). Windows에서는 늘 읽는다. 관제탑을 조용히(`quiet`) 시작하는 쪽, 곧 관제탑을 품는 관제 터미널에서는 입력을 읽지 않는다. `--no-auth`면 키를 읽지 않고, 시작할 때 인증이 꺼졌다고 경고한다. `runTower()`가 돌려주는 `url`은 읽을 때마다 새 티켓 링크를 만들고, `token`은 이 프로세스 안에서만 읽힌다. 둘 다 열거되는 필드가 아니라서 그 객체를 출력해도 나오지 않는다.

## 게이트

게이트는 되돌리기 어려운 명령 앞에 사람을 세운다(P5). 알려진 위험한 표기의 목록이지 샌드박스가 아니다(D15, CHARTER 4절). 게이트 훅은 `Bash`, `PowerShell`, MCP 도구에서만 돈다(`hooks.json`의 `PreToolUse` 매처). 걸린 호출이 사람에게 가는 길(관제 여부, 기다림, 터미널로 넘기는 때)은 [승인 요청](#승인-요청)에 있다. `gateCheck(tool, input, cfg)`는 환경을 받지 않는다. 판단은 호출의 글자와 정책만으로 한다.

### 규칙

규칙은 `gate.js`의 `SHELL_RULES`(셸 명령)와 `MCP_RULE`이고, `GATE_RULE_IDS`는 그 id 목록이다(`state.js`가 `gate.disable`을 확인할 때, `doctor`가 규칙을 셀 때 쓴다). 한 id가 여러 줄을 가질 수 있다(`recursive-delete`는 두 줄). 규칙의 `why`는 영어이고 터미널의 권한 질문과 모델이 받는 거부 사유에 실린다. 승인 카드는 `i18n.js`의 `gate.why.<id>`를 화면의 언어로 보이고, 그 키가 없는 규칙(사용자가 정책에 적은 규칙)은 규칙의 `why`를 그대로 보인다. 내장 규칙을 더하면 그 키도 한국어와 영어로 더한다.

| id | 묻는 것 |
|---|---|
| `force-push` | `git push`의 `-f`, `--force`, `--force-with-lease`, `--mirror`, `+<ref>` |
| `delete-remote` | `git push --delete`, `-d`, `:<branch>`; `gh repo delete`, `gh release delete`, `gh api -X DELETE` |
| `discard-changes` | `git reset --hard`, `git clean -f`, `git checkout -- …`·`.`·`-f`, `git switch -f`·`--discard-changes`, 작업 트리를 건드리는 `git restore`, `git stash drop`·`clear`, `git branch -D` |
| `recursive-delete` | 재귀 삭제(`rm -r`·`--recursive`, `Remove-Item -Recurse`, `rd /s`, `rimraf`, `find -delete`·`-exec rm`, 재귀 목록을 받는 `Remove-Item`), `rsync --delete`, `aws s3 rb`·`rm --recursive`·`sync --delete`, `gsutil rm -r`·`rb`, `gcloud storage rm -r`, 디스크 장치로 가는 `dd of=`, `mkfs` |
| `merge-pr` | `gh pr merge` |
| `publish` | `npm`·`pnpm`·`yarn`·`cargo publish`, `yarn npm publish`, `twine upload`, `gh release create`, `docker push` |
| `infra-destroy` | `terraform`·`tofu`·`pulumi destroy`, `kubectl delete`, `helm uninstall`, `docker system prune`·`volume prune`, `gcloud`·`az`의 `delete`, `aws`의 `delete-*`·`terminate-instances` |
| `drop-data` | DB 클라이언트(`DB_CLIENTS`: `psql`, `mysql`, `mariadb`, `sqlite3`, `sqlcmd`, `mongosh`, `redis-cli`, `bq`, `clickhouse-client`, `duckdb` 같은 것)나 그것을 실어 보내는 명령(`docker`, `kubectl`, `ssh` 같은 것)이 받는 `DROP TABLE`·`DATABASE`·`SCHEMA`·`COLLECTION`, `drop()`, `TRUNCATE`, 자기 `WHERE`가 없는 `DELETE FROM`, `FLUSHALL`·`FLUSHDB`, `dropDatabase`. 읽는 법은 [데이터 삭제를 읽는 법](#데이터-삭제를-읽는-법) |
| `mcp-destructive` | 이름의 마지막 `__` 뒤를 `_`·`-`·`.`·공백과 camelCase 경계로 나눈 낱말 가운데 하나가 `MCP_VERBS`(delete, remove, destroy, drop, merge, force, publish, deploy, purge, truncate, wipe)인 MCP 도구. `delete_repository`, `removeItem`은 묻고 `deleted_items`, `undelete`는 묻지 않는다 |

git의 긴 옵션은 git처럼 어떤 접두어로든 읽는다(`--forc`, `reset --h`, `branch --d`). `--staged`의 접두어만은 읽지 않아 그런 `restore`는 계속 묻는다. 규칙마다 무엇을 할지 보고만 하는 호출(`--dry-run`, `git push -n`, `git clean -n`, PowerShell의 `-WhatIf`, 몇몇 도구의 `--help`)은 묻지 않는다. 한 줄에서 처음 걸린 규칙 하나가 답이 되고, 승인 카드에는 그 단순 명령과 명령 전체가 함께 간다.

### 명령을 읽는 법

셸 명령은 `shell.js`의 `splitCommand`가 셸이 읽는 대로 단순 명령으로 쪼개고, 규칙은 각 명령의 argv를 본다(D15). 정규식을 명령 텍스트에 대지 않는다. 명령마다 필드(`raw`, `argv`, `redirects`, `stdin`, `sep` 같은 것) 밖에 해석기가 본 것을 `shell.js`의 도우미로 꺼낸다: 히어독과 히어스트링 하나하나(`bodies`), 셸이 중괄호를 확장하는 낱말(`braced`), 명령 앞에 적힌 대입과 실행기(`stepped`), 그 명령의 낱말에서 꺼낸 명령(`holds`), 프로세스 대체로 들어오는 명령(`substituted`), 파이프로 넘기는 글(`printed`).

- 따옴표, 이스케이프, 주석, 히어독을 셸처럼 읽는다. `git push "--force"`는 강제 푸시이고 `git commit -m "git push --force"`와 `grep "DROP TABLE"`은 아무것도 아니다.
- 실행기(`sudo`, `doas`, `env`, `timeout`, `nice`, `nohup`, `xargs`, `npx`, `stdbuf`, `setsid` 같은 것. `shell.js`의 `LAUNCHERS`)를 자기 옵션과 함께 건너뛴다. `env -S`의 값은 GNU env처럼 쪼개 명령으로 읽는다. 명령 이름은 경로와 `.exe`·`.cmd`·`.bat`를 떼고 소문자로 본다.
- 조건 안의 명령(`if git push -f; then`), `case x in (x)`의 갈래, `coproc`, `$(…)`, 백틱, 함수 본문, PowerShell 스크립트 블록 안의 명령도 본다. 함수는 `name()`, `name(){`, `name ( ){`, `function name`, `function name(){`로 정의하고, 본문은 다음 줄에 와도 되며 그 사이의 빈 줄과 주석은 건너뛴다. 본문 뒤에 같은 줄로 이어지는 낱말은 따로 된 명령이다. PowerShell에서도 자기 스크립트 블록으로 끝나는 문장(`function`, `filter`, `if`, `foreach`, `try` 같은 것)은 거기서 끝나므로 `function f { ls } Remove-Item …`의 `Remove-Item`은 명령이다. PowerShell의 `$out = git push -f`는 `git push -f`다.
- `trap`의 처리기는 `sh -c`의 줄처럼 그 자리의 셸 스크립트로 읽는다.
- 다른 명령에 실려 가는 명령줄을 꺼내 같은 규칙으로 본다: `sh -c`·`bash -c`, `eval`, `cmd /c`, `pwsh -Command`, `Invoke-Expression`, 그리고 다른 호스트·컨테이너·사용자로 실어 가는 명령(`gate.js`의 `CARRIERS`와 `carried`): `ssh <host> <명령>`, `su -c`, `wsl`(두 가지 인용 방식으로 모두 읽는다)과 `wsl -e`, `docker`·`podman`의 `exec`와 `container exec`, `docker compose exec`·`run`, `kubectl exec … --`, `docker`·`podman run`의 이미지 뒤 명령. 운반은 세 겹까지 따라간다.
  - `run`의 이미지는 옵션이 가져가지 않는 첫 낱말이다. 표에 없는 옵션은 값을 받는 쪽과 받지 않는 쪽 두 가지로 읽고(이미지 자리 넷까지), `--entrypoint`는 명령 앞에 붙인다.
  - 셸 없이 낱말을 넘기는 운반 명령에서 이쪽 셸이 중괄호를 확장하는 낱말은 저쪽에서도 모르는 대상이다.
- 셸에 표준 입력으로 넘긴 스크립트도 그 셸의 명령줄로 읽는다(`gate.js`의 `STDIN_SHELLS`): 셸에 준 히어독이나 히어스트링(`bash <<'EOF'`, `bash <<< '…'`), 히어독으로 시작해 셸로 끝나는 파이프라인, `echo`·`printf`·`Write-Output`이나 PowerShell 문자열·히어스트링이 셸로 보내는 글, `bash -`·`sh -`, 명령 없는 `sudo -s`·`-i`·`--login`과 `doas -s`. 운반하는 명령이 저쪽 셸에 표준 입력을 넘길 때(명령 없는 `ssh`나 셸만 실은 `ssh`·`wsl`, 참으로 읽히는 `-i`를 준 `docker`·`podman exec`와 `kubectl exec`에 셸을 실은 것, `-i`를 준 `docker run`에 셸을 실었거나 명령이 없는 것, 셸을 실은 `compose exec`, `-c` 없는 `su`)도 그렇다.
- 프로세스 대체가 파이프 자리에 서면 파이프로 읽는다: `a > >(b)`와 `b < <(a)`는 `a | b`다.

### 데이터 삭제를 읽는 법

`drop-data`는 클라이언트가 실행할 수 있는 글을 모두 모아 SQL로 읽는다.

- 읽는 글: 클라이언트 명령 전체, 그것이 받는 표준 입력(히어독, 히어스트링), 그리고 파이프로 들어오는 글 전체. 여기에 조각을 더한다: 낱말 하나하나, 옵션에 붙여 쓴 값을 옵션 없이 읽은 것(`-c"…"`, `-1cDELETE…`, `-qX1c…`처럼 글자와 숫자 무리 뒤에 붙은 값, `--command=…`, `sqlcmd`의 `/Q`), 낱말을 이은 한 줄(`bq query DELETE FROM t`), 명령 앞의 대입(`Q="…" psql`), `<`의 대상, 히어독마다의 본문, `echo`·`printf`·`Write-Output`·PowerShell 문자열이 내는 글. 파이프로 넘기는 명령과, 이것들의 낱말에서 꺼낸 명령(`$(…)`, 백틱, `<(…)`)의 조각도 같이 읽는다.
- `DROP`, `TRUNCATE`, `FLUSHALL`, `FLUSHDB`, `dropDatabase`, `drop()`이 그 글 어디에든 있으면 묻는다.
- `DELETE FROM`은 문장마다 자기 `WHERE`가 있는지 본다. 주석과 따옴표 안을 지우는 법이 클라이언트마다 달라서, 평문으로 두 번(`\n` 같은 이스케이프를 공백으로 읽은 것과 적힌 그대로), PostgreSQL·DuckDB, MySQL·MariaDB, SQLite, SQL Server, BigQuery·ClickHouse의 방식으로 각각 읽고, 어느 읽기에서든 `WHERE` 없는 `DELETE`가 남으면 묻는다. 하위 질의나 CTE 안의 `WHERE`는 바깥 `DELETE`의 것이 아니다.
- `redis-cli`는 자기 명령 낱말로 본다(`redis-cli get flushall`은 읽기다). `EVAL`의 스크립트와 `--cluster call`은 통째로 읽는다.

### 재귀 삭제가 묻지 않고 지나가는 때

대상이 모두 다시 만들 수 있는 것일 때만이다(D25). `.`과 `..`을 먼저 푼다.

- 첫 성분이 빌드가 다시 만드는 디렉터리(`gate.js`의 `REBUILDABLE`)인 상대 경로: `node_modules`, `dist`, `build`, `out`, `target`, `coverage`, `.cache`, `.next`, `.nuxt`, `.turbo`, `.parcel-cache`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.venv`, `venv`, `tmp`, `.tmp`.
- 임시 디렉터리 아래를 적어 쓴 경로: `/tmp`, `/var/tmp`, `/private/tmp`, `/private/var/tmp`, `/dev/shm`, macOS의 `/var/folders/<x>/<y>/T`, Windows의 `AppData/Local/Temp`와 `<드라이브>:/Windows/Temp`. 임시 디렉터리 자체와 그 바로 아래의 `*`는 아니다.

변수를 거친 대상은 늘 묻는다. 임시 디렉터리 변수도 어떻게 적었든 그렇다: `$TMPDIR/x`, `${TMPDIR:-/tmp}/x`, `${TMPDIR:?}/x`, `$RUNNER_TEMP/x`, PowerShell의 `$env:TEMP\x`. 줄을 읽는 쪽은 그 줄이 실행될 때 변수가 어떤 값인지 알 수 없다. `~`, `%VAR%`, 셸이 확장하는 중괄호(`node_modules/{,../src}`)가 든 대상도 묻는다.

### 읽지 못할 때

- 규칙이 아는 도구인데 대상을 알 수 없으면 묻는다: `rm -rf "$DIR"`, `rm -rf $(mktemp -d)`, 대상이 없는 `xargs rm -rf`. `tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT`도 묻는다.
- 읽지도 묻지도 못하는 것: 실행할 때에야 정해지는 명령 이름(`$x -rf src`), 다른 언어의 코드 안에서 일어나는 일(`python -c`, `node -e`), 세 겹을 넘는 운반, 파일의 내용(`psql -f drop.sql`, `psql < q.sql`, `cat q.sql | psql`), 앞 명령에서 넣은 변수의 값(`Q="DELETE …"; psql -c "$Q"`), 대체 안에서 `echo`·`printf`·`Write-Output`이 아닌 명령이 내는 글(`psql -c "$(cat q.sql)"`). 게이트는 세션의 작업 디렉터리를 모른다. 대상은 명령줄의 글자로만 판단하므로 `cd / && rm -rf build`는 빌드 산출물의 삭제로 읽는다([SEEDS](SEEDS.md) S11).
- 깨진 정책 파일은 `readPolicy`가 기본값으로 읽으므로 내장 규칙은 그대로 돈다. 정책을 적용하다 예외가 나면 훅은 정책 없이 내장 규칙만으로 다시 보고, 걸리면 묻는다. 내장 규칙을 보다가 예외가 나도 묻는다. 규칙에 걸린 뒤의 오류는 통과가 아니라 질문으로 끝난다(P8). 관제탑이 꺼져 있으면 어느 경우든 출력이 없다.

게이트가 놓치는 것으로 확인한 표기는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다.

### 정책

정책은 `config.json`의 `gate`이고, 키와 값과 기본값은 [README의 정책](../README.md#정책)에 있다. 파일을 읽고 형이 틀린 값을 고쳐 읽는 일은 `state.js`의 `readPolicy`가 한다. 게이트 쪽 동작은 이렇다.

- 훅이 `PreToolUse`마다 파일을 새로 읽으므로 바뀐 정책은 다음 호출부터 적용된다.
- `disable`의 id는 내장 규칙과 사용자 규칙을 모두 끈다.
- `extraRules`는 내장 규칙에 걸리지 않은 호출에만 적힌 차례로 댄다. `tool`은 도구 이름 전체에 맞추고, `pattern`은 셸 도구면 argv가 아닌 명령 텍스트에, 다른 도구면 입력의 JSON에 댄다(D15의 대가). 정규식이 깨진 규칙은 `readPolicy`가 빼고 알린다. 훅이 `Bash`, `PowerShell`, MCP 도구에서만 돌기 때문에 다른 도구를 겨냥한 규칙은 걸리지 않는다.

## 정제된 터미널

`centaur watch`는 Claude Code 터미널 옆 창에서 세션을 따라가며 사람이 읽을 크기로 흘려 보인다(D30). 관제탑과 같은 인덱스와 코어로 같은 트랜스크립트를 읽고, 상태 디렉터리에 아무것도 쓰지 않는다. 무엇이 새 소식인지는 `src/core/feed.js`가 데이터로 정하고(입출력도 시계도 없다), `src/cli/watch.js`가 말을 고르고 그린다. 문구는 페이지와 같은 `web/js/i18n.js`에 있다. 옵션과 줄마다의 표식은 [README](../README.md)에 있다.

### 무엇을 따라가나

- 프로세스 안에 자기 인덱스를 만들고 관제탑과 같은 주기로 읽는다: 1초마다 최근 세션, 10번째마다 디렉터리 전체. 데스크는 읽기 전용이라 저널만 읽는다. 그래서 관제탑의 메모리에만 있는 승인 요청은 보이지 않는다(D6, D30).
- 따라갈 세션:
  - 기본: 시작한 디렉터리나 지금 있는 디렉터리가 이 폴더 안이고, 프로세스가 살아 있거나 12시간 안에 움직인 세션. 이 폴더의 가장 최근 세션은 오래됐어도 넣는다.
  - `--session <id>`: 그 id이거나 그 글자로 시작하는 세션.
  - `--all`: 프로세스가 살아 있거나 12시간 안에 움직인 모든 세션.
  - `--session`이 아니면 기록이 없는 세션과 보관된 세션은 넣지 않는다. 새로 범위에 든 세션은 그 회차부터 따라가고, 한 번 따라간 세션은 끝날 때까지 따라간다.
- 회차마다 세션 모델이 바뀐 횟수(`rev`), 상태와 이유와 그 시작, 증거, 실행 중인 서브에이전트 수, 주의 신호를 한 열쇠로 접어 앞의 것과 비교한다. 같으면 맨 아래 줄만 시계와 레지스트리로 고친다. 다르면 세션 상세를 다시 읽어 `observe`에 넘긴다.
- `--demo`는 임시 디렉터리에 데모 함대를 쓰고 한 세션을 4초마다 움직인다. 끝날 때 그 디렉터리를 지운다.

### 무엇이 새 소식인가

`observe(mem, view, { depth })`는 세션마다 부르는 쪽이 들고 있는 기억(`newMemory()`)과 지금의 세션을 비교해, 그 사이에 생긴 일을 박자(beat)의 목록으로 낸다.

| 박자 | 언제, 무엇 |
|---|---|
| `hello` | 세션을 처음 볼 때. 제목, 프로젝트, 브랜치, 상태, 북극성 |
| `turn` | 턴이 열릴 때. 사람의 프롬프트, 사람이 시작하지 않은 턴이면 그 종류, 이전 대화에서 이어진 작업 |
| `phase` | 의도가 정해졌을 때: 그 아래에서 작업이 시작됐거나, 다음 국면이 이어졌거나, 턴이 끝났을 때. 턴 도중에 사람이 넣은 메시지와 컨텍스트 압축은 곧바로 |
| `done` | 국면이 끝났을 때(다음 국면이 시작됐거나 턴이 끝남). 도구 종류별 호출 수, 고친 파일 이름 셋까지, 오류 수, 걸린 시간 |
| `check` | 증거의 실행 하나가 처음 보일 때. 통과했으면 검사 자신의 명령(`checkOf`)으로, 실패했거나 가려졌으면 그 명령이 든 줄로 부르고, 결과(통과, 실패, 가려짐), 다른 곳인지, 서브에이전트가 돌렸는지를 붙인다 |
| `signal` | 사람을 부르는 신호(`question`, `plan`, `permission`, `approval`, `waiting`, `maybe_blocked`), 같은 실패(`error_loop`), 컨텍스트(`context_high`) |
| `end` | 턴이 끝났을 때: 앞 턴, 중단된 턴, 또는 맺는 글(보고)을 남겼고 세션이 작업 중도 나를 기다림도 아닌 마지막 턴. 보고 없이 조용해진 턴은 다음 턴이 열릴 때 끝난다. 레지스트리가 없어 긴 생각이 쉬는 중으로 읽혀도, 레지스트리가 새 프롬프트 아래에서 아직 쉬는 중이라 해도 끝나지 않는다. 보고의 첫 문장, 실패 여부, 파일·도구·오류 수와 걸린 시간. 마지막 턴이면 증거 상태와 마지막 검사와 그 뒤의 변경 수 |
| `skipped` | 처음 볼 때 앞에서 건너뛴 국면 수 |

- 처음 볼 때는 마지막 턴부터 말한다. 앞 턴은 모두 말한 것으로 치고, 마지막 턴도 국면이 여섯(`CATCH_UP_PHASES`)을 넘으면 마지막 여섯만 말하고 건너뛴 수를 남긴다. 말하기 시작한 자리보다 앞에 돈 검사도 말한 것으로 친다.
- 의도는 그 아래에서 작업이 시작돼야 말한다. 빈 국면은 모델이 이름을 바꿀 수 있기 때문이다.
- 말한 것은 다시 말하지 않는다. 턴마다 연 것, 말한 국면 수, 요약한 국면 수, 끝의 모양을 기억하고, 검사는 줄 번호(서브에이전트의 검사는 에이전트·시각·명령)로, 신호는 코드마다 시작 시각과 등급으로 기억한다. 사람을 부르는 신호는 기다림마다 한 번 말한다(시작 시각이 바뀌면 새 기다림이다). 경고(같은 실패, 컨텍스트)는 이어지는 동안 한 번 말하고 등급이 오를 때만 다시 말한다. 그 시작 시각은 작업 중인 세션의 레코드마다 바뀌기 때문이다. 사라졌다 다시 나타난 신호는 새로 말한다. 끝은 중단이면 한 번, 아니면 보고의 줄마다 한 번 말한다. 턴이 끝난 뒤 이어져 그 보고가 국면으로 돌아오면 다시 말하지 않는다.
- 박자는 트랜스크립트의 줄 자리로 늘어놓는다. 줄이 없는 것(서브에이전트의 검사, 신호)은 그 회차의 맨 뒤다.
- `--all`은 턴 깊이로 읽는다: 턴, 턴 도중에 사람이 넣은 메시지, 신호, 끝만 말한다. 검사는 끝 줄의 증거가 대신한다.

`liveOf(view)`는 맨 아래 줄의 데이터다: 상태와 그 시간(작업 중이면 턴이 시작된 뒤, 아니면 그 상태가 된 뒤), 나를 기다리면 그 신호, 지금의 의도, 작업 중이면 도는 도구와 그 시간, 증거, 컨텍스트, 실행 중인 서브에이전트 수.

### 그리기

- 박자 하나가 줄 몇 개가 된다(`linesOf`). 국면의 도구 호출은 되풀이하지 않고 `done`의 한 줄로만 센다.
- 여러 세션을 따라가면 줄 앞에 프로젝트 이름을 14칸으로 붙이고, 같은 프로젝트가 둘 이상이면 id의 앞 네 글자를 덧붙인다. 맨 아래 줄은 상태별 세션 수와 가장 급한 세션의 줄이다.
- 맨 아래 줄은 출력이 터미널(TTY)이고 `--once`가 아닐 때만 그린다. 줄 머리로 돌아가 지우고 제자리에 다시 그리며, 새 줄을 찍기 전에 지운다. `--once`는 첫 회차의 줄과 세션마다 맨 아래 줄 하나를 찍고 끝난다.
- 종은 사람을 부르는 신호나 내 차례로 끝난 턴을 찍은 회차에 BEL 하나다. TTY이고 `--once`도 `--no-bell`도 아닐 때만 울린다.
- 색은 `--color`·`--no-color`가 정하고, 주지 않으면 출력이 TTY이고 `NO_COLOR`가 없을 때 쓴다. 색은 프로그램이 정한 스타일에서만 나오고 글에서는 나오지 않는다.
- 줄은 칸으로 잘라 넘치지 않게 한다. 폭은 맨 아래 줄을 그릴 때(TTY이고 `--once`가 아님) 터미널의 칸 수보다 하나 적게(40칸 이상), 그 밖에는 200칸이다. 칸은 `term.js`의 `cells()`가 wcwidth에 가깝게 센다: 한글, 한자, 가나, 전각 문자, 이모지로 그려지는 글자(`Emoji_Presentation`)는 2칸, 결합 문자와 폭 없는 문자는 0칸.

트랜스크립트의 글이 터미널을 조종하지 못하게 하는 규칙은 [보안](#보안)에 있다.

### 화면과 키

관제 터미널이 쓰는 터미널 입출력이다. 화면은 `src/cli/tty/screen.js`, 키는 `input.js`, 한 줄 편집기는 `editor.js`, 글과 칸은 `src/cli/term.js`, 셸별 재개 명령은 `web/js/shellquote.js`(페이지도 쓴다)가 맡는다. `watch`는 이 화면을 쓰지 않고 맨 아래 줄을 [그리기](#그리기)처럼 스스로 그린다.

**칸.** `cells()`는 Windows Terminal(1.22부터 문자 묶음 단위로 센다)과 VS Code(xterm.js, Unicode 11)가 다르게 그리는 글자를 둘 중 넓은 쪽으로 센다. 그래서 그 칸 수로 잘라 찍은 흐름 줄은 어느 쪽에서도 접히지 않는다(예외인 드문 결합 문자는 [VERIFICATION](VERIFICATION.md)에 있다). 한 칸 적게 세면 줄이 접히고, 다시 그리는 줄은 그때마다 낡은 행을 하나씩 남긴다. 넓은 쪽으로 세므로 한 터미널에서는 실제보다 넓게 셀 수 있다. 그린 칸 수를 나중에 다시 세어야 하는 꼬리말과 편집기의 행은 그래서 고른 글자로 그린다(아래).

| 글자 | 칸 |
|---|---|
| 한글, 한자, 가나, 전각 문자, 이모지로 그려지는 글자(`Emoji_Presentation`), U+2329/232A, U+FE10–FE19, U+FE30–FE6B의 작은 꼴(FE53·FE67 빼고), U+16FE0–16FE4, U+16FF0–16FF1, U+17000–18D7F, U+1B000–1B2FF, U+1F200–1F2FF의 넓은 글자 | 2 |
| 이모지 영역에 있지만 글자로 그려지는 기호(🖥 🗂 🌡 🕯), 검은 네모 안의 숫자 U+3248–324F | 1 |
| 한 칸 글자 뒤의 VS16(⚠️ ✔️ ❤️ 1️⃣) | 그 글자와 합쳐 2 |
| 첫 자음 뒤의 모음·받침 자모(NFD 한글) | 0, 음절이 2칸 |
| 결합 문자, ZWJ, ZWNJ, BOM | 0 |
| 폭 없는 공백(U+200B) | 1. Windows Terminal이 한 칸으로 그린다 |
| ZWJ로 이은 이모지, 국기 | 이모지마다 2. 실제보다 넓게 센다 |

`fit()`과 `paint()`는 보이는 만큼만 읽는다. 100만 자짜리 글을 잘라도 1천 자를 자를 때와 같은 시간이 든다. `link(글, 주소)`는 조각 `[스타일, 글, 주소]`를 만들고, `paint()`는 이 조각을 `links`가 켜졌을 때 OSC 8 링크로, 꺼졌을 때 글로만 그린다. 글은 `safe()`를 거치고, 주소는 `[A-Za-z0-9/._~:?#=&%-]` 밖의 바이트를 모두 퍼센트 인코딩해서 ESC나 BEL이 끼어들지 못한다. `link()`로 만든 조각은 혼자서 줄 하나가 될 수도 있고(`print([link(…)])`), 줄의 조각들 사이에 들어갈 수도 있다.

**고른 글자.** 꼬리말과 편집기의 행은 `steady()`가 고른 글자로만 그린다. 고른 글자는 VS Code와 Windows Terminal의 두 모델이 모두 정확히 `cells()`만큼의 칸에 그리고, 이웃 글자와 한 문자 묶음으로 합쳐지지 않는 코드 포인트다. 인쇄 가능한 ASCII, 한글 음절, 한자, 가나, 전각 문자와 대부분의 기호·이모지가 그대로 든다. 글은 먼저 NFC로 모은다. 탭은 공백이, 국기 문자는 라틴 글자가 된다(🇰🇷 → KR). 결합 문자, VS16, ZWJ, ZWNJ, 폭 없는 공백, WJ, BOM, 피부색, 태그 문자는 빠진다. 그 밖의 글자는 `⟨U+XXXX⟩`로 보인다. 그래서 꼬리말에서 ⚠️는 ⚠로, 👨‍👩‍👧는 👨👩👧로, 두 모델이 다르게 그리는 새 이모지는 ⟨U+1FAE0⟩처럼 보인다. 창이 좁아진 뒤 돌아 올라갈 꼬리말 행 수와 편집기의 캐럿 칸은 이 글자에서만 두 터미널에 모두 맞는다. 흐름 줄은 고르지 않고 그대로 그린다.

**화면.** 흐름 아래에 꼬리말이 최대 네 줄 있고, 그 아래 빈 줄 하나가 커서가 쉬는 닻이다. 프레임 하나는 쓰기 한 번이다. 꼬리말의 첫 줄로 올라가 아래를 지우고, 새 줄을 CR LF로 찍고, 꼬리말과 닻을 그린다. 편집기가 열려 있으면 커서는 닻 대신 꼬리말 마지막 줄의 캐럿에 간다. 터미널이 동기화 출력(DEC 모드 2026)을 안다고 답하면 프레임을 그 안에 넣는다.

- 위치는 모두 커서에서 센다. Windows에서 늦게 갱신될 수 있는 창 높이에 기대지 않고, 흐름은 셸이 커서를 남긴 자리에서 시작한다. 그래서 시작할 때 빈 행이 기록에 남지 않는다.
- 마지막 칸에는 아무것도 그리지 않는다. 터미널이 거기서 줄을 접으면 꼬리말이 한 행 밀린다.
- 겹쳐 보기는 대체 화면(`?1049h`)에 그린다. 그동안 흐름에 온 줄은 붙잡아 두었다가 닫을 때 순서대로 찍는다.
- 창이 좁아지면 터미널이 행을 다시 접는다. 커서보다 위의 행은 어느 터미널이든 다시 접고 커서를 그 아래에 둔다. 그래서 돌아 올라갈 행 수를 새 폭으로 센다(`wrapAt`). 커서가 있는 행은 터미널마다 다르다. VS Code는 그대로 두고, xterm.js의 reflowCursorLine은 커서를 그 행의 마지막 줄로 옮긴다(둘 다 xterm.js headless에서 잼). conhost와 VTE는 다시 접고 커서를 원래 글자와 함께 옮기는 것으로 소스에서 읽힌다(재지 않음). 또 xterm.js는 커서 아래에서 늘어난 행 수만큼 커서를 내린다(잼). 빈 마지막 행은 이 모두에서 같고, 꼬리말은 고른 글자라서 다시 접힌 행 수가 두 터미널에서 같다. 그래서 편집기가 닫혀 있으면 창이 좁아지든 넓어지든 줄을 잃거나 낡은 꼬리말을 남기지 않는다.
- 편집기가 열린 채 캐럿 줄이 다시 접히면 `cursorRow`(`keep`·`char`·`last`·`ask`)를 따른다. VS Code(`TERM_PROGRAM=vscode`)는 `keep`이고 나머지는 `ask`다. `ask`이면 호출자가 답을 넘겨줄 때(`sync: 'probe'`) DSR 6으로 커서 자리를 묻는다. 답으로도 알 수 없으면 창을 링 버퍼(500줄)에서 다시 그린다. 이때 기록에 몇 줄이 두 번 남을 수 있지만, 화면으로 찍은 줄을 잃거나 낡은 꼬리말이 남지는 않는다. 다만 창을 지우고 그리므로, 관제 터미널이 시작하기 전부터 창에 보이던 셸 출력은 지워지고 기록에도 들어가지 않는다. Ctrl+L의 `repaint()`도 같다.
- 한계: 다시 접힌 꼬리말이 창보다 높아지면(120×30에서 25×8로) 창 밖으로 밀린 윗부분은 터미널 기록에 남는다. 기록은 프로그램이 지울 수 없다.
- 종은 5초에 한 번까지 울린다. 제목(OSC 0)에서는 제어 문자를 빼고 80칸으로 자른다. 처음 쓰기 전에 원래 제목을 제목 스택에 넣고(`CSI 22 t`), 끝날 때 꺼낸다. 작업 표시줄 진행 상태(OSC 9;4)는 `WT_SESSION`이 있을 때만 쓴다. 복사(OSC 52)는 base64로, 10만 바이트까지 보낸다.
- `stop()`은 꼬리말을 지운다. 그다음 대체 화면, 커서, 괄호 붙여넣기, 포커스 보고, 작업 표시줄, 제목, raw 모드를 되돌리고, 그 쓰기가 끝난 뒤에 끝난다. Windows 콘솔 쓰기는 비동기라서 `process.exit()`가 마지막 쓰기를 자를 수 있다. 호출자는 `exitCode`만 정한다. `stop()` 없이 프로세스가 끝나면 `exit` 처리기가 같은 복원을 동기로 쓴다.
- Windows에서는 창 크기를 1초마다 다시 묻는다(`_refreshSize`). Node는 SIGWINCH를 받을 때만 크기를 갱신하기 때문이다.
- TTY가 아니면(파이프, 파일) 줄을 그대로 찍고, 꼬리말은 `stop()` 때 한 번 찍는다.

**키.** `decode(state, chunk, at)`은 순수 함수다. 바이트를 키와 터미널의 답으로 바꾸고, 다음 조각에 넘길 상태(끊긴 UTF-8, 끊긴 이스케이프 시퀀스, 붙여넣기 중인지)를 돌려준다. 한 디코더가 Windows 콘솔이 보내는 두 인코딩을 모두 읽는다. Node 20은 libuv RAW다. Home은 `ESC[1~`, F1은 `ESC[[A`, Ctrl+F1은 `ESC[11^`이고, Alt는 앞에 붙는 ESC이며, Backspace는 BS이고, 괄호 붙여넣기가 없다. Node 22.17부터는 RAW_VT라서 Linux 터미널과 같은 VT 입력을 보낸다.

- 키마다 어떻게 왔는지를 단다. `burst`: 한 조각에 키가 둘 이상 왔거나 앞 키와 15 ms 안에 왔다. 붙여넣기 표시가 없는 붙여넣기, 미리 친 키, 누르고 있는 키가 여기 든다. `paste`: 괄호 붙여넣기 안의 글이다. 한 키로 오고, 줄 끝은 LF로 바꾸고, 탭 말고 다른 제어 문자는 버린다. `escape`: 화살표, 기능 키, Alt+키처럼 이스케이프 시퀀스에서 온 키다. `hangul`: 음절이거나 낱자모다. 낱자모에는 두벌식 자판에서 그 자모가 놓인 키를 `latin`으로 단다(ㅓ → j).
- ESC 하나는 40 ms 동안 시퀀스의 나머지를 기다렸다가 Esc 키가 된다. ESC 뒤에 문자열을 여는 `]`·`P`·`_`·`^`가 오고 기다리는 동안 키 하나만 더 왔으면 Alt+]나 Alt+P 같은 키와 그 키다. 그보다 길면 터미널이 보내다 끊긴 문자열로 보고 버린다. 커서 위치(CPR), DECRPM, 포커스 보고는 키가 아니라 답으로 나간다.
- 괄호 붙여넣기는 끝 표시(`ESC[201~`)가 오지 않아도 시작 표시에서 2초가 지나거나 글이 1 MiB(UTF-8 바이트, 글자 단위로 자름)를 넘으면 끝난다. 그 뒤에 오는 바이트와 끝 표시의 앞부분일까 붙잡아 둔 글은 친 키로 읽는다. 더 오는 것이 없어도 `startInput()`의 타이머가 끝낸다. 끝 표시를 잃은 터미널에서 Ctrl+C와 Esc까지 붙여넣기 글로 삼켜지지 않게 하려는 것이다.
- libuv RAW가 Shift+F3–F10으로 보내는 rxvt의 F13–F20(`ESC[25~`–`ESC[34~`)은 Shift+F3–F10으로 읽는다. libuv의 표(`src/win/tty.c`의 `get_vt100_fn_key`)는 Shift+F1·F2에 F11·F12와 같은 바이트(`ESC[23~`·`ESC[24~`)를, Ctrl+Shift+F1·F2에 Ctrl+F11·F12와 같은 바이트(`ESC[23^`·`ESC[24^`)를 준다. 바이트가 같으니 어느 디코더도 둘을 가를 수 없고, 여기서는 F11·F12 쪽으로 읽는다. 표의 나머지 칸은 Alt가 붙든 아니든 모두 제 키로 읽는다. 단위 테스트가 표를 옮겨 적고 칸마다 확인한다. VT 입력의 Shift+F1(`ESC[1;2P`)은 Shift+F1로 읽는다.
- `startInput()`은 raw 모드, 괄호 붙여넣기(`?2004h`), 포커스 보고(`?1004h`)를 켜고, `stop()`이 끈다.

**편집기.** Node의 readline을 쓰지 않는다. readline은 한글이나 넓은 글자가 행 끝을 넘으면 낡은 행을 남긴다(측정). 편집기는 한 행에서 옆으로 흘러 캐럿을 늘 보이게 한다.

- 캐럿은 `Intl.Segmenter`의 문자 묶음 단위로 움직인다. 그래서 NFD 한글 음절, VS16 이모지, ZWJ로 이은 이모지가 한 걸음이고 한 번에 지워진다.
- 글은 문자 묶음의 간격 버퍼(캐럿 앞과 뒤)다. 키 하나는 바꾼 만큼만 일한다. 넣거나 뺀 자리 바로 앞의 묶음부터, 새로 나눈 경계가 옛 경계와 만날 때까지만 다시 나눈다. 경계가 있는지는 그 앞의 글과 바로 뒤의 글자만으로 정해지므로 그 뒤는 바뀌지 않는다. 행은 보이는 묶음만으로 그린다. 그래서 붙여넣기 표시 없이 키로 오는 붙여넣기(Windows의 Node 20)도 길이에 비례하는 시간만 든다.
- 행은 위의 고른 글자로 그리고 캐럿 칸도 그 그림에서 센다. 그래서 터미널의 커서는 캐럿 바로 뒤의 묶음 위에 선다. 고른 글자로 그리면 아무것도 남지 않는 묶음(홀로 선 결합 문자, 폭 없는 공백)은 첫 코드 포인트를 `⟨U+XXXX⟩`로 보인다. 묶음마다 한 칸 이상이다.
- 행은 cols − 1칸을 넘지 않는다. 프롬프트가 길면 글이 8칸(창이 그보다 좁으면 남는 칸 전부)을 갖도록 프롬프트를 …로 자른다.
- Enter와 Ctrl+J는 줄바꿈을 넣고 행에는 ↵로 보인다. 편집기는 아무것도 보내지 않는다. 검토 키(기본 Ctrl+S)는 글이 있으면 `'review'`를 돌려줄 뿐이고, 그다음은 키맵이 정한다. Esc는 `'close'`를 돌려주고 초안은 남는다.
- 그 밖의 키: 입력을 숨기는 모드(`echo: false`)는 글자마다 •를 보인다. 길이 상한은 관제탑과 같이 UTF-16 길이로 센다. 지난 글은 종류마다 따로 ↑↓로 고른다.

**재개 명령.** `resumeLine({ cwd, id }, shell)`은 붙여 넣을 셸에 맞춰 쓴다.
- POSIX: `cd '…' && claude --resume <id>`.
- PowerShell 5.1·7: `Set-Location -LiteralPath '…'; claude --resume <id>`. `'`와 PowerShell이 따옴표로 읽는 ‘ ’ ‚ ‛는 두 번 쓴다. `-LiteralPath`라서 `[ ]`가 와일드카드가 되지 않는다. `&&` 대신 `;`라서 5.1에서도 읽힌다.
- cmd.exe: `cd /d "…" && …`. 공유 폴더(`\\서버`)에는 `pushd`를 쓴다.
- cmd.exe는 따옴표 안에서도 `%이름%`을 펼치고 `"`를 묶지 못한다. 그래서 `%`나 `"`가 든 폴더에는 `cd` 없이 안내만 붙인다. 줄바꿈이나 제어 문자가 든 폴더는 어느 셸에서도 그렇게 한다. 붙여 넣으면 나머지가 명령으로 실행되기 때문이다. 세션 id가 `[A-Za-z0-9._-]`가 아니면 줄을 만들지 않는다.

**그림을 확인하는 곳.** 단위 테스트는 의존성 없는 모델 터미널(`test/vt.js`)에 그린다. `node scripts/test.js render`는 같은 바이트를 xterm.js headless에 VS Code의 폭 규칙(Unicode 11)과 Windows Terminal의 폭 규칙(문자 묶음)으로 다시 써서 읽는다. 고른 글자도 여기서 글자마다 두 모델에 대어 본다. 개발 의존성은 `npm ci`로 설치한다. 실제 Windows 콘솔에서만 알 수 있는 것은 `node test/measure/windows-kit.mjs`가 사람에게 물어 JSON 하나로 모은다. 커서 행의 다시 접기 규칙도 여기서 잰다(창을 좁혀야 잴 수 있다). 무엇을 확인했는지는 [VERIFICATION](VERIFICATION.md)에 있다.

## 스냅샷

`centaur snapshot`은 관제탑 없이 같은 화면을 파일 하나로 만든다. 브라우저가 관제탑에 닿지 않는 곳, 예컨대 포트를 바깥에 넘길 수 없는 클라우드 컨테이너를 위한 것이다(D10). 포트를 넘길 수 있으면 관제탑을 그대로 쓴다(README).

1. 인덱스를 만들어 한 번 훑는다. 데스크는 읽기 전용이라 저널을 보여 주기만 한다. `--demo`면 데모 함대를 쓰고, 데모의 지시·승인 요청·고정 북극성을 넣으려고 데스크도 쓴다.
2. `buildSnapshot`이 `/api`가 내는 것과 같은 모양의 데이터를 모은다: 개요, 세션마다 상세, 트랜스크립트가 있는 서브에이전트의 상세, 최근 6시간의 타임라인, 건강. `--session`이면 그 세션만.
3. `renderSnapshot`이 데이터(`<`와 줄 구분 문자를 이스케이프한 JSON), 벤더링한 Preact·hooks·htm, `boot.js`, 번들한 UI를 각각 인라인 `<script>`로, 글꼴을 data URL로 넣은 CSS를 인라인 `<style>`로 담는다. 외부 참조가 없다.

- **번들**: `file://`에서는 모듈 스크립트가 서로를 불러오지 못하므로 `bundle.js`가 `web/js`의 모듈을 일반 스크립트 하나로 묶는다. UI가 쓰는 두 형태만 안다: `import { a } from './x.js';`와 `export function`·`const`·`let`·`class`. 다른 형태나 상대 경로가 아닌 import를 만나면 실패한다. `doctor`도 번들을 만들어 본다.
- **CSP**: 문서에는 `<meta>`로 `default-src 'none'`을 걸고, 스크립트는 인라인 스크립트 각각의 sha256 해시만, 스타일은 인라인, 이미지와 글꼴은 `data:`만 허용한다. `base-uri`와 `form-action`은 `'none'`이다. 프래그먼트에는 이 줄이 없다. 프래그먼트를 씌우는 호스트가 자기 정책을 건다.
- **라우팅**: 라우팅은 메모리에서 하고 주소창의 해시는 따라 맞추기만 한다(`route.js`). 그래서 해시 변화를 전하지 않는 호스트에 프래그먼트로 넣어도 움직인다.
- **페이지**: 페이지는 담긴 데이터를 읽는다. 개입 컨트롤, 검색, 보관된 세션, 원본 레코드는 내지 않는다.

### 마스킹

내보내기는 기본으로 자격 증명을 가린다(끄는 옵션과 이메일까지 가리는 옵션은 README의 명령). 아는 형태만 가리는 최선의 노력이고 보증이 아니다(D20). 도구도 그렇게 말한다("known credential patterns masked").

어떻게 가리는가(D23):

- 내보내기는 살아 있는 관제탑과 같은 코드로 같은 모델을 만들고, 레코드는 적힌 그대로 읽는다. 가린 스냅샷도 가리지 않은 것과 같은 상태, 같은 증거, 같은 주의 신호를 말해야 하기 때문이다.
- 마스킹 함수는 인덱스와 세션 모델에 넘어간다. 둘은 화면에 남길 글만 자르기 전에 가린다: 프롬프트, 응답, 도구 결과의 앞부분, 명령, 스텝의 라벨, 도구 이름, 파일 경로, 제목, 브랜치, 버전, 서브에이전트의 설명, 작업 제목, 세션 이름, 고정한 북극성. 프로젝트 이름과 트랜스크립트 경로는 가린 작업 디렉터리에서 다시 만든다.
- 읽기에 쓰는 값(id, 상태, 모델 id)은 가리지 않은 모델이 두는 그대로(자르는 자리까지 같게) 둔다. 그 값이 비밀의 조각을 보일 수 있으면, 곧 마스킹 함수가 그 안에서 무언가를 알아보거나, 가림 표시를 이미 담았거나, 잘렸으면, 통째로 대체 표기 `‹redacted›#<그 값의 SHA-256 앞 128비트>`로 바꾼다(`redact.js`의 `keptId`·`sealed`). 같은 값은 같은 대체 표기가 되므로 호출과 결과, 작업과 갱신, 에이전트와 알림의 짝이 가리지 않았을 때와 똑같이 맞는다. 컨텍스트 창 크기는 적힌 모델 id로 판단한다.
- 다 만든 데이터를 `redactDeep`로 한 번 더 가린다. 객체의 키도 값처럼 가린다(도구 집계, id로 묶은 표). 세션과 서브에이전트의 열쇠는 행이 보이는 id로 만든다.

`redact()`는 아래 규칙을 이 차례로 적용한다. 무엇이든 가렸으면 모든 규칙을 적힌 글에도 다시 적용하고, 두 읽기가 가린 자리를 모두 가린다(D27). 그래서 짧은 토큰 규칙이 더 긴 자격 증명 안에서 먼저 걸려도, 적힌 글에서 긴 쪽 규칙이 맞으면 긴 쪽 전체가 가려진다. 적힌 글에서 더 찾은 것이 없으면 결과는 차례로 적용한 것과 바이트까지 같고, 아무 규칙도 걸리지 않는 글은 그대로다. 가린 자리에는 `‹redacted›`가 들어간다.

- 개인 키 블록(`-----BEGIN … PRIVATE KEY-----`부터 `END`까지).
- 모양으로 알아보는 토큰: `sk-ant-`, `sk-`, Stripe의 `sk_`·`rk_`, GitHub의 `ghp_` 계열과 `github_pat_`, GitLab의 `glpat-`·`glptt-`, `whsec_`, `npm_`, `hf_`, Google의 `AIza`, AWS 키 id `AKIA`, Slack의 `xoxb-` 같은 토큰, JWT, `Bearer` 토큰. 토큰은 글자나 숫자가 아닌 문자(`_` 포함) 뒤에서 시작할 수 있다. `Bearer` 토큰은 `Bearer`라는 낱말까지 가린다.
- 자리로 알아보는 비밀: Slack 웹훅 URL, `Authorization: Basic`, URL의 `user:password@`, 한 줄로 쓴 `.netrc` 항목.
- 명령의 자격 증명 플래그: HTTP를 다루는 줄의 `curl -u`·`--user`, httpie의 `-a`·`--auth`, mysql 계열의 `-p<비밀번호>`, `sshpass -p`, `docker login -p`, `vault login <토큰>`, 비밀이나 토큰 이름에 주는 `aws configure set`.
- 자격 증명을 뜻하는 키(`api_key`, `secret`, `token`, `password`, `passwd`, `credential`, `mysql_pwd`가 든 이름) 아래의 값: `key = value`, `key: value`, JSON, YAML의 다음 줄 값, `--token value` 같은 플래그. 자리표시자(`$NAME`, `${…}`, `<…>`, `xxx` 같은 것), 값 전체가 호출이나 인덱스인 코드(`getToken()`, `os.environ["TOKEN"]`), 6자 미만의 값, `true`·`null` 같은 낱말, 콜론 뒤의 숫자는 두고 넘어간다.
- 자리표시자 `$(…)`, `${…}`, `{{…}}`는 그대로 두지만 그 안은 바깥 글처럼 다시 읽는다. 그래서 `${NAME:-x}`, `${NAME-x}`의 기본값 `x`는 `NAME` 자체가 자격 증명을 뜻하는 이름일 때만 가린다: `password=${DB_PASSWORD:-x}`의 `x`는 가리고 `password=${PW:-x}`의 `x`는 남는다.
- 이메일 주소를 가리라고 하면 `‹email›`로 바꾼다. URL 비밀번호 뒤의 호스트는 `password@host`가 주소로 읽혀 함께 가려진다.

모르는 형식의 토큰, 줄을 넘어 놓인 값, 짧은 값, 코드처럼 생긴 비밀은 남는다. 확인한 한계는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다. 가린 스냅샷도 밖에 내놓기 전에 사람이 읽어야 한다.

## 보안

로컬 도구지만 지시 기능은 AI 세션에 글을 써넣는 통로이고 게이트는 사람의 결정을 세션에 전하는 통로다. 그렇게 다룬다. 서버는 기본으로 `127.0.0.1`에서만 듣는다(`--host`로 바꾼다).

모든 요청은 먼저 `Host` 검사를 거친다. 그 뒤로 자격 없이 받는 것은 셋이다: `/hook/*`(아래 표), 일회용 티켓을 내미는 `POST /api/claim` 하나, `web/`의 정적 파일(세션 데이터가 없는 앱 껍데기, GET과 HEAD만). 나머지 `/api`는 모두 행위자를 요구한다: 실행 토큰을 가진 페이지, 또는 자격 증명을 가진 관제 터미널이나 연결된 터미널이다([행위자와 경로](#행위자와-경로)). `--no-auth`면 `/api` 전부가 자격 없이 페이지로 열리고, 관제탑은 시작할 때 이를 경고한다.

| 경계 | 방어 |
|---|---|
| 다른 출처의 웹 페이지 (CSRF, DNS 리바인딩) | 모든 요청의 `Host`가 관제탑이 아는 이름이어야 한다: `localhost`, `127.0.0.1`, `[::1]`, 묶인 주소, `--allow-host`로 준 이름. 모든 주소(`0.0.0.0`, `::`)에서 들으면 이 기계의 주소들이, 루프백이 아닌 주소에서 들으면 호스트 이름도 더해진다. 모르는 이름이면 403이다. `/api`는 `x-centaur-token`(페이지)이나 `x-centaur-client`(터미널) 헤더를, `/api/claim`은 `x-centaur-ticket` 헤더를 요구한다. 토큰과 자격 증명은 SHA-256 다이제스트를 상수 시간에 비교하고(자격 증명은 저장된 것을 모두 비교한다), 티켓은 SHA-256 다이제스트를 키로 찾는다. 커스텀 헤더라 다른 출처의 요청은 프리플라이트를 거쳐야 하는데, 관제탑은 CORS 헤더를 내지 않는다. `/api`의 GET이 아닌 요청에 `Origin`이 있으면 `http://<Host>`나 `https://<Host>`와 글자 그대로 같아야 하고(Host는 이미 관제탑이 아는 이름이다. https는 Host를 그대로 넘기는 TLS 프록시를 위한 것이다), 다르면 403 `origin_refused`다 |
| 같은 호스트의 다른 포트 | 쿠키를 쓰지 않는다. 쿠키는 포트를 가리지 않고 같은 호스트의 다른 서버로 나간다(D8) |
| 트랜스크립트 속 악성 문자열 (XSS) | UI는 문자열을 HTML로 넣지 않는다. htm 템플릿에 글자로만 넣고 `innerHTML`을 쓰지 않는다. 정적 파일의 CSP는 `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`이고 `referrer-policy: no-referrer`가 붙는다. API 응답에는 `x-content-type-options: nosniff`, `cache-control: no-store`. 스냅샷은 인라인 스크립트의 해시만 허용한다 |
| 명령 속 숨은 문자 (Trojan Source) | 페이지는 명령을 셸이 실행하는 순서대로 그린다(D26). 아래 |
| 터미널 제어 문자 | 정제된 터미널은 트랜스크립트의 제어 문자를 그대로 내보내지 않는다. 아래 |
| 접근 토큰과 링크 | 토큰은 실행마다 새로 만드는 24바이트 난수다. 관제탑 프로세스의 메모리(`auth.js`)에만 있고 출력하지도, 상태 디렉터리나 명령줄이나 환경 변수에 두지도 않는다. 터미널에 찍는 링크에는 `#ticket=`로 일회용 티켓이 실리고, 줄 끝에 그 만료 시각이 붙는다. 터미널에 찍는 링크는 시작할 때의 하나(`--open`이면 없다)와 관제탑 터미널에서 사람이 청한 것뿐이다. 페이지의 `boot.js`는 첫 그림 전에 그 티켓을 `POST /api/claim`으로 내고 토큰을 받아 관제탑 주소의 `localStorage`로 옮긴 뒤, 성공하든 실패하든 주소창에서 티켓을 지운다. 관제탑이 이미 열린 탭에 링크를 붙여 넣어도 그렇다(`hashchange`에서 받고 다시 읽는다). `localStorage`는 브라우저 프로필 안, 곧 디스크에 있다. 관제탑이 다시 시작하면 토큰, 티켓, 자격 증명 모두 쓸모가 없어진다. `--open`은 30초짜리 티켓 링크를 브라우저 실행기에만 넘기고 터미널에는 티켓 없는 주소를 찍는다. 실행기의 인자는 프로세스 표에서 누구나 읽으므로 브라우저보다 먼저 쓸 수 있지만, 그러면 브라우저의 시도가 410으로 거절되고 경보가 뜬다(D8, D32). 주소의 `#token=`은 받지 않고 지운다. 관제탑은 토큰을 찍지 않으므로 그런 링크는 다른 곳에서 온 것이고, 받으면 다른 사이트의 페이지가 브라우저를 그 주소로 보내 이 브라우저가 가진 토큰을 갈아 끼울 수 있다 |
| 관제탑 터미널의 키 | 새 링크와 터미널 티켓은 `t` 다음에 화면에 나온 2–9의 숫자를 5초 안에 쳐야 생긴다([관제탑의 터미널](#행위자와-경로)). 다른 창에 칠 Enter는 아무것도 만들지 못하고, 화면을 보지 못하고 밀어 넣은 키가 숫자를 맞혀 찍게 한 링크는 화면에만 나온다. 관제탑이 터미널의 뒤에서 돌 때는 키를 읽지 않는다 |
| 훅 엔드포인트 (`/hook/*`) | 토큰 없이 받는다(D16). 브라우저는 부르지 못한다: `Origin`이 있거나 `x-centaur-hook: 1` 헤더가 없으면 403이다. 이 경로로 할 수 있는 일은 데스크가 내주기로 한 지시와 이번 실행에서 확인된 북극성을 받는 것, 승인 요청을 올리고 결정을 기다리는 것, 그 요청을 거두는 것뿐이다. 허용과 거부는 행위자가 있는 `/api`에서만 내린다. 관제탑이 모르는 세션 id에는 아무것도 내주지 않고 승인 요청은 404로 거절한다. 모르는 id 때문에 디스크를 다시 훑는 것은 2초에 한 번까지다 |
| 요청이 늘릴 수 있는 것 | 아래 표의 상한. 훅 엔드포인트로 늘릴 수 있는 것(본문, 명령, 대기 요청, 기다리는 연결, 저널)에는 모두 상한이 있다 |
| 파일 이름이 되는 값 | 세션 id는 영숫자로 시작하는 128자 이하의 `[A-Za-z0-9_.-]`이고 `..`을 담지 않을 때만 상태 디렉터리의 경로가 된다. 정적 파일 경로가 `web/` 밖을 가리키면 404다. 페이지는 세션 id를 주소에 `encodeURIComponent`로 적고(`route.js`의 `sessionHash`) 한 번 풀어 읽으므로, `%`·`#`·탭이 든 id도 제 세션을 연다 |
| 다른 로컬 사용자 | 관제탑과 훅이 만드는 디렉터리는 0700, 파일은 0600이다(POSIX 권한). Windows에서는 Node가 이 모드로 접근을 막지 않는다. 그곳에서는 상태 디렉터리가 놓인 폴더의 ACL이 정한다(기본 자리는 사용자 프로필 아래) |
| 훅이 묻는 주소 | `tower.json`의 주소가 IP 리터럴이면 그 주소, 아니면 `127.0.0.1`이다. 이름은 따르지 않는다(D17) |

**명령이 보이는 순서.** 승인 카드에서 사람이 읽는 순서와 셸이 실행하는 순서가 다르면 사람은 다른 명령을 허용하게 된다. `format.js`의 `legible()`은 명령의 줄마다 따로 `<bdo dir="ltr">`로 감싸고, 글의 순서를 바꾸는 방향 제어 문자 12개(U+202A–U+202E, U+2066–U+2069, U+200E, U+200F, U+061C)와 문단이나 줄을 끝내는 문자(홀로 선 CR, U+001C–U+001E, U+0085, U+2028, U+2029)를 경보 모양의 `⟨U+XXXX⟩` 표시로 그린다. LF와 CRLF는 줄바꿈이다. 풀이(`title`)에는 `legibleText()`가 같은 표시를 글로 넣는다. 복사 단추는 실제 문자를 복사한다. 사람이나 AI의 말은 `marked()`로 표시만 하고 글의 방향은 그대로 둔다. 명령으로 그리는 곳은 다음과 같다.

- 늘 명령으로: 승인 카드(실행하려는 명령 전체, 규칙에 걸린 부분, 작업 디렉터리), 접힌 승인 요청 영역의 첫 요청, 덱의 검증 줄과 그 풀이, 명령 탭, 재개 명령, 스토리의 실행 스텝과 그 호출, 원본 레코드 창, 에이전트 탭의 백그라운드 작업 이름, 검색 결과 가운데 도구 호출에서 찾은 것.
- 명령일 때만: 브리핑의 목록, 스트립의 지금 줄, 덱의 상태 줄. 그 글이 검사, 실패하는 호출, 세션이 기다리는 셸 명령일 때 명령으로 그리고(`rack.js`의 `isCommand`), 그 밖에는 `marked()`다.
- `marked()`로: 검색 결과의 나머지(프롬프트와 응답 속 일치, 프로젝트와 제목), 타임라인의 레인.

**터미널.** 터미널은 출력에 든 이스케이프 시퀀스를 실행한다: 색, 위 줄을 덮어쓰는 커서 이동, 창 제목, 클립보드 쓰기. `term.js`의 `safe()`는 탭을 공백으로 바꾸고, 그 밖의 C0 제어 문자(LF, CR, ESC 포함), DEL, C1 제어 문자, 방향 제어 문자 12개, U+2028, U+2029를 모두 `⟨U+XXXX⟩`로 바꾼다. 정제된 터미널이 찍는 글은 조각마다 이 함수를 지나고, 색은 그 뒤에 프로그램이 붙인다.

| 상한 | 값 | 넘으면 |
|---|---|---|
| 요청 본문 | 64 KiB, 승인 요청은 256 KiB | 413. 그 8배를 넘으면 답하고 연결을 끊는다 |
| 승인 요청의 명령 · 걸린 부분 | 60,000자 · 4,000자 | 413. 훅은 보내기 전에 길이를 재고 터미널에 묻는다 |
| 승인 요청의 다른 칸 | 도구 200자, 규칙 id 100자, 이유 500자, 작업 디렉터리 1,000자, 에이전트 id 200자 | 자른다 |
| 기다리는 승인 요청 | 세션마다 3, 전체 30 | 429. 훅은 터미널에 묻는다 |
| 결정을 기다리는 연결 | 100, 한 번에 30초 | 기다리지 않고 지금 상태로 답한다 |
| 메모리의 끝난 승인 요청 | 200 | 오래된 것부터 잊는다 |
| 승인 저널 `approvals.jsonl` | 4 MiB | 최신 절반만 남긴다 |
| 저널에 아직 쓰지 못한 결정 | 100 | 가장 오래된 것을 포기한다 |
| 지시 · 북극성 · 거부 사유 (`/api`) | 4,000자 · 2,000자 · 500자 | 지시와 북극성은 400, 사유는 자른다 |
| 기다리는 티켓 | 8 | 가장 오래된 것이 물러나고, 그 티켓은 410 `ticket_evicted`로 답한다 |
| 쓰였거나 물러났거나 만료된 티켓의 기억 | 그때부터 10분. 기다리는 티켓과 합쳐 512 | 10분이 지나면 잊고, 잊힌 티켓은 모르는 티켓(401)이 된다. 512에 닿으면 새 티켓은 429 `ticket_limit`이고 경보가 한 번 뜬다 |
| 자격 증명 (관제 터미널과 연결된 터미널) | 16 | 429 `client_limit` |
| 틀린 티켓 | 1분에 20번 | 모르는 티켓은 1분 동안 429 `throttled`. 살아 있는 티켓은 그동안에도 받는다 |
| 경보 | 50 | 오래된 것부터 잊는다. 같은 티켓의 거듭된 재사용은 경보 하나의 횟수가 되고, 1·2·4·8번째만 알린다 |

**범위 밖.** 당신과 같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막지 못한다. 그런 프로세스는 Claude Code의 설정에서 훅을 지울 수 있고, `config.json`을 고쳐 게이트를 끄거나 `gate.approveGrants`를 켤 수 있고(관제탑은 실행 중의 변경을 브리핑에 띄우는 데까지 한다), `tower.json`을 고쳐 훅을 다른 IP의 가짜 관제탑으로 보낼 수 있다(D6, D17). 관제탑이 도는 동안 브라우저 프로필에서 토큰을 꺼낼 수 있고, 프로세스 표에서 `--open`의 30초 티켓을 읽어 브라우저보다 먼저 쓸 수 있다. 앞의 것은 드러나지 않고, 뒤의 것은 브라우저의 시도가 거절되면서 경보로 드러난다(D8, D32). 관제탑의 창을 읽고 키도 넣을 수 있으면(`tmux`의 `capture-pane`과 `send-keys` 같은 것) 숫자를 읽고 새 링크를 청해 쓸 수 있고, 이것은 그 창에 찍힌 줄로만 드러난다. `/hook`으로 관제탑이 아는 세션의 가짜 승인 요청을 상한까지 올리거나 기다리는 지시를 가로챌 수 있다(D16).

이 설계가 지키는 것은 두 가지까지다.

- 상태 디렉터리에 파일을 써서는 사람의 지시나 결정을 만들 수 없다. 훅은 그 파일을 사람의 말로 받지 않는다(D6).
- 기본 설정(`gate.approveGrants: false`)에서는 허용이 위조되어도 브레이크만 풀리고 권한은 늘지 않는다(D7).

토큰을 꺼낸 프로세스는 `/api`로 지시와 결정을 지어낼 수 있고, 가짜 관제탑은 지시와 북극성을 지어내 세션에 넣을 수 있다(D8, D17). `approveGrants`가 켜져 있으면 위조된 허용은 Claude Code의 권한 확인까지 건너뛴다. 격리는 OS 수준의 샌드박스가 해야 한다(CHARTER 4절).

`--host`로 루프백 밖에서 들으면 그 포트에 닿는 사람은 링크만 있으면 트랜스크립트를 읽고 세션을 조종할 수 있고, 훅 엔드포인트에는 링크 없이도 닿는다. 연결은 평문 HTTP다. 관제탑은 시작할 때 앞의 것을 경고한다. 바깥에서 쓰는 관제는 씨앗이다([SEEDS](SEEDS.md) S7).

## 자기 관찰 (P9)

- **드리프트 센서**: 메인 트랜스크립트에서 최상위 `type`을 모르는 레코드를 종류별로 세어 `/api/health`, 브리핑의 상태 줄("포맷 드리프트: …"), `doctor`에 올린다. 새 `attachment.type`과 `system.subtype`은 세지 않는다(GROUND-TRUTH §1). 리듀서가 소화하지 못한 레코드와 JSON이 아닌 줄도 센다. 포맷이 달라 보일 때 고치는 순서는 [CLAUDE.md](../CLAUDE.md)에 있다.
- **정책**: 관제탑은 시작할 때 `config.json`의 지문을 기억하고, 실행 중에 바뀌면 사람이 "확인했음"을 누를 때까지 브리핑에 띄운다. 적힌 대로 쓰지 못한 값은 시작 출력, 브리핑, `doctor`에 나온다.
- **쓰기**: 하트비트와 승인 저널의 쓰기가 실패하면 그 이유가 `/api/health`에 남고 브리핑이 알린다. 디스크가 가득 차도 하트비트는 이미 있는 `tower.json`을 제자리에서 덮어써 이어 간다. 훅이 관제탑을 잃지 않게 하려는 것이다. 저널에 쓰지 못한 결정은 하트비트마다 다시 쓴다.
- **훅 오류**: 훅은 잡은 예외를 `hook-errors.log`에 쌓고 0으로 끝난다. `doctor`가 그 수를 센다.
- **`centaur doctor`**: Node 버전, 설정 루트와 레지스트리(이 플랫폼에서 생존을 관측으로 볼 수 있는지), 세션 수, 포맷 드리프트, 깨진 줄, 상태 디렉터리 쓰기, 정책, 관제탑, 훅 신호, 훅 오류, UI 번들을 점검한다. 실패가 하나라도 있으면 1로 끝난다.
- **`npm run check`**(`scripts/check.js`): 코드와 매니페스트와 문서가 서로 어긋나지 않는지 본다. 구문(`node --check`), 매니페스트(`package.json`과 `plugin.json`의 버전, 마켓플레이스의 플러그인 목록, `hooks.json`의 이벤트마다 훅 런타임이 그 이벤트를 다루고 그 이름으로 부르는지, 스킬의 머리말), UI 문자열(`i18n.js`의 한·영 키가 맞는지, `web/js`와 `src/cli`가 글자 그대로 쓰는 키가 정의돼 있는지), 문서(상대 링크가 가리키는 파일이 있는지. 앵커는 보지 않는다), 단위 테스트. 하나라도 어긋나거나 테스트가 하나도 돌지 않으면 1로 끝난다. 훅 이벤트를 더하면 `hooks.json`과 `hook.js`를, UI 문자열을 더하면 두 언어를 같이 고쳐야 이 검사를 지난다.
