// What the index keeps of a transcript does not keep the transcript (D109). V8 keeps a piece cut from a longer
// string — slice, trim, split, a regex capture, `${piece}…` — as a pointer into the whole string, so a 160-character
// head kept from a megabyte tool result kept the megabyte, in every process that indexes. Measured without milliseconds
// and without exact bytes: each shape runs in a child of its own with --expose-gc, indexes one session whose 48 records
// each carry a large unique text, and reports the heap still held after two collections as a share of that text. A
// leak holds every whole text (about 1 per text a record carries); what is meant to be kept is bounded per record, a
// few percent at this size. 0.3 leaves room on both sides, and the test does not depend on how V8 lays out objects:
// were V8 to stop slicing, it would still pass; a new way of sharing would fail it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'retain-child.js');
const LIMIT = 0.3;

function held(shape) {
  const r = spawnSync(process.execPath, ['--expose-gc', CHILD, shape, tmpDir('centaur-retain-')], { encoding: 'utf8', timeout: 120_000 });
  let out = null;
  try { out = JSON.parse(r.stdout.trim().split('\n').at(-1)); } catch { /* reported below */ }
  assert.ok(out && typeof out.ratio === 'number', `${shape}: the child said ${JSON.stringify(out ?? r.stdout)} ${r.stderr ?? ''}`);
  return out.ratio;
}

const INDEXED = ['tool result', 'error result', 'long command', 'pull request command', 'long prompt', 'long reply', 'agent call', 'agent id in its result', 'grep pattern', 'web fetch'];
for (const shape of INDEXED) {
  test(`what the index keeps of a large text does not keep the text: ${shape}`, () => {
    const ratio = held(shape);
    assert.ok(ratio < LIMIT, `${shape}: the index still holds ${Math.round(ratio * 100)}% of the text it was given after GC`);
  });
}

for (const helper of ['clip', 'firstLine', 'nthLine', 'excerpt', 'headline']) {
  test(`${helper} keeps nothing of the text it cuts from`, () => {
    const ratio = held(helper);
    assert.ok(ratio < LIMIT, `${helper}: what it kept still holds ${Math.round(ratio * 100)}% of the texts it was given after GC`);
  });
}
