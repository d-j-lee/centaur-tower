// `centaur doctor --integrations`: where Centaur can show itself on this machine — the status line under Claude Code's
// prompt, the Windows Terminal tab ring, the glance file the tower writes — and what is in the way. It reports and
// changes nothing: no setting is written, and what it finds never changes doctor's exit code.
import fs from 'node:fs';
import path from 'node:path';
import { readOwnFile, decodeText, State } from '../store/state.js';
import { claudeRoot } from '../store/paths.js';
import { readGlance } from '../store/glance.js';
import { safe } from './term.js';
import { ringApplies } from '../hooks/signals.js';

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const isFileOnDisk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** A value from the environment as it may be printed: one line, marked controls, at most 80 characters. */
const shown = (v) => { const s = safe(String(v)); return s.length > 80 ? `${s.slice(0, 79)}…` : s; };
const RUNS_CENTAUR = /centaur(?:\.js)?['"]?\s+statusline\b/;

/** A settings file's JSON, or null: a regular file only (a FIFO planted there is refused, never waited on). */
function readSettings(file) {
  try { const bytes = readOwnFile(file, { follow: true }); return bytes === null ? null : JSON.parse(decodeText(bytes)); } catch { return null; }
}

/** The folder an administrator's managed settings files sit in, on each platform (GROUND-TRUTH §5). */
function managedSettingsDir(platform) {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return '/etc/claude-code';
}

/** The .json files of a drop-in folder, by name; none when it cannot be listed. */
const jsonFilesIn = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.json')).map((d) => d.name).sort(); } catch { return []; }
};

/**
 * Where a status line is set, in Claude Code's order of precedence: the one in effect first (GROUND-TRUTH §5). Managed
 * settings (managed-settings.json, then the drop-ins of managed-settings.d by name), then the project's local settings,
 * the project's, the user's. What is not a file here is not seen: a --settings flag, server-managed and MDM settings.
 * @param {{env?:object, cwd?:string, platform?:string, managedDir?:string, read?:(file:string)=>any, list?:(dir:string)=>string[]}} o
 *   managedDir: the folder of the managed settings (default: this platform's, managedSettingsDir)
 * @returns {{file:string, scope:'managed'|'local'|'project'|'user', command:string|null, ours:boolean}[]}
 */
export function statusLineSettings({ env = process.env, cwd = process.cwd(), platform = process.platform, managedDir = managedSettingsDir(platform), read = readSettings, list = jsonFilesIn } = {}) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const dropIns = join(managedDir, 'managed-settings.d');
  const files = [
    ['managed', join(managedDir, 'managed-settings.json')],
    ...list(dropIns).filter((n) => n.endsWith('.json')).sort().map((n) => ['managed', join(dropIns, n)]),
    ['local', path.join(cwd, '.claude', 'settings.local.json')],
    ['project', path.join(cwd, '.claude', 'settings.json')],
    ['user', path.join(claudeRoot(env), 'settings.json')],
  ];
  const out = [];
  for (const [scope, file] of files) {
    const s = read(file);
    const line = s && typeof s === 'object' ? s.statusLine : null;
    if (!line || typeof line !== 'object' || Array.isArray(line)) continue;
    const command = typeof line.command === 'string' ? line.command : null;
    out.push({ file, scope, command, ours: !!command && RUNS_CENTAUR.test(command) });
  }
  return out;
}

/** The `claude` command on the PATH (on Windows also claude.exe, .cmd, .ps1), or null. */
export function findClaude({ env = process.env, platform = process.platform, isFile = isFileOnDisk } = {}) {
  const names = platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude.ps1', 'claude'] : ['claude'];
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of String(env.PATH ?? env.Path ?? '').split(sep).filter(Boolean)) {
    for (const n of names) {
      const p = platform === 'win32' ? `${dir.replace(/[\\/]+$/, '')}\\${n}` : path.posix.join(dir, n);
      if (isFile(p)) return p;
    }
  }
  return null;
}

/**
 * What this machine offers Centaur's surfaces, from the given environment and files.
 * @param {{env?:object, platform?:string, node?:string, cwd?:string, home:string, now?:number,
 *   read?:(file:string)=>any, isFile?:(p:string)=>boolean, isAlive?:(pid:number)=>boolean}} o
 * @returns {{checks:{level:'ok'|'warn'|'info', name:string, detail:string}[], facts:object}}
 */
export function integrations({ env = process.env, platform = process.platform, node = process.versions.node, cwd = process.cwd(), home, now = Date.now(), read, isFile, isAlive = pidAlive }) {
  const checks = [];
  const add = (level, name, detail) => checks.push({ level, name, detail });
  const wt = typeof env.WT_SESSION === 'string' && env.WT_SESSION !== '';
  const remote = typeof env.CLAUDE_CODE_REMOTE === 'string' && env.CLAUDE_CODE_REMOTE !== '' && env.CLAUDE_CODE_REMOTE !== 'false';
  const termProgram = typeof env.TERM_PROGRAM === 'string' && env.TERM_PROGRAM ? shown(env.TERM_PROGRAM) : null;
  const settings = statusLineSettings({ env, cwd, platform, ...(read ? { read, list: () => [] } : {}) });
  const claude = findClaude({ env, platform, ...(isFile ? { isFile } : {}) });
  const state = new State(home, () => now);
  let policy = null;
  try { policy = state.config(); } catch { /* the default */ }
  const progress = policy?.terminal?.progress === 'off' ? 'off' : 'auto';
  const ring = ringApplies(env, policy);
  const glance = readGlance(home, { now, isAlive });
  const tower = state.towerAlive(now);
  const glanceState = glance ? (glance.stale ? 'stale' : 'fresh') : 'absent';
  const facts = {
    platform, node, wtSession: wt, termProgram, remote,
    statusLine: settings.map((s, i) => ({ scope: s.scope, file: s.file, ours: s.ours, inEffect: i === 0 })),
    claude, glance: glanceState, glanceAgeMs: glance ? glance.age : null, tower: !!tower, progress,
    ring: ring.on, ringWhy: ring.why,
  };

  add('info', 'Platform', `${platform}, Node.js ${node}`);
  add('info', 'Terminal', [wt ? 'Windows Terminal (WT_SESSION set)' : 'not Windows Terminal (no WT_SESSION)', termProgram ? `TERM_PROGRAM=${termProgram}` : 'no TERM_PROGRAM'].join(' · '));
  if (remote) add('info', 'Remote session', 'CLAUDE_CODE_REMOTE is set: there is no terminal of yours here to ring. Run the tower in this container if a browser can reach it; where it cannot (a claude.ai cloud session), use the glance and snapshot skills');
  const [inEffect] = settings;
  const ours = settings.find((s) => s.ours);
  const where = (s) => `${s.scope} settings (${s.file})`;
  if (inEffect?.ours) add('ok', 'Status line', `${where(inEffect)} run centaur statusline — the status line in effect`);
  else if (inEffect && ours) add('warn', 'Status line', `${where(inEffect)} set the status line in effect, over centaur's in ${where(ours)} — \`centaur statusline --setup\` shows how to keep both (--then)`);
  else if (inEffect) add('warn', 'Status line', `set in ${where(inEffect)} without centaur — \`centaur statusline --setup\` shows how to add it and keep yours (--then)`);
  else add('warn', 'Status line', 'not set — `centaur statusline --setup` prints the settings.json entry (nothing is written)');
  add(claude ? 'ok' : 'warn', 'claude command', claude ? shown(claude) : `not found on the PATH${platform === 'win32' ? ' (claude.exe, claude.cmd, claude.ps1)' : ''}`);
  if (glanceState === 'fresh') add('ok', 'Glance', `fresh (${Math.round(glance.age / 1000)} s old), written by the tower`);
  else if (glanceState === 'stale') add('warn', 'Glance', `stale (${Math.round(glance.age / 1000)} s old): the tower has not refreshed it — is it busy or stopped?`);
  else add(tower ? 'warn' : 'info', 'Glance', tower ? 'absent although the tower runs — glance.write may be false in the policy' : 'absent: no tower is running (the status line then says so)');
  const ringWhy = {
    off: 'off by policy (terminal.progress: "off")',
    remote: 'not here: a remote session (CLAUDE_CODE_REMOTE)',
    not_wt: 'not here: only Windows Terminal draws it (terminal.progress: "auto")',
    on: 'on: hooks ring this tab (busy, needs you, clear)',
  }[ring.why];
  add(ring.on ? 'ok' : 'info', 'Tab ring', ringWhy);
  return { checks, facts };
}
