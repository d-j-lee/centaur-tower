// The run the verification gauge says its state rests on: one rule for every state, the tower's (src/core/evidence.js
// restingRun), never a run that ran in another tree. The gauge reads it from the evidence it is handed — the full
// evidence in a snapshot, the lite detail's on the live page (web/js/deck.js restsOn). The browser globals deck.js
// binds to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { restsOn } = await import('../../web/js/deck.js');
const { evidenceFor, namedRun } = await import('../../src/core/evidence.js');
const { attentionFor } = await import('../../src/core/attention.js');
const { liteOf } = await import('../../src/core/flow.js');
const { setLang, t } = await import('../../web/js/i18n.js');

const edit = (s, name = 'pay') => s.tool('Edit', { file_path: `/work/shop-api/src/${name}.js`, old_string: 'a', new_string: 'b' });
const bash = (s, command, result) => s.tool('Bash', { command }, result);
const FAIL = { error: 'Exit code 1\n3 failing' };
const PASS = { text: 'ok' };
/** The gauge's run and label in a snapshot (the full evidence) and on the live page (the lite detail's). */
const gauges = (ev) => {
  const lite = liteOf({ story: { turns: [] }, evidenceDetail: ev }).evidence;
  return { snapshot: restsOn(ev), live: restsOn(lite) };
};
const said = (session, ev, code) => attentionFor(session, { state: 'your_turn', reason: 'turn_done', since: 0 }, { evidence: ev }).find((a) => a.code === code)?.text;

test('restsOn: a failing state rests on the failed run here, the one attention names — not one that failed in another tree after it', () => {
  setLang('ko');
  const s = edit(fake().prompt('고쳐줘')).tool('Bash', { command: 'npm test' }, FAIL).tool('Bash', { command: 'cd ../other && npm run lint' }, FAIL).say('끝');
  const session = load(s);
  const ev = evidenceFor(session);
  assert.equal(ev.state, 'failing');
  assert.ok(ev.runs.at(-1).elsewhere, 'the lint run is another tree\'s');
  assert.equal(ev.restsOn?.cmd, 'npm test', 'the tower names the run the state rests on');
  assert.equal(said(session, ev, 'failing'), 'npm test', 'the attention signal names the same run');
  const { snapshot, live } = gauges(ev);
  assert.deepEqual([snapshot?.run?.cmd, snapshot?.label], ['npm test', t('ev.run.failing')], 'a snapshot\'s gauge');
  assert.deepEqual(live, snapshot, 'the live page\'s gauge says what the snapshot\'s says');
});

test('restsOn: a stale state rests on the last pass here before the change — not a pass in another tree after it', () => {
  setLang('ko');
  const s = edit(edit(fake().prompt('고쳐줘')).tool('Bash', { command: 'npm test' }, PASS), 'tax').tool('Bash', { command: 'cd ../other && npm test' }, PASS).say('끝');
  const ev = evidenceFor(load(s));
  assert.equal(ev.state, 'stale');
  assert.ok(ev.runs.at(-1).elsewhere);
  assert.equal(ev.restsOn?.cmd, 'npm test');
  assert.equal(namedRun(ev, 'pass')?.cmd, 'npm test', 'by the rule every reader names a run with');
  const { snapshot, live } = gauges(ev);
  assert.deepEqual([snapshot?.run?.cmd, snapshot?.label], ['npm test', t('ev.run.stale')], 'a snapshot\'s gauge');
  assert.equal(snapshot.counted, true, 'the tower counts the later changes from that very run');
  assert.deepEqual(live, snapshot, 'the live page\'s gauge says what the snapshot\'s says, under the state\'s own words');
});

test('restsOn: beside a run in another tree, the live gauge names the run the tower and the attention signal name, under the state\'s words', () => {
  setLang('ko');
  const cases = [
    ['failing', 'npm test', (s) => bash(bash(s, 'npm test', FAIL), 'cd ../other && npm test', FAIL)],
    ['failing', 'npm test', (s) => bash(bash(s, 'npm test', FAIL), 'cd ../other && npm test', PASS)],
    // lint failed too, earlier: the test run is the latest of a failing kind, and the one attention names.
    ['failing', 'npm test', (s) => bash(bash(bash(s, 'npm run lint', FAIL), 'npm test', FAIL), 'cd ../other && npm test', FAIL)],
    ['stale', 'npm test', (s) => bash(edit(bash(bash(s, 'npm run lint', PASS), 'npm test', PASS), 'tax'), 'cd ../other && npm test', PASS)],
    ['verified', 'npm test', (s) => bash(bash(s, 'npm test', PASS), 'cd ../other && npm test', PASS)],
    ['verified', 'npm test', (s) => bash(bash(bash(s, 'npm run lint', PASS), 'npm test', PASS), 'cd ../other && npm test', FAIL)],
  ];
  for (const [state, cmd, make] of cases) {
    const session = load(make(edit(fake().prompt('고쳐줘'))).say('끝'));
    const ev = evidenceFor(session);
    const what = `${state}: ${ev.runs.map((r) => r.cmd).join(' → ')}`;
    assert.equal(ev.state, state, what);
    assert.equal(ev.restsOn?.cmd, cmd, what);
    if (state === 'failing') assert.equal(said(session, ev, 'failing'), cmd, `${what}: the attention signal`);
    const { snapshot, live } = gauges(ev);
    assert.deepEqual([snapshot?.run?.cmd, snapshot?.label, snapshot?.counted], [cmd, t(`ev.run.${state}`), true], `${what}: a snapshot's gauge`);
    assert.deepEqual(live, snapshot, `${what}: the live page's gauge`);
  }
});

/** A small deterministic generator (mulberry32): the same transcripts on every run and every machine. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
const KINDS = { test: 'npm test', lint: 'npm run lint', build: 'npm run build', typecheck: 'npx tsc --noEmit' };

test('restsOn: the live gauge says what the snapshot\'s says, in every transcript', () => {
  setLang('ko');
  const rnd = random(20261204);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  for (let n = 0; n < 600; n += 1) {
    let s = fake().prompt('고쳐줘');
    const steps = 2 + Math.floor(rnd() * 7);
    for (let i = 0; i < steps; i += 1) {
      if (rnd() < 0.3) { s = edit(s, pick(['pay', 'tax', 'cart'])); continue; }
      const cmd = `${rnd() < 0.3 ? 'cd ../other && ' : ''}${KINDS[pick(Object.keys(KINDS))]}${rnd() < 0.2 ? ' | tail -2' : ''}`;
      s = bash(s, cmd, rnd() < 0.5 ? PASS : FAIL);
    }
    const ev = evidenceFor(load(s.say('끝')));
    const what = `${ev.state}: ${ev.runs.map((r) => `${r.cmd} (${r.outcome})`).join(' → ')}`;
    const { snapshot, live } = gauges(ev);
    // The snapshot's gauge is the tower's run under the state's words; with no such run, the last check, plainly.
    if (ev.restsOn) assert.deepEqual([snapshot.run, snapshot.label], [ev.restsOn, t(`ev.run.${ev.state}`)], what);
    else assert.deepEqual(snapshot, ev.last ? { run: ev.last, label: t('ev.last'), counted: true } : null, what);
    assert.deepEqual(live, snapshot, `${what}: the live gauge names ${live?.run?.cmd} as ${live?.label}`);
  }
});

test('restsOn: every state the tower names a run for, by one rule; a state with no check names none', () => {
  setLang('ko');
  // verified: the test passed here after the change; a lint run in another tree after it decides nothing.
  const verified = evidenceFor(load(edit(fake().prompt('고쳐줘')).tool('Bash', { command: 'npm test' }, PASS).tool('Bash', { command: 'cd ../other && npm run lint' }, PASS).say('끝')));
  assert.equal(verified.state, 'verified');
  assert.equal(verified.restsOn?.cmd, 'npm test');
  assert.deepEqual([restsOn(verified)?.run?.cmd, restsOn(verified)?.label], ['npm test', t('ev.run.verified')]);
  // failing, where a later check of another kind passed: the failed kind, and the changes are not counted from it.
  const lint = evidenceFor(load(edit(fake().prompt('고쳐줘')).tool('Bash', { command: 'npm run lint' }, FAIL).tool('Bash', { command: 'npm run build' }, PASS).say('끝')));
  assert.equal(lint.state, 'failing');
  assert.equal(lint.restsOn?.cmd, 'npm run lint');
  assert.equal(restsOn(lint)?.counted, false, 'the tower counted the later changes from the build, not the lint run');
  // unclear: the run whose result is hidden, the one the recheck asks for.
  const unclear = evidenceFor(load(edit(fake().prompt('고쳐줘')).tool('Bash', { command: 'npm test | tail -2' }, PASS).say('끝')));
  assert.equal(unclear.state, 'unclear');
  assert.equal(unclear.restsOn, unclear.unclearRun);
  // none and na: no check ran after a change, or nothing changed: no run to rest on.
  assert.equal(evidenceFor(load(edit(fake().prompt('고쳐줘')).say('끝'))).restsOn, null);
  assert.equal(evidenceFor(load(fake().prompt('봐줘').tool('Bash', { command: 'npm test' }, FAIL).say('끝'))).restsOn, null);
});

test('restsOn (E2-3): the deck names the run its evidence names and keeps no rule of its own — without `restsOn` it says the last check, plainly, whatever the runs hold', () => {
  setLang('ko');
  // failing: lint failed here, a build passed after it. The tower names the lint run; the deck reads that name.
  const ev = evidenceFor(load(edit(fake().prompt('고쳐줘')).tool('Bash', { command: 'npm run lint' }, FAIL).tool('Bash', { command: 'npm run build' }, PASS).say('끝')));
  assert.equal(ev.state, 'failing');
  const lite = liteOf({ story: { turns: [] }, evidenceDetail: ev }).evidence;
  assert.equal(lite.restsOn?.cmd, 'npm run lint', 'the lite detail carries the tower\'s run');
  assert.deepEqual([restsOn(lite)?.run?.cmd, restsOn(lite)?.label], ['npm run lint', t('ev.run.failing')]);
  // Evidence that names no run, or carries no `restsOn` at all: the deck does not pick one from the runs by a rule of its own.
  const unnamed = { ...lite };
  delete unnamed.restsOn;
  for (const [what, e] of [['restsOn: null', { ...unnamed, restsOn: null }], ['no restsOn', unnamed]]) {
    assert.deepEqual(restsOn(e), { run: lite.last, label: t('ev.last'), counted: true }, `${what}: the last check, under its own plain words`);
    assert.equal(restsOn(e).run.cmd, 'npm run build', what);
    assert.equal(restsOn({ ...e, last: null }), null, `${what}, and no check: nothing named`);
  }
});
