// Strings of opening a session in a terminal from the page through a deep link, and why the link is not offered
// (D89). Korean is the source language; English mirrors it key for key.
export const ko = {
  // The links (web/js/deck.js, notes.js): a closed session again through /resume, the copy of its resume command being the
  // main way (review-truth 7); a new session from the pool's draft. Enter is always the human's, in the terminal.
  'launch.reopen': '터미널에서 다시 열기 ↗',
  'launch.reopen.tip': '새 터미널의 Claude Code에 /resume으로 이 세션을 채워 엽니다 — Enter를 눌러야 열립니다. /resume으로 이은 대화는 그 새 세션의 권한 모드로 이어집니다(claude --resume은 세션이 끝날 때의 모드를 되살립니다): 모드를 지키려면 재개 명령을 복사해 쓰세요. 지시 칸의 글은 보류 항목이 되고 클립보드에 있습니다(붙여 넣고 Enter)',
  'launch.new': '새 터미널에서 시작 ↗',
  'launch.new.tip': '고른 폴더에서 새 Claude Code를 이 초안을 채워 엽니다 — Enter는 그 터미널에서 당신이 누릅니다. 초안은 풀에 남습니다',
  'launch.group': '새 세션 — 폴더',
  'launch.unknown': '관제탑 컴퓨터에 링크 처리기가 등록됐는지 알 수 없습니다 — 아무 일도 없으면 재개 명령을 쓰세요',
  'launch.copied': '지시 칸의 글을 보류하고 클립보드에 복사했습니다 — 새 터미널에서 붙여 넣고 Enter',
  // Why no link stands where one could (web/js/deeplink.js LAUNCH_WORDS): said only once the viewer turned "same computer"
  // on, as the title of one short word in the place the link would take — no line is added (D80).
  'launch.no': '터미널에서 열 수 없음',
  'launch.why.off': '정책(terminal.launch "off")이 터미널 열기를 껐습니다',
  'launch.why.remote': '이 브라우저는 관제탑과 다른 컴퓨터에 있는 것으로 보여 터미널을 열 수 없습니다(관제탑에 루프백으로 묻지 않았거나 운영 체제가 다름) — 재개 명령을 그 컴퓨터의 터미널에 붙여 넣으세요',
  'launch.why.missing': '관제탑 컴퓨터에 Claude Code의 링크 처리기가 등록돼 있지 않습니다 — 대화형 claude에서 아무 프롬프트나 한 번 보내면 등록됩니다(문서). 그 전에는 재개 명령을 쓰세요',
  'launch.why.disabled': '관제탑 컴퓨터의 설정 disableDeepLinkRegistration이 링크 처리기를 껐습니다 — 재개 명령을 쓰세요',
  'launch.why.headless': '헤드리스 실행이라 열려 있던 터미널이 없습니다 — 재개 명령으로 대화형으로 이어 가거나 claude -p --resume으로 다시 돌리세요',
  'launch.why.app': '이 세션은 그 세션을 연 Claude 앱에서 이어 갑니다',
  // A link the deep link refuses (web/js/deeplink.js REFUSAL_WORDS, deep-links.md).
  'launch.cwd.relative': '이 폴더는 절대 경로가 아니라 링크로 열 수 없습니다',
  'launch.cwd.unc': '네트워크 경로는 링크로 열 수 없습니다(문서)',
  'launch.cwd.dotdot': '".." 조각이 든 경로는 링크로 열 수 없습니다(문서)',
  'launch.cwd.hidden': '보이지 않는 문자가 든 경로는 링크로 열 수 없습니다(문서)',
  'launch.cwd.long': '폴더 경로가 길어 링크 한도에 들지 않습니다',
  'launch.q.empty': '초안이 비어 있습니다',
  'launch.over': '초안이 링크 한도보다 {over}자 깁니다',
  'launch.id.bad': '관제탑이 내준 세션 id가 아니라 링크에 넣지 않습니다',
  // The cockpit's t (src/core/keymap.js session.open): the same predicate as the page's link (launchWhy, lesson 7).
  'key.session.open': '닫힌 세션을 터미널에서 다시 열기',
  'ck.do.open': '{label}을(를) 새 터미널에서 /resume으로 엽니다 — Enter는 그 터미널에서 누릅니다. 권한 모드는 그 새 세션의 것입니다',
  'ck.sent.open': '링크를 열었습니다 — {label}: 새 터미널에서 Enter. 보류한 지시는 y h로 복사합니다',
  'launch.ck.attached': '이 콕핏은 관제탑에 붙어 있어 같은 컴퓨터인지 알 수 없습니다 — 터미널은 관제탑을 품은 콕핏에서만 엽니다. 재개 명령은 y r로 복사합니다',
  'launch.ck.none': '이 관제탑은 터미널 열기를 말하지 않습니다(이전 판) — 재개 명령은 y r로 복사합니다',
  'launch.ck.open': '이 세션은 닫혀 있지 않습니다(프로세스가 살아 있거나 알 수 없음) — 그 터미널에 치세요',
  // A read-only cockpit hosts no tower and is attached to none (a tower runs elsewhere and no ticket was given, or one
  // frame): its own words — never what an older tower would say.
  'launch.ck.readOnly': '읽기 전용 콕핏은 터미널을 열지 않습니다(관제탑을 품지도, 관제탑에 붙지도 않음) — 터미널은 관제탑을 품은 콕핏에서만 엽니다. 재개 명령은 y r로 복사합니다',
};

export const en = {
  'launch.reopen': 'Reopen in a terminal ↗',
  'launch.reopen.tip': 'Opens this session with /resume filled in, in Claude Code in a new terminal — press Enter there to open it. A conversation picked up with /resume goes on in that new session\'s permission mode (claude --resume brings back the mode it ended in): to keep the mode, copy the resume command. The composer\'s text becomes a held item and is on the clipboard (paste, then Enter)',
  'launch.new': 'Start in a new terminal ↗',
  'launch.new.tip': 'Opens a new Claude Code in the folder chosen, with this draft filled in — you press Enter in that terminal. The draft stays in the pool',
  'launch.group': 'New session — folder',
  'launch.unknown': 'Whether a link handler is registered on the tower\'s computer cannot be told — if nothing happens, use the resume command',
  'launch.copied': 'The composer\'s text is held and on the clipboard — paste it in the new terminal, then Enter',
  'launch.no': 'cannot open in a terminal',
  'launch.why.off': 'The policy (terminal.launch "off") turned opening terminals off',
  'launch.why.remote': 'This browser seems to be on another computer than the tower (it did not ask over loopback, or its system differs), so it cannot open a terminal there — paste the resume command into a terminal on that computer',
  'launch.why.missing': 'Claude Code\'s link handler is not registered on the tower\'s computer — sending any prompt in an interactive claude registers it (docs). Until then, use the resume command',
  'launch.why.disabled': 'disableDeepLinkRegistration in the tower computer\'s settings turned the link handler off — use the resume command',
  'launch.why.headless': 'A headless run had no terminal — continue interactively with the resume command, or run claude -p --resume again',
  'launch.why.app': 'Continue this session in the Claude app it was opened in',
  'launch.cwd.relative': 'This folder is not an absolute path, so no link can open it',
  'launch.cwd.unc': 'A network path cannot go in a link (docs)',
  'launch.cwd.dotdot': 'A path with a ".." part cannot go in a link (docs)',
  'launch.cwd.hidden': 'A path with hidden characters cannot go in a link (docs)',
  'launch.cwd.long': 'The folder\'s path is too long for the link',
  'launch.q.empty': 'The draft is empty',
  'launch.over': 'The draft is {over} characters over the link\'s limit',
  'launch.id.bad': 'Not a session id the tower handed out, so it goes in no link',
  'key.session.open': 'Reopen a closed session in a terminal',
  'ck.do.open': 'Open {label} with /resume in a new terminal — press Enter in that terminal. The permission mode is that new session\'s',
  'ck.sent.open': 'Link opened — {label}: press Enter in the new terminal. Copy a held directive with y h',
  'launch.ck.attached': 'This cockpit is attached to a tower, so whether it is the same computer cannot be told — terminals open only from a cockpit that hosts the tower. Copy the resume command with y r',
  'launch.ck.none': 'This tower says nothing of opening terminals (an older version) — copy the resume command with y r',
  'launch.ck.open': 'This session is not closed (its process lives, or that cannot be told) — type in its terminal',
  'launch.ck.readOnly': 'A read-only cockpit opens no terminal (it neither hosts a tower nor is attached to one) — terminals open only from a cockpit that hosts the tower. Copy the resume command with y r',
};
