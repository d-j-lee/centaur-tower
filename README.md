# Centaur Tower

Claude Code 세션 여러 개를 사람 한 명이 관제하기 위한 로컬 관제탑과 플러그인.

세션이 디스크에 남기는 파일을 읽어 "지금 누가 나를 기다리나"부터 보여 주고, 사람이 남긴 의도와 지시를 공식 훅으로 세션에 돌려 넣는다. Node 20 이상만 있으면 설치 없이 돈다.

![브리핑 화면: 왼쪽은 세션 스트립 랙, 오른쪽은 급한 순서로 정렬된 처리 목록](docs/img/briefing.png)

## 왜

AI 세션은 빠르고 병렬로 돈다. 사람은 한 번에 네 가지쯤을 붙들 수 있고, 전환할 때마다 맥락을 잃는다. 세션을 늘릴수록 병목은 모델이 아니라 **사람의 주의**가 된다. 반대로 AI는 긴 흐름에서 처음 의도로부터 표류하고, 그럴듯한 보고와 확인된 사실을 섞는다.

Centaur Tower는 이 비대칭을 양쪽에서 메운다. 근거와 원칙은 [헌장](docs/CHARTER.md)에 있다.

| 한쪽의 약점 | 메우는 장치 |
|---|---|
| 사람은 여러 세션을 동시에 따라가지 못한다 | 세션 하나를 스트립 한 장으로. 네 구역(나를 기다림 · 작업 중 · 내 차례 · 쉬는 중)으로만 나누고, 사람이 필요한 스트립은 랙에서 빼 놓는다 |
| 사람은 긴 세션을 다 읽을 수 없다 | 턴 → 국면 → 스텝 → 원본으로 단계적으로 접는다. 국면 제목은 AI가 도구를 쓰기 직전에 한 말이다 |
| AI는 의도에서 표류한다 | 북극성을 고정하고 주기적으로, 그리고 컨텍스트 압축 직후에 세션에 다시 넣는다 |
| AI의 보고는 확인된 사실이 아닐 수 있다 | 실제로 실행된 검사와 그 종료 코드만으로 증거 상태를 낸다. `테스트 \| tail`처럼 종료 코드가 가려지면 가려졌다고 표시한다 |
| 사람은 턴이 끝나야 말할 수 있다 | 관제탑에서 남긴 지시가 턴 도중 다음 훅 지점에 세션으로 들어간다 |
| AI는 되돌릴 수 없는 일을 책임질 수 없다 | 강제 푸시, 재귀 삭제 같은 명령은 실행 전에 관제탑에서 사람이 본다 |

## 빠른 시작

```bash
git clone https://github.com/d-j-lee/centaur-tower.git
```

```bash
cd centaur-tower
```

가짜 함대로 먼저 둘러본다. 세션 아홉 개가 관제탑이 구분하는 모든 상태를 하나씩 보여 준다.

```bash
node bin/centaur.js demo --open
```

내 세션을 관제한다. `~/.claude`(또는 `CLAUDE_CONFIG_DIR`)를 읽기만 한다.

```bash
node bin/centaur.js tower --open
```

터미널에 출력된 링크로 연다. 링크에는 이번 실행에만 유효한 접근 토큰이 들어 있고, 토큰은 어디에도 저장되지 않는다.

### 세션에 개입하려면: 플러그인

관측은 플러그인 없이 된다. 북극성 재주입, 지시 전달, 승인 게이트는 훅이 필요하다.

```bash
claude plugin marketplace add d-j-lee/centaur-tower
```

```bash
claude plugin install centaur@centaur-tower
```

설치하지 않고 한 세션에서만 시험하려면 다음과 같이 띄운다.

```bash
claude --plugin-dir /path/to/centaur-tower
```

훅은 `node`를 실행하므로 Node 20 이상이 `PATH`에 있어야 한다. 관제탑이 꺼져 있으면 훅은 기록만 하고 세션에는 아무 영향도 주지 않는다.

### 로컬 서버에 닿을 수 없는 곳에서: 스냅샷

클라우드 컨테이너에서 도는 세션은 브라우저로 접속할 수 없다. 같은 화면을 파일 하나로 내보낸다.

```bash
node bin/centaur.js snapshot --out tower.html
```

읽기 전용이고, 네트워크 없이 열리며, 자격 증명처럼 보이는 문자열은 가려서 내보낸다.

## 화면 읽는 법

스트립 한 장이 세션 하나다. 항목의 위치는 항상 같다.

```
┌──┬──────────────┬──────────────────────────────────────────┬─────────┐
│ !│ shop-api     │ 결제 모듈을 리팩터링하고 부분 환불 API를…     │    7분  │
│  │ refund-api   │ 질문  부분 환불 금액을 서버에서 원장 기준으…   │ ▮▯▯▯▯   │
└──┴──────────────┴──────────────────────────────────────────┴─────────┘
 상태  프로젝트       사람이 처음 요청한 것                         이 상태로 있은 시간
       세션 이름      지금 필요한 것 / 하고 있는 일                  컨텍스트 사용량
```

- **왼쪽으로 빠져나온 스트립**은 사람을 기다린다: 답 없는 질문, 승인 대기, 권한 프롬프트.
- **내 차례**는 턴이 끝나 보고가 올라온 세션이다. 점은 아직 확인하지 않았다는 표시, △는 마지막 검사 뒤에 파일이 바뀌었다는 표시다.
- 스트립을 열면 **북극성 바로 아래에 AI의 보고**가 놓인다. 검토는 이 둘을 비교하는 일이기 때문이다. 보고 옆의 "검증" 꼬리표는 실제로 돌아간 검사에서만 나온다.
- 상태 줄의 **관측/추론** 꼬리표는 그 상태를 직접 확인했는지(세션 레지스트리, 훅, 대기 중인 질문), 트랜스크립트 끝과 경과 시간으로 추정했는지를 말한다.

![세션 덱: 북극성, AI의 보고와 검증 상태, 접힌 스토리](docs/img/deck.png)

![긴 세션의 스토리: 국면별 도구 호출 묶음과 컨텍스트 압축 지점 (어두운 테마)](docs/img/story-dark.png)

키보드: `j`/`k` 세션 이동, `/` 검색, `t` 타임라인, `Esc` 브리핑.

## 개입

| 기능 | 동작 | 알아 둘 것 |
|---|---|---|
| **북극성** | 세션의 첫 요청이 기본값이다. 덱에서 직접 고쳐 고정할 수 있다. 다섯 번째 프롬프트마다, 그리고 압축·재개 직후에 세션에 다시 들어간다 | 주기는 `northStar.everyPrompts` |
| **지시** | 덱에서 쓰면 도구 호출 묶음 직후, 턴 종료 시, 또는 다음 프롬프트와 함께 전달된다. "전달됨"은 트랜스크립트에서 실제로 확인된 뒤에만 표시된다 | 턴이 끝난 세션에는 훅이 돌지 않는다. 그때는 다음 프롬프트까지 기다리며, 화면이 재개 명령을 보여 준다 |
| **승인 게이트** | 강제 푸시, 변경 폐기, 재귀 삭제, PR 병합, 패키지 공개, 인프라 삭제, 데이터 삭제 명령은 관제탑에 전체 명령이 뜨고 결정을 기다린다 | **막을 수만 있다.** 허용해도 Claude Code 자신의 권한 규칙은 그대로 적용된다. 탭이 화면에 보이지 않거나 2분 안에 답이 없으면 터미널의 권한 프롬프트로 넘어간다. 관제탑이 꺼져 있으면 게이트는 아무것도 하지 않는다 |

정책은 `~/.centaur/config.json`에 둔다. 없으면 기본값이다.

```json
{
  "northStar": { "everyPrompts": 5, "onCompact": true, "onResume": true },
  "directives": { "midTurn": true, "onStop": true },
  "gate": {
    "enabled": true,
    "timeoutSec": 120,
    "whenUnwatched": "ask",
    "approveGrants": false,
    "disable": [],
    "extraRules": [{ "id": "prod-deploy", "tool": "Bash", "pattern": "deploy\\.sh\\s+prod", "why": "운영 배포" }]
  }
}
```

플러그인에는 세션 쪽 습관을 위한 스킬 둘과 에이전트 하나가 들어 있다.

- `working-legibly` — 관제탑에서 읽히게 일하는 법: 도구를 쓰기 전에 한 문장, 정직한 작업 목록, 가려지지 않은 검사, 사람의 결정은 질문 도구로.
- `handoff` — 다음 세션이나 사람이 이 대화 없이도 이어받을 수 있는 인계서.
- `verifier` — 산출물을 넘겨받아 틀린 곳을 찾는 독립 검증 에이전트.

## 보안

로컬 도구지만 지시 기능은 곧 AI 세션에 글을 써넣는 통로다. 그렇게 다룬다.

- 서버는 `127.0.0.1`에만 열린다. `Host`가 루프백이 아니면 거부한다.
- API는 접근 토큰 헤더를 요구한다. 토큰은 관제탑 프로세스의 메모리와 브라우저의 출처 단위 저장소에만 있고, 쿠키나 디스크에는 없다.
- 지시·북극성·승인 결정은 관제탑 메모리가 원본이다. 훅은 파일이 아니라 관제탑에 묻는다.
- 화면은 트랜스크립트 내용을 HTML로 해석하지 않는다. 서버와 스냅샷 모두 CSP로 외부 스크립트를 막는다.

**막지 못하는 것.** 당신과 같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스. 그런 프로세스는 Claude Code 설정에서 훅을 지울 수도 있다. 그래서 설계 목표는 그런 조작이 권한을 **늘리지는** 못하게 하는 것까지다. 자세한 경계는 [아키텍처 문서의 보안 절](docs/ARCHITECTURE.md#보안)에 있다.

## 검증

| 층 | 범위 |
|---|---|
| 단위 테스트 | 코어 로직, 저장소, 서버 보안, 훅 런타임, 번들러, 스냅샷 (`npm test`) |
| E2E | 실제 서버와 Chromium으로 화면, 승인·지시 흐름, 실시간 갱신, `file://` 스냅샷 (`npm run e2e`) |
| 실측 | 실제 `claude -p` 세션에 플러그인을 붙여 턴 도중 지시 전달, 턴 종료 시 전달, 게이트 거부, 무관제 시 동작을 확인 |
| 적대적 검증 | 맥락을 공유하지 않은 에이전트가 설계와 구현의 결함을 찾고, 그 결과로 개입 채널을 다시 설계 |

무엇을 확인했고 무엇을 확인하지 못했는지는 [검증 기록](docs/VERIFICATION.md)에 있다. 요약하면 **Windows에서는 CI가 도는 범위까지만**, 대화형 전용 훅 경로와 컨텍스트 압축 경로는 문서 기준으로만 안다.

## 명령

```
centaur tower [--port 7373] [--root <dir>]… [--home <dir>] [--days 30] [--open]
centaur demo [--port 7373] [--open]
centaur snapshot [--out file.html] [--session <id>] [--demo] [--no-redact] [--redact-emails]
centaur doctor [--json]
centaur hook <Event>        Claude Code가 호출한다
```

`node bin/centaur.js <명령>`으로 실행한다. `doctor`는 설치 상태와 함께 **포맷 드리프트**를 알려 준다: Claude Code의 트랜스크립트 포맷은 공식적으로 불안정하고, 파서가 모르는 레코드를 만나면 버리지 않고 세어서 보고한다.

## 문서

| 문서 | 내용 |
|---|---|
| [CHARTER](docs/CHARTER.md) | 사람과 AI의 비대칭, 거기서 나온 원칙 아홉 개 |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | 모듈, 상태 추론, 개입 채널, 보안 경계 |
| [GROUND-TRUTH](docs/GROUND-TRUTH.md) | Claude Code가 디스크와 훅으로 남기는 것, 근거 등급과 함께 |
| [DECISIONS](docs/DECISIONS.md) | 설계 결정과 버린 대안 |
| [VERIFICATION](docs/VERIFICATION.md) | 검증한 것과 못 한 것 |
| [SEEDS](docs/SEEDS.md) | 아직 만들지 않은 것들 |

## In English

Centaur Tower is a local control tower for supervising many Claude Code sessions at once. It reads the files Claude Code already writes (transcripts, the session registry, task lists) and shows each session as one strip, sorted by what it needs from you. With the bundled plugin it also works in the other direction: a pinned goal is re-injected so long sessions do not drift, a directive typed in the tower reaches a session mid-turn, and hard-to-undo commands wait for a human decision. It has no runtime dependencies and no build step; `node bin/centaur.js demo --open` shows a generated fleet. The interface is available in Korean and English.

## 라이선스

MIT. 벤더링한 Preact·htm·B612의 라이선스는 [web/vendor/README.md](web/vendor/README.md)에 있다.
