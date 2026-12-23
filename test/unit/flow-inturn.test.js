// The in-turn section of a turn in the deck's flow tab (web/js/flow.js InThisTurn) and the decisions ledger (Ledger),
// drawn without a browser: htm is stubbed to keep what each template was given, so the words shown can be read back.
// Then the inferences the page draws with no mark, each of which ARCHITECTURE names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const noop = () => {};
const keep = (strings, ...values) => ({ strings: [...strings], values });
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => keep },
  preactHooks: { useState: (init) => [typeof init === 'function' ? init() : init, noop], useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { decisionsIn, InThisTurn, Ledger } = await import('../../web/js/flow.js');
const { Agents } = await import('../../web/js/jobs.js');
const { afterWords } = await import('../../web/js/ledger.js');
const { turnStateKey } = await import('../../web/js/words.js');
const { setLang, t } = await import('../../web/js/i18n.js');

/** Every piece of text a kept template tree holds, in order. */
const textOf = (node) => {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (Array.isArray(node.strings)) return node.strings.map((s, i) => s + (i < node.values.length ? textOf(node.values[i]) : '')).join('');
  return '';
};

test('the in-turn section passes the session\'s headlessness to its decisions row: one given back reads as denied in a headless session (D84)', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const decisions = [{ kind: 'approval', outcome: 'withdrawn' }];
    const headless = textOf(InThisTurn({ row: null, decisions, headless: true }));
    assert.ok(headless.includes(t('flow.ap.withdrawn.headless')), `${lang}: ${headless}`);
    assert.ok(!headless.includes(t('flow.ap.withdrawn')), `${lang}: never "back to the terminal" — ${headless}`);
    const seated = textOf(InThisTurn({ row: null, decisions }));
    assert.ok(seated.includes(t('flow.ap.withdrawn')), `${lang}: ${seated}`);
    assert.ok(!seated.includes(t('flow.ap.withdrawn.headless')), `${lang}: ${seated}`);
  }
});

const PUSH = { kind: 'push', remote: 'origin', text: 'main', outcome: null, ts: 5, ref: 3 };
const ALLOWED = { kind: 'approval', outcome: 'allow', text: 'npm publish', ts: 6, ref: 3, came: { what: 'ended', basis: 'inferred', line: 9 } };

test('the ledger\'s button says that a turn matched by a time is inferred, and one known by a line as it did', () => {
  for (const [lang, line, time] of [['ko', '턴 3로', '턴 3로 (추정)'], ['en', 'to turn 3', 'to turn 3 (inferred)']]) {
    setLang(lang);
    const button = (x) => /<button class="linkish"[^>]*>([^<]*)<\/button>/.exec(textOf(Ledger({ d: { decisions: [x] }, rows: [], onPick: noop })))?.[1] ?? null;
    assert.deepEqual([button(PUSH), button({ ...PUSH, refBy: 'time' }), button({ ...PUSH, ref: null })], [line, time, null], lang);
  }
  setLang('ko');
});

test('the turn\'s decisions say after an entry that its place there is inferred, apart from what it came to', () => {
  const row = { n: 3, start: 0, end: 10 };
  const says = (...decisions) => {
    const text = textOf(InThisTurn({ row, decisions }));
    return /<span>([^<]*)<\/span>/.exec(text)[1];
  };
  setLang('ko');
  assert.equal(says(PUSH, { ...PUSH, refBy: 'time' }), '푸시 명령 · → origin · 푸시 명령 · → origin (턴은 추정)');
  assert.equal(says({ ...ALLOWED, refBy: 'time' }), '승인 요청 · 허용함 · 호출이 끝남(오류 기록 없음) (추정) (턴은 추정)', 'the call and the turn are each inferred, and each says so');
  assert.equal(says({ kind: 'question', refBy: 'time' }), '질문 (턴은 추정)', 'an entry with no outcome');
  setLang('en');
  assert.equal(says({ ...PUSH, refBy: 'time' }), 'Push command · → origin (turn inferred)');
  setLang('ko');
});

test('an entry with no turn of its own stands in the turn that ran at its time, said to be inferred; a prompt and another turn\'s entries do not', () => {
  const row = { n: 3, start: 0, end: 10 };
  const waiting = { kind: 'directive', outcome: 'pending', text: '테스트부터', ts: 7, ref: null };
  const found = decisionsIn([PUSH, waiting, { ...waiting, ts: 11 }, { ...PUSH, ref: 2 }, { kind: 'prompt', ts: 1, ref: 3 }], row);
  assert.deepEqual(found, [PUSH, { ...waiting, refBy: 'time' }]);
  assert.equal('refBy' in waiting, false, 'the ledger\'s own entry is left as it is');
  assert.deepEqual(decisionsIn([{ ...waiting, ts: 0 }, { ...waiting, ts: 1 }], { n: 3, start: 0 }).map((x) => x.ts), [0], 'a turn with no end yet known: its start alone');
  assert.deepEqual([decisionsIn([PUSH], null), decisionsIn(undefined, row)], [[], []]);
});

test('an inference the page draws with no mark is named in ARCHITECTURE: a subagent at work or quiet, and a stop placed by its time (D116)', () => {
  const doc = fs.readFileSync(new URL('../../docs/ARCHITECTURE.md', import.meta.url), 'utf8');
  const named = doc.slice(doc.indexOf('## 것과 이음'), doc.indexOf('**가리킴.**')).split('표시가 없다고')[1] ?? '';
  setLang('ko');
  const inferred = t('wd.inferred');
  const stateOf = (status) => textOf(Agents({ id: 's', agents: [{ agentId: 'a1', type: 'Explore', description: '읽기', status, tools: 2 }], background: [], now: 0, jobs: null }));
  for (const status of ['running', 'quiet']) {
    const word = t(`agent.${status}`);
    const drawn = stateOf(status);
    assert.ok(drawn.includes(`>${word}</td>`) && !drawn.includes(inferred), `${status}: ${drawn}`);
    assert.ok(named.includes(`"${word}"`), `${word} is not named: ${named}`);
  }
  const resting = { status: { state: 'your_turn' }, stop: { outcome: 'stopped', requestedAt: 2 } };
  assert.equal(t(turnStateKey({ state: 'open', start: 1 }, resting)), '멈춤');
  assert.equal(afterWords({ files: 2, end: 'stopped' }), '그 뒤 파일 2개 변경 · 멈춤');
  for (const word of ['멈춤', '그 뒤 … 멈춤']) assert.ok(named.includes(`"${word}"`), `${word} is not named: ${named}`);
});
