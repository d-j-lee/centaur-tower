# Ground truth — Claude Code가 남기는 것

Centaur Tower가 의존하는 외부 사실과 그 근거 등급. 코드가 이 문서와 어긋나면 **실측이 우선**이고, 이 문서를 고친다.

| 등급 | 뜻 |
|---|---|
| **실측** | 직접 열어 보거나 돌려 본 것. 환경: Claude Code `2.1.332`, Linux 클라우드 컨테이너, 2026-11-30. 대화형 세션 1개와 `claude -p` 세션 4개 |
| **문서** | 공식 문서(code.claude.com/docs)에 그렇게 적혀 있음. 직접 돌려 보지는 않음 |
| **기억** | 과거 버전에서 알려진 형태. 이번에 재현하지 못함 → 파서는 "있으면 처리"만 한다 |

Windows에서는 아무것도 실측하지 못했다. Windows 동작은 CI(단위·E2E)가 확인하는 범위까지만 안다.

## 1. 온디스크 레이아웃

설정 루트는 `CLAUDE_CONFIG_DIR`, 없으면 `~/.claude` (문서).

| 경로 | 내용 | 등급 |
|---|---|---|
| `projects/<encoded-cwd>/<session-id>.jsonl` | 메인 트랜스크립트. 한 줄 = 레코드 하나 | 실측 |
| `projects/<encoded-cwd>/<session-id>/subagents/agent-<id>.jsonl` + `.meta.json` | 서브에이전트 트랜스크립트와 메타(`agentType`, `description`, `toolUseId`, `model`, `spawnDepth`) | 실측 |
| `projects/<encoded-cwd>/<session-id>/tool-results/<tool_use_id>.txt` | 큰 도구 출력의 오프로드 | 실측 |
| `sessions/<pid>.json` | 실행 중 세션 레지스트리 | 실측 |
| `tasks/<session-id>/<n>.json` | 작업 목록: `id`, `subject`, `description`, `activeForm`, `status`, `blocks`, `blockedBy` | 실측 |
| `<encoded-cwd>` 규칙 | 절대 경로의 영숫자 아닌 문자를 전부 `-`로 치환. 200자 초과 시 잘라내고 해시 추가 | 문서 (`/home/user` → `-home-user`는 실측) |
| 보존 기간 | `cleanupPeriodDays` 기본 30일 | 문서 |

### 레지스트리 (`sessions/<pid>.json`)

| 필드 | 관측 | 등급 |
|---|---|---|
| `pid`, `sessionId`, `cwd`, `startedAt`, `version`, `kind`, `entrypoint` | 대화형·헤드리스 세션 모두 | 실측 |
| `status` | `busy`를 관측. `waiting`·`idle`과 `waitingFor`는 문서(`claude agents --json` 설명) | 실측 / 문서 |
| `procStart` | `/proc/<pid>/stat`의 22번째 필드(프로세스 시작 시각)와 같다 → pid 재사용 구분에 쓴다 | 실측 |
| `pidDomain` | `linux:<해시>:pid:[<ns>]`. 끝부분이 `readlink /proc/self/ns/pid`와 같다. 가운데 해시의 유도 방식은 모른다 | 실측 |
| `name`, `nameSource` | `nameSource: "derived"`인 이름(`user-1a` 등)은 의미가 없어 쓰지 않는다 | 실측 |
| 갱신 | 상태가 바뀔 때만 쓴다. 하트비트가 아니다(40분간 busy인 동안 mtime 불변) | 실측 |
| 수명 | 정상 종료 시 삭제 | 문서 (`claude -p` 종료 후 사라진 것은 실측) |

**트랜스크립트 포맷은 공식적으로 불안정하다**(문서: "changes between versions, so scripts that parse these files directly can break on any release"). 그래서 파서는 모르는 레코드를 버리지 않고 세어서 *포맷 드리프트 센서*로 노출한다.

## 2. 트랜스크립트 레코드 (실측)

관측한 `type`: `user`, `assistant`, `attachment`, `system`, `queue-operation`, `last-prompt`, `tools-used`, `atis-latch`, `cost-state`, `mode`.

- **작업 디렉터리는 세션 도중 바뀐다**: 레코드마다 `cwd`가 있고, 다른 디렉터리에서 `claude -p --resume <id>`로 이어 가면 그 뒤 레코드의 `cwd`가 그 디렉터리가 된다. 트랜스크립트 파일은 처음 시작한 디렉터리의 프로젝트 폴더에 그대로 이어 쓰인다(다른 디렉터리·하위 디렉터리·원래 디렉터리에서 차례로 재개해 같은 파일이 25 → 36 → 44 → 53줄로 늘어나는 것을 확인). 즉 세션 id만 알면 어느 디렉터리에서든 재개된다. 대화형 `--resume`은 돌려 보지 못했다.
- **`mode`**: `{type:"mode", mode:"normal", sessionId}`. `--resume`으로 재개한 헤드리스 세션에서 관측. `normal` 외의 값은 보지 못했다.

- **사람의 프롬프트**: `type:"user"`, `message.content`가 문자열, `origin.kind === "human"`, `turnOrigin: "human"`, `permissionMode`, `turnPosition`.
- **주입된 메시지**: `type:"user"` + `isMeta: true` (스킬 본문, Stop 훅이 돌려보낸 사유 등). 사람의 의도로 세면 안 된다.
- **도구 결과**: `type:"user"`, `message.content[]`에 `{type:"tool_result", tool_use_id, content, is_error}`. `content`는 문자열 또는 블록 배열. 구조화 결과는 레코드의 `toolUseResult`(Bash: `stdout`, `stderr`, `interrupted`; Agent: `agentId`, `status`, `isAsync`; Write: `type`, `filePath`, `structuredPatch`).
- **어시스턴트**: 레코드 하나에 콘텐츠 블록 **하나**(`thinking` \| `text` \| `tool_use`). 한 번의 API 응답이 여러 레코드로 쪼개지며 **같은 `message.id`와 같은 `usage`를 공유**한다 → 토큰은 `message.id`로 중복 제거한다. `stop_reason`은 `tool_use`와 `end_turn`을 관측.
- **usage**: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`. 현재 컨텍스트 크기 ≈ 마지막 응답의 `input + cache_read + cache_creation`. 창 크기는 트랜스크립트에 없다. `claude-fable-5-2` 세션이 360k를 넘는 것을 관측했으므로 200k 고정 가정은 틀리다.
- **서브에이전트 레코드**: `isSidechain: true`, `agentId`. 백그라운드 에이전트는 `SubagentHandback` 도구 호출로 끝난다.
- **백그라운드 작업 알림**: `queue-operation`(`operation: "enqueue"`)의 `content`에 `<task-notification>…<task-id>…</task-id>…<status>completed</status>`. 같은 내용이 `attachment`의 `queued_command`로도 남는다(`origin.kind`는 `peer`를 관측).
- **비용**: 세션 종료 시 `cost-state` 한 줄 — `totalCostUSD`, `totalAPIDuration`, `totalToolDuration`, `totalLinesAdded`, `totalLinesRemoved`, `modelUsage`.
- **attachment**: `attachment.type`으로 구분. 훅 관련은 아래 §3. 그 외 `silent_turn_reminder`, `task_reminder`, `total_tokens_reminder`, `prompt_snapshot`(시스템 프롬프트 전체가 들어 있어 크다) 등은 스토리에 쓰지 않는다.
- **system**: `subtype: "stop_hook_summary"`를 관측.

추정(형태를 일부만 실측): 사람이 턴 중간에 입력한 메시지는 `queued_command`에 `origin.kind: "human"`으로 올 것으로 보고 처리한다. `peer` 출처만 실제로 봤다.

기억 등급(재현 못 함): `system`/`compact_boundary`(`compactMetadata.trigger`, `preTokens`), `isCompactSummary`, `summary`, `custom-title`, `ai-title`, `file-history-snapshot`, `[Request interrupted by user]` 텍스트, `isApiErrorMessage`, `<command-name>`/`<local-command-stdout>` 래퍼.

## 3. 훅

### 실측 (`claude -p --plugin-dir`, 2.1.332)

| 사실 | 관측 |
|---|---|
| 플러그인 훅이 발화한다 | `SessionStart(startup)`, `SessionStart(resume)`, `UserPromptSubmit`, `PreToolUse`, `PostToolBatch`, `Stop`, `SessionEnd`를 텔레메트리로 확인 |
| `UserPromptSubmit`의 `additionalContext`가 다음 턴에 전달된다 | 쉬는 세션에 지시를 남기고 `--resume`으로 프롬프트를 넣으면 모델이 지시를 수행. `attachment` `hook_additional_context`(`hookEvent: "UserPromptSubmit"`, `content: [문자열]`)로 남는다. `SessionStart`의 주입도 같은 형태 |
| `PostToolBatch`의 `additionalContext`가 턴 도중 모델에 전달된다 | 턴 중간에 넣은 지시를 모델이 수행. 트랜스크립트에 `attachment` `hook_additional_context`(`content: [문자열]`, `hookEvent`)로 남는다 |
| `Stop`의 `decision: "block"` + `reason`이 세션을 이어 가게 한다 | 모델이 reason의 지시를 수행. `attachment` `hook_blocking_error`(`blockingError`)와 `isMeta` 사용자 레코드로 남는다. `hook_additional_context`가 **아니다** |
| `PreToolUse`의 `permissionDecision: "deny"`가 호출을 막는다 | 도구 결과가 `is_error`로 `PreToolUse:Bash hook error: <reason>` |
| `permissionDecision: "ask"`는 헤드리스에서 거부가 된다 | 물어볼 사람이 없으므로. 대화형에서 프롬프트가 뜨는 것은 문서 |
| 훅 실행 자체도 기록된다 | `attachment` `hook_success`(`command`, `exitCode`, `durationMs`, `stdout`) |
| exec 형식 훅 | `{"type":"command","command":"node","args":["${CLAUDE_PLUGIN_ROOT}/bin/centaur.js","hook","Stop"]}`로 동작 |
| `claude plugin validate` | 통과(디렉터리 등록용 아이콘 경고만) |

### 문서 (돌려 보지 못함)

- `PermissionRequest`(`tool_name`, `tool_input`, **`tool_use_id` 없음**), `Notification`(`notification_type`: `permission_prompt`, `idle_prompt`, `agent_needs_input` 외), `PreCompact`(`trigger`), `SessionStart`의 `source` 중 `compact`·`clear`·`fork`(`startup`·`resume`은 실측).
- 훅은 서브에이전트 안에서도 부모의 `session_id`로 발화하고 `agent_id`, `agent_type`이 붙는다.
- `additionalContext`는 최대 10,000자. 여러 `PreToolUse` 훅이 겹치면 `deny > defer > ask > allow`.
- `Stop` 차단은 연속 8회 상한(도구 호출 시 초기화). 입력의 `stop_hook_active`로 재진입을 구분.
- 타임아웃 기본 600초, `UserPromptSubmit` 30초, `SessionEnd`는 전체 1.5초 예산.
- 종료 코드: 0 = 성공(stdout이 단일 JSON 객체일 때만 파싱), 2 = 차단, 그 외 = 비차단 오류. `onFailure: "block"`으로 비차단 오류를 차단으로 바꿀 수 있다(2.1.295+).
- 상태줄 stdin에는 `context_window.context_window_size`, `cost.total_cost_usd`가 있다.

## 4. 실행 중 세션에 말 걸기 (문서)

포그라운드 대화형 세션에 외부 프로세스가 메시지를 넣는 공식 경로는 **없다**. 문서화된 경로는 훅의 컨텍스트 주입, 백그라운드 세션의 `claude --resume <id> "prompt"`, 클라우드 세션의 `claude --cloud <id> -p`. Centaur의 지시 인박스가 훅 주입을 쓰는 이유다.
