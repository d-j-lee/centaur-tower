// Claude Code's version, compared. Pure: no input or output (CLAUDE.md rule 3) and no imports, so a hook that loads it
// loads nothing else (the hook closure, D62).
//
// The version is the one a registry entry (`sessions/<pid>.json`, the running process) or a transcript record (the
// process that wrote it) carries: "2.1.345". Nothing here runs `claude --version`: its output carries a suffix, and a
// form this module was not shown is not known.

/** Interrupt hooks fire from this version on (docs, not measured; D86). */
export const INTERRUPT_MIN_CLAUDE = '2.1.335';
/** A waiter's asyncRewake wakes a resting session from this version on (docs, not measured; D93). */
export const WAKE_MIN_CLAUDE = '2.1.345';

// Longer than any version Claude Code writes; past it nothing is read.
const MAX_LENGTH = 32;
// major.minor.patch in plain digits, no leading zero — exactly as Claude Code writes it. A prefix ("v"), a suffix
// ("-beta", "+build", " (Claude Code)") or a space is a form nobody has seen here, and a form not seen is not known.
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * The three numbers of a version, or null when it is not one: empty, short ("2.1"), words, a suffix, not a string.
 * @param {unknown} v @returns {[number, number, number]|null}
 */
export function versionParts(v) {
  if (typeof v !== 'string' || v.length > MAX_LENGTH) return null;
  const m = VERSION.exec(v);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

/**
 * -1, 0 or 1 as `a` comes before, with or after `b` — by major, then minor, then patch, as numbers. Null when either is
 * not a version: one that is not known is not equal to anything, itself included.
 * @param {unknown} a @param {unknown} b @returns {-1|0|1|null}
 */
export function compareVersions(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/**
 * Whether `v` is `min` or newer: true or false, and null when either is not known. What not knowing means is the
 * caller's to say: this does not guess.
 * @param {unknown} v @param {unknown} min @returns {boolean|null}
 */
export function versionAtLeast(v, min) {
  const order = compareVersions(v, min);
  return order === null ? null : order >= 0;
}
