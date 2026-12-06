// The system's browser, for the tower's --open and the cockpit's `o`: one launcher for both (WIN-1).
import { spawn } from 'node:child_process';

/**
 * Opens a link in the system's browser. The link carries a one-time ticket: it goes to the launcher's arguments and nowhere
 * else. No shell reads it: on Windows cmd.exe would take its `&` for a command, so rundll32 is handed the link instead.
 * @param {string} url @param {{platform?:string, run?:typeof spawn}} [o] run: what starts the launcher (tests)
 * @returns {boolean} whether a launcher was started (not whether a browser opened)
 */
export function openBrowser(url, { platform = process.platform, run = spawn } = {}) {
  const [cmd, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { run(cmd, args, { stdio: 'ignore', detached: true }).on?.('error', () => {}).unref?.(); return true; } catch { return false; }
}
