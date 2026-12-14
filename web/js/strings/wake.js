// Strings of waking a resting session: why it can or cannot be woken now, the send row's waking buttons, and how a
// woken turn is said (D93, D94). Korean is the source language; English mirrors it key for key.
export const ko = {
  // Why a session cannot be woken (src/core/wake.js WAKE_WHY, web/js/ledger.js WAKE_WHY_WORDS): the composer's title on
  // "깨울 수 없음", the cockpit's editor in full. Off is said where it is seen, short, with the key that turns it on (D94).
  'wake.no': '깨울 수 없음',
  'wake.why.off': '깨우기 꺼짐 (정책 wake.enabled)',
  'wake.why.nohook': '이 세션에서 Centaur 훅이 보이지 않습니다',
  'wake.why.old_claude': '이 세션의 Claude Code({v})는 깨우기에 필요한 2.1.345보다 낮습니다',
  'wake.why.unknown_claude': '이 세션의 Claude Code 판을 알 수 없어 깨우지 않습니다 — 깨우기는 2.1.345 이상에서만 됩니다',
  'wake.why.limited': '사용 한도로 멈춘 세션은 깨우지 않습니다 — 한도가 풀린 뒤에',
  'wake.why.limit': '사용 한도가 풀렸지만 그 턴은 Stop 훅 없이 끝나 깨우기 대기자가 없습니다',
  'wake.why.interrupted': 'Esc로 끊긴 턴 뒤에는 깨우기 대기자가 없습니다(Stop 훅이 돌지 않음)',
  'wake.why.failed': 'API 오류로 끝난 턴 뒤에는 깨우기 대기자가 없습니다(Stop 대신 StopFailure)',
  'wake.why.unknown_process': '이 세션의 프로세스가 살아 있는지 관제탑이 확인할 수 없어 깨우지 않습니다',
  'wake.why.stopping': '이 세션에 멈춤이 걸려 있어 깨우지 않습니다',
  'wake.why.expired': '깨우기 창({min}분)이 닫혔습니다 — 다음 턴이 끝나면 다시 열립니다',
  'wake.why.lost': '깨우기 대기자가 응답하지 않습니다 — 세션이 닫혔거나 Claude Code가 그것을 멈췄습니다',
  'wake.why.evicted': '깨울 수 있는 세션 수(wake.maxSessions {n})를 넘어, 가장 오래 쉰 이 세션의 대기자를 풀었습니다',
  'wake.why.moved': '이 세션의 프로세스가 다른 대화로 옮겨 갔습니다(/clear나 /resume)',
  // The waiter took the human's message and the session waits for the turn it woke: that turn's Stop arms the next
  // waiter (W4-WAKE-3, S1) — not "no waiter came".
  'wake.why.handed': '깨운 턴을 기다리는 중 — 그 턴이 끝나면 다시 깨울 수 있습니다',
  // A waiter arms with the tower once, as the turn ends, under a key that tower made then (W1 P4b): not only an older
  // plugin or a tower started later — waking off then, the tower not up or restarted since, all leave this rest with none.
  'wake.why.not_armed': '이 쉼에는 깨우기 대기자가 없습니다 — 대기자는 턴이 끝날 때 관제탑에 한 번만 겁니다(그때 관제탑이 없었거나 그 뒤에 다시 떴거나, 깨우기가 꺼져 있었거나, 플러그인이 대기자 없는 판). 다음 턴이 끝나면 다시 겁니다',
  // Wakes in a row without a prompt of the human's: the count Claude Code stops at starts again on a tool call, not on a
  // prompt typed (hooks.md, Stop; review-wake 12).
  'wake.streak.short': '프롬프트 없이 {n}번 깨움',
  'wake.streak': '사람의 프롬프트 없이 {n}번 깨웠습니다 — Claude Code는 도구 호출 없이 이어진 턴을 8번에서 멈출 수 있습니다(문서). 그 수는 Claude가 도구를 부를 때 다시 셉니다',
  // The cockpit (src/cli/cockpit): the editor's confirm line when what it sends wakes the session, and what was done.
  'ck.do.wake': '{label}을(를) 깨워 이 글을 보냅니다',
  'ck.do.wake.ack': '{label}의 마지막 응답은 질문이었거나 알 수 없습니다 — 읽었다면 깨워서 보냅니다',
  'ck.sent.wake': '깨움을 보냈습니다 — {label}',
};

export const en = {
  'wake.no': 'cannot be woken',
  'wake.why.off': 'waking is off (policy wake.enabled)',
  'wake.why.nohook': 'No Centaur hook has been seen from this session',
  'wake.why.old_claude': 'This session\'s Claude Code ({v}) is older than the 2.1.345 waking needs',
  'wake.why.unknown_claude': 'This session\'s Claude Code version is not known, so it is not woken — waking needs 2.1.345 or newer',
  'wake.why.limited': 'A session stopped by a usage limit is not woken — wait until the limit lifts',
  'wake.why.limit': 'The usage limit lifted, but that turn ended with no Stop hook, so no wake waiter came',
  'wake.why.interrupted': 'After a turn stopped with Esc there is no wake waiter (no Stop hook runs)',
  'wake.why.failed': 'After a turn that ended on an API error there is no wake waiter (StopFailure runs instead of Stop)',
  'wake.why.unknown_process': 'The tower cannot check whether this session\'s process is alive, so it is not woken',
  'wake.why.stopping': 'A stop is armed for this session, so it is not woken',
  'wake.why.expired': 'The wake window ({min} min) has closed — it opens again when the next turn ends',
  'wake.why.lost': 'The wake waiter is not answering — the session closed, or Claude Code stopped it',
  'wake.why.evicted': 'Over the number of sessions that can be woken (wake.maxSessions {n}), this longest-resting session\'s waiter was let go',
  'wake.why.moved': 'This session\'s process moved on to another conversation (/clear or /resume)',
  'wake.why.handed': 'waiting for the turn it woke — it can be woken again once that turn ends',
  'wake.why.not_armed': 'No wake waiter is armed for this rest — a waiter arms with the tower once, as the turn ends (the tower was not up then or has restarted since, waking was off, or the plugin is a version without one). The next turn\'s end arms one again',
  'wake.streak.short': 'woken {n} times without a prompt',
  'wake.streak': 'Woken {n} times without a prompt of yours — Claude Code may stop turns that go on with no tool call after 8 in a row (docs); that count starts again when Claude calls a tool',
  'ck.do.wake': 'Wake {label} and send this',
  'ck.do.wake.ack': '{label}\'s last reply asked a question, or that cannot be told — if you have read it, wake and send',
  'ck.sent.wake': 'Wake sent — {label}',
};
