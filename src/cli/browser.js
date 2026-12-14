// The system's browser, for the tower's --open and the cockpit's `o` — and the system's link handler, for the cockpit's
// `t` (a claude-cli:// deep link, D89): one launcher for all of them.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** A variable of a Windows environment, whatever its case (Windows does not care; a plain object does). */
const winEnv = (env, name) => {
  const key = Object.keys(env ?? {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
};
const isFileOnDisk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * Where rundll32 is: under the Windows directory, never wherever PATH happens to point (D53: a program the tower starts
 * on Windows is found in the system's own place, as taskkill is in src/store/proc.js). The first of SystemRoot, windir
 * and C:\Windows whose System32 holds it; null when none does.
 * @param {object} [env] @param {(p:string)=>boolean} [exists] @returns {string|null}
 */
export function rundllPath(env = process.env, exists = isFileOnDisk) {
  for (const root of [winEnv(env, 'SystemRoot'), winEnv(env, 'windir'), 'C:\\Windows']) {
    if (!root) continue;
    const file = path.win32.join(root, 'System32', 'rundll32.exe');
    if (exists(file)) return file;
  }
  return null;
}

/**
 * Opens a link in the system's browser, or with the system's handler for its scheme. The link may carry a one-time
 * ticket: it goes to the launcher's arguments and nowhere else. No shell reads it: on Windows cmd.exe would take its `&`
 * for a command, so rundll32 — from System32, not from PATH (D53) — is handed the link instead.
 * @param {string} url @param {{platform?:string, run?:typeof spawn, env?:object, exists?:(p:string)=>boolean}} [o] run: what
 *   starts the launcher (tests) · env, exists: where rundll32 is looked for (tests)
 * @returns {boolean} whether a launcher was started (not whether a browser opened)
 */
export function openBrowser(url, { platform = process.platform, run = spawn, env = process.env, exists = isFileOnDisk } = {}) {
  let launcher;
  if (platform === 'win32') {
    const rundll = rundllPath(env, exists);
    if (!rundll) return false;
    launcher = [rundll, ['url.dll,FileProtocolHandler', url]];
  } else launcher = platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const [cmd, args] = launcher;
  try { run(cmd, args, { stdio: 'ignore', detached: true }).on?.('error', () => {}).unref?.(); return true; } catch { return false; }
}
