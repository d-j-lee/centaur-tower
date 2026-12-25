// The deck says each thing once (wave C, page density): which turn's report the deck refers to, and how its status line
// refers to it — in place of the words the session said (the turn pane says them), or after a signal the report does not
// say — by its turn, the button that opens it whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { t, setLang } from '../../web/js/i18n.js';

/** The page's modules, loaded under stubs of the browser globals they touch as they load (as l7-page.test.js does). */
async function deckModule() {
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return { ...(await import('../../web/js/rack.js')), ...(await import('../../web/js/deck.js')) };
}

/** A lite detail: its state, its last turn, what it said last, what the attention rule raised. */
function detail({ state = 'your_turn', reason = 'turn_done', last = { n: 3, state: 'done', final: { text: '스펙을 반영했습니다.' } }, said = '스펙을 반영했습니다.', attention = [], evidence = 'verified', activity = {} } = {}) {
  return { id: 'x', status: { state, reason, basis: 'observed', since: 0 }, story: { last }, attention, evidence: { state: evidence }, activity: { said, task: null, tool: null, ...activity } };
}

test('the deck refers to the last turn\'s report once that turn is done and the session is the human\'s or at rest; never while it works or waits, nor for a turn without a report', async () => {
  const { reportTurn } = await deckModule();
  assert.equal(reportTurn(detail())?.n, 3);
  assert.equal(reportTurn(detail({ state: 'idle', reason: 'reviewed' }))?.n, 3);
  assert.equal(reportTurn(detail({ state: 'working', reason: 'busy' })), null);
  assert.equal(reportTurn(detail({ state: 'needs_you', reason: 'question' })), null);
  assert.equal(reportTurn(detail({ last: { n: 3, state: 'interrupted', final: { text: 'x' } } })), null);
  assert.equal(reportTurn(detail({ last: { n: 3, state: 'done', final: null } })), null);
  assert.equal(reportTurn(detail({ last: { n: 3, state: 'done', final: { text: '' } } })), null);
  assert.equal(reportTurn({ status: { state: 'idle' } }), null);
});

test('a now-line says whether its text is what the session said last (stripNow said): the report or a failed turn\'s last words, not a command, a question or a tool', async () => {
  const { stripNow: line } = await deckModule();
  setLang('ko');
  const stripNow = (d) => { const l = line(d); return { ...l, said: l.said === true }; };
  assert.equal(stripNow(detail()).said, true, 'a report');
  assert.equal(stripNow(detail({ state: 'idle', reason: 'reviewed' })).said, true, 'a session at rest says its last words');
  const failed = detail({ reason: 'turn_failed', attention: [{ code: 'turn_failed', level: 2, text: 'API Error: 529' }] });
  assert.deepEqual([stripNow(failed).text, stripNow(failed).said], ['API Error: 529', true], 'a failed turn\'s last words');
  const failing = detail({ evidence: 'failing', attention: [{ code: 'failing', level: 2, text: 'npm test' }] });
  assert.deepEqual([stripNow(failing).text, stripNow(failing).said], ['npm test', false], 'a failing check is a command');
  // The other signals a finished turn's line tells say what the session did not write: a failing check's command, a stop by
  // a usage limit, a context nearly full.
  const checkFailed = detail({ evidence: 'na', attention: [{ code: 'check_failed', level: 2, text: 'npm test' }] });
  assert.deepEqual([stripNow(checkFailed).text, stripNow(checkFailed).said], ['npm test', false], 'a check failed with nothing changed: its command');
  const limited = detail({ reason: 'rate_limited', attention: [{ code: 'rate_limited', level: 2, until: null }] });
  assert.equal(stripNow(limited).said, false, 'a stop by a usage limit');
  const full = detail({ attention: [{ code: 'context_high', level: 2, n: 92 }] });
  assert.equal(stripNow(full).said, false, 'a context nearly full');
  const asks = detail({ state: 'needs_you', reason: 'question', attention: [{ code: 'question', level: 3, text: '어느 쪽으로 할까요?' }] });
  assert.equal(stripNow(asks).said, false, 'a question waiting on the human');
  const tool = detail({ state: 'working', reason: 'busy', activity: { tool: { cls: 'run', name: 'Bash', label: 'npm test' } } });
  assert.equal(stripNow(tool).said, false, 'a tool at work');
  // At work and refused again and again: the signal takes the tool's place, its text a command line, as a failing call's does.
  for (const code of ['error_loop', 'blocked_loop']) {
    const loop = detail({ state: 'working', reason: 'busy', activity: { tool: { cls: 'run', name: 'Bash', label: 'npm test' } }, attention: [{ code, level: 2, n: 3, text: 'git push' }] });
    const { tag, text, alarm, command, said } = stripNow(loop);
    assert.deepEqual({ tag, text, alarm, command, said }, { tag: t(`sig.${code}`, { n: 3 }), text: 'git push', alarm: true, command: true, said: false }, code);
  }
});

test('a signal\'s command is shown as it runs wherever the signal is told: the briefing\'s row asks isCommand', async () => {
  const { isCommand } = await deckModule();
  const row = detail({ state: 'working', reason: 'busy' });
  for (const code of ['failing', 'check_failed', 'unclear', 'error_loop', 'blocked_loop']) assert.equal(isCommand(row, { code, level: 2, text: 'git push' }), true, code);
  for (const code of ['turn_failed', 'rate_limited', 'context_high']) assert.equal(isCommand(row, { code, level: 2, text: 'x' }), false, code);
});

test('the deck\'s status line refers to the report of a finished turn — by its turn, and as a report — in place of the words it said, or after the signal it tells; a session at work and a turn without a report get no reference', async () => {
  const { statusRef, stripNow } = await deckModule();
  setLang('ko');
  const ref = (d) => statusRef(d, stripNow(d));
  // What the report does not say stays on the line, and the report's turn follows it (beside): a failing check's command,
  // a check failed with nothing changed, a stop by a usage limit, a context nearly full. The turn is still the one control
  // that opens the report whole.
  const beside = { turn: 3, named: false, beside: true };
  assert.deepEqual(ref(detail({ evidence: 'failing', attention: [{ code: 'failing', level: 2, text: 'npm test' }] })), beside, 'failing checks');
  assert.deepEqual(ref(detail({ evidence: 'na', attention: [{ code: 'check_failed', level: 2, text: 'npm test' }] })), beside, 'a check failed with nothing changed');
  assert.deepEqual(ref(detail({ reason: 'rate_limited', attention: [{ code: 'rate_limited', level: 2, until: null }] })), beside, 'a stop by a usage limit');
  assert.deepEqual(ref(detail({ attention: [{ code: 'context_high', level: 2, n: 92 }] })), beside, 'a context nearly full');
  // Where the line's text is what the session said last, the turn takes its place (the turn pane says those words).
  // named: the line's tag is the report's own word ("보고"), so the line goes on with the turn alone ("보고 턴 3"); any other
  // tag — a reason a session rests, a signal — is followed by the report and its turn ("오래됨 보고 턴 3"), so the line
  // still says a report is what it refers to.
  assert.deepEqual(ref(detail()), { turn: 3, named: true, beside: false });
  assert.deepEqual(ref(detail({ state: 'idle', reason: 'reviewed' })), { turn: 3, named: false, beside: false });
  assert.deepEqual(ref(detail({ state: 'idle', reason: 'parked' })), { turn: 3, named: false, beside: false });
  // A failed turn whose last words are its report, which the turn pane says: the same words, not twice.
  assert.deepEqual(ref(detail({ reason: 'turn_failed', attention: [{ code: 'turn_failed', level: 2, text: 'API Error: 529' }] })), { turn: 3, named: false, beside: false });
  // No finished turn with a report: no reference, the line says its own text alone.
  assert.equal(ref(detail({ state: 'working', reason: 'busy' })), null, 'a session at work');
  assert.equal(ref(detail({ state: 'needs_you', reason: 'question', attention: [{ code: 'question', level: 3, text: '어느 쪽으로 할까요?' }] })), null, 'a session waiting on the human');
  assert.equal(ref(detail({ state: 'idle', reason: 'interrupted', last: { n: 3, state: 'interrupted', final: { text: 'x' } } })), null, 'a turn left open');
  assert.equal(ref(detail({ reason: 'interrupted', last: { n: 3, state: 'interrupted', final: null } })), null, 'a turn the human cut');
  assert.equal(ref(detail({ last: { n: 3, state: 'done', final: null } })), null, 'a finished turn without a report');
  assert.equal(ref(detail({ evidence: 'failing', last: { n: 3, state: 'done', final: null }, attention: [{ code: 'failing', level: 2, text: 'npm test' }] })), null, 'a signal after a turn without a report');
});
