// Minimal argument parser: `--flag`, `--no-flag`, `--key value`, `--key=value`, repeatable keys.
// A command that says which options take a value (`values`) accepts nothing else: a mistyped option
// or a stray word is an error that names it, instead of something the command quietly runs without.

/** The command line asked for something the command does not have. */
export class UsageError extends Error {}

/** What each command accepts: switches, options that take a value, and which of those may be given more than once. */
export const OPTIONS = {
  tower: { booleans: ['open', 'auth', 'demo'], values: ['port', 'host', 'allow-host', 'root', 'home', 'days'], repeatable: ['root', 'allow-host'] },
  demo: { booleans: ['open', 'auth'], values: ['port', 'host', 'allow-host', 'days'], repeatable: ['allow-host'] },
  snapshot: { booleans: ['demo', 'redact', 'redact-emails', 'csp', 'fragment'], values: ['out', 'session', 'root', 'home', 'days'], repeatable: ['root'] },
  doctor: { booleans: ['json'], values: ['root', 'home', 'days'], repeatable: ['root'] },
};

/**
 * @param {string[]} argv
 * @param {{repeatable?:string[], booleans?:string[], values?:string[]|null}} [spec]
 *   values: the options that take a value. When given, any other option and any positional is refused.
 * @throws {UsageError}
 */
export function parseArgs(argv, { repeatable = [], booleans = [], values = null } = {}) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '--') {
      if (values) throw new UsageError(a.startsWith('-') && a.length > 1 ? `unknown option ${a}` : `unexpected argument "${a}"`);
      out._.push(a); continue;
    }
    const eq = a.indexOf('=');
    let key = (eq === -1 ? a.slice(2) : a.slice(2, eq));
    let value;
    if (key.startsWith('no-') && booleans.includes(key.slice(3))) { key = key.slice(3); value = false; }
    else if (booleans.includes(key)) value = eq === -1 ? true : a.slice(eq + 1) !== 'false';
    else if (values && !values.includes(key)) throw new UsageError(`unknown option --${key}`);
    else if (eq !== -1) value = a.slice(eq + 1);
    else { value = argv[i + 1]; i += 1; if (value === undefined) throw new UsageError(`--${key} needs a value`); }
    const prop = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (repeatable.includes(key)) (out[prop] ??= []).push(value); else out[prop] = value;
  }
  return out;
}
