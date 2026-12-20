// Strings of the autopilot. Korean is the source language; English mirrors it key for key. The code picks each of
// them through an explicit map (a level's name: LEVEL_WORD in web/js/words.js) or by its whole name (a broken journal's
// alarm: alarmWords in web/js/clients.js, alarmText in src/cli/cockpit/app.js), never by building a key from data. The
// prefix auth.alarm. is in scripts/string-use.js's DYNAMIC_PREFIXES for the door's own alarms, not for these.
export const ko = {
  'ap.level.0': '끔', 'ap.level.1': '제안만', 'ap.level.2': '묻고 함', 'ap.level.3': '알아서 함', 'ap.level.4': '맡김',
  'auth.alarm.journal_chain': '{partition} 칸의 결정 일지 사슬이 {line}번 줄에서 끊겼습니다. 그 칸은 AP 0입니다. 관제탑이 꺼진 동안 누가 일지를 고쳤을 수 있습니다.',
  'auth.alarm.journal_unreadable': '{partition} 칸의 결정 일지를 읽지 못했습니다. 그 칸은 AP 0입니다. 다시 읽힐 때까지 일지에 줄을 적지 않습니다.',
};

export const en = {
  'ap.level.0': 'Off', 'ap.level.1': 'Suggests', 'ap.level.2': 'Asks first', 'ap.level.3': 'Acts on its own', 'ap.level.4': 'Delegated',
  'auth.alarm.journal_chain': 'The decision journal of account {partition} breaks at line {line}. That account is at AP 0. Someone may have edited the journal while no tower ran.',
  'auth.alarm.journal_unreadable': 'The decision journal of account {partition} could not be read. That account is at AP 0. No line is written to it until it can be read again.',
};
