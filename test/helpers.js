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
