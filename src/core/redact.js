// Masks credentials before text leaves the machine (snapshots, exports). Best effort, not a guarantee.

const MASK = '‹redacted›';
const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
];
const ASSIGNMENT = /\b([A-Za-z0-9_]*(?:api[_-]?key|secret|token|password|passwd|credential)[A-Za-z0-9_]*)(\s*[:=]\s*)(["']?)([^\s"']{6,})\3/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** @param {string} text @param {{emails?:boolean}} [opts] */
export function redact(text, opts = {}) {
  if (typeof text !== 'string' || text === '') return text;
  let out = text;
  for (const re of PATTERNS) out = out.replace(re, MASK);
  out = out.replace(ASSIGNMENT, (_, key, sep, quote) => `${key}${sep}${quote}${MASK}${quote}`);
  if (opts.emails) out = out.replace(EMAIL, '‹email›');
  return out;
}

/** Applies `redact` to every string inside a JSON-like value. */
export function redactDeep(value, opts = {}) {
  if (typeof value === 'string') return redact(value, opts);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, opts));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, opts)]));
  return value;
}
