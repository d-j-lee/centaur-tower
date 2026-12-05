// `centaur watch --demo` (the real runWatch, real timers) written into xterm.js headless at the widths the user's
// panes take: what the terminal keeps must be every line watch printed, once and in order, and nothing else — no
// piece of the live line left behind, before or after a narrower window — and no line may wrap, down to 40 columns.
// This reproduces the render explorer's watch matrix on every CI cell. Watch draws through tty/screen.js: the live line
// is the screen's footer with the cursor resting on an empty row under it, so a terminal that rewraps the cursor's row
// on a resize has nothing of it to leave behind (F4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWatch } from '../../src/cli/watch.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { FakeTTY, linesOf, compareHistory, wrapsOf } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const plain = (line) => (Array.isArray(line) ? line.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(line ?? ''));

/** Runs watch on the demo for `ms` against a terminal of a model, resizing it at the given moments. */
async function capture({ cols, rows = 30, model = 'vscode', ms = 2600, resizes = [], all = false }) {
  const tty = new FakeTTY({ cols, rows, model });
  const printed = [];
  // The real screen, watched: every line watch hands it, as text.
  const screen = (o) => {
    const s = createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 });
    const print = s.print;
    s.print = (lines) => { for (const l of lines ?? []) printed.push(plain(l)); print(lines); };
    return s;
  };
  let stop = null;
  const timers = resizes.map((r) => setTimeout(() => { tty.resize(r.cols, rows); }, r.at));
  await runWatch({ demo: true, all, out: tty, lang: 'ko', color: true, screen, onStop: (s) => { stop = s; } });
  await sleep(ms);
  timers.forEach(clearTimeout);
  await stop?.();
  await tty.settled();
  const result = { printed, history: linesOf(tty.term), wraps: wrapsOf(tty.term) };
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
  'wt 60→120→80': { cols: 60, model: 'wt', resizes: [{ at: 900, cols: 120 }, { at: 1700, cols: 80 }] },
};
test.before(() => { for (const [key, opts] of Object.entries(CONFIGS)) run(key, opts); });

for (const key of ['vscode 120', 'vscode 80', 'vscode 60', 'vscode 40', 'wt 120', 'wt 80', 'wt 60', 'vscode 120 --all', 'vscode 80 --all']) {
  test(`watch --demo, ${key}: the terminal keeps every printed line once and nothing else, nothing wraps`, async () => {
    const r = await run(key, CONFIGS[key]);
    assert.ok(r.printed.length > 5, 'the demo printed something');
    assert.deepEqual(compareHistory(r.history, r.printed), []);
    assert.equal(r.wraps, 0);
  });
}

for (const key of ['vscode 120→60', 'wt 120→60', 'wt 60→120→80']) {
  test(`watch --demo, ${key}: no piece of the live line stays behind a resize (F4)`, async () => {
    const r = await run(key, CONFIGS[key]);
    assert.ok(r.printed.length > 5, 'the demo printed something');
    assert.deepEqual(compareHistory(r.history, r.printed, { repeats: true }), []);
  });
}
