// Strings of the autopilot. Korean is the source language; English mirrors it key for key. The code picks each of
// them through an explicit map (a level's name: LEVEL_WORD in web/js/words.js) or by its whole name (a broken journal's
// alarm: alarmWords in web/js/clients.js, alarmText in src/cli/cockpit/app.js), never by building a key from data. The
// prefix auth.alarm. is in scripts/string-use.js's DYNAMIC_PREFIXES for the door's own alarms, not for these. The words
// of the autopilot routes' refusals (src/server/routes/pilot.js) are err.code.<code>, as every refusal's are: that
// prefix is in DYNAMIC_PREFIXES for all of them.
export const ko = {
  'ap.level.0': '끔', 'ap.level.1': '제안만', 'ap.level.2': '묻고 함', 'ap.level.3': '알아서 함', 'ap.level.4': '맡김',
  'auth.alarm.journal_chain': '{partition} 칸의 결정 일지 사슬이 {line}번 줄에서 끊겼습니다. 그 칸은 AP 0입니다. 관제탑이 꺼진 동안 누가 일지를 고쳤을 수 있습니다.',
  'auth.alarm.journal_unreadable': '{partition} 칸의 결정 일지를 읽지 못했습니다. 그 칸은 AP 0입니다. 다시 읽힐 때까지 일지에 줄을 적지 않습니다.',
  'err.code.pilot_off': '오토파일럿이 꺼져 있습니다. 정책의 pilot.enabled를 켜야 씁니다.',
  'err.code.pilot_needs_auth': '인증을 끄고(--no-auth) 띄운 관제탑에서는 오토파일럿의 단과 칸을 바꿀 수 없습니다.',
  'err.code.level_locked': '이 판에서 열지 않은 단입니다.',
  'err.code.unknown_partition': '이 관제탑이 모르는 칸입니다.',
  'err.code.bad_gauge': '단의 꼴이 맞지 않습니다. 종류와 세션은 단보다 낮게만 둘 수 있습니다.',
  'err.code.bad_partition_kind': '칸의 종류는 개인이나 회사입니다.',
  'err.code.bad_partition_name': '칸의 이름은 40자까지, 제어 문자 없이 씁니다.',
  'err.code.nothing_to_confirm': '지난 실행에서 읽은 선언이 없어 확인할 것이 없습니다.',
};

export const en = {
  'ap.level.0': 'Off', 'ap.level.1': 'Suggests', 'ap.level.2': 'Asks first', 'ap.level.3': 'Acts on its own', 'ap.level.4': 'Delegated',
  'auth.alarm.journal_chain': 'The decision journal of account {partition} breaks at line {line}. That account is at AP 0. Someone may have edited the journal while no tower ran.',
  'auth.alarm.journal_unreadable': 'The decision journal of account {partition} could not be read. That account is at AP 0. No line is written to it until it can be read again.',
  'err.code.pilot_off': 'The autopilot is off. Turn pilot.enabled on in the policy to use it.',
  'err.code.pilot_needs_auth': 'With authentication off (--no-auth), the autopilot\'s level and accounts cannot be changed.',
  'err.code.level_locked': 'This version does not open that level.',
  'err.code.unknown_partition': 'This tower has no such account.',
  'err.code.bad_gauge': 'Not a level this tower takes: kinds and sessions can only be set lower than the level.',
  'err.code.bad_partition_kind': 'An account is personal or work.',
  'err.code.bad_partition_name': 'An account\'s name is at most 40 characters, with no control characters.',
  'err.code.nothing_to_confirm': 'There is no declaration from an earlier run to confirm.',
};
