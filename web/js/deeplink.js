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
 * platform_util_win.cc, kMaxUrlLength), well under the Windows command line (32,767) that rundll32 and the link's
 * handler are given. Percent-encoded, a Korean character is nine characters of URL, so a prompt far inside the 5,000
 * can make a link that fails silently (truth review); here it is refused with a word instead. Not measured.
 */
export const DEEP_LINK_MAX_URL = 2_000;
/**
 * Every reason a link is not built: the folder is not an absolute path, is a network path, has a ".." part, or hides
 * characters (controls, zero-width, direction marks: deep-links.md refuses those); the prompt is empty, longer than
 * Claude Code takes, or makes too long a link; a session id the tower would not have handed out.
 */
export const DEEP_LINK_REFUSALS = ['cwd_relative', 'cwd_unc', 'cwd_dotdot', 'cwd_hidden', 'q_empty', 'q_too_long', 'q_url_too_long', 'id_bad'];

// Controls (C0, C1), every invisible format character (Cf: zero-width and joiner marks, the bidirectional marks,
// embeddings, overrides and isolates, the soft hyphen, the BOM, tag characters …), the line and paragraph separators,
// and half a surrogate pair (Cs), which is no character and cannot be written as UTF-8.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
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
 * The link for a folder and a prompt, or why there is none: `{url}`, or `{error}` with one of DEEP_LINK_REFUSALS
 * (`over`, the characters past the 5,000, with q_too_long).
 * @param {{cwd:unknown, q:unknown}} o
 * @returns {{url:string}|{error:string, over?:number}}
 */
export function deepLinkOf({ cwd, q }) {
  const where = cwdRefusal(cwd);
  if (where) return { error: where };
  const prompt = typeof q === 'string' ? promptOf(q) : '';
  if (prompt.trim() === '') return { error: 'q_empty' };
  // UTF-16 length: never fewer than the characters Claude Code counts, so the cap errs on the safe side.
  if (prompt.length > DEEP_LINK_MAX_Q) return { error: 'q_too_long', over: prompt.length - DEEP_LINK_MAX_Q };
  const url = `claude-cli://open?cwd=${encode(cwd)}&q=${encode(prompt)}`;
  return url.length > DEEP_LINK_MAX_URL ? { error: 'q_url_too_long' } : { url };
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
 * would not have handed out is refused rather than put in a command line.
 * @param {{cwd:unknown, id:unknown}} o
 * @returns {{url:string}|{error:string, over?:number}}
 */
export function reopenLink({ cwd, id }) {
  if (typeof id !== 'string' || !SAFE_ID.test(id) || id.includes('..')) return { error: 'id_bad' };
  return deepLinkOf({ cwd, q: resumePrompt(id) });
}
