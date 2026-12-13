// `centaur doctor`: is this installation healthy, and has Claude Code's on-disk format moved?
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Index, pidNamespace } from '../store/index.js';
import { State, decodeText, readOwnFile } from '../store/state.js';
import { AssistLog } from '../store/assistlog.js';
import { ko as assistKo, en as assistEn } from '../../web/js/strings/assist.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { GATE_RULE_IDS } from '../core/gate.js';
import { splitCommand } from '../core/shell.js';
import { INTERRUPT_MIN_CLAUDE, WAKE_MIN_CLAUDE, versionAtLeast } from '../core/version.js';
import { safe } from './term.js';
import { bundleModules } from '../snapshot/bundle.js';
import { WEB_DIR } from './tower.js';
import { inPluginCache } from './plugincache.js';
import { statuslineAt } from './statusline.js';

export const NODE_MIN = 22;

/**
 * This checkout's version, read from its package.json here rather than through the hook's module: doctor has to run when
 * the hook cannot load, to say so. Null when it cannot be read or is not a plain version.
 * @returns {string|null}
 */
export function packageVersion() {
  try {
    const v = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
    return typeof v === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(v) ? v : null;
  } catch { return null; }
}

const UPDATE = 'update the plugin (claude plugin update centaur@centaur-tower) and run /reload-plugins in the sessions still open';
const sessions = (n) => `${n} session${n === 1 ? '' : 's'}`;

/**
 * Which hooks started the sessions lately, against this checkout's version: a marketplace install keeps the
 * copy it first cached while the tower moves on. A warning when the newest session started under other hooks; earlier
 * starts under other hooks are told, since those sessions keep their hooks until reloaded. Shown only: the telemetry it
 * reads is anyone's to write (D16).
 * @param {{ts:number|null, v:string|null}[]} starts newest first (State.hookStarts)
 * @param {string|null} tower this checkout's version
 * @returns {{level:'ok'|'warn', detail:string}|null} null when no session start was seen
 */
function hookVersionCheck(starts, tower) {
  if (!starts.length) return null;
  const mine = tower ?? 'unknown';
  const counts = new Map();
  for (const s of starts) counts.set(s.v, (counts.get(s.v) ?? 0) + 1);
  const named = (v) => (v === null ? 'no version (hooks from before they reported one)' : v);
  const others = [...counts].filter(([v]) => v !== tower).map(([v, n]) => `${named(v)} in ${sessions(n)}`).join(', ');
  const [newest] = starts;
  if (newest.v === tower && !others) return { level: 'ok', detail: `hooks of ${mine}, as this tower (the last ${sessions(starts.length)} started)` };
  if (newest.v === tower) return { level: 'ok', detail: `the newest session started under hooks of ${mine}, as this tower; earlier starts under ${others} — run /reload-plugins in those still open` };
  return { level: 'warn', detail: `the newest session started under hooks of ${named(newest.v)}, and this tower is ${mine}: ${UPDATE}. The last ${sessions(starts.length)}: ${[...counts].map(([v, n]) => `${named(v)} in ${n}`).join(', ')}` };
}

/** How a version read from a file another program wrote is printed: one line, controls marked, at most 40 characters. */
const shownVersion = (v) => { const s = safe(String(v)); return s.length > 40 ? `${s.slice(0, 39)}…` : s; };
const NEEDS = `the Interrupt hook needs ${INTERRUPT_MIN_CLAUDE} or newer, waking a resting session ${WAKE_MIN_CLAUDE} (docs)`;

/**
 * Which Claude Code wrote here lately, against what 0.5.0 needs of it (C12): the Interrupt hook the plugin registers
 * (2.1.335) and waking a resting session (2.1.345) — the two versions src/core/version.js names, from Claude Code's
 * documents, not measured. The newest registry entry speaks for the Claude Code running now; without one, the transcript
 * written last. Nothing runs `claude`: what is read is the version a registry entry or a transcript record carries. A
 * warning at most — an older Claude Code may or may not take a plugin that names an event it does not know.
 * @param {{version:unknown, at:number|null, from:'registry'|'transcript'}[]} seen
 * @returns {{level:'ok'|'warn'|'info', detail:string}}
 */
export function claudeCodeCheck(seen) {
  const named = (Array.isArray(seen) ? seen : []).filter((x) => x && typeof x.version === 'string' && x.version);
  const newest = (from) => named.filter((x) => x.from === from).sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity))[0] ?? null;
  const pick = newest('registry') ?? newest('transcript');
  if (!pick) return { level: 'info', detail: `no session has said which version wrote it yet — ${NEEDS}` };
  const v = shownVersion(pick.version);
  const where = `(newest seen: ${pick.from === 'registry' ? 'a session registry entry' : 'the transcript written last'})`;
  const interrupt = versionAtLeast(pick.version, INTERRUPT_MIN_CLAUDE);
  if (interrupt === null) return { level: 'info', detail: `${v} ${where} is not a version form known here — ${NEEDS}` };
  if (!interrupt) return { level: 'warn', detail: `${v} ${where} is older than ${INTERRUPT_MIN_CLAUDE}: the Interrupt hook this plugin registers is not known to it (docs) — update Claude Code` };
  if (!versionAtLeast(pick.version, WAKE_MIN_CLAUDE)) return { level: 'ok', detail: `${v} ${where} — the Interrupt hook (${INTERRUPT_MIN_CLAUDE}+) runs; waking a resting session needs ${WAKE_MIN_CLAUDE} or newer (docs)` };
  return { level: 'ok', detail: `${v} ${where} — the Interrupt hook (${INTERRUPT_MIN_CLAUDE}+) and waking a resting session (${WAKE_MIN_CLAUDE}+) (docs)` };
}

/**
 * The versions the session registries of `roots` name (sessions/<pid>.json), with when each process started. Read as
 * regular files only; an entry that does not read, or names no version, is passed over: this only reports.
 * @param {string[]} roots @returns {{version:unknown, at:number|null, from:'registry'}[]}
 */
function registryVersions(roots) {
  const out = [];
  for (const root of roots) {
    const dir = path.join(root, 'sessions');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { continue; }
    for (const name of names) {
      let entry = null;
      try { const bytes = readOwnFile(path.join(dir, name)); entry = bytes === null ? null : JSON.parse(decodeText(bytes)); } catch { continue; }
      if (!entry || typeof entry !== 'object') continue;
      const at = [entry.startedAt, entry.updatedAt].find((t) => typeof t === 'number' && Number.isFinite(t)) ?? null;
      out.push({ version: entry.version, at, from: 'registry' });
    }
  }
  return out;
}

/**
 * A status line's word as the shell would find it on disk: a leading `~`, `$HOME` or `${HOME}` is the home directory.
 * Null for any other variable or `~user`, which are not guessed at.
 */
function onDisk(word, home) {
  const m = /^(~|\$HOME|\$\{HOME\})(?=[\\/]|$)/.exec(word);
  const p = m ? home + word.slice(m[0].length) : word;
  return p.startsWith('~') || p.includes('$') ? null : p;
}

/** A regular file there (a link to one too), judged without reading it: Claude Code's `.orphaned_at` marker. */
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * Whether a word starts as a path does: /, ~, $HOME or ${HOME} (each one onDisk reads), %USERPROFILE%, a drive letter, a
 * share or ./ ../ (doctor's --then rule).
 */
const startsLikePath = (value) => /^(?:[\\/]|~|\$HOME\b|\$\{HOME\}|%USERPROFILE%|[A-Za-z]:[\\/]|\.{1,2}[\\/])/.test(String(value).trim());

/**
 * Status lines that run a file in Claude Code's plugin cache from a version that is gone or going. Each update moves the
 * cache path (the version is in it), and, as Claude Code's plugin loading reference says, an update or uninstall writes
 * an `.orphaned_at` marker into the old version directory and deletes it 14 days later: until then the status line runs
 * the old version's code, and after it shows nothing — Claude Code shows nothing of a status line command that fails.
 * The marker is judged a regular file by its metadata; what it says is not read.
 * @param {{file:string, scope:string, command:string|null}[]} entries statusLineSettings()
 * @param {{exists?:(p:string) => boolean, orphaned?:(dir:string) => boolean, home?:string, cacheRoot?:string|null}} [o]
 *   home: what `~` and `$HOME` name · cacheRoot: the plugins root CLAUDE_CODE_PLUGIN_CACHE_DIR names, when it is set
 * @returns {{level:'warn', name:string, detail:string}[]}
 */
export function staleStatusLines(entries, { exists = fs.existsSync, orphaned = (dir) => isFile(path.join(dir, '.orphaned_at')), home = os.homedir(), cacheRoot = null } = {}) {
  const out = [];
  const root = typeof cacheRoot === 'string' && cacheRoot ? onDisk(cacheRoot, home) : null;
  const setup = '`centaur statusline --setup` prints the entry to use now';
  for (const s of entries) {
    if (typeof s.command !== 'string') continue;
    let segments;
    try { segments = splitCommand(s.command); } catch { continue; }
    // A word is one path, spaces and all, as the shell handed it over: `--setup` quotes a bin under "C:/Users/John Smith"
    // as one word. Only centaur's --then takes a command line (`--then '<command>'` or `--then=<command>`, as `--setup`
    // writes it), after `statusline` in the command that runs centaur's own status line (statuslineAt): its words are
    // read as the outer command's are (splitCommand), once — a command inside that one is not looked into. Another
    // program's --then value is one path when it starts like one (startsLikePath), else a command line (otherThen).
    const thenWords = (value) => {
      if (!/\s/.test(value.trim())) return false;
      let parts;
      try { parts = splitCommand(value); } catch { return true; }
      for (const part of parts) for (const w of part.argv) look(w);
      return true;
    };
    // Another program's --then value that starts like a path and has a space in it is one path, unless there is no file
    // by that whole name and, read as a command line, it hands a file in the cache to its program: a word after the
    // first that starts like a path and lies in the cache, or an option's value after "=" that does, as look() reads one
    // (`/usr/bin/node "<cache>/x.js"`, `./run.sh <cache>/x.sh`, `/usr/bin/node --script=<cache>/x.js`). Then the file it
    // runs is what is looked at. A cache file that is the program itself (`<cache>/x.sh --flag`) is not told from one
    // spaced path: splitCommand gives a program by its base name, so such a value is one path, and a warning that it is
    // gone is said while the file is there. True when the value was read as a command line.
    const otherThen = (value) => {
      if (!startsLikePath(value)) return thenWords(value);
      if (!/\s/.test(value.trim())) return false;
      const whole = onDisk(value, home);
      if (whole !== null && exists(whole)) return false;
      let parts;
      try { parts = splitCommand(value); } catch { return false; }
      const runs = parts.some((part) => part.argv.some((w, i) => {
        const eq = /^--?[A-Za-z][\w-]*=/.exec(w);
        const v = eq ? w.slice(eq[0].length) : w;
        const p = i > 0 && !(eq && v.startsWith('~')) && startsLikePath(v) ? onDisk(v, home) : null;
        return p !== null && inPluginCache(p, root) !== null;
      }));
      if (!runs) return false;
      for (const part of parts) for (const w of part.argv) look(w);
      return true;
    };
    const look = (word) => {
      // An option's value after "=" (`--file=<path>`) is the path, not the whole word. bash leaves a `~` there as it is.
      const eq = /^--?[A-Za-z][\w-]*=/.exec(word);
      const value = eq ? word.slice(eq[0].length) : word;
      const p = eq && value.startsWith('~') ? null : onDisk(value, home);
      if (p === null) return;
      const cached = inPluginCache(p, root);
      if (!cached) return;
      if (!exists(p)) {
        out.push({ level: 'warn', name: 'Status line path', detail: `${s.scope} settings (${s.file}) run ${word}, which is no longer there — the path moved when the plugin updated, so this status line shows nothing; ${setup}` });
      } else if (cached.dir && orphaned(cached.dir)) {
        out.push({ level: 'warn', name: 'Status line path', detail: `${s.scope} settings (${s.file}) run ${word}, from a plugin version Claude Code marked orphaned (${cached.dir} holds .orphaned_at, left when the plugin was updated or uninstalled); its cleanup deletes such a directory 14 days later, while any plugin is still installed — until then this status line runs that old copy's code, then it shows nothing; ${setup}` });
      }
    };
    for (const seg of segments) {
      const at = statuslineAt(seg.argv);
      const words = seg.argv.slice(1);
      for (let i = 0; i < words.length; i += 1) {
        const word = words[i];
        const own = at >= 0 && i >= at;
        if (own && word === '--then' && i + 1 < words.length) { i += 1; if (!thenWords(words[i])) look(words[i]); continue; }
        if (own && word.startsWith('--then=') && thenWords(word.slice('--then='.length))) continue;
        // Another program's --then: a value that starts like a path is one path, spaces and all, unless it is no file and
        // runs one in the cache; one that does not start like a path (a command such as `node "<path>"`) is read as a
        // command line, so the file it runs is what is looked at (otherThen).
        if (!own && word === '--then' && i + 1 < words.length) { i += 1; if (!otherThen(words[i])) look(words[i]); continue; }
        if (!own && word.startsWith('--then=') && otherThen(word.slice('--then='.length))) continue;
        look(word);
      }
    }
  }
  return out;
}

/**
 * @param {{root?:string[], home?:string, json?:boolean, days?:string|number, integrations?:boolean}} opts
 *   integrations: also report where Centaur can show itself here (status line, tab ring, glance), outside the exit code
 * @param {{integrations?:object, userHome?:string, nodeVersion?:string, env?:object}} [io] integrations: what integrations() is given besides the state directory — the
 *   environment, the working directory, the files it reads (tests: so that none reads this machine's settings);
 *   userHome: the home directory `~` and `$HOME` name in a status line's command (tests);
 *   env: the environment CLAUDE_CODE_PLUGIN_CACHE_DIR is read from (default: the integrations', else this process's);
 *   nodeVersion: the Node.js version to judge in place of this process's (tests)
 * @returns {Promise<number>} process exit code: 1 if any check failed
 */
export async function runDoctor(opts = {}, io = {}) {
  const roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  const home = path.resolve(opts.home ?? centaurHome());
  const state = new State(home);
  const checks = [];
  const add = (level, name, detail) => checks.push({ level, name, detail });

  // The oldest line accepted is the oldest one CI runs (D59).
  const node = io.nodeVersion ?? process.versions.node;
  const major = Number(node.split('.')[0]);
  add(major >= NODE_MIN ? 'ok' : 'fail', 'Node.js', `${node}${major >= NODE_MIN ? '' : ` — version ${NODE_MIN} or newer is required`}`);

  for (const root of roots) {
    const projects = path.join(root, 'projects');
    if (!fs.existsSync(projects)) { add('warn', 'Claude Code data', `${projects} does not exist yet — start a Claude Code session, or point --root at your config directory`); continue; }
    add('ok', 'Claude Code data', projects);
    const registry = fs.existsSync(path.join(root, 'sessions'));
    // What the index does with an entry: with a start time to compare, a process id that answers is the session's;
    // without one it may be another process by now, and what the entry says is shown as inferred.
    const how = pidNamespace()
      ? 'live status is observed'
      : 'live status is inferred: process start times cannot be compared on this platform, so a process id that answers is not proof that the session still runs';
    add(registry ? 'ok' : 'warn', 'Session registry', registry ? `${path.join(root, 'sessions')} (${how})` : 'not found — live status will be inferred from transcripts');
  }

  const index = new Index({ roots, state, recentDays: Number(opts.days ?? 30) });
  await index.scan();
  const h = index.health();
  add('ok', 'Sessions', `${h.sessions} recent, ${h.archived} archived`);
  // Which Claude Code wrote here, against the versions 0.5.0's hooks need (C12): read, never run.
  const transcripts = index.overview().sessions.map((row) => ({ version: row.version, at: row.lastTs ?? null, from: 'transcript' }));
  const claude = claudeCodeCheck([...registryVersions(roots), ...transcripts]);
  add(claude.level, 'Claude Code', claude.detail);
  const kinds = Object.entries(h.drift);
  add(kinds.length ? 'warn' : 'ok', 'Transcript format', kinds.length
    ? `unknown record kinds: ${kinds.map(([k, n]) => `${k} ×${n}`).join(', ')} — Claude Code's format has moved; see docs/GROUND-TRUTH.md`
    : 'every record kind is recognised');
  if (h.badLines) add('warn', 'Unreadable lines', `${h.badLines} line(s) could not be parsed`);

  try { state.assertUsable(); add('ok', 'State directory', home); } catch (e) { add('fail', 'State directory', e.message); }

  try {
    // Read the way the tower and the hooks read it, byte-order mark and all: all three have to agree on what the file says.
    // A regular file only (a link to one too): a FIFO planted there is refused, never waited on.
    const policy = readOwnFile(state.configFile(), { follow: true });
    if (policy !== null) JSON.parse(decodeText(policy));
    const gate = state.config().gate;
    const off = new Set(gate.disable);
    add('ok', 'Policy', `gate ${gate.enabled ? 'on' : 'off'}; ${GATE_RULE_IDS.filter((id) => !off.has(id)).length} built-in rule(s), ${gate.extraRules.length} of your own; approval ${gate.approveGrants ? 'grants permission' : 'only lifts the brake'}`);
    // The line above is what is in effect. These say where that differs from what the file's author wrote.
    for (const problem of state.configProblems()) add('warn', 'Policy', problem);
  } catch (e) { add('fail', 'Policy', `${state.configFile()} ${e instanceof SyntaxError ? 'is not valid JSON' : 'cannot be read'}: ${e.message}`); }

  // The assisting session's run lock, when there is one: whether its holder still runs, as the lock itself judges it, and
  // the file the human may delete when that holder is gone or cannot be judged from here. Said in CENTAUR_LANG's
  // language (English, as the rest of doctor, unless it is ko).
  const held = new AssistLog(home).lockHolder();
  if (held.why !== 'none' && !(held.why === 'unread' && !held.stale)) {
    const words = process.env.CENTAUR_LANG === 'ko' ? assistKo : assistEn;
    const say = { alive: 'as.doctor.alive', mine: 'as.doctor.alive', gone: 'as.doctor.gone', reused: 'as.doctor.reused', earlier: 'as.doctor.reused', unread: 'as.doctor.unread', foreign: 'as.doctor.foreign' }[held.why];
    const file = path.join(home, 'assist', 'run.lock');
    add(say === 'as.doctor.alive' ? 'ok' : 'warn', 'Assisting session', words[say].replace(/\{(\w+)\}/g, (_, k) => String({ file, pid: held.pid ?? '?' }[k] ?? '')));
  }

  const tower = state.towerAlive();
  add('ok', 'Tower', tower
    ? `running on port ${tower.port} (pid ${tower.pid})`
    : 'not running — hooks record telemetry and still remind each session of its own first prompt; directives and the gate do nothing until you start it');
  add(h.hooked ? 'ok' : 'warn', 'Hooks', h.hooked ? `signals seen from ${h.hooked} session(s)` : 'no hook signal seen yet — install the plugin to steer sessions (see README)');
  const hooksAre = hookVersionCheck(state.hookStarts(), packageVersion());
  if (hooksAre) add(hooksAre.level, 'Hook version', hooksAre.detail);
  const errors = path.join(home, 'hook-errors.log');
  // One entry per error, each opened by its timestamp: a stack trace spans several lines. The hook appends to a regular
  // file only, and only that is read here.
  try {
    const logged = readOwnFile(errors);
    if (logged !== null) add('warn', 'Hook errors', `${(logged.toString('utf8').match(/^\d{4}-\d\d-\d\dT/gm) ?? []).length} logged in ${errors}`);
  } catch (e) { add('warn', 'Hook errors', `${errors} cannot be read: ${e.message}`); }

  // A status line left pointing at a plugin copy an update removed, in the user's settings of each root (where
  // `centaur statusline --setup` and most people put it). Read as a regular file only, as Claude Code's settings are read
  // in src/store/claudeSettings.js. A warning, never a failure. --integrations also reads the other settings files.
  const userHome = io.userHome ?? os.homedir();
  // The plugins root Claude Code keeps its cache under when CLAUDE_CODE_PLUGIN_CACHE_DIR is set (else ~/.claude/plugins).
  const env = io.env ?? io.integrations?.env ?? process.env;
  const cacheRoot = typeof env?.CLAUDE_CODE_PLUGIN_CACHE_DIR === 'string' && env.CLAUDE_CODE_PLUGIN_CACHE_DIR ? env.CLAUDE_CODE_PLUGIN_CACHE_DIR : null;
  const userSettings = [];
  for (const root of roots) {
    const file = path.join(root, 'settings.json');
    let line;
    try { const bytes = readOwnFile(file, { follow: true }); line = bytes === null ? null : JSON.parse(decodeText(bytes))?.statusLine; } catch { continue; }
    userSettings.push(file);
    if (line && typeof line === 'object' && typeof line.command === 'string') {
      for (const c of staleStatusLines([{ file, scope: 'user', command: line.command }], { home: userHome, cacheRoot })) add(c.level, c.name, c.detail);
    }
  }

  try { bundleModules(path.join(WEB_DIR, 'js'), 'main.js'); add('ok', 'UI bundle', 'builds'); } catch (e) { add('fail', 'UI bundle', e.message); }

  // Where Centaur can show itself on this machine (src/cli/integrations.js): reported, and never part of the exit code.
  // The other settings Claude Code reads here (managed, the project's, local) are read only here, from what the
  // integrations are given (tests: never this machine's); a file read above is not said twice.
  const shows = opts.integrations ? await import('./integrations.js').then(({ integrations, statusLineSettings }) => {
    const found = integrations({ ...io.integrations, home });
    const o = io.integrations ?? {};
    try {
      const entries = statusLineSettings({ ...(o.env ? { env: o.env } : {}), ...(o.cwd ? { cwd: o.cwd } : {}), ...(o.platform ? { platform: o.platform } : {}), ...(o.read ? { read: o.read, list: () => [] } : {}) });
      found.checks.push(...staleStatusLines(entries.filter((e) => !userSettings.includes(e.file)), { home: userHome, cacheRoot }));
    } catch (e) { found.checks.push({ level: 'warn', name: 'Status line path', detail: `could not be checked: ${e.message}` }); }
    return found;
  }).catch((e) => ({ checks: [{ level: 'warn', name: 'Integrations', detail: e.message }], facts: null })) : null;

  if (opts.json) console.log(JSON.stringify({ checks, health: h, ...(shows ? { integrations: shows } : {}) }, null, 2));
  else {
    const mark = { ok: '  ok  ', warn: ' warn ', fail: ' FAIL ', info: ' info ' };
    console.log('');
    for (const c of checks) console.log(`${mark[c.level]} ${c.name.padEnd(18)} ${c.detail}`);
    if (shows) {
      console.log('\n  Integrations\n');
      for (const c of shows.checks) console.log(`${mark[c.level]} ${c.name.padEnd(18)} ${c.detail}`);
    }
    console.log('');
  }
  return checks.some((c) => c.level === 'fail') ? 1 : 0;
}
