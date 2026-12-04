// Stopping a child Centaur started, with whatever it started in turn.
import { spawnSync } from 'node:child_process';

/**
 * Stops `child` and everything under it. Windows: `taskkill /T /F`, the tree at once (child.kill() there ends the
 * child alone, and a shell's children live on holding the pipes they were given). Elsewhere: the signal goes to the
 * process group the child leads, so it must have been started with `detached: true`; with no such group, the child
 * itself. Never throws: a child that is already gone needs nothing.
 * @param {{pid?:number, kill?:(signal?:string)=>void}} child
 * @param {{platform?:string, hard?:boolean, run?:Function, kill?:(pid:number, signal:string)=>void}} [o]
 *   hard: SIGKILL rather than SIGTERM (Windows has only the one way)
 */
export function stopTree(child, { platform = process.platform, hard = false, run = spawnSync, kill = process.kill } = {}) {
  if (!child?.pid) return;
  if (platform === 'win32') {
    try { run('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* already gone */ }
    return;
  }
  const signal = hard ? 'SIGKILL' : 'SIGTERM';
  try { kill(-child.pid, signal); } catch { try { child.kill?.(signal); } catch { /* already gone */ } }
}
