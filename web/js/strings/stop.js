// Strings of stopping a turn from the tower: the stop button and key, the flag on a strip, the refusals of the stop
// routes and the ledger's words for a stop (D85) — and the page's words the stop wave adds around it: a notification's
// tail and a hidden tab that counts as watching (D90), the gate's scope in the connection sheet (D88). Korean is the
// source language; English mirrors it key for key.
export const ko = {
  // Where a stop would reach the session, or why it cannot (web/js/delivery.js stopOf).
  'stop.nohook': '이 세션에서 Centaur 훅이 보이지 않아 멈출 수 없습니다.',
  'stop.where.working': '다음 훅 지점(셸이나 PowerShell 명령, MCP 호출, 서브에이전트 · 워크플로 시작, 질문 · 계획, 권한 프롬프트)이나 턴 끝에서 멈춥니다. 이미 도는 명령 하나는 끝까지 가고, 파일 읽기와 편집은 그 지점이 올 때까지 이어집니다.',
  'stop.where.agent': '서브에이전트가 도는 중입니다 — 그 서브에이전트를 다음 훅 지점에서 멈추고, 그 호출이 돌아오면 세션의 턴을 멈춥니다.',
  'stop.where.approval': '기다리는 승인 요청을 거부하고 턴을 멈춥니다.',
  'stop.where.answer': '터미널의 질문이나 권한 프롬프트에 답하기 전에는 훅 지점이 없습니다 — 그 터미널에서 Esc로 멈추세요.',
  'stop.where.band': '띠에서 기다리는 요청을 거두고 턴을 멈춥니다.',
  // The deck's stop place (web/js/deck.js): the button, its confirm, and what a stop that was asked for has come to. What
  // the hook took is not yet a stopped turn: only the transcript says that (review-truth 2).
  'stop.btn': '■ 이 턴 멈추기',
  'stop.confirm': '멈춤 확인',
  'stop.armed': '■ 멈춤 요청됨 · 다음 훅 지점에서',
  'stop.applied': '■ 훅이 멈춤을 받아 감 · {via} · {ago} — 턴이 멈춘 것은 아직 기록에서 보지 못함',
  'stop.applied.agent': '■ 서브에이전트의 훅이 멈춤을 받아 감 · 세션의 턴은 그 호출이 돌아오면 멈춤',
  'stop.applied.row': '■ 훅이 멈춤을 받아 감(턴이 멈춘 것은 아직 못 봄)',
  'stop.ended': '턴이 멈췄습니다 · {ago}',
  'stop.ended.first': '멈춤이 닿기 전에 턴이 끝났습니다',
  // A subagent's hook took it, and the session's turn ended before a hook of its own did (src/core/flow.js stopOutcome).
  'stop.ended.agentFirst': '서브에이전트의 훅이 멈춤을 받아 갔고, 세션의 턴은 그 멈춤 없이 끝났습니다',
  'stop.ended.unconfirmed': '멈춤 요청은 끝났지만 턴이 멈춘 것을 기록에서 보지 못했습니다',
  'stop.ended.failed': '멈춤을 건 턴이 오류로 끝났습니다',
  'stop.expired': '훅 지점이 오지 않은 채 세션이 15분 동안 일하지 않아 멈춤 요청을 거뒀습니다',
  // A subagent's hook took it, and the session's own turn reached no hook point of its own in those fifteen minutes: it
  // went to the session (taking it back is refused), so it was not withdrawn; whether the turn stopped is not known.
  'stop.expired.agent': '서브에이전트의 훅이 멈춤을 받아 갔고, 세션의 턴은 자기 훅 지점에 오지 않은 채 15분 동안 일하지 않아 관제탑이 더 기다리지 않습니다',
  // It denied the approval request waiting for the session when it was asked for, and no hook point came in fifteen
  // minutes: that denial went to the session (taking it back is refused), so it was not withdrawn either.
  'stop.expired.denied': '멈춤이 기다리던 승인 요청을 거부했고, 훅 지점이 오지 않은 채 세션이 15분 동안 일하지 않아 관제탑이 더 기다리지 않습니다',
  'stop.unreached': '멈춤이 세션에 닿지 않습니다 — 훅이 관제탑에 묻지 않고 있습니다. 터미널에서 Esc로 멈추세요',
  // The cockpit's row C says it short, beside the session's name and state, with what to do kept (src/cli/cockpit/footer.js);
  // so does the terminal's alarm line where it has no room for the whole sentence (src/cli/lines.js, the watch at 80 columns).
  'stop.unreached.row': '■ 멈춤이 닿지 않음 · 터미널에서 Esc로 멈추세요',
  'stop.flag': '멈춤 요청이 걸려 있음',
  'pg.key.stop': '이 턴 멈추기 (확인 자리를 엽니다)',
  // The cockpit (src/core/keymap.js session.stop, src/cli/cockpit).
  'key.session.stop': '이 턴 멈추기',
  'ck.do.stop': '{label}의 턴 멈추기 — {where}',
  'ck.sent.stop': '멈춤을 걸었습니다 — {label}',
  // The ledger's stop (web/js/flow.js), in the deck's words where it has them: "stopped" only for a stop the transcript
  // showed stopping a turn. And an approval a stop denied (C4).
  'flow.kind.d.stop': '멈춤',
  'flow.stopped': '■ 관제탑에서 멈춤 · {via}',
  'flow.stopped.plain': '■ 관제탑에서 멈춤',
  'flow.stop.applied': '■ 훅이 멈춤을 받아 감 · {via} — 턴이 멈춘 것은 아직 기록에서 보지 못함',
  'flow.stop.cancelled': '멈춤 요청을 취소함',
  'flow.ap.stopped': '멈춤으로 거부됨',
  // The connection sheet's "자리를 비우면" (web/js/clients.js gateFacts): what the gate sees (D88), and what a hidden tab
  // with notifications does while gate.waitForNotified is on (D90).
  'cl.away.scope': '게이트가 보는 도구: Bash · PowerShell · MCP 도구 · 에이전트와 워크플로 시작(직접 쓴 규칙이 있을 때). 파일 편집과 웹 요청은 보지 않습니다 — Claude Code의 권한 모드가 정합니다.',
  'cl.away.notified': '알림을 켠 가려진 탭이 있으면 승인 요청이 관제탑에서 {s}초까지 기다리고 알림을 보냅니다. 아무도 오지 않으면 그동안 세션이 멈춰 있다가 터미널로 갑니다.',
  // A desktop notification's tail (web/js/notify.js): an approval that went to the terminal because nobody watched (H9),
  // and an approval while a hidden tab with notifications counts as watching (D90).
  'nf.answer.unwatched': '관제탑을 보는 사람이 없어 승인 요청이 터미널로 갔습니다 — 답은 그 세션에서',
  'nf.approval': '{who}의 승인 요청 — {s}초 안에 관제탑에서 결정하세요. 그 뒤에는 터미널로 갑니다',
};

export const en = {
  'stop.nohook': 'No Centaur hook has been seen from this session, so it cannot be stopped.',
  'stop.where.working': 'Stops at the next hook point (a shell or PowerShell command, an MCP call, a subagent or workflow start, a question or a plan, a permission prompt) or at the turn\'s end. A command already running runs to the end, and file reads and edits go on until such a point comes.',
  'stop.where.agent': 'A subagent is running — it stops at its next hook point, and the session\'s turn stops when that call returns.',
  'stop.where.approval': 'Denies the waiting approval and stops the turn.',
  'stop.where.answer': 'No hook point until the question or permission prompt is answered — press Esc in that terminal.',
  'stop.where.band': 'Withdraws the request waiting in the band and stops the turn.',
  'stop.btn': '■ Stop this turn',
  'stop.confirm': 'Confirm stop',
  'stop.armed': '■ Stop requested · at the next hook point',
  'stop.applied': '■ The hook took the stop · {via} · {ago} — the turn stopping not yet seen in the record',
  'stop.applied.agent': '■ A subagent\'s hook took the stop · the session\'s turn stops when that call returns',
  'stop.applied.row': '■ The hook took the stop (the turn stopping not yet seen)',
  'stop.ended': 'The turn stopped · {ago}',
  'stop.ended.first': 'The turn ended before the stop reached it',
  'stop.ended.agentFirst': 'A subagent\'s hook took the stop; the session\'s turn ended without it',
  'stop.ended.unconfirmed': 'The stop request ended, but the record does not show the turn stopping',
  'stop.ended.failed': 'The turn the stop was for ended on an error',
  'stop.expired': 'No hook point came and the session was not seen at work for 15 minutes; the stop request was withdrawn',
  'stop.expired.agent': 'A subagent\'s hook took the stop; the session\'s own turn reached no hook point of its own and was not seen at work for 15 minutes, so the tower no longer waits for it',
  'stop.expired.denied': 'The stop denied the approval request that was waiting; no hook point came and the session was not seen at work for 15 minutes, so the tower no longer waits',
  'stop.unreached': 'The stop is not reaching the session — its hooks are not asking the tower. Press Esc in its terminal',
  'stop.unreached.row': '■ Stop not reaching · press Esc in its terminal',
  'stop.flag': 'A stop request is pending',
  'pg.key.stop': 'Stop this turn (opens the confirm place)',
  'key.session.stop': 'Stop this turn',
  'ck.do.stop': 'Stop {label}\'s turn — {where}',
  'ck.sent.stop': 'Stop requested — {label}',
  'flow.kind.d.stop': 'Stop',
  'flow.stopped': '■ Stopped from the tower · {via}',
  'flow.stopped.plain': '■ Stopped from the tower',
  'flow.stop.applied': '■ The hook took the stop · {via} — the turn stopping not yet seen in the record',
  'flow.stop.cancelled': 'Stop request cancelled',
  'flow.ap.stopped': 'denied by a stop',
  'cl.away.scope': 'The gate sees: Bash, PowerShell, MCP tools, and agent and workflow starts (when you wrote a rule for them). It does not see file edits or web requests — Claude Code\'s permission mode decides those.',
  'cl.away.notified': 'While a hidden tab with notifications is open, approvals wait in the tower up to {s}s and notify you. If nobody comes, the session waits that long and then asks in the terminal.',
  'nf.answer.unwatched': 'Nobody was watching the tower, so the approval went to the terminal — answer in that session',
  'nf.approval': 'Approval request from {who} — decide in the tower within {s}s, or it goes to the terminal',
};
