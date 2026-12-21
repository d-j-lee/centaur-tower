import { html } from './lib.js';
import { t, tOr } from './i18n.js';

// The characters a command must not hold unseen. Those that change the order in which the text around them
// is drawn: the embeddings and overrides (U+202A–U+202E), the isolates (U+2066–U+2069) and the marks (U+200E,
// U+200F, U+061C). And those that end the paragraph they stand in — a carriage return, the information
// separators U+001C–U+001E, NEL (U+0085), U+2029 — or the line (U+2028): the end of a paragraph ends every
// override begun in it, so a right-to-left run after one is drawn before what comes ahead of it. In a command
// either would have the human read one command while another runs. A line feed is a line break, and so is a
// CRLF (its carriage return is not "alone"): the lines are split there first, and each is drawn on its own.
// And the invisible characters ordinary text has no use for: a BOM (U+FEFF), a zero-width space (U+200B), a word
// joiner (U+2060). The zero-width joiners (U+200C, U+200D) join emoji and Indic and Persian letters, and a no-break
// space (U+00A0) and the other space separators (U+202F, U+3000, …) are common in pasted prose: those are drawn as
// they are (the edits panel says when a line differs only in such characters, and draws them where they end a changed
// line, web/js/diff.js).
// And the Unicode tag characters (U+E0000–E007F), which are drawn as nothing: a text can carry words in them that the
// human never sees. Each is a mark of its own — one for its two UTF-16 units, never one per surrogate — except in the
// three subdivision flags Unicode recommends for general use (EMOJI_TAGS: England, Scotland, Wales), each drawn as the
// emoji it is. Any other run of tags after U+1F3F4 is marked tag by tag, however well formed: seven tags at a time, a
// row of such "flags" would carry any words unseen.
const HIDDEN = /([\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\r\u001C-\u001E\u0085\u2028\u2029\u{E0000}-\u{E007F}])/u;
/** The three recommended subdivision flags: U+1F3F4, the tags of "gbeng", "gbsct" or "gbwls", then the cancel tag U+E007F. */
const EMOJI_TAGS = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu;
const LINES = /(\r?\n)/;
/** A character as its code point, "U+202E": how the page names a character it cannot show. */
export const codePoint = (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * One line split at its hidden characters, as String.split(HIDDEN) splits it — the text between them at even places,
 * each hidden character at an odd one —, with each of the three recommended subdivision flags kept whole in the text
 * around it.
 */
function split(line) {
  const out = [''];
  const add = (text) => { const parts = text.split(HIDDEN); out[out.length - 1] += parts[0]; out.push(...parts.slice(1)); };
  let from = 0;
  for (const m of line.matchAll(EMOJI_TAGS)) {
    add(line.slice(from, m.index));
    out[out.length - 1] += m[0];
    from = m.index + m[0].length;
  }
  add(line.slice(from));
  return out;
}

/** The mark that stands for a hidden character: its code point, "⟨U+202E⟩", drawn unlike the text around it. */
const mark = (c) => html`<span class="bidi" title=${t('mark.tip')}>⟨${codePoint(c)}⟩</span>`;
/** One line, with each hidden character in it as its mark. */
const marking = (line) => split(line).map((piece, i) => (i % 2 ? mark(piece) : piece));

/**
 * The hidden characters a text holds — those legible() and marked() show as marks —, each once, as its code point
 * ("U+202E"), in the order they first appear. For what cannot draw marks: a field says what it holds instead.
 */
export function hiddenIn(text) {
  const seen = new Set();
  const lines = String(text ?? '').split(LINES).filter((_, i) => i % 2 === 0);     // a CRLF is a line break, as legible() reads it
  for (const line of lines) for (const c of split(line).filter((_, i) => i % 2)) seen.add(codePoint(c));
  return [...seen];
}

/** Command text for an attribute (a tooltip): each hidden character written as its code point, "⟨U+202E⟩". Line breaks stay. */
export function legibleText(text) {
  return String(text ?? '').split(LINES).map((line, i) => (i % 2 ? line : split(line).map((piece, k) => (k % 2 ? `⟨${codePoint(piece)}⟩` : piece)).join(''))).join('');
}

/**
 * Command text as it will run, character for character: each hidden character is shown as its mark, and
 * nothing is drawn out of the order it runs in — right-to-left letters included: each line is drawn in an
 * LTR override of its own, so that no argument changes places on screen. No hidden character is left to end
 * an override early, and a line break stands between two overrides, never inside one.
 */
export function legible(text) {
  return String(text ?? '').split(LINES).map((line, i) => (i % 2 ? line : line && html`<bdo dir="ltr">${marking(line)}</bdo>`));
}

/**
 * Text in someone's own words that may hold a command — what the AI said, a title, a search hit in a prompt:
 * each hidden character is shown as its mark, as legible() shows it, and the words keep the direction they
 * are written in.
 */
export function marked(text) {
  return String(text ?? '').split(LINES).flatMap((line, i) => (i % 2 ? [line] : marking(line)));
}

/** Short elapsed time: "방금", "7분", "3시간", "2일". */
export function ago(ts, now) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return t('t.now');
  if (s < 3600) return t('t.m', { n: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return t('t.h', { n: Math.round(s / 3600) });
  return t('t.d', { n: Math.round(s / 86400) });
}

/**
 * How long a session has been in its state, as the deck's status line says it: "7분째" / "for 7m", or for a session at
 * rest how long ago it came to rest, "7분 전" / "7m ago" — and for the first 45 seconds plain "방금" / "just now", never
 * wrapped in either ("방금째" is no word, and "for now" says "for the time being").
 * @param {number|null} ts @param {number} now @param {{idle?:boolean}} [o]
 */
export function heldFor(ts, now, { idle = false } = {}) {
  if (!ts) return '';
  const text = ago(ts, now);
  if (text === t('t.now')) return t('deck.justNow');
  return idle ? t('deck.ago', { t: text }) : t('deck.since', { t: text });
}

/** ago() as a phrase: "7분 전" — and plain "방금" for something that just happened. */
export function since(ts, now) {
  if (!ts) return '';
  const text = ago(ts, now);
  return text === t('t.now') ? text : t('deck.ago', { t: text });
}

/** Duration of something that ran: "38초", "2분 10초", "1시간 4분". */
export function dur(ms) {
  if (ms === null || ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return t('t.lt1s');
  if (s < 60) return t('t.s', { n: s });
  if (s < 3600) return t('t.ms', { m: Math.floor(s / 60), s: s % 60 });
  return t('t.hm', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

export function compact(n) {
  if (n === null || n === undefined) return '';
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** An exact count with digit grouping: 10448 → "10,448". */
export function count(n) {
  return Number(n ?? 0).toLocaleString('en-US');
}

/** "M/D" of a timestamp. */
export function monthDay(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function clock(ts, withDate = false) {
  if (!ts) return '';
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return withDate ? `${monthDay(ts)} ${hm}` : hm;
}

/** A calendar day that cannot be misread in either language or a year later: "2026-11-30". */
export function day(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The line that continues a session from a terminal, quoted for the shell it will be pasted into.
 * A POSIX directory is single-quoted for sh. A Windows one (drive letter or UNC) is single-quoted
 * too and joined with ";": `&&` does not parse in Windows PowerShell 5.1, and what stands between
 * single quotes is read as written, every backslash of it, by PowerShell 5.1, PowerShell 7 and Git
 * Bash alike. Only an apostrophe cannot stand there — and to PowerShell the typographic ‘ ’ ‚ ‛ are
 * apostrophes too. A directory holding one is double-quoted, where all three read it as itself —
 * unless it also holds "$" or a backtick, which are expanded between double quotes: that one is
 * single-quoted the PowerShell way, with '' for an apostrophe, which Git Bash would read as a path
 * without it.
 * (Not covered, and only for a directory with an apostrophe: Git Bash reads "\\" between double
 * quotes as one backslash, so the two that open a UNC path, and a backslash right before the closing
 * quote, are not read there as written.)
 * (cmd.exe reads none of the Windows forms: ";" does not separate its commands. The page says so.)
 * @param {{command:string, cwd?:string|null}} resume
 * @returns {{cd:string, run:string, line:string, windows:boolean}} line = cd + run; cd is empty when the directory is not known;
 *   windows: the line is the Windows form, for PowerShell and Git Bash
 */
export function resumeCommand(resume) {
  const run = resume.command;
  const cwd = resume.cwd;
  if (!cwd) return { cd: '', run, line: run, windows: false };
  const windows = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith('\\\\');
  let cd = `cd '${cwd.replace(/'/g, "'\\''")}' && `;
  if (windows) cd = /['\u2018-\u201B]/.test(cwd) && !/[$`]/.test(cwd) ? `cd "${cwd}"; ` : `cd '${cwd.replace(/'/g, "''")}'; `;
  return { cd, run, line: cd + run, windows };
}

/** The refused links whose words (strings/auth.js) already say how to make a new link. */
const CLAIM_SAYS_NEW = new Set(['used', 'expired', 'evicted']);

/**
 * What the locked page says under a refused link's words, if any (D80): that it is locked — when this page had read the
 * board before, that its token no longer works, the tower having restarted or its token been rotated (the page cannot tell
 * which) —, how to make a new link unless the refusal above already said it (said once), and that pasting a link works too.
 * @param {{restarted?:boolean, claim?:string|null}} [o] claim: why the link did not let the page in (boot.js data-claim)
 * @returns {string[]} keys
 */
export function lockedKeys({ restarted = false, claim = null } = {}) {
  return [restarted ? 'err.restarted' : 'err.locked', ...(CLAIM_SAYS_NEW.has(claim) ? [] : ['err.locked.new']), 'err.locked.how'];
}

/**
 * Why a request to the tower failed, in the interface language and with what to do about it.
 * A refusal the tower gave a code the interface knows is said in the interface's words; any other
 * keeps the tower's own.
 * @param {{status?:number, message?:string, code?:string|null, limit?:number|null}} e an ApiError
 */
export function explain(e) {
  const status = e?.status;
  if (status === 0) return t('err.unreachable');
  if (status === 401) return t('err.locked');
  if (status >= 500) return t('err.internal');
  const sized = Number.isFinite(e?.limit);
  // ("too long" without the limit would be a sentence with a hole in it.)
  const coded = typeof e?.code === 'string' && (sized || e.code !== 'too_long') ? tOr(`err.code.${e.code}`, null, { limit: sized ? count(e.limit) : '' }) : null;
  return coded ?? t('err.refused', { m: e?.message ?? '' });
}
