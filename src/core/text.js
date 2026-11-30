// Small text helpers shared by the core.

export const clip = (s, max) => (s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s);

export function countLines(str) {
  if (typeof str !== 'string' || str === '') return 0;
  return str.split('\n').length - (str.endsWith('\n') ? 1 : 0);
}

export function firstLine(text, max = 160) {
  const line = String(text ?? '').split('\n').find((l) => l.trim() !== '') ?? '';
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
  const norm = (x) => String(x ?? '').replace(/\\/g, '/');
  const full = norm(p);
  const base = norm(cwd).replace(/\/+$/, '');
  if (!base) return full;
  const windows = /^[a-zA-Z]:\//.test(base);
  const a = windows ? full.toLowerCase() : full;
  const b = windows ? base.toLowerCase() : base;
  return a.startsWith(`${b}/`) ? full.slice(base.length + 1) : full;
}

export const baseName = (p) => String(p ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
