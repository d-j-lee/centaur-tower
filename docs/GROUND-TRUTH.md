# Ground truth — Claude Code가 남기는 것

Centaur Tower가 의존하는 외부 사실과 그 근거 등급. 코드가 이 문서와 어긋나면 **실측이 우선**이고, 이 문서를 고친다.

| 등급 | 뜻 |
|---|---|
| **실측** | 직접 열어 보거나 돌려 본 것. 본 버전을 붙인다: `332` = Claude Code 2.1.332. 본 버전은 `332`–`337`, `346`, `347`, `353`, `355`, `356`, `357`, `358`이고, 범위로 쓴 것(`334–357`)은 그 가운데 그 사이에 드는 것이다. 버전마다 무엇을 봤는지는 아래 표에 있다 |
| **문서** | 공식 문서(code.claude.com/docs)에 그렇게 적혀 있음. 돌려 보지는 않음 |
| **기억** | 과거 버전에서 알려진 형태. 재현하지 못함 → 파서는 "있으면 처리"만 한다 |
| **추론** | 본 적은 없고, 실측한 이웃 형태에서 미루어 코드가 그렇게 처리하는 형태 → 파서는 "있으면 처리"만 한다 |
| **코드** | Claude Code 실행 파일의 코드나 문자열을 읽어 안 것. 본 버전을 붙인다(`코드 334`). 돌려 보지는 않음. 쓰는 곳은 §5와 §8이다 |
| **재지 못함** | 재 보려 했지만 답을 얻지 못한 것. 그 칸에 무엇을 시도했는지 적는다 |

| 버전 | 잰 날 | 본 것 |
|---|---|---|
| 2.1.332 | 2026-11-30 | 서브에이전트·워크플로·백그라운드 에이전트·원격 알림이 있는 대화형 클라우드 세션 1개와 `claude -p` 세션 4개를 값까지 열어 봤다. 훅은 `claude -p --plugin-dir`로 돌렸다 |
| 2.1.333 | 2026-12-01 | 워크플로 서브에이전트가 딸린 클라우드 세션 1개의 레코드 종류와 키, 디렉터리 배치. 값은 `origin`, `turnOrigin`, `promptSource`, `mode`, `Workflow` 결과의 `taskId`·`runId`, 작업 알림의 `<task-id>`·`<status>`, 그리고 `mode`·`last-prompt`·`cost-state`가 놓인 자리만 봤다. `claude -p --plugin-dir` 다섯 번(게이트 거부, 보는 사람 없는 게이트, 턴 도중 지시, `Stop`으로 넘긴 지시, 쉬는 세션에 남긴 지시)의 훅 텔레메트리, 레코드 종류와 키, Centaur의 문구가 남은 레코드, 도구 결과 본문의 앞부분, 모델의 최종 답 |
| 2.1.334 | 2026-12-02 | `claude -p --plugin-dir` 여덟 번(2.1.333의 다섯 가지에 더해 사람이 75초 뒤에 거부한 게이트, `gate.timeoutSec`이 끝난 게이트, 게이트에 걸린 명령을 실행한 서브에이전트)과 `-p`의 `/compact` 한 번. 훅 입력의 키, `CLAUDE_ENV_FILE`을 쓰는 다른 `SessionStart` 훅이 있을 때와 없을 때 Bash와 훅이 보는 `TMPDIR`, `Agent` 서브에이전트의 메타와 세션 폴더, 레지스트리의 키, `claude plugin validate`, 이 저장소를 지은 클라우드 세션 하나의 자동 압축 경계. 같은 클라우드 세션의 폴더에서 워크플로 실행 9개의 실행 기록(`workflows/<run>.json`)과 일지, 백그라운드 작업의 출력 파일 |
| 2.1.334·2.1.335 | 2026-12-03 | 같은 클라우드 세션의 트랜스크립트(3,449줄, 335는 마지막 70줄): 백그라운드 `Bash` 호출 11개, `Monitor` 호출 3개, `TaskStop` 호출 5개, 대기열에 들어온 알림 120개(백그라운드 명령 69, `Monitor` 25, 워크플로 7, 에이전트 2, 원격 알림 16, 컨테이너 재시작 1), 컨테이너 재시작 3번이 남긴 레코드, 프롬프트의 `permissionMode`, Stop 훅이 이어 간 턴 4번이 남긴 레코드, 335의 `Workflow` `resumeFromRunId` 1번, 대기열 `enqueue` 155개의 출처. 그리고 같은 트랜스크립트가 3,585줄로 자란 뒤 독립 검증자가 떠 둔 세션 폴더의 사본에서, 3,449줄 너머에 있는 335의 컨테이너 재시작 1번이 남긴 레코드 |
| 2.1.336 | 2026-12-04 | 측정 컨테이너의 트랜스크립트 전체(메인, 서브에이전트, 검사용 작업 폴더의 세션)에서 `toolDenialKind`를 단 도구 결과 레코드 36개(334·335·336, 모두 `entrypoint: "remote"`): 종류, `toolUseResult`, `permissionDecision`의 값 |
| 2.1.337 | 2026-12-05 | `claude -p --plugin-dir` 일곱 번(턴 도중 지시, 백그라운드 작업의 알림이 연 턴의 지시, 턴 끝 지시, 연쇄에 걸린 지시가 다음 사람 턴에 가는 것, 질문으로 끝난 턴의 보류와 보내기 허용, 관제탑에서 거부한 게이트, 관제탑에서 허용했지만 권한이 없어 거절된 호출)과 보좌 세션 한 번. 측정 컨테이너의 트랜스크립트에서 `api-request-route`와 `pr-link`의 키와 값. 그 뒤 `test/measure/live-claude.mjs`(D60)로 실측 시나리오의 열세 단계(실행의 수와 시각은 [VERIFICATION](VERIFICATION.md#실측-시나리오)): 위의 것에 더해 쉬는 세션의 지시, 보는 사람이 없는 게이트, 결정 없이 시간이 다 된 게이트, 76초 뒤에 거부한 게이트, `gate.approveGrants`를 켠 허용, 서브에이전트가 실행한 명령. 훅이 남긴 텔레메트리에서 단계마다 발화한 이벤트, `--resume`으로 이어 간 실행이 보고한 비용과 토큰 |
| 2.1.347 | 2026-12-15 | 실제 Windows 11 데스크톱(첫 파일럿 PC, Node 22.17.0). README의 길대로 마켓플레이스에서 사용자 범위로 설치한 0.5.1로 `claude -p` 여덟 번: 훅의 발화, 폴더 설정으로 빼기, 보는 사람 없는 게이트를 권한 모드 `default` · `auto`, 사용자 설정이 있을 때 · 없을 때 · ask 규칙 하나만 줬을 때로, 관제탑이 없을 때의 훅 시간. 그 PC의 최근 세션 420–430개를 `centaur doctor`로 읽었다 |
| 2.1.334–2.1.357 | 2026-12-23 | 측정 컨테이너의 트랜스크립트 전체(`.jsonl` 파일 약 1,500개, 메인과 서브에이전트. 334–337, 346, 347, 353, 355–357이 적었다)에서 레코드의 수와 키, 값의 형, 본문의 첫머리만 셌다: 서브에이전트가 받은 도구 결과, 돌지 않고 돌아온 호출, 서브에이전트가 넘긴 결과, 백그라운드 명령과 그 끝의 알림, 셸 결과의 키, GitHub MCP의 PR 호출. 그리고 2.1.357의 `Bash` 도구에 명령을 하나씩 주어, 종료 코드 1을 오류로 적지 않는 명령을 가렸다 |
| 2.1.358 | 2026-12-24 | 측정 컨테이너에서 `authMethod`가 `oauth_token`인 로그인의 `claude auth status`(모델을 부르지 않는다) 한 번: 종료 코드와 JSON의 키와 형. 값은 적지 않았다. 그 실행 파일의 문자열에서는 자격 · 제공자 · mTLS 변수의 이름과 그 이름이 든 메시지를 찾았다(2026-12-24와 26일. 돌린 것이 아니므로 등급은 **코드 358**, §8) |

2.1.347의 Windows 행 말고는 모두 [VERIFICATION](VERIFICATION.md)이 정의한 측정 컨테이너(Linux 클라우드 컨테이너)에서 쟀다. 항목에 판 번호가 붙지 않은 판에서는 그 항목을 다시 보지 않았다. 포맷 드리프트를 마지막으로 본 것은 2026-12-15에 첫 파일럿 PC(2.1.347)의 세션을 `centaur doctor`로 읽은 때이고, 모르는 종류가 여덟이었다(레코드 수: `api-request` 38,667, `api-request-blob` 33,295, `permission-mode` 26,834, `session-owner` 25,819, `file-history-delta` 3,846, `api-request-shape` 865, `continued-in` 7, `agent-setting` 3. 키와 값은 아직 열어 보지 않았다, [SEEDS](SEEDS.md) S78). 2026-12-05의 2.1.337에서 본 `api-request-route`는 보조 레코드로 읽는다(§2). 2.1.334의 `claude -p`는 측정 컨테이너의 환경 변수(`CLAUDE_CODE_REMOTE` 등)를 물려받아 레지스트리에 `kind: interactive`, `entrypoint: remote`로 올랐고, 사용자 수준의 다른 훅과 플러그인이 함께 돌았다. 2.1.337의 `claude -p`는 `--setting-sources local --tools Bash --strict-mcp-config --disable-slash-commands`로 사용자 수준의 설정을 싣지 않게 돌렸다. 그 트랜스크립트의 `entrypoint`는 `remote`였고, 레지스트리 항목은 보지 않았다. 깨끗한 사용자 환경의 `claude -p`는 재지 못했다. 2.1.347의 Windows 실행은 다른 훅과 권한 규칙이 많은 실제 사용자 설정 위에서 돌았고, 그 설정을 뺀 실행은 위 행에 적었다. macOS의 Claude Code는 재지 못했다. Centaur 자신을 Windows에서 확인한 범위는 [VERIFICATION](VERIFICATION.md)에 있다.

멈춤·답하기·깨우기·터미널 열기가 기대는 사실(§3의 `Interrupt`, `Notification`의 MCP 입력과 사용 한도 유형, `continue: false`, 답의 모양, `asyncRewake`, §4의 깨움, §7의 딥 링크)은 모두 2026-12-12에 읽은 문서(문서 판 2.1.346)의 것이고(hooks.md, deep-links.md, interactive-mode.md의 사용 한도 절은 2026-12-14에 다시 읽었고, §7의 이어 간 세션의 권한 모드는 그날 sessions.md에서 읽었다) 돌려 보지 않았다. 0.5.3이 기대는 사실(§3의 백그라운드 훅, 통과하는 `PreToolUse`의 `additionalContext`, `PreCompact`의 stdout, `SessionStart`의 원천, 훅의 `if`, 측정 도구가 읽는 디버그 로그와 `--settings`, §5의 `refreshInterval`)은 2026-12-19에 저장한 문서(hooks.md, hooks-guide.md, permissions.md, settings.md, changelog, statusline.md)에서 읽었고 돌려 보지 않았다. 오토파일럿의 칸과 자식 환경이 기대는 사실 가운데 §8의 자격의 차례, `ANTHROPIC_CUSTOM_HEADERS`, `claude auth status`의 문서 필드는 2026-12-19에 저장한 문서(문서 판 2.1.353: authentication.md, env-vars.md, cli-reference.md)에서 읽었고 돌려 보지 않았다. 그 차례에 없는 자격 · 제공자 변수와 mTLS 변수는 2026-12-24에 읽은 문서(문서 판 2.1.357)와 2.1.358 실행 파일의 문자열에서 읽었고, `claude auth status`의 키와 형은 같은 날 2.1.358에서 한 로그인으로 돌려 보았다. 아직 재지 않은 것과 그것을 잴 실측 단계는 §3의 [아직 재지 않은 것](#아직-재지-않은-것)에 모았고, 딥 링크의 것은 §7의 마지막 줄에 있다.

## 1. 온디스크 레이아웃

설정 루트는 `CLAUDE_CONFIG_DIR`, 없으면 `~/.claude` (문서). 아래에서 세션 폴더는 `projects/<encoded-cwd>/<session-id>/`다.

| 경로 | 내용 | 등급 |
|---|---|---|
| `projects/<encoded-cwd>/<session-id>.jsonl` | 메인 트랜스크립트. 한 줄 = 레코드 하나 | 실측 332·333 |
| 같은 폴더의 `<session-id>.orphaned-<timestamp>-<suffix>.jsonl`, `<session-id>.jsonl.superseded-<timestamp>` | Claude Code가 덮어쓰거나 지우지 않고 치워 둔 이전 트랜스크립트. 세션 선택기에 나오지 않는다 | 문서 (본 적 없음) |
| 세션 폴더의 `subagents/agent-<id>.jsonl` + `agent-<id>.meta.json` | `Agent` 호출로 띄운 서브에이전트의 트랜스크립트(메인과 같은 포맷)와 메타. 334에서는 옆에 `agent-<id>.prefix.json`도 있었다(읽지 않는다) | 실측 332·334, 문서 |
| 세션 폴더의 `subagents/workflows/<run>/agent-<id>.jsonl` + `agent-<id>.meta.json` | 워크플로 실행 하나의 서브에이전트들. `<run>`은 `wf_…`이고 그 실행을 띄운 `Workflow` 호출 결과의 `runId`와 같다 | 실측 332·333 |
| 같은 `<run>` 폴더의 `journal.jsonl` | 실행 일지. 실행이 도는 동안 덧붙여진다. `launched`, `started`(`key`, `agentId`, `label`, `phase`), `result`(`key`, `agentId`, `result`(그 에이전트의 구조화된 답), `toolsUsed`, `remoteControlDeviceReport`, `sessionId`), `failed`(332) 레코드가 있고 실행이 끝났다는 레코드는 없다. 실행 9개에서 `launched` 9, `started` 49, `result` 44, `failed` 0이었다. 시각은 없다. 읽는다(`src/store/jobs.js`) | 파일은 실측 332·333·334, 내용은 실측 332·334 |
| 같은 `<run>` 폴더의 `agent-<id>.prefix.json` | 읽지 않는다 | 실측 332·333 |
| 세션 폴더의 `workflows/<run>.json` | 실행 기록. **실행이 끝날 때만** 쓰인다(도는 중인 실행에는 없었다). `runId`, `taskId`, `workflowName`, `summary`, `status`(`completed`, `killed`), `startTime`, `durationMs`, `agentCount`, `totalTokens`, `totalToolCalls`, `error`(멈춘 실행은 `Error: Workflow aborted…`), `result`(멈춘 실행은 `null`), `phases[{title, detail}]`, `workflowProgress[]`. 뒤의 것은 `{type: "workflow_phase", index, title}`와 `{type: "workflow_agent", index, label, phaseIndex, phaseTitle, agentId, model, state, startedAt, queuedAt, attempt, lastToolName, lastToolSummary, promptPreview, lastProgressAt, tokens, toolCalls, durationMs, resultPreview}`다. 에이전트의 `state`는 `start`(대기만 하고 시작하지 않음, `agentId` 없음), `progress`, `done`을 봤다. 멈춘 실행은 에이전트를 `progress`나 `start`로 남긴다. `tokens`는 그 에이전트의 마지막 응답의 `input + cache_read + cache_creation`(지금의 컨텍스트)과 같았다(6개 중 6개). 26–186 KB. 읽는다(`src/store/jobs.js`) | 실측 334 |
| 세션 폴더의 `workflows/scripts/<name>-<run>.js` | 워크플로 스크립트. 나중의 `Workflow` 호출이 `scriptPath`로 앞의 파일을 다시 쓰면 파일 이름에 다른 실행의 id가 남는다. 읽지 않는다 | 실측 332·334 |
| 컨테이너가 다시 시작된 뒤의 실행 | 실행 기록도 일지 폴더도 남기지 않을 수 있다(실행 2개). 재시작 알림에는 `<task-id>`가 없고, 끊긴 작업의 id는 요약 문장 안에만 있다(§2) | 실측 334 |
| `<tmp>/claude-<uid>/<encoded-cwd>/<session-id>/tasks/<task-id>.output` | 백그라운드 작업의 출력. `Bash`는 출력 그대로에 끝에 `[exited with code N]`이나 `[killed]`가 붙는다. 에이전트는 그 트랜스크립트로 가는 심볼릭 링크, 워크플로는 끝날 때 쓰이는 실행 기록 JSON(도는 중과 멈춘 실행은 0바이트)이다. 경로는 `Bash` 결과의 `backgroundOutputPath`와 알림의 `<output-file>`이 말한다 | 실측 334 |
| 세션 폴더의 `tool-results/<id>.txt` | 큰 도구 출력을 옮겨 둔 파일. 읽지 않는다. `<id>`는 332에서 `tool_use_id`였고, 333에서는 그렇지 않은 짧은 id도 봤다 | 실측 332·333 |
| `sessions/<pid>.json` | 실행 중 세션 레지스트리 (아래) | 실측 332·333 |
| `tasks/<session-id>/<n>.json` | 작업 목록 항목: `id`, `subject`, `description`, `activeForm`, `status`, `blocks`, `blockedBy` | 실측 332 |
| `plugins/cache/<marketplace>/<plugin>/<version>/` | 마켓플레이스로 설치한 플러그인의 사본. 경로에 판이 들어 있어 판이 바뀌면 경로도 바뀐다. 갱신하거나 지우면 Claude Code가 이전 판의 디렉터리에 `.orphaned_at` 표시를 쓰고 14일 뒤에 지운다. 그 정리는 `installed_plugins.json`에 설치가 하나라도 남아 있을 때만 돈다. 그동안 그 경로를 적어 둔 설정(상태 줄 명령 같은 것)은 이전 판의 코드를 말없이 부르고, 지운 뒤에는 없는 파일을 부른다. `plugins`의 뿌리는 `~/.claude/plugins`이고 `CLAUDE_CODE_PLUGIN_CACHE_DIR`가 옮긴다. 관제탑은 여기서 아무것도 읽지 않는다. doctor는 상태 줄 명령이 부르는 파일이 있는지와 그 판 디렉터리에 `.orphaned_at`이 있는지를 `stat`으로 보고(표시의 내용은 읽지 않는다), 상태 줄 명령이 그 판 디렉터리의 `bin/centaur.js`를 부르면 Status line version 점검에서 그 디렉터리의 `package.json`을 일반 파일일 때 읽어 판을 doctor 자신의 것과 견주고, Hook modules 점검(D104)에서는 `centaur-tower/centaur/` 아래의 판 디렉터리를 나열해 훅이 도는 사본을 고르고, 그 사본의 `package.json`에서 판을 읽고, 훅이 쓰는 곳에서 불러오는 모듈을 `import()`로 불러 doctor의 프로세스에서 실행한다([ARCHITECTURE의 자기 관찰](ARCHITECTURE.md#자기-관찰-p9)) | 문서(code.claude.com plugins/loading, 2026-12-05에 읽음). Windows에서는 `%USERPROFILE%\.claude\plugins\cache\<marketplace>\<plugin>\<version>\`였다(실측 347). `.orphaned_at`과 14일 뒤의 정리는 재지 않았다 |
| `<encoded-cwd>` 규칙 | 절대 경로의 영숫자 아닌 문자를 모두 `-`로 바꾼다. 200자를 넘으면 200자로 자르고 전체 경로의 해시를 붙인다. `CLAUDE_CONFIG_DIR`과 함께 `CLAUDE_CODE_PROJECT_DIR_NAME`을 주면 그 이름을 쓴다 | 문서. `/home/user` → `-home-user`(332), `/home/user/centaur-tower` → `-home-user-centaur-tower`(333)는 실측 |
| 보존 | `cleanupPeriodDays`(기본 30일)가 지난 트랜스크립트와 `subagents/`, `tool-results/`, `tasks/`를 지운다. `sessions/`는 이 정리의 대상이 아니다 | 문서 |

### 레지스트리 (`sessions/<pid>.json`)

문서는 이 폴더를 동시 실행과 크래시를 알아내려고 세션마다 두는 작은 파일이라고만 하고 내용은 적지 않는다. 아래의 문서 등급 값은 `claude agents --json` 출력 설명에서 같은 이름의 필드를 빌려 온 것이다.

| 필드 | 관측 | 등급 |
|---|---|---|
| `pid`, `sessionId`, `cwd`, `version`, `kind`, `entrypoint` | 대화형·헤드리스 세션 모두 | 실측 332 (`pid`, `sessionId`는 333도) |
| `startedAt` | 프로세스가 시작한 시각(Unix ms). `/proc`가 말하는 시작보다 1.1초 늦고 첫 트랜스크립트 레코드보다 39초 일렀으며, 상태가 바뀌어도 그대로였다 | 실측 332 |
| `status` | `busy`, `idle`을 봤다. `waiting`과 그때의 `waitingFor`(`permission prompt`, `input needed`, `sandbox request`, `worker request`, `dialog open`)는 문서 | 실측 332 (`busy`는 333도) / 문서 |
| `statusUpdatedAt`, `updatedAt` | `statusUpdatedAt`은 상태가 바뀔 때 움직였다 | 실측 332 |
| `procStart` | `/proc/<pid>/stat`의 22번째 필드(프로세스 시작 시각)와 같다 → pid 재사용을 가린다 | 실측 332·333 (333은 관제탑이 이 대조를 거쳐 `claude -p` 세션을 관측으로 읽은 것) |
| `pidDomain` | `linux:<해시>:pid:[<ns>]`. 끝부분이 `readlink /proc/self/ns/pid`와 같다. 가운데 해시를 어떻게 만드는지는 모른다 | 실측 332 |
| `name`, `nameSource` | `nameSource: "derived"`인 이름(`user-1a` 등)은 작업 디렉터리 이름에 두 글자를 붙인 기본 표시 이름이다. 그런 이름은 읽지 않는다 | 실측 332, 문서 |
| `peerProtocol`, `peerFeatures`, `nameSince`, `messagingSocketPath` | 있다. 읽지 않는다 | 실측 332·334 |
| 옆의 `<pid>.<hash>.key` 파일 | 항목마다 하나 있다. 읽지 않는다 | 실측 334 |
| `asksForConvertedSkills` | 334에서 새로 생겼다. 읽지 않는다 | 실측 334 |
| 갱신 | 상태가 바뀔 때만 쓴다. 하트비트가 아니다(40분간 busy인 동안 mtime 불변). Esc로 끊긴 턴 뒤에 다시 쓰는지는 재지 않았다 | 실측 332 |
| 수명 | 세션이 끝나면 지워지고, 크래시로 남은 파일은 다음 실행 때 치워진다 | 문서. `claude -p`가 끝난 뒤 사라진 것은 실측 332·333 |

관제탑은 살아 있는 항목의 `version`을 그 세션이 지금 도는 Claude Code의 판으로 읽는다(없으면 트랜스크립트의 마지막 `version`). 깨우기의 판 문턱(§3의 대기자 줄)은 이 판에 견준다. `cwd`는 사용 한도 뒤 스스로 이어 가는 설정(§3 문서의 `autoContinueAtUsageLimit`)의 프로젝트·로컬 파일을 찾는 폴더로 쓴다. 이 `cwd`가 프로세스가 시작한 폴더인지, 세션 안의 Bash `cd`를 따라가는지는 재지 않았다. Claude Code가 `cd` 뒤에도 시작한 폴더의 프로젝트 설정을 읽는다는 것은 문서에서 읽은 것이고 재지 않았다.

### 서브에이전트 메타 (`agent-<id>.meta.json`)

| 키 | 관측 | 등급 |
|---|---|---|
| `agentType`, `description`, `model`, `spawnDepth` | 서브에이전트마다 있다. 워크플로 서브에이전트는 `agentType: "workflow-subagent"`이고 `description`이 그 에이전트의 라벨이다 | 키는 실측 332·333, 값은 실측 332 |
| `toolUseId` | `Agent`로 띄운 서브에이전트에만 있고 워크플로 서브에이전트에는 없다. 부모 트랜스크립트의 `Agent` 호출 id와 같다(334에서 맞대 봤다) | 실측 332·334 (워크플로 쪽에 없는 것은 333도) |
| `worktreePath`, `spawnedWithWorktree` | 자기 체크아웃을 받은 워크플로 서브에이전트에만 있다. `worktreePath`는 `<프로젝트>/.claude/worktrees/<run>-<n>`이고 옆에 `spawnedWithWorktree: true`가 있다. 그 서브에이전트의 레코드는 모두 이 경로를 `cwd`로 갖는다. 받지 않은 서브에이전트에는 두 키가 없고 레코드의 `cwd`는 세션의 것이다 | 실측 332 (키는 333도) |
| `workflowPhase`, `inWorkflowRun` | 워크플로 서브에이전트. `workflowPhase`는 그 에이전트가 속한 단계의 제목(`"Explore"`, `"Design"` 같은 것)이다. `workflowPhase`를 읽는다 | 실측 332·333·334 |
| `isBuiltIn`, `requestShape`, `requestNonInteractive`, `modelNotNamed`, `pickedEffortModel` | 워크플로 서브에이전트(332·333)와 `Agent` 서브에이전트(334). `Agent` 서브에이전트의 `requestShape`는 `foreground`였다. 읽지 않는다 | 실측 332·333·334 |
| `finished` | `Agent` 서브에이전트. 끝난 뒤 `true`였다. 읽지 않는다 | 실측 334 |

서브에이전트가 다시 서브에이전트를 띄웠을 때(`spawnDepth` 2 이상) 그 트랜스크립트가 어디 놓이고 부모와 어떻게 이어지는지는 재지 못했다.

**트랜스크립트 포맷은 공식적으로 불안정하다**(문서: "The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release"). 그래서 파서는 모르는 레코드를 버리지 않고 세어서 드리프트 센서로 노출한다. 세는 것은 메인 트랜스크립트에서 최상위 `type`을 모르는 레코드뿐이다. 새 `attachment.type`이나 `system.subtype`은 센서에 나오지 않는다. 포맷이 달라 보일 때 고치는 순서는 [CLAUDE.md](../CLAUDE.md)에 있다.

## 2. 트랜스크립트 레코드

| `type` | 무엇 | 등급 |
|---|---|---|
| `user` | 프롬프트, 도구 결과, 주입된 메시지, 사람이 시작하지 않은 턴의 첫 레코드 | 실측 332·333 |
| `assistant` | 모델 응답의 콘텐츠 블록 하나 | 실측 332·333 |
| `attachment` | 턴에 붙는 부가 기록. `attachment.type`으로 나뉜다 | 실측 332·333 |
| `system` | `subtype`으로 나뉜다 | 실측 332·333 |
| `queue-operation` | 프롬프트 대기열의 출입. 백그라운드 작업의 완료 알림이 여기로 들어온다 | 실측 332·333 |
| `mode` | `{type:"mode", mode, sessionId}`, 이 세 키뿐이다 | 실측 332·333 |
| `cost-state` | 프로세스가 끝날 때 쓰는 비용 기록 | 실측 332·333 |
| `last-prompt`, `tools-used`, `atis-latch` | 보조 레코드. 종류만 센다 | 실측 332·333 |
| `api-request-route` | `{type, provider, credential, sessionId}`, 이 네 키뿐이다. 보조 레코드. 종류만 센다 | 실측 337 |
| `pr-link` | `{type, prNumber, prRepository, prUrl, sessionId, timestamp}`. 측정 컨테이너의 1,468개에서 `prNumber`는 모두 숫자였다. 관제탑은 `prNumber`·`prRepository`·`prUrl`을 읽어 세션이 이어진 PR로 둔다(저장소와 번호가 같은 것은 처음 본 하나) | 실측 335·336·337 (키와 `prNumber`의 형) |
| `custom-title`(`customTitle`), `ai-title`(`aiTitle`), `summary`(`summary`), `file-history-snapshot`, `progress`, `tag`, `agent-name` | 파서가 이름을 알지만 본 적은 없다. 괄호 안은 제목으로 읽는 필드 | 기억 |

`user`, `assistant`, `attachment`, `system` 레코드에는 `uuid`, `parentUuid`, `timestamp`, `sessionId`, `cwd`, `gitBranch`, `version`, `entrypoint`, `isSidechain`, `userType`이 있다(실측 332·333). `mode`, `last-prompt`, `tools-used`, `atis-latch`에는 `type`, `sessionId`와 저마다의 키(차례로 `mode` / `leafUuid`, 때로 `lastPrompt` / `tools` / `atis`)뿐이고 `timestamp`, `uuid`, `cwd`가 없다(실측 332·333). `queue-operation`에는 `timestamp`가 있고 `uuid`, `cwd`는 없다(실측 333).

- **작업 디렉터리는 세션 도중 바뀐다**: 레코드마다 `cwd`가 있고, 다른 디렉터리에서 `claude -p --resume <id>`로 이어 가면 그 뒤 레코드의 `cwd`가 그 디렉터리가 된다. 트랜스크립트 파일은 처음 시작한 디렉터리의 프로젝트 폴더에 그대로 이어 쓰인다(다른 디렉터리·하위 디렉터리·원래 디렉터리에서 차례로 재개해 같은 파일이 25 → 36 → 44 → 53줄로 늘어나는 것을 확인). 다만 클라우드 세션 하나는 2.1.333으로 다시 뜨면서 작업 디렉터리가 바뀌었고, 같은 세션 id의 파일이 새 디렉터리의 프로젝트 폴더에 새로 생겼다. 새 파일은 옛 파일 레코드의 사본으로 시작했고(처음 650줄 가운데 646줄의 `uuid`가 옛 파일에 있다), 사본에는 `version`, `userType`, `promptId`가 없었다. 옛 파일은 그대로 남았다(실측 333). 즉 세션 id만 알면 어느 디렉터리에서든 재개된다(실측 332). 대화형 `--resume`은 돌려 보지 못했다. `/cd`로 세션을 옮기면 저장 위치가 새 디렉터리의 프로젝트 폴더로 옮겨진다(문서).
- **`mode`**: 언제 쓰는지는 모른다. `claude -p`에서는 처음 실행에 없고 `--resume`으로 이어 간 실행에 한 번, `last-prompt`와 `cost-state` 사이에 있었다(332·333). 클라우드 세션에는 332에서 한 번도 없었고, 333에서는 턴 도중 거의 모든 `last-prompt` 바로 뒤에 있었다. 334의 `claude -p` 세션 하나에서는 `last-prompt` 바로 뒤에 두 번, `cost-state` 뒤에 한 번 있었다. 자리는 일정하지 않다. 값은 `normal`만 봤다(332·333).
- **`api-request-route`**: 2.1.337에서 처음 봤다. 측정 컨테이너의 세션에는 2.1.336까지 한 줄도 없었고, 같은 클라우드 세션이 2.1.337로 바뀐 뒤로 325줄이 있었다. `uuid`, `timestamp`, `version`이 없다. 값은 `provider: "anthropic"`·`credential: "login"`과, 둘 다 `"unrecorded"`인 것을 봤다. 클라우드 세션에서는 `pr-link`나 다른 `api-request-route` 바로 뒤에 놓였고 두 값이 번갈아 나왔다. `claude -p` 세션에서는 파일의 첫 줄이었고, 그 뒤로 `last-prompt`·`cost-state` 같은 보조 레코드 사이에 `anthropic`·`login`으로만 놓였다. `login`은 구독 로그인으로 보인다(추론). 언제 쓰는지와 다른 값(API 키 따위)은 모른다.
- **`cost-state`**: `totalCostUSD`, `totalAPIDuration`, `totalToolDuration`, `totalLinesAdded`, `totalLinesRemoved`, `modelUsage`(332). `claude -p`를 두 번 돌린 세션에는 두 줄이 있었고, 프로세스가 끝나기 전의 세션에는 없었다(333).

### `user`

| 무엇 | 표지 | 등급 |
|---|---|---|
| 사람의 프롬프트 | `message.content`가 문자열, `origin: {kind:"human"}`, `turnOrigin: "human"`, `permissionMode`, `turnPosition`. 클라우드 세션에서는 `promptSource: "sdk"`도 있었다. `permissionMode`의 값은 이 저장소를 지은 클라우드 세션 하나에서 `auto`만 봤다. 이 값을 단 레코드 44개는 대부분 사람의 프롬프트가 아니었다: 사람의 프롬프트 5, 작업 알림이 깨운 턴 35, 다른 에이전트의 메시지 2, 그 밖 2(334·335). `default`, `acceptEdits`, `plan`, `bypassPermissions`는 문서다. 관제탑이 이 값으로 세션의 권한 모드를 정하는 법은 [ARCHITECTURE의 인덱스 절](ARCHITECTURE.md#인덱스)에 있다 | 실측 332·333·334·335 (`auto`) / 문서 |
| `claude -p`의 프롬프트 | `origin` 없음, `turnOrigin: "sdk"`, `promptSource: "sdk"`. 337에서는 `rowSource: "local"`도 붙었다. 클라우드 세션의 사람 프롬프트도 `promptSource: "sdk"`이지만 `origin.kind: "human"`과 `turnOrigin: "human"`이 있어, `origin`이 없고 `turnOrigin`이 `sdk`인 것이 `-p`를 가른다. 측정 컨테이너에서는 `-p` 세션과 클라우드 세션 모두 `entrypoint: "remote"`였다(환경 변수를 물려받은 탓일 수 있다, 이 문서 머리). 관제탑은 이것을 헤드리스 프롬프트로 읽고(`promptSource`는 보지 않는다), 사람의 프롬프트가 모두 이것인 세션을 헤드리스로 본다. 뒤에 `origin.kind: "human"`인 프롬프트가 오면 그 세션은 더는 헤드리스가 아니다. 2026-12-05에 측정 컨테이너의 트랜스크립트 485개를 그렇게 읽었을 때 헤드리스인 세션 79개는 모두 `-p`로 돌린 것이었다. SDK로 지은 IDE나 데스크톱 세션도 이 모양으로 쓰는지는 재지 못했다 | 실측 332·333·337 |
| 도구 결과 | `message.content[]`에 `{type:"tool_result", tool_use_id, content, is_error}`. `content`는 문자열 또는 블록 배열. 구조화 결과는 레코드의 `toolUseResult`(아래). 서브에이전트의 트랜스크립트에서는 오류가 아닌 결과의 레코드에 이 키가 없다: 95,956개 가운데 95,936개가 그랬고, 객체가 있던 20개는 모두 `Skill`의 것이었다. 오류인 결과 1,139개에는 모두 문자열이 있었다. 그래서 서브에이전트가 한 호출의 결과는 본문으로만 읽는다 | 실측 332·333, 서브에이전트의 것은 334–357 |
| 돌지 않은 호출의 도구 결과 | `is_error`인 도구 결과 레코드에 `toolDenialKind`가 붙는다. 사람이 거부하면 `user-rejected`(`toolUseResult`는 `"User rejected tool use"`, 본문은 `The user doesn't want to proceed with this tool use. …`), Claude Code의 안전 검사나 훅의 `deny`면 `permission-rule`, 자동 모드 분류기면 `automode-blocked`이고, 둘은 `toolUseResult`가 `"Error: "` 뒤에 본문이다. 무엇이 막았는지는 `permissionDecision`(`{decision:"reject", source, reasonType, reasonCode}`. `source`는 `config`·`hook`)이 말하고, `toolResultRemedy`와 `serverClassifierContext`가 붙기도 한다. 종류가 출처를 가리지는 않는다: 훅의 `deny`도 `permission-rule`(`source: "hook"`)이었고, 관제탑 게이트가 시간이 다 돼 `ask`로 돌려준 호출은 본문이 그 사유인 `user-rejected`(`reasonCode: "hook:PreToolUse"`)였다. 돌다가 실패한 호출에는 이 키가 없다. 334의 `claude -p`에서는 훅의 `deny`가 본문으로만 알렸고, 337의 `claude -p`에서는 `permission-rule`이 붙었다(§3). 337의 `claude -p`에서 Claude Code 자신의 권한 확인이 물을 사람이 없어 거부한 호출은 `user-rejected`였고, 본문은 그 확인의 사유였다(`rm in '<경로>' needs approval. …`, `A nested command in this command can't be checked …`). 본문의 첫머리가 하나뿐인 표시인 호출도 있다. Claude Code가 돌리지 않고 돌려보낸 호출 450개(셸 449개, `Edit` 하나)에는 모두 `toolDenialKind`가 없었고, 본문은 `<tool_use_error>This call has not run`(먼저 온 메시지가 있을 때. 4번), `<tool_use_error>Blocked: sleep`(170번), `<tool_use_error>Blocked: standalone sleep`(1번), `This agent is isolated in the worktree`(격리된 워크트리의 서브에이전트가 낸 명령이 그 밖의 체크아웃에서 git을 돌리거나(14번), 그 안에 머문다고 확인할 수 없을 때(260번). 그 274번 가운데 검사 75번), `<tool_use_error>This agent is isolated in the worktree`(그런 서브에이전트의 `Edit`이 워크트리 밖 체크아웃의 파일을 댔을 때. 1번)로 시작했다. `claude -p`에서 답할 사람이 없어 끝난 호출의 본문은 게이트의 `ask`면 `Centaur Tower gate (`로 시작하고, 설정의 ask 규칙과 겹쳤으면 `Claude requested permissions to use <도구>, but you haven't granted it yet.`이다(§3). 앞의 것은 334와 337의 레코드에 `user-rejected`도 붙어 있었고, 333과 347에서는 본문만 적어 두어 붙었는지 모른다 | 실측 334·335·336·337 (`user-rejected`는 334·337. 돌려보낸 호출은 `sleep`이 334–347(`standalone sleep`은 337), 워크트리가 334–346(`Edit`은 336), 먼저 온 메시지가 353·355. 답할 사람이 없던 호출은 333·334·337·347) |
| 주입된 메시지 | `isMeta: true`, `origin`과 `turnOrigin` 없음. 스킬 본문(`turnCompanion`, `sourceToolUseID`), Stop 훅이 돌려보낸 사유(`rowSource: "hook"`, `hookText`, `hookTextLead`, 본문은 `Stop hook feedback:` 뒤의 사유), `<system-reminder>` 동반 레코드(`rowSource: "recorded"`), 스킬 호출의 `<command-message>…<command-name>…` 동반 레코드. 사람의 의도로 세지 않는다. Stop 훅의 사유는 332·333에서 `hook_blocking_error` 첨부(§2 `attachment`)에도 같은 문구로 남았다. 334의 클라우드 세션에서는 Stop 훅이 이어 간 4번 모두 이 레코드와 `hookErrors`가 하나 붙은 `system` `stop_hook_summary`만 남았고 첨부는 없었다. 어느 쪽이든 세션은 같은 턴 안에서 이어 일한다 | 실측 332. 이 형태는 333·334도. 334에서 첨부 없음(4번) |
| 컨테이너 재시작 알림(시스템 리마인더) | `isMeta: true`, `rowSource: "harness"`, `origin` 없음. 본문은 `<system-reminder>\nThe container was restarted. The following background tasks were running and are now stopped:\n- <설명> (task <id>)…\nRe-create them if still needed.\n</system-reminder>`. 턴을 열지 않는다. 바로 뒤에 아래 표의 워커 재시작 레코드가 올 때가 있다 | 실측 334·335 (4번. 넷째는 3,585줄의 사본에서) |
| 사람이 시작하지 않은 턴 | `origin`이 있고 그 `kind`가 `human`이 아니며 `turnOrigin`이 있다. `claude -p`의 프롬프트는 `origin`이 없어 여기 들지 않는다. 아래 표 | 실측 332·333 |
| 작업 알림의 기록용 사본 | 본문과 `origin`은 깨우는 레코드와 같고 `queueTranscriptOnly: true`, `turnOrigin`과 `turnPosition`이 없다. 턴을 열지 않는다 | 실측 332·333 |
| 압축 요약 | `isCompactSummary: true`, `isVisibleInTranscriptOnly: true`. `compact_boundary` 뒤에 오고, 진행 중이던 턴의 `turnOrigin`과 `turnPosition`을 그대로 가지며, `timestamp`는 경계 레코드보다 이르다 | 실측 332 (키는 333도) |
| 모델에 가지 않는 슬래시 명령(`/autocompact` 같은) | 세 레코드가 잇따른다: `isMeta: true`, `rowSource: "harness"`, 본문이 `<local-command-caveat>`로 시작하는 `user`. 그다음 `rowSource: "local"`, 본문이 `<command-name>`·`<command-message>`·`<command-args>` 래퍼인 `user`(`origin`과 `turnOrigin`이 없고 `clientPlatform`, `turnAttributionKey`, `promptId`가 있다). 그다음 `system` `local_command`(아래). 턴을 열지 않는다. 관제탑은 `rowSource: "local"`이고 `origin`·`turnOrigin`이 없는 래퍼를 모델에 가지 않은 명령으로 읽어 프롬프트로도 의도로도 세지 않고, 마지막 `/autocompact`의 시각을 둔다 | 실측 337 (6번) |

**사람이 시작하지 않은 턴**(파서의 `wake`)을 여는 레코드는 문자열 `content`, `turnOrigin`, `turnPosition: {promptIndex, turnIndex}`, `promptSource: "system"`, `queueSkipAttachments: true`를 갖는다. `turnIndex`는 모든 턴을, `promptIndex`는 사람의 프롬프트만 센다(실측 332).

| 무엇이 깨웠나 | `origin` | `turnOrigin` | 그 밖 | 등급 |
|---|---|---|---|---|
| 끝난 백그라운드 작업 | `{kind:"task-notification", producer:"session-task", runId}` | `task_notification` | 본문이 작업 알림(아래). `rowSource: "recorded"` | 실측 332·333 |
| 기다리는 원격 알림 | `{kind:"task-notification"}` | `task_notification` | 본문은 `<task-notification><task-type>queued-remote-notifications</task-type><status>pending</status><summary>…`. `rowSource: "harness"`. 무엇이 왔는지는 뒤따르는 `ReadNotifications` 결과에만 있다 | 실측 332·333 |
| 다른 에이전트의 메시지 | `{kind:"peer", from, senderTaskId, body, handback, handbackReportText, name, handbackToolUseId}` | `peer` | `isMeta: true`, `queueSkipSlashCommands: true`. 본 것은 모두 서브에이전트가 결과를 넘긴 것이다: `handback: true`, `handbackReportText`(넘긴 글), `from`과 `senderTaskId`(둘 다 그 서브에이전트의 id), `handbackToolUseId`(서브에이전트의 트랜스크립트에 있는 `SubagentHandback` 호출의 id. 서브에이전트를 띄운 호출의 id가 아니다). 글은 `Another Claude session sent a message:`로 시작하고, `<agent-message from="<id>">` 안에 `[Subagent hand-back] `과 Claude Code의 설명, 두 칸씩 들여 쓴 결과가 든다. 346–356의 기록 198개가 모두 이 필드를 지녔다(`user` 189개, 바쁜 세션에 전달된 `queued_command` 9개. `queued_command`의 글은 `<agent-message`부터다). 서브에이전트가 아닌 다른 세션의 `peer` 레코드는 아직 보지 못했다 | 실측 332·346·353·355·356 |
| 컨테이너 재시작으로 끊긴 백그라운드 작업 | `{kind:"task-notification"}` | `task_notification` | `isMeta: true`, `rowSource: "harness"`. 본문은 `<status>stopped</status>`와 `<summary>`뿐이고 `<task-id>`가 없다. 끊긴 작업의 id는 요약 문장 안에만 있다(`"<설명>" (task <id>)`). 요약은 "That work is lost — no result or further notification will arrive for it"라고 말한다. 같은 알림이 먼저 `queue-operation`으로 들어온다. 대기열 사본은 그 재시작의 리마인더(위 표)와 같은 때에 쓰이고(리마인더의 `timestamp`가 129–140 ms 이른데 줄은 그 뒤다), 전달된 사본은 세션이 다음에 비었을 때 온다: 334에서는 4.5분 뒤, 335에서는 2초 뒤. 4.5분 뒤의 사본 앞에는 사람의 프롬프트와 세션이 다시 띄운 실행 2개가 있었다. 전달된 사본의 `sentAtMs`는 대기열 사본의 시각이다. 한 재시작의 리마인더와 알림은 끊긴 작업을 같은 작업 id로 이름 짓는다(2번 모두). 리마인더만 남기고 이 알림은 대기열에도 턴으로도 남기지 않은 재시작도 2번 있었다 | 실측 333·334·335. 사본의 시각과 이름은 2번 봤다(334 한 번, 335 한 번. 335의 것은 같은 트랜스크립트가 위 표의 3,449줄에서 3,585줄로 자란 뒤의 사본에서 읽었다) |
| 워커 프로세스 재시작 | 없음 | `system` | `isMeta: true`, `rowSource: "harness"`. 본문은 블록 배열의 텍스트 하나다. 337의 클라우드 세션 하나에서 3번 봤고 `turnPosition`도 있었다. 둘은 뒤에 응답이 왔고, 하나는 뒤의 여섯 레코드 안에 응답이 없었다. `origin`이 없어 관제탑은 턴으로 열지 않고 주입된 메시지로 둔다 | 실측 333·337 |

예약 트리거와 GitHub 웹훅은 원격 알림으로 오고, `ReadNotifications` 결과의 `origin`이 `trigger_fire`, `github_webhook`으로 둘을 가른다(실측 332). 스케줄러를 뜻하는 `origin.kind`를 가진 `user` 레코드는 본 적이 없다. 파서는 그런 이름(`schedul`, `cron`, `trigger`, `timer`를 포함)이 오면 예약으로 읽는다(추론).

파서의 `wake`는 위 표의 레코드를 이렇게 이름 짓는다: 기다리는 원격 알림은 `ci_review`(뒤따른 `ReadNotifications` 결과가 `trigger_fire`면 `schedule`), `<event>`를 단 `Monitor`의 알림(흐름이 끝났다는 알림도)은 `monitor`, 재시작으로 끊긴 작업의 알림은 `restart`, 작업이 어떻게 끝났는지 말하는 알림은 `task_done`, 다른 에이전트의 메시지는 `peer`(서브에이전트가 넘긴 결과인지는 `origin.handback`이 `true`인지로만 가른다. 글로 짐작하지 않는다), 스케줄러를 뜻하는 출처는 `schedule`(추론), 그 밖은 `other`다. 337의 클라우드 세션 하나에서 깨어난 턴은 모두 `other`가 아닌 이름을 받았다.

**깨운 글이 남는 레코드**(추론, 재지 않았다): 깨우기 대기자(§3)가 넘긴 글은 `[Centaur Tower] Wake: `로 시작하고, Claude Code는 그것을 시스템 리마인더로 Claude에게 준다(문서). 그 글이 트랜스크립트의 어느 레코드로 남는지는 재지 않았다. normalize는 사람이 친 레코드(`origin.kind: "human"`인 `user` 레코드와 `queued_command`, 그리고 `claude -p` 프롬프트 모양) 밖의 모든 모양에서 깨운 글을 읽는다. 글이 그 머리말로 시작해야 하고(앞의 `<system-reminder>` 감싸개 하나는 벗긴다), `hook_`으로 시작하는 첨부는 어느 필드든 본다. 다만 사람이 친 것일 수 없는 레코드(제 출처가 있는 레코드, `isMeta`)에서는 머리말 뒤에 지시 표식이 있으면 앞에 다른 말이 있어도 깨운 글로 읽는다. 작업 알림과 출처 없는 일반 레코드는 그렇게 읽지 않고, 훅 피드백 레코드는 훅의 말이 깨운 글로 시작할 때만 읽는다. 모양마다의 규칙은 [ARCHITECTURE](ARCHITECTURE.md#원시-필드는-normalize만-읽는다)에, 모양 목록과 각 모양의 읽기는 `test/unit/wake-shapes.test.js`에 있다. 실측 스크립트의 `wake-record`가 찾은 레코드마다 모양 낱말(`prompt`·`queued`·`meta`·`hook`·`other`)과 원시 필드 넷(`type`, `origin.kind`, `isMeta`, `attachment.type`)을 남긴다([VERIFICATION](VERIFICATION.md#실측-시나리오)).

### 도구 결과의 `toolUseResult`

| 도구 | 키 | 등급 |
|---|---|---|
| `Bash` | 성공이면 `stdout`, `stderr`, `interrupted`. 오류 1,147개(`is_error`)에서는 모두 객체가 아니라 문자열이었다: 돌다가 실패한 명령(`Exit code <n>`…) 590개는 `Error: `와 본문이고, 본문에 `<tool_use_error>`가 있으면 그 꼬리표를 뺀다. 예외는 `Error: `가 없던 `This call has not run` 4개와 사람이 거부한 호출 하나(위의 돌지 않은 호출)다. `interrupted`가 참인 결과는 보지 못했고, 그때 `is_error`가 무엇인지는 모른다. 줄의 **마지막 명령**이 `grep`, `egrep`, `fgrep`, `rg`, `find`, `diff`, `test`, `[`, `git diff`, `git grep`이면 종료 코드 1을 오류로 적지 않고, 그 1이 줄의 앞 명령에서 온 것이어도 그렇다(`false && <명령>`으로 하나씩 쟀고, `pipefail`을 켠 파이프의 끝에서는 `grep`과 `git grep`을 쟀다). 이때 결과에 `returnCodeInterpretation`이 붙기도 한다. 마지막 명령이 `ls`, `cmp`, `[[`, `git rev-parse`이면 오류로 적었다. PowerShell 도구에서는 재지 못했다 | 실측 332, 오류는 334–357, 종료 코드 1의 예외는 357 |
| `Bash`(백그라운드) | 호출 즉시 `stdout: ""`와 함께 `backgroundTaskId`(`b`로 시작), 대개 `backgroundOutputPath`(`<tmp>/claude-<uid>/<encoded-cwd>/<session-id>/tasks/<id>.output`)와 `backgroundCwdHint`가 온다. 본문은 `Command running in background with ID: <id>. Output is being written to: <path>.`로 시작하는 한 줄이다. 상태는 없고, 끝은 그 작업의 알림이 말한다(아래). 입력에 `run_in_background`가 없던 호출도 Claude Code가 스스로 백그라운드로 옮긴다. 그때의 본문은 그때까지의 출력 뒤에 오는 한 줄이다: `Command did not complete within its <n>s timeout and was moved to the background (ID: <id>). Output is being written to: <path>.`, 또는 `Command was moved to the background (ID: <id>)` 뒤에 까닭(`after running for 600s, the maximum for a foreground command`, `so that a message that arrived while it was running can reach you`)이 온다. 어느 쪽이든 그 줄 뒤에는 `Session cwd remains …` 한 줄만 올 수 있었다. 서브에이전트의 레코드에는 `toolUseResult`가 없어 이 본문만 그것을 말한다(1,277번: 부탁한 것 1,073, 옮긴 것 204). 메인 세션의 91번에서는 본문의 id와 경로가 `backgroundTaskId`, `backgroundOutputPath`와 모두 같았다. 서브에이전트가 받은 본문은 대개, 일하는 동안 끝나면 알리지만 마지막 답을 내면 명령도 끝내고 그 뒤로는 알리지 않는다고 말한다(`it is terminated when you give your final response and no notification can follow that`) | 실측 334, 옮긴 것과 서브에이전트의 것은 334–357 |
| `Monitor` | 입력은 `{description, timeout_ms, command}`. 결과는 `{taskId, timeoutMs, persistent}`, 본문은 `Monitor started (task <id>, expires in 30m unless the source ends first; …)`다. 사건마다 알림이 오고(아래), 만료되면 한 번 더 알린다 | 실측 334 (3번) |
| `TaskStop` | 입력은 `{task_id}`. 결과는 `{message: "Successfully stopped task: <id> (<설명>)", task_id, task_type, command}`이고 `task_type`은 `local_bash`, `local_workflow`를 봤다. 이렇게 멈춘 워크플로에는 완료 알림이 오지 않고, 실행 기록이 `killed`라고 말한다. 이렇게 멈춘 백그라운드 명령 56개에도 알림이 오지 않았다. 본문은 같은 객체의 JSON이고, 서브에이전트의 레코드에는 그 본문만 있다(60번) | 실측 334 (5번), 멈춘 명령과 서브에이전트의 것은 334–357 |
| `Agent` | `agentId`, `status`, `isAsync`. 백그라운드로 간 호출은 `status: "async_launched"`에 `description`, `resolvedModel`, `prompt`, `outputFile`, `canReadOutputFile`, `canContinueAgent`가 붙고, 결과 본문에 `agentId: <id>` 줄이 있다. `run_in_background`을 주지 않은 호출도 `async_launched`로 돌아올 수 있다 | 실측 332 |
| `Workflow` | 입력은 `{script}`. 결과는 호출 즉시 문자열 본문과 함께 `{status:"async_launched", taskId, taskType:"local_workflow", workflowName, runId, summary, transcriptDir, scriptPath}`로 온다. 실행은 백그라운드에서 돌고, 끝나면 작업 알림이 온다. 컨테이너 재시작 뒤 입력 `{scriptPath, resumeFromRunId}`로 이어 띄운 실행은 같은 `runId`를 새 `taskId`로 받았다. 그래서 `runId` 하나가 띄운 호출 여럿을 가리킬 수 있고, 실행 기록과 일지는 그 `runId`의 것 하나다. 그 실행 기록의 `taskId`는 이어 띄운 호출의 것이었다 | 실측 332·333 (333은 `async_launched` 결과의 키). 이어 띄우기는 실측 335(1번, 실행 기록의 `taskId`는 독립 검증자가 세션 폴더의 사본에서 읽음) |
| `ReadNotifications` | `{notifications:[{notification_id, origin, queued_at, content, arrived_at}], remaining, read_at}` | 실측 332 |
| `Write` | `type`, `filePath`, `structuredPatch` | 실측 332 |

**셸 결과에 때로 붙는 키 둘**(실측 334–357). 메인 세션의 셸 결과 객체 3,097개에서 셌다. 서브에이전트의 셸 결과에는 객체가 없어(위의 도구 결과) 이 키도 없다. 관제탑은 둘 다 읽지 않는다([SEEDS](SEEDS.md) S88, S89).

- `bashEditDiff`: 명령이 바꾼 파일. 184개(347–357)에 있었고 그 가운데 165개가 파일의 이름을 댔다. `changedFiles`가 절대 경로의 목록이고, `files`는 그 가운데 다섯까지의 바뀐 줄, `moreFiles`는 거기 들지 못한 파일의 수, `createdFiles`는 새로 만든 것이다. 나머지 19개에는 `changedFiles`가 없고 `files`가 빈 목록이었으며, 그 가운데 3개에는 `unavailable: true`가 있었다. 언제 붙는지는 모른다: 353–357에서 관제탑이 파일을 바꾼다고 읽은 명령줄 462개 가운데 294개에는 없었다.
- `hiddenRunFailure`: 오류로 끝나지 않은 명령의 출력에 있는 테스트의 실패. 68개(346–357)에 있었고 값은 모두 `tests`였으며, 출력마다 1 이상인 실패의 수(`fail <n>`)가 있었다. 출력에 그런 줄이 있는데 이 키가 없는 결과도 20개 있었다.

**GitHub MCP 서버의 PR 도구**(실측 346·353, 메인 세션 하나). 이름은 `mcp__github__create_pull_request`, `mcp__github__merge_pull_request`, `mcp__github__update_pull_request`다. 여는 호출 하나, 합치는 호출 셋, 고치는 호출 넷에서 입력의 `owner`와 `repo`는 글자이고, 합치는 것과 고치는 것의 `pullNumber`는 수다. 결과는 JSON 글이다: 연 것과 고친 것은 `{html_url, id}`, 합친 것은 `{merged, message, sha}`. 346에서는 본문도 `toolUseResult`도 그 글 하나였고, 353에서는 둘 다 `{type, text}` 블록의 배열이었다. 합치지 못한 호출 하나는 `is_error: true`이고 본문이 `failed to merge pull request: `로 시작했다. MCP 도구로 연 PR 하나에는 그 세션에 그 번호의 `pr-link`가 없었다. 관제탑은 도구 이름의 끝(`__create_pull_request`, `__merge_pull_request`)과 입력의 `owner`, `repo`, `pullNumber`를 읽는다. 서버의 이름이 `github`가 아닌 것과 다른 GitHub MCP 서버의 입력은 재지 못했다.

백그라운드 셸이 끝났음은 그 작업의 알림이 말한다(아래, 실측 334). 333의 집계에 있던 `backgroundTaskId`, `taskId`를 키로 가진 도구 결과는 위의 백그라운드 `Bash`와 `Monitor`의 것이다(334에서 값까지 봤다).

### 백그라운드 작업 알림

본문은 `<task-notification>` 안에 `<task-id>`, `<tool-use-id>`, `<output-file>`, `<status>`, `<summary>`, `<result>`, `<usage>`가 있고 때로 `<note>`, `<diagnostics>`가 붙는다. `<status>`는 `completed`와 `failed`를 봤고, 334에서 `killed`(백그라운드 명령이 시간 한도에 걸림)와 `stopped`(컨테이너 재시작, 위)도 봤다. `<task-id>`는 백그라운드 에이전트면 그 `agentId`, 워크플로 실행이면 띄운 결과의 `taskId`, 백그라운드 명령과 `Monitor`면 그 결과의 id이고, `<tool-use-id>`는 그것을 띄운 도구 호출이다. 알림 하나의 본문은 먼저 `queue-operation`(`operation: "enqueue"`)의 `content`로 남고, 그 뒤 다음 가운데 한 곳에 한 번 더 남는다(실측 332·333). `enqueue` 뒤에 두 곳 이상 남은 알림은 없었다.

`<summary>`의 문구(실측 334, 한 세션의 대기열에 들어온 알림 120개):

| 무엇 | `<status>` | `<summary>` |
|---|---|---|
| 백그라운드 명령이 끝남 | `completed` | `Background command "<설명>" completed (exit code N)`. grep처럼 1이 "찾지 못함"인 명령은 `completed (exit code 1: No matches found)`처럼 상태는 `completed`인 채 종료 코드가 1이었다 |
| 백그라운드 명령이 실패 | `failed` | `Background command "<설명>" failed with exit code N` |
| 백그라운드 명령이 시간 한도에 걸림 | `killed` | `Background command "<설명>" was stopped after reaching its background time limit`, `<note>`가 붙는다 |
| `Monitor`의 사건 | 없음 | `Monitor event: "<설명>"`, 그리고 `<event>`에 사건의 글. `<tool-use-id>`, `<output-file>`도 없다. 만료도 사건으로 온다: `<event>[Monitor expired after 30m with N events delivered. …]` |
| `Monitor`의 흐름이 끝남 | `completed` | `Monitor "<설명>" stream ended`, `<event>`에 마지막 사건 |
| 백그라운드 에이전트 | `completed` | `Agent "<설명>" finished`, 또는 제 백그라운드 일이 남은 채 멈췄으면 `Agent "<설명>" is waiting on its own background work`. `<note>`가 붙는다. 같은 작업 id로 여러 번 올 수 있다 |
| 워크플로 실행 | `completed` | `Dynamic workflow "<요약>" completed`, `<result>`에 그 실행의 결과(8 KB가 넘기도 한다) |

`<설명>` 안에도 따옴표나 숫자가 올 수 있다(`&gt;`처럼 이스케이프되어 온다). 종료 코드는 요약의 마지막 `exit code N`으로 읽는다. 이 세션의 대기열에 들어온 알림 120개 가운데 69개가 백그라운드 명령의 것이었고, 그 가운데 62개는 세션이 아니라 서브에이전트가 띄운 명령의 것이었다. 그런 알림은 메인 트랜스크립트의 어떤 호출과도 이어지지 않는다.

1. 바쁜 세션에 전달되면 `attachment` `queued_command`의 `prompt`. 메인 트랜스크립트에 들어온 알림이 워크플로 서브에이전트의 트랜스크립트에 `queued_command`로 전달되기도 했다. 서브에이전트가 띄운 백그라운드 명령의 알림은 그 서브에이전트의 트랜스크립트에 이 사본으로 남는다(`queue-operation`은 거기 없다): 1,277개 가운데 1,212개가 그랬고, 51개는 그 서브에이전트가 `TaskStop`으로 멈췄고, 14개는 거기 끝이 적히지 않았다(그 가운데 하나는 알림이 메인의 대기열에만 있었고, 13개는 어디에도 없었다. 실측 334–357).
2. 쉬는 세션을 깨우면 턴을 여는 `user` 레코드.
3. 턴을 열지 않는 기록용 사본(`queueTranscriptOnly: true`).

332와 333 모두에서 세 갈래를 다 봤다. 알림을 그 작업에 잇는 것은 `<task-id>`다. 워크플로 실행의 알림에서 `<task-id>`는 `Workflow` 결과의 `taskId`와 같았고, 알림의 `origin.runId`와 `queued_command`의 `runId`는 워크플로 실행의 `wf_…`가 아닌 다른 id였다(실측 333).

`queue-operation`의 키는 `operation`, `content`, `reason`, `commandUuid`, `deliveryId`, `timestamp`, `sessionId`다(실측 332·333). `origin`은 없다. 그리고 대기열에는 알림만 들어오지 않는다: 턴 도중 사람이 친 메시지와 다른 에이전트의 메시지도 글 그대로 `enqueue`된다. 334·335의 클라우드 세션에서 `enqueue` 155개 가운데 142개가 `<task-notification>`으로 시작했고 13개는 아니었다. 같은 메시지가 전달된 `queued_command` 사본에는 `origin`이 있었다(`task-notification` 10, `human` 2, `peer` 1). 그래서 대기열의 글은 누가 썼는지 말하지 않는다. `operation`은 `enqueue`, `dequeue`, `remove`를 봤다(332). `remove`도 꺼낸 알림의 본문을 `content`로 다시 갖는다(실측 334). 그래서 알림은 `enqueue`의 것만 읽는다. 백그라운드 작업이 없는 `claude -p` 실행에도 이 레코드가 두 줄씩 남았다(333).

### `assistant`

- `message`에 `id`, `model`, `content`, `stop_reason`, `usage`가 있다. 레코드 하나에 콘텐츠 블록 **하나**(`thinking` \| `text` \| `tool_use`). 한 번의 API 응답이 여러 레코드로 쪼개지며 **같은 `message.id`와 같은 `usage`를 공유**한다 → 토큰은 `message.id`로 중복 제거한다(실측 332). 레코드에 `thinkingDurationMs`가 있다(실측 333).
- `stop_reason`은 `tool_use`와 `end_turn`을 봤다(실측 332·333).
- **usage**: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`. 현재 컨텍스트 크기 ≈ 마지막 응답의 `input + cache_read + cache_creation`. 자동 압축 경계의 `preTokens`가 825,310인 세션을 봤으므로 200k 고정 가정은 틀리다(실측 332). 창 크기는 트랜스크립트에 없다. 상태줄 명령의 stdin에는 `context_window.context_window_size`가 있다(문서. 플러그인은 상태줄을 쓰지 않는다).
- **effort**: 337에서 `assistant` 레코드마다 `perTurnEffort`가 있었다. 이 저장소를 지은 클라우드 세션 하나의 7,796개는 모두 `xhigh`, `-p`로 돌린 실측 스크립트의 실행은 `medium`이었다(실측 337). 관제탑은 마지막 응답의 `perTurnEffort`를 세션의 effort로 둔다.
- **API 오류로 끝난 응답**: `isApiErrorMessage: true`, `message.model: "<synthetic>"`, `stop_reason: "stop_sequence"`, `text` 블록 하나, 그리고 `error`, `apiError`(문자열), `apiErrorType`, `apiErrorStatus`, `apiErrorParams`, `failedResponseHadNoToolCall`이 있었다. 속도 제한에 걸린 응답은 `error: "rate_limit"`, `apiErrorStatus: 429`, `apiErrorType: "rate_limit_error"`이고 `quotaLimits`에 `status`(`rejected`), `rateLimitType`(`seven_day`), `resetsAt`(초 단위 Unix 시각. 레코드보다 683분 뒤였다), `overageStatus`, `overageDisabledReason`, `isUsingOverage`, `unifiedRateLimitFallbackAvailable`, `upgradePaths`가 있었다. `apiErrorParams`는 `rate_limit_info`(같은 키 여섯)와 `plan_limit_line`(문자열)이었다. 그 뒤에 `last-prompt`, `cost-state`, `tools-used`, `api-request-route`가 왔다. 이 세션에서 한 번 봤고, 5시간 창(`five_hour`)이나 다른 `status`는 보지 못했다(실측 337). 관제탑은 `isApiErrorMessage`이고 `quotaLimits`가 있는 응답만 속도 제한 중단으로 읽는다: `rateLimitType`, `status`, `resetsAt`(초를 ms로).
- **서브에이전트 레코드**: `isSidechain: true`, `agentId`, 부모의 `sessionId`(실측 332, 키는 333도). 백그라운드 에이전트는 `SubagentHandback` 도구 호출로 끝난다(실측 332). 워크플로 서브에이전트는 `StructuredOutput` 호출 → `attachment` `structured_output`(`data`, `toolUseID`) → 도구 결과로 끝나고, 닫는 텍스트가 없다(실측 332, `structured_output`은 333도).

### `attachment`

`attachment.type`의 종류는 많고 버전마다 늘어난다. 파서는 `hook_`으로 시작하는 종류의 어느 필드에서든 지시 표식과 깨운 글을 찾고(실측한 자리는 `content`·`blockingError`) `queued_command`를 읽는다. `{`로 시작하고 표식이나 깨운 글의 머리말을 담은 필드는 훅의 JSON 답이 그대로 든 것으로 보고 JSON으로 풀어 읽는다. `hook_success`의 `stdout`이 그런 필드일 것으로 보지만 그 값은 재지 않았다(추론). 아래는 그 종류들의 실측이다. 나머지 종류는 읽지 않는다. 예를 들어 `prompt_snapshot`에는 시스템 프롬프트 전체가 들어 있다.

| `attachment.type` | 키 | 등급 |
|---|---|---|
| `hook_additional_context` | `hookEvent`, `hookName`, `toolUseID`, `content`(문자열 배열). `PostToolBatch`의 것에는 `accountMemoryBatch`도 있었다(333) | 실측 332·333 |
| `hook_blocking_error` | `hookEvent`, `hookName`, `toolUseID`, `blockingError`(객체: `blockingError` 문자열, `command`) | 실측 332·333 (안쪽 객체의 모양은 332) |
| `hook_success` | `hookEvent`, `hookName`, `toolUseID`, `command`, `exitCode`, `durationMs`, `stdout`, `stderr`, `content`. `PostToolBatch`의 것에는 `accountMemoryBatch`도 있었다(333) | 실측 332·333 |
| `queued_command` | `prompt`, `origin`, `commandMode`(`prompt` \| `task-notification`), `source_uuid`, `delivery_id`, `rowSource`, `runId`, `timestamp`. 바쁜 세션에 전달된 대기열 항목이다. `origin.kind`는 `peer`와 `task-notification`(332), `human`(334·335)을 봤다 | 실측 332, 키는 333도(서브에이전트 트랜스크립트에서). `human`은 실측 334·335 |

사람이 턴 중간에 입력한 메시지는 `origin.kind: "human"`인 `queued_command`로 전달됐다(334·335에서 2번, 위 [`queue-operation` 문단](#백그라운드-작업-알림)). 관제탑은 이것을 사람의 프롬프트로 읽고, 깨운 글의 머리말로 시작해도 깨운 글로 읽지 않는다.

### `system`

| `subtype` | 키 | 등급 |
|---|---|---|
| `stop_hook_summary` | `hookCount`, `hookInfos`, `hookErrors`, `failedHookErrorIndexes`, `preventedContinuation`, `stopReason`, `hasOutput`, `hookAdditionalContext`, `level`, `toolUseID`. Stop 훅이 차단하면 그 사유의 문구가 여기에도 들어간다(333) | 실측 332·333 |
| `compact_boundary` | `content`, `level: "info"`, `logicalParentUuid`, `compactMetadata: {trigger, preTokens, postTokens, cumulativeDroppedTokens, durationMs, precomputed, preservedSegment}`(332·333). 334에서는 `compactMetadata`에 `preCompactOrganizations`, `preCompactOrganizationsCoverStart`, `preservedMessages`가 더 있었다. `-p`의 `/compact`(`trigger: "manual"`)에는 `precomputed`가 없었고, 이 저장소를 지은 클라우드 세션 하나의 자동 압축(`trigger: "auto"`)에는 `precomputed`와 함께 `preCompactDiscoveredTools`, `preCompactTaskList`, `runningTurnPrompt`도 있었다. `compactMetadata`에서 읽는 것은 `trigger`, `preTokens`, `postTokens`다 | 실측 332·334 (키는 333도) |
| `informational` | `content`, `level`, `isMeta` | 실측 333 |
| `local_command` | `content`(`<local-command-stdout>…</local-command-stdout>`), `level`, `isMeta: false`, `commandRun`. 모델에 가지 않는 슬래시 명령의 출력이다(위 `user` 표). `/autocompact`에는 `Auto-compact window for <모델> set to 1m tokens`, `Autocompact is on auto, near 400k, for your 1M models`라고 답했다. `commandRun`은 `{command, args}`이고 `command`는 슬래시 없는 이름이었다(`"autocompact"`, 6번 모두). 관제탑은 그 이름만 읽고(낱말이 아니면 없는 것으로) 출력은 싣지 않는다 | 실측 337 (6번) |

**자동 압축이 일어난 크기**(실측 337, 이 저장소를 지은 클라우드 세션 하나): 압축 40번이 모두 `trigger: "auto"`였다. 사람이 `/autocompact auto all`을 쳐 Claude Code가 `near 400k`라고 답한 뒤의 압축 35번 가운데 31번이 `preTokens` 364,693–373,121이었고, 나머지 넷은 277,075–345,426이었다. 그 전의 다섯 번은 324,666–799,850으로 흩어져 있었다. 그러니 자동 압축은 그 창의 약 92%에서 일어났다고 볼 수 있다. 창과 압축 크기의 관계는 이 한 세션에서 도출한 것이다. 같은 세션에서 사람이 `/autocompact 1000000`을 친 뒤(2026-12-05 14:38Z) 처음 일어난 자동 압축은 `preTokens` 724,544였다(18:23Z, 한 번). 창을 바꾸면 압축 크기도 따라 바뀐다는 관측은 이 하나뿐이고, 그 비율은 앞의 약 92%가 아니라 약 72%였다. `postTokens`는 52,369–64,417이었다.

**이전 기록 없이 시작하는 트랜스크립트**(실측 337, 이 저장소를 지은 클라우드 세션 하나): 첫 레코드가 `assistant`였고 그 `parentUuid`는 파일에 없는 레코드를 가리켰다. 다섯째 줄이 `compact_boundary`(`parentUuid: null`, `logicalParentUuid` 있음)였고, 첫 사람 프롬프트는 468번째 줄에 있었다. 같은 세션 id의 파일은 프로젝트 폴더에 이것 하나였다. 2026-12-05에 측정 컨테이너의 트랜스크립트 485개(메인 80, 서브에이전트 405)를 관제탑의 리듀서로 읽었을 때 머리를 잃었다고 읽힌 것은 이것 하나였고, 서브에이전트 트랜스크립트의 첫 레코드는 부모를 가리키지 않았다. 관제탑은 체인을 가진 첫 레코드(`uuid`가 있는 것)가 `parentUuid`를 갖고 첫 사람 프롬프트 앞에 `compact_boundary`가 오면 그 파일이 머리를 잃었다고 본다(`headLost`). 그 파일의 첫 요청은 세션의 첫 요청이 아니다.

### 재지 못한 것

파서가 처리하지만 실측이 없는 형태다. 등급은 기억이다.

- 중단: `[Request interrupted by user`로 시작하는 `user` 텍스트.
- API 오류의 `system` 쪽: `subtype: "api_error"`나 `level: "error"`(`assistant` 쪽은 위에서 실측).
- 슬래시 명령의 `<local-command-stderr>`(래퍼와 `<local-command-stdout>`, `<local-command-caveat>`는 위에서 실측). 그 밖의 합성 접두 `<bash-input>`, `<bash-stdout>`, `<bash-stderr>`, `<user-prompt-submit-hook>`, `Caveat: The messages below were generated`.
- 메인 트랜스크립트에 섞인 `isSidechain: true` 레코드(서브에이전트 기록을 따로 두지 않던 버전).
- `TaskCreate` 결과의 `toolUseResult.task.id`와 본문의 `Task #<n>`, 모델 id의 `[1m]` 접미사, 도구 이름 `Task`(`Agent`의 옛 이름).

앞에서 돌던 명령을 사람이 Esc로 끊었을 때의 결과는 메인 세션에서도 서브에이전트 안에서도 보지 못했다. 거부와 같은 꼴(`toolDenialKind: "user-rejected"`)로 적히는지도 모른다.

`EnterPlanMode`와 `ExitPlanMode`의 결과 레코드도 보지 못했다. 등급은 추론이다: 위에서 실측한 다른 도구의 결과처럼, 거절된 호출의 결과에는 `is_error`가 있고 받아들여진 것에는 없다고 본다. 관제탑은 본문을 읽지 않고, 오류가 아닌 `EnterPlanMode`의 결과를 계획 모드에 든 것으로, 오류가 아닌 `ExitPlanMode`의 결과를 계획이 승인된 것으로 읽는다.

## 3. 훅

### 플러그인이 등록하는 훅 (`hooks/hooks.json`)

모두 exec 형식의 command 훅이다: `{"type":"command","command":"node","args":["${CLAUDE_PLUGIN_ROOT}/bin/centaur.js","hook","<이벤트>"],"timeout":<초>}`(이 형식이 동작하는 것은 실측 332·333). `SessionStart`와 `SessionEnd`는 매처로 나눈 두 묶음으로 등록하고, 그 가운데 답할 것이 없는 묶음은 `async: true`라 백그라운드에서 돈다(아래 표와 [문서](#문서-돌려-보지-못함)의 백그라운드 훅, D103). 입력은 stdin의 JSON 객체 하나다. Centaur의 훅은 답을 stdout의 JSON 객체 하나로만 내고(답이 없으면 아무것도 쓰지 않는다. `PreCompact`는 무엇을 답했든 쓰지 않는다, 아래 문서) 0으로 끝난다. 예외는 `Stop`의 둘째 훅인 깨우기 대기자 하나다. 인자가 `hook <이벤트>`가 아니라 `hook Wait --hard 43500 --after Stop`이고, `asyncRewake: true`라 백그라운드에서 돈다. 깨울 때만 stderr에 깨운 글, stdout에 `centaur-wake <n>` 한 줄을 쓰고 2로 끝난다. 그 밖에는 아무것도 쓰지 않고 0으로 끝난다(아래 표의 대기자 줄). 모든 이벤트에서 `session_id`, `hook_event_name`, `agent_id`를 읽는다. `session_id`는 실측이다(텔레메트리 파일 이름이 `--session-id`로 준 값과 같았다, 332·333). `hook_event_name`은 334에서 모든 이벤트의 입력에 있었다. 없으면 명령줄의 이벤트 이름을 쓴다. `agent_id`는 서브에이전트가 실행한 호출의 입력에 있었다(334). 334의 입력에는 이런 키도 있었다. 모든 이벤트에 `transcript_path`, `cwd`, `scratchpad_dir`, `UserPromptSubmit`·`PreToolUse`·`PostToolBatch`·`Stop`·`SessionEnd`에 `prompt_id`, 그중 `SessionEnd`를 뺀 넷에 `permission_mode`, `PreToolUse`·`PostToolBatch`·`Stop`에 `effort`가 있었다(실측 334). `Stop`에는 `background_tasks`와 `session_crons`도 있었다(실측 334, 아래 실측표의 `Stop` 연쇄). 이 가운데 읽는 것은 아래 표의 것뿐이다: `permission_mode`는 `PreToolUse`·`PermissionRequest`에서 낱말일 때만, `background_tasks`는 대기자가 그 길이만 읽는다.

| 이벤트 | 매처 · `timeout`(초) | 읽는 입력 | 답 | 등급 |
|---|---|---|---|---|
| `SessionStart` | 두 묶음 · 10. `compact\|resume`은 기다려 돌고, 그 밖의 모든 원천(`^(?!(?:compact\|resume)$)`)은 `async: true`로 백그라운드에서 돈다 | `source`, `model` | 기다리는 묶음에서, 관제탑에 고정한 북극성을 정책(`northStar.onCompact`·`onResume`)으로 켰을 때만 `hookSpecificOutput.additionalContext`와 경고 줄 `systemMessage` 하나. 백그라운드 묶음(`startup`·`clear`·`fork`, 문서에 없는 값)은 아무것도 내지 않고 관제탑에 묻지 않는다 | 발화와 `source`의 `startup`·`resume`은 실측 332·333·334·337, `compact`는 실측 334(한 묶음으로 등록했던 때). `clear`·`fork`, 매처가 묶음을 고르는 것, `async`, `systemMessage`가 사람에게 보이는 것은 문서 |
| `UserPromptSubmit` | 없음 · 10 | `prompt`(길이, 그리고 관제탑의 깨운 글이 들었으면 그 글이 이름 댄 항목 id만. 글은 보내지 않는다) | `hookSpecificOutput.additionalContext`. 정책 `northStar.everyPrompts`의 차례에 북극성을 넣을 때는 `systemMessage` 하나도 | 실측 332·333·334·337. `systemMessage`는 문서 |
| `PreToolUse` | `^(?:Bash\|PowerShell\|Agent\|Workflow\|AskUserQuestion\|ExitPlanMode)$\|^mcp__` · 600 | `tool_name`, `tool_input`(게이트는 셸이면 `command`, 그 밖의 도구면 입력 전체의 JSON을 본다), `tool_use_id`(게이트의 승인 요청에도 실린다), `cwd`, `agent_id`, `permission_mode`(낱말일 때만) | 게이트가 보는 도구(`Bash`, `PowerShell`, `Agent`, `Workflow`, `mcp__…`)에는 `hookSpecificOutput.permissionDecision`(`deny`, `ask`. `allow`는 설정 `gate.approveGrants`를 켰을 때만)과 `permissionDecisionReason`. `AskUserQuestion`·`ExitPlanMode`는 게이트에 가지 않고, `answer.questions`·`answer.plans`를 켰을 때만 답한다: 질문은 `allow`와 `updatedInput`(받은 입력에 `answers`를 더한 것), 계획 승인은 `allow`와 `updatedInput`(받은 입력에서 `allowedPrompts`를 뺀 것), 계획 거부는 `deny`와 사유. 질문과 계획 승인에는 관제탑에서 답했다는 한 줄을 `additionalContext`로, 세 답 모두에 경고 줄 `systemMessage`를 붙인다. 게이트가 묻거나 막지 않고 답도 걸지 않은 메인 세션의 호출(통과하는 호출)에서는 관제탑이 턴 도중 지시를 내주면 그것을 `hookSpecificOutput.additionalContext`로 내고, 결정은 내지 않는다. 멈춤은 `continue: false`, `stopReason`과 `deny` | `Bash`에서 실측 332·333·334·337. `allow`는 그 효과가 실측 337이고, 훅이 `allow`를 냈다는 것은 설정과 코드에서 도출했다(아래 표). `Agent`·`Workflow`·두 답 도구에서의 발화, 답의 모양(`additionalContext`·`systemMessage`도), `continue: false`는 문서. 통과하는 호출의 `additionalContext`가 모델에 닿는 것은 문서다(아래). 턴 도중의 주입으로 실측한 것은 `PostToolBatch`의 것이다. `tool_use_id`를 실제 입력에서 본 것은 `Bash`뿐이고, 그 밖의 도구(`PowerShell`과 MCP도)의 것은 문서. `PowerShell`과 MCP 도구는 재지 못함 |
| `PermissionRequest` | 없음 · 600 | `tool_name`, `tool_input`, `cwd`, `agent_id`, `permission_mode`(낱말일 때만) | `answer.permissions`를 켰을 때만 `hookSpecificOutput.decision`: 허용은 `{behavior: "allow"}`(`updatedInput`·`updatedPermissions` 없이), 거부는 `{behavior: "deny", message}`(`interrupt: true`가 붙기도 한다). 둘 다 `systemMessage`도 붙인다. `AskUserQuestion`·`ExitPlanMode`의 확인에는 답하지 않는다. 멈춤은 `{behavior: "deny", message, interrupt: true}` | Claude Code 자신의 권한 확인이 물을 때 `claude -p`에서 발화(실측 337). `decision`과 그 밖은 문서 |
| `Notification` | `permission_prompt\|idle_prompt\|agent_needs_input\|agent_completed\|elicitation_dialog\|elicitation_url_dialog\|elicitation_complete\|elicitation_response\|quota_auto_resume_fired\|quota_auto_resume_stale\|quota_auto_resume_disabled` · 5 | `notification_type`(소문자와 `_`로 된 40자 이하의 낱말일 때만). `elicitation_dialog`·`elicitation_url_dialog`는 MCP 서버의 입력 창이 열린 것, `elicitation_complete`·`elicitation_response`는 닫힌 것, `quota_auto_resume_*`는 사용 한도 뒤 스스로 이어 가기의 알림(아래 문서)으로 읽는다. `agent_completed`는 텔레메트리에 남기기만 한다 | 탭의 진행 표시만(§5. `permission_prompt`·`agent_needs_input`·`idle_prompt`) | 문서 |
| `Stop` | 없음 · 10 | `stop_hook_active`, `last_assistant_message`(사람에게 묻는 말로 끝나는지와 SHA-256의 앞 16자(`endKey`)만 계산하고 글은 어디에도 남기거나 보내지 않는다. 문자열이 아니면 턴 끝 지시는 `unknown_end`로 보류된다) | `{decision:"block", reason}`. 멈춤은 `continue: false`와 `stopReason` | 실측 332·333·334·337. `last_assistant_message`는 실측 334, 337에서는 질문으로 끝난 턴의 지시가 `question`으로 보류된 것에서 도출. `continue: false`는 문서 |
| `Stop`(깨우기 대기자) | 없음 · 43500, `asyncRewake: true`. 인자는 `hook Wait --hard 43500 --after Stop` | `session_id`, `agent_id`(있으면 아무것도 묻지 않고 0으로 끝난다), `last_assistant_message`(질문으로 끝나는지와 `endKey`만), `background_tasks`(길이만), `stop_hook_active`. 정책 `wake.enabled`가 꺼져 있으면(기본) 아무것도 묻지 않고 0으로 끝난다 | 깨울 때만 stderr에 깨운 글, stdout에 `centaur-wake <n>` 한 줄, 종료 코드 2. 그 밖에는 0 | 문서. 관제탑은 Claude Code가 2.1.345 이상이라고 읽힐 때만 대기자를 받는다(판이 낮거나 모르면 걸지 않는다) |
| `Interrupt` | 없음 · 5 | `source`(`user`·`session`·`system`), `reason`(`stop`·`permission_denied`·`rewind`·`other`), `via`(`terminal`·`client`). 이 낱말 밖은 null로 남긴다 | 없음. 출력과 종료 코드는 `terminalSequence` 말고 버려진다 | 문서 |
| `StopFailure` | 없음 · 5 | `error`(오류의 종류. 소문자와 `_`로 된 40자 이하의 낱말일 때만 텔레메트리에 남긴다. `error_details`와 `last_assistant_message`는 읽지 않는다) | 탭의 진행 표시만(§5). 출력과 종료 코드는 그것만 빼고 버려진다 | 문서 |
| `PreCompact` | 없음 · 5 | `trigger`(`manual` \| `auto`), `custom_instructions`(빈 글인지만. 글은 어디에도 남기지 않는다) | 없음. stdout에 아무것도 쓰지 않는다: 그 stdout은 압축 요약의 지시가 된다(아래 문서) | `manual`은 실측 334. `auto`와 `custom_instructions`는 문서 |
| `SessionEnd` | 두 묶음 · 2. `clear\|resume`은 `async: true`로 백그라운드에서 돌고, 그 밖의 모든 까닭(`^(?!(?:clear\|resume)$)`)은 기다려 돈다 | `reason` | 탭의 진행 표시를 지우는 `terminalSequence`만, 기다리는 묶음에서(§5. 백그라운드 훅의 것은 Claude Code가 쓰지 않는다) | 발화는 실측 332·333·334·337. `claude -p`가 끝날 때 `reason: "other"`는 실측 333·334·337. 매처가 묶음을 고르는 것과 `async`는 문서 |

`PostToolUse`, `PostToolUseFailure`, `PermissionDenied`, `PostToolBatch`는 등록하지 않는다. 아래 실측표의 `PostToolBatch` 줄은 그 훅을 등록해 둔 플러그인으로 본 Claude Code의 동작이다(등록을 뺀 까닭은 D103).

### 실측 (`claude -p --plugin-dir`)

| 사실 | 관측 | 버전 |
|---|---|---|
| 플러그인 훅이 발화한다 | `SessionStart(startup)`, `SessionStart(resume)`, `UserPromptSubmit`, `PreToolUse`, `PostToolBatch`, `Stop`, `SessionEnd`를 텔레메트리로 확인 | 332·333·334·337 |
| `UserPromptSubmit`의 `additionalContext`가 그 턴에 실린다 | 쉬는 세션에 지시를 남기고 `--resume`으로 프롬프트를 넣으면 `attachment` `hook_additional_context`(`hookEvent: "UserPromptSubmit"`, `content: [문자열]`)로 남는다. `SessionStart`의 주입도 같은 형태다. 332에서는 모델이 지시를 수행했다. 333에서는 프롬프트가 정확히 한 단어로 답하라고 했고, 모델은 지시를 따르지 않고 그 단어만 답했다. 337에서는 백그라운드 작업의 알림이 연 턴(아래)의 `UserPromptSubmit`에서 지시가 실렸고, 모델이 수행했다. 337에서 쉬는 세션에 남긴 지시도 다음 프롬프트의 `UserPromptSubmit`에서 첫 시도에 전달됐고 모델이 수행했다(레코드의 모양은 다시 보지 않았다) | 332·333·337 |
| `PostToolBatch`의 `additionalContext`가 턴 도중 모델에 전달된다 | 턴 중간에 넣은 지시를 모델이 수행. `attachment` `hook_additional_context`(`hookEvent: "PostToolBatch"`)로 남는다. 337에서는 20초 걸리는 첫 호출이 도는 동안 넣은 지시가 그 호출 뒤의 `PostToolBatch`에서 첫 시도에 전달됐고, 모델은 다음 호출을 하고 지시대로 답했다 | 332·333·334·337 |
| `PostToolBatch`는 막힌 호출 뒤에도 발화한다 | `deny`나 `ask`로 실행되지 않은 `Bash` 호출 뒤에, 그 호출의 `tool_use_id`를 담아 발화했다. 337에서는 Claude Code 자신의 권한 확인이 거부한 호출 뒤에도 발화했다 | 332·333·334·337 |
| `Stop`의 `decision: "block"` + `reason`이 세션을 이어 가게 한다 | 모델이 reason의 지시를 수행. `attachment` `hook_blocking_error`(`blockingError`), `isMeta` 사용자 레코드, `system` `stop_hook_summary`로 남는다. `hook_additional_context`로는 남지 않는다. 이어진 턴 끝의 `Stop` 입력은 `stop_hook_active: true`였다 | 332·333·334·337 |
| `PreToolUse`의 `permissionDecision: "deny"`가 호출을 막는다 | 도구 결과가 `is_error`로 `PreToolUse:Bash hook error: <reason>`. 클라우드 세션에서는 레코드에 `toolDenialKind`도 붙는다(§2. 337의 `claude -p`에서는 `permission-rule`). 337에서는 `PermissionRequest`가 발화하지 않았고 결과 JSON의 `permission_denials`에 그 호출이 있었다. 서브에이전트의 호출을 막았을 때도 서브에이전트 트랜스크립트의 도구 결과가 같은 형태였다 | 332·333·334·337 |
| `permissionDecision: "ask"`는 헤드리스에서 거부가 된다 | 물어볼 사람이 없으므로. 도구 결과가 `is_error`이고 본문은 reason 그대로다(접두 없음). 이때 `PermissionRequest` 훅은 발화하지 않았다. 337에서는 보는 사람이 없을 때와 결정 없이 시간이 다 됐을 때 모두 결과 JSON의 `permission_denials`에 그 호출이 있었고, `PermissionRequest`는 발화하지 않았고, 디렉터리가 남았다. 도구 결과의 본문은 훅의 reason(`Centaur Tower gate (<규칙>): …`)으로 시작했다. 그래서 헤드리스에서 `deny`와 `ask`는 `permission_denials`와 `PermissionRequest`로는 갈리지 않고 결과 본문의 머리로 갈린다(`deny`는 `PreToolUse:Bash hook error: `로 시작한다, 위). 대화형에서 프롬프트가 뜨는 것은 문서 | 332·333·334·337 |
| `hook_success`는 일부 실행에만 남는다 | `ask`를 낸 `PreToolUse`와 컨텍스트를 낸 `PostToolBatch`에는 있었다. `deny`를 낸 `PreToolUse`, 컨텍스트를 낸 `UserPromptSubmit`, 차단한 `Stop`, 아무것도 내지 않은 `UserPromptSubmit`·`PostToolBatch`·`Stop`에는 없었다 | 333·334 |
| `claude -p`의 `SessionStart` 입력에서 `model`은 압축 뒤에만 있었다 | `startup`·`resume`에서는 텔레메트리에 `null`로 남았다(332·333·334). `compact`에서는 모델 id가 있었다(334). 문서도 항상 오지는 않는다고 적는다 | 332·333·334 |
| 대화형 세션의 `SessionStart(startup)` 입력에는 `session_title`과 `model`이 있었다 | pty에서 띄운 대화형 세션이 작업 공간 신뢰를 받고 시작했을 때 `SessionStart` 훅이 발화했고, 그 입력에 두 키가 있었다(§5의 세 번째 실행) | 334 (대화형) |
| `UserPromptSubmit`의 `prompt`는 넣은 프롬프트 전체다 | 길이가 같았다 | 332·333·334 |
| `PreToolUse`의 `cwd`는 세션의 작업 디렉터리다 | 승인 요청에 그 경로가 실렸다 | 332·333·334 |
| `claude plugin validate` | 통과. 332의 경고는 디렉터리 등록용 아이콘 하나였다. 334에서는 마켓플레이스 설명이 없다는 경고와 훅·스킬·`bin`이 닿는 호스트를 `plugin.json`의 `network.hosts`에 적지 않았다는 경고가 더해져, 둘을 넣었다. `network.hosts`는 안내용이고 어떤 호스트도 허용하거나 막지 않는다(문서). 남은 경고는 둘이다. 플러그인 루트의 `CLAUDE.md`는 프로젝트 컨텍스트로 읽히지 않는다는 것(이 저장소를 고치는 사람을 위한 파일이다)과 디렉터리 등록용 아이콘이 없다는 것. 347에서는 아이콘 경고 대신 `bin/`에 파일이 있는 플러그인을 Claude Code는 싣지만 claude.ai는 거절한다는 경고가 나왔다(종료 0) | 332·334·347 (Windows) |
| `SessionStart` 훅이 `CLAUDE_ENV_FILE`에 쓴 변수는 Bash에만 들어간다 | 그 파일에 `export TMPDIR=/nonexistent-envfile-probe`를 쓰는 플러그인과 함께 돌렸다. 같은 호출에서 Bash는 그 값을 출력했고 `PreToolUse` 훅의 환경은 `TMPDIR=/tmp`였다. 그런 훅이 없을 때는 둘이 같았다(`TMPDIR`을 물려받았을 때도, 지웠을 때도). 한 Bash 호출의 `export`는 다음 호출로 이어지지 않았다 | 334 |
| 서브에이전트 안의 훅은 부모 세션의 `session_id`로 온다 | 서브에이전트가 실행한 `PreToolUse`의 입력에 `agent_id`가 있었고, 텔레메트리는 부모 세션 id의 파일에 남았다. 관제탑의 거부가 서브에이전트의 도구 결과에 닿았다. 337에서는 훅의 텔레메트리에 `agent_id`가 있었고, 승인 요청이 부모 세션의 것으로 `agentId`를 달고 올라왔고, 거부 뒤 디렉터리가 남았다 | 334·337 |
| `claude -p`의 `/compact`는 `PreCompact(manual)`, `SessionStart(compact)` 순으로 발화한다 | `UserPromptSubmit`은 발화하지 않았다. `SessionStart(compact)`의 `additionalContext`가 `hook_additional_context`로 남았다 | 334 |
| `PreToolUse` 훅이 기다리는 동안 호출은 멈춰 있다 | 사람이 75초 뒤에 관제탑에서 거부했고, 그 결정이 적용됐다(334). 337에서는 관제탑의 기록으로 요청부터 76초 뒤의 거부가 적용됐고 `PermissionRequest`는 발화하지 않았다. 3초 뒤의 거부와 허용도 적용됐다. 실측 스크립트의 마지막 세 실행에서 사람이 관제탑에서 결정한 다섯 단계(3초 뒤의 거부, 75초 뒤의 거부, 두 허용, 서브에이전트의 호출에 대한 거부. 서브에이전트는 두 실행에서) 열네 번 모두, 그 호출 하나만 담은 `PostToolBatch`가 결정 뒤 89–230 ms에 발화했다. 보는 사람이 없을 때와 시간이 다 됐을 때의 거둠은 관제탑이나 훅이 스스로 정한 끝이라 이 사실의 근거로 세지 않는다 | 334·337 |
| 관제탑의 허용은 Claude Code 자신의 권한 확인을 건너뛰지 않는다(`gate.approveGrants`가 꺼져 있을 때) | 관제탑에서 허용한 `rm -rf ./victim`(권한 규칙에 없음)을 Claude Code가 다시 물었다. `PermissionRequest`가 발화했고, 물을 사람이 없어 거부됐다. 도구 결과는 `is_error`로 `rm in '<경로>' needs approval. …`, 레코드의 `toolDenialKind`는 `user-rejected`, 결과 JSON의 `permission_denials`에 그 호출이 있었다. 디렉터리는 남았다 | 337 |
| `permissionDecision: "allow"`는 Claude Code 자신의 권한 확인을 건너뛴다(`gate.approveGrants`를 켰을 때) | 권한 규칙에 없는 `rm -rf ./victim`을 관제탑에서 허용하자 `PermissionRequest`가 발화하지 않고 명령이 돌아 디렉터리가 지워졌다. 결과 JSON의 `permission_denials`는 비었다. 같은 실행에서 설정을 끈 허용은 `PermissionRequest`가 발화한 뒤 거부됐다(위). 훅이 `allow`를 냈다는 것은 설정과 코드에서 도출한 것이다 | 337 |
| `claude -p`에서도 Claude Code 자신의 권한 확인이 물으면 `PermissionRequest`가 발화한다 | 위의 `rm`과, 확인할 수 없는 중첩 명령(`until ! kill -0 $(pgrep …)`)에서 발화했고 두 호출 모두 이어서 거부됐다. 훅이 `ask`를 냈을 때는 발화하지 않는다(위) | 337 |
| `claude -p`는 끝나지 않은 백그라운드 작업을 기다렸다가 그 알림으로 새 턴을 연다 | 턴이 끝나고(`Stop` 발화) 22초 뒤 작업이 끝나자 `origin: {kind:"task-notification", producer:"session-task", runId}`, `promptSource: "system"`인 사용자 레코드로 새 턴이 열렸다. 그 턴에도 `UserPromptSubmit`과 `Stop`이 발화했고, 실행은 그 턴과 `Stop`이 이어 간 턴이 끝난 뒤에 끝났다 | 337 |
| `stop_hook_active`가 참일 때 낸 `Stop` 차단도 세션을 다시 이어 가게 한다 | 입력을 기록하고 대기열의 다음 프롬프트로 두 번 연달아 `decision: "block"`을 내는 `Stop` 훅(설정 파일의 command 훅)으로 `claude -p`를 한 번 돌렸다. 답이 ALPHA → BRAVO → CHARLIE로 세 번 나왔고 `num_turns`는 3이었다. 둘째와 셋째 `Stop` 입력은 `stop_hook_active: true`였다. 이어진 턴이 트랜스크립트에 남는 모양은 위의 `decision: "block"` 줄과 같다 | 334 |
| `Stop` 입력의 `last_assistant_message`는 그 턴의 마지막 답 본문이다 | 위 실행에서 세 `Stop` 입력의 값이 차례로 ALPHA, BRAVO, CHARLIE였다. 같은 입력에 `session_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `prompt_id`, `permission_mode`, `effort`, `hook_event_name`, `stop_hook_active`, `background_tasks`, `session_crons`가 있었다 | 334 |

### 실측 (마켓플레이스로 설치, Windows)

첫 파일럿 PC(Windows 11, Node 22.17.0)에서 README의 길대로 마켓플레이스에서 사용자 범위로 설치한 0.5.1로 `claude -p`를 여덟 번 돌렸다(2026-12-15, haiku). 다섯 번은 다른 훅 · 권한 규칙 · 플러그인이 있는 그 PC의 사용자 설정 위에서(그 가운데 한 번은 폴더 설정으로 플러그인을 뺐다), 세 번은 사용자 설정을 빼고(`--setting-sources project,local`) 설치본을 `--plugin-dir`로 실어 돌렸다. 근거 기록은 [VERIFICATION의 Windows 데스크톱 파일럿](VERIFICATION.md#windows-데스크톱-파일럿)이다.

| 사실 | 관측 | 버전 |
|---|---|---|
| 설치본의 훅이 발화한다 | 사용자 설정 위의 네 번에서 `SessionStart(startup)`, `UserPromptSubmit`, `PreToolUse`, `PostToolBatch`, `Stop`, `SessionEnd`를 텔레메트리로 봤다. 결과 JSON의 `init`에 플러그인 `centaur`, 에이전트 `centaur:verifier`, 스킬 `centaur:glance` · `centaur:handoff` · `centaur:snapshot` · `centaur:working-legibly`가 있었다 | 347 (Windows) |
| 폴더의 `.claude/settings.json`에 둔 `enabledPlugins: {"centaur@centaur-tower": false}`가 사용자 범위 플러그인을 그 폴더의 `claude -p`에서 뺀다 | 대화형으로 연 적이 없는 새 폴더에서 돌렸다. `init`의 플러그인 목록에 `centaur`가 없었고 상태 디렉터리에 그 세션의 기록이 생기지 않았다. 같은 설정이 없는 옆 폴더에서는 실렸다. `.claude/settings.local.json`으로는 재지 않았다 | 347 (Windows) |
| 설정의 ask 규칙에도 맞는 호출에서는 훅의 `ask`가 있어도 Claude Code 자신의 확인이 선다 | 게이트가 `git push --force`에 `ask`를 냈다(관제탑의 승인 기록이 남았다). 사용자 설정에 `ask: ["Bash(git push:*)"]`가 있을 때(권한 모드 `default`와 `auto`), 그리고 사용자 설정을 빼고 그 규칙 하나만 `--settings`로 줬을 때 `PermissionRequest`가 발화했고, `-p`의 도구 결과 본문은 훅의 사유가 아니라 `Claude requested permissions to use Bash, but you haven't granted it yet.`였다. 그 규칙 없이 돌리면 [위 표](#실측-claude--p---plugin-dir)의 2.1.337 관측과 같았다: `PermissionRequest`가 발화하지 않았고 본문이 `Centaur Tower gate (force-push — …): nobody is watching the tower, so confirm here.`였다. 그래서 그런 규칙과 겹친 명령에서는 게이트의 사유가 모델에 닿지 않고, `ask`와 Claude Code의 확인이 본문으로 갈리지 않는다 | 347 (Windows) |
| 훅이 걸린 시간이 트랜스크립트에 남는다 | 출력을 낸 훅의 `hook_success` 첨부와 `stop_hook_summary`에 훅마다 `durationMs`가 있었다. 아무것도 내지 않은 `PreToolUse`에는 `hook_success`가 없어 시간도 없었다. 이 PC의 값은 [VERIFICATION의 훅 한 번](VERIFICATION.md#훅-한-번)에 있다 | 347 (Windows) |
| `claude -p`가 끝날 때 `SessionEnd` 훅이 취소되어 stderr에 줄을 남길 때가 있다 | 훅이 실린 일곱 번 가운데 한 번에 `SessionEnd hook [node ${CLAUDE_PLUGIN_ROOT}/bin/centaur.js hook SessionEnd] failed: Hook cancelled`가 stderr에 찍혔다. 그 실행에서도 훅의 `SessionEnd` 텔레메트리는 남았다. `SessionEnd` 훅들이 1.5초 예산을 나눠 쓴다는 문서(아래)와, 같은 실행들에서 `Stop` 훅이 282–1,644 ms 걸린 것으로 보아 예산을 넘긴 것으로 본다(추론) | 347 (Windows) |

### 문서 (돌려 보지 못함)

- `PermissionRequest`는 권한 프롬프트를 띄우려는 순간(`claude -p`에서는 물을 수 없어 거부하려는 순간) 발화한다. 입력에는 `permission_suggestions`도 있고 **`tool_use_id`가 없다**. 그 도구가 사람의 입력을 요구하는 도구(`requiresUserInteraction`)인지 말하는 표시도 없다. 답은 `decision.behavior`의 `allow`·`deny`이고, `deny`에는 `message`와 `interrupt`(참이면 Claude를 멈춘다)를 붙인다. 종료 코드 2는 결정이 아니다. `--permission-prompt-tool`·`canUseTool` 호스트와는 함께 돌고 먼저 정한 쪽을 따른다. 이 답과 터미널의 권한 대화상자의 관계(대화상자를 막는지, 함께 뜨는지)는 문서에 없다. `claude -p`에서 발화한 때는 위 실측표에 있다. 출처: hooks.md "PermissionRequest"(2026-12-12에 읽음, 문서 판 2.1.346).
- `Notification`의 `permission_prompt`는 프롬프트가 약 6초 기다린 뒤에야 발화한다. `idle_prompt`는 응답이 끝나고 약 60초 동안 입력이 없을 때, `agent_needs_input`은 터미널에 에이전트 뷰가 열려 있는 동안 백그라운드 세션이 입력을 기다리기 시작할 때 발화하고, 터미널 세션이 에이전트 팀 팀원의 터미널 설정 질문이나 자동 모드 분류기 요금 안내를 보이고 약 6초 동안 입력이 없을 때도 발화한다. `agent_completed`는 에이전트 뷰가 열려 있는 동안 백그라운드 세션이 끝나거나 실패할 때만 발화한다. 출처: hooks.md "Notification"(2026-12-14에 다시 읽음).
- 서브에이전트 안에서 발화한 훅의 입력에는 `agent_type`도 붙는다(`agent_id`와 부모의 `session_id`는 위 실측표).
- `transcript_path`의 파일은 비동기로 쓰여서, 훅이 발화한 시점에 그 턴의 최근 메시지가 아직 없을 수 있다.
- `additionalContext`는 시스템 리마인더로 감싸여 훅이 발화한 자리에 들어간다(`UserPromptSubmit`은 프롬프트 옆, `PreToolUse`·`PostToolBatch`는 도구 결과 옆). 10,000자를 넘으면 파일로 저장되고 Claude에게는 그 경로와 앞 2,000자까지의 미리보기가 간다. 문서는 이 텍스트를 사실 문장으로 쓰라고 하고, 시스템 명령처럼 쓴 텍스트는 프롬프트 주입 방어에 걸려 사용자에게 그대로 되보여질 수 있다고 적는다.
- `PostToolBatch`는 배치의 모든 호출이 끝난 뒤 다음 모델 요청 전에 한 번 발화하고 매처가 없다. 그래서 등록하면 어느 도구의 배치에서나 훅 프로세스 하나가 뜬다. `PostToolUse`는 호출이 성공했을 때만 발화한다. `PermissionDenied`는 자동 모드 분류기가 거부했을 때 발화하고, 사람이 권한 대화상자에서 거부했을 때나 `PreToolUse` 훅이 막았을 때는 발화하지 않는다.
- 여러 `PreToolUse` 훅의 결정이 다르면 `deny > defer > ask > allow`. `claude -p`에서 물어야 하는 호출은 승인해 주는 것이 없으면 거부된다.
- 권한 모드마다 `PreToolUse`의 `permissionDecision: "ask"`가 하는 일. 문서에 있는 것: `"ask"`는 사용자에게 확인을 묻는다. 자동 모드에서는 훅의 `"ask"`가 대개 호출을 권한 프롬프트로 보내고 분류기가 정하지 않는다(보호 경로에 쓰기나 샌드박스 밖 재시도처럼 Claude Code 자신의 검사에도 걸리는 호출은 분류기가 프롬프트 전에 거부할 수 있다). `dontAsk`에서는 물을 것이 모두 거부되므로 훅의 `"ask"`도 거부가 될 것이다(문서에서 미룸). `claude -p`에서 무엇이 되는지는 위 줄과 표에 있다. 훅의 결정은 설정의 권한 규칙을 넘지 못한다: 맞는 deny 규칙은 막고, 맞는 ask 규칙은 훅이 `"allow"`나 `"ask"`를 내도 묻는다. 설정의 deny 규칙은 `bypassPermissions`에서도 막는다. 읽은 범위에서 찾지 못한 것: `bypassPermissions`(`--dangerously-skip-permissions`), `acceptEdits`, `plan`에서 훅의 `"ask"`가 어떻게 되는지, 훅의 `"deny"`가 `bypassPermissions`에서도 막는지. 문서는 `bypassPermissions`가 권한 프롬프트와 안전 검사를 끈다고 하면서, 명시한 ask 규칙과 어느 모드도 자동 허용하지 않는 동작(중요 경로의 `rm` 따위)은 여전히 묻거나 거부된다고 적는다. 출처: https://code.claude.com/docs/en/hooks, https://code.claude.com/docs/en/permissions, https://code.claude.com/docs/en/permission-modes (2026-12-07에 읽음. 뽑아낸 글로 읽었고, hooks 페이지는 `PreToolUse` 절까지만 읽었다).
- 훅이 막은 호출도 다른 층이 승인할 수 있다. 권한 페이지의 "Precedence among rules, hooks, and mods" 절은 그 우선순위가 설정 파일과 플러그인의 `hooks/hooks.json`에 둔 훅에 걸친다고 하고, `tool.check` 이벤트에 답하는 mod는 `PreToolUse` 훅들이 돈 뒤에 답한다고 한다. 관리 설정이나 `managed-mcp.json`이나 Team·Enterprise `/login`이 있으면 내장 가드가 기본으로 실리고, 조직의 것이 아닌 mod가 승인한 호출에는 기본으로 "A call that a `PreToolUse` hook blocked stays blocked, whichever settings file the hook comes from."가 선다(조직이 설치한 mod는 이 목록에 묶이지 않는다. API 키나 오래 가는 `CLAUDE_CODE_OAUTH_TOKEN`으로 도는 세션은 그 로그인을 쓰지 않는 것이다). 그 셋이 다 없는 설정에서는 "In that setup, the mod can approve a call that a `PreToolUse` hook blocked, and some calls that a deny rule refuses." 그런 설정에서 mod가 승인한 호출은 ask 규칙이나 `PreToolUse` 훅의 프롬프트도 건너뛸 수 있다. 출처: https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods (2026-12-07에 다시 읽음).
- `Stop` 차단은 연속 8회 상한(도구 호출 시 초기화, `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`으로 조정). 도구 호출마다 다시 세므로 Centaur는 이 상한에 기대지 않고 턴 끝 지시의 연쇄를 스스로 센다(`directives.chain`, [ARCHITECTURE의 지시](ARCHITECTURE.md#지시)).
- 시간: `timeout`은 초 단위이고 command 훅의 기본은 600초, `UserPromptSubmit`에서는 30초다. `UserPromptSubmit` 훅이 타임아웃되면 출력은 버려지고 프롬프트는 그대로 간다. `PreToolUse` 훅이 타임아웃되거나 실패해도 호출은 막히지 않고 평소 권한 흐름으로 간다(`onFailure: "block"`을 주지 않았을 때. 플러그인은 주지 않는다). `SessionEnd` 훅들은 1.5초 예산을 나눠 쓰고, 플러그인 훅의 `timeout`은 이 예산을 늘리지 않는다.
- 종료 코드: 0 = 성공(stdout이 JSON 객체 하나일 때만 JSON으로 읽는다), 2 = 차단, 그 외 = 비차단 오류. `onFailure: "block"`으로 비차단 오류를 차단으로 바꿀 수 있다(2.1.295+).

아래 글머리는 모두 2026-12-12에 읽은 문서(문서 판 2.1.346)의 것이다.

- 매처는 글자에 따라 정확히 같은 이름의 목록이거나 앵커 없는 정규식이다. 낱말 문자 밖의 글자가 든 매처는 JavaScript 정규식으로 읽힌다. 그래서 `PreToolUse` 매처는 `^…$`로 앵커를 달아 `TaskCreate`·`ListAgents` 같은 이름에 걸리지 않게 했다. 출처: hooks.md "Matcher patterns".
- 턴을 멈추는 답(`continue: false`와 `stopReason`). `PreToolUse`에서는 그 훅 뒤에 턴이 끝나지만 호출 자체는 막지 않으므로 `permissionDecision: "deny"`를 같이 낸다(권한 검사가 이미 거부한 호출에는 적용되지 않는다). `PostToolBatch`에서는 다음 모델 호출 전에 에이전트 루프를 멈추고, 이유가 경고 줄로 보이고 대화에 남는다. `PermissionRequest`는 `continue`가 아니라 `decision: {behavior: "deny", message, interrupt: true}`로 멈춘다. `Stop`에서는 `continue: false`가 다른 훅의 차단보다 먼저 턴을 끝낸다. 서브에이전트 안의 훅이 내면 그 서브에이전트만 멈춘다. `Notification`·`StopFailure`·`Interrupt` 같은 이벤트는 출력을 버린다. `PreCompact`는 `systemMessage`와 `continue`를 버리지만 출력을 다 버리지는 않는다: 0으로 끝나고 막지 않은 `PreCompact` 훅의 stdout은 압축 요약의 지시가 되고(훅마다 10,000자에서 잘리고 표시가 붙는다), 2로 끝나거나 `decision: "block"`을 낸 훅은 압축을 막는다. 그래서 Centaur의 `PreCompact` 훅은 무엇을 답했든 stdout에 아무것도 쓰지 않는다(`src/hooks/hook.js`의 `runHook`. 위 표). 출처: hooks.md "JSON output", "PostToolBatch decision control", "PermissionRequest decision control", "Exit code 2". `PreCompact`의 것은 hooks.md "PreCompact", "PreCompact output", "Exit code 0"(2026-12-19에 다시 읽음).
- `Interrupt`는 턴이 끊길 때(Esc, 거부, 되감기) 발화하고, 2.1.335부터 있다. 그런 턴에는 `Stop`이 돌지 않는다(§5의 표). 입력의 낱말은 위 표에 있다. `source`는 사람(`user`. 누가 보냈는지 말하지 않는 요청도), 다른 세션의 Claude(`session`), 훅·플러그인·권한 확인·서비스(`system`. `interrupt: true`를 낸 `PermissionRequest` 훅도)를 가른다. 훅 입력의 공통 필드에는 Claude Code의 판이 없다. 그래서 Centaur는 판을 레지스트리나 트랜스크립트의 `version`(§1)으로 읽고, 2.1.335를 `Interrupt`의 문턱으로 둔다(`src/core/version.js`의 `INTERRUPT_MIN_CLAUDE`). 출처: hooks.md "Interrupt", 공통 입력 필드(2026-12-14에 다시 읽음).
- `PreToolUse`는 `AskUserQuestion`·`ExitPlanMode`에도 걸리고, 그 입력에도 `tool_name`, `tool_input`, `tool_use_id`가 있다. 두 도구는 `allow`만으로는 답이 되지 않고 `updatedInput`과 함께여야 한다. 질문은 받은 `questions`를 그대로 두고 `answers`(질문 글을 열쇠로, 고른 라벨을 값으로)를 더한다. 여럿을 고르면 라벨을 `, `로 잇고, 라벨이 아닌 사람의 글(직접 쓴 답)도 값이 될 수 있다. Claude는 `answers`를 스스로 채우지 않는다. `updatedInput`은 Claude의 입력처럼 검증된다(모르는 키는 버리고, 도구가 거절하면 호출이 거부된다). 공통 출력의 `systemMessage`는 사용자에게 보이는 경고 줄이다. 출처: hooks.md "AskUserQuestion", "Tools that require user interaction", "JSON output", agent-sdk의 user-input.md "Support free-text input"과 typescript.md, changelog.
- `ExitPlanMode`의 입력에는 Claude Code가 `plan`(마크다운)과 `planFilePath`를 넣어 준다. `allowedPrompts`는 더는 쓰이지 않지만 v2.1.205 전에는 프롬프트로 Bash 권한을 청했다. 계획 모드에서도 `ExitPlanMode`의 `allow`와 `updatedInput`은 프롬프트 없이 돈다. 승인하면 계획 전의 권한 모드로 돌아간다는 문장은 `PermissionRequest` 길의 것이고, `PreToolUse` 길에서 승인한 뒤의 모드는 문서에 없다. 훅의 길에는 대화를 비우는 선택이 없다. 자동 모드에서 스킬·명령·서브에이전트의 훅이 낸 `allow`는 무시되지만 두 도구의 `allow`와 `updatedInput`은 2.1.345부터 동작하고, 플러그인 `hooks/hooks.json`의 훅은 그 제한 밖이다. 출처: hooks.md "ExitPlanMode", hooks-guide.md "Auto-approve specific permission prompts", permissions.md "Hook approvals in plan mode"·"Hook approvals in auto mode", agent-sdk typescript.md.
- 어떤 allow 규칙도, `PreToolUse`의 `allow`도 Claude Code가 알아본 중요 경로의 `rm`·`rmdir`을 승인하지 못한다. 중요 경로의 목록은 permission-modes.md의 "Which paths are critical", "Other targets", "The mounted drive prompt"에 있고, 상대 경로는 작업 디렉터리에서 센다. `PermissionRequest`의 `allow`가 그것을 승인하는지는 문서에 없다. 사람의 입력을 요구하는 도구의 프롬프트도 훅의 `allow`가 건너뛰지 못한다. 출처: permission-modes.md "Critical paths", hooks.md "Tools that require user interaction", permissions.md.
- `Bash`의 입력 필드는 `command`, `timeout`, `description`, `run_in_background`, `dangerouslyDisableSandbox`다. 출처: agent-sdk typescript.md `BashInput`.
- `asyncRewake: true`인 command 훅은 백그라운드에서 돌고, 종료 코드 2로 끝나면 Claude를 깨운다. stderr(비면 stdout)가 시스템 리마인더(사람이 보낸 메시지가 아니라 하네스가 대화에 넣는 맥락)로 Claude에게 간다. 세션이 쉬고 있어도 바로 깨운다(그냥 async 훅의 JSON 답은 다음 입력까지 기다린다). 실행마다 별도 프로세스가 생기고, 한 이벤트에 맞는 훅들은 병렬로 돈다. `asyncRewake`에는 `timeout`이 강제되고 그 최대값은 적혀 있지 않다. 시간이 다 된 훅은 취소되고 출력은 버려진다. `claude -p`는 끝날 때 아직 도는 async 훅을 죽이고 `cancelled`로 마감한다. `Interrupt`에서는 무시되고, `onFailure`는 백그라운드 훅에 효과가 없다. `Stop` 훅의 stdout이 비고 stderr에 `No such file`이나 `can't open`이 있으면 스크립트가 없는 것으로 보고 2를 비차단 오류로 읽는다. 출처: hooks.md "Command hook fields", "Limitations", "Timeouts"(2026-12-14에 다시 읽음), errors.md.
- changelog의 `asyncRewake` 줄: 2.1.287에서 스크립트가 없는 `asyncRewake` 훅이 계속 깨우던 것을 고쳤다. 2.1.333부터 빨리 2로 끝나기를 되풀이하는 훅의 깨움은 연달아 8번에서 멈춘다(`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`). 2.1.345에서 백그라운드 훅이 조용히 실패하던 것을 고쳐, 실패가 보이고 2로 끝난 async 훅의 메시지가 Claude에게 간다. Centaur는 이 2.1.345를 깨우기의 문턱으로 둔다(`src/core/version.js`의 `WAKE_MIN_CLAUDE`).
- 사용 한도 뒤 스스로 이어 가기: 2.1.234 이상, claude.ai 구독으로 로그인한 대화형 세션은 사용 한도로 멈추면 열린 세션에서 기다렸다가 한도가 풀릴 때 스스로 이어 간다. 기본은 켜짐이다. `autoContinueAtUsageLimit`은 관리 설정, `--settings` 플래그, 사용자 설정에서만 읽고, 그 셋이 정하지 않았는데 프로젝트나 로컬 설정이 이 키를 적으면 꺼진다. 이어 갈 때 Claude Code가 Claude에게 프롬프트를 넣고, 그 이어 감은 `UserPromptSubmit` 훅을 지난다(그 훅이 막으면 기다림이 끝난다). 알림은 `quota_auto_resume_fired`(이어 감), `quota_auto_resume_stale`(30분 넘게 잤으면 Enter를 기다림), `quota_auto_resume_disabled`(이어 가지 않고 기다림이 끝남)이고, 세 번 이어 간 뒤에는 멈춘다. Esc나 Ctrl+C로 기다림을 끊거나 이어 가지 않기를 고르면 알림이 오지 않는다. 풀림이 24시간 넘게 남았을 때(주간 한도 같은), Remote Control과 에이전트 팀 팀원 세션, 한 모델 계열의 한도에 걸렸는데 다른 계열의 모델로 도는 동안에는 스스로 기다리기 시작하지 않는다(사람이 `/rate-limit-options`에서 기다림을 고를 수 있다). `claude -p`와 백그라운드 세션에는 해당이 없다. 관제탑은 이 24시간을 스스로 이어 간다고 보는 조건으로 쓴다(`src/core/status.js`의 `AUTO_WAIT_MS`). 관제탑은 설정 파일만 읽으므로(§5의 관리 설정 파일과 같은 자리) `--settings` 플래그와 서버 관리 설정은 보지 못한다. 출처: interactive-mode.md "Wait for a usage limit to reset"·"Cancel the wait"·"Start a wait yourself", hooks.md "Notification"(셋 다 2026-12-14에 다시 읽음), settings-reference.md `autoContinueAtUsageLimit`.

아래 글머리는 0.5.3이 기대는 것이고, 모두 2026-12-19에 저장한 문서의 것이다.

- 백그라운드 훅(`async: true`, command 훅에만 있다). Claude Code는 훅 프로세스를 띄우고 기다리지 않는다. 그래서 `decision`·`permissionDecision`·`continue` 같은 결정은 효과가 없다(그것이 정할 일은 이미 지나갔다). 프로세스가 끝나면 JSON 답의 `additionalContext`와 `systemMessage`가 다음 대화 턴에 Claude에게 가고, 동기 훅의 `systemMessage`와 달리 둘 다 사람에게는 보이지 않는다. 세션이 쉬고 있으면 그 답은 다음 입력까지 기다린다. 백그라운드 `SessionStart`의 글이 그 훅에게서 Claude가 마지막으로 받은 글과 같으면 다시 넣지 않는다. 시작한 뒤에는 `timeout`을 적용하지 않고, `claude -p`는 끝날 때 아직 도는 것을 죽이고 `cancelled`로 마감한다. 백그라운드 훅의 `terminalSequence`는 쓰이지 않는다(§5). `async`는 `Interrupt`에서 무시된다. 대화형 세션은 시작할 때와 `/clear` 뒤에 동기 `SessionStart` 훅이 끝나기를 기다렸다가 사람의 프롬프트를 보낸다. 그래서 Centaur는 답할 것이 없는 `SessionStart`(`startup`·`clear`·`fork`)와 `SessionEnd`(`clear`·`resume`)만 백그라운드에 둔다(위 표, D103). 출처: hooks.md "Run hooks in the background"("How async hooks execute", "Limitations"), "SessionStart", "Command hook fields", "Emit terminal notifications".
- `PreToolUse`의 `additionalContext`는 `permissionDecision`과 따로 있는 칸이고, 문서는 그것을 결정에 묶지 않는다. 그래서 결정 없이 낸 `additionalContext`도 시스템 리마인더로 그 호출의 도구 결과 옆에 들어가 Claude가 다음 모델 요청에서 읽는 것으로 본다(화면에 대화 메시지로 보이지는 않는다). 결정이 없으므로 그 답은 호출을 허용하지도 막지도 않는다. 0.5.3의 턴 도중 지시는 이 길로 간다(통과하는 호출, 위 표). 이것이 모델에 닿는 것은 재지 않았다: 턴 도중의 주입으로 실측한 것은 같은 칸을 `PostToolBatch`에서 낸 것이다(위 실측표). 주입한 글은 트랜스크립트에 남는다(문서). 그 레코드가 `hookEvent: "PreToolUse"`인 `hook_additional_context`라는 것은 `PostToolBatch`의 실측 모양(§2)에서 미룬 추론이다. 출처: hooks.md "PreToolUse decision control", "Add context for Claude".
- `SessionStart`의 원천(입력의 `source`이자 매처의 값)은 `startup`(새 세션), `resume`(`--resume`, `--continue`, `/resume`), `clear`(`/clear`), `compact`(자동 · 수동 압축), `fork`(`--resume`·`--continue`에 `--fork-session`, `/fork`의 백그라운드 사본, `/branch`, 백그라운드로 옮긴 대화)다. `/clear`는 `reason: "clear"`인 `SessionEnd`로 앞 세션을 끝내고, 문서는 `fork`를 이미 있는 세션에서 갈라진 새 세션이라 부른다. 그래서 `clear`와 `fork`의 `SessionStart`는 새 세션 id로 온다고 본다(추론. 문서는 id를 말하지 않고, 재지 않았다). `resume`은 이미 있는 세션 id를 잇는다(`claude -p --resume`으로 같은 id에 이어 쓰는 것은 실측 332, §2). 입력의 `model`은 `/clear` 뒤처럼 빠질 수 있다. 매처는 글자로 갈린다: `compact|resume`·`clear|resume`은 정확한 이름의 목록이고, `^(?!(?:compact|resume)$)`는 JavaScript 정규식으로 읽혀 그 두 이름과 꼭 같지 않은 모든 값(문서에 없는 값, 앞으로 생길 값도)에 맞는다. 출처: hooks.md "SessionStart", "SessionStart input", "SessionEnd", "Matcher patterns".
- 훅 처리기의 `if`. 권한 규칙 문법의 규칙 하나(`Bash(git *)` 같은 것)로 그 처리기가 돌지를 거르고, 규칙을 잇는 문법은 없다. `PreToolUse`·`PostToolUse`·`PostToolUseFailure`·`PermissionRequest`·`PermissionDenied`·`PreSkillShellCommand`에서만 보고, 다른 이벤트에서는 `if`를 단 처리기가 돌지 않는다. Bash 명령에서는 앞의 `VAR=value`를 떼고 하위 명령마다(`$()`와 백틱 안도) 맞춰 보며, 명령 이름보다 많이 적은 패턴은 `$()`·백틱·`$VAR`가 있으면 그냥 돈다. Claude Code가 명령을 하위 명령으로 나누지 못하면 패턴 없이 처리기를 돌린다. 문서는 이 거르개를 최선의 노력이라 부르고 강제에는 권한 체계를 쓰라고 한다. 권한 규칙의 Bash 패턴은 복합 명령을 나누고 정해진 감싸개(`timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin`, zsh의 `noglob`)를 벗긴 뒤 Claude가 쓴 글에 맞추고, 같은 프로그램을 다른 꼴로 부른 것(`/usr/bin/curl …`, `sh -c '…'`, `git -C . push …`)에는 맞지 않는다. `if`도 그렇게 맞추는지는 문서가 따로 말하지 않는다(같은 문법이라는 것에서 미룬 추론). 같은 처리기를 여러 설정 파일에 두면 한 번 돌고, 플러그인과 스킬의 사본은 따로 돈다. 그 합치기가 `if`를 보기 전인지 뒤인지, 한 플러그인 안에서 `if`만 다른 처리기를 합치는지는 문서에 없다. 그래서 0.5.3의 `PreToolUse`는 `if`로 거르지 않는다(D103). 출처: hooks.md "Hook handler fields", "Common fields", "How `if` patterns match Bash commands", hooks-guide.md "Filter by tool name and arguments with the `if` field", permissions.md "Compound commands", "Wrappers", "What a Bash rule doesn't match".
- 디버그 로그. 측정 도구(`test/measure/perf-kit.mjs --parse-debug`)와 GUIDE의 [느릴 때 재 보기](GUIDE.md#느릴-때-재-보기)가 기댄다. `claude --debug-file <경로>`는 디버그 로그를 그 파일에 쓰고, `claude --debug`는 `~/.claude/debug/<session-id>.txt`에 쓴다. 어느 쪽도 터미널에는 찍지 않는다. 2.1.296부터 도구 이벤트, `UserPromptSubmit`, `SessionStart`, `Stop`과 다른 몇 이벤트의 command 훅은 끝날 때마다, 무엇을 찍었든 시간으로 끝나는 `Hooks:` 줄 하나를 남긴다. 그 줄은 이벤트 이름과 콜론 뒤의 매처 값(도구 이름 같은 것), 대괄호 안의 명령, 플러그인의 훅이면 그 플러그인, 끝난 꼴, 괄호 안의 시간을 차례로 단다: `Hooks: PostToolUse:Write [.claude/hooks/log-write.sh] finished with status 0 (31ms)`. 끝난 꼴은 그 밖에 `timed out after <N>ms`, `cancelled`, `moved to the background`, `failed to start`가 있다. `Notification`·`SessionEnd`·`PreCompact` 같은 이벤트의 command 훅은 시간 없는 `completed with status` 줄을 남긴다. 문서가 보이는 줄은 이 예 하나이고, 플러그인이 줄에 어떤 꼴로 서는지는 그 예에 없다. 측정 도구는 2.1.296을 `HOOK_TIMES_MIN_CLAUDE`로 두고, 읽지 못한 `Hooks:` 줄은 가린 모양만 남겨 센다. 실제 로그로는 재지 않았다. 출처: hooks.md "Debug hooks", changelog의 2.1.296("Improved `--debug` output for hooks: command hooks on tool calls, prompts, SessionStart and Stop now log their command, plugin, outcome and duration when they finish").
- `--settings <파일 또는 JSON>`은 그 세션 하나에만 키를 얹고 파일에 쓰지 않는다. 사용자·프로젝트·로컬 설정 위, 관리 설정 아래다. 관리·전역 설정의 키와 몇 사용자 설정 키(`prependPlugins` 같은 것)는 이 길로 정하지 못한다. 출처: settings.md "Change a setting for one session", "Settings precedence". `enabledPlugins`가 그 정하지 못하는 키에 드는지는 그 절이 말하지 않는다(키마다의 목록은 settings-reference에 있고, 저장하지 않았다). 그래서 `{"enabledPlugins": {"centaur@centaur-tower": false}}`를 준 세션에서 이 플러그인만 빠진다는 것은 추론이다: 같은 키를 폴더의 `.claude/settings.json`에 두어 사용자 범위의 플러그인이 빠진 것은 위 Windows 실측표(347)이고, 더 높은 층이 같은 키를 이긴다는 것은 이 문서다. `--settings`로는 재지 않았다. 받은 폴더의 `test/measure/plugins-off.json`이 그 파일이다.

### 아직 재지 않은 것

관제탑이 기대지만 아무도 재지 않은 Claude Code의 동작이다. 잴 단계는 `test/measure/live-claude.mjs`의 것이고, 결과가 들어오면 이 표의 줄을 실측으로 옮긴다([VERIFICATION](VERIFICATION.md#실측-시나리오)).

| 무엇 | 관제탑이 그동안 하는 것 | 잴 단계 |
|---|---|---|
| 깨운 글이 트랜스크립트의 어느 레코드로 남는지 | 사람이 친 모양 밖의 모든 모양에서 읽는다(§2의 깨운 글이 남는 레코드, 추론) | `wake-record` |
| 대기자의 종료 2가 쉬는 세션에 새 턴을 여는지. `claude -p`가 백그라운드 작업을 기다리는 동안에도 그런지 | 문서대로 연다고 본다 | `wake-rewake`(`-p`), `m-wake-idle`(대화형) |
| 깨운 턴에서 `UserPromptSubmit`이 도는지, 돈다면 그 `prompt`에 깨운 글이 있는지 | 훅이 `prompt`의 깨운 글이 이름 댄 항목 id를 보내면, 넘겨준 뒤 온 그 id를 그 항목의 깨운 턴이 열린 증거로 본다. 그 밖의 `UserPromptSubmit`(사람의 것, 알림이 연 턴의 것. 위 실측표)은 모두 다른 턴의 것으로 보아, 그 뒤의 응답이나 훅 지점을 깨움의 증거로 쓰지 않는다. 그래서 깨운 턴의 `UserPromptSubmit`에 깨운 글이 없거나, 깨운 턴이 그것을 내지 않는데 그 턴의 흔적보다 사람의 프롬프트가 먼저 오면, normalize가 트랜스크립트에서 깨운 글을 읽지 못하는 한 넘긴 지시는 넘긴 지 1분(`WAKE_CONFIRM_MS`)이 지나고 세션이 다시 쉴 때 미확인으로 돌아온다 | `wake-deliver`·`m-wake-idle`이 곁에 남기는 `wokeWithPrompt`(도는지만). `prompt`에 깨운 글이 있는지는 따로 재지 않는다 |
| `Stop` 훅이 그 턴의 마지막 답 레코드가 디스크에 쓰이기 전에 시작할 수 있는지. 문서는 훅이 발화한 때 `transcript_path`에 그 턴의 최근 메시지가 아직 없을 수 있다고 한다(위) | 걸린 때보다 새 답 레코드를 보면 대기자를 닫는데, 걸린 뒤 5초(`WAKE_SETTLE_MS`) 안에 새 턴을 여는 레코드(그 `Stop`이 답한 프롬프트는 빼고) 없이 보인 답은 그 `Stop`의 늦게 쓰인 답으로 본다 | `wake-order` |
| 대기자의 부모 프로세스(`process.ppid`)가 Claude Code 프로세스인지 | 레지스트리의 `pid`에 견주어, 그 프로세스가 다른 세션으로 옮겨 간(`/clear`, `/resume`) 대기자를 닫는다 | `wake-ppid` |
| 같은 `Stop`의 두 훅(병렬로 돈다)이 같은 `last_assistant_message`를 받는지 | 두 `endKey`로, 대기자가 온 `Stop`이 지시를 내줘 턴을 이어 간 그 `Stop`인지 가른다 | `wake-endkey` |
| 43,500초의 `timeout`을 받아들이는지, 시간이 다 돼 취소된 대기자가 터미널에 실패 줄을 남기는지, 연달아 8번의 상한이 몇 분 기다렸다 2로 끝나는 대기자에도 세어지는지, stderr로 넘긴 긴 글이 잘리는지, `/clear` 뒤에 옛 대기자가 살아 있는지 | 대기자는 시간이 다 되기 전에 스스로 0으로 끝나고, 한 번에 4,500자까지만 넘기며, 사람의 프롬프트 없이 깨움이 7번 이어지면 화면이 경고한다 | `wake-long`, `wake-eight`, `m-wake-window`, `m-wake-long-idle`, `m-wake-clear` |
| `continue: false` 뒤에 `Stop` 훅이 도는지, 레지스트리의 `idle`과 그 `Stop` 가운데 무엇이 먼저인지, 그 뒤 트랜스크립트에 무엇이 남는지, 결과 JSON의 `stop_reason` | 둘 다인 경우에 맞게 판정한다. 라이브 레지스트리 없이는 효과가 있었던 멈춤도 보통 확인하지 못한다 | `stop-between`, `stop-pretool`, `m-stop-interactive` |
| 관제탑의 멈춤 뒤에 `Interrupt`가 오는지, 온다면 `source: "system"`인지(문서는 `interrupt: true`를 낸 `PermissionRequest` 훅의 멈춤을 `system`이라 한다) | 멈춤이 걸려 있으면 `source`와 상관없이 그 턴을 멈춘 턴으로 본다. 그 밖에는 `source: "user"`인 것만 그렇게 본다 | `stop-permission` |
| 프롬프트 레코드나 레지스트리의 `busy`가 `UserPromptSubmit` 훅보다 먼저 쓰이는지 | 턴 끝 보고가 닿지 않은 멈춤은 사람의 다음 프롬프트가 쉼 위에서 오면 끝낸다. 프롬프트가 먼저 쓰이면 이 규칙은 발동하지 않는다 | 따로 없음 |
| 앵커를 단 `PreToolUse` 매처에 `Monitor`의 명령이 걸리는지, `Agent`·`Workflow` 호출에서 `PreToolUse`가 발화하는지와 그 `tool_input`의 모양, 2.1.335보다 낮은 Claude Code가 `Interrupt`를 적은 `hooks.json`을 받아들이는지 | 게이트는 셸이 아닌 도구를 입력 전체의 JSON으로 읽는다 | `brake-agent`, 무료 단계의 `claude plugin validate` |
| 자동 모드에서도 Claude Code가 사람에게 남기는 확인(명시한 ask 규칙, 중요 경로의 `rm`, 샌드박스 밖 재시도, 보호 경로, `requiresUserInteraction` MCP 도구, 조직 커넥터의 ask)에 `PermissionRequest` 훅의 `allow`가 존중되는지 | MCP 도구 전부와 중요 경로의 `rm`으로 읽히는 지우기는 카드에 올리지 않고 터미널에 둔다 | `--manual`의 답하기 단계 |
| `PreToolUse` 길에서 계획을 승인한 뒤의 실제 권한 모드 낱말, `PermissionRequest`의 답과 터미널 대화상자의 관계 | 계획 카드는 승인 뒤의 모드를 단정하지 않는다 | `m-answer-plan-approve`, `m-answer-permission-dialog` |
| 통과하는 `PreToolUse`가 결정 없이 낸 `additionalContext`가 모델에 닿는지, 트랜스크립트에 어떤 레코드로 남는지 | 닿는다고 보고 턴 도중 지시를 그 길로 내준다. 메인 트랜스크립트의 `hook_` 첨부에서 그 표식을 보기 전에는 전달됐다고 하지 않는다(§2의 `attachment`). 그 첨부는 늦어도 그 호출의 결과와 함께 쓰인다고 보아, 그 턴이 끝났다는 말을 듣기 전에는 다시 내주지 않는다([ARCHITECTURE의 지시](ARCHITECTURE.md#지시) 7). 턴이 끝난 뒤에 쓰이면 지시가 두 번 갈 수 있다 | `mid-turn`(턴 도중 지시가 다음 호출의 `PreToolUse`에서 첫 시도에 전달되면 통과, 모델이 따랐는지는 곁에 적는다), `--only if`의 (f) |
| Claude Code가 훅 처리기의 `if`를 Bash 명령에 어떻게 적용하는지: 처리기 합치기와 `if`의 차례, 나누지 못한 명령에 처리기를 몇 개 띄우는지, 다르게 쓴 이름과 감싼 모양을 놓치는지 | `if`를 쓰지 않는다. `PreToolUse` 훅은 매처에 맞는 호출마다 한 번 돈다 | `--only if`의 (a)–(e) |
| `clear`·`fork`의 `SessionStart`가 새 세션 id로 오는지, 매처가 백그라운드 묶음과 기다리는 묶음을 문서대로 고르는지, 백그라운드 훅이 Windows에서 어떻게 도는지 | 새 id로 본다: 그 `SessionStart`는 관제탑에 아무것도 알리지 않고, 인덱스는 `resume`의 것만 세션의 끝으로 센다 | 따로 없음 |
| `PreCompact`의 stdout이 압축 요약의 지시가 되는지, 실제 `/compact <초점>`에서 `custom_instructions`가 그 글인지 | stdout을 비워 둔다. `custom_instructions`가 빈 글이 아니면 그 뒤의 `SessionStart(compact)`에서 북극성을 넣지 않는다 | 따로 없음 |
| `SessionStart`·`UserPromptSubmit`의 `systemMessage`가 대화형 터미널에 보이는지, 자동 압축 뒤에도 `SessionStart(compact)`가 오는지(수동 `/compact`는 위 실측표) | 북극성을 넣을 때마다 경고 줄 하나를 낸다. 보이지 않아도 텔레메트리의 `NorthStar` 줄은 남는다. 자동 압축 뒤에 오지 않으면 그 압축 뒤에는 북극성이 들어가지 않는다 | 따로 없음 |

### 플러그인 배포

이 플러그인을 마켓플레이스로 받아 오는 길이다. 2026-12-14에 code.claude.com의 plugins/cli-reference, plugins/install, plugins/org, plugins/loading, github-enterprise-server를 읽은 것이고, README의 기본 길(`owner/repo`로 더하고 사용자 범위에 설치)과 의존성 설치만 2026-12-15에 실제 Windows 데스크톱에서 돌렸다.

| 사실 | 등급 |
|---|---|
| `claude plugin marketplace add d-j-lee/centaur-tower` 다음 `claude plugin install centaur@centaur-tower`가 사용자 범위에 설치한다. 사용자 설정에 `extraKnownMarketplaces.centaur-tower`(`{"source":"github","repo":…}`)와 `enabledPlugins["centaur@centaur-tower"]: true` 두 항목이 생기고, 사본은 `%USERPROFILE%\.claude\plugins\cache\centaur-tower\centaur\0.5.1\`, `installed_plugins.json`의 `gitCommitSha`는 main의 그 판 병합 커밋, 마켓플레이스의 클론은 `plugins\marketplaces\centaur-tower\`였다. 더하는 중에 `Files may be in use. Retrying for up to 20 seconds…`가 한 번 찍히고 성공했다 | 실측 347 (Windows) |
| 플러그인 루트에 `package.json`과 지원하는 잠금 파일(`package-lock.json`, `npm-shrinkwrap.json`, `bun.lock`)이 함께 있으면 Claude Code가 사본에 의존성을 설치한다. 설치할 때, 새 판으로 갱신할 때, 켠 플러그인의 사본이 없는 채 세션이 시작할 때 돈다. 끄는 설정이나 환경 변수는 없고, 설치가 실패하거나 60초를 넘으면 플러그인은 그대로 실리되 그 패키지가 필요한 부분이 돌지 않을 수 있다. 이 저장소는 런타임 의존성이 없지만 개발용 `devDependencies`(playwright, playwright-core, `@xterm/*`)가 사본의 `node_modules`에 약 22 MB로 설치됐다(사본 약 38 MB). 잠금 파일의 이름은 `plugin-dependencies`였다. devDependencies를 설치하는지는 문서에 없다 | 문서(plugins/loading "Node.js package dependencies", 2026-12-15에 읽음) · 실측 347 (Windows) |
| `claude plugin marketplace add`는 GitHub 저장소를 `owner/repo`로 받는다. `owner/repo#ref`(또는 `owner/repo@ref`)는 그 ref에 고정하고, 가지나 태그의 ref면 갱신이 그 ref의 최신 커밋까지만 간다. git URL(`https://…/<repo>.git#ref`, SSH `user@host:path#ref`), 로컬 디렉터리나 `marketplace.json` 파일, 호스팅된 JSON의 https URL도 받는다 | 문서(plugins/cli-reference, plugins/install). `#ref`는 돌려 보지 않았다 |
| `owner/repo` 줄임은 언제나 github.com을 가리킨다. GitHub Enterprise Server에 둔 마켓플레이스는 전체 git URL(`https://<호스트>/<owner>/<repo>.git`)로 더한다 | 문서(github-enterprise-server) |
| 비공개 저장소는 그 기기에 이미 있는 git 자격으로 받고 묻지 않는다. HTTPS는 자격 도우미가, SSH는 암호 없는 키와 `known_hosts`가 있어야 한다 | 문서(plugins/install) |
| 저장소의 `.claude/settings.json`에 `extraKnownMarketplaces`와 `enabledPlugins`를 두면 그 저장소에서 일하는 사람들에게 플러그인을 권한다. `extraKnownMarketplaces`는 그 사람이 믿은 폴더에서만 든다. 대화형 세션은 작업 공간 신뢰 대화상자를 받아들인 뒤에 마켓플레이스를 등록하고, `claude -p`는 이미 대화형으로 믿었거나 `~/.claude.json`에 신뢰 표시를 둔 폴더에서만 든다. 믿지 않은 폴더에서는 말없이 무시한다(클라우드 세션은 아래 [클라우드 세션의 플러그인](#클라우드-세션의-플러그인)). 저장소의 `enabledPlugins`는 플러그인을 설치하지 않는다. 마켓플레이스가 등록된 뒤 각자 `claude plugin install <플러그인>@<마켓플레이스> --scope project`를 쳐야 하고, 그 전에는 `/plugin`의 Errors 탭에 `isn't installed here`로 끝나는 줄이 보일 수 있다. 이 설치는 클론마다 다시 하고, `--scope user`로 하면 그 사람의 모든 프로젝트에 든다. `--scope`는 명령이 쓰는 설정 파일을 정한다(`user`는 `~/.claude/settings.json`, `project`는 `.claude/settings.json`, `local`은 `.claude/settings.local.json`). 저장소를 받는 모두에게 나누려면 `--scope project`로 설치하고 `.claude/settings.json`을 커밋한다. 이렇게 저장소로 나눈 플러그인은 그 폴더를 믿은 뒤에야 실리고, 상위 폴더를 믿거나 `-p`로 도는 것으로는 모자란다 | 문서(plugins/org "Require plugins per repository", plugins/cli-reference "plugin install", plugins/loading "Find where a plugin is enabled"·"Enabled in project settings but not installed"·"Trust check and component limits for repository plugins") |
| 관리 설정의 `strictKnownMarketplaces`(별칭 `allowedMarketplaces`)는 플러그인을 받아 올 수 있는 마켓플레이스 원천의 허용 목록이다. `[]`는 공식 마켓플레이스까지 모든 원천을 막고, `github` 원천은 언제나 github.com으로 센다. 목록에 맞지 않는 원천은 더할 수 없고, 이미 설치한 플러그인도 원천이 맞지 않으면 세션을 시작할 때 실리지 않는다. 막을 원천은 `blockedMarketplaces`에 적고, 허용 목록보다 먼저 본다. 관리 설정은 서버 관리 설정, MDM, `managed-settings.json`으로 온다 | 문서(plugins/org) |

### 플러그인 갱신

설치한 플러그인의 사본이 놓이는 자리는 §1의 `plugins/cache/…`다.

| 사실 | 등급 |
|---|---|
| 이 저장소 같은 제3자 마켓플레이스는 자동 갱신이 기본으로 꺼져 있다. `/plugin`의 Marketplaces 탭에서 켜거나 `extraKnownMarketplaces` 항목에 `"autoUpdate": true`를 둔다. 관리 설정의 항목이 이 값을 정하면 사용자는 바꾸지 못한다. 모든 플러그인을 한 번에 올리는 명령은 없다 | 문서(plugins/install, plugins/loading, plugins/org, 2026-12-14에 읽음). 돌려 보지 않았다 |
| `claude plugin update --help`는 갱신을 적용하려면 다시 시작해야 한다고 말한다(`restart required to apply`) | 실측 337 (도움말) |
| 실행 파일에 `Start a new session or run /reload-plugins`라는 문구가 있다 | 337 실행 파일의 문자열. 돌려 보지 않았다 |
| 매니페스트가 `"version"`을 고정하면 그 문자열이 바뀔 때까지 갱신은 사본을 바꾸지 않는다(`<name> is already at the latest version (<version>).`). 이 플러그인은 `.claude-plugin/plugin.json`에 판을 적으므로, 판을 올린 커밋이 나가야 사용자가 새 훅을 받는다 | 문서(code.claude.com plugins/loading, 2026-12-05에 읽고 2026-12-14에 plugins/install과 함께 다시 읽음) |
| 열린 세션에서 `/reload-plugins`가 훅을 새 사본의 경로로 바꾼다(모니터는 세션을 다시 시작해야 한다) | 문서(같은 곳). 돌려 보지 않았다 |
| `/reload-plugins` 뒤에 `SessionStart`가 다시 발화하는지 | 재지 못함 |
| `claude plugin uninstall <플러그인>@<마켓플레이스>`가 한 범위(기본 `user`)에서 플러그인을 지운다. `claude plugin marketplace remove <마켓플레이스>`를 마지막 범위에서 치면 그 마켓플레이스의 캐시를 지우고 거기서 설치한 플러그인도 모두 지운다 | 문서(code.claude.com plugins/cli-reference, 2026-12-07에 읽음). 돌려 보지 않았다 |
| 반쯤 갱신된 사본처럼 훅이 제 모듈을 불러오지 못해 표준 입력을 읽지 않고 0으로 끝날 때 Claude Code가 그것을 어떻게 받는지 | 재지 못함 |
| 스킬 본문에 적은 `${CLAUDE_PLUGIN_ROOT}`는 Claude Code가 그 플러그인 사본의 디렉터리로 바꿔 모델에 넘긴다. Bash 도구의 환경 변수로는 없고, Windows에서도 `/`로 쓴다. 이 플러그인의 스킬은 PATH에 `centaur`가 없으면 `node "${CLAUDE_PLUGIN_ROOT}/bin/centaur.js"`를 돌리라고 적는다 | 문서(code.claude.com plugins-reference의 환경 변수 절. 물결 B의 검증자가 읽었다). 돌려 보지 않았다 |

### 클라우드 세션의 플러그인

claude.ai/code의 클라우드 세션(Anthropic이 띄우는 컨테이너)에 플러그인이 들어가는 길이다. 모두 2026-12-06에 code.claude.com의 cloud-environments, plugins/install, plugins/loading, plugins/components를 읽고, 다른 에이전트가 같은 문장을 다시 찾아 확인했다. 어느 것도 돌려 보지 않았다.

| 사실 | 등급 |
|---|---|
| 클라우드 세션은 저장소의 `.claude/settings.json`이 `extraKnownMarketplaces`에 적은 마켓플레이스를 더하지 않는다. 그러려면 작업 공간 신뢰 대화상자가 있어야 하는데 그 세션은 띄우지 않는다 | 문서(cloud-environments, plugins/loading) |
| 같은 파일의 훅과 권한 규칙은 저장소가 하나인 세션에서 넘어간다 | 문서(cloud-environments) |
| 클라우드 세션에서 플러그인을 쓰려면 claude.ai 계정(claude.ai/customize/plugins)에 더하고 새 세션을 연다. 계정의 플러그인은 세션을 시작할 때 받는다. 그 화면에서 목록의 플러그인을 고르거나, 마켓플레이스를 더하거나, 플러그인을 올린다. 어떤 출처의 마켓플레이스를 받는지는 문서가 말하지 않는다 | 문서(plugins/install, plugins/loading) |
| 내 컴퓨터에 user나 local 범위로 설치한 플러그인은 클라우드 세션에 없다 | 문서(plugins/install) |
| 계정에서 받은 플러그인의 훅이 클라우드 세션에서 도는지 | 문서가 말하지 않는다(터미널 세션에서는 훅까지 불린다고만 한다). 재지 못함 |
| 플러그인의 스킬은 `/<플러그인>:<스킬>`로 부른다(이 플러그인이면 `/centaur:glance`). 설명이 요청과 맞으면 Claude가 스스로 불러 쓰기도 한다 | 문서(plugins/install, plugins/components) |

## 4. 실행 중 세션에 말 걸기

실행 중인 세션에 바깥에서 말을 넣는 길은 다음과 같다.

| 길 | 보내는 쪽 | 조건 | 등급 |
|---|---|---|---|
| 훅의 컨텍스트 주입 | 세션이 훅 지점에서 실행하는 프로세스 | 컨텍스트를 받는 훅(Centaur가 쓰는 것은 `SessionStart`, `UserPromptSubmit`, 통과하는 `PreToolUse`)이나 차단 사유를 받는 `Stop`이 발화할 때만. 턴이 끝나 쉬는 세션에서는 다음 프롬프트가 들어올 때까지 이런 훅이 발화하지 않는다. 훅 가운데 쉬는 세션에 턴을 여는 것은 다음 줄의 깨움뿐이다 | 실측 (§3). 턴 도중의 주입으로 실측한 것은 `PostToolBatch`의 것이고 `PreToolUse`의 것은 문서. 쉬는 세션의 한계는 문서 |
| `asyncRewake` 훅의 종료 코드 2 | 세션이 `Stop`에서 띄운 백그라운드 훅 프로세스(Centaur의 깨우기 대기자) | `Stop`으로 끝난 턴 뒤, 그 훅의 `timeout` 안. 대화형 세션, 또는 `claude -p`가 백그라운드 작업을 기다리는 동안. stderr(비면 stdout)가 시스템 리마인더로 Claude에게 가고 새 턴이 열린다. 2로 끝난 백그라운드 훅의 메시지가 Claude에게 가는 것은 2.1.345부터다 | 문서(§3). 재지 않았다(§3의 [아직 재지 않은 것](#아직-재지-않은-것)) |
| 세션의 inbox 소켓 | 같은 머신의 다른 Claude Code 세션(`SendMessage`), 그리고 세션 자신의 자식 프로세스(훅, Bash 명령). 소켓 경로는 훅과 Bash에 `CLAUDE_CODE_MESSAGING_SOCKET`으로 주어진다 | 2.1.224 이상(네이티브 Windows는 2.1.234 이상). 턴 중이면 도구 호출 사이에, 쉬는 중이면 새 턴으로 전달된다. 다른 세션의 메시지와 자식으로 확인되지 않은 프로세스의 메시지는 수신 설정 `crossSessionInbound`(전달·보류·거부)를 거친다. 본문의 `/compact` 같은 명령은 실행되지 않는다 | 문서. 남는 레코드는 재지 못했다(§2의 `peer`는 서브에이전트의 보고에서 본 것) |
| 채널 (`--channels`) | 세션에 붙인 MCP 서버 | 리서치 프리뷰. 세션을 `--channels`로 시작해야 하고 Anthropic 인증이 필요하다. Team·Enterprise는 조직이 켜야 한다 | 문서 |
| `claude --resume <session> "prompt"` | 셸 | 대상이 아직 도는 백그라운드 세션이면 프롬프트가 그 세션의 다음 턴으로 가고 터미널이 그 세션에 붙는다. 입출력을 파이프로 잇거나 `--output-format json`, `--max-turns` 같은 플래그가 있으면 아무것도 보내지 않고 상태 1로 끝난다 | 문서 |
| `claude --cloud <session-id> -p "message"` | 셸 | 클라우드 세션의 대기열에 메시지를 넣는다 | 문서 |

Centaur의 지시는 이 가운데 훅 주입과, 깨우기를 켰을 때(`wake.enabled`, 기본 꺼짐) `asyncRewake`의 깨움만 쓴다([DECISIONS](DECISIONS.md) D2, D93, D94). 닫힌 세션을 다시 여는 길은 §7의 딥 링크다.

## 5. 상태 줄과 터미널 신호

상태 줄과 탭의 진행 표시([ARCHITECTURE의 한눈과 상태 줄](ARCHITECTURE.md#한눈과-상태-줄))가 기대는 사실이다. 이 절의 **코드 334**는 2.1.334 실행 파일에 든 JavaScript에서 읽은 것이다. 돌려 보지 않았으므로 실측이 아니고, 문서에 없는 것도 있다.

### 상태 줄 (`statusLine`)

| 사실 | 등급 |
|---|---|
| 설정의 `statusLine`(`type: "command"`, `command`, `padding`, `refreshInterval`)이 명령을 정한다. 명령은 표준 입력으로 세션의 JSON 하나를 받고, 표준 출력의 줄마다 상태 줄의 한 행이 된다. ANSI 색과 OSC 8 링크를 쓸 수 있다 | 문서 |
| 입력의 키: `session_id`, `session_name`, `prompt_id`, `transcript_path`, `cwd`, `model`(`id`, `display_name`), `workspace.*`, `version`, `output_style`, `cost.*`(비용, 걸린 시간, 더하고 뺀 줄 수), `context_window.*`(`context_window_size`, `used_percentage` 등), `exceeds_200k_tokens`, `prompt_cache`, `fast_mode`, `effort.level`, `thinking`, `rate_limits`(`five_hour`·`seven_day`·`spend_limit`의 `used_percentage`와 초 단위 `resets_at`), `vim`, `agent`, `pr`(`number`, `url`, `review_state`, `kind`), `worktree.*` | 문서, 코드 334 |
| `rate_limits.spend_limit`은 Claude 앱 게이트웨이가 지출 한도를 둔 때의 것이다. `resets_at`은 그 한도의 기간이 초기화되는 시각이고, 함께 올 수 있는 `period`는 "the period the limit covers, one of `daily`, `weekly`, or `monthly`"다(`used_usd`·`limit_usd`와 함께 Claude Code와 게이트웨이가 2.1.284 이상일 때, 없을 수 있다). 그래서 한도가 풀리는 때는 한 달까지 멀 수 있다. 출처: https://code.claude.com/docs/en/statusline.md (2026-12-07에 읽음) | 문서. 트랜스크립트의 속도 제한 중단(§2)이 이런 한도의 풀림을 싣는지는 재지 못함 |
| 문서에 없는 키 셋: `scratchpad_dir`, `workspace.cloud_dir`, `remote.session_id` | 코드 334 |
| 입력에 권한 모드, 권한 프롬프트가 열렸는지, 턴이 도는지는 없다 | 코드 334 |
| 없을 수 있는 키: `session_name`(이름도 자동 제목도 없을 때), `prompt_id`(첫 입력 전), `effort`(모델이 지원하지 않을 때), `pr`(열린 PR이 없을 때), `worktree`(워크트리 세션이 아닐 때), `rate_limits`(구독이나 지출 한도를 둔 게이트웨이가 아닐 때와 첫 응답 전. 창마다 따로 없을 수 있고, `resets_at`이 지난 창은 빠진다). 첫 응답 전에는 값이 `null`일 수 있다 | 문서 |
| 다시 부르는 때: 세션이 시작하거나 이어질 때, 새 assistant 메시지, `/compact`가 끝날 때, 권한 모드나 vim 모드가 바뀔 때, `command`가 바뀔 때, `refreshInterval`(1초 이상)마다, 지난번 입력의 한도 창이 `resets_at`에 닿거나 프롬프트 캐시가 `expires_at`에 닿을 때 | 문서 |
| 그 밖에 코드에서 다시 부르는 때: assistant 메시지 레코드마다(바쁜 턴에서는 내용 블록마다), 토큰 사용량, 터미널 크기, 모델·effort·fast mode·thinking·PR·작업 디렉터리·세션 이름·원격 세션의 이름과 주소와 비용이 바뀔 때 | 코드 334 |
| 갱신을 300ms 모아 한 번 부르고, 새 갱신이 오면 돌던 명령을 취소한다. 세션이 쉬면 부를 사건이 없어서, 쉬는 동안 바뀌는 것은 `refreshInterval`로만 보인다 | 문서, 코드 334 |
| 그래서 상태 줄은 assistant 메시지 뒤에 돈다. 도구 결과, 프롬프트, 첨부, 시스템 레코드는 위의 두 목록에 없어, 그 레코드 때문에 다시 부르지는 않는다(`/compact`의 끝처럼 목록에 있는 사건이 함께 오면 부른다). 관제탑은 이것으로 intake가 아직 세션을 말하는지 정한다: 메인 트랜스크립트의 마지막 assistant 레코드보다 30초 넘게 앞서 쓰인 intake를 낡았다고 본다. 지금 살아 있는 프로세스가 시작하기(레지스트리의 `startedAt`, §1) 전에 쓰인 intake도 이전 프로세스의 것이라 쓰지 않는다([ARCHITECTURE의 상태 줄이 받는 것](ARCHITECTURE.md#상태-줄이-받는-것)) | 돈다는 쪽은 문서, 코드 334. 다시 부르지 않는다는 쪽은 두 목록에서 미룬 추론. 어느 쪽도 살아 있는 CLI에서 재지 못했다(이 표의 마지막 줄) |
| `refreshInterval`(초, 1 이상)은 사건으로 부르는 것을 대신하지 않고 그에 더해 정해진 주기로 다시 부른다. 문서는 그 타이머를 사건과 따로 적을 뿐 세션의 상태에 묶지 않는다. 그래서 그 값을 준 상태 줄은 쉬는 세션에서도, 훅이 턴을 잡고 있어 사건이 없는 동안에도 주기마다 돌고, 일하는 세션에서는 메시지마다의 실행에 주기의 실행이 더해진다. 열린 세션 하나가 1분에 `60 ÷ 주기`번 더 띄우는 셈이다. Centaur의 `--setup`은 10을 쓴다(D108) | 문서(statusline.md "Manually configure a status line", "When the status line updates", 2026-12-19에 읽음). 훅이 턴을 잡고 있는 동안에도 돈다는 것은 거기서 미룬 것이다. 살아 있는 CLI에서 재지 않았다 |
| 폭은 `COLUMNS`, 높이는 `LINES`로 준다. 명령은 터미널에 붙어 있지 않다. 양옆 간격 때문에 폭보다 4칸 좁게 써야 `…`로 잘리지 않는다 | 문서 |
| 명령이 0으로 끝나야 출력이 보인다. 0이 아니거나 출력이 없으면 상태 줄이 빈다. 느린 명령은 끝날 때까지 갱신을 막는다 | 문서 |
| 도움말 메뉴와 권한 프롬프트가 떠 있는 동안 상태 줄은 숨는다. 전체 화면 렌더링이 아니면 알림이 같은 행을 나눠 쓴다 | 문서 |
| 작업 공간 신뢰를 받기 전에는 돌지 않는다(설정 파일의 훅과 같은 규칙) | 문서 |
| Windows에서는 Git Bash가 있으면 Git Bash로, 없으면 PowerShell로 돈다. Git Bash는 따옴표 없는 역슬래시를 이스케이프로 먹으므로 문서는 `command`의 경로를 슬래시로 쓰라고 한다 | 문서 |
| Git Bash를 찾는 차례: `CLAUDE_CODE_GIT_BASH_PATH`(절대 경로이고, 있고, 이름이 `bash.exe`·`sh.exe`·`bash`·`sh`일 때. 아니면 없는 것처럼 무시한다), `C:\Program Files\Git\bin\bash.exe`, `C:\Program Files (x86)\Git\bin\bash.exe`, PATH의 `git` 옆(`<git>\..\..\bin\bash.exe`). 명령은 `-c`로 준다 | 변수는 문서, 차례는 코드 334 |
| Git Bash가 없을 때의 PowerShell: `C:\Program Files\PowerShell\7\pwsh.exe`, `…\7-preview\pwsh.exe`, `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe` 가운데 먼저 있는 것. `-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command`로 준다. `CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY=1`이면 `-ExecutionPolicy Bypass`를 뺀다. Windows에서 `SHELL`은 고르는 데 쓰지 않는다 | 변수는 문서, 차례와 인자는 코드 334 |
| `statusLine`은 어느 설정 파일에나 둘 수 있다(사용자, 프로젝트, 로컬, 관리) | 문서 |
| 설정은 사용자 → 프로젝트 → 로컬 → `--settings` 플래그 → 관리 설정의 차례로 합치고 뒤의 것이 이긴다. 그래서 효력이 있는 `statusLine`은 관리 설정, 플래그, 로컬, 프로젝트, 사용자의 차례로 먼저 있는 것이다 | 코드 334 |
| 관리 설정 파일은 macOS `/Library/Application Support/ClaudeCode`, Windows `C:\Program Files\ClaudeCode`, 그 밖에 `/etc/claude-code`의 `managed-settings.json`과 `managed-settings.d/`의 파일들이다 | 코드 334 |
| 관리 설정 문서가 여럿일 때 어느 것의 `statusLine`이 이기는지, 서버 관리 설정과 MDM 정책의 `statusLine` | 재지 못함. `centaur doctor --integrations`와 `--setup`은 `managed-settings.json`을 먼저, 그다음 `managed-settings.d/`의 `.json`을 이름 차례로 보고, 파일이 아닌 출처와 `--settings` 플래그는 보지 못한다 |
| `disableAllHooks`(관리 설정 밖)나 `allowManagedHooksOnly`(관리 설정)가 켜지면 관리 설정의 `statusLine`만 돈다 | 문서. `doctor`는 이 두 키를 보지 않는다 |
| 화면에 그려진 상태 줄과 그것을 부르는 시각 | 재지 못함. pty에서 대화형 세션을 세 번 띄웠다(334). 두 번은 첫 실행 화면(테마, 보안 안내, 기본값이 "No, exit"인 신뢰 대화상자)에서 멈췄다. 세 번째는 신뢰를 받아 시작했고 `SessionStart` 훅이 발화했지만(§3), 시작 안내와 대화상자가 화면을 잡고 있었고 그 뒤 52초 동안 상태 줄 명령은 한 번도 불리지 않았다 |

### 터미널 신호 (`terminalSequence`)

| 사실 | 등급 |
|---|---|
| 훅이 JSON 출력에 `terminalSequence`를 넣으면 Claude Code가 자기 터미널 쓰기 경로로 그 시퀀스를 낸다. 모든 이벤트가 받고, 출력을 버리는 `Notification`과 `StopFailure`에서도 낸다 | 문서 |
| API 오류로 턴이 끝나면 `Stop` 대신 `StopFailure`가 턴마다 한 번 발화한다. 입력에 `error`(`rate_limit`, `server_error` 같은 종류), `error_details`, `last_assistant_message`(오류 문구)가 있다. 사람이 끊은 턴(Esc)에서는 `Stop`이 발화하지 않는다 | 문서 |
| 받는 것은 OSC `0`·`1`·`2`(제목), `9`(iTerm2·ConEmu·Windows Terminal·WezTerm의 알림, `9;4` 작업 표시줄 진행 포함), `99`(Kitty), `777`(urxvt·Ghostty·Warp)과 맨 BEL뿐이다. BEL이나 ST로 끝낸다. 목록 밖의 것(CSI, OSC 8, OSC 52 따위)이 섞이면 필드 전체를 버린다 | 문서 |
| 대화형 세션에서 인터페이스가 열려 있을 때만 낸다. `-p`와 Agent SDK에서는 무시하고, 백그라운드(`async`) 훅에서는 낼 수 없다. tmux와 GNU screen 안에서는 따로 설정해야 한다 | 문서 |
| Claude Code 자신의 진행 표시(`terminalProgressBarEnabled`)는 ConEmu, Ghostty 1.2.0 이상, iTerm2 3.6.6 이상에서만 낸다. Windows Terminal은 이 목록에 없다 | 문서 |
| VS Code의 통합 터미널은 `TERM_PROGRAM=vscode`를 둔다. Windows Terminal에서 띄운 VS Code는 `WT_SESSION`을 물려받아, 그 통합 터미널에도 `WT_SESSION`이 있다 | `TERM_PROGRAM`은 기억, 물려받는 것은 추론. Windows에서 재지 못했다 |
| Claude Code가 훅의 `terminalSequence`를 실제로 내는 것과 Windows Terminal이 그것을 탭에 그리는 것 | 재지 못함. 측정 컨테이너는 Linux이고, 위의 대화형 실행은 훅의 답이 화면에 닿는 데까지 가지 못했다 |

## 6. 헤드리스 실행

보좌 세션([ARCHITECTURE](ARCHITECTURE.md#보좌-세션), [DECISIONS](DECISIONS.md) D43)이 기대는 `claude -p`의 사실이다. 모델 이름은 적지 않는다. 측정 컨테이너에서 쟀으므로 이 문서 머리의 조건(그 컨테이너의 환경 변수와 사용자 수준의 훅·플러그인이 함께 돌았다)이 여기에도 붙는다.

| 사실 | 관측 | 등급 |
|---|---|---|
| 잠그지 않은 `claude -p`는 한 단어 답에도 비싸다 | 한 단어로 답하라는 프롬프트 하나. 기본 플래그로는 캐시 생성 토큰 177,869개, $0.71 | 실측 334 |
| 도구·MCP·슬래시 명령을 끄면 싸진다 | 같은 프롬프트를 `--tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence --max-turns 1 --max-budget-usd <n>`로: `--setting-sources local`에서 1,545개 / $0.0062, `user`에서 2,837개 / $0.011, 거기에 `--permission-prompts none`을 더해 3,713개 / $0.015 | 실측 334 |
| 다이제스트 하나의 브리핑 | 16–20 KB의 가린 다이제스트로 17–23초, 모델에 따라 $0.06–0.12. 답은 오래된 실행과 결과가 가려진 검사를 짚었다(334). 337에서는 관제탑의 미리보기 → 실행 경로로 23,233자 다이제스트에 14초, $0.106(정책의 기본 `settingSources: user`)이었고, 답의 인용 6개가 모두 다이제스트에 있었다 | 실측 334·337 |
| `--output-format json`의 출력 | JSON 객체 하나: `type: "result"`, `subtype`(성공이면 `"success"`), `is_error`, `result`(답 본문), `total_cost_usd`, `modelUsage`(모델 id가 키), `usage`, `num_turns`, `duration_ms`, `permission_denials`, `session_id` | 실측 334 |
| `--resume`으로 이어 간 실행의 `total_cost_usd`, `modelUsage`, `duration_api_ms`는 세션의 누계다 | 한 세션을 이어 간 실행 셋에서 `modelUsage`의 입력 토큰이 6 → 12 → 16, 출력 토큰이 152 → 423 → 437로 늘었고, 각 실행의 `usage`(6·152, 6·271, 4·14)를 더한 값과 같았다. `total_cost_usd`도 실행마다 늘었고, 셋째 실행의 `duration_api_ms`(6,021)는 그 실행의 `duration_ms`(1,319)보다 컸다. `usage`와 `duration_ms`는 그 실행의 마지막 턴의 것이다. 백그라운드 작업의 알림이 새 턴을 연 실행에서 `usage`는 입력 4·출력 103으로 그 실행의 `modelUsage`(12·663)보다 작았고, `duration_ms`는 2,338로 실행이 걸린 31.2초보다 짧았다(`duration_api_ms` 6,890). 이것은 그 실행 하나에서 본 것이다. 프롬프트가 연 턴 하나로 끝난 실행(실측 스크립트의 턴 도중 지시 단계의 첫 실행, 새 세션)에서는 스크립트의 여섯 실행(9675552에 스크립트를 더한 트리부터 d9b76fe까지, [VERIFICATION](VERIFICATION.md#실측-시나리오)) 모두 `usage`가 `modelUsage`와 같았고(입력 6, 출력 150–153) `duration_ms`(22,634–23,002)가 20초 걸리는 도구 호출을 담았다. 그 여섯 실행의 `num_turns`는 모두 3이었으므로 `num_turns`는 턴의 수가 아니다. 그래서 여러 실행의 비용은 세션마다 마지막 `total_cost_usd`를 더해야 하고, 실행의 시간은 밖에서 잰다 | 실측 337 |
| 오류의 `subtype` | `error_max_budget_usd`, `error_max_turns`, `error_max_structured_output_retries`, `error_during_execution`. 실행 파일 안의 문자열로만 봤고, 출력으로 받아 보지는 못했다. 보좌 세션은 `error_max_budget_usd`를 비용 상한으로 읽고, 나머지는 `is_error`와 종료 코드로 읽는다 | 추론 |
| 도는 `claude -p`도 레지스트리에 오른다 | 실행 중에 `sessions/`에 `kind: interactive`로 올랐다. 측정 컨테이너의 환경 변수를 물려받은 탓일 수 있다(이 문서 머리) | 실측 334 |
| `--no-session-persistence`는 트랜스크립트를 남기지 않는다 | 실행 뒤 `projects/`에 그 세션의 파일이 없었다 | 실측 334 |
| `--max-turns 1`을 받아들인다 | 위의 실행들이 그 플래그로 돌았다. `claude --help`에는 나오지 않는다 | 실측 334 |
| `claude`가 없으면 | `spawn ENOENT` | 실측 334 |
| `--tools ""`는 내장 도구만 끈다 | MCP 도구는 `--tools`가 다루지 않는다. MCP 서버는 `--strict-mcp-config`(`--mcp-config`로 준 것만 쓴다. 보좌 세션은 주지 않는다)로 막는다. 조직이 관리하는 MCP 설정이 이 플래그를 넘어서는지는 재지 못했다 | 문서 |
| `--permission-prompts`는 2.1.259부터 있다 | 그보다 낮은 버전은 모르는 플래그로 실패해 끝날 것이다 | 문서. 실패하는 모양은 추론 |
| `--bare`는 OAuth 토큰을 읽지 않는다 | 구독으로 로그인한 사용자는 돌릴 수 없다. 그래서 보좌 세션은 쓰지 않는다(D43) | 문서 |
| Windows의 `claude.cmd` | Node 18.20.2·20.12.2 이후로 `.cmd`는 `shell: true` 없이 띄우면 `EINVAL`이다(CVE-2024-27980의 수정). `shell: true`에서는 빈 인자(`--tools ""`)가 따옴표 없이는 사라진다. Node 24는 `shell: true`에 인자 목록을 같이 주면 DEP0190 경고를 낸다(인자는 이스케이프 없이 이어 붙을 뿐이다). 그래서 따옴표를 친 명령줄 한 줄로 넘긴다 | Node 문서. DEP0190은 Linux의 Node 24에서 재었다(목록이면 경고, 한 줄이면 없음). Windows에서 `claude`로는 재지 못했다 |

## 7. 딥 링크

터미널 열기([DECISIONS](DECISIONS.md) D89)가 기대는 `claude-cli://` 링크의 사실이다. 실행 중인 세션에 말을 넣는 길(§4)이 아니라, 새 터미널에서 새 세션이나 닫힌 세션을 여는 길이다. 문서는 따로 적지 않으면 deep-links.md다(2026-12-12에 읽고 2026-12-14에 다시 읽음).

| 사실 | 등급 |
|---|---|
| 링크의 꼴은 `claude-cli://open`과 선택 쿼리다. `q`는 프롬프트 칸에 채워 둘 글로, URL 인코딩하고 줄바꿈은 `%0A`, 최대 5,000자다. 사람이 Enter를 눌러야 간다. `cwd`는 절대 경로이고, 네트워크·UNC 경로, `..` 조각, 보이지 않는 문자나 양방향 제어 문자가 든 경로는 거절된다. 세션을 다시 여는 인자는 없다. 그래서 Centaur는 닫힌 세션을 `q`에 `/resume <id>`를 채워 연다 | 문서 |
| 처리기는 대화형 `claude`에서 무엇이든 한 번 보내야(또는 신뢰한 폴더에서 `claude agents`) 등록된다. 자리는 Linux `$XDG_DATA_HOME/applications/claude-code-url-handler.desktop`(없으면 `~/.local/share/applications`), macOS `~/Applications/Claude Code URL Handler.app`, Windows `HKCU\Software\Classes\claude-cli`다. 설정에 `disableDeepLinkRegistration: "disable"`이 있으면 등록하지 않고, 관리 설정에 두면 사용자가 되돌릴 수 없다 | 문서 |
| 링크가 여는 터미널: Windows는 Windows Terminal, 없으면 PowerShell, 없으면 cmd. macOS는 마지막 대화형 세션의 터미널. Linux는 `$TERMINAL`, 없으면 `x-terminal-emulator`, 없으면 흔한 터미널들 | 문서 |
| 링크로 연 세션은 입력 칸 아래에 `Prompt from an external link`를 보인다(1,000자가 넘으면 글자 수와 끝까지 읽으라는 말도). 권한 규칙, CLAUDE.md, 작업 공간 신뢰 프롬프트는 여느 세션과 같다 | 문서 |
| `claude --resume <id> "query"`는 프롬프트를 바로 보낸다. 채워 두기만 하는 CLI 플래그는 없다. `/resume [session]`은 세션 안에서 다른 대화를 연다. 같은 세션을 두 터미널에서 이으면 한 기록에 둘이 쓰고 메시지가 빠질 수 있다 | 문서(cli-reference.md, commands.md, sessions.md, 2026-12-12에 읽음) |
| 이어 간 세션의 권한 모드는 잇는 길에 달렸다. 터미널에서 `-p` 없이 `claude --continue`나 `claude --resume <id>`(한 세션에만 맞는 이름도)로 이으면 세션이 끝날 때의 모드를 되살린다. 문서의 표가 예외를 둔다. 이를테면 `bypassPermissions`는 새 세션이 시작할 모드로 돌아가고, `auto`는 계정이 자동 모드의 조건을 아직 갖출 때만 되살아나고, 수동(Manual)으로 끝난 세션은 설정 파일의 `defaultMode`가 효력이 있으면 그 모드로 시작한다. `--permission-mode`나 `--dangerously-skip-permissions`는 되살린 모드를 덮는다. 세션 안의 `/resume`(인자가 있든 없든)으로 옮겨 간 대화는 지금 세션의 모드로 이어지고, 고르기 창에서 고른 세션은 같은 명령줄로 새 세션이 시작할 모드로 시작한다. 이 두 길에서 되살아나는 것은 계획 모드뿐이다(조건이 붙는다). 아직 도는 백그라운드 세션을 여는 것이면 그 세션의 모드 그대로다. 그래서 관제탑이 `q`에 `/resume <id>`를 채워 연 터미널에서는 대화가 그 새 세션의 모드로 가고, 끝날 때의 모드를 되살리는 길은 재개 명령 `claude --resume <id>`다 | 문서(sessions.md "What a resumed session restores"·"Permission mode on resume", 2026-12-14에 읽음) |
| 관제탑이 처리기를 보는 법: 관리 설정과 사용자 설정에서 이 키를 적은 첫 파일이 `"disable"`이면 `disabled`(프로젝트 설정은 읽지 않는다). Linux·macOS는 위 파일이 있으면 `registered`, 없으면 `missing`. Windows는 `SystemRoot`의 `System32\reg.exe`로 `query HKCU\Software\Classes\claude-cli`를 2초 안에 돌려, 종료 코드 0이면 `registered`, 그 밖은 모두 `unknown`이다. `reg query`의 종료 코드 1은 키가 없는 것을 포함한 어떤 실패든 뜻하므로 없다고 말할 수 없다. 그래서 `missing`은 Linux·macOS에서만 나온다. 다른 플랫폼도 `unknown`이다 | 자리와 키는 문서. `reg query`의 종료 코드는 Windows 문서. 진짜 처리기로는 재지 않았다 |
| 진짜 처리기가 `claude-cli://` 링크를 여는 것, Windows에서 `rundll32`로 넘긴 링크, Firefox·Safari가 등록되지 않은 스킴을 다루는 법 | 재지 않았다. 진짜 처리기로 여는 것은 실측 스크립트의 `--manual` 단계 `m-link-new`·`m-link-resume`이 잰다([VERIFICATION](VERIFICATION.md#실측-시나리오)) |

## 8. 인증

오토파일럿의 칸과 자식 프로세스 환경([ARCHITECTURE의 자식 환경](ARCHITECTURE.md#자식-환경), [DECISIONS](DECISIONS.md) D114), 그리고 보좌 세션의 미리보기가 이름 대는 자격 변수([ARCHITECTURE의 무엇을 보내나](ARCHITECTURE.md#무엇을-보내나))가 기대는 사실이다. 문서는 2026-12-19에 저장한 사본(문서 판 2.1.353)의 authentication.md "Authentication precedence" 절, env-vars.md, cli-reference.md이고, 차례 밖의 이름과 mTLS 변수는 2026-12-24에 읽은 문서(문서 판 2.1.357: env-vars.md, authentication.md, network-config.md, amazon-bedrock.md, microsoft-foundry.md)다. 그날의 authentication.md도 자격의 차례를 같게 적는다. 아래에서 문서에 없다고 적은 이름은 그 다섯 쪽과 같은 날 읽은 llm-gateway.md, llm-gateway-rollout.md, claude-apps-gateway.md, settings-reference.md, third-party-integrations.md, claude-platform-on-aws.md, claude-models-on-google-cloud-anthropic-managed.md, setup.md에서 찾지 못한 것이다. 2026-12-26에는 env-vars.md를 처음부터 끝까지, 그리고 연합 자격의 변수를 적은 Claude Platform 문서의 WIF reference(platform.claude.com)를 읽었고, errors.md와 변경 기록에서는 그 이름들을 찾아보았다. 문서에 없다고 적은 이름은 거기에도 없다. 이 판에는 이 사실에 기대어 지은 환경으로 `claude`를 띄우는 실행이 아직 없다. 설정 폴더마다 그 폴더의 로그인으로 과금되는지는 재지 않았고([VERIFICATION의 실제 Claude Code](VERIFICATION.md#실제-claude-code)), `claude auth status`는 측정 컨테이너의 한 로그인에서만 돌렸다(키와 형만 적고 값은 적지 않는다).

| 사실 | 등급 |
|---|---|
| 자격이 여럿이면 Claude Code는 이 차례로 하나를 고른다: 클라우드 제공자의 자격(`CLAUDE_CODE_USE_BEDROCK`·`CLAUDE_CODE_USE_VERTEX`·`CLAUDE_CODE_USE_FOUNDRY`가 있을 때), `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper` 스크립트의 출력, `CLAUDE_CODE_OAUTH_TOKEN`, Anthropic 프로필과 연합 자격(`ant auth login`이 쓴 프로필은 `ANTHROPIC_PROFILE`로 이름 댈 때만 여기, 아니면 `/login` 아래), 설정 폴더의 `/login`이 남긴 구독 OAuth 자격. 조직이 LLM 게이트웨이에 회사 계정으로 로그인하게 하면 그 로그인이 둘째부터 일곱째를 갈음하고, Claude 앱 게이트웨이에 로그인한 동안은 이 목록 대신 그 게이트웨이의 토큰을 쓴다 | 문서 |
| 제공자를 고르는 스위치는 위의 셋 말고도 있다: `CLAUDE_CODE_USE_ANTHROPIC_AWS`(AWS의 Claude Platform), `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`(Google Cloud의 Claude 모델, Anthropic 관리), `CLAUDE_CODE_USE_MANTLE`(Bedrock의 Mantle 엔드포인트). 차례를 적은 절은 이 셋을 이름 대지 않아, 위의 셋과 같은 자리에 선다는 것은 추론이다 | 문서(env-vars.md, 2026-12-24에 읽음) |
| 환경 변수의 연합 자격은 `ANTHROPIC_FEDERATION_RULE_ID`와 `ANTHROPIC_ORGANIZATION_ID`가 다 있을 때만 쓰인다. WIF reference는 신원 토큰(`ANTHROPIC_IDENTITY_TOKEN_FILE`이나 `ANTHROPIC_IDENTITY_TOKEN`)까지 셋이 다 있어야 한다고 적고, 신원 토큰을 정하지 않은 프로필도 그것을 이 두 변수에서 읽는다고 적는다. 이름 댄 프로필(`ANTHROPIC_PROFILE`) 다음이고 claude.ai 로그인보다 앞이다. 다만 `/login`이 저장한 API 키가 있고 `CI`가 없으면 그 키가 이름 댄 프로필 · 연합 변수 · 활성 프로필 셋보다 먼저 쓰인다 | 문서(authentication.md, WIF reference, 2026-12-26에 읽음) |
| `ANTHROPIC_CONFIG_DIR`은 Anthropic 프로필이 든 폴더의 자리를 바꾼다(없으면 `~/.config/anthropic`, Windows는 `%APPDATA%\Anthropic`). 그 폴더의 활성 프로필(`active_config`가 가리키는 것이나 `default`)은 인증 방식이 `oidc_federation`이면 claude.ai 로그인보다 앞이고, `user_oauth`면 아직 되는 claude.ai 로그인보다 뒤다. 그래서 이 폴더를 바꾸면 쓰이는 자격이 바뀔 수 있다 | 문서(env-vars.md, authentication.md, WIF reference, 2026-12-26에 읽음) |
| claude.ai 로그인과 `/login`이 만든 API 키는 `CLAUDE_CONFIG_DIR`의 폴더마다 따로다. API 키를 만들지 않고 한 Claude Console 로그인(2.1.242부터)은 그 폴더 밖에, 위의 Anthropic 프로필(`user_oauth`)로 저장된다. 그래서 설정 폴더를 나눠도 그런 로그인 둘은 나뉘지 않는다. 그렇게 로그인하면 그 기계에 저장된 claude.ai 로그인에서 로그아웃된다 | 문서(authentication.md의 "Log in with multiple accounts"와 "Sign in without an API key", 2026-12-26에 읽음) |
| `ANTHROPIC_API_KEY`는 `-p`에서는 있으면 늘 쓰인다. 대화형에서는 한 번 묻고 그 답을 기억한다 | 문서 |
| `ANTHROPIC_BASE_URL`은 요청이 가는 API 주소를 프록시나 게이트웨이로 바꾼다. 이것만 두고 게이트웨이의 자격을 두지 않으면 저장된 claude.ai 로그인이 그대로 쓰이는 자격이고, 요청은 그 주소로 간다 | 문서(env-vars.md, llm-gateway.md, 2026-12-24에 읽음) |
| `ANTHROPIC_CUSTOM_HEADERS`는 요청마다 붙일 헤더다(`Name: Value`, 여럿이면 줄바꿈으로 가른다, 2.1.227부터). 문서는 그 값이 `Authorization`이나 `Host` 같은 자격·조직·경로 헤더를 둘 수 있다고 적는다. 그래서 게이트웨이의 토큰을 실을 수 있다 | 문서(env-vars.md) |
| `claude auth status`는 인증 상태를 JSON으로 낸다(`--text`면 사람이 읽는 글). 로그인했으면 종료 0, 아니면 1이다. 문서가 이름 대는 JSON 필드는 셋이다: `configDirectory`(CLI가 쓰는 설정 폴더, 2.1.268부터), `authMethod`(`none`·`claude.ai`·`oauth_token`·`api_key`·`api_key_helper`·`third_party`), `loginExpiresAt`(저장된 로그인이 끝날 날, 2.1.318부터, 없으면 `null`). 이메일이나 조직은 문서에 없다. 변경 기록은 같은 출력을 `claude auth status --json`으로 부른다 | 문서(cli-reference.md, changelog) |
| 2.1.358에서 `authMethod`가 `oauth_token`인 로그인(측정 컨테이너)의 `claude auth status`는 인자 없이도 JSON을 냈고(`--json`이 기본이라고 `--help`가 적는다) 종료 0이었다. 최상위 키는 여덟이고 이 차례로 왔다: `loggedIn`(참·거짓), `authMethod`(글), `apiProvider`(글), `analyticsDisabled`(참·거짓), `projectsDirectory`(글), `configDirectory`(글), `loginExpiresAt`(`null`), `consoleProfileSignInOffered`(참·거짓). `email`, `subscriptionType`, 조직의 키는 없었다. 계정을 가리키는 키가 없으니, 이 로그인에서는 이 출력으로 계정이 바뀐 것을 알 수 없다. 다른 로그인 방법과 두 설정 폴더는 돌리지 않았다 | 실측 358 |
| claude.ai 로그인(`authMethod`가 `claude.ai`)의 출력에는 `email`과 `subscriptionType`이 있는 것으로 보인다. Weave(같은 소유자의 Windows용 Claude Code·Codex 작업실, [d-j-lee/weave](https://github.com/d-j-lee/weave))의 `src/core/identity.cjs`가 그 둘을 읽어 회사 계정인지 정하고, Weave의 실제 Windows PC 기록(2.1.354)은 그 판정이 났다고 적는다. 그 출력은 어느 저장소에도 없고, 이 저장소의 코드는 이 출력을 읽지 않는다 | 재지 않았다(Weave의 코드와 실기 보고에서 옮긴 것) |
| 2.1.358 실행 파일의 문자열에서 위의 세 스위치(`CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_MANTLE`)는 다른 `CLAUDE_CODE_USE_*`와 나란한 이름 목록에 있다. 같은 목록에 `CLAUDE_CODE_USE_GATEWAY_AUTH`도 있다. 이것은 문서에 없고 실행 파일에서도 그 목록 밖에 나오지 않아 무엇을 하는지 모른다 | 코드 358 |
| 같은 문자열에 있는 제공자 · API의 자격: `AWS_BEARER_TOKEN_BEDROCK`(Bedrock API 키), `ANTHROPIC_FOUNDRY_API_KEY`와 `ANTHROPIC_FOUNDRY_AUTH_TOKEN`(Microsoft Foundry의 키와 Bearer 토큰, 토큰이 키보다 앞선다), `ANTHROPIC_AWS_API_KEY`(Claude Platform on AWS의 작업 공간 키, SigV4보다 앞선다), `ANTHROPIC_IDENTITY_TOKEN_FILE`(연합 자격이 바꿔 쓸 신원 토큰이 든 파일)과 `ANTHROPIC_IDENTITY_TOKEN`(그 토큰 자체), 그리고 파일 디스크립터 셋 `CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR`, `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`, `CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR`. 디스크립터 셋은 문서에 없고, 셋 모두 인증에 쓰는 이름들의 알파벳 목록에 있다. OAuth 토큰의 것은 코드 검토에서 토큰 둘을 디스크립터 4와 5로 받아야 하고 그 번호를 이 변수가 알린다는 메시지에 있다. API 키의 것은 원격 제어의 진단 줄에 있고, 그것과 게이트웨이 토큰의 것이 그 자격을 읽을 디스크립터라는 것은 이름에서 미룬 것이다. 이름과 메시지만 읽었고, 그 변수를 두고 돌려 보지 않았다 | 코드 358, 뜻은 문서(env-vars.md, authentication.md, microsoft-foundry.md, WIF reference). 디스크립터 셋은 코드 358뿐 |
| 제공자의 열쇠는 그 제공자를 켰을 때 쓰인다: 자격의 차례에서 클라우드 제공자의 자격은 그 스위치가 있을 때의 것이고, Claude Platform on AWS는 AWS 자격이 환경에 있어도 스위치로 켜야 쓰인다. `AWS_BEARER_TOKEN_BEDROCK`은 Bedrock(`CLAUDE_CODE_USE_BEDROCK`, 같은 AWS 자격을 쓰는 `CLAUDE_CODE_USE_MANTLE`), Foundry의 둘은 `CLAUDE_CODE_USE_FOUNDRY`, `ANTHROPIC_AWS_API_KEY`는 `CLAUDE_CODE_USE_ANTHROPIC_AWS`다 | 문서(authentication.md, amazon-bedrock.md, microsoft-foundry.md, claude-platform-on-aws.md, 2026-12-26에 읽음) |
| 클라우드 제공자마다 엔드포인트를 바꾸는 주소 변수가 따로 있고, 게이트웨이로 돌릴 때 `ANTHROPIC_BASE_URL` 대신 쓴다: `ANTHROPIC_BEDROCK_BASE_URL`(`CLAUDE_CODE_USE_BEDROCK`), `ANTHROPIC_BEDROCK_MANTLE_BASE_URL`(`CLAUDE_CODE_USE_MANTLE`), `ANTHROPIC_VERTEX_BASE_URL`(`CLAUDE_CODE_USE_VERTEX`), `ANTHROPIC_FOUNDRY_BASE_URL`(`CLAUDE_CODE_USE_FOUNDRY`), `ANTHROPIC_AWS_BASE_URL`(`CLAUDE_CODE_USE_ANTHROPIC_AWS`), `ANTHROPIC_GOOGLE_CLOUD_BASE_URL`(`CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`). 스위치 없이 이 주소나 다음 줄의 리소스 이름만 있으면 쓰이지 않는다는 것은 추론이다 | 문서(env-vars.md, amazon-bedrock.md, claude-platform-on-aws.md, llm-gateway-connect.md, 2026-12-26에 읽음) |
| Microsoft Foundry는 주소 대신 리소스 이름(`ANTHROPIC_FOUNDRY_RESOURCE`)을 둘 수 있고, Claude Code가 그 이름으로 엔드포인트의 주소를 짓는다(`https://<이름>.services.ai.azure.com/anthropic`). 둘 가운데 하나만 받는다. 읽은 문서에서 다른 제공자에는 그런 이름이 없다: Google Cloud의 두 제공자는 프로젝트를(Anthropic이 운영하는 쪽은 작업 공간도) 주소의 경로에 싣고, Claude Platform on AWS는 작업 공간을 헤더에 싣고 리전으로 호스트를 짓는다 | 문서(env-vars.md, microsoft-foundry.md, errors.md, claude-platform-on-aws.md, 플랫폼 문서의 Claude Models on Google Cloud, 2026-12-26에 읽음) |
| 무엇을 켜고 끄는 변수는 `1`, `true`, `yes`, `on`이면 켜지고 `0`, `false`, `no`, `off`면 꺼진다. 대소문자는 가리지 않는다. 있기만 하면 `0`이어도 켜지는 변수는 따로 이름을 대는데, `CLAUDE_CODE_USE_*`는 거기에 없다. 제공자를 고를 때 빈 값은 두지 않은 것과 같다. 값의 앞뒤 빈칸을 떼고 읽는지는 적혀 있지 않고, 재지 않았다 | 문서(env-vars.md, 2026-12-26에 읽음) |
| `CLAUDE_CODE_USE_GATEWAY`는 게이트웨이의 로그인을 쓰게 하는 스위치다. env-vars.md에는 없다. 이것만 있으면 무시된다(2.1.265만 이것만으로 그 로그인을 요구했고, 2.1.266이 되돌렸다). 실행 파일의 메시지는 `ANTHROPIC_BASE_URL`과 함께 있을 때를 말한다. 2.1.265보다 앞에는 `ANTHROPIC_AUTH_TOKEN`까지 있어야 했고, 지금도 그런지는 모른다 | 문서(changelog의 2.1.266, 2026-12-26에 읽음), 코드 358 |
| `ANTHROPIC_UNIX_SOCKET`이 있으면 세션은 API 요청을 `api.anthropic.com`이 아니라 그 로컬 소켓으로 보낸다. `CLAUDE_CODE_OAUTH_TOKEN` 없이 이것만 있으면 그 요청에는 claude.ai 로그인이 실리지 않는다. 그 메시지는 `claude ssh`로 연 원격 쪽을 예로 든다 | 문서(errors.md의 "Remote Control requires the Anthropic API", 2026-12-26에 읽음). 로그인이 실리지 않는다는 것은 코드 358 |
| `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`은 claude.ai 로그인의 갱신 토큰이다. 있으면 `claude auth login`이 브라우저를 열지 않고 그것을 바꿔 쓴다. `CLAUDE_CODE_OAUTH_SCOPES`가 함께 있어야 하고, 한 번 쓰면 바뀐다 | 문서(env-vars.md, 2026-12-24에 읽음), 코드 358 |
| mTLS: `CLAUDE_CODE_CLIENT_CERT`와 `CLAUDE_CODE_CLIENT_KEY`는 클라이언트 인증서와 개인 키 파일의 경로이고, `CLAUDE_CODE_CLIENT_KEY_PASSPHRASE`는 암호화한 키의 암호다(없어도 된다). 문서는 셋을 `NODE_EXTRA_CA_CERTS`와 함께 회사 네트워크의 TLS 변수로 묶는다. 같은 쪽의 `CLAUDE_CODE_CERT_STORE`는 CA 인증서를 어디서 가져올지(`bundled`, `system`, 기본은 둘 다)이고, env-vars.md에만 있는 `CLAUDE_CODE_DISABLE_LOOPED_CROSS_CERT_DROP`은 서로를 인증하는 시스템 저장소의 교차 인증서를 버리지 않게 한다(2.1.316부터). 실행 파일에는 서버나 프록시가 그 파일의 인증서를 받지 않을 때의 메시지에 두 경로 변수의 이름이 있다 | 문서(env-vars.md, network-config.md; CA 출처 둘은 2026-12-24에 읽음), 코드 358 |
