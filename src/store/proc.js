// Stopping a child Centaur started, with whatever it started in turn.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** How long taskkill may take: a stop blocks the process that asks for it (the status line, the tower's loop). */
export const TASKKILL_TIMEOUT_MS = 5000;

/** A variable of a Windows environment, whatever its case (Windows does not care; a plain object does). */
const winEnv = (env, name) => {
  const key = Object.keys(env ?? {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
};
const isFileOnDisk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** Whether the child's exit was seen: Node sets one of these as it learns of it, before 'exit' is emitted. */
const exited = (child) => (child.exitCode !== null && child.exitCode !== undefined) || (child.signalCode !== null && child.signalCode !== undefined);

/**
 * Where taskkill is: under the Windows directory, not wherever PATH happens to point. A PATH without System32 (a test
 * that puts a fake first, a user's odd shell) left a stop doing nothing, and the child it should have ended running.
 * The first of SystemRoot, windir and C:\Windows whose System32 holds it (a variable set wrong, or left unexpanded,
 * does not end the search); null when none does.
 * @param {object} [env] @param {(p:string)=>boolean} [exists]
 * @returns {string|null}
 */
export function taskkillPath(env = process.env, exists = isFileOnDisk) {
  for (const root of [winEnv(env, 'SystemRoot'), winEnv(env, 'windir'), 'C:\\Windows']) {
    if (!root) continue;
    const file = path.win32.join(root, 'System32', 'taskkill.exe');
    if (exists(file)) return file;
  }
  return null;
}

/**
 * Stops `child` and everything under it. Windows: `taskkill /T /F`, the tree at once (child.kill() there ends the
 * child alone, and a shell's children live on holding the pipes they were given), within TASKKILL_TIMEOUT_MS; when
 * taskkill is nowhere, cannot be run or runs out of time, the child alone is ended. A child whose exit was already
 * seen is left alone there: Windows may have given its pid to another process, which taskkill would end with all under
 * it. Elsewhere: the signal goes to the process group the child leads, so it must have been started with
 * `detached: true`; with no such group, the child itself. The group is signalled even after the child exited: what it
 * started may still run in it, and no process takes a group's id while one of the group lives. Never throws: a child
 * that is already gone needs nothing.
 * @param {{pid?:number, exitCode?:number|null, signalCode?:string|null, kill?:(signal?:string)=>void}} child
 * @param {{platform?:string, hard?:boolean, env?:object, run?:Function, kill?:(pid:number, signal:string)=>void,
 *   exists?:(p:string)=>boolean, timeoutMs?:number}} [o]
 *   hard: SIGKILL rather than SIGTERM (Windows has only the one way) · exists: how taskkill is looked for (tests)
 */
export function stopTree(child, { platform = process.platform, hard = false, env = process.env, run = spawnSync, kill = process.kill, exists = isFileOnDisk, timeoutMs = TASKKILL_TIMEOUT_MS } = {}) {
  if (!child?.pid) return;
  if (platform === 'win32') {
    if (exited(child)) return;
    const file = taskkillPath(env, exists);
    let ran = null;
    if (file) { try { ran = run(file, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: timeoutMs }); } catch (e) { ran = { error: e }; } }
    if (!file || ran?.error) { try { child.kill?.(); } catch { /* already gone */ } }
    return;
  }
  const signal = hard ? 'SIGKILL' : 'SIGTERM';
  try { kill(-child.pid, signal); } catch { try { child.kill?.(signal); } catch { /* already gone */ } }
}
