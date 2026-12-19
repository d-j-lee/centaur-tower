// `centaur statusline --setup`: the settings.json entry that runs the status line, and what to know about it — the half of
// the status line that quotes words for a shell, reads an entry of Claude Code's settings with the shell parser
// (src/core/shell.js, CLAUDE.md rule 11) and centaur's own command line (args.js), and prints the snippet. Only --setup,
// doctor and integrations load it: the line itself (statusline.js) is a new process at every refresh of every open
// session, and loads none of this (D_NEW_statusline). Nothing here writes a file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitCommand, assignments, launchers, splitOut, holds } from '../core/shell.js';
import { statusLineSettings } from '../store/claudeSettings.js';
import { claudeRoot } from '../store/paths.js';
import { parseArgs, OPTIONS } from './args.js';
import { inPluginCache } from './plugincache.js';
import { safe } from './term.js';
import { t, setLang } from '../../web/js/i18n.js';

// The shell an existing status line runs in, which --then uses too: the line's own (statusline.js), named here as well.
export { shellFor } from './statusline.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'centaur.js');
/**
 * The snippet's refreshInterval, in seconds (D_NEW_statusline). Claude Code re-runs the line on each assistant message;
 * the interval re-runs it every so many seconds besides, which is all that keeps it current while the session is idle
 * or a hook holds the turn, when no event comes — the only way this line shows a tower approval waiting for this
 * session (Claude Code's documentation, statusline.md; not measured). 10 s shows one within half the watched gate wait
 * (about 20 s) and makes half the runs 5 s made.
 */
export const STATUS_REFRESH_SEC = 10;

/** The quotes PowerShell takes for its single quote (' and U+2018–U+201B), and its typographic quotes of either kind. */
const PS_SINGLE = /['‘-‛]/g;
const PS_TYPOGRAPHIC = /[‘-„]/;

/**
 * One word as a shell takes it as one argument, or null when it cannot be written safely. bash: in single quotes,
 * or double quotes when it holds a single quote and nothing double quotes would expand. pwsh: single quotes, each quote
 * PowerShell reads as one (' and the typographic ‘ ’ ‚ ‛) doubled. cmd: double quotes, which cannot hold a double quote,
 * and leave %VAR% expanding. With `pwsh` (bash's quoting for a line PowerShell reads too: a Windows status line), a
 * word with a typographic quote (U+2018–U+201E) is refused: PowerShell would end bash's quotes at it.
 * @param {'bash'|'pwsh'|'cmd'} shell @param {unknown} word @param {{pwsh?:boolean}} [o]
 */
export function quoteFor(shell, word, { pwsh = false } = {}) {
  const w = String(word ?? '');
  if (/[\0\r\n]/.test(w)) return null;
  if (/^[A-Za-z0-9_/:.,@+=-]+$/.test(w)) return w;
  if (shell === 'pwsh') return `'${w.replace(PS_SINGLE, (q) => q + q)}'`;
  if (shell === 'cmd') return /["%]/.test(w) ? null : `"${w}"`;
  if (pwsh && PS_TYPOGRAPHIC.test(w)) return null;
  if (!w.includes("'")) return `'${w}'`;
  return /[$`"\\]/.test(w) ? null : `"${w}"`;
}

/**
 * The settings.json entry that runs this status line, for this machine; nothing is written. On Windows Claude Code
 * runs it in Git Bash when installed and in PowerShell otherwise, so the path is written with forward slashes and
 * quoted the way both read alike (single quotes), as is every value put in. There the entry is always `node <path>`,
 * even with centaur on the PATH: that `centaur` is npm's shim, in PowerShell centaur.ps1, and the -ExecutionPolicy Bypass
 * Claude Code gives PowerShell (GROUND-TRUTH §5) is dropped under CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY and
 * overruled by a policy set through Group Policy (Microsoft's documented order; not measured) — a refused script leaves
 * the line blank. The path is centaur.js's own (BIN, which node has already followed through npm's link). The warnings
 * are in the language set (setLang); the command is not words.
 * @param {{platform:string, binPath?:string, onPath?:'centaur.cmd'|'centaur'|boolean|null, existing?:string|null,
 *   carry?:{vars?:[string, string][], rows?:string|null, home?:string|null, face?:boolean}|null, cacheRoot?:string|null}} o
 *   onPath: the name centaur runs by from the PATH (centaurOnPath), null or false when it is not there; true: there, as `centaur` ·
 *   carry: what centaur's own entry in effect gave the line besides --then (ownEntry), put in this one as it was there ·
 *   cacheRoot: the plugins root CLAUDE_CODE_PLUGIN_CACHE_DIR names, whose cache a path moves out of with each update
 * @returns {{command:string|null, json:string|null, warnings:string[], kept:boolean, left:string[], vars:string[]}}
 *   kept: the command runs `existing` first (--then); false when there is none, it cannot be quoted, or no entry can be
 *   written at all · left: what `carry` had that cannot be quoted, so is not in the command (`--home`, `NAME=…`) ·
 *   vars: the names of the variables the command sets before centaur
 */
export function setupSnippet({ platform, binPath = BIN, onPath = false, existing = null, carry = null, cacheRoot = null }) {
  const warnings = [];
  const left = [];
  const vars = [];
  const bin = String(binPath).replace(/\\/g, '/');
  let base = 'centaur statusline';
  // bash's quoting is read alike by PowerShell: single quotes are literal in both, and double quotes are used only for
  // a word with no $, ` or " in it, the characters PowerShell would expand there. On Windows a word with a typographic
  // quote is not written at all: PowerShell takes it for a quote of its own.
  const quote = (word) => quoteFor('bash', word, { pwsh: platform === 'win32' });
  if (!onPath || platform === 'win32') {
    const quoted = quote(bin);
    // On Windows npm's link leads node back to this same folder, so a PATH install is no way round it there.
    if (!quoted) return { command: null, json: null, warnings: [t(platform === 'win32' ? 'sl.setup.unquotableWin' : 'sl.setup.unquotable', { path: bin })], kept: false, left, vars };
    base = `node ${quoted} statusline`;
    // A path in the plugin cache moves with each update. With centaur on the PATH (Windows only, here), the PATH's
    // centaur names the folder npm installed from: running --setup from it is the way out, not the install already done.
    // It is named as the PATH has it: centaur.cmd, or else centaur.
    if (inPluginCache(bin, cacheRoot)) warnings.push(t(!onPath ? 'sl.setup.pluginCache' : onPath === 'centaur.cmd' ? 'sl.setup.pluginCacheOnPath' : 'sl.setup.pluginCacheOnPathBare'));
  }
  const words = [];
  for (const [name, value] of carry?.vars ?? []) {
    const quoted = quote(value);
    if (quoted === null) left.push(`${name}=…`);
    else { words.push(`${name}=${quoted}`); vars.push(name); }
  }
  words.push(base);
  // A value that starts with "-" goes after "=": centaur's command line would take it for the next option.
  const option = (name, value) => {
    const quoted = quote(value);
    return quoted === null ? null : value.startsWith('-') ? `--${name}=${quoted}` : `--${name} ${quoted}`;
  };
  for (const name of ['rows', 'home']) {
    if (carry?.[name] === null || carry?.[name] === undefined) continue;
    const word = option(name, carry[name]);
    if (word) words.push(word); else left.push(`--${name}`);
  }
  if (carry?.face === true) words.push('--face');
  const then = existing ? option('then', existing) : null;
  if (then) words.push(then);
  else if (existing) warnings.push(t('sl.setup.thenUnquotable'));
  const command = words.join(' ');
  const json = JSON.stringify({ statusLine: { type: 'command', command, refreshInterval: STATUS_REFRESH_SEC } }, null, 2);
  return { command, json, warnings, kept: then !== null, left, vars };
}

/**
 * The name `centaur` runs by from the PATH, or null when no folder there has it. On Windows that is centaur.cmd when any
 * folder has one — typed by that name, it runs where an execution policy refuses npm's centaur.ps1 — and otherwise
 * `centaur`, the name a centaur.exe, a centaur.ps1 or npm's sh script for Git Bash answers to. Elsewhere it is `centaur`.
 * @returns {'centaur.cmd'|'centaur'|null}
 */
export function centaurOnPath(env, platform) {
  const names = platform === 'win32' ? ['centaur.cmd', 'centaur.ps1', 'centaur.exe', 'centaur'] : ['centaur'];
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const has = (n) => dirs.some((dir) => { try { return fs.statSync(path.join(dir, n)).isFile(); } catch { return false; } });
  if (platform === 'win32' && has('centaur.cmd')) return 'centaur.cmd';
  return names.some(has) ? 'centaur' : null;
}

/** A word that sets a variable for the command it stands before: its name, `=` (or bash's `+=`, which adds), its value. */
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(\+?=)([\s\S]*)$/;
const isThen = (w) => w === '--then' || w.startsWith('--then=');

/**
 * Whether a word read with its quoting removed may stand for something other than what the shell gave the command: a
 * `$` or a backquote the shell may have expanded, a `~` at its start (or, in a variable's value, after a `:`) it may
 * have replaced with a home folder — or the word was quoted and they were left alone. The words read no longer say which.
 */
const mayExpand = (value, assignment = false) => /[$`]/.test(value) || value.startsWith('~') || (assignment && value.includes(':~'));

/** A variable set before a command, by its name and no value: `CENTAUR_HOME=…`, `PATH+=…`. */
const nameOf = (word) => { const m = ASSIGNMENT.exec(word); return m ? `${m[1]}${m[2]}…` : word; };

/** Launchers whose whole work is to set the variables after them, which are carried: named only when given options of their own. */
const SETS_ONLY = new Set(['env', 'cross-env']);

/**
 * What else an entry runs besides centaur's own command (`own`), none of which the entry printed runs: the launchers it
 * stands behind (`sudo -u x`, `timeout 5`, `env -i`; not an `env` that only sets the variables after it), and every other
 * command of the entry but those in another's words (`$(…)`) — a `cd` or an `export` before it, a pipe after it, the shell
 * it runs in (`sh -c '…'`) and the variables set before that. Each by its name, the variables before it by theirs.
 */
function aroundOf(own, segments) {
  const held = new Set();
  const stack = segments.flatMap((s) => holds(s));
  while (stack.length) { const h = stack.pop(); if (!held.has(h)) { held.add(h); stack.push(...holds(h)); } }
  const names = [];
  for (const s of segments) {
    if (s === own) { for (const l of launchers(s)) if (!(SETS_ONLY.has(l.name) && l.words.length === 1)) names.push(l.name); continue; }
    if (held.has(s)) continue;
    const name = [...assignments(s).map((a) => nameOf(a.word)), ...launchers(s).map((l) => l.name), ...s.argv.slice(0, 1)].join(' ');
    if (name) names.push(name);
  }
  return [...new Set(names)];
}

/** The words centaur's command line was given, each option by its name (`--rows`) and without the value it takes. */
function namesOf(words) {
  const names = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const name = w.startsWith('-') ? w.split('=')[0] : w;
    if (!names.includes(name)) names.push(name);
    if (w.startsWith('--') && OPTIONS.statusline.values.includes(w.slice(2))) i += 1;
  }
  return names;
}

/**
 * Where a simple command's words (splitCommand's argv) run centaur's own status line: the index of `statusline` after
 * `centaur` or a centaur bin (`centaur.js`, either separator), else -1. Only the words after it are centaur's options.
 * @param {string[]} argv
 */
export const statuslineAt = (argv) => argv.findIndex((w, i) => i > 0 && w === 'statusline' && /^centaur(?:\.js)?$/i.test(path.win32.basename(argv[i - 1])));

/**
 * What an entry of centaur's own gives the status line, as the shell gives it to centaur: the variables set before it
 * (`CENTAUR_LANG=en centaur …`, `env X=1 centaur …`) and the options the line reads (--rows, --home, --face, --then). The words
 * are as splitCommand reads them, the options as centaur's command line parses them. --then is taken as written, since
 * the shell it runs in reads it again (runThen); any other value that may have stood for something else (mayExpand) is
 * not read, nor are options centaur refuses (its line said so), nor what a launcher split out of a word of its own
 * (`env -S '…'`): it split that by its own rules, and the shell never read it.
 * @returns {{vars:[string, string][], rows:string|null, home:string|null, face:boolean, then:string|null|undefined, unread:string[], around:string[]}}
 *   then: null when it runs nothing first, undefined when it has a --then that cannot be read · unread: what else it
 *   has that is not read, by name (`--home`, `CENTAUR_HOME=…`) · around: what else the entry runs (aroundOf)
 */
function ownEntry(command) {
  const segments = splitCommand(command);
  for (const seg of segments) {
    const at = statuslineAt(seg.argv);
    if (at < 0) continue;
    const vars = [];
    const unread = [];
    for (const { word, split } of assignments(seg)) {
      const m = ASSIGNMENT.exec(word);
      if (!m) continue;
      if (!split && m[2] === '=' && !mayExpand(m[3], true)) vars.push([m[1], m[3]]);
      else unread.push(nameOf(word));
    }
    const around = aroundOf(seg, segments);
    const rest = seg.argv.slice(at + 1);
    let opts = null;
    if (![...splitOut(seg)].some((k) => k > at)) try { opts = parseArgs(rest, OPTIONS.statusline); } catch { /* refused: none is read */ }
    if (!opts) return { vars, rows: null, home: null, face: false, then: rest.some(isThen) ? undefined : null, unread: [...unread, ...namesOf(rest).filter((n) => n !== '--then')], around };
    const home = typeof opts.home === 'string' && !mayExpand(opts.home) ? opts.home : null;
    if (typeof opts.home === 'string' && home === null) unread.push('--home');
    return { vars, rows: opts.rows ?? null, home, face: opts.face === true, then: opts.then ?? null, unread, around };
  }
  // No command runs centaur's status line as these words read: its options are there to be seen, and no more.
  const seen = [...new Set(segments.flatMap((s) => namesOf(s.argv)))];
  return { vars: [], rows: null, home: null, face: false, then: seen.includes('--then') ? undefined : null, unread: seen.filter((n) => n === '--rows' || n === '--home' || n === '--face'), around: [] };
}

/**
 * `centaur statusline --setup`: the snippet, and what to know about it. It keeps the status line in effect (the first
 * of `found`, in Claude Code's precedence: src/cli/integrations.js) with --then — when that is centaur's own already,
 * what it gives the line (ownEntry: the variables set before it, --rows, --home, --face and the line it runs first with --then)
 * — and says it keeps a line only when the entry printed does (what cannot be quoted, or read, is left to the human,
 * with a warning that names it; what else that entry runs around centaur, aroundOf, with one more). It says to put the entry in the file that sets it, since an entry in a file of lower
 * precedence would not take effect. When managed settings set it, no file of the user's takes effect over them: it says
 * so first, offers the entry to whoever manages them, and says nothing is kept. Its sentences are in the language set
 * (CENTAUR_LANG, as the line's own words); the entry printed is the same in every language.
 * @param {{platform:string, onPath?:'centaur.cmd'|'centaur'|boolean|null, found:{file:string, scope:string, command:string|null, ours:boolean, refreshInterval?:number|null}[], binPath?:string,
 *   cacheRoot?:string|null, userFile?:string|null, given?:{rows?:string|number|null, home?:string|null, face?:boolean|null, then?:string|null}|null}} o cacheRoot:
 *   CLAUDE_CODE_PLUGIN_CACHE_DIR, as setupSnippet() takes it · userFile: the user's settings file, named when no file sets
 *   the status line; null for the default folder, as the platform writes it (Windows PowerShell does not expand `~` for
 *   the programs it starts: %USERPROFILE%\.claude\settings.json there) · given: --rows, --home and --face typed with --setup, which go before an own entry's (face false: --no-face,
 *   which takes out the --face of the entry in effect; null: neither typed); a --then typed with it
 *   is not put in the entry (the line in effect is what --then keeps), and a warning says so
 * @returns {string}
 */
export function setupText({ platform, onPath = false, found, binPath, cacheRoot = null, userFile = null, given = null }) {
  const [inEffect = null] = found;
  const userSettings = userFile ?? (platform === 'win32' ? '%USERPROFILE%\\.claude\\settings.json' : '~/.claude/settings.json');
  const ours = found.find((s) => s.ours) ?? null;
  const theirs = inEffect && inEffect.command && !inEffect.ours ? inEffect : null;
  const own = inEffect?.ours ? ownEntry(inEffect.command) : null;
  const first = own ? own.then : null;
  const managed = inEffect?.scope === 'managed';
  // --rows, --home and --face typed with --setup go before what an entry of centaur's own gave (--no-face takes its face out).
  const typed = { ...(given?.rows !== null && given?.rows !== undefined ? { rows: String(given.rows) } : {}), ...(typeof given?.home === 'string' && given.home ? { home: given.home } : {}),
    ...(typeof given?.face === 'boolean' ? { face: given.face } : {}) };
  const carry = own || Object.keys(typed).length ? { vars: [], ...(own ?? {}), ...typed } : null;
  const { json, warnings, kept, left, vars } = setupSnippet({ platform, onPath, existing: theirs?.command ?? first ?? null, carry, cacheRoot, ...(binPath ? { binPath } : {}) });
  if (first === undefined) warnings.push(t('sl.setup.thenUnread', { file: inEffect.file }));
  if (typeof given?.then === 'string' && given.then) warnings.push(t('sl.setup.thenTyped'));
  // What was typed with --setup says what the printed entry does with that option, so the entry's own is not left behind.
  const overridden = new Set([...(typed.rows !== undefined ? ['--rows'] : []), ...(typed.home !== undefined ? ['--home'] : []), ...(typed.face !== undefined ? ['--face', '--no-face'] : [])]);
  const notCarried = [...(own?.unread ?? []).filter((n) => !overridden.has(n)), ...left];
  if (json && notCarried.length) warnings.push(t('sl.setup.notCarried', { file: inEffect.file, what: notCarried.map((w) => safe(w)).join(', ') }));
  if (json && own?.around.length) warnings.push(t('sl.setup.around', { file: inEffect.file, what: own.around.map((w) => safe(w)).join(', ') }));
  const lines = [''];
  if (inEffect?.ours) lines.push(`  ${t('sl.setup.inEffect', { file: inEffect.file })}`, '');
  else if (ours && inEffect) lines.push(`  ${t('sl.setup.shadowed', { ours: ours.file, file: inEffect.file })}`, '');
  if (managed) lines.push(`  ${t('sl.setup.managed', { file: inEffect.file })}`, '');
  if (json) {
    if (managed) lines.push(`  ${t('sl.setup.forAdmin', { file: inEffect.file })}`, '');
    else if (inEffect) lines.push(`  ${t('sl.setup.putIn', { file: inEffect.file })}`, '');
    else lines.push(`  ${t('sl.setup.add', { file: userSettings })}`, '');
    lines.push(...json.split('\n').map((l) => `  ${l}`), '');
    // Pasted whole as a second object into a file that has settings already, the entry would make it no JSON at all.
    lines.push(`  ${t('sl.setup.merge')}`);
    // How often the entry in effect re-runs, when that is not what this one does: a refreshInterval of its own (null:
    // it sets none, so it re-runs on Claude Code's events only; left out: not known here, nothing is said).
    const every = inEffect?.refreshInterval;
    if (typeof every === 'number' && every !== STATUS_REFRESH_SEC) lines.push(`  ${t('sl.setup.refresh', { n: every, m: STATUS_REFRESH_SEC })}`);
    else if (inEffect && every === null) lines.push(`  ${t('sl.setup.refreshEvents', { m: STATUS_REFRESH_SEC })}`);
  }
  if (kept && !managed) lines.push(`  ${t(theirs ? 'sl.setup.kept' : 'sl.setup.keptThen', { file: inEffect.file })}`);
  // A variable set before the command is read by Git Bash, not by PowerShell: the entry no longer reads alike in both.
  if (platform === 'win32') lines.push(`  ${vars.length ? t('sl.setup.windowsVars', { names: vars.join(', ') }) : t('sl.setup.windows')}`);
  for (const w of warnings) lines.push(`  ! ${w}`);
  lines.push(`  ${t('sl.setup.unchanged')}`, '');
  return lines.join('\n');
}

/**
 * The command `centaur statusline --setup`: prints setupText() for this machine — the settings files Claude Code reads
 * here (statusLineSettings), whether centaur is on the PATH, CLAUDE_CODE_PLUGIN_CACHE_DIR — with what was typed beside
 * --setup. Nothing is written.
 * @param {{rows?:string|number, home?:string, face?:boolean, then?:string}} opts
 * @param {{out?:{write:(s:string)=>void}, env?:object, platform?:string, read?:(file:string)=>any, list?:(dir:string)=>string[]}} [io]
 *   read, list: how the settings files are read and the managed drop-ins listed (statusLineSettings; tests)
 */
export async function runSetup(opts = {}, io = {}) {
  const env = io.env ?? process.env;
  const out = io.out ?? process.stdout;
  const platform = io.platform ?? process.platform;
  try { setLang(env.CENTAUR_LANG ?? 'ko'); } catch { /* the default language */ }
  const cacheRoot = typeof env.CLAUDE_CODE_PLUGIN_CACHE_DIR === 'string' && env.CLAUDE_CODE_PLUGIN_CACHE_DIR ? env.CLAUDE_CODE_PLUGIN_CACHE_DIR : null;
  // The user's own settings file is where Claude Code reads it: under CLAUDE_CONFIG_DIR when that is set, else the
  // default folder as setupText names it for the platform.
  const userFile = env.CLAUDE_CONFIG_DIR ? path.join(claudeRoot(env), 'settings.json') : null;
  // A --home typed here is resolved now: the status line runs wherever Claude Code is, and the snippet, like its path to centaur, uses forward slashes.
  const given = { rows: opts.rows ?? null, home: typeof opts.home === 'string' && opts.home ? path.resolve(opts.home).replace(/\\/g, '/') : null, face: typeof opts.face === 'boolean' ? opts.face : null, then: typeof opts.then === 'string' ? opts.then : null };
  out.write(setupText({ platform, onPath: centaurOnPath(env, platform), cacheRoot, userFile, given, found: statusLineSettings({ env, cwd: process.cwd(), platform, ...(io.read ? { read: io.read } : {}), ...(io.list ? { list: io.list } : {}) }) }));
}
