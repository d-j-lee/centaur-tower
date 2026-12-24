// What followed a delivered directive, in words (docs/DECISIONS.md D118): one sentence on the page and in the cockpit, only
// for words the record shows read, with the order it is said in named by the tip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { decisionsOf, liteOf } from '../../src/core/flow.js';
import { redactDeep } from '../../src/core/redact.js';
import { buildSnapshot } from '../../src/snapshot/snapshot.js';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { inTurnDecisions, ledgerOutcome, ledgerTip } = await import('../../web/js/flow.js');
const { afterWords, ledgerWords } = await import('../../web/js/ledger.js');
const { langKeys, setLang, t } = await import('../../web/js/i18n.js');

const check = (cat, outcome, more = {}) => ({ cat, outcome, ...more });
const row = (after) => ({ kind: 'directive', outcome: 'delivered', after });

test('the words of what followed a directive, in both languages, in one order', () => {
  const SAID = [
    [{ files: 2, checks: [check('test', 'pass')] }, '전달됨 · 그 뒤 파일 2개 변경 · 테스트 통과', 'delivered · then 2 file(s) changed · tests passed'],
    [{ files: 2, checks: [check('test', 'pass', { later: true })] }, '전달됨 · 그 뒤 파일 2개 변경 · 테스트 통과(그 뒤에 파일을 바꾸는 편집이나 명령이 더 있음)', 'delivered · then 2 file(s) changed · tests passed (more edits or file-changing commands came after)'],
    [{ files: 1, least: true, agents: 1 }, '전달됨 · 그 뒤 파일 1개 이상 변경 · 서브에이전트 1개 작업 중', 'delivered · then at least 1 file(s) changed · 1 subagent(s) at work'],
    [{ scratchOnly: true }, '전달됨 · 그 뒤 편집 도구로는 임시 파일이나 .claude 파일만 변경', 'delivered · then edit tools changed only temporary or .claude files'],
    [{ checks: [check('test', 'pass', { elsewhere: true })] }, '전달됨 · 그 뒤 테스트 통과(다른 트리)', 'delivered · then tests passed (another tree)'],
    [{ checks: [check('lint', 'fail', { agent: true })] }, '전달됨 · 그 뒤 린트 실패(서브에이전트)', 'delivered · then lint failed (subagent)'],
    [{ checks: [check('test', 'masked')] }, '전달됨 · 그 뒤 테스트 결과 가려짐', 'delivered · then tests: result hidden'],
    [{ shellOnly: true }, '전달됨 · 그 뒤 파일을 바꾸는 셸 명령 실행(바뀐 파일은 모름)', 'delivered · then ran a command that changes files'],
    [{ jobs: 1 }, '전달됨 · 그 뒤 백그라운드 작업 1개 띄움', 'delivered · then 1 background job(s) started'],
    [{ none: true }, '전달됨 · 그 뒤 편집·검사는 보이지 않음', 'delivered · then no edit or check was seen'],
    [{ end: 'waiting' }, '전달됨 · 그 뒤 세션이 사람의 답을 기다림', 'delivered · then the session is waiting for your answer'],
    [{ files: 1, end: 'limit' }, '전달됨 · 그 뒤 파일 1개 변경 · 사용 한도로 멈춤', 'delivered · then 1 file(s) changed · stopped by a usage limit'],
    [{ end: 'interrupted' }, '전달됨 · 그 뒤 중단됨', 'delivered · then interrupted'],
    [{ end: 'stopped' }, '전달됨 · 그 뒤 멈춤', 'delivered · then stopped'],
    [{ end: 'failed' }, '전달됨 · 그 뒤 오류로 끝남', 'delivered · then ended on an error'],
    [{ end: 'cut' }, '전달됨 · 그 뒤 편집·검사가 보이기 전에 사람의 다음 말이 옴', 'delivered · then your next words came before any edit or check was seen'],
    [{ files: 1, with: 1 }, '전달됨 · 그 뒤 파일 1개 변경 (사람의 다른 말 1개와 함께 전달됨)', 'delivered · then 1 file(s) changed (handed over with 1 other message(s))'],
    // At most two checks: a failure first, then a hidden result, then a pass with more work after it.
    [{ checks: [check('test', 'pass'), check('typecheck', 'pass', { later: true }), check('lint', 'masked'), check('build', 'fail')] }, '전달됨 · 그 뒤 빌드 실패 · 린트 결과 가려짐 · 검사 2개 더', 'delivered · then build failed · lint: result hidden · 2 more check(s)'],
    [{ checks: [check('test', 'pass', { elsewhere: true }), check('typecheck', 'pass'), check('lint', 'pass', { later: true })] }, '전달됨 · 그 뒤 린트 통과(그 뒤에 파일을 바꾸는 편집이나 명령이 더 있음) · 타입 검사 통과 · 검사 1개 더', null],
    // All that can be added to a check, and everything a window can hold, each in its place.
    [{ jobs: 2, agents: 1, checks: [check('test', 'fail', { later: true, elsewhere: true, agent: true })], shellOnly: true, end: 'limit', with: 2 },
      '전달됨 · 그 뒤 파일을 바꾸는 셸 명령 실행(바뀐 파일은 모름) · 테스트 실패(서브에이전트)(다른 트리)(그 뒤에 파일을 바꾸는 편집이나 명령이 더 있음) · 서브에이전트 1개 작업 중 · 백그라운드 작업 2개 띄움 · 사용 한도로 멈춤 (사람의 다른 말 2개와 함께 전달됨)', null],
    // Words this page does not know, and none at all: the row as it was.
    [{ end: 'later_word', checks: [check('later_kind', 'pass'), check('test', 'later_word')] }, '전달됨', 'delivered'],
    [{ with: 1 }, '전달됨', 'delivered'],
    [undefined, '전달됨', 'delivered'],
  ];
  for (const [after, ko, en] of SAID) {
    setLang('ko');
    assert.equal(ledgerOutcome(row(after)), ko);
    setLang('en');
    if (en) assert.equal(ledgerOutcome(row(after)), en);
  }
  setLang('ko');
  assert.deepEqual([afterWords(undefined), afterWords({})], ['', '']);
});

test('a ledger row says what followed after what the entry came to, a queued prompt\'s too, and never of an entry with no word of its own', () => {
  setLang('ko');
  const after = { files: 1 };
  assert.equal(ledgerWords(row(after), ledgerOutcome), '전달됨 · 그 뒤 파일 1개 변경');
  assert.equal(ledgerWords({ ...row(after), kind: 'queued' }, ledgerOutcome), '전달됨 · 그 뒤 파일 1개 변경');
  assert.equal(ledgerWords({ ...row(after), reason: 'chain' }, ledgerOutcome), `전달됨 — ${t('item.held.chain')} · 그 뒤 파일 1개 변경`, 'the reason stays beside the word it is the reason of');
  assert.equal(ledgerWords({ kind: 'directive', outcome: null, after }, ledgerOutcome), '');
});

test('the tips say the order is not a cause, and beside words of what was not seen, what may not show; a turn\'s own decisions row does not say it again', () => {
  const SAYS = {
    ko: ['기록에 놓인 차례입니다. 이 지시 때문이라는 뜻은 아닙니다.', '편집 도구로 바꾼 파일과 검사가 보이지 않았습니다.', '스크립트, MCP, 워크플로가 바꾼 것은 보이지 않을 수 있고, 푸시와 PR은 이 장부에 제 줄이 있습니다.'],
    en: ['The order in the record. It does not say this directive caused it.', 'No file changed with an edit tool and no check was seen.', 'Changes made by scripts, MCP tools or workflows may not show, and pushes and PRs have rows of their own here.'],
  };
  for (const [lang, [order, none, hidden]] of Object.entries(SAYS)) {
    setLang(lang);
    // The caveat stands beside each of the three words that rest on what was not seen; that nothing was, beside `none` alone.
    const cases = [[{ files: 1 }, order], [{ shellOnly: true }, order], [{ files: 1, end: 'limit' }, order],
      [{ none: true }, `${order}\n${none} ${hidden}`], [{ scratchOnly: true }, `${order}\n${hidden}`], [{ scratchOnly: true, checks: [check('test', 'pass')] }, `${order}\n${hidden}`], [{ end: 'cut' }, `${order}\n${hidden}`],
      [{ end: 'cut', with: 1 }, `${order}\n${hidden}`], [undefined, null]];
    for (const [after, tip] of cases) assert.equal(ledgerTip(row(after)), tip, `${lang} ${JSON.stringify(after)}`);
  }
  setLang('ko');
  const unsaid = [{ end: 'later_word' }, { checks: [check('test', 'later_word')], with: 1 }];
  assert.deepEqual([...unsaid.map(row), { kind: 'approval', outcome: 'allow', came: { what: 'later_word' } }].map(ledgerTip), [null, null, null], 'words this page does not know are not on the row: no tip about them');
  assert.equal(inTurnDecisions([row({ files: 1 })]), '지시 · 전달됨');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const k of langKeys()[lang].filter((x) => x.startsWith('flow.after') && !x.endsWith('.tip'))) assert.doesNotMatch(t(k), /때문|덕분|성공|because|caused|succe/i, `${lang} ${k}`);
  }
  setLang('ko');
});

test('what followed is said of words the record shows read, and of no other', () => {
  const story = { turns: [{ n: 1, line: 0, start: T0, phases: ['a', 'b', 'c', 'd'].map((id, i) => ({ src: 'directive', directives: [id], start: T0 + i, line: i + 1, text: id })) }] };
  const directivesAfter = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, after: { files: 1 } }));
  const directives = [
    { id: 'a', when: 'now', status: 'delivered', via: 'PreToolUse', text: 'a' },
    { id: 'b', when: 'turnEnd', status: 'woken', via: 'Wake', text: 'b' },          // delivered as far as anyone knows (inferred)
    { id: 'c', when: 'turnEnd', status: 'unconfirmed', via: 'Wake', text: 'c' },
    { id: 'e', when: 'now', status: 'delivered', via: 'hand', text: 'e' },          // pasted by hand: no marker in the record
    { id: 'f', when: 'now', status: 'pending', text: 'f' },
  ];
  const rows = decisionsOf({ story, directives, directivesAfter });
  // `d` is a directive the desk no longer holds (the tower was restarted) and the record shows.
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, !!r.after])), { a: true, b: false, c: false, d: true, e: false, f: false });
  assert.equal(decisionsOf({ story, directives }).some((r) => 'after' in r), false, 'an older snapshot carries none');
});

/** One directive queued at the desk, handed over beside a tool call and read, then an edit and a passing test run. */
async function followedTower(mask = null) {
  const clock = { now: T0 };
  const state = new State(tmpDir('centaur-home-'), () => clock.now);
  const desk = new Desk({ state, clock: () => clock.now });
  const f = fake().prompt('재시도를 넣어줘').tool('Read', { file_path: '/work/shop-api/src/a.js' }, { text: 'a' });
  const queued = desk.queueDirective(f.id, '테스트부터 고쳐줘', { when: 'now' });
  const [taken] = desk.claim(f.id, { via: 'PreToolUse' });
  f.directivesIn([taken], 'Bash').tick(5000).tool('Edit', { file_path: '/work/shop-api/src/a.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test' }, { text: '12 passing' }).end('고쳤습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  clock.now = T0 + 30 * 60_000;
  const index = new Index({ roots: [root], state, desk, now: () => clock.now, isAlive: () => true, mask });
  await index.scan();
  return { f, index, id: queued.id };
}

test('the detail\'s ledger, the lite detail and a snapshot carry what followed a directive the desk handed over, masked or whole', async () => {
  for (const mask of [null, (value) => redactDeep(value)]) {
    const { f, index, id } = await followedTower(mask);
    const detail = await index.detail(f.id);
    const want = { files: 1, checks: [{ cat: 'test', outcome: 'pass' }] };
    assert.deepEqual(detail.directivesAfter, [{ id, after: want }]);
    const lite = liteOf(detail);
    assert.equal('directivesAfter' in lite, false, 'the page reads the ledger, not the list behind it');
    const of = (decisions) => decisions.filter((d) => d.kind === 'directive').map((d) => [d.outcome, d.after]);
    assert.deepEqual(of(lite.decisions), [['delivered', want]]);
    const one = (await buildSnapshot(index, { redact: mask !== null })).sessions[f.id];
    assert.deepEqual(of(one.flow.decisions), [['delivered', want]], `mask ${mask !== null}`);
  }
});

test('a snapshot\'s ledger has the row of a stop, as the live page\'s does', async () => {
  const { f, index } = await followedTower();
  index.stopDetail = () => ({ id: 'st1', status: 'ended', requestedAt: T0 + 60_000, appliedAt: T0 + 61_000, seenAt: T0 + 62_000, appliedVia: 'PreToolUse', outcome: 'stopped' });
  const live = liteOf(await index.detail(f.id)).decisions.filter((d) => d.kind === 'stop').map((d) => d.outcome);
  const one = (await buildSnapshot(index, { redact: false })).sessions[f.id];
  assert.deepEqual(live, ['stopped']);
  assert.deepEqual(one.flow.decisions.filter((d) => d.kind === 'stop').map((d) => d.outcome), live);
});
