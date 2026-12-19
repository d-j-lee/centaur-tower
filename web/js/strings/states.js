// Strings of the states and reasons a session can be in beyond the four states' own words: their reasons, their
// signals and how the surfaces say them (src/core/status.js, attention.js; D86, D87). Korean is the source language;
// English mirrors it key for key.
//
// The reasons and signals are said through `reason.<reason>` and `sig.<code>` (web/js/rack.js, words.js, src/cli/lines.js).
// What the terminal says of a stop (src/core/feed.js stop beats, src/cli/lines.js; D85) and of a headless session's
// approvals in the away recap (H8) is here too: this package's surfaces speak from this file alone.
export const ko = {
  // An MCP server waits on the human's input (Notification elicitation_dialog, D86).
  'reason.elicitation': 'MCP 입력 대기', 'sig.elicitation': 'MCP 입력 대기',
  // A usage limit's wait (D87): lifted with nobody continuing, continuing on its own, waiting for Enter after a sleep.
  'reason.limit_lifted': '한도 풀림', 'sig.limit_lifted': '사용 한도가 풀림 · 다시 넣어야 이어 감',
  'reason.resuming': '한도 뒤 이어 가는 중',
  'reason.quota_enter': '한도 풀림 · Enter를 기다림', 'sig.quota_enter': '한도가 풀렸지만 Claude Code가 그 터미널의 Enter를 기다립니다',
  'sig.rate_limited.auto': '사용 한도로 멈춤 · {at}에 스스로 이어 감(추정)',
  // The away recap: a headless session's approvals that went back as asks ended as denials (H8); those that expired
  // ended with no terminal to ask, whether as a denial is not known.
  'ck.away.denied': '헤드리스에서 거부로 끝난 승인 {n}', 'ck.away.ended': '헤드리스에서 물을 터미널 없이 끝난 승인 {n}',
  // The terminal's line of such a request that expired, in the same words (src/cli/lines.js).
  'f.ap.expired.headless': '기한이 지나 끝남 · 물을 터미널이 없음',
  // A stop's steps as the terminal tells them (D85). "Taken" is the hook's word only; that the turn stopped is the
  // transcript's to show.
  'f.stop.requested': '■ 멈춤 요청됨 · 다음 훅 지점에서', 'f.stop.agent': '■ 서브에이전트가 멈춤을 받아 감 · 세션의 턴은 그 호출이 돌아오면',
  'f.stop.applied': '■ 훅이 멈춤을 받아 감', 'f.stop.stopped': '■ 턴이 멈춤', 'f.stop.first': '멈춤이 닿기 전에 턴이 끝남',
  'f.stop.agentFirst': '서브에이전트가 멈춤을 받아 감 · 세션의 턴은 그 멈춤 없이 끝남',
  'f.stop.failed': '멈춤을 건 턴이 오류로 끝남', 'f.stop.unconfirmed': '멈춤이 끝났지만 턴이 멈췄는지 기록으로 확인되지 않음',
  'f.stop.cancelled': '멈춤 요청을 취소함', 'f.stop.expired': '훅 지점이 오지 않은 채 세션이 15분 동안 일하지 않아 멈춤 요청을 거둠',
  'f.stop.agentExpired': '서브에이전트가 멈춤을 받아 감 · 세션의 턴은 자기 훅 지점에 오지 않은 채 15분 동안 일하지 않아 더 기다리지 않음',
  'f.stop.deniedExpired': '멈춤이 기다리던 승인을 거부함 · 훅 지점이 오지 않은 채 세션이 15분 동안 일하지 않아 더 기다리지 않음',
  'f.stop.unreached': '멈춤이 세션에 닿지 않음 — 훅이 관제탑에 묻지 않고 있습니다. 터미널에서 Esc로 멈추세요',
  // The same steps where the line has no room for the whole sentence (the watch at 80 columns, several sessions followed):
  // short, what became of the stop kept (src/cli/lines.js STOP_NARROW).
  'f.stop.agent.short': '■ 서브에이전트가 받아 감 · 턴은 그 호출 뒤 멈춤', 'f.stop.agentFirst.short': '서브에이전트가 받아 감 · 턴은 멈춤 없이 끝남',
  'f.stop.unconfirmed.short': '멈춤이 끝남 · 턴이 멈췄는지 확인 안 됨', 'f.stop.expired.short': '15분 동안 훅 지점 없음 · 멈춤 요청을 거둠',
  'f.stop.agentExpired.short': '서브에이전트가 받아 감 · 15분 뒤 더 기다리지 않음', 'f.stop.deniedExpired.short': '기다리던 승인을 거부함 · 15분 뒤 더 기다리지 않음',
  'f.ap.stopped': '멈춤으로 거부됨',
};

export const en = {
  'reason.elicitation': 'MCP input', 'sig.elicitation': 'MCP input',
  'reason.limit_lifted': 'Limit lifted', 'sig.limit_lifted': 'Usage limit lifted · prompt again to continue',
  'reason.resuming': 'Continuing after the limit',
  'reason.quota_enter': 'Limit lifted · waiting for Enter', 'sig.quota_enter': 'The limit lifted, but Claude Code waits for Enter in its terminal',
  'sig.rate_limited.auto': 'Stopped by a usage limit · continues on its own at {at} (estimate)',
  'ck.away.denied': 'approvals denied in headless sessions {n}', 'ck.away.ended': 'approvals ended in headless sessions, no terminal to ask {n}',
  'f.ap.expired.headless': 'expired and ended · no terminal to ask',
  'f.stop.requested': '■ Stop requested · at the next hook point', 'f.stop.agent': '■ A subagent took the stop · the session\'s turn stops when that call returns',
  'f.stop.applied': '■ The hook took the stop', 'f.stop.stopped': '■ The turn stopped', 'f.stop.first': 'The turn ended before the stop reached it',
  'f.stop.agentFirst': 'A subagent took the stop · the session\'s turn ended without it',
  'f.stop.failed': 'The turn the stop was for ended on an error', 'f.stop.unconfirmed': 'The stop ended, but the transcript does not show the turn stopped',
  'f.stop.cancelled': 'Stop request cancelled', 'f.stop.expired': 'No hook point came and the session was not seen at work for 15 minutes; the stop request was withdrawn',
  'f.stop.agentExpired': 'A subagent took the stop · the session\'s own turn reached no hook point and was not seen at work for 15 minutes; the tower no longer waits',
  'f.stop.deniedExpired': 'The stop denied the waiting approval · no hook point came and the session was not seen at work for 15 minutes; the tower no longer waits',
  'f.stop.unreached': 'The stop is not reaching the session — its hooks are not asking the tower. Press Esc in its terminal',
  'f.stop.agent.short': '■ A subagent took the stop · the turn stops after it', 'f.stop.agentFirst.short': 'A subagent took the stop · the turn ended without it',
  'f.stop.unconfirmed.short': 'The stop ended · the turn stopping not seen', 'f.stop.expired.short': 'No hook point in 15 min · stop request withdrawn',
  'f.stop.agentExpired.short': 'A subagent took it · 15 min on, no longer waiting', 'f.stop.deniedExpired.short': 'Denied the approval · 15 min on, no longer waiting',
  'f.ap.stopped': 'denied by a stop',
};
