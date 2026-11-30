// Small text helpers shared by the core.

/**
 * Text of a scalar, '' for anything else. Transcript fields are untrusted: an object such as
 * {"toString": 1} makes String() throw, so nothing in the core calls String() on them.
 */
export const asText = (v) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

export const clip = (s, max) => {
  const t = asText(s);
  return t.length > max ? `${t.slice(0, Math.max(0, max - 1))}…` : t;
};

export function countLines(str) {
  if (typeof str !== 'string' || str === '') return 0;
  return str.split('\n').length - (str.endsWith('\n') ? 1 : 0);
}

export function firstLine(text, max = 160) {
  const line = asText(text).split('\n').find((l) => l.trim() !== '') ?? '';
  return clip(line.trim(), max);
}

/** First real line of a prose block with markdown decoration removed. */
export function excerpt(text, max = 140) {
  return clip(plainLine(text), max);
}

function plainLine(text) {
  return firstLine(text, 2000)
    .replace(/^(#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]{1,3}/g, '')
    .trim();
}

/** One-line headline of a prose block: the first sentence of its first real line. */
export function headline(text, max = 96) {
  let line = plainLine(text);
  const stop = line.search(/[.!?。](\s|$)/);
  if (stop > 12) line = line.slice(0, stop + 1);
  return clip(line.replace(/[:：]\s*$/, ''), max);
}

/** Normalises separators and makes `p` relative to `cwd` when it lives underneath it. */
export function relPath(p, cwd) {
  const norm = (x) => asText(x).replace(/\\/g, '/');
  const full = norm(p);
  const base = norm(cwd).replace(/\/+$/, '');
  if (!base) return full;
  const windows = /^[a-zA-Z]:\//.test(base);
  const a = windows ? full.toLowerCase() : full;
  const b = windows ? base.toLowerCase() : base;
  return a.startsWith(`${b}/`) ? full.slice(base.length + 1) : full;
}

export const baseName = (p) => asText(p).replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';

const TEMP_DIR = /^\/(?:tmp|var\/tmp|private\/tmp)\//;
const WINDOWS_TEMP = /\/AppData\/Local\/Temp\//i;
// A worktree under .claude/worktrees/<name>/ is a checkout of the project, not Claude Code's own files.
const CLAUDE_DIR = /(?:^|\/)\.claude\/(?!worktrees\/[^/]+\/)/;

/**
 * Is a file at this path scratch — a temp directory or Claude Code's own `.claude` directory —
 * rather than part of somebody's project? Give it the path as relPath() returns it: whatever lies
 * under the session's working directory is relative by then, so a project that itself lives in
 * /tmp or in a worktree still counts as a project.
 */
export function isScratchPath(p) {
  const full = asText(p).replace(/\\/g, '/');
  return TEMP_DIR.test(full) || WINDOWS_TEMP.test(full) || CLAUDE_DIR.test(full);
}
