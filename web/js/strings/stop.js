// Strings of stopping a turn from the tower (D85): where a stop reaches a session or why it cannot, and the cockpit's
// stop. Korean is the source language; English mirrors it key for key.
export const ko = {
  // Where a stop would reach the session, or why it cannot (web/js/delivery.js stopOf).
  'stop.nohook': '이 세션에서 Centaur 훅이 보이지 않아 멈출 수 없습니다.',
  'stop.where.working': '다음 도구 호출 전이나 지금 도구 묶음이 끝난 뒤 멈춥니다. 이미 도는 명령 하나와 파일 편집은 끝까지 갑니다.',
  'stop.where.agent': '서브에이전트가 도는 중입니다 — 그 서브에이전트를 다음 훅 지점에서 멈추고, 그 호출이 돌아오면 세션의 턴을 멈춥니다.',
  'stop.where.approval': '기다리는 승인 요청을 거부하고 턴을 멈춥니다.',
  'stop.where.answer': '터미널의 질문이나 권한 프롬프트에 답하기 전에는 훅 지점이 없습니다 — 그 터미널에서 Esc로 멈추세요.',
  'stop.where.band': '띠에서 기다리는 요청을 거두고 턴을 멈춥니다.',
  'stop.armed': '■ 멈춤 요청됨 · 다음 훅 지점에서',
  'stop.applied.row': '■ 훅이 멈춤을 받아 감(턴이 멈춘 것은 아직 못 봄)',
  // The cockpit (src/core/keymap.js session.stop, src/cli/cockpit): its confirm line, what it sent, and row C's word for a
  // stop that stands (src/cli/cockpit/footer.js).
  'key.session.stop': '이 턴 멈추기',
  'ck.do.stop': '{label}의 턴 멈추기 — {where}',
  'ck.sent.stop': '멈춤을 걸었습니다 — {label}',
};

export const en = {
  'stop.nohook': 'No Centaur hook has been seen from this session, so it cannot be stopped.',
  'stop.where.working': 'Stops before the next tool call or after the current tool batch. A command already running, and file edits, run to the end.',
  'stop.where.agent': 'A subagent is running — it stops at its next hook point, and the session\'s turn stops when that call returns.',
  'stop.where.approval': 'Denies the waiting approval and stops the turn.',
  'stop.where.answer': 'No hook point until the question or permission prompt is answered — press Esc in that terminal.',
  'stop.where.band': 'Withdraws the request waiting in the band and stops the turn.',
  'stop.armed': '■ Stop requested · at the next hook point',
  'stop.applied.row': '■ The hook took the stop (the turn stopping not yet seen)',
  'key.session.stop': 'Stop this turn',
  'ck.do.stop': 'Stop {label}\'s turn — {where}',
  'ck.sent.stop': 'Stop requested — {label}',
};
