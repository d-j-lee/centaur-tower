// Strings of P10 (the status line and `centaur glance`). Korean is the source language; English mirrors it key for key.
export const ko = {
  'sl.towerOff': '관제탑 꺼짐', 'sl.towerOn': '관제탑 켜짐', 'sl.gateOff': '게이트 꺼짐', 'sl.gateOn': '게이트 켜짐',
  'sl.noGlance': '한눈 파일 없음 (glance.write)', 'sl.stale': '{age} 전 정보',
  'sl.rate5h': '5시간 {n}%', 'sl.rate7d': '7일 {n}%', 'sl.pr': 'PR #{n}', 'sl.worktree': '워크트리 {name}', 'sl.othersWaiting': '+{n}',
  'sl.pr.approved': '승인됨', 'sl.pr.pending': '리뷰 대기', 'sl.pr.changes_requested': '수정 요청', 'sl.pr.draft': '초안',
  'sl.failed': 'centaur 상태 줄 오류: {why}',
  'sl.badOption': 'centaur 상태 줄: settings.json의 명령에 틀린 옵션이 있습니다 — {why}',
  'gl.title': '관제탑', 'gl.watching': '지켜보는 중', 'gl.away': '자리 비움', 'gl.at': '{time} 기준', 'gl.changed': '{time}부터 그대로',
  'gl.built': '관제탑이 떠 있지 않아 세션 파일을 직접 읽었습니다',
  'gl.builtNoWrite': '관제탑이 한눈 파일을 쓰지 않아 (glance.write: false) 세션 파일을 직접 읽었습니다',
  'gl.builtNoGlance': '관제탑의 한눈 파일이 없어 세션 파일을 직접 읽었습니다',
  'gl.stale': '관제탑의 한눈이 {age} 전 것입니다 — 관제탑이 멈췄을 수 있습니다',
  'gl.idle': '쉬는 세션 {n}개 (모두 보려면 --all)', 'gl.empty': '보이는 세션이 없습니다', 'gl.open': '덱에서 열기: {url}',
};

export const en = {
  'sl.towerOff': 'tower off', 'sl.towerOn': 'tower on', 'sl.gateOff': 'gate off', 'sl.gateOn': 'gate on',
  'sl.noGlance': 'no glance file (glance.write)', 'sl.stale': 'as of {age} ago',
  'sl.rate5h': '5h {n}%', 'sl.rate7d': '7d {n}%', 'sl.pr': 'PR #{n}', 'sl.worktree': 'worktree {name}', 'sl.othersWaiting': '+{n}',
  'sl.pr.approved': 'approved', 'sl.pr.pending': 'review pending', 'sl.pr.changes_requested': 'changes requested', 'sl.pr.draft': 'draft',
  'sl.failed': 'centaur status line error: {why}',
  'sl.badOption': 'centaur status line: the command in settings.json has a wrong option — {why}',
  'gl.title': 'Tower', 'gl.watching': 'watching', 'gl.away': 'away', 'gl.at': 'as of {time}', 'gl.changed': 'unchanged since {time}',
  'gl.built': 'No tower is running: the session files were read directly',
  'gl.builtNoWrite': 'The tower writes no glance (glance.write: false): the session files were read directly',
  'gl.builtNoGlance': 'The tower left no glance file: the session files were read directly',
  'gl.stale': 'The tower\'s glance is {age} old — the tower may have stopped',
  'gl.idle': '{n} idle session(s) (--all shows them)', 'gl.empty': 'No sessions to show', 'gl.open': 'Open in the deck: {url}',
};
