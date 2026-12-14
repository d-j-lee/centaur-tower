// The deep link that opens Claude Code in a terminal with a prompt filled in (D89): `claude-cli://open?cwd=…&q=…`, a new
// session from a folder and a draft, or a closed session again through `/resume <id>` (the link has no resume
// argument). The person presses Enter there; the tower never starts claude. Pure — no browser state, no imports — so
// the page and the cockpit build the same link. What deep-links.md refuses (docs, not measured) is refused here first,
// with a word the screen maps to its words by name (an explicit map, C7).

/** The longest prompt Claude Code fills in from a link (deep-links.md). */
export const DEEP_LINK_MAX_Q = 5000;
/**
 * The longest link built, under the shortest limit a click passes through: Chromium-based browsers on Windows drop an
 * external-protocol link longer than 2,048 characters with its two quotes and say nothing (Chromium's
 * platform_util_win.cc, kMaxUrlLength, remembered from its source), well under the Windows command line (32,767) that
 * rundll32 and the link's handler are given. Percent-encoded, a Korean character is nine characters of URL, so a prompt
 * far inside the 5,000 can make a link that fails silently (truth review); here it is refused with a word instead
 * (D89). Not measured. While it is under DEEP_LINK_MAX_Q, a prompt that fits the link fits Claude Code too.
 */
export const DEEP_LINK_MAX_URL = 2_000;
/**
 * Every reason a link is not built: the folder is not an absolute path, is a network path, has a ".." part, hides
 * characters (controls, zero-width, direction marks, fillers: deep-links.md refuses those), or leaves the link no room
 * for a prompt; the prompt is empty, longer than Claude Code takes, or makes too long a link; a session id the tower
 * would not have handed out.
 */
export const DEEP_LINK_REFUSALS = ['cwd_relative', 'cwd_unc', 'cwd_dotdot', 'cwd_hidden', 'cwd_too_long', 'q_empty', 'q_too_long', 'q_url_too_long', 'id_bad'];

// Controls (C0, C1), every invisible format character (Cf: zero-width and joiner marks, the bidirectional marks,
// embeddings, overrides and isolates, the soft hyphen, the BOM, tag characters …), the line and paragraph separators,
// half a surrogate pair (Cs), which is no character and cannot be written as UTF-8, and every default-ignorable
// character, which a font draws as nothing whatever its category: the Hangul fillers (U+115F, U+1160, U+3164, U+FFA0),
// the combining grapheme joiner, the Mongolian free variation selectors, the variation selectors. That refuses U+FE0F
// inside an emoji too (the red heart is U+2764 U+FE0F), as a ZWJ sequence already was (U+200D is Cf): a folder named
// with one gets no link.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
// Half a surrogate pair, as `u` regular expressions see one.
const LONE_SURROGATE = /\p{Cs}/gu;
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;
// A session id as the tower's state takes one (src/store/state.js isSafeId).
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/**
 * Every character but the unreserved ones percent-encoded, as UTF-8 — `!'()*` too, which encodeURIComponent leaves:
 * nothing in a value can read as part of the URL or of a command line the handler is given.
 * @param {string} text @returns {string}
 */
function encode(text) {
  return encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * The prompt as the link carries it: line ends as Claude Code's input takes them, and half a surrogate pair (a draft
 * cut mid-pair) as U+FFFD, as any UTF-8 encoder writes it — encodeURIComponent would throw on it.
 */
const promptOf = (q) => q.replace(/\r\n?/g, '\n').replace(LONE_SURROGATE, '\uFFFD');

/** Why the folder cannot go in a link, or null. */
function cwdRefusal(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return 'cwd_relative';
  if (HIDDEN.test(cwd)) return 'cwd_hidden';
  if (cwd.startsWith('\\\\') || cwd.startsWith('//')) return 'cwd_unc';
  if (!cwd.startsWith('/') && !WINDOWS_ABSOLUTE.test(cwd)) return 'cwd_relative';
  if (cwd.split(/[\\/]/).includes('..')) return 'cwd_dotdot';
  return null;
}

/**
 * Why the prompt does not fit the room a folder leaves in the link, or null when it fits: the limit it meets first,
 * reading from its start — the link's cap on its encoded length (q_url_too_long), or Claude Code's 5,000 counted in
 * UTF-16 units (q_too_long), which never undercount the characters Claude Code counts — and `over`, how many characters
 * (code points) to cut from the end for both to hold: cutting that many fits, one fewer does not. When what would be
 * left is blank, no count from the end is true (the folder leaves too little room for how the prompt starts), and
 * there is no `over`.
 * @param {string} prompt as promptOf gives it @param {number} room the encoded characters the folder leaves
 * @returns {{error:string, over?:number}|null}
 */
function promptOver(prompt, room) {
  let encoded = 0;
  let units = 0;
  let error = null;
  for (const ch of prompt) {
    const width = encode(ch).length;
    if (encoded + width > room) { error = 'q_url_too_long'; break; }
    if (units + ch.length > DEEP_LINK_MAX_Q) { error = 'q_too_long'; break; }
    encoded += width;
    units += ch.length;
  }
  if (error === null) return null;
  if (prompt.slice(0, units).trim() === '') return { error };
  let over = 0;
  for (const _ of prompt.slice(units)) over += 1;
  return { error, over };
}

/**
 * The link for a folder and a prompt, or why there is none: `{url}`, or `{error}` with one of DEEP_LINK_REFUSALS, and
 * with q_url_too_long or q_too_long, `over`: the characters to cut from the end of the prompt for the link to fit
 * (promptOver). A folder that leaves no room for even one character is cwd_too_long, before the prompt is looked at.
 * @param {{cwd:unknown, q:unknown}} o
 * @returns {{url:string}|{error:string, over?:number}}
 */
export function deepLinkOf({ cwd, q }) {
  const where = cwdRefusal(cwd);
  if (where) return { error: where };
  const head = `claude-cli://open?cwd=${encode(cwd)}&q=`;
  const room = DEEP_LINK_MAX_URL - head.length;
  if (room < 1) return { error: 'cwd_too_long' };
  const prompt = typeof q === 'string' ? promptOf(q) : '';
  if (prompt.trim() === '') return { error: 'q_empty' };
  return promptOver(prompt, room) ?? { url: head + encode(prompt) };
}

/**
 * Why no link can be built for a folder and a prompt, or null when one can.
 * @param {{cwd:unknown, q:unknown}} o @returns {string|null}
 */
export function deepLinkRefusal(o) {
  return deepLinkOf(o).error ?? null;
}

/** The prompt that opens a session by its id inside a new Claude Code (commands.md, /resume). */
export const resumePrompt = (id) => `/resume ${id}`;

/**
 * The link that reopens a closed session: Claude Code in its folder with `/resume <id>` filled in. An id the tower
 * would not have handed out is refused rather than put in a command line. The prompt is the tower's, not the person's,
 * so a link too long is always the folder's to shorten (cwd_too_long), never a count of characters nobody can cut.
 * @param {{cwd:unknown, id:unknown}} o
 * @returns {{url:string}|{error:string}}
 */
export function reopenLink({ cwd, id }) {
  if (typeof id !== 'string' || !SAFE_ID.test(id) || id.includes('..')) return { error: 'id_bad' };
  const link = deepLinkOf({ cwd, q: resumePrompt(id) });
  return link.error === 'q_url_too_long' ? { error: 'cwd_too_long' } : link;
}

/**
 * Each refusal of a link in the interface's words: an explicit map (C7), no key built from the word. A prompt that does
 * not fit is said by how much (launch.over {over}) — for a reopening it never is: reopenLink makes that the folder's.
 */
export const REFUSAL_WORDS = {
  cwd_relative: 'launch.cwd.relative', cwd_unc: 'launch.cwd.unc', cwd_dotdot: 'launch.cwd.dotdot', cwd_hidden: 'launch.cwd.hidden',
  cwd_too_long: 'launch.cwd.long', q_empty: 'launch.q.empty', q_too_long: 'launch.over', q_url_too_long: 'launch.over', id_bad: 'launch.id.bad',
};

/**
 * Every reason no terminal link is drawn where one could stand (launchWhy). The tower says nothing of launching (a
 * snapshot, an older tower: `none`); its policy turned it off (terminal.launch "off"); the viewer has not said that this
 * browser is on the tower's computer (`switch`, off by default: D89, D97); the request did not come over loopback, or
 * the browser's system is not the tower's (`remote`); the session ran headless, or in the Claude app; its process
 * lives, or may (`open`: a second terminal on one session can lose messages, so its own terminal is the way); Claude
 * Code's link handler on the tower's computer is not registered, or was turned off.
 */
export const LAUNCH_WHY = ['none', 'off', 'switch', 'remote', 'headless', 'app', 'open', 'missing', 'disabled'];
/**
 * The reasons the screen says, each with its words (an explicit map, C7). The others draw nothing at all — no link and no
 * line (D80): with nothing said of launching, the switch off, or a session open (its composer says where to type).
 */
export const LAUNCH_WORDS = {
  off: 'launch.why.off', remote: 'launch.why.remote', headless: 'launch.why.headless', app: 'launch.why.app', missing: 'launch.why.missing', disabled: 'launch.why.disabled',
};

/**
 * Whether a session's process is alive, three ways (C14): an older tower's row carries only `live`, false whenever its
 * registry could not be read, so false there is not known — never "closed".
 */
function aliveOf(s) {
  if (s.alive === true || s.alive === false || s.alive === null) return s.alive;
  return s.live === true ? true : null;
}

/**
 * Why no terminal link may be drawn, or null when one may: the one predicate the page's links and the cockpit's `t` ask
 * (D89, lesson 7: no surface offers what another would not). In order: what the tower says of launching (`launch`, its
 * health's: I4 {local, platform, handler, off}); the viewer — the page's "same computer" switch, or a cockpit that hosts
 * the tower — and whether the request came over loopback from a browser on the same system as the tower (a Windows
 * browser before a tower in WSL or a container is another computer, whatever loopback says: review-truth 6); the session,
 * when the link reopens one (closed, not headless, not the Claude app's); the handler on the tower's computer. A handler
 * not known ('unknown': Windows' reg.exe failed) still gets a link, said with doubt by the caller.
 * @param {{local?:boolean, platform?:string, handler?:string, off?:boolean}|null|undefined} launch
 * @param {{session?:object|null, sameComputer?:boolean, platform?:string|null}} [o] session: the row of the session a link
 *   reopens (none for a new session) · sameComputer: the viewer said so · platform: the browser's system (systemOf)
 * @returns {string|null} one of LAUNCH_WHY, or null
 */
export function launchWhy(launch, { session = null, sameComputer = false, platform = null } = {}) {
  if (!launch || typeof launch !== 'object') return 'none';
  if (launch.off === true) return 'off';
  if (sameComputer !== true) return 'switch';
  if (launch.local !== true) return 'remote';
  if (typeof platform === 'string' && typeof launch.platform === 'string' && platform !== launch.platform) return 'remote';
  if (session && typeof session === 'object') {
    if (session.headless === true) return 'headless';
    if (session.entrypoint === 'remote') return 'app';
    if (aliveOf(session) !== false) return 'open';
  }
  if (launch.handler === 'missing') return 'missing';
  if (launch.handler === 'disabled') return 'disabled';
  return null;
}

/**
 * The system an agent (the browser's own description of itself: `userAgentData`, `platform`) says it runs on, named as
 * the tower names its own (os.platform): win32, darwin or linux; null when it cannot be told.
 * @param {{userAgentData?:{platform?:string}, platform?:string}|null|undefined} agent @returns {string|null}
 */
export function systemOf(agent) {
  const said = [agent?.userAgentData?.platform, agent?.platform].find((p) => typeof p === 'string' && p.trim() !== '');
  if (!said) return null;
  if (/^win/i.test(said)) return 'win32';
  if (/^mac/i.test(said)) return 'darwin';
  if (/linux|x11|cros/i.test(said)) return 'linux';
  return null;
}
