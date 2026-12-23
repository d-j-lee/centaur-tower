// The in-turn section of a turn in the deck's flow tab (web/js/flow.js InThisTurn) and the decisions ledger (Ledger),
// drawn without a browser: htm is stubbed to keep what each template was given, so the words shown can be read back.
// Then the inferences the page draws with no mark, each of which ARCHITECTURE names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { standInPage, textOf } from '../helpers.js';

standInPage();
const { decisionsIn, InThisTurn, Ledger } = await import('../../web/js/flow.js');
const { Agents } = await import('../../web/js/jobs.js');
const { afterWords } = await import('../../web/js/ledger.js');
const { turnStateKey } = await import('../../web/js/words.js');
const { clock } = await import('../../web/js/format.js');
const { setLang, t } = await import('../../web/js/i18n.js');

/** The ledger drawn with this one entry, as markup. */
const drawnLedger = (x) => textOf(Ledger({ d: { decisions: [x] }, rows: [], onPick: () => {} }));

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
    const button = (x) => /<button class="linkish"[^>]*>([^<]*)<\/button>/.exec(drawnLedger(x))?.[1] ?? null;
    assert.deepEqual([button(PUSH), button({ ...PUSH, refBy: 'time' }), button({ ...PUSH, ref: null })], [line, time, null], lang);
  }
  setLang('ko');
});

test('a row of the ledger is its time, its kind, its text, all that is said of it and its turn: the reason beside the decision, then what followed', () => {
  const row = (x) => /<li [^]*<\/li>/.exec(drawnLedger(x))[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const returned = { kind: 'approval', outcome: 'withdrawn', reason: 'timeout', text: 'npm publish', ts: 6, ref: 3, came: { what: 'ended', basis: 'observed', line: 9 } };
  const read = { kind: 'directive', outcome: 'delivered', text: 'README too', ts: 7, ref: 3, after: { files: 2, checks: [{ cat: 'test', outcome: 'pass' }] } };
  for (const [lang, ...said] of [
    ['ko', '승인 요청 npm publish 터미널로 돌아감 — 훅이 기다리다 시간이 다 됨 · 호출이 끝남(오류 기록 없음) 턴 3로', '지시 README too 전달됨 · 그 뒤 파일 2개 변경 · 테스트 통과 턴 3로'],
    ['en', 'Approval request npm publish back to the terminal — the hook stopped waiting · the call ended (no error recorded) to turn 3', 'Directive README too delivered · then 2 file(s) changed · tests passed to turn 3'],
  ]) {
    setLang(lang);
    assert.deepEqual([returned, read].map(row), [returned, read].map((x, i) => `${clock(x.ts, true)} ${said[i]}`), lang);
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
