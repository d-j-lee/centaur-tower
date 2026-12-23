// Strings of the words every surface says alike (D46) about what happened while the human was away, the account, a
// session's key metadata, the next compaction, the hooks' error log and a job's basis: web/js/words.js says them for the
// terminals (centaur watch, the 관제 터미널, glance, the status line) and the page. Korean is the source language;
// English mirrors it key for key.
//
// Counts read "<what> {n}" (as the cockpit's away recap does). An estimate's mark is inside its words, never a piece of
// its own: in Korean it is the same "(추정)" as a state's inferred basis (wd.inferred), and a reader that tells the basis
// from a line must find it inside the whole label.
export const ko = {
  'since.h': '마지막으로 본 뒤',
  'since.sessions': '세션 {n}개에서', 'since.rateLimited': '사용 한도 멈춤 {n}',
  'since.runs': '끝난 워크플로 {n}', 'since.runs.failed': '실패 {n}', 'since.runs.lost': '잃음 {n}', 'since.runs.killed': '중단 {n}',
  'since.push': '푸시 명령 {n}', 'since.pr': 'PR {n}', 'since.files': '바뀐 파일 {n}', 'since.files.min': '바뀐 파일 {n}개 이상', 'since.auto': '자동 턴 {n}', 'since.compactions': '압축 {n}',
  // acct.unknown.head: the same where it starts a line (a language with capitals starts it with one).
  'acct.unknown': '한도 사용률 모름', 'acct.unknown.head': '한도 사용률 모름', 'acct.resets': '{at} 초기화',
  // sig.rate_limited.until with the mark: the stop as a session that did not meet it reads it.
  'acct.stop.est': '사용 한도로 멈춤 · {at}에 풀림 (추정)',
  // After the first account's stop: another account's, or how many more are stopped. short: a named account's stop, and how
  // many more, where the page's head has no room for their whole words (accountLines, others: 'count'); in Korean it has.
  'acct.also': '{name}도 멈춤({at}에 풀림)', 'acct.also.n': '외 {n}개 계정도 멈춤',
  'acct.stop.short': '사용 한도로 멈춤 · {at}에 풀림', 'acct.also.short': '외 {n}개 계정도 멈춤',
  'acct.window.five_hour': '5시간 한도', 'acct.window.seven_day': '7일 한도',
  'meta.effort': 'effort {e}',
  'cmp.next': '다음 압축까지 {n}k (추정)', 'cmp.near': '곧 압축 (추정)', 'cmp.every': '{t}마다 압축',
  'hook.grew': '⚠ 관제탑이 시작한 뒤 훅 오류 기록이 늘었습니다',
  // A job's basis `notice`: what the session's transcript says, a task notice or the session's own TaskStop (jobBasisWord).
  'basis.transcript': '대화 기록',
  'basis.transcript.tip': '세션의 대화 기록이 이렇게 말합니다: Claude Code의 작업 알림, 또는 세션이 TaskStop으로 멈춘 결과입니다',
};

export const en = {
  'since.h': 'Since you last looked',
  'since.sessions': 'in {n} session(s)', 'since.rateLimited': 'usage-limit stops {n}',
  'since.runs': 'workflows ended {n}', 'since.runs.failed': 'failed {n}', 'since.runs.lost': 'lost {n}', 'since.runs.killed': 'stopped {n}',
  'since.push': 'push commands {n}', 'since.pr': 'PRs {n}', 'since.files': 'files changed {n}', 'since.files.min': 'files changed at least {n}', 'since.auto': 'auto turns {n}', 'since.compactions': 'compactions {n}',
  'acct.unknown': 'limit use unknown', 'acct.unknown.head': 'Limit use unknown', 'acct.resets': 'resets {at}',
  'acct.stop.est': 'Stopped by a usage limit · lifts at {at} (est.)',
  'acct.also': '{name} also stopped (lifts at {at})', 'acct.also.n': '+{n} more accounts stopped',
  'acct.stop.short': 'Stopped · lifts at {at}', 'acct.also.short': '+{n} stopped',
  'acct.window.five_hour': '5-hour limit', 'acct.window.seven_day': '7-day limit',
  'meta.effort': 'effort {e}',
  'cmp.next': 'next compaction in {n}k (est.)', 'cmp.near': 'compaction near (est.)', 'cmp.every': 'compacts every {t}',
  'hook.grew': '⚠ The hooks\' error log grew since the tower started',
  'basis.transcript': 'transcript',
  'basis.transcript.tip': 'The session\'s transcript says so: Claude Code\'s task notice, or the result of the session\'s own TaskStop',
};
