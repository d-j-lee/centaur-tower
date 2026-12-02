import { html } from './lib.js';
import { t, tOr } from './i18n.js';

// The characters that change the order in which the text around them is drawn: the embeddings and
// overrides (U+202A–U+202E), the isolates (U+2066–U+2069) and the marks (U+200E, U+200F, U+061C). In a
// command they would have the human read one command while another runs.
const REORDERS = /([\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069])/;
const codePoint = (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/** Command text for an attribute (a tooltip): each character that reorders text written as its code point, "⟨U+202E⟩". */
export function legibleText(text) {
  return String(text ?? '').split(REORDERS).map((piece, i) => (i % 2 ? `⟨${codePoint(piece)}⟩` : piece)).join('');
}

/**
 * Command text as it will run, character for character: each character that reorders text is shown as its
 * code point, ⟨U+202E⟩, drawn unlike the text around it, and nothing is drawn out of the order it runs in —
 * right-to-left letters included (an LTR override), so that no argument changes places on screen.
 */
export function legible(text) {
  const pieces = String(text ?? '').split(REORDERS);
  return html`<bdo dir="ltr">${pieces.map((piece, i) => (i % 2 ? html`<span class="bidi">⟨${codePoint(piece)}⟩</span>` : piece))}</bdo>`;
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
