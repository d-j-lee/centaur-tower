// Stopping a child Centaur started, with whatever it started in turn.
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** A variable of a Windows environment, whatever its case (Windows does not care; a plain object does). */
const winEnv = (env, name) => {
  const key = Object.keys(env ?? {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
};

/**
 * Where taskkill is: under the Windows directory, not wherever PATH happens to point. A PATH without System32 (a test
 * that puts a fake first, a user's odd shell) left a stop doing nothing, and the child it should have ended running.
 */
export function taskkillPath(env = process.env) {
  const root = winEnv(env, 'SystemRoot') || winEnv(env, 'windir') || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'taskkill.exe');
}

/**
 * Stops `child` and everything under it. Windows: `taskkill /T /F`, the tree at once (child.kill() there ends the
 * child alone, and a shell's children live on holding the pipes they were given); if taskkill cannot be run at all,
 * the child alone is ended. Elsewhere: the signal goes to the process group the child leads, so it must have been
 * started with `detached: true`; with no such group, the child itself. Never throws: a child that is already gone
 * needs nothing.
 * @param {{pid?:number, kill?:(signal?:string)=>void}} child
 * @param {{platform?:string, hard?:boolean, env?:object, run?:Function, kill?:(pid:number, signal:string)=>void}} [o]
 *   hard: SIGKILL rather than SIGTERM (Windows has only the one way)
 */
export function stopTree(child, { platform = process.platform, hard = false, env = process.env, run = spawnSync, kill = process.kill } = {}) {
  if (!child?.pid) return;
  if (platform === 'win32') {
    let ran = null;
    try { ran = run(taskkillPath(env), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) { ran = { error: e }; }
    if (ran?.error) { try { child.kill?.(); } catch { /* already gone */ } }
    return;
  }
  const signal = hard ? 'SIGKILL' : 'SIGTERM';
  try { kill(-child.pid, signal); } catch { try { child.kill?.(signal); } catch { /* already gone */ } }
}
