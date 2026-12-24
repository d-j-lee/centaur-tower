// Small text helpers shared by the core.

/**
 * Text of a scalar, '' for anything else. Transcript fields are untrusted: an object such as
 * {"toString": 1} makes String() throw, so nothing in the core calls String() on them.
 */
export const asText = (v) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

/**
 * The same characters in memory of their own (D109). V8 keeps a piece cut from a longer string — slice,
 * substring, trim, split, a regex capture, and `${piece}…` too — as a pointer into the whole string, so a short head kept
 * from a megabyte tool result keeps the megabyte alive as long as the head lives, in every process that indexes. A
 * string decoded from bytes cannot point back into anything, whatever the engine does with slices. Not chosen, though
 * each was measured: `+ ''`, `.repeat(1)`, `.normalize()`, `.toWellFormed()`, `.padEnd()` and a replace that matches
 * nothing hand back the same string, parent and all; a concatenation trick (`(' ' + s).slice(1)`) works only for as long
 * as the engine flattens strings the way it does today; structuredClone may return the same primitive (the spec allows
 * it); TextEncoder/TextDecoder drops a lone surrogate and costs about ten times as much. UTF-16 both ways keeps every
 * code unit, the lone surrogate a cut leaves included. Buffer is Node's, as the core is (the page never imports it);
 * `JSON.parse(JSON.stringify(s))` gives the same guarantee in plain ECMAScript. No input or output: rule 3 holds.
 */
export const own = (s) => (s === '' ? s : Buffer.from(s, 'utf16le').toString('utf16le'));

/** The text cut to `max` characters with "…" — always a copy of its own (own()), whether it was cut or not. */
export const clip = (s, max) => {
  const t = asText(s);
  return own(t.length > max ? `${t.slice(0, Math.max(0, max - 1))}…` : t);
};

/** How much of a name or an id is kept — a tool name, a tool id, a branch, a model, a version. None is ever this long; a megabyte in its place must not travel through the model. */
export const NAME_KEEP = 200;

export function countLines(str) {
  if (typeof str !== 'string' || str === '') return 0;
  return str.split('\n').length - (str.endsWith('\n') ? 1 : 0);
}

export function firstLine(text, max = 160) {
  const line = asText(text).split('\n').find((l) => l.trim() !== '') ?? '';
  return clip(line.trim(), max);
}

/** Line `n` (from 0) of a text, without its blanks at either end and clipped to `max`; '' when the text has no such line. */
export function nthLine(text, n, max = 160) {
  const t = asText(text);
  if (!Number.isInteger(n) || n < 0) return '';
  let from = 0;
  for (let k = 0; k < n; k += 1) {
    const at = t.indexOf('\n', from);
    if (at < 0) return '';
    from = at + 1;
  }
  const end = t.indexOf('\n', from);
  return clip(t.slice(from, end < 0 ? t.length : end).trim(), max);
}

/** How many lines of a text hold more than blanks. */
export function filledLines(text) {
  const t = asText(text);
  let count = 0;
  for (let from = 0; from <= t.length;) {
    let end = t.indexOf('\n', from);
    if (end < 0) end = t.length;
    if (/\S/.test(t.slice(from, end))) count += 1;
    from = end + 1;
  }
  return count;
}

/** First real line of a prose block with markdown decoration removed. */
export function excerpt(text, max = 140) {
  return clip(plainLine(text), max);
}

// Markdown spans, and nothing else. A marker is only decoration when a pair of them hugs text at
// the edges of a word: `user_id`, `src/**/*.test.js`, `SELECT *` and `__init__.py` are what the
// model wrote, and a summary that drops their punctuation shows words it never wrote. So when in
// doubt the text stays as written — a marker left in is noise, a marker taken out is a wrong name.
const CODE_SPAN = /`([^`]+)`/g;
const HELD = /\uE000(\d+)\uE001/g;
// A span opens only where prose opens one: at the start of the line, after a blank, or after an
// opening bracket or quote. After "=", "/" or ":" the marker belongs to what is written there
// (`--format=*%s*`, `src/*lib*/x.js`).
// *em* / **bold** / ***both***: hugs text that does not begin or end like a path or a glob, and
// closes before anything but an ASCII word character (a Korean particle may follow directly: **결제 흐름**을).
const STAR_SPAN = /(?<=^|[\s(\[{"'“‘「『(])(\*{1,3})(?![\s*.,;:)/\\])([^*]*?[^\s*(/\\])\1(?![A-Za-z0-9_*])/g;
// _em_ / __bold__: opens the same way, and does not close where the word goes on after the
// closing marker (`__tests__/x.js`, `__init__.py`).
const UNDERSCORE_SPAN = /(?<=^|[\s(\[{"'“‘「『(])(_{1,3})(?![\s_])([^_]*?[^\s_])\1(?![\p{L}\p{N}_]|[./:\\@-][\p{L}\p{N}_])/gu;
/** `__name__` is a name, not a bold word: a single identifier between double underscores is left alone. */
const DUNDER = /^[A-Za-z0-9]+$/;

function unwrapSpans(line) {
  // Code is taken out first and put back last, so nothing inside it is read as emphasis. A span's pattern is tried only
  // where its mark is: each looks behind at every letter, and a story reads the headline of every turn again at a new line.
  const code = [];
  let out = line.includes('`') ? line.replace(CODE_SPAN, (_, body) => `\uE000${code.push(body) - 1}\uE001`) : line;
  for (let pass = 0; pass < 2; pass += 1) {              // twice: **bold with *nested* emphasis**
    if (out.includes('*')) out = out.replace(STAR_SPAN, '$2');
    if (out.includes('_')) out = out.replace(UNDERSCORE_SPAN, (span, marks, body) => (marks.length === 2 && DUNDER.test(body) ? span : body));
  }
  return out.replace(HELD, (_, i) => code[Number(i)] ?? '');
}

function plainLine(text) {
  const line = firstLine(text, 2000)
    .replace(/^(#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  return unwrapSpans(line).trim();
}

/** One-line headline of a prose block: the first sentence of its first real line. */
export function headline(text, max = 96) {
  let line = plainLine(text);
  const stop = line.search(/[.!?。](\s|$)/);
  if (stop > 12) line = line.slice(0, stop + 1);
  return clip(line.replace(/[:：]\s*$/, ''), max);
}

/**
 * The start of a path on a drive as Git Bash (/c/…), Cygwin (/cygdrive/c/…) and WSL (/mnt/c/…) write it, separators as
 * "/". It is a drive only on Windows or under a drive-letter cwd: from anywhere else /c is a folder.
 * MOUNTED matches up to the "/" after the drive (replace with '$1:/'), so not the drive alone (`/c`). MOUNTED_DRIVE matches
 * up to the drive, and the drive alone too (replace with '$1:').
 */
export const MOUNTED = /^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])\//;
export const MOUNTED_DRIVE = /^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?=\/|$)/;

/**
 * Normalises separators and makes `p` relative to `cwd` when it lives underneath it. On a drive and on a network share the
 * case of a letter tells no two folders apart; on a POSIX path it does.
 */
export function relPath(p, cwd) {
  const norm = (x) => asText(x).replace(/\\/g, '/');
  const full = norm(p);
  const base = norm(cwd).replace(/\/+$/, '');
  if (!base) return full;
  const drive = /^[a-zA-Z]:(\/|$)/.test(base);
  const seen = drive ? full.replace(MOUNTED, '$1:/') : full;
  const folds = drive || base.startsWith('//');
  const a = folds ? seen.toLowerCase() : seen;
  const b = folds ? base.toLowerCase() : base;
  // Outside the cwd the path comes back as it was written: callers tell "outside" by that.
  if (!a.startsWith(`${b}/`)) return full;
  let at = base.length + 1;
  while (seen[at] === '/') at += 1;       // a separator written twice is one: a "/" left at the head would name the root's
  return seen.slice(at);
}

export const baseName = (p) => asText(p).replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';

const DOT_SEGMENT = /(?:^|\/)\.\.?(?:\/|$)/;
const DRIVE = /^[a-zA-Z]:$/;
/** A segment the text does not pin down — `~`, a variable, a glob: nobody can say what its parent is. */
const UNPLACED = /^~|[$%*?]/;

/**
 * The path with "." and ".." resolved — as text, in one pass: no disk is asked. Separators become
 * "/". A ".." stays where it is when there is nothing to resolve it against: above the start of a
 * relative path, or after a segment that is not a plain name (`~/..`, `$DIR/..`). Above a root
 * there is nothing. A path that named a directory still ends on "/".
 */
export function resolveDots(p) {
  const full = asText(p).replace(/\\/g, '/');
  if (!DOT_SEGMENT.test(full)) return full;
  const parts = full.split('/');
  const root = parts[0] === '' || DRIVE.test(parts[0]) ? parts.shift() : null;
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.length && out.at(-1) !== '..' && !UNPLACED.test(out.at(-1))) out.pop();
    else if (root === null || out.length) out.push('..');
  }
  const dir = out.length && /(?:^|\/)\.{0,2}$/.test(full) ? '/' : '';
  return `${root === null ? '' : `${root}/`}${out.join('/')}${dir}`;
}

/** Is `p` the directory `dir` itself, or somewhere below it? Judged from the two paths as written. */
export function isWithin(p, dir) {
  if (!asText(p) || !asText(dir)) return false;
  const full = resolveDots(p).replace(/\/+$/, '');
  const top = resolveDots(dir);
  const base = top.replace(/\/+$/, '');
  if (full === base) return true;
  if (!base) return top.startsWith('/') && full.startsWith('/');   // `dir` is the root directory: every absolute path is below it
  // relPath() knows how one directory is spelled on Windows: a name inside `p` lies under `dir` exactly when `p` does.
  const probe = `${full}/-`;
  return relPath(probe, base) !== probe;
}

// A temp root itself is scratch too (`cp a.js /tmp`). macOS gives every user a temp directory of
// their own under /var/folders/<x>/<y>/T; /dev/shm is the temp directory that lives in memory.
const TEMP_DIR = /^\/(?:tmp|var\/tmp|private\/tmp|dev\/shm|(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T)(?:\/|$)/;
// What lies in the cache directory directly under a home directory. A `.cache` anywhere else is its project's.
const USER_CACHE = /^(?:(?:~|\/home\/[^/]+|\/root)\/\.cache|\/Users\/[^/]+\/Library\/Caches)\//;
// The user's temp directory under any spelling of the profile, and the system's at the root of a drive.
const WINDOWS_TEMP = /\/AppData\/Local\/Temp(?:\/|$)|^[a-z]:\/Windows\/Temp(?:\/|$)/i;
// A worktree under .claude/worktrees/<name>/ is a checkout of the project, not Claude Code's own files.
const CLAUDE_DIR = /(?:^|\/)\.claude\/(?!worktrees\/[^/]+\/)/;

/**
 * Is a file at this path scratch — a temp or cache directory, or Claude Code's own `.claude`
 * directory — rather than part of somebody's project? "." and ".." are resolved first: a path is
 * judged by where it leads. Give it the path as relPath() returns it: whatever lies under the
 * session's working directory is relative by then, so a project that itself lives in /tmp or in a
 * worktree still counts as a project.
 */
export function isScratchPath(p) {
  const full = resolveDots(p);
  return TEMP_DIR.test(full) || USER_CACHE.test(full) || WINDOWS_TEMP.test(full) || CLAUDE_DIR.test(full);
}
