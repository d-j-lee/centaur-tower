# 아키텍처

원칙은 [CHARTER.md](CHARTER.md), 외부 사실과 근거 등급은 [GROUND-TRUTH.md](GROUND-TRUTH.md), 결정 이유는 [DECISIONS.md](DECISIONS.md).

## 한 장 요약

```mermaid
flowchart LR
  subgraph CC["Claude Code 세션들"]
    S1["세션 A"]; S2["세션 B"]; S3["세션 C + 서브에이전트"]
  end
  subgraph FS["파일시스템 (진실의 원천)"]
    T["~/.claude<br/>projects · sessions · tasks"]
    C["~/.centaur<br/>events · directives · approvals · northstar"]
  end
  subgraph TW["Centaur Tower (로컬 Node 프로세스)"]
    IDX["인덱스<br/>증분 테일링"] --> CORE["코어<br/>정규화 → 세션 → 스토리 · 상태 · 주의 · 증거"]
    CORE --> API["HTTP API + SSE"]
  end
  UI["웹 UI<br/>레이더 · 세션 덱 · 타임라인"]
  HK["훅 킷 (플러그인)"]

  CC -- "트랜스크립트 기록" --> T
  CC -- "훅 이벤트" --> HK
  HK -- "텔레메트리 · 승인 요청" --> C
  C -- "지시 · 북극성 · 승인 결정" --> HK
  HK -- "컨텍스트 주입 / 권한 결정" --> CC
  T --> IDX
  C --> IDX
  API <--> UI
  UI -- "지시 · 승인 · 북극성" --> API --> C
```

두 방향의 흐름이 있다.

- **관측(AI → 사람)**: 세션이 쓰는 파일을 읽어 압축하고, 사람의 주의가 필요한 순서로 정렬한다. Claude Code를 건드리지 않는다.
- **개입(사람 → AI)**: 사람이 관제탑에 남긴 것을 훅이 세션에 전달한다. 공식 훅 출력(`additionalContext`, `permissionDecision`, `decision: block`)만 쓴다.

두 흐름 모두 **파일**을 거친다. 관제탑과 훅은 서로를 직접 호출하지 않는다. 그래서 관제탑이 꺼져 있어도 훅은 동작하고(기록은 쌓이고 개입은 건너뛴다), 관제탑은 훅 없이도 동작한다(관측만 한다).

## 모듈

```
bin/centaur.js          CLI: tower · demo · snapshot · hook · doctor
src/core/               순수 로직. 입출력 없음. 여기만 단위 테스트로 완전히 덮는다
  normalize.js          원시 레코드 → 정규 레코드 (원시 필드명을 아는 유일한 곳)
  session.js            레코드를 접어 세션 모델을 만든다 (append-only, 요약과 줄 번호만 보관)
  story.js              턴 → 국면 → 스텝
  status.js             상태 추론 (needs_you · working · your_turn · idle, 관측/추론 구분)
  attention.js          주의 신호와 정렬
  evidence.js           검증 증거
  metrics.js · tools.js · text.js · redact.js
src/store/              입출력: 탐색, 증분 테일링, 상태 디렉터리
src/server/             HTTP, SSE, 보안
src/hooks/              훅 런타임 (Claude Code가 이벤트마다 실행)
src/snapshot/           단일 HTML 내보내기
src/demo/               가짜 세션 생성기 (데모와 테스트 공용)
web/                    빌드 없는 UI
```

의존 방향은 한쪽이다: `server → store → core`, `hooks → store(state) → core`, `web`은 API만 안다.

## 압축 계층 (P2)

| 단계 | 단위 | 경계 | 화면에 한 번에 |
|---|---|---|---|
| 함대 | 세션 | 파일 하나 | 구역당 스트립 7개, 나머지는 접음 |
| 세션 | 턴 | 사람의 프롬프트 | 최근 턴은 펼치고 이전 턴은 한 줄 |
| 턴 | 국면 | AI의 서술문, 진행 중으로 바뀐 작업, 컨텍스트 압축 | 처음 3개 + 마지막 4개, 가운데는 접음 |
| 국면 | 스텝 | 같은 종류의 도구 호출이 이어지는 구간 | 칩 한 줄 |
| 스텝 | 레코드 | 원본 한 줄 | 요청 시 디스크에서 다시 읽음 |

국면 제목은 LLM 없이 얻는다. AI가 도구를 쓰기 직전에 한 말(서술문)과 작업 목록의 진행 중 항목이 이미 "지금 무엇을 하려는지"를 말하고 있기 때문이다.

## 상태 추론 (P1, P4)

우선순위대로 평가하고, 근거가 직접 관측인지 꼬리 추론인지를 함께 낸다.

1. 응답 없는 `AskUserQuestion` / `ExitPlanMode` → **needs_you** (관측)
2. 대기 중인 승인 요청, 훅이 보고한 권한 프롬프트 → **needs_you** (관측)
3. `sessions/<pid>.json`의 살아 있는 프로세스: `waiting` → needs_you, `busy` → working, `idle` → your_turn (관측)
4. 꼬리가 열려 있음(결과 없는 도구 호출 등): 프로세스가 사라졌으면 idle/interrupted, 최근 2분 내 활동이면 working, 아니면 needs_you/maybe_blocked (추론)
5. 꼬리가 닫혀 있음: 확인했고 프로세스가 없으면 idle, 12시간이 지났으면 idle, 그 외 **your_turn**

## 개입 채널 (P3, P5, P6)

상태 디렉터리 `~/.centaur` (`CENTAUR_HOME`으로 변경):

```
tower.json                         실행 중인 관제탑: pid, port, 하트비트, 접속한 UI 수
config.json                        정책 (북극성 주기, 게이트 규칙)
events/<session>.jsonl             훅 텔레메트리 (append-only)
sessions/<session>/northstar.md    북극성
sessions/<session>/directives/pending|delivered/<id>.json
sessions/<session>/seen.json       사람이 마지막으로 본 시점
approvals/pending|decided/<id>.json
```

| 채널 | 훅 지점 | 동작 |
|---|---|---|
| 북극성 | `UserPromptSubmit`, `SessionStart(compact·resume)` | 첫 프롬프트를 북극성으로 자동 저장. N번째 프롬프트마다, 그리고 압축·재개 직후 `additionalContext`로 재주입 |
| 지시 인박스 | `UserPromptSubmit`, `PostToolUse`, `Stop` | 대기 중인 지시를 원자적 rename으로 선점한 뒤 주입. `Stop`에서는 `decision: block`으로 이어서 처리하게 한다 |
| 승인 게이트 | `PreToolUse` | 규칙에 걸린 호출을 `approvals/pending`에 쓰고 결정 파일을 기다린다. 관제탑이 꺼져 있거나 보는 사람이 없거나 시간이 지나면 `ask`로 넘겨 Claude Code의 기본 프롬프트가 뜨게 한다 |
| 텔레메트리 | 전 이벤트 | `events/`에 한 줄. 권한 프롬프트·종료 같은, 트랜스크립트만으로는 늦게 알거나 알 수 없는 상태를 준다 |

동시성은 락 없이 처리한다. 대기열 항목 하나가 파일 하나이고, 선점은 `rename` 한 번이다. 두 훅이 같은 지시를 집으려 하면 하나만 성공한다.

## 보안

로컬 도구지만 지시 인박스는 곧 **AI 세션에 글을 써넣는 통로**이므로 프롬프트 주입 경로로 취급한다.

- 기본 바인드는 `127.0.0.1`.
- 시작할 때 무작위 토큰을 만들고 `/auth?token=…` 링크로 `HttpOnly; SameSite=Strict` 쿠키를 심는다. 모든 API가 쿠키를 요구한다.
- `Host` 헤더가 루프백이 아니면 거부(DNS 리바인딩), 변경 요청은 `Origin`이 같아야 한다(CSRF).
- 내보내기(스냅샷)는 자격 증명 패턴을 마스킹한다. 최선의 노력이지 보증이 아니다.

## 클라우드와 스냅샷

클라우드 세션의 컨테이너는 사용자의 브라우저에서 접속할 수 없다. 그래서 같은 UI를 **데이터를 품은 단일 HTML**로 내보낸다(`centaur snapshot`). 서버 모드와 스냅샷 모드는 같은 UI 코드를 쓰고 데이터 계층만 다르다.

## 자기 관찰 (P9)

- **드리프트 센서**: 파서가 모르는 레코드 종류를 세어 `/api/health`와 UI에 올린다. 새 종류가 보이면 GROUND-TRUTH와 픽스처를 고치라는 신호다.
- **`centaur doctor`**: 설정 루트, 훅 설치 여부, 상태 디렉터리, 드리프트를 점검한다.
- **`npm run check`**: 구문 검사, 단위 테스트, 번들 검사, 문서 링크 검사.
