// `centaur watch` (the real runWatch, real timers) written into xterm.js headless at the widths the user's panes take, on
// the demo (`--demo`) and on a session made here whose allowed push ends as watch looks on: what the terminal keeps must
// be every line watch printed, once and in order, and nothing else — no piece of the live line left behind, before or
// after a narrower window — and no line may wrap, down to 40 columns.
// This reproduces the render explorer's watch matrix on every CI cell. Watch draws through tty/screen.js: the live line
// is the screen's footer with the cursor resting on an empty row under it, so a terminal that rewraps the cursor's row
// on a resize has nothing of it to leave behind (F4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWatch } from '../../src/cli/watch.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { fake, tmpDir } from '../helpers.js';
import { FakeTTY, linesOf, compareHistory, wrapsOf } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const plain = (line) => (Array.isArray(line) ? line.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(line ?? ''));

/**
 * Runs watch on the demo — or on what `watch` names — for `ms` against a terminal of a model, resizing it at the given
 * moments. `act(printed)` is something that happens to the session once watch has shown it: `ms` begins when it is done.
 */
async function capture({ cols, rows = 30, model = 'vscode', ms = 2600, resizes = [], all = false, watch = { demo: true }, act = null }) {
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
  await runWatch({ ...watch, all, out: tty, lang: 'ko', color: true, screen, onStop: (s) => { stop = s; } });
  if (act) { await sleep(900); await act(printed); }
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

/**
 * A session whose one call the human allowed at the tower, still open when watch starts (`watch`), and its result, written
 * while watch looks on (`act`: done when watch has told of it, or has had ten seconds to).
 */
function allowedPush() {
  const command = 'git push --force origin main';
  const f = fake({ start: Date.now() - 5 * 60_000 }).prompt('강제로 올려줘').say('올립니다.');
  f.pending('Bash', { command });
  const [root, home] = [tmpDir('watch-render-'), tmpDir('watch-render-home-')];
  writeTree(root, [f]);
  new State(home).appendLog('approvals', { id: 'ap-push', sessionId: f.id, tool: 'Bash', command, segment: command, rule: 'force-push', why: '', cwd: f.cwd, toolUseId: f.openedLast,
    requestedAt: f.clock + 1000, deadline: f.clock + 600_000, decision: 'allow', decidedAt: f.clock + 3000, decidedBy: 'page' });
  return {
    watch: { root: [root], home, session: f.id },
    async act(printed) {
      f.tick(5000).result({ text: ' + 4be1c07...9d20f6a main -> main (forced update)' });
      writeTree(root, [f]);
      for (const until = Date.now() + 10_000; Date.now() < until && !printed.some(CAME);) await sleep(50);
    },
  };
}
/** The line of how the call ended, in the place of a time (it has none of its own). */
const CAME = (line) => /^ +↳ /.test(line);
/** It at each width: never cut inside the parentheses, where "(오류 기록…" would read as an error recorded. */
const SAID = {
  80: '        ↳ 허용한 호출이 끝남(오류 기록 없음) · 걸린 규칙 force-push',
  60: '        ↳ 허용한 호출이 끝남(오류 기록 없음) · 걸린 규칙 f…',
  40: '        ↳ 허용한 호출이 끝남…',
};
const PUSHES = [['vscode', 80], ['vscode', 60], ['vscode', 40], ['wt', 60]];

test.before(() => {
  for (const [key, opts] of Object.entries(CONFIGS)) run(key, opts);
  for (const [model, cols] of PUSHES) run(`push ${model} ${cols}`, { cols, model, ...allowedPush() });
});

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

for (const [model, cols] of PUSHES) {
  test(`watch, ${model} ${cols}: how an allowed call ended is one line that stays one line`, async () => {
    const r = await runs.get(`push ${model} ${cols}`);
    assert.equal(r.printed.filter(CAME).length, 1, r.printed.join('\n'));
    const kept = r.history.filter(CAME);
    assert.equal(kept.length, 1, r.history.join('\n'));
    assert.equal(kept[0], SAID[cols], 'cut at the window\'s edge, not wrapped');
    assert.deepEqual(compareHistory(r.history, r.printed), []);
    assert.equal(r.wraps, 0);
  });
}
