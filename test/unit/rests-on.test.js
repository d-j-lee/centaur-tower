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
  assert.equal(live?.run?.cmd, 'npm test', 'the live page\'s gauge');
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
  assert.equal(live?.run?.cmd, 'npm test', 'the live page\'s gauge');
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
