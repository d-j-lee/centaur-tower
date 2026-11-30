# Ground truth — Claude Code가 남기는 것

Centaur Tower가 의존하는 외부 사실과 그 근거 등급. 코드가 이 문서와 어긋나면 **실측이 우선**이고, 이 문서를 고친다.

| 등급 | 뜻 |
|---|---|
| **실측** | 이 레포를 만든 세션에서 직접 열어 본 것 (Claude Code `2.1.332`, Linux 클라우드 컨테이너, 2026-11-30) |
| **문서** | 공식 문서(code.claude.com/docs)에 그렇게 적혀 있음. 직접 돌려 보지는 않음 |
| **기억** | 과거 버전에서 알려진 형태. 이번에 재현하지 못함 → 파서는 "있으면 처리"만 한다 |

## 1. 온디스크 레이아웃

설정 루트는 `CLAUDE_CONFIG_DIR`, 없으면 `~/.claude` (문서).

| 경로 | 내용 | 등급 |
|---|---|---|
| `projects/<encoded-cwd>/<session-id>.jsonl` | 메인 트랜스크립트. 한 줄 = 레코드 하나 | 실측 |
| `projects/<encoded-cwd>/<session-id>/subagents/agent-<id>.jsonl` + `.meta.json` | 서브에이전트 트랜스크립트와 메타(`agentType`, `description`, `toolUseId`, `model`, `spawnDepth`) | 실측 |
| `projects/<encoded-cwd>/<session-id>/tool-results/<tool_use_id>.txt` | 큰 도구 출력의 오프로드 | 실측 |
| `sessions/<pid>.json` | 실행 중 세션 레지스트리: `pid`, `sessionId`, `cwd`, `name`, `kind`, `entrypoint`, `status`, `statusUpdatedAt`, `updatedAt`, `version` | 실측 (`status: "busy"` 관측) |
| `tasks/<session-id>/<n>.json` | 작업 목록: `id`, `subject`, `description`, `activeForm`, `status`, `blocks`, `blockedBy` | 실측 |
| `<encoded-cwd>` 규칙 | 절대 경로의 영숫자 아닌 문자를 전부 `-`로 치환. 200자 초과 시 잘라내고 해시 추가 | 문서 (`/home/user` → `-home-user`는 실측) |
| 레지스트리 `status` 값 | `busy` \| `waiting` \| `idle`, 대기 사유는 `waitingFor` | 문서 (`claude agents --json` 설명 기준. 파일 자체의 스키마는 문서에 없음) |
| 보존 기간 | `cleanupPeriodDays` 기본 30일 | 문서 |

**트랜스크립트 포맷은 공식적으로 불안정하다**(문서: "changes between versions, so scripts that parse these files directly can break on any release"). 그래서 파서는 모르는 레코드를 버리지 않고 세어서 *포맷 드리프트 센서*로 노출한다.

## 2. 트랜스크립트 레코드 (실측)

관측한 `type`: `user`, `assistant`, `attachment`, `queue-operation`, `last-prompt`, `tools-used`, `atis-latch`.

- **사람의 프롬프트**: `type:"user"`, `message.content`가 문자열, `origin.kind === "human"`, `turnOrigin: "human"`, `permissionMode`, `turnPosition`.
- **주입된 메시지**: `type:"user"` + `isMeta: true` (스킬 본문 등). 사람의 의도로 세면 안 된다.
- **도구 결과**: `type:"user"`, `message.content[]`에 `{type:"tool_result", tool_use_id, content, is_error}`. `content`는 문자열 또는 블록 배열. 구조화 결과는 레코드의 `toolUseResult`(Bash: `stdout`, `stderr`, `interrupted`; Agent: `agentId`, `status`, `isAsync`, `outputFile`).
- **어시스턴트**: 레코드 하나에 콘텐츠 블록 **하나**(`thinking` \| `text` \| `tool_use`). 한 번의 API 응답이 여러 레코드로 쪼개지며 **같은 `message.id`와 같은 `usage`를 공유**한다 → 토큰은 `message.id`로 중복 제거해야 한다(33개 레코드가 8개 `message.id`였음).
- **usage**: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`. 현재 컨텍스트 크기 ≈ 마지막 응답의 `input + cache_read + cache_creation` (문서: 상태줄 `used_percentage`가 같은 식을 쓴다).
- **서브에이전트 레코드**: `isSidechain: true`, `agentId`.
- **attachment**: `attachment.type`으로 구분. `hook_success`, `hook_additional_context`, `silent_turn_reminder` 등. 스토리에는 쓰지 않고 훅 실행 흔적으로만 본다.

기억 등급(이번 세션에서 재현 못 함): `system`/`compact_boundary`(`compactMetadata.trigger`, `preTokens`), `isCompactSummary`, `summary`, `custom-title`, `ai-title`, `file-history-snapshot`, `[Request interrupted by user]` 텍스트.

## 3. 훅 (문서)

- 컨텍스트 주입: `hookSpecificOutput.additionalContext` (최대 10,000자). `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` 등에서 지원.
- 권한 결정: `PreToolUse`의 `hookSpecificOutput.permissionDecision` = `allow` \| `deny` \| `ask` \| `defer` + `permissionDecisionReason`. 여러 훅이 겹치면 `deny > defer > ask > allow`.
- 종료 차단: `Stop`에서 최상위 `decision: "block"` + `reason` → reason이 다음 지시로 전달된다. 연속 8회 상한. 입력의 `stop_hook_active`로 재진입을 구분한다.
- `Notification.notification_type`: `permission_prompt`, `idle_prompt`, `agent_needs_input`, `agent_completed` 외.
- 공통 입력: `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`. `PreToolUse`: `tool_name`, `tool_input`, `tool_use_id`. `SessionStart`: `source`(`startup`\|`resume`\|`clear`\|`compact`\|`fork`). `PreCompact`: `trigger`.
- 핸들러: `{"type":"command","command":"node","args":["${CLAUDE_PLUGIN_ROOT}/…"]}` exec 형식은 셸을 거치지 않아 Windows 인용 문제가 없다. `async: true`는 결정을 내릴 수 없다(텔레메트리 전용).
- 타임아웃 기본 600초, `UserPromptSubmit`은 30초, `SessionEnd`는 전체 1.5초 예산.
- 종료 코드: 0 = 성공(stdout이 단일 JSON 객체일 때만 파싱), 2 = 차단, 그 외 = 비차단 오류.
- 플러그인: `.claude-plugin/plugin.json`(필수 키는 `name`), `hooks/hooks.json`은 `{"hooks": {…}}` 래퍼 필수, `skills/<name>/SKILL.md`, `agents/<name>.md`. 로컬 시험은 `claude --plugin-dir <dir>`, 검증은 `claude plugin validate <dir>`.
- 상태줄 stdin에는 `context_window.context_window_size`, `cost.total_cost_usd`가 있다(트랜스크립트에는 창 크기가 없다).

## 4. 실행 중 세션에 말 걸기 (문서)

포그라운드 대화형 세션에 외부 프로세스가 메시지를 넣는 공식 경로는 **없다**. 문서화된 경로는 훅의 컨텍스트 주입, 백그라운드 세션의 `claude --resume <id> "prompt"`, 클라우드 세션의 `claude --cloud <id> -p`. Centaur의 지시 인박스가 훅 주입을 쓰는 이유다.
