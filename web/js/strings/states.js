// Strings of the states and reasons a session can be in beyond the four states' own words: their reasons, their
// signals and how the surfaces say them (src/core/status.js, attention.js; D86, D87). Korean is the source language;
// English mirrors it key for key.
//
// The reasons and signals are said through `reason.<reason>` and `sig.<code>` (web/js/rack.js, words.js, src/cli/lines.js).
export const ko = {
  // An MCP server waits on the human's input (Notification elicitation_dialog, D86).
  'reason.elicitation': 'MCP 입력 대기', 'sig.elicitation': 'MCP 입력 대기',
  // A usage limit's wait (D87): lifted with nobody continuing, continuing on its own, waiting for Enter after a sleep.
  'reason.limit_lifted': '한도 풀림', 'sig.limit_lifted': '사용 한도가 풀림 · 다시 넣어야 이어 감',
  'reason.resuming': '한도 뒤 이어 가는 중',
  'reason.quota_enter': '한도 풀림 · Enter를 기다림', 'sig.quota_enter': '한도가 풀렸지만 Claude Code가 그 터미널의 Enter를 기다립니다',
};

export const en = {
  'reason.elicitation': 'MCP input', 'sig.elicitation': 'MCP input',
  'reason.limit_lifted': 'Limit lifted', 'sig.limit_lifted': 'Usage limit lifted · prompt again to continue',
  'reason.resuming': 'Continuing after the limit',
  'reason.quota_enter': 'Limit lifted · waiting for Enter', 'sig.quota_enter': 'The limit lifted, but Claude Code waits for Enter in its terminal',
};
