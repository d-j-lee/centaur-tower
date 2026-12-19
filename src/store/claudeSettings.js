// Claude Code's settings files, read as files: where they are, in Claude Code's order of precedence, and what three of
// their keys say — the status line (`centaur doctor --integrations`, `statusline --setup`), whether Claude Code waits
// for a usage limit and continues on its own (`autoContinueAtUsageLimit`, D87), and whether it registers its deep-link
// handler (`disableDeepLinkRegistration`, with the handler itself: deepLinkHandler, D89). The reading is here, with the
// input and output; what a state then is, the core decides from what it is handed (CLAUDE.md rule 3: src/core/status.js
// reads the answer as `ctx.autoContinue`). Only files are seen: a --settings flag, server-managed and MDM settings are
// not, so what is read here is an estimate of what is in effect.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { readOwnFile, decodeText } from './state.js';
import { claudeRoot } from './paths.js';

const RUNS_CENTAUR = /centaur(?:\.js)?['"]?\s+statusline\b/;
/** Whether a status line command runs centaur's own (`centaur statusline`, `node …/centaur.js statusline`): its `ours`. */
export const runsCentaur = (command) => typeof command === 'string' && RUNS_CENTAUR.test(command);
/**
 * How often an entry re-runs its line besides Claude Code's own events, in seconds: its `refreshInterval` when that is a
 * finite number, else null (it re-runs on the events only, as Claude Code's documentation says of an entry without one).
 */
export const refreshIntervalOf = (line) => (typeof line?.refreshInterval === 'number' && Number.isFinite(line.refreshInterval) ? line.refreshInterval : null);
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
 * @returns {{file:string, scope:'managed'|'local'|'project'|'user', command:string|null, ours:boolean, refreshInterval:number|null}[]}
 *   refreshInterval: refreshIntervalOf() the entry
 */
export function statusLineSettings({ env = process.env, cwd = process.cwd(), platform = process.platform, managedDir = managedDefault(platform), read = readSettings, list = jsonFilesIn } = {}) {
  const out = [];
  for (const [scope, file] of settingsFiles({ env, cwd, platform, managedDir, list })) {
    const s = read(file);
    const line = s && typeof s === 'object' ? s.statusLine : null;
    if (!line || typeof line !== 'object' || Array.isArray(line)) continue;
    const command = typeof line.command === 'string' ? line.command : null;
    out.push({ file, scope, command, ours: runsCentaur(command), refreshInterval: refreshIntervalOf(line) });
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

// ── the deep-link handler (D89) ──────────────────────────────────────────────────────────────────────────────────────

/** Claude Code's key for not registering its `claude-cli://` handler, and the one value that turns it off (docs). */
const NO_DEEP_LINKS = 'disableDeepLinkRegistration';
/** How long reg.exe may take to say whether the handler's key is there (D53: a system program, with a bound). */
const REG_TIMEOUT_MS = 2000;
/** Where Windows keeps the handler (deep-links.md, not measured). */
const HANDLER_KEY = 'HKCU\\Software\\Classes\\claude-cli';
/** An absolute Windows directory with a drive letter, and nothing a command line could read otherwise. */
const WINDOWS_DIR = /^[A-Za-z]:\\[^"%<>|?*\u0000-\u001f]*$/;

/** A variable of a Windows environment, whatever its case (Windows does not care; a plain object does). */
const winEnv = (env, name) => {
  const key = Object.keys(env ?? {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
};

/**
 * Runs a program with no shell and no window, within `timeoutMs`: its exit status, or a refusal when it could not start,
 * ran out of time (it is ended then) or said more than a status needs.
 * @param {string} cmd @param {string[]} args @param {{timeoutMs?:number}} [o]
 * @returns {Promise<{status:number}>}
 */
export function runQuiet(cmd, args, { timeoutMs = REG_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (err) => {
        if (!err) resolve({ status: 0 });
        else if (Number.isInteger(err.code)) resolve({ status: err.code });     // it ran, and ended with that status
        else reject(err);                                                      // it did not start, or was ended
      });
    } catch (err) { reject(err); }
  });
}

/**
 * Whether Claude Code's deep-link handler is registered on this computer — the tower's, which is not always the
 * browser's (review-truth 6) — as its documents place it (deep-links.md, not measured):
 *   'disabled'    a managed or the user's settings file says `disableDeepLinkRegistration: "disable"` (the first file in
 *                 Claude Code's order that names the key decides; a project's files are not read: the key is the machine's)
 *   'registered'  Linux: $XDG_DATA_HOME/applications/claude-code-url-handler.desktop (~/.local/share when that is not an
 *                 absolute path); macOS: ~/Applications/Claude Code URL Handler.app; Windows: reg.exe, from SystemRoot's
 *                 System32 only (D53), finds HKCU\Software\Classes\claude-cli within 2 seconds
 *   'missing'     Linux and macOS: no such file. Never on Windows: reg.exe's exit status 1 is any failure of its query, a
 *                 key that is not there among them, so the status cannot say the handler is missing (design-truth §8.3)
 *   'unknown'     anything else: no SystemRoot, or one that is no absolute Windows path; reg.exe that cannot start, runs
 *                 out of time or ends with any status but 0; a platform the documents place no handler on; a reader that
 *                 fails
 * Never throws. Nothing is cached here: the caller keeps the answer as long as it likes.
 * @param {{env?:object, platform?:string, exists?:(p:string)=>boolean,
 *   run?:(cmd:string, args:string[], o:{timeoutMs:number})=>Promise<{status:number|null}>,
 *   read?:(file:string)=>any, list?:(dir:string)=>string[], managedDir?:string}} [o]
 *   exists: whether a path is there (tests) · run: how reg.exe is run (runQuiet; tests) · read, list, managedDir: as
 *   settingsFiles reads the settings
 * @returns {Promise<'registered'|'missing'|'disabled'|'unknown'>}
 */
export async function deepLinkHandler({ env = process.env, platform = process.platform, exists = fs.existsSync, run = runQuiet, read = readSettings, list = jsonFilesIn, managedDir = managedDefault(platform) } = {}) {
  try {
    for (const [scope, file] of settingsFiles({ env, cwd: null, platform, managedDir, list })) {
      if (scope !== 'managed' && scope !== 'user') continue;
      const doc = read(file);
      if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Object.hasOwn(doc, NO_DEEP_LINKS)) continue;
      if (doc[NO_DEEP_LINKS] === 'disable') return 'disabled';
      break;
    }
    if (platform === 'linux' || platform === 'darwin') {
      const home = env.HOME || os.homedir();
      const data = typeof env.XDG_DATA_HOME === 'string' && path.posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.posix.join(home, '.local', 'share');
      const handler = platform === 'darwin' ? path.posix.join(home, 'Applications', 'Claude Code URL Handler.app') : path.posix.join(data, 'applications', 'claude-code-url-handler.desktop');
      return exists(handler) ? 'registered' : 'missing';
    }
    if (platform !== 'win32') return 'unknown';
    const root = winEnv(env, 'SystemRoot');
    if (typeof root !== 'string' || !WINDOWS_DIR.test(root)) return 'unknown';
    const ran = await run(path.win32.join(root, 'System32', 'reg.exe'), ['query', HANDLER_KEY], { timeoutMs: REG_TIMEOUT_MS });
    // reg.exe ends with 1 on any error, a key that is not there among them: no status says the handler is missing.
    return ran?.status === 0 ? 'registered' : 'unknown';
  } catch { return 'unknown'; }
}
