// Claude Code's settings files, read as files: where they are, in Claude Code's order of precedence, and what two of
// their keys say — the status line (`centaur doctor --integrations`, `statusline --setup`) and whether Claude Code waits
// for a usage limit and continues on its own (`autoContinueAtUsageLimit`, D87). The reading is here, with the input and
// output; what a state then is, the core decides from what it is handed (CLAUDE.md rule 3: src/core/status.js reads the
// answer as `ctx.autoContinue`). Only files are seen: a --settings flag, server-managed and MDM settings are not, so
// what is read here is an estimate of what is in effect.
import fs from 'node:fs';
import path from 'node:path';
import { readOwnFile, decodeText } from './state.js';
import { claudeRoot } from './paths.js';

const RUNS_CENTAUR = /centaur(?:\.js)?['"]?\s+statusline\b/;
/** Claude Code's key for waiting out a usage limit and continuing the task after the reset (docs, v2.1.234+). */
const AUTO_CONTINUE = 'autoContinueAtUsageLimit';
/** How long what the files say of a working folder is taken as still said: they are read again after this. */
const AUTO_CONTINUE_TTL_MS = 30_000;
/**
 * The working folders whose answer is kept at once; the one asked about longest ago goes first. A few hundred: more
 * folders than this asked in turn would each be read again on every look (the index asks only of sessions a usage
 * limit stopped, D87).
 */
const AUTO_CONTINUE_KEPT = 512;

/** A settings file's JSON, or null: a regular file only (a FIFO planted there is refused, never waited on). */
export function readSettings(file) {
  try { const bytes = readOwnFile(file, { follow: true }); return bytes === null ? null : JSON.parse(decodeText(bytes)); } catch { return null; }
}

/** The folder an administrator's managed settings files sit in, on each platform (GROUND-TRUTH §5). */
export function managedSettingsDir(platform) {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return '/etc/claude-code';
}

/** The folder useManagedSettingsDir() named, or null: this platform's (managedSettingsDir). */
let managedGiven = null;
/**
 * Points the readers here at another folder for the managed settings, where a caller names none: a test does, so that
 * the live readers it runs (the tower, watch, the cockpit, glance, a snapshot) read none of this machine's settings.
 * Null goes back to this platform's folder. No live reader calls it, and no flag, setting or environment variable
 * reaches it: what managed settings say stays the administrator's.
 * @param {string|null} dir
 */
export function useManagedSettingsDir(dir) { managedGiven = typeof dir === 'string' && dir ? dir : null; }
const managedDefault = (platform) => managedGiven ?? managedSettingsDir(platform);

/** The .json files of a drop-in folder, by name; none when it cannot be listed. */
export const jsonFilesIn = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.json')).map((d) => d.name).sort(); } catch { return []; }
};

/**
 * Claude Code's settings files in its order of precedence, the one in effect first (GROUND-TRUTH §5): managed settings
 * (managed-settings.json, then the drop-ins of managed-settings.d by name), then the project's local settings, the
 * project's, the user's. A session with no working folder has no project files to name.
 * @param {{env?:object, cwd?:string|null, platform?:string, managedDir?:string, list?:(dir:string)=>string[]}} [o]
 * @returns {['managed'|'local'|'project'|'user', string][]}
 */
export function settingsFiles({ env = process.env, cwd = process.cwd(), platform = process.platform, managedDir = managedDefault(platform), list = jsonFilesIn } = {}) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const dropIns = join(managedDir, 'managed-settings.d');
  const project = typeof cwd === 'string' && cwd ? [['local', path.join(cwd, '.claude', 'settings.local.json')], ['project', path.join(cwd, '.claude', 'settings.json')]] : [];
  return [
    ['managed', join(managedDir, 'managed-settings.json')],
    ...list(dropIns).filter((n) => n.endsWith('.json')).sort().map((n) => ['managed', join(dropIns, n)]),
    ...project,
    ['user', path.join(claudeRoot(env), 'settings.json')],
  ];
}

/**
 * Where a status line is set, in Claude Code's order of precedence: the one in effect first (settingsFiles). What is not
 * a file here is not seen: a --settings flag, server-managed and MDM settings.
 * @param {{env?:object, cwd?:string, platform?:string, managedDir?:string, read?:(file:string)=>any, list?:(dir:string)=>string[]}} o
 *   managedDir: the folder of the managed settings (default: this platform's, managedSettingsDir, or the one a test named:
 *   useManagedSettingsDir)
 * @returns {{file:string, scope:'managed'|'local'|'project'|'user', command:string|null, ours:boolean}[]}
 */
export function statusLineSettings({ env = process.env, cwd = process.cwd(), platform = process.platform, managedDir = managedDefault(platform), read = readSettings, list = jsonFilesIn } = {}) {
  const out = [];
  for (const [scope, file] of settingsFiles({ env, cwd, platform, managedDir, list })) {
    const s = read(file);
    const line = s && typeof s === 'object' ? s.statusLine : null;
    if (!line || typeof line !== 'object' || Array.isArray(line)) continue;
    const command = typeof line.command === 'string' ? line.command : null;
    out.push({ file, scope, command, ours: !!command && RUNS_CENTAUR.test(command) });
  }
  return out;
}

/** The value a settings document gives the key, or undefined when it does not name it (or is no object). */
const named = (doc) => (doc && typeof doc === 'object' && !Array.isArray(doc) && Object.hasOwn(doc, AUTO_CONTINUE) ? doc[AUTO_CONTINUE] : undefined);

/**
 * Whether Claude Code's settings let it wait for a usage limit in the open session and continue on its own after the
 * reset (D87). As its documents say (settings-reference.md `autoContinueAtUsageLimit`, not measured): read from managed
 * settings and the user's (and a --settings flag, which is not seen here); when none of them names it, a project or local
 * file that names it turns it off; else on. What is not plainly on reads as off — a value that is not true or false, a
 * session whose folder is not known (its project files cannot be read): a doubt promises nothing.
 * @param {{env?:object, cwd?:string|null, platform?:string, managedDir?:string, read?:(file:string)=>any, list?:(dir:string)=>string[]}} [o]
 * @returns {boolean}
 */
export function autoContinueSetting({ env = process.env, cwd = null, platform = process.platform, managedDir = managedDefault(platform), read = readSettings, list = jsonFilesIn } = {}) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const files = settingsFiles({ env, cwd, platform, managedDir, list });
  for (const scope of ['managed', 'user']) {
    for (const [s, file] of files) {
      if (s !== scope) continue;
      const v = named(read(file));
      if (v !== undefined) return v === true;
    }
  }
  return !files.some(([s, file]) => (s === 'local' || s === 'project') && named(read(file)) !== undefined);
}

/**
 * autoContinueSetting() for each config root and working folder, kept for 30 seconds: a session's project files are its
 * folder's, and its user settings are those of the config folder Claude Code ran it with — the root the session was found
 * under, which another account's may be (`centaur --root`, D64) — so the answer may differ by session. A root named reads
 * the user settings there, as if CLAUDE_CONFIG_DIR were that root; the project's and the managed settings are read as
 * ever. No root named: this process's own config folder (`env`'s CLAUDE_CONFIG_DIR, else ~/.claude). The returned function
 * also tells how many answers it keeps (`size()`).
 * @param {{now?:()=>number, ttlMs?:number, env?:object, platform?:string, managedDir?:string, read?:(file:string)=>any, list?:(dir:string)=>string[]}} [o]
 * @returns {((cwd:string|null, root?:string|null) => boolean) & {size:() => number}}
 */
export function autoContinueReader({ now = Date.now, ttlMs = AUTO_CONTINUE_TTL_MS, ...o } = {}) {
  const kept = new Map();
  const of = (cwd, root = null) => {
    // NUL is in no path: the pair cannot be mistaken for another.
    const key = `${typeof root === 'string' ? root : ''}\u0000${typeof cwd === 'string' ? cwd : ''}`;
    const at = now();
    const hit = kept.get(key);
    if (hit && at - hit.at < ttlMs) return hit.value;
    const env = typeof root === 'string' && root ? { ...o.env ?? process.env, CLAUDE_CONFIG_DIR: root } : o.env;
    const value = autoContinueSetting({ ...o, env, cwd });
    kept.delete(key);
    kept.set(key, { at, value });
    while (kept.size > AUTO_CONTINUE_KEPT) kept.delete(kept.keys().next().value);
    return value;
  };
  of.size = () => kept.size;
  return of;
}
