// The deck's first screen says each thing once (wave C, page density): which turn's report the card beside the north
// star shows, and where the status line then refers to it instead of saying its words again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang } from '../../web/js/i18n.js';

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

test('the card beside the north star shows the last turn\'s report once that turn is done and the session is the human\'s or at rest; never while it works or waits, nor for a turn without a report', async () => {
  const { cardTurn } = await deckModule();
  assert.equal(cardTurn(detail())?.n, 3);
  assert.equal(cardTurn(detail({ state: 'idle', reason: 'reviewed' }))?.n, 3);
  assert.equal(cardTurn(detail({ state: 'working', reason: 'busy' })), null);
  assert.equal(cardTurn(detail({ state: 'needs_you', reason: 'question' })), null);
  assert.equal(cardTurn(detail({ last: { n: 3, state: 'interrupted', final: { text: 'x' } } })), null);
  assert.equal(cardTurn(detail({ last: { n: 3, state: 'done', final: null } })), null);
  assert.equal(cardTurn(detail({ last: { n: 3, state: 'done', final: { text: '' } } })), null);
  assert.equal(cardTurn({ status: { state: 'idle' } }), null);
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
  const asks = detail({ state: 'needs_you', reason: 'question', attention: [{ code: 'question', level: 3, text: '어느 쪽으로 할까요?' }] });
  assert.equal(stripNow(asks).said, false, 'a question waiting on the human');
  const tool = detail({ state: 'working', reason: 'busy', activity: { tool: { cls: 'run', name: 'Bash', label: 'npm test' } } });
  assert.equal(stripNow(tool).said, false, 'a tool at work');
});

test('the deck\'s status line refers to the report the card shows — by its turn — instead of saying its words again; any other now-line keeps its text', async () => {
  const { statusRef, stripNow } = await deckModule();
  setLang('ko');
  const ref = (d) => statusRef(d, stripNow(d));
  assert.deepEqual(ref(detail()), { turn: 3 });
  assert.deepEqual(ref(detail({ state: 'idle', reason: 'reviewed' })), { turn: 3 });
  // A failed turn whose last words the card shows as its report: the same words, not twice.
  assert.deepEqual(ref(detail({ reason: 'turn_failed', attention: [{ code: 'turn_failed', level: 2, text: 'API Error: 529' }] })), { turn: 3 });
  // What the card does not say stays on the line: a failing check's command, a session at work, a turn left open.
  assert.equal(ref(detail({ evidence: 'failing', attention: [{ code: 'failing', level: 2, text: 'npm test' }] })), null);
  assert.equal(ref(detail({ state: 'working', reason: 'busy' })), null);
  assert.equal(ref(detail({ state: 'idle', reason: 'interrupted', last: { n: 3, state: 'interrupted', final: { text: 'x' } } })), null);
});
