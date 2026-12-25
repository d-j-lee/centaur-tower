// What the deck's flow tab says of a turn (web/js/flow.js), without a browser: the words of the in-turn decisions row.
// The browser globals the modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { inTurnDecisions, ledgerOutcome, rowLabel } = await import('../../web/js/flow.js');
const { turnStateKey } = await import('../../web/js/words.js');
const { setLang, t } = await import('../../web/js/i18n.js');

// [headless, the approval's outcome, the outcome's words]: in a headless session a request given back to the terminal had
// none to ask in and was denied (D84), and one that expired ended with no terminal to ask, as the watch line and the away
// recap say it (f.ap.expired.headless, ck.away.ended; D46); every other outcome reads the same either way.
const APPROVALS = [
  [true, 'withdrawn', 'flow.ap.withdrawn.headless'],
  [false, 'withdrawn', 'flow.ap.withdrawn'],
  [true, 'passed', 'flow.ap.passed'],
  [false, 'passed', 'flow.ap.passed'],
  [true, 'expired', 'flow.ap.expired.headless'],
  [false, 'expired', 'flow.ap.expired'],
  [true, 'deny', 'flow.ap.deny'],
  [false, 'deny', 'flow.ap.deny'],
  [true, 'allow', 'flow.ap.allow'],
  [false, 'allow', 'flow.ap.allow'],
];

test('a turn with no report is in progress, or waiting for an answer, only while its session is not at rest: stopped where a stop was asked for in that turn, even once its terminal is closed, interrupted where the session was, and nothing where the page cannot tell', () => {
  const at = (state, reason, stop = null) => ({ status: { state, reason }, stop });
  const word = (state, d, start = 1000) => { const key = turnStateKey({ state, start }, d); return key && t(key); };
  const stopped = { outcome: 'stopped', requestedAt: 1500 };
  const TABLE = [
    ['open', at('working', 'busy'), '진행 중'], ['open', at('needs_you', 'approval'), '진행 중'], ['open', null, '진행 중'], ['open', at('working', 'busy', stopped), '진행 중'],
    ['open', at('your_turn', 'turn_done', stopped), '멈춤'], ['open', at('idle', 'parked', stopped), '멈춤'], ['open', at('idle', 'interrupted', stopped), '멈춤'],
    ['open', at('your_turn', 'turn_done', { ...stopped, outcome: 'applied' }), null], ['open', at('your_turn', 'turn_done'), null],
    ['waiting', at('needs_you', 'question'), '답을 기다림'], ['waiting', null, '답을 기다림'],
    ['waiting', at('idle', 'interrupted'), '중단됨'], ['waiting', at('your_turn', 'interrupted'), '중단됨'], ['waiting', at('idle', 'abandoned'), null],
    ['done', at('your_turn', 'turn_done', stopped), '완료'], ['interrupted', at('your_turn', 'interrupted'), '중단됨'],
  ];
  for (const [state, d, said] of TABLE) assert.equal(word(state, d), said, JSON.stringify([state, d]));
  assert.equal(word('open', at('your_turn', 'turn_done', stopped), 1500), '멈춤', 'a stop asked for as the turn began is the turn\'s, as the ledger has it');
  assert.equal(word('open', at('your_turn', 'turn_done', stopped), 1501), null, 'the stop was asked for in an earlier turn');
  assert.equal(word('open', at('idle', 'interrupted', stopped), 1501), '중단됨', 'the stop was an earlier turn\'s, and this one was cut');
  assert.equal(word('open', at('your_turn', 'turn_done', stopped), null), null, 'a turn of no known start');
  setLang('en');
  assert.equal(word('open', at('your_turn', 'turn_done', stopped)), 'stopped');
  setLang('ko');
});

test('a turn whose prompt was only an image is the human\'s own, with no text; the work of an earlier conversation keeps its words', () => {
  for (const [lang, none, earlier] of [['en', '(prompt without text)', 'Work continued from an earlier conversation'], ['ko', '(글 없는 프롬프트)', '이전 대화에서 이어진 작업']]) {
    setLang(lang);
    for (const prompt of ['', null]) {
      assert.equal(rowLabel({ n: 3, human: true, wake: null, prompt }), none);
      assert.equal(rowLabel({ n: 0, human: false, wake: null, prompt }), earlier);
      assert.equal(rowLabel({ n: 4, human: false, prompt }), earlier, 'nobody typed it, and what woke it is not said');
    }
    assert.equal(rowLabel({ n: 3, human: true, wake: null, prompt: '고쳐줘' }), '고쳐줘');
  }
  setLang('ko');
});

test('the in-turn decisions row says of an approval what the ledger says: in a headless session one given back was denied, never "back to the terminal" (D84)', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const [headless, outcome, words] of APPROVALS) {
      const x = { kind: 'approval', outcome };
      assert.equal(inTurnDecisions([x], headless), `${t('flow.kind.d.approval')} · ${t(words)}`, `${lang} headless=${headless} ${outcome}`);
      assert.equal(inTurnDecisions([x], headless), `${t('flow.kind.d.approval')} · ${ledgerOutcome(x, headless)}`, `${lang} headless=${headless} ${outcome}: the ledger's words`);
    }
    assert.ok(!inTurnDecisions([{ kind: 'approval', outcome: 'withdrawn' }], true).includes(t('flow.ap.withdrawn')), `${lang}: a headless session had no terminal to give it back to`);
    // One that expired ended: not "timed out" (handed back to a terminal, as an interactive session's), and not a denial,
    // which nobody knows it was.
    const expired = ledgerOutcome({ kind: 'approval', outcome: 'expired' }, true);
    assert.notEqual(expired, t('flow.ap.expired'), lang);
    assert.doesNotMatch(expired, lang === 'ko' ? /거부|돌아감/ : /denied|back to/, lang);
  }
  setLang('ko');
  assert.equal(inTurnDecisions([{ kind: 'approval', outcome: 'withdrawn' }], true), '승인 요청 · 거부됨(헤드리스)');
  assert.equal(inTurnDecisions([{ kind: 'approval', outcome: 'withdrawn' }]), '승인 요청 · 터미널로 돌아감', 'not told it is headless: a session with a terminal');
  assert.equal(inTurnDecisions([{ kind: 'approval', outcome: 'expired' }], true), '승인 요청 · 시간 지나 끝남(물을 터미널 없음)');
  setLang('en');
  assert.equal(inTurnDecisions([{ kind: 'approval', outcome: 'expired' }], true), 'Approval request · timed out, ended (no terminal to ask)');
  assert.equal(inTurnDecisions([{ kind: 'approval', outcome: 'expired' }]), 'Approval request · timed out', 'an interactive session\'s, as before');
  setLang('ko');
});

test('the in-turn decisions row keeps the form it had: each decision its kind and, when there are any, its outcome\'s words, joined by " · "', () => {
  setLang('ko');
  const decisions = [{ kind: 'approval', outcome: 'allow' }, { kind: 'question' }, { kind: 'approval', outcome: 'withdrawn' }];
  // The row's text as the component built it before it was drawn out of it.
  const before = (list, headless) => list.map((x) => `${t(`flow.kind.d.${x.kind}`)}${ledgerOutcome(x, headless) ? ` · ${ledgerOutcome(x, headless)}` : ''}`).join(' · ');
  for (const headless of [true, false]) assert.equal(inTurnDecisions(decisions, headless), before(decisions, headless), `headless=${headless}`);
  assert.equal(inTurnDecisions(decisions, true), '승인 요청 · 허용함 · 질문 · 승인 요청 · 거부됨(헤드리스)', 'a question with no outcome yet is its kind alone');
  setLang('en');
  assert.equal(inTurnDecisions(decisions, false), 'Approval request · allowed · Question · Approval request · back to the terminal');
  assert.equal(inTurnDecisions([], true), '', 'nothing decided: no words');
  setLang('ko');
});

test('the ledger says a directive handed to a wake as woken (inferred) — never delivered before the transcript shows it (C25, P4) — or not confirmed', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const woken = ledgerOutcome({ kind: 'directive', outcome: 'woken' });
    assert.equal(woken, t('flow.out.woken'));
    assert.notEqual(woken, t('flow.out.delivered'));
    assert.equal(ledgerOutcome({ kind: 'directive', outcome: 'unconfirmed' }), t('flow.out.unconfirmed'));
    assert.equal(ledgerOutcome({ kind: 'queued', outcome: 'woken' }), t('flow.out.woken'));
  }
  setLang('ko');
});
