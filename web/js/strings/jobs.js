// Strings of the jobs and key-metadata package: background work (workflow runs, background shells, monitors), the
// permission mode, the session's key metadata, and the check_failed signal. Korean is the source language; English
// mirrors it key for key. agent.killed and agent.unknown word the two run statuses the deck's run row (tOr('agent.<status>'))
// can now show besides the agent statuses in i18n.js.
export const ko = {
  'sig.check_failed': '검사 실패 · 변경 없음',
  'agent.killed': '중단됨', 'agent.unknown': '알 수 없음',
  'job.kind.run': '워크플로', 'job.kind.shell': '백그라운드 명령', 'job.kind.monitor': '모니터',
  'job.status.running': '실행 중', 'job.status.completed': '끝남', 'job.status.failed': '실패', 'job.status.killed': '중단됨', 'job.status.stopped': '멈춤', 'job.status.unknown': '알 수 없음',
  'job.agent.queued': '시작 전', 'job.agent.running': '실행 중', 'job.agent.quiet': '조용함', 'job.agent.done': '끝남', 'job.agent.failed': '실패', 'job.agent.killed': '중단됨',
  'job.basis.record': '실행 기록', 'job.basis.notice': '완료 알림', 'job.basis.journal': '일지', 'job.basis.inferred': '추론',
  'job.unknown': '완료 알림도 실행 기록도 없고, 띄운 프로세스가 살아 있는지 알 수 없습니다',
  'job.unknown.restart': '컨테이너가 다시 시작되기 전에 띄운 작업입니다. 보고는 오지 않습니다',
  'job.stopped.by': '세션이 TaskStop으로 멈춤',
  'job.exit': '종료 코드 {n}', 'job.events': '이벤트 {n}개', 'job.expires': '{t}에 만료',
  'job.counts': '실행 중 {running} · 실패 {failed} · 알 수 없음 {unknown}',
  'job.phase.none': '단계 없음', 'job.agents.queued': '시작 전 {n}개',
  'job.totals': '에이전트 {agents} · 토큰 {tokens} · 도구 {tools}',
  'job.empty': '백그라운드 작업이 없습니다.',
  'mode.default': '기본', 'mode.auto': '자동 모드', 'mode.acceptEdits': '편집 자동 수락', 'mode.plan': '계획 모드', 'mode.bypassPermissions': '권한 확인 건너뜀', 'mode.dontAsk': '묻지 않음',
  'meta.mode': '권한 모드', 'meta.version': 'Claude Code {v}', 'meta.entrypoint': '시작한 곳',
  'meta.entry.cli': '터미널', 'meta.entry.remote': '클라우드', 'meta.entry.sdk-cli': 'claude -p', 'meta.entry.sdk-ts': 'SDK', 'meta.entry.sdk-py': 'SDK',
  'meta.lastPrompt': '마지막 프롬프트 {ago}', 'meta.worktree': '워크트리 {name}', 'meta.label': '저장소',
};
export const en = {
  'sig.check_failed': 'Check failed · nothing changed',
  'agent.killed': 'stopped', 'agent.unknown': 'unknown',
  'job.kind.run': 'Workflow', 'job.kind.shell': 'Background command', 'job.kind.monitor': 'Monitor',
  'job.status.running': 'running', 'job.status.completed': 'finished', 'job.status.failed': 'failed', 'job.status.killed': 'stopped by the session', 'job.status.stopped': 'stopped', 'job.status.unknown': 'unknown',
  'job.agent.queued': 'not started', 'job.agent.running': 'running', 'job.agent.quiet': 'quiet', 'job.agent.done': 'finished', 'job.agent.failed': 'failed', 'job.agent.killed': 'stopped',
  'job.basis.record': 'run record', 'job.basis.notice': 'completion notice', 'job.basis.journal': 'journal', 'job.basis.inferred': 'inferred',
  'job.unknown': 'No completion notice and no run record, and it cannot be told whether the process that launched it is alive',
  'job.unknown.restart': 'Launched before the container restarted. No report will come',
  'job.stopped.by': 'Stopped by the session with TaskStop',
  'job.exit': 'exit code {n}', 'job.events': '{n} event(s)', 'job.expires': 'expires at {t}',
  'job.counts': 'running {running} · failed {failed} · unknown {unknown}',
  'job.phase.none': 'No phase', 'job.agents.queued': '{n} not started',
  'job.totals': '{agents} agent(s) · {tokens} tokens · {tools} tool calls',
  'job.empty': 'No background work.',
  'mode.default': 'Default', 'mode.auto': 'Auto mode', 'mode.acceptEdits': 'Accept edits', 'mode.plan': 'Plan mode', 'mode.bypassPermissions': 'Bypass permissions', 'mode.dontAsk': "Don't ask",
  'meta.mode': 'Permission mode', 'meta.version': 'Claude Code {v}', 'meta.entrypoint': 'Started from',
  'meta.entry.cli': 'terminal', 'meta.entry.remote': 'cloud', 'meta.entry.sdk-cli': 'claude -p', 'meta.entry.sdk-ts': 'SDK', 'meta.entry.sdk-py': 'SDK',
  'meta.lastPrompt': 'last prompt {ago}', 'meta.worktree': 'worktree {name}', 'meta.label': 'Repository',
};
