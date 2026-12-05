// Real processes a test starts, and what it may do about them afterwards.
import fs from 'node:fs';
import { procStartOf } from '../src/store/index.js';

/** Whether a process runs. One that ended and is not reaped yet (a zombie, on Linux) does not. */
export function running(pid) {
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)[0] !== 'Z'; } catch { return true; }
}

/** The pid a process wrote to `file`, or null while there is none (not yet, or cut short: never 0, which means every process of the group). */
export function pidIn(file) {
  try { const s = fs.readFileSync(file, 'utf8').trim(); return /^\d{1,10}$/.test(s) && Number(s) > 0 ? Number(s) : null; } catch { return null; }
}

/**
 * The processes a test started that must not outlive it. When the test ends, each it saw (`saw`, or a pid file it
 * named with `file`) and has not seen end (`ended`) is killed — only those: a pid seen gone may be another process's
 * by then. On Linux the start time it had when it was seen must still be its own.
 * @param {import('node:test').TestContext} t
 */
export function leftovers(t) {
  const seen = new Map();
  const files = [];
  const gone = new Set();
  t.after(() => {
    for (const f of files) { const pid = pidIn(f); if (pid && !gone.has(pid) && !seen.has(pid)) seen.set(pid, procStartOf(pid)); }
    for (const [pid, start] of seen) if (running(pid) && procStartOf(pid) === start) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone after all */ } }
  });
  return {
    saw(pid) { if (!gone.has(pid)) seen.set(pid, procStartOf(pid)); },
    file(f) { files.push(f); },
    ended(pid) { seen.delete(pid); gone.add(pid); },
  };
}
