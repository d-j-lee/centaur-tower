# 아키텍처

원칙은 [CHARTER.md](CHARTER.md), 외부 사실과 근거 등급은 [GROUND-TRUTH.md](GROUND-TRUTH.md), 결정 이유는 [DECISIONS.md](DECISIONS.md), 무엇을 어떻게 검증했는지는 [VERIFICATION.md](VERIFICATION.md).

## 한 장 요약

```mermaid
flowchart LR
  subgraph CC["Claude Code 세션들"]
    S1["세션 A"]; S2["세션 B"]; S3["세션 C + 서브에이전트"]
  end
  subgraph FS["파일시스템"]
    T["~/.claude<br/>projects · sessions · tasks"]
    C["~/.centaur<br/>훅 텔레메트리 · 저널"]
  end
  subgraph TW["Centaur Tower (로컬 Node 프로세스)"]
    IDX["인덱스<br/>증분 테일링"] --> CORE["코어<br/>정규화 → 세션 → 스토리 · 상태 · 주의 · 증거"]
    DESK["데스크<br/>지시 · 북극성 · 승인 · 관제 여부"]
    CORE --> API["HTTP API + SSE"]
    DESK <--> API
  end
  UI["웹 UI<br/>랙 · 브리핑 · 덱 · 타임라인"]
  HK["훅 (플러그인)"]

  CC -- "트랜스크립트 기록" --> T
  CC -- "훅 이벤트" --> HK
  HK -- "텔레메트리 한 줄" --> C
  HK -- "루프백: 줄 것이 있나? / 승인 요청" --> DESK
  HK -- "컨텍스트 주입 · 차단" --> CC
  T --> IDX
  C --> IDX
  API <-- "토큰 헤더" --> UI
```

두 방향의 흐름이 있다.

- **관측 (AI → 사람)**: 세션이 쓰는 파일을 읽어 압축하고, 사람의 주의가 필요한 순서로 정렬한다. Claude Code를 건드리지 않으며 훅이 없어도 동작한다.
- **개입 (사람 → AI)**: 사람이 관제탑에 남긴 것을 훅이 세션에 전달한다. 공식 훅 출력(`additionalContext`, `permissionDecision`, `decision: block`)만 쓴다.

## 모듈

```
bin/centaur.js          CLI: tower · demo · snapshot · hook · doctor
src/core/               순수 로직. 입출력 없음
  normalize.js          원시 레코드 → 정규 레코드 (원시 필드명을 아는 유일한 곳)
  session.js            레코드를 접어 세션 모델을 만든다 (append-only, 요약과 줄 번호만 보관)
  story.js              턴 → 국면 → 스텝
  status.js             상태 추론 (관측/추론 구분)
  attention.js          주의 신호와 정렬
  shell.js              명령줄 분석: 무엇이 실제로 도는가, 종료 코드가 가려지는가, 파일을 바꾸는가
  evidence.js           검증 증거
  gate.js               승인 게이트 규칙
  metrics.js · tools.js · text.js · redact.js
src/store/              입출력
  tail.js               쓰는 중인 JSONL을 바이트 단위로 증분 읽기
  state.js              상태 디렉터리 (훅과 관제탑이 함께 만지는 부분)
  desk.js               사람이 남긴 것의 단일 권위
  index.js              탐색, 레지스트리 생존 판정, 세션별 요약
src/server/http.js      API · SSE · 훅 엔드포인트 · 정적 파일
src/hooks/hook.js       훅 런타임
src/snapshot/           단일 HTML 내보내기와 그 번들러
src/demo/               가짜 세션 생성기 (데모와 테스트 공용)
src/cli/                tower · doctor
web/                    빌드 없는 UI (Preact + htm, 벤더링)
hooks/ skills/ agents/ .claude-plugin/   Claude Code 플러그인
```

의존 방향은 한쪽이다: `server → store → core`, `hooks → store → core`. `web`은 API만 안다.

## 압축 계층 (P2)

| 단계 | 단위 | 경계 | 화면에 한 번에 |
|---|---|---|---|
| 함대 | 세션 | 파일 하나 | 구역당 스트립 7개, 나머지는 접음 |
| 세션 | 턴 | 사람의 프롬프트 | 최근 턴은 펼치고 이전 턴은 한 줄 |
| 턴 | 국면 | AI의 서술문, 진행 중으로 바뀐 작업, 턴 중간에 온 사람의 메시지, 컨텍스트 압축 | 처음 3개 + 마지막 4개, 가운데는 접음 |
| 국면 | 스텝 | 같은 종류의 도구 호출이 이어지는 구간 | 칩 한 줄 |
| 스텝 | 레코드 | 원본 한 줄 | 요청 시 디스크에서 다시 읽음 |

국면 제목은 LLM 없이 얻는다. AI가 도구를 쓰기 직전에 한 말과 작업 목록의 진행 중 항목이 이미 "지금 무엇을 하려는지"를 말하고 있기 때문이다. 플러그인의 `working-legibly` 스킬은 세션이 그렇게 말하도록 이끈다.

## 상태 추론 (P1, P4)

위에서부터 평가하고, 근거가 직접 관측인지 꼬리 추론인지를 함께 낸다.

1. 답 없는 `AskUserQuestion` / `ExitPlanMode` → **needs_you**. 단, 프로세스가 사라졌거나(관측) 6시간이 지났으면(추론) idle. 사람이 다음 프롬프트를 쓰면 그 질문은 대기에서 빠진다.
2. 데스크에 대기 중인 승인 → **needs_you**
3. 살아 있는 레지스트리 항목: `waiting` → needs_you, `busy` → working, `idle` → your_turn. 훅 신호나 꼬리 추정보다 앞선다.
4. 훅이 보고한 권한 프롬프트(도구 호출 단위로 추적) → **needs_you**
5. 꼬리가 열려 있음: 프로세스가 사라졌으면 idle/interrupted, 최근 2분 내 활동이면 working, 결과 없는 도구 호출이 있으면 needs_you/maybe_blocked(추론), 그 외 idle
6. 꼬리가 닫혀 있음: 백그라운드 에이전트가 돌고 있으면 working, 확인했고 프로세스가 없으면 idle, 12시간이 지났으면 idle, 그 외 **your_turn** (API 오류로 끝났으면 `turn_failed`)

**생존 판정.** `sessions/<pid>.json`의 pid가 살아 있고, 리눅스에서는 `procStart`가 `/proc/<pid>/stat`의 시작 시각과 같아야 살아 있다고 본다(pid 재사용 구분). `pidDomain`이 이 프로세스의 pid 네임스페이스와 다르면 확인할 수 없는 것으로 두고, 그 항목으로 "죽었다"고 단정하지 않는다. 같은 세션 id에 파일이 여러 개면 살아 있는 쪽을 쓴다.

## 증거 (P4)

`shell.js`가 명령줄을 읽는다. 히어독 본문과 따옴표 안의 글자는 명령이 아니다. 검사 명령 뒤에 파이프, `|| true`, `;`, `&`가 오면 종료 코드는 그 검사의 것이 아니므로 **결과 가려짐**으로 분류한다. `sed -i`, 프로젝트 안으로의 리다이렉트, `git checkout` 같은 셸 변경도 파일 수정으로 센다.

| 상태 | 뜻 |
|---|---|
| 검증됨 | 마지막 변경 뒤에 검사가 통과했다 |
| 수정 후 미검증 | 검사가 통과한 뒤 파일이 바뀌었다 |
| 결과 가려짐 | 검사는 돌았지만 통과 여부를 알 수 없다 |
| 실패 중 | 마지막 검사가 실패했다 |
| 검사 없음 | 변경은 있는데 검사가 관측되지 않았다 |

## 개입 채널 (P3, P5, P6)

### 누가 무엇을 믿는가

사람이 남긴 것(지시, 고정한 북극성, 승인 결정)은 **데스크**가 메모리에 들고 있다. 훅은 파일을 믿지 않고 루프백으로 데스크에 묻는다. 상태 디렉터리의 파일은 UI 기록과 재시작을 위한 저널일 뿐이다.

```
~/.centaur/
  tower.json                       실행 중인 관제탑: pid, port, 하트비트, 마지막으로 누가 보고 있던 시각
  config.json                      정책 (북극성 주기, 게이트)
  events/<session>.jsonl           훅 텔레메트리 (append-only). 프롬프트·명령 본문은 넣지 않는다
  sessions/<session>/inbox.json    대기 중인 지시 수 — 훅이 관제탑에 물을지 정하는 유일한 플래그
  sessions/<session>/meta.json     훅 카운터 (프롬프트 수, 재앵커 예정)
  sessions/<session>/seen.json     사람이 마지막으로 확인한 시점
  sessions/<session>/northstar.json · directives.json   데스크의 저널
  approvals.jsonl                  결정된 승인 기록
```

### 채널

| 채널 | 훅 지점 | 동작 |
|---|---|---|
| 북극성 | `UserPromptSubmit`, `SessionStart(compact·resume)`, `PreCompact` | N번째 프롬프트마다, 그리고 압축·재개 직후에 재주입한다. 사람이 고정한 것이 있으면 데스크에서 받고, 없으면 훅이 트랜스크립트의 첫 프롬프트를 직접 읽는다 |
| 지시 | `PostToolBatch`, `Stop`, `UserPromptSubmit` | `inbox.json`이 0이 아니면 데스크에 요청한다. 데스크는 예산(9,000자) 안에서 오래된 것부터 내주고 `claimed`로 표시한다. 훅은 `[centaur:directive:<id>]` 표식과 함께 주입한다. 서브에이전트 안에서는 전달하지 않는다 |
| 전달 확인 | 트랜스크립트 | 인덱스가 훅 출력 레코드(`hook_additional_context`, `hook_blocking_error`)에서 표식을 보면 `delivered`. 2분 안에 안 보이면 다시 대기열로, 세 번 실패하면 `undelivered` |
| 승인 게이트 | `PreToolUse` (`Bash`, `PowerShell`, MCP 도구) | 규칙에 걸리면 데스크에 요청하고 결정을 기다린다 |
| 텔레메트리 | 위 전부 + `PermissionRequest`, `Notification`, `SessionEnd` | `events/`에 한 줄 |

### 게이트의 성질

- **제한만 한다.** 관제탑의 "허용"은 이 브레이크를 푸는 것이고, 그 뒤에는 Claude Code 자신의 권한 규칙이 그대로 적용된다. 거부는 호출을 막는다. 그래서 승인을 위조해도 얻는 것은 "Centaur가 없을 때와 같은 상태"뿐이다. (`gate.approveGrants: true`로 바꾸면 허용이 권한 부여가 된다. 기본값은 꺼져 있다.)
- **관제탑이 꺼져 있으면 아무것도 하지 않는다.** 감독을 시작하지 않은 사람의 세션을 멈춰 세우지 않는다.
- **관제탑은 켜져 있는데 보는 사람이 없으면** 기다리지 않고 터미널의 권한 프롬프트로 넘긴다(`ask`). "보고 있다"는 것은 UI 탭이 화면에 보이는 동안 10초마다 보내는 신호다.
- **침묵은 동의가 아니다.** 시간 안에 결정이 없으면 요청을 거두고 `ask`로 넘긴다. 훅이 죽으면 데스크가 요청을 만료시킨다.
- **규칙에 걸린 뒤의 오류는 `ask`로 끝난다.** 훅 자체가 실행되지 못하는 경우(node 없음 등)에는 Claude Code가 호출을 그대로 진행한다. 이 경우까지 막으려면 훅 설정에 `onFailure: "block"`을 준다.
- 규칙은 셸 명령을 단순 명령으로 쪼개 본다([gate.js](../src/core/gate.js)). 알려진 위험한 표기의 목록이지 샌드박스가 아니다.

## 보안

| 경계 | 방어 |
|---|---|
| 웹 페이지 (CSRF, DNS 리바인딩) | `Host`가 루프백이 아니면 거부. API는 토큰 헤더 필수(커스텀 헤더라 교차 출처는 프리플라이트에서 막힌다). 변경 요청은 `Origin`도 확인 |
| 같은 호스트의 다른 포트 | 쿠키를 쓰지 않는다(쿠키는 포트 간에 공유된다). 토큰은 출처 단위 저장소에 둔다 |
| 트랜스크립트 속 악성 문자열 (XSS) | UI는 문자열을 HTML로 넣지 않는다. 서버는 `script-src 'self'`, 스냅샷은 인라인 스크립트 해시만 허용 |
| 다른 로컬 사용자 | 상태 디렉터리 0700, 파일 0600 |
| 파일을 읽을 수 있는 프로세스 | 토큰은 디스크에 쓰지 않는다. 주소창에서도 즉시 지운다 |
| 훅 엔드포인트 (`/hook/*`) | 브라우저는 못 부른다(`Origin`이 있거나 전용 헤더가 없으면 거부). 로컬 프로세스는 부를 수 있지만 결정은 못 한다: 데스크가 이미 내주기로 한 것을 받거나, 사람에게 요청을 올릴 수만 있다 |

**범위 밖.** 당신과 같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막을 수 없다. 그런 프로세스는 Claude Code의 설정에서 훅을 지울 수도 있고, 가짜 관제탑을 띄울 수도 있고, 브라우저 저장소에서 토큰을 꺼낼 수도 있다. 여기서 하는 일은 (1) 그런 조작이 권한을 **늘리지는** 못하게 하고, (2) 정책 파일이 실행 중에 바뀌면 화면에 띄우는 것까지다. 진짜 격리는 OS 수준의 샌드박스가 해야 한다.

## 클라우드와 스냅샷

클라우드 세션의 컨테이너는 사용자의 브라우저에서 접속할 수 없다. 그래서 같은 UI를 데이터를 품은 단일 HTML로 내보낸다(`centaur snapshot`). 모듈 스크립트는 `file://`에서 서로를 불러올 수 없으므로 [번들러](../src/snapshot/bundle.js)가 UI 모듈을 하나의 일반 스크립트로 합친다. 번들러는 UI가 쓰는 import/export 형태만 이해하고, 모르는 형태를 만나면 빌드를 실패시킨다. 내보낼 때 자격 증명 패턴을 마스킹한다(최선의 노력이지 보증이 아니다).

## 자기 관찰 (P9)

- **드리프트 센서**: 파서가 모르는 레코드 종류를 세어 `/api/health`, UI, `doctor`에 올린다. 실제로 이 센서가 문서에 없던 `cost-state` 레코드를 잡아냈다.
- **`centaur doctor`**: 설정 루트, 레지스트리, 상태 디렉터리, 정책, 훅 신호, 드리프트, UI 번들을 점검한다.
- **`npm run check`**: 구문, 매니페스트 정합성(버전, 훅 이벤트 ↔ 런타임), UI 문자열(한·영 키 일치, 미정의 키), 문서 링크, 단위 테스트.
- **정책 변경 감지**: `config.json`이 실행 중에 바뀌면 사람이 확인할 때까지 브리핑에 띄운다.
