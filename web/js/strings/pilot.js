// Strings of the autopilot. Korean is the source language; English mirrors it key for key. The code picks each of
// them through an explicit map (a level's name: LEVEL_WORD in web/js/words.js), never by building a key from data, so
// no prefix of them is in scripts/string-use.js's DYNAMIC_PREFIXES.
export const ko = {
  'ap.level.0': '끔', 'ap.level.1': '제안만', 'ap.level.2': '묻고 함', 'ap.level.3': '알아서 함', 'ap.level.4': '맡김',
};

export const en = {
  'ap.level.0': 'Off', 'ap.level.1': 'Suggests', 'ap.level.2': 'Asks first', 'ap.level.3': 'Acts on its own', 'ap.level.4': 'Delegated',
};
