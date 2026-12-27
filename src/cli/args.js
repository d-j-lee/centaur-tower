// Minimal argument parser: `--flag`, `--no-flag`, `--key value`, `--key=value`, repeatable keys.
// A command that says which options take a value (`values`) accepts nothing else: a mistyped option
// or a stray word is an error that names it, instead of something the command quietly runs without.

/** The command line asked for something the command does not have. */
export class UsageError extends Error {}

// Options whose value is a whole number, with the largest one that means anything.
const WHOLE = { port: 65535, days: Number.MAX_SAFE_INTEGER };
// Options whose value is one of a few words, with those words.
const CHECKS = ['proof', 'all'];

/**
 * What each command accepts: switches, options that take a value, which of those may be given more than once, which are
 * whole numbers, and which are refused here unless they are one of a few words (`choices`). Two that take a few words are
 * not among those: brief's --kind, checked in brief.js, whose refusal is a sentence in the person's language, and --lang,
 * which refuses nothing (any word but en is Korean).
 */
export const OPTIONS = {
  tower: { booleans: ['open', 'auth', 'demo', 'touch'], values: ['port', 'host', 'allow-host', 'root', 'home', 'days'], repeatable: ['root', 'allow-host'], whole: WHOLE },
  demo: { booleans: ['open', 'auth', 'touch'], values: ['port', 'host', 'allow-host', 'days'], repeatable: ['allow-host'], whole: WHOLE },
  snapshot: { booleans: ['demo', 'touch', 'redact', 'redact-emails', 'csp', 'fragment'], values: ['out', 'session', 'root', 'home', 'days'], repeatable: ['root'], whole: WHOLE },
  watch: { booleans: ['all', 'once', 'color', 'bell', 'demo'], values: ['session', 'lang', 'root', 'home', 'days', 'checks'], repeatable: ['root'], whole: WHOLE, choices: { checks: CHECKS } },
  doctor: { booleans: ['json', 'integrations'], values: ['root', 'home', 'days'], repeatable: ['root'], whole: WHOLE },
  brief: { booleans: ['fleet', 'demo', 'color'], values: ['session', 'kind', 'ask', 'lang', 'root', 'home', 'days'], repeatable: ['root'], whole: WHOLE },
  statusline: { booleans: ['setup', 'face'], values: ['rows', 'then', 'home'], whole: { rows: 2 } },
  glance: { booleans: ['all', 'json', 'plain', 'color'], values: ['root', 'home', 'days', 'lang'], repeatable: ['root'], whole: WHOLE },
  cockpit: { booleans: ['all', 'here', 'attach', 'color', 'footer', 'demo', 'frame'], values: ['session', 'lang', 'bell', 'away', 'checks', 'port', 'root', 'home', 'days'], repeatable: ['root'], whole: { ...WHOLE, away: 1440 }, choices: { checks: CHECKS, bell: ['needs', 'all', 'off'] } },
};

/**
 * @param {string[]} argv
 * @param {{repeatable?:string[], booleans?:string[], values?:string[]|null, whole?:Record<string, number>, choices?:Record<string, string[]>}} [spec]
 *   values: the options that take a value. When given, any other option and any positional is refused,
 *   and so is a value that starts with "-": that is the next option, and this one was left without its value
 *   (`--key=-value` still passes one).
 *   whole: options whose value must be a whole number from 0 to the number given. The value stays the text that was typed.
 *   choices: options whose value must be one of the words given, two or more.
 * @throws {UsageError}
 */
export function parseArgs(argv, { repeatable = [], booleans = [], values = null, whole = {}, choices = {} } = {}) {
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
    else {
      if (eq !== -1) value = a.slice(eq + 1);
      else { value = argv[i + 1]; i += 1; if (value === undefined || (values && value.startsWith('-'))) throw new UsageError(`option --${key} needs a value`); }
      if (Object.hasOwn(whole, key) && !(/^\d{1,16}$/.test(value) && Number(value) <= whole[key])) {
        throw new UsageError(`option --${key} must be a whole number${whole[key] < Number.MAX_SAFE_INTEGER ? ` from 0 to ${whole[key]}` : ', 0 or more'}, not "${value}"`);
      }
      if (Object.hasOwn(choices, key) && !choices[key].includes(value)) {
        throw new UsageError(`option --${key} takes ${choices[key].slice(0, -1).join(', ')} or ${choices[key].at(-1)}, not "${value}"`);
      }
    }
    const prop = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (repeatable.includes(key)) (out[prop] ??= []).push(value); else out[prop] = value;
  }
  return out;
}
