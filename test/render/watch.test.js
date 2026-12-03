// `centaur watch --demo` (the real runWatch, real timers) written into xterm.js headless at the widths the user's
// panes take: what a terminal shows must be what an infinitely wide one would (no stale fragment, no lost line),
// and at 60 columns and more no line may wrap. This reproduces the render explorer's watch matrix on every CI
// cell. Two failures it found belong to other packages and are marked so, not hidden: lines printed without a
// width (F3) wrap at 40 columns until feed v2 cuts every line; a narrower window leaves the live line's head
// behind in a terminal that rewraps the cursor's row (F4) until watch moves onto the screen of tty/screen.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWatch } from '../../src/cli/watch.js';
import { FakeTTY, linesOf, idealOf, wrapsOf } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Runs watch on the demo for `ms` against a terminal of a model, resizing it at the given moments. */
async function capture({ cols, rows = 30, model = 'vscode', ms = 2600, resizes = [], all = false }) {
  const tty = new FakeTTY({ cols, rows, model, convertEol: true });
  let stop = null;
  const timers = resizes.map((r) => setTimeout(() => { tty.resize(r.cols, rows); }, r.at));
  await runWatch({ demo: true, all, out: tty, lang: 'ko', color: true, onStop: (s) => { stop = s; } });
  await sleep(ms);
  timers.forEach(clearTimeout);
  await stop?.();
  await tty.settled();
  const stream = tty.chunks.map((c) => c.data).join('');
  const result = { tty, ideal: idealOf(stream), lines: linesOf(tty.term), wraps: wrapsOf(tty.term) };
  tty.dispose();
  return result;
}

const runs = new Map();
/** One capture per configuration, all started at once (each takes a few seconds of real time). */
function run(key, opts) {
  if (!runs.has(key)) runs.set(key, capture(opts));
  return runs.get(key);
}
const CONFIGS = {
  'vscode 120': { cols: 120 }, 'vscode 80': { cols: 80 }, 'vscode 60': { cols: 60 }, 'vscode 40': { cols: 40 },
  'wt 120': { cols: 120, model: 'wt' }, 'wt 80': { cols: 80, model: 'wt' }, 'wt 60': { cols: 60, model: 'wt' },
  'vscode 120 --all': { cols: 120, all: true }, 'vscode 80 --all': { cols: 80, all: true },
  'vscode 120→60': { cols: 120, resizes: [{ at: 1200, cols: 60 }] },
  'wt 120→60': { cols: 120, model: 'wt', resizes: [{ at: 1200, cols: 60 }] },
};
test.before(() => { for (const [key, opts] of Object.entries(CONFIGS)) run(key, opts); });

for (const key of ['vscode 120', 'vscode 80', 'vscode 60', 'wt 120', 'wt 80', 'wt 60', 'vscode 120 --all', 'vscode 80 --all']) {
  test(`watch --demo, ${key}: the screen shows what was written, nothing wraps`, async () => {
    const r = await run(key, CONFIGS[key]);
    assert.ok(r.ideal.length > 5, 'the demo printed something');
    assert.deepEqual(r.lines, r.ideal);
    assert.equal(r.wraps, 0);
  });
}

test('watch --demo, vscode 40: the screen shows what was written', async () => {
  const r = await run('vscode 40', CONFIGS['vscode 40']);
  assert.deepEqual(r.lines, r.ideal);
});
test('watch --demo, vscode 40: nothing wraps', { todo: 'F3: the "following" line is painted without a width (feed v2, P1, cuts every line at cols − 1)' }, async () => {
  const r = await run('vscode 40', CONFIGS['vscode 40']);
  assert.equal(r.wraps, 0);
});

test('watch --demo, vscode 120→60: the live line survives a narrower window', async () => {
  const r = await run('vscode 120→60', CONFIGS['vscode 120→60']);
  assert.deepEqual(r.lines, r.ideal);
});
test('watch --demo, a terminal that rewraps the cursor\'s row, 120→60', { todo: 'F4: the old live line\'s head stays behind until watch draws through tty/screen.js (P8)' }, async () => {
  const r = await run('wt 120→60', CONFIGS['wt 120→60']);
  assert.deepEqual(r.lines, r.ideal);
});
