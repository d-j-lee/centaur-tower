// `centaur doctor --integrations`: where Centaur can show itself on this machine — the status line under Claude Code's
// prompt, the Windows Terminal tab ring and colours, the glance file the tower writes — and what is in the way. It
// reports and changes nothing: no setting is written, and what it finds never changes doctor's exit code.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOwnFile, decodeText, State } from '../store/state.js';
import { claudeRoot } from '../store/paths.js';
import { readGlance } from '../store/glance.js';
import { safe } from './term.js';
import { ringApplies } from '../hooks/signals.js';
import { quoteFor } from './statusline.js';

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const isFileOnDisk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** A value from the environment as it may be printed: one line, marked controls, at most 80 characters. */
const shown = (v) => { const s = safe(String(v)); return s.length > 80 ? `${s.slice(0, 79)}…` : s; };
const RUNS_CENTAUR = /centaur(?:\.js)?['"]?\s+statusline\b/;
/** The folder Centaur is installed in: web/dj/terminal/ holds dj's Windows Terminal fragment (scripts/dj-sync.js). */
const PACKAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Where Windows Terminal reads the fragment of dj's four schemes, under %LOCALAPPDATA% (dj-assets dist/terminal/README.md). */
const FRAGMENT_DIR = ['Microsoft', 'Windows Terminal', 'Fragments', 'dj-assets'];
/** A detail's further lines, under its first as doctor prints a check (the mark, the name padded to 18, a space each). */
const UNDER = ' '.repeat(26);
/** A variable of a Windows environment, whatever the case of its name (LOCALAPPDATA, LocalAppData). */
const winEnv = (env, name) => { const key = Object.keys(env ?? {}).find((k) => k.toUpperCase() === name); return key === undefined ? '' : String(env[key] ?? ''); };

/**
 * The terminal's colours (D99, D78: the tower's terminal colours are the terminal's own scheme): whether Windows Terminal
 * has dj's schemes — the fragment Centaur carries (web/dj/terminal/dj-assets.json) copied under %LOCALAPPDATA% — and, when
 * not, the two PowerShell lines that copy it. Nothing is written: choosing a scheme is the human's. Only on Windows; from
 * WSL (WT_SESSION on another platform) the fragments are Windows', so it says to look from there.
 * @returns {{check:{level:'ok'|'info', name:string, detail:string}|null, wtSchemes:boolean|null}}
 */
function terminalColours({ env, platform, wt, isFile, packageDir }) {
  const name = 'Terminal colours';
  const choose = 'choose "dj 모시 어둠" (or another dj scheme) in a profile\'s Appearance → Color scheme';
  if (platform !== 'win32') {
    if (!wt) return { check: null, wtSchemes: null };
    return { check: { level: 'info', name, detail: `Windows Terminal from WSL: whether dj's schemes are installed is for Windows to tell — run centaur doctor --integrations in Windows` }, wtSchemes: null };
  }
  const local = winEnv(env, 'LOCALAPPDATA');
  if (!local) return { check: { level: 'info', name, detail: 'LOCALAPPDATA is not set: where Windows Terminal reads its fragments is not known' }, wtSchemes: null };
  const w = path.win32;
  if (isFile(w.join(local, ...FRAGMENT_DIR, 'dj-assets.json'))) return { check: { level: 'ok', name, detail: `dj schemes are installed (Fragments\\dj-assets) — ${choose}` }, wtSchemes: true };
  const source = w.join(packageDir, 'web', 'dj', 'terminal', 'dj-assets.json');
  const follow = 'the tower\'s terminal colours follow the terminal\'s scheme (D78)';
  if (!isFile(source)) return { check: { level: 'info', name, detail: `${follow}; dj's schemes are not in this install (web\\dj\\terminal\\dj-assets.json)` }, wtSchemes: false };
  const shownSource = safe(source);
  const target = `"$env:LOCALAPPDATA\\${FRAGMENT_DIR.join('\\')}"`;
  const quoted = quoteFor('pwsh', source);
  // -LiteralPath: Copy-Item's -Path reads [ ] in the source as wildcards, and a folder named so would copy nothing.
  const lines = quoted ? [`New-Item -ItemType Directory -Force ${target} | Out-Null`, `Copy-Item -LiteralPath ${quoted} -Destination ${target}`] : [];
  const detail = `${follow}. dj's four schemes come with Centaur: copy ${shownSource} to %LOCALAPPDATA%\\${FRAGMENT_DIR.join('\\')}\\ and ${choose}${lines.length ? ' — in PowerShell:' : ''}`;
  return { check: { level: 'info', name, detail: [detail, ...lines.map((l) => `${UNDER}${l}`)].join('\n') }, wtSchemes: false };
}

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
 *   read?:(file:string)=>any, isFile?:(p:string)=>boolean, isAlive?:(pid:number)=>boolean, packageDir?:string}} o
 *   isFile: how a file is looked for (the claude command, the Windows Terminal fragment); packageDir: where Centaur is installed
 * @returns {{checks:{level:'ok'|'warn'|'info', name:string, detail:string}[], facts:object}}
 */
export function integrations({ env = process.env, platform = process.platform, node = process.versions.node, cwd = process.cwd(), home, now = Date.now(), read, isFile, isAlive = pidAlive, packageDir = PACKAGE_DIR }) {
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
  const colours = terminalColours({ env, platform, wt, isFile: isFile ?? isFileOnDisk, packageDir });
  const facts = {
    platform, node, wtSession: wt, termProgram, remote,
    statusLine: settings.map((s, i) => ({ scope: s.scope, file: s.file, ours: s.ours, inEffect: i === 0 })),
    claude, glance: glanceState, glanceAgeMs: glance ? glance.age : null, tower: !!tower, progress,
    ring: ring.on, ringWhy: ring.why,
    // Whether Windows Terminal has dj's schemes (the fragment under %LOCALAPPDATA%); null where that is not for here to tell.
    wtSchemes: colours.wtSchemes,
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
  if (colours.check) add(colours.check.level, colours.check.name, colours.check.detail);
  return { checks, facts };
}
