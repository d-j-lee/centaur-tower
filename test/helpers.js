// Shared test utilities (test-only code lives here, not in src/).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeSession } from '../src/demo/fabricate.js';
import { createSession, ingestLine } from '../src/core/session.js';

export const T0 = Date.parse('2026-11-30T09:00:00.000Z');
let seq = 0;

/** A fresh fake session with a deterministic id and clock. */
export function fake(opts = {}) {
  seq += 1;
  const id = opts.id ?? `${String(seq).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`;
  return new FakeSession({ id, cwd: '/work/shop-api', start: T0, ...opts });
}

/** Runs fabricated records through the real ingest path (JSON text in, session model out). */
export function load(fakeSession, extraLines = []) {
  const s = createSession({ id: fakeSession.id, file: 'mem.jsonl', project: 'mem', agent: fakeSession.agentId ? { agentId: fakeSession.agentId } : null });
  const lines = [...fakeSession.records.map((r) => JSON.stringify(r)), ...extraLines];
  lines.forEach((text, i) => ingestLine(s, text, i));
  return s;
}

/**
 * How the time of `run(input)` grows from a small input to a large one of the same shape — a measure of the
 * algorithm, not of the machine. An absolute limit ("under 300 ms") passes on a laptop and fails on a CI runner or an
 * older runtime for the same code. Growth does not depend on the machine: four times the input costs about 4x for
 * linear work and 16x for quadratic work.
 * @param {string} large @param {string} small the same shape built at about a quarter of the size (not a prefix:
 *   a prefix of a two-part input is a different shape)
 * @param {(input:string)=>void} run
 * @param {{ceilingMs?:number, noiseMs?:number, slack?:number, now?:()=>number}} [o] `now` is the clock in ms (a fake one
 *   in growth()'s own tests)
 * @returns {{ok:boolean, largeMs:number, smallMs:number, detail:string}} ok when the work is linear-ish and not absurdly slow
 */
export function growth(large, small, run, { ceilingMs = 5000, noiseMs = 40, slack = 3, now = () => performance.now() } = {}) {
  const time = (input) => { const t0 = now(); run(input); return now() - t0; };
  let largeMs = time(large);
  // Fast enough that a ratio would be timer noise: nothing super-linear hides in a few milliseconds at this size.
  if (largeMs < noiseMs) return { ok: true, largeMs, smallMs: 0, detail: `${Math.round(largeMs)} ms` };
  // Quadratic work costs 16x for 4x the input; `slack` leaves room below that for warm-up and collector noise.
  const limit = slack * (large.length / small.length);
  let smallMs = Infinity;
  let ok = false;
  for (const turns of [3, 6]) {   // a second, longer look before calling it slow
    // The sizes take turns, so a stretch when the machine is busy (the test files that run alongside) slows runs of
    // both, not all of one: a busy stretch over the small runs alone would hide quadratic work, and one over the large
    // runs alone would make linear work look slow. The best run of each counts: a collector pause is not an algorithm.
    for (let i = 0; i < turns; i += 1) { smallMs = Math.min(smallMs, time(small)); largeMs = Math.min(largeMs, time(large)); }
    // A small input that runs in a few milliseconds is mostly start-up cost: do not let it shrink the allowance to nothing.
    smallMs = Math.max(smallMs, noiseMs / 4);
    ok = largeMs < ceilingMs && (largeMs < noiseMs || largeMs <= limit * smallMs);
    if (ok) break;
  }
  return { ok, largeMs, smallMs, detail: `${Math.round(largeMs)} ms for ${large.length} characters against ${Math.round(smallMs)} ms for ${small.length} (limit ${limit.toFixed(1)}x, ceiling ${ceilingMs} ms)` };
}

const made = [];
// A test run must not leave hundreds of directories in the temp folder: whatever tmpDir() made goes when the process does.
process.on('exit', () => {
  for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); } catch { /* still held open somewhere (Windows): leave it */ } }
});

export function tmpDir(prefix = 'centaur-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
