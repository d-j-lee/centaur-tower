// How an allowed call ended, from the index to the words (docs/DECISIONS.md D118): each decided request joined to its
// call, and the ledger, the Commands tab and the push and pull-request rows saying the one thing the record says.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir, T0 } from '../helpers.js';
import { encodeCwd, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { liteOf } from '../../src/core/flow.js';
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

const { ledgerOutcome, ledgerTip } = await import('../../web/js/flow.js');
const { commandResult, rawSpan } = await import('../../web/js/deck.js');
const { cameWords, followedWords, ledgerWords, reasonWords } = await import('../../web/js/ledger.js');
const { outboundWords } = await import('../../web/js/words.js');
const { langKeys, setLang, t } = await import('../../web/js/i18n.js');

const PUSH = 'git push --force origin main';
const REJECTED = 'To github.com:o/r.git\n ! [rejected] main -> main (fetch first)\nerror: failed to push some refs';

/** The tower of one fake session: its index and its desk on one clock, which starts as the session does. `file`: its transcript. */
async function towerOf(f, { alive = true, mask = null } = {}) {
  const clock = { now: T0 };
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const start = async () => {
    const state = new State(home, () => clock.now);
    const desk = new Desk({ state, clock: () => clock.now });
    const index = new Index({ roots: [root], state, desk, now: () => clock.now, isAlive: () => alive, mask });
    await index.scan();
    return { desk, index };
  };
  const { desk, index } = await start();
  /** The gate asked at `at` ms of the session and the human answered 1 s later. */
  const decided = (at, decision, request) => {
    clock.now = T0 + at;
    const a = desk.requestApproval({ sessionId: f.id, tool: 'Bash', rule: 'force-push', ...request });
    clock.now += 1000;
    if (decision === 'withdrawn') desk.withdrawApproval(a.id, 'timeout'); else desk.decideApproval(a.id, decision, '');
    return a;
  };
  const rows = async (kind = 'approval', of = index) => { clock.now = T0 + 30 * 60_000; return liteOf(await of.detail(f.id)).decisions.filter((d) => d.kind === kind); };
  /** The same rows from a tower started again on the same folders. */
  const again = async () => rows('approval', (await start()).index);
  return { clock, desk, index, decided, rows, again, file: path.join(root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`) };
}

test('the detail\'s ledger says how each decided call ended, joined by the call id the hook sent; a denied call says nothing unless it ran', async () => {
  const f = fake().prompt('강제로 올려줘');
  const ids = {};
  const call = (name, command, outcome) => { f.tick(60_000).tool('Bash', { command }, { ms: 5000, ...outcome }); ids[name] = [f.openedLast, f.clock - 5300 - T0 + 100]; };
  call('ended', `${PUSH} 2>&1 | tail -5`, { text: REJECTED });
  call('failed', 'rm -rf build && npm test', { error: 'Exit code 1\n1 failing' });
  call('back', 'npm publish', { text: 'ok' });
  call('denied', 'git push -f origin a', { error: 'PreToolUse:Bash hook error: [Centaur Tower] no', denial: 'user-rejected' });
  call('ran', 'git push -f origin b', { text: 'ok' });
  call('quiet', 'git push -f origin c', { text: 'ok' });
  f.end('끝');
  const { decided, rows } = await towerOf(f);
  const ask = (name, command, decision, extra = {}) => decided(ids[name][1], decision, { command, toolUseId: ids[name][0], ...extra });
  ask('ended', `${PUSH} 2>&1 | tail -5`, 'allow');
  ask('failed', 'rm -rf build && npm test', 'allow');
  ask('back', 'npm publish', 'withdrawn', { toolUseId: null });
  ask('denied', 'git push -f origin a', 'deny');
  ask('ran', 'git push -f origin b', 'deny');
  ask('quiet', 'git push -f origin c', 'deny', { toolUseId: null });
  const list = await rows();
  assert.deepEqual(list.map((d) => [d.outcome, d.came?.what ?? null, d.came?.basis ?? null, d.came?.exit ?? null]), [
    ['allow', 'ended', 'observed', null], ['allow', 'failed', 'observed', 1], ['withdrawn', 'ended', 'inferred', null],
    ['deny', null, null, null], ['deny', 'ended', 'observed', null], ['deny', null, null, null],
  ]);
  assert.equal('came' in list[3], false, 'nothing to say is no key');
  setLang('ko');
  assert.deepEqual(list.map((d) => ledgerOutcome(d)), [
    '허용함 · 호출이 끝남(오류 기록 없음)', '허용함 · 호출이 오류로 끝남(종료 코드 1)', '터미널로 돌아감 · 호출이 끝남(오류 기록 없음) (추정)',
    '거부함', '거부함 · 그래도 호출이 실행됨(오류 기록 없음)', '거부함',
  ]);
  setLang('en');
  assert.deepEqual(list.map((d) => ledgerOutcome(d)), [
    'allowed · the call ended (no error recorded)', 'allowed · the call ended with an error (exit code 1)', 'back to the terminal · the call ended (no error recorded) (inferred)',
    'denied', 'denied · the call ran anyway (no error recorded)', 'denied',
  ]);
  setLang('ko');
});

test('a ledger row says its reason beside what it is the reason of, and how the call ended after them, on the page and in a snapshot alike; a row with no call\'s end reads as it did', async () => {
  const f = fake().prompt('올려줘');
  f.tick(60_000).tool('Bash', { command: 'npm publish' }, { text: 'ok', ms: 5000 }).end('끝');
  const { decided, index, clock } = await towerOf(f);
  decided(60_000, 'withdrawn', { command: 'npm publish', toolUseId: f.openedLast });
  clock.now = T0 + 30 * 60_000;
  const ofApprovals = (d) => d.decisions.filter((x) => x.kind === 'approval');
  const live = ofApprovals(liteOf(await index.detail(f.id)));
  const frozen = ofApprovals((await buildSnapshot(index, { redact: false })).sessions[f.id].flow);
  const says = (x, headless) => ledgerWords(x, ledgerOutcome, headless);
  assert.deepEqual([live, frozen].map((rows) => rows.map((x) => says(x))), [live, frozen].map(() => ['터미널로 돌아감 — 훅이 기다리다 시간이 다 됨 · 호출이 끝남(오류 기록 없음)']));
  const cases = {
    ko: ['허용함 · 호출이 끝남(오류 기록 없음)', '거부함 · 그래도 호출이 실행됨(오류 기록 없음)', '관제탑이 답하지 않음 — 답보다 먼저 세션의 턴이나 프로세스가 끝났습니다 · 호출이 중간에 끊김',
      '터미널로 돌아감 — 훅이 기다리다 시간이 다 됨', '보류됨 — 보류: 세션이 질문으로 끝남', '열림 #12', '', '', ''],
    en: ['allowed · the call ended (no error recorded)', 'denied · the call ran anyway (no error recorded)', 'not answered at the tower — the session\'s turn or process ended before an answer · the call was cut off',
      'back to the terminal — the hook stopped waiting', 'held — Held: the session ended on a question', 'opened #12', '', '', ''],
  };
  const ENDED = { what: 'ended', basis: 'observed' };
  const rows = [{ kind: 'approval', outcome: 'allow', came: ENDED }, { kind: 'approval', outcome: 'deny', came: ENDED }, { kind: 'approval', outcome: 'withdrawn', reason: 'ended', came: { what: 'cut', basis: 'observed' } },
    { kind: 'approval', outcome: 'withdrawn', reason: 'timeout' }, { kind: 'directive', outcome: 'held', reason: 'question' }, { kind: 'pr', outcome: 'opened', number: 12, linked: true }, { kind: 'prompt', outcome: null },
    // A decision and a status these words do not know: nothing is said of the entry, so nothing of what followed it.
    { kind: 'approval', outcome: 'a_later_word', came: ENDED }, { kind: 'directive', outcome: 'a_later_word', after: { files: 1 } }];
  for (const [lang, want] of Object.entries(cases)) {
    setLang(lang);
    assert.deepEqual(rows.map((x) => says(x)), want, lang);
    // What followed is a word of the row or none at all: what asks for a note or a line about it never does so for a row that is silent.
    for (const x of rows) assert.ok(followedWords(x) === '' || says(x).endsWith(` · ${followedWords(x)}`), `${lang} ${JSON.stringify(x)}`);
    // With no call's end to say, the words are what the row came to and then its reason, as they were.
    for (const x of rows.filter((r) => !r.came)) assert.equal(says(x, true), `${ledgerOutcome(x, true)}${reasonWords(x, true) ? ` — ${reasonWords(x, true)}` : ''}`, lang);
    assert.equal(says({ kind: 'approval', outcome: 'a_later_word', reason: 'timeout', came: ENDED }), ` — ${t('f.ap.why.timeout')}`, 'no decision to say: its call\'s end is not said');
  }
  setLang('ko');
});

test('a tower started again says the same of a decided call: the journal keeps which call it was, and its end is read from the transcript', async () => {
  const f = fake().prompt('강제로 올려줘').tick(60_000).tool('Bash', { command: PUSH }, { ms: 5000, text: REJECTED });
  const [toolUseId, at] = [f.openedLast, f.clock - 5300 - T0 + 100];
  const tower = await towerOf(f.end('끝'));
  tower.decided(at, 'allow', { command: PUSH, toolUseId });
  const said = (list) => list.map((d) => [d.outcome, d.came]);
  const before = said(await tower.rows());
  assert.deepEqual(before.map(([outcome, came]) => [outcome, came.what, came.basis]), [['allow', 'ended', 'observed']]);
  assert.deepEqual(said(await tower.again()), before);
});

test('a call with no result is open while a live process waits for it, and unknown once that process is gone or another took its place', async () => {
  const f = fake().live('busy').prompt('올려줘');
  f.tick(60_000).pending('Bash', { command: PUSH });
  const id = f.openedLast;
  const at = f.clock - T0;
  const live = await towerOf(f);
  live.decided(at, 'allow', { command: PUSH, toolUseId: id });
  assert.deepEqual((await live.rows()).map((d) => d.came), [{ what: 'open', basis: 'observed', line: 1 }]);
  assert.deepEqual((await live.index.detail(f.id)).awaiting, [id]);
  setLang('ko');
  assert.equal(ledgerOutcome((await live.rows())[0]), '허용함 · 아직 결과 없음(도는 중이거나 터미널이 묻는 중)');
  // The process ended with nothing written: the record does not say how the call did.
  const gone = await towerOf(f, { alive: false });
  gone.decided(at, 'allow', { command: PUSH, toolUseId: id });
  assert.deepEqual((await gone.rows()).map((d) => d.came), [{ what: 'unseen', basis: null, why: 'no_end', line: 1 }]);
  assert.deepEqual((await gone.index.detail(f.id)).awaiting, []);
  assert.equal(ledgerOutcome((await gone.rows())[0]), '허용함 · 결과 모름(끝이 기록되지 않음)');
  // Resumed: a live process again, but one that started after the call — the old call is not its to answer.
  const again = await towerOf(f.live('idle', { startedAt: f.clock + 60_000 }));
  again.decided(at, 'allow', { command: PUSH, toolUseId: id });
  assert.deepEqual((await again.rows()).map((d) => d.came?.what), ['unseen']);
  assert.deepEqual((await again.index.detail(f.id)).awaiting, []);
});

test('ten old requests read the record once between them, and after a new line only that line', async () => {
  for (const [cwd, inside] of [['/work/shop-api', (name) => `/work/shop-api/${name}`], ['C:\\work\\shop-api', (name) => `C:\\work\\shop-api\\${name}`]]) {
    const f = fake({ cwd }).prompt('강제로 올려줘');
    const calls = [];
    for (let i = 0; i < 10; i += 1) { f.tick(60_000).tool('Bash', { command: `${PUSH}${i}` }, { ms: 5000, text: 'ok' }); calls.push([f.openedLast, f.clock - 5300 - T0 + 100]); }
    for (let i = 0; i < 300; i += 1) f.tool('Read', { file_path: inside('a.js') }, { text: 'x' });
    const { index, decided, file } = await towerOf(f);
    // Every third without an id: found by its text. The last of all names a call the record does not hold.
    calls.forEach(([toolUseId, at], i) => decided(at, 'allow', { command: `${PUSH}${i}`, toolUseId: i === 9 ? 'toolu_none' : i % 3 === 2 ? null : toolUseId }));
    const s = index.entries.get(f.id).session;
    let reads = 0;
    s.events = new Proxy(s.events, { get(target, key) { if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1; return Reflect.get(target, key); } });
    const came = () => index.approvalsDecided(f.id).map((a) => [a.came.what, a.came.basis]);
    const all = calls.map((_, i) => (i === 9 ? ['unseen', null] : ['ended', i % 3 === 2 ? 'inferred' : 'observed']));
    assert.deepEqual(came(), all, cwd);
    assert.ok(reads > 300 && reads <= s.events.length, `${cwd}: ${reads} reads of ${s.events.length} events`);
    reads = 0;
    fs.appendFileSync(file, f.tool('Read', { file_path: inside('b.js') }, { text: 'x' }).records.slice(-2).map((r) => `${JSON.stringify(r)}\n`).join(''));
    await index.scan();
    const had = reads;
    assert.deepEqual(came(), all, cwd);
    assert.equal(reads - had, 1, `${cwd}: the one event the new lines added`);
  }
});

test('a subagent\'s call is looked for in the subagent\'s own record, and one with no record is said to have none', async () => {
  const f = fake().prompt('맡겨줘');
  let sub = null;
  f.agent({ type: 'general-purpose', description: 'push it', build: (a) => { a.tool('Bash', { command: PUSH }, { text: 'ok' }); sub = { id: a.openedLast }; a.end('올렸습니다'); } }).end('끝');
  const { index, decided, rows } = await towerOf(f);
  const [row] = (await index.detail(f.id)).agents;
  decided(1000, 'allow', { command: PUSH, toolUseId: sub.id, agentId: row.agentId });
  decided(3000, 'allow', { command: PUSH, toolUseId: sub.id, agentId: 'no-such-agent' });
  decided(5000, 'allow', { command: PUSH, toolUseId: sub.id });
  assert.deepEqual((await rows()).map((d) => [d.came.what, d.came.why ?? null]), [['ended', null], ['unseen', 'agent'], ['unseen', 'no_call']]);
  setLang('ko');
  assert.equal(ledgerOutcome((await rows())[1]), '허용함 · 결과 모름(서브에이전트의 기록 없음)');
});

test('a subagent\'s call is open while its session still waits for that subagent, however long it has been quiet; once the session took its report the end is unknown', async () => {
  for (const [how, what] of [[{ running: true }, 'open'], [{ background: true }, 'open'], [{}, 'unseen']]) {
    const f = fake().live('busy').prompt('맡겨줘');
    let id = null;
    f.agent({ type: 'general-purpose', description: 'push it', ...how, build: (a) => { a.pending('Bash', { command: PUSH }); id = a.openedLast; } });
    const { index, decided, rows } = await towerOf(f);
    const [row] = (await index.detail(f.id)).agents;
    decided(2000, 'withdrawn', { command: PUSH, toolUseId: id, agentId: row.agentId });
    // rows() reads the detail half an hour on: a prompt left on the terminal that long is still waited for.
    assert.deepEqual((await rows()).map((d) => d.came.what), [what], JSON.stringify(how));
  }
});

test('an allowed call that sent its work to the background is said to have launched it, while that is at work and after it failed; one denied that launched all the same is said to have run', async () => {
  const build = (a) => a.tool('Read', { file_path: 'a.js' }, { text: 'x' });
  for (const done of [undefined, 'failed']) {
    const f = fake().live('busy').prompt('돌려줘');
    const at = {};
    const start = (name, launch) => { f.tick(60_000); const from = f.clock - T0; launch(); at[name] = [f.openedLast, from + 100]; };
    start('Workflow', () => f.workflow({ name: 'wf', agents: [{ label: 'one', done: !!done, build }], ...(done ? { done } : {}) }));
    start('Agent', () => { f.agent({ type: 'general-purpose', description: 'look', background: true, build }); if (done) f.notify(f.agents[0].agentId, { status: done }); });
    const { decided, rows } = await towerOf(f);
    for (const [tool, [toolUseId, from]] of Object.entries(at)) for (const decision of ['allow', 'deny']) decided(from, decision, { tool, command: '{}', toolUseId });
    const list = await rows();
    for (const [lang, launched, ran] of [['ko', '허용함 · 백그라운드로 띄움', '거부함 · 그래도 호출이 실행됨(오류 기록 없음)'], ['en', 'allowed · launched in the background', 'denied · the call ran anyway (no error recorded)']]) {
      setLang(lang);
      assert.deepEqual(list.map((d) => ledgerOutcome(d)), [launched, ran, launched, ran], `${lang} ${done ?? 'at work'}`);
    }
    setLang('ko');
    assert.deepEqual(list.map((d) => d.came.basis), ['observed', 'observed', 'observed', 'observed']);
  }
});

test('a request without an id whose call was issued more than ten minutes before it: that call was not found, never that the record does not hold it', async () => {
  const f = fake().live('busy').prompt('올려줘').tool('Bash', { command: PUSH }, { ms: 13 * 60_000, error: 'Exit code 1' });
  const { index, decided, rows } = await towerOf(f);
  decided(12 * 60_000, 'allow', { command: PUSH });
  const [d] = await rows();
  setLang('en');
  assert.equal(ledgerOutcome(d), 'allowed · result unknown (that call was not found)');
  setLang('ko');
  const at = await index.detail(f.id);
  assert.deepEqual(at.commands.map((c) => [c.cmd, commandResult(c, at)]), [[PUSH, '오류로 끝남 (종료 코드 1)']], 'the record holds it, and the Commands tab says how it ended');
  assert.equal(ledgerOutcome(d), '허용함 · 결과 모름(그 호출을 찾지 못함)');
});

test('the Commands tab says of a command what the ledger says of its call: running only while a live process waits for it', () => {
  const run = (extra) => ({ id: 'c1', line: 4, cmd: 'npm test', ok: null, denied: false, background: false, exit: null, ...extra });
  const SAID = [
    [run({ ok: true, exit: 0 }), {}, '오류 기록 없음', 'no error recorded'],
    [run({ ok: false, exit: 2 }), {}, '오류로 끝남 (종료 코드 2)', 'ended with an error (exit code 2)'],
    [run({ ok: false, exit: 1, exitUnsaid: true }), {}, '오류로 끝남', 'ended with an error'],
    [run({ ok: false, denied: true, exit: 1 }), {}, '실행되지 않음 (거부됨)', 'did not run (denied)'],
    [run({ ok: true, interrupted: true }), {}, '중간에 끊김', 'cut off'],
    [run(), { awaiting: ['c1'], lastLine: 8 }, '실행 중', 'running'],
    [run(), { awaiting: [], lastLine: 8 }, '결과 모름(끝이 기록되지 않음)', 'result unknown (its end was not recorded)'],
    // A command the list read after the detail the page holds, a list not yet read as far as that detail (the command may
    // have ended since), and a detail (or an old snapshot) that does not say.
    [run({ line: 12 }), { awaiting: [], lastLine: 8 }, '실행 중', 'running'],
    [run(), { awaiting: [], lastLine: 8, through: 7 }, '실행 중', 'running'],
    [run(), { awaiting: [], lastLine: 8, through: 8 }, '결과 모름(끝이 기록되지 않음)', 'result unknown (its end was not recorded)'],
    [run(), { lastLine: 8 }, '실행 중', 'running'],
    [run({ background: true }), { awaiting: [], lastLine: 8 }, t('cmd.bg'), null],
  ];
  for (const [c, d, ko, en] of SAID) {
    setLang('ko');
    assert.equal(commandResult(c, d), ko);
    setLang('en');
    if (en) assert.equal(commandResult(c, d), en);
  }
  setLang('ko');
});

test('a record with a blank line or one that is not JSON: the Commands tab still says of an unanswered command what the ledger says of its call', async () => {
  const torn = '{"type":"assistant","message":{"role":"assi';
  for (const [what, bad] of [['neither', []], ['a torn line', [torn]], ['a blank line', ['']], ['two of each', [torn, '', torn, '']]]) {
    const f = fake().prompt('강제로 올려줘');
    const { index, decided, rows, file } = await towerOf(f, { alive: false });
    const add = async (lines) => { fs.appendFileSync(file, lines.map((l) => `${l}\n`).join('')); await index.scan(); };
    // The lines a crash left, then a resume killed in the middle of its call: nothing stands after that call.
    const from = f.records.length;
    f.tick(60_000).pending('Bash', { command: PUSH });
    await add([...bad, ...f.records.slice(from).map((r) => JSON.stringify(r))]);
    decided(f.clock - T0, 'allow', { command: PUSH, toolUseId: f.openedLast });
    setLang('ko');
    const { commands, through } = index.commandsOf(f.id);
    /** What the tab says of the last command, its list read to `through`, once the page has read the detail again. */
    const tab = async () => { const d = liteOf(await index.detail(f.id)); return [commandResult(commands.at(-1), { ...d, through }), d.rev]; };
    const [said, rev] = await tab();
    assert.equal(said, '결과 모름(끝이 기록되지 않음)', what);
    assert.equal(ledgerOutcome((await rows())[0]), `허용함 · ${said}`, what);
    // Such a line written after the list was read moves no revision, so the tab does not read its list again.
    await add([torn, '']);
    assert.deepEqual(await tab(), [said, rev], `${what}, and one after the list was read`);
  }
});

test('a command\'s raw button opens its call to its result, however far apart they are written; the index carries the result\'s line', async () => {
  const f = fake().prompt('둘 다 돌려줘').tool('Bash', { command: 'npm test' }, { text: 'ok' });
  f.say('하나 더').pending('Bash', { command: 'npm run lint' });
  const { index } = await towerOf(f);
  const [first, second] = index.commandsOf(f.id).commands;
  assert.deepEqual([first.line, first.rl], [1, 2]);
  assert.equal('rl' in second, false, 'no result yet: no line');
  assert.deepEqual([rawSpan({ line: 4, rl: 9 }), rawSpan({ line: 4 })], [[4, 9], [4, 4]]);
});

test('no word of the ledger, the watch, the Commands tab or the briefing says a command worked; the tips say what the words leave out', () => {
  const said = ['flow.came', 'cmd.ok', 'cmd.fail', 'cmd.denied', 'cmd.running', 'flow.kind.d.push', 'flow.pr.', 'since.push', 'f.came'];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const keys = langKeys()[lang].filter((k) => said.some((p) => k.startsWith(p)) && !k.endsWith('.tip'));
    assert.ok(keys.length > 25, `${keys.length} keys`);
    for (const k of keys) assert.doesNotMatch(t(k), /성공|됐|종료 0|코드 0|succe|worked|pushed|\bmerged\b|\bok\b/i, `${lang} ${k}: ${t(k)}`);
  }
  setLang('ko');
  assert.equal(cameWords({ what: 'later_word', basis: 'observed' }), '', 'a word this page does not know adds nothing');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'opened', number: 12, linked: true }), '열림 #12', 'the link Claude Code wrote is an open one');
  // A decision or a status this page has no word for: the row says nothing of what followed it, and has no tip about it.
  const later = [{ kind: 'approval', outcome: 'a_later_word', came: { what: 'ended' } }, { kind: 'directive', outcome: 'a_later_word', after: { files: 1 } }];
  const tips = [{ kind: 'approval', outcome: 'allow', came: { what: 'ended' } }, { kind: 'approval', outcome: 'allow' }, ...later, { kind: 'push' }, { kind: 'pr', outcome: 'merged' }, { kind: 'pr', outcome: 'opened', linked: true }].map(ledgerTip);
  assert.deepEqual(tips, [t('flow.came.tip'), null, null, null, t('flow.sent.tip'), t('flow.sent.tip'), null]);
  assert.equal(t('flow.came.tip'), '이 호출 전체가 어떻게 끝났는지입니다. 한 줄에 여러 명령이 있으면 그 가운데 어느 것이 됐는지는 말하지 않습니다.');
  assert.equal(t('flow.sent.tip'), '이 명령이 든 호출이 오류 기록 없이 끝났습니다. 원격이 받았는지는 말하지 않습니다.');
});

test('a subagent\'s call that launched work the jobs of the session do not list has a tip that does not send its reader to them for certain', async () => {
  const ids = {};
  const f = fake().prompt('로그를 봐줘').monitor('본 대화의 로그', { taskId: 'mon1' });
  ids.main = [f.openedLast, f.clock - T0];
  f.agent({ type: 'general-purpose', description: 'watch it', build: (a) => { a.monitor('하위의 로그', { taskId: 'mon2' }); ids.sub = [a.openedLast, a.clock - T0]; a.end('끝'); } }).end('끝');
  const { index, decided, rows } = await towerOf(f);
  const [{ agentId }] = (await index.detail(f.id)).agents;
  for (const [who, [id, at]] of Object.entries(ids)) decided(at - 2000, 'allow', { command: 'tail -f log', tool: 'Monitor', toolUseId: id, ...(who === 'sub' ? { agentId } : {}) });
  const list = await rows();
  assert.deepEqual(list.map((d) => d.came?.what), ['launched', 'launched'], JSON.stringify(list));
  assert.deepEqual((await index.detail(f.id)).jobs.monitors.map((m) => m.desc), ['본 대화의 로그'], 'the tab lists the session\'s own monitor, and not the subagent\'s');
  assert.deepEqual([...new Set(list.map(ledgerTip))], ['띄웠다는 것까지만 말합니다. 띄운 일이 에이전트·작업 탭에 있으면 어떻게 됐는지는 거기서 봅니다. 서브에이전트가 띄운 일은 그 탭에 없을 수 있습니다.']);
});

test('a call that only launched its work has a tip of its own, which names the tab that says how the work went where it lists it; no other end has it', () => {
  const SAYS = {
    ko: '띄웠다는 것까지만 말합니다. 띄운 일이 에이전트·작업 탭에 있으면 어떻게 됐는지는 거기서 봅니다. 서브에이전트가 띄운 일은 그 탭에 없을 수 있습니다.',
    en: 'This says only that it was started. If the work is listed in the Agents & jobs tab, how it went is there. Work a subagent started may not be listed.',
  };
  try {
    for (const [lang, says] of Object.entries(SAYS)) {
      setLang(lang);
      const tip = (what, o = {}) => ledgerTip({ kind: 'approval', outcome: 'allow', came: { what, basis: 'observed', ...o } });
      assert.equal(tip('launched'), says, lang);
      assert.equal(tip('launched', { basis: 'inferred' }), says, lang);
      assert.ok(says.includes(t('pg.tab.jobs')), `${lang}: the tab by its own name`);
      for (const [what, o] of [['ended'], ['failed', { exit: 1 }], ['cut'], ['notRun'], ['open'], ['unseen', { why: 'no_end' }]]) assert.equal(tip(what, o), t('flow.came.tip'), `${lang} ${what}`);
      // A call its person denied says only that it ran: one that launched its work has no words there, and no tip.
      assert.equal(ledgerTip({ kind: 'approval', outcome: 'deny', came: { what: 'launched', basis: 'observed' } }), null, lang);
    }
  } finally { setLang('ko'); }
});

test('a push or a pull request whose call was cut off says so in the ledger and has no tip that its call ended; it is never one with those that were not cut, a subagent\'s neither', async () => {
  const cut = { text: 'Enumerating objects', interrupted: true };
  const f = fake().prompt('올려줘')
    .tool('Bash', { command: 'git push origin main' }, { text: '' })
    .tool('Bash', { command: 'git push --force origin main' }, cut)
    .tool('Bash', { command: 'git push origin main' }, { text: '' })
    .tool('Bash', { command: 'git push origin main' }, cut)
    .tool('Bash', { command: 'gh pr create --fill' }, cut)
    .tool('Bash', { command: 'gh pr merge 12 --squash' }, cut)
    .tool('Bash', { command: 'gh pr merge 13 --squash' }, { text: '' })
    .agent({ type: 'general-purpose', description: 'push it', build: (a) => a.tool('Bash', { command: 'git push origin main' }, cut).tool('Bash', { command: 'git push origin main' }, { text: '' }).end('끝') })
    .end('끝');
  const { index, clock } = await towerOf(f);
  clock.now = T0 + 30 * 60_000;
  const outward = (d) => d.decisions.filter((x) => x.kind === 'push' || x.kind === 'pr');
  const want = {
    ko: ['→ origin · 2번', '→ origin · 강제 · 2번 · 호출이 중간에 끊김', '만들기 요청 · 호출이 중간에 끊김', '합치기 요청 #12 · 호출이 중간에 끊김', '합치기 요청 #13', '→ origin · 호출이 중간에 끊김', '→ origin'],
    en: ['→ origin · 2 times', '→ origin · forced · 2 times · the call was cut off', 'creation requested · the call was cut off', 'merge requested #12 · the call was cut off', 'merge requested #13', '→ origin · the call was cut off', '→ origin'],
  };
  const frozen = (await buildSnapshot(index, { redact: false })).sessions[f.id].flow;
  for (const rows of [outward(liteOf(await index.detail(f.id))), outward(frozen)]) {
    assert.deepEqual(rows.map((x) => [x.kind, x.n ?? null, x.cut === true, !!x.agentId]), [
      ['push', 2, false, false], ['push', 2, true, false], ['pr', null, true, false], ['pr', null, true, false], ['pr', null, false, false], ['push', 1, true, true], ['push', 1, false, true],
    ]);
    assert.ok(rows.every((x) => x.cut === true || !('cut' in x)), 'one that was not cut carries no word of it');
    for (const [lang, said] of Object.entries(want)) {
      setLang(lang);
      assert.deepEqual(rows.map((x) => ledgerWords(x, ledgerOutcome)), said, lang);
    }
    setLang('ko');
    assert.deepEqual(rows.map(ledgerTip), rows.map((x) => (x.cut ? null : t('flow.sent.tip'))));
  }
});

test('a snapshot carries how the calls ended and what the live process waits for, masked or whole: a masked command is still the call it was', async () => {
  const command = `${PUSH} && curl -H "Authorization: Bearer ghp_${'a1B2'.repeat(9)}" https://example.com/hook`;
  for (const mask of [null, (value) => redactDeep(value)]) {
    const f = fake().live('busy').prompt('올려줘');
    f.tick(60_000).tool('Bash', { command }, { text: 'ok', ms: 5000 });
    const { decided, index, clock } = await towerOf(f, { mask });
    decided(f.clock - 5200 - T0, 'allow', { command, toolUseId: f.openedLast });
    clock.now = T0 + 30 * 60_000;
    const one = (await buildSnapshot(index, { redact: mask !== null })).sessions[f.id];
    assert.deepEqual(one.flow.decisions.filter((d) => d.kind === 'approval').map((d) => d.came), [{ what: 'ended', basis: 'observed', line: 1 }], `mask ${mask !== null}`);
    assert.deepEqual([one.awaiting, one.lastLine], [[], 2], `mask ${mask !== null}`);
    assert.equal(JSON.stringify(one).includes('ghp_a1B2'), mask === null);
  }
});
