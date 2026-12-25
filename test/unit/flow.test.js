// The turn index, the decisions ledger and the lite detail (src/core/flow.js, D38): what the page reads of a long session
// without the whole of it, and the routes that serve them (src/server/routes/flow.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, load, growth, tmpDir, T0 } from '../helpers.js';
import { callOutcome } from '../../src/core/outcome.js';
import { buildStory } from '../../src/core/story.js';
import { turnIndex, foldAuto, decisionsOf, liteOf, turnOf, sinceOf } from '../../src/core/flow.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { writeDemo } from '../../src/demo/scenarios.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { buildSnapshot } from '../../src/snapshot/snapshot.js';

const P = '/work/shop-api/';
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const TOKEN = 'test-token-flow-0123456789';

/** A session of a human turn, two automatic ones, a compaction, and a second human turn. */
function fleetOfTurns() {
  const f = fake()
    .prompt('결제 모듈을 고쳐줘').say('먼저 읽습니다.').tool('Read', { file_path: `${P}pay.js` }, { text: 'x' })
    .tool('Edit', { file_path: `${P}pay.js`, old_string: 'a', new_string: 'b' })
    .tool('Edit', { file_path: `${P}ledger.js`, old_string: 'a', new_string: 'b' }, { error: 'File has not been read yet.' })
    .tool('Bash', { command: 'npm test' }, { text: '12 passing' })
    .tool('Bash', { command: 'npm run lint 2>&1 | tail -3' }, { text: 'ok' })
    .end('결제 모듈을 고쳤습니다.')
    .wake('task', { taskId: 'b1', status: 'completed' }).end('백그라운드 작업이 끝났습니다.')
    .wake('remote').end('CI가 통과했습니다.')
    .compact({ preTokens: 150_000 })
    .prompt('테스트를 더 넣어줘').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n1 failing' }).end('하나가 실패합니다.');
  return { f, s: load(f) };
}

test('turnIndex: a task wake carries how the task ended, in the row and in the lite row, so the page can word it', () => {
  const s = load(fake().prompt('a').end('b').wake('task', { taskId: 'b1', status: 'failed' }).end('c').wake('remote').end('d'));
  const story = buildStory(s);
  // The story's turn carries how the task ended as its notice says it (`status`), beside its plain-English words; a turn
  // that carries a status is worded from it, its words left out of the lite row.
  assert.deepEqual([story.turns[1].status, story.turns[1].prompt], ['failed', 'background task failed']);
  assert.equal('status' in story.turns[2], false, 'only a task wake carries a status');
  story.turns[2].status = 'killed';
  story.turns[2].wake = 'task_done';
  const rows = turnIndex(story, { commands: s.commands, seenAt: null });
  assert.deepEqual(rows.map((r) => [r.n, r.wake, r.status ?? null]), [[1, null, null], [2, 'task_done', 'failed'], [3, 'task_done', 'killed']]);
  const lite = liteOf({ id: 'x', story, commands: s.commands, files: [], intents: [], evidenceDetail: {}, jobs: {}, approvals: [], directives: [] });
  assert.deepEqual(lite.story.index.map((r) => [r.prompt ?? null, r.status ?? null]), [['a', null], [null, 'failed'], [null, 'killed']]);
});

test('turnIndex: one row per turn, human turns apart from the ones background work started', () => {
  const { s } = fleetOfTurns();
  const story = buildStory(s);
  const rows = turnIndex(story, { commands: s.commands, seenAt: null });
  assert.equal(rows.length, story.turns.length);
  assert.deepEqual(rows.map((r) => [r.n, r.human, r.wake]), [[1, true, null], [2, false, 'task_done'], [3, false, 'ci_review'], [4, true, null]]);
  assert.deepEqual(rows[0].stats, { tools: 5, edits: 1, errors: 1 });
  assert.equal(rows[0].prompt, '결제 모듈을 고쳐줘');
  assert.equal(rows[0].final.text, '결제 모듈을 고쳤습니다.');
  assert.ok(rows.every((r) => !('steps' in r) && r.phases.every((p) => !('steps' in p))), 'a row carries no steps');
  assert.deepEqual(rows[0].phases.map((p) => [p.title, p.src, p.errors]), [['먼저 읽습니다.', 'narration', 1]]);
});

test('turnIndex: files a turn changed come from its edit steps, a failed edit changed nothing, and at most eight are named', () => {
  const { s } = fleetOfTurns();
  const rows = turnIndex(buildStory(s), { commands: s.commands });
  assert.deepEqual(rows[0].changed, ['pay.js'], 'as the step names it: relative to the session\'s directory');
  assert.deepEqual(rows[1].changed, []);
  const many = fake().prompt('전부 고쳐줘');
  for (let i = 0; i < 12; i += 1) many.tool('Edit', { file_path: `${P}f${i}.js`, old_string: 'a', new_string: 'b' });
  const big = load(many.end('끝'));
  const [row] = turnIndex(buildStory(big), { commands: big.commands });
  assert.equal(row.changed.length, 8);
  assert.equal(row.changedMore, 4);
});

test('turnIndex: checks per turn by line range, a masked check stays masked', () => {
  const { s } = fleetOfTurns();
  const rows = turnIndex(buildStory(s), { commands: s.commands });
  assert.deepEqual(rows[0].checks, [{ cat: 'test', outcome: 'pass' }, { cat: 'lint', outcome: 'masked' }]);
  assert.deepEqual(rows[1].checks, []);
  assert.deepEqual(rows[3].checks, [{ cat: 'test', outcome: 'fail' }]);
});

test('turnIndex: a check denied before it ran is no check on the turn\'s row (as evidence counts it)', () => {
  const f = fake().prompt('ship').tool('Edit', { file_path: `${P}pay.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test' }, { text: 'ok' })
    .tool('Bash', { command: 'npm test && git push --force origin main' }, { error: 'PreToolUse:Bash hook error: [Centaur Tower] force-push' })
    .tool('Bash', { command: 'npm run lint || true' }, { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' })
    .end('끝');
  const s = load(f);
  assert.deepEqual(s.commands.map((c) => c.denied), [false, true, true]);
  assert.deepEqual(turnIndex(buildStory(s), { commands: s.commands })[0].checks, [{ cat: 'test', outcome: 'pass' }]);
});

test('turnIndex: a compaction between turns is on the row after it, with the tokens before it', () => {
  const { s } = fleetOfTurns();
  const rows = turnIndex(buildStory(s), { commands: s.commands });
  assert.equal(rows[3].compactBefore?.preTokens, 150_000);
  assert.equal(rows[3].compactBefore?.trigger, 'auto');
  assert.ok(rows.slice(0, 3).every((r) => r.compactBefore === null));
});

test('turnIndex: turns that moved after the human last looked are unread; none are without a look to compare', () => {
  const { s } = fleetOfTurns();
  const story = buildStory(s);
  const seenAt = story.turns[1].end;
  const rows = turnIndex(story, { commands: s.commands, seenAt });
  assert.deepEqual(rows.map((r) => r.unread), [false, false, true, true]);
  assert.ok(turnIndex(story, { commands: s.commands, seenAt: null }).every((r) => r.unread === false));
});

test('foldAuto: consecutive automatic turns are one row with counts by kind; a lone one and human turns stay', () => {
  const { s } = fleetOfTurns();
  const folded = foldAuto(turnIndex(buildStory(s), { commands: s.commands }));
  assert.deepEqual(folded.map((r) => (r.auto ? ['auto', r.from, r.to, r.count, r.byKind] : ['turn', r.n])), [['turn', 1], ['auto', 2, 3, 2, { task_done: 1, ci_review: 1 }], ['turn', 4]]);
  const lone = fake().prompt('a').end('b').wake('task').end('c').prompt('d').end('e');
  const ls = load(lone);
  assert.deepEqual(foldAuto(turnIndex(buildStory(ls), { commands: ls.commands })).map((r) => (r.auto ? 'auto' : r.n)), [1, 2, 3]);
  // The folded row keeps what a reader must not miss: errors, edits, and whether any of them is unread.
  const errs = fake().prompt('a').end('b').wake('task').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).end('c').wake('remote').end('d');
  const es = load(errs);
  const story = buildStory(es);
  const [, auto] = foldAuto(turnIndex(story, { commands: es.commands, seenAt: story.turns[1].end }));
  assert.deepEqual([auto.auto, auto.stats.errors, auto.unread], [true, 1, true]);
});

test('foldAuto counts the turns a background task woke by how it ended, under the keys of their words (web/js/words.js wakeLabel), each worded on the page', async () => {
  const f = fake().prompt('a').end('b').wake('task', { taskId: 'b1', status: 'failed' }).end('c').wake('task', { taskId: 'b2', status: 'failed' }).end('d')
    .wake('task', { taskId: 'b3', status: 'killed' }).end('e').wake('task', { taskId: 'b4', status: 'completed' }).end('f').wake('peer').end('g');
  const s = load(f);
  const [, fold] = foldAuto(turnIndex(buildStory(s), { commands: s.commands }));
  assert.deepEqual(fold.byKind, { 'task_done.failed': 2, 'task_done.update': 1, task_done: 1, peer: 1 });
  // The page's fold row words each count (web/js/flow.js FoldRow): in both languages, never in the words of a task that finished.
  const { t, setLang } = await import('../../web/js/i18n.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const k of Object.keys(fold.byKind)) assert.notEqual(t(`flow.kind.${k}`), `flow.kind.${k}`, `${lang}: ${k}`);
    assert.notEqual(t('flow.kind.task_done.failed'), t('flow.kind.task_done'));
    assert.notEqual(t('flow.kind.task_done.update'), t('flow.kind.task_done'));
  }
  setLang('ko');
});

test('foldAuto counts a subagent\'s hand-backs apart from other messages, each worded on the page; what happened since counts both as messages', async () => {
  const f = fake().prompt('a').end('b').wake('peer', { handback: true, from: 'a1' }).end('c').wake('peer', { handback: true, from: 'a1' }).end('d').wake('peer').end('e');
  const s = load(f);
  const [, fold] = foldAuto(turnIndex(buildStory(s), { commands: s.commands }));
  assert.deepEqual(fold.byKind, { 'peer.handback': 2, peer: 1 });
  assert.equal(sinceOf(s, null).turns.auto.peer, 3);
  const { t, setLang } = await import('../../web/js/i18n.js');
  setLang('en');
  assert.equal(t('flow.kind.peer.handback'), 'subagent result');
  setLang('ko');
  assert.equal(t('flow.kind.peer.handback'), '서브에이전트 결과');
});

test('decisionsOf: prompts, steers, directives with their states, withdrawn approvals with the reason, pins, questions and plans', () => {
  const f = fake().prompt('importer를 만들어줘').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: 'CSV만 지원하면 돼', origin: { kind: 'human' } } });
  f.tool('AskUserQuestion', { questions: [{ question: '엑셀도 지원할까요?', header: '형식', options: [{ label: '예' }, { label: '아니요' }], multiSelect: false }] }, { text: 'User answered: 아니요' })
    .tool('ExitPlanMode', { plan: '1. 파서\n2. 테스트' }, { text: 'User has approved your plan.' })
    .end('끝났습니다.')
    .compact({ preTokens: 120_000 })
    .prompt('다음으로 넘어가자').end('네.');
  const s = load(f);
  const story = buildStory(s);
  const directives = [
    { id: 'd1', text: '테스트도 돌려줘', when: 'now', status: 'delivered', queuedAt: T0 + 1000, deliveredAt: T0 + 2000, rev: 1 },
    { id: 'd2', text: '끝나면 문서도', when: 'turnEnd', status: 'held', heldWhy: 'unknown_end', queuedAt: T0 + 3000, rev: 2 },
  ];
  const approvalsDecided = [
    { id: 'a1', tool: 'Bash', rule: 'force-push', decision: 'withdrawn', note: 'timeout', requestedAt: T0 + 4000, decidedAt: T0 + 5000, head: 'git push -f', length: 11, lines: 1 },
    { id: 'a2', tool: 'Bash', rule: 'rm-rf', decision: 'deny', decidedBy: 'page', note: 'no', requestedAt: T0 + 6000, decidedAt: T0 + 7000, head: 'rm -rf /', length: 8, lines: 1 },
  ];
  const northStar = { text: '결제 모듈을 안정화한다', source: 'pinned', updatedAt: T0 + 8000 };
  const list = decisionsOf({ intents: s.intents, story, directives, approvalsDecided, northStar });
  const kinds = list.map((d) => d.kind);
  for (const k of ['prompt', 'steer', 'directive', 'queued', 'approval', 'north', 'question', 'plan', 'compact']) assert.ok(kinds.includes(k), `has ${k}: ${kinds}`);
  assert.deepEqual(list.filter((d) => d.kind === 'prompt').map((d) => d.text), ['importer를 만들어줘', '다음으로 넘어가자']);
  assert.equal(list.find((d) => d.kind === 'steer').text, 'CSV만 지원하면 돼');
  assert.deepEqual(list.filter((d) => d.kind === 'directive' || d.kind === 'queued').map((d) => [d.kind, d.outcome, d.reason ?? null]), [['directive', 'delivered', null], ['queued', 'held', 'unknown_end']]);
  const withdrawn = list.find((d) => d.kind === 'approval' && d.outcome === 'withdrawn');
  assert.deepEqual([withdrawn.text, withdrawn.reason], ['git push -f', 'timeout']);
  assert.equal(list.find((d) => d.kind === 'approval' && d.outcome === 'deny').reason, null, 'a denial\'s note is the human\'s words, not a reason code');
  assert.equal(list.find((d) => d.kind === 'north').text, '결제 모듈을 안정화한다');
  assert.equal(list.find((d) => d.kind === 'question').outcome, 'answered');
  assert.equal(list.find((d) => d.kind === 'plan').outcome, 'approved');
  assert.equal(list.find((d) => d.kind === 'compact').tokens, 120_000);
  assert.deepEqual(list.map((d) => d.ts), [...list.map((d) => d.ts)].sort((a, b) => (a ?? 0) - (b ?? 0)), 'in time order');
  assert.equal(list.find((d) => d.kind === 'steer').ref, 1, 'ref is the turn it happened in');
  // A first prompt is not a pin: no north entry for a north star the tower took from it.
  assert.ok(!decisionsOf({ intents: s.intents, story, directives: [], approvalsDecided: [], northStar: { ...northStar, source: 'first-prompt' } }).some((d) => d.kind === 'north'));
});

test('decisionsOf: an approval the gate stepped aside from (gate.whenUnwatched "pass") comes to "passed", with its reason; ask\'s withdrawal stays withdrawn', () => {
  const s = load(fake().prompt('배포해').end('네.'));
  const story = buildStory(s);
  const decided = (note, at) => ({ id: note, tool: 'Bash', rule: 'force-push', decision: 'withdrawn', note, requestedAt: T0 + at, decidedAt: T0 + at, head: 'git push -f', length: 11, lines: 1 });
  const list = decisionsOf({ intents: s.intents, story, directives: [], approvalsDecided: [decided('passed', 4000), decided('unwatched', 5000)], northStar: null });
  assert.deepEqual(list.filter((d) => d.kind === 'approval').map((d) => [d.id, d.outcome, d.reason]), [['passed', 'passed', 'passed'], ['unwatched', 'withdrawn', 'unwatched']]);
});

test('decisionsOf: a directive a Stop hook delivered is in the ledger once, in the turn it continued', () => {
  const f = fake().prompt('요약을 써줘').end('요약을 썼습니다.').stopFeedback('mq3z-7f2a91c4d0', '배포 전 확인 사항을 넣어줘').say('덧붙입니다.').end('덧붙였습니다.');
  const s = load(f);
  const story = buildStory(s);
  const alone = decisionsOf({ intents: s.intents, story, directives: [], approvalsDecided: [], northStar: null }).filter((d) => d.kind === 'directive');
  assert.deepEqual(alone.map((d) => [d.text, d.outcome, d.ref]), [['배포 전 확인 사항을 넣어줘', 'delivered', 1]]);
  const both = decisionsOf({ intents: s.intents, story, directives: [{ id: 'mq3z-7f2a91c4d0', text: '배포 전 확인 사항을 넣어줘', when: 'turnEnd', status: 'delivered', queuedAt: T0, rev: 1 }], approvalsDecided: [], northStar: null });
  assert.equal(both.filter((d) => d.kind === 'queued' || d.kind === 'directive').length, 1, 'the desk\'s item and the story\'s phase are one entry');
});

/** Two turns: the second starts at line 40 and a minute after the first, and a directive was read in it. */
const TWO_TURNS = { turns: [
  { n: 1, line: 0, start: T0, human: true, prompt: '첫 번째 요청', phases: [] },
  { n: 2, line: 40, start: T0 + 60_000, human: true, prompt: '두 번째 요청', phases: [{ src: 'directive', directives: ['d1'], start: T0 + 70_000, line: 44, text: '테스트부터' }] },
] };
/** The turn of each entry of a kind and how it is known, over those two turns; an entry known by a line has no key at all. */
const placed = (given, ...kinds) => decisionsOf({ story: TWO_TURNS, ...given }).filter((d) => kinds.includes(d.kind)).map((d) => ('refBy' in d ? [d.kind, d.ref, d.refBy] : [d.kind, d.ref]));

test('decisionsOf: a turn matched by a time says so (`refBy`) — a subagent\'s push, merge and opening, a link without a line, a stop, a north star — and a turn known by a line does not', () => {
  const [first, second] = [T0 + 10_000, T0 + 75_000];
  const intents = [{ ts: T0, line: 0, text: '첫 번째 요청' }, { ts: T0 + 65_000, line: 41, text: '하나 더', queued: true }];
  assert.deepEqual(placed({ intents, directives: [{ id: 'd1', when: 'now', status: 'delivered', text: '테스트부터', deliveredAt: T0 + 70_000 }] }, 'prompt', 'steer', 'directive'), [['prompt', 1], ['steer', 2], ['directive', 2]]);
  const sent = (kind, more) => ({ ts: second, ok: true, denied: false, outbound: [{ kind, remote: 'origin', branch: 'main' }], ...more });
  assert.deepEqual(placed({ commands: ['push', 'pr_create', 'pr_merge'].map((k) => sent(k, { line: 45 })) }, 'push', 'pr'), [['push', 2], ['pr', 2], ['pr', 2]]);
  assert.deepEqual(placed({ sentByAgents: ['push', 'pr_create', 'pr_merge'].map((k) => sent(k, { agentId: 'a1' })) }, 'push', 'pr'), [['push', 2, 'time'], ['pr', 2, 'time'], ['pr', 2, 'time']]);
  assert.deepEqual(placed({ prs: [{ number: 7, repo: 'o/r', t: second, l: 45 }, { number: 8, repo: 'o/r', t: second }] }, 'pr'), [['pr', 2], ['pr', 2, 'time']]);
  assert.deepEqual(placed({ stop: { id: 's1', status: 'armed', requestedAt: second }, northStar: { source: 'pinned', text: '느린 곳부터', updatedAt: first } }, 'stop', 'north'), [['north', 1, 'time'], ['stop', 2, 'time']]);
  // No turn at that time, or no time: nothing was matched, so nothing is said of how.
  assert.deepEqual(placed({ stop: { id: 's1', status: 'armed', requestedAt: T0 - 1 }, northStar: { source: 'pinned', text: '느린 곳부터' }, sentByAgents: [sent('push', { ts: T0 - 1, agentId: 'a1' })],
    directives: [{ id: 'd2', when: 'now', status: 'pending', text: '아직', queuedAt: second }] }, 'stop', 'north', 'push', 'directive').sort(), [['directive', null], ['directive', 2], ['north', null], ['push', null], ['stop', null]]);
});

test('decisionsOf: an approval stands in the turn of its call where that call was found in the session\'s own record, and only a call found by its id leaves the turn unmarked', () => {
  // Asked while the clock was in the second turn, about a call at line 5, in the first.
  const asked = (more) => placed({ approvalsDecided: [{ id: 'ap1', decision: 'allow', head: 'npm publish', requestedAt: T0 + 61_000, decidedAt: T0 + 62_000, ...more }] }, 'approval');
  const ended = (basis) => ({ came: { what: 'ended', basis, line: 5 } });
  assert.deepEqual(asked(), [['approval', 2, 'time']], 'no call found: the time it was asked at');
  assert.deepEqual(asked({ came: { what: 'unseen', basis: null, why: 'no_call' } }), [['approval', 2, 'time']]);
  assert.deepEqual(asked(ended('observed')), [['approval', 1]], 'the call the hook named: its turn, not the one the time gives');
  assert.deepEqual(asked(ended('inferred')), [['approval', 1, 'time']], 'the one call with the same text: its turn, still an inference');
  assert.deepEqual(asked({ came: { what: 'unseen', basis: null, why: 'no_end', line: 5 } }), [['approval', 1, 'time']], 'a call whose end nobody can tell says no more how it was found');
  assert.deepEqual(asked({ ...ended('observed'), agentId: 'a1' }), [['approval', 2, 'time']], 'a subagent\'s call has a line of another record');
  assert.deepEqual(asked({ requestedAt: T0 - 1, decidedAt: T0 - 1 }), [['approval', null]]);
});

test('an approval whose call the hook named stands in that call\'s turn unmarked while the call still runs, and marked once nothing says how it ended; ARCHITECTURE grades both so (D116)', () => {
  const command = 'git push --force origin main';
  const f = fake().prompt('올려줘').tool('Bash', { command }, { pending: true });
  const request = { id: 'ap1', sessionId: f.id, tool: 'Bash', command, toolUseId: f.openedLast, agentId: null, requestedAt: T0 + 1000, decidedAt: T0 + 1500, decision: 'allow' };
  const session = load(f);
  const story = buildStory(session);
  const graded = (over, process) => {
    const came = callOutcome({ ...request, ...over }, session, process);
    const row = decisionsOf({ story, approvalsDecided: [{ ...request, ...over, came }] }).find((d) => d.kind === 'approval');
    return [came.why ?? came.what, row.ref, 'refBy' in row ? row.refBy : 'known'];
  };
  const live = { alive: true, liveSince: T0 - 60_000 };
  assert.deepEqual(graded({}, live), ['open', 1, 'known'], 'allowed a moment ago: the call is known by its id, and still runs');
  assert.deepEqual(graded({}, { alive: false }), ['no_end', 1, 'time']);
  assert.deepEqual(graded({ toolUseId: null }, live), ['open', 1, 'time'], 'found by its text');
  const doc = fs.readFileSync(path.join(WEB, '..', 'docs', 'ARCHITECTURE.md'), 'utf8').split(/\r?\n/);
  const grade = doc.find((l) => l.includes('| 요청 → 턴 |'))?.split(' | ')[3] ?? '';
  const [known, inferred] = [/관측[^.]*/, /추정[^.]*/].map((re) => re.exec(grade)?.[0] ?? '');
  assert.ok(known.includes('`open`') && !known.includes('`no_end`'), grade);
  assert.ok(inferred.includes('`no_end`') && !inferred.includes('`open`'), grade);
});

test('liteOf: a prompt whose row is on the page is in the ledger once, however long it is; an older one is in it once too', () => {
  // The row keeps the first 300 characters, the ledger the first 240: past 240 the two clipped texts differ, and a long
  // prompt was listed twice (the page puts the human rows in the ledger beside the decisions).
  const lengths = [120, 240, 241, 299, 300, 301, 316, 1000];
  let f = fake();
  for (const [i, n] of lengths.entries()) f = f.prompt(`${i}번 요청: ${'가나다라마바사 '.repeat(200)}`.slice(0, n)).end('네.');
  const s = load(f);
  const story = buildStory(s);
  const detail = { id: 'long-prompts', story, commands: s.commands, files: [], intents: s.intents, evidenceDetail: {}, jobs: {}, approvals: [], directives: [] };
  assert.deepEqual(story.turns.map((t) => t.prompt.length), lengths);
  const prompts = (lite) => lite.decisions.filter((d) => d.kind === 'prompt');
  const listed = (lite) => {
    const rows = lite.story.index.filter((r) => r.human && r.prompt).map((r) => r.n);
    return [...rows, ...prompts(lite).map((d) => d.ref)].sort((a, b) => a - b);
  };
  const all = liteOf(detail);
  assert.deepEqual(prompts(all), [], 'every prompt is on the page as its row');
  assert.deepEqual(listed(all), [1, 2, 3, 4, 5, 6, 7, 8], 'each prompt once');
  const paged = liteOf(detail, { limit: 3 });
  assert.deepEqual(prompts(paged).map((d) => d.ref), [1, 2, 3, 4, 5], 'the turns before the page are in the ledger');
  assert.deepEqual(listed(paged), [1, 2, 3, 4, 5, 6, 7, 8], 'each prompt once');
  // Another prompt of the same turn that only starts like the row's is a decision of its own (a steer is not a prompt).
  const other = liteOf({ ...detail, intents: [...s.intents, { ...s.intents[6], text: '전혀 다른 요청', line: s.intents[6].line }] });
  assert.deepEqual(prompts(other).map((d) => [d.ref, d.text]), [[7, '전혀 다른 요청']]);
});

test('turnIndex grows linearly over two thousand turns', () => {
  const build = (turns) => {
    const f = fake();
    for (let i = 0; i < turns; i += 1) {
      if (i % 3) f.wake('task').tool('Read', { file_path: `${P}r${i}.js` }, { text: 'x' }).end('끝');
      else f.prompt(`요청 ${i}`).tool('Edit', { file_path: `${P}f${i}.js`, old_string: 'a', new_string: 'b' }).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('완료');
    }
    const s = load(f);
    const story = buildStory(s);
    const input = story.turns;
    input.story = story;
    input.commands = s.commands;
    return input;
  };
  const large = build(2000);
  const small = build(500);
  const r = growth(large, small, (input) => foldAuto(turnIndex(input.story, { commands: input.commands, seenAt: T0 })));
  assert.ok(r.ok, r.detail);
});

/** The demo fleet in a tower of its own. */
async function demoTower(t) {
  const root = path.join(tmpDir('centaur-demo-'), 'claude');
  const state = new State(tmpDir('centaur-home-'), () => T0);
  const desk = new Desk({ state, clock: () => T0 });
  writeDemo(root, desk, state, T0);
  const index = new Index({ roots: [root], state, desk, now: () => T0, isAlive: () => true, procStartOf: () => null });
  await index.scan();
  const tower = createTower({ index, state, desk, webDir: WEB, token: TOKEN });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const api = (p) => fetch(base + p, { headers: { 'x-centaur-token': TOKEN } });
  const long = index.overview().sessions.find((r) => r.id.startsWith('10101010'));      // the long day in a worktree
  return { index, api, long, desk, state };
}

test('liteOf: the demo\'s sixty-turn session costs at most a fifth of its full detail, with no commands', async (t) => {
  const { index, long } = await demoTower(t);
  const full = await index.detail(long.id);
  assert.ok(full.story.turns.length >= 60, `${full.story.turns.length} turns`);
  const lite = liteOf(full);
  const fullBytes = Buffer.byteLength(JSON.stringify(full));
  const liteBytes = Buffer.byteLength(JSON.stringify(lite));
  assert.ok(liteBytes <= fullBytes * 0.2, `${liteBytes} of ${fullBytes} bytes (${(100 * liteBytes / fullBytes).toFixed(1)}%)`);
  assert.equal(lite.commands, undefined);
  assert.equal(lite.story.turns, undefined);
  assert.equal(lite.story.index.length, full.story.turns.length);
  assert.deepEqual(lite.story.last, full.story.turns.at(-1));
  assert.equal(lite.story.total, full.story.turns.length);
  for (const key of ['id', 'title', 'status', 'context', 'seenAt', 'northStarFull', 'directives', 'approvalsDecided', 'resume', 'file', 'version', 'lines']) assert.ok(key in lite, `lite keeps ${key}`);
  assert.ok(['state', 'checks', 'last', 'editsAfter'].every((k) => k in lite.evidence));
  // What the page does not read, or reads elsewhere in the lite detail (usage holds the tokens, northStarFull the pin).
  for (const key of ['tools', 'tokens', 'intent', 'northStar', 'score']) assert.ok(!(key in lite), `lite leaves out ${key}`);
  // Not every check run: the latest of each kind, in the order they ran — what the state rests on is one of them.
  const runs = full.evidenceDetail.runs;
  const latest = runs.filter((r, i) => !runs.slice(i + 1).some((later) => later.category === r.category));
  assert.ok(runs.length > latest.length, `${runs.length} runs, ${latest.length} kinds`);
  assert.deepEqual(lite.evidence.runs, latest);
  assert.ok(lite.files.length <= 50);
  assert.ok(Array.isArray(lite.decisions) && lite.decisions.length > 0);
  assert.ok(lite.jobs.counts && Array.isArray(lite.jobs.runs) && lite.jobs.runs.every((r) => !('phases' in r)), 'jobs: counts and run heads');
});

test('liteOf names the run an unclear state rests on, by the rule attention names it: not a stale masked run, not one that ran elsewhere', async () => {
  const { evidenceFor } = await import('../../src/core/evidence.js');
  const { attentionFor } = await import('../../src/core/attention.js');
  const s = fake()
    .prompt('린트 돌려줘')
    .tool('Bash', { command: 'npx eslint . | tee lint.log' }, { stdout: '' })        // lint, masked, before any change
    .say('돌렸습니다.')
    .prompt('결제 오류 고쳐줘')
    .tool('Edit', { file_path: '/work/shop-api/src/pay.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test 2>&1 | tail -5' }, { stdout: 'ok' })         // test, masked, after the change: the one
    .tool('Bash', { command: 'cd ../other && npm test | tail -3' }, { stdout: 'ok' }) // test, masked, in another tree: decides nothing
    .say('고쳤습니다.');
  const session = load(s);
  const ev = evidenceFor(session);
  assert.equal(ev.state, 'unclear');
  const lite = liteOf({ story: { turns: [] }, evidenceDetail: ev });
  assert.equal(lite.evidence.unclearRun?.cmd, 'npm test 2>&1 | tail -5');
  assert.ok(ev.runs.at(-1).elsewhere && ev.runs.at(-1).category === 'test', 'the last test ran in another tree');
  const said = attentionFor(session, { state: 'your_turn', reason: 'turn_done', since: 0 }, { evidence: ev }).find((a) => a.code === 'unclear');
  assert.equal(said?.text, lite.evidence.unclearRun.cmd, 'the deck and the attention signal name the same run');
  // Not unclear: no run is named.
  assert.equal(liteOf({ story: { turns: [] }, evidenceDetail: { ...ev, state: 'verified' } }).evidence.unclearRun, null);
});

test('liteOf pages the index: the latest rows first, older ones with before=n', async (t) => {
  const { index, long } = await demoTower(t);
  const full = await index.detail(long.id);
  const total = full.story.turns.length;
  const page = liteOf(full, { limit: 20 });
  assert.deepEqual([page.story.index.length, page.story.index[0].n, page.story.index.at(-1).n, page.story.more], [20, total - 19, total, true]);
  const older = liteOf(full, { limit: 20, before: page.story.index[0].n });
  assert.deepEqual([older.story.index.at(-1).n, older.story.index.length], [total - 20, 20]);
  const first = liteOf(full, { limit: 20, before: 5 });
  assert.deepEqual([first.story.index.map((r) => r.n), first.story.more], [[1, 2, 3, 4], false]);
});

test('turnOf: the whole turn by its number, or null', async (t) => {
  const { index, long } = await demoTower(t);
  const full = await index.detail(long.id);
  assert.deepEqual(turnOf(full, 3), full.story.turns.find((x) => x.n === 3));
  assert.equal(turnOf(full, 9999), null);
  assert.equal(turnOf(full, 'x'), null);
  assert.equal(turnOf(null, 1), null);
});

test('turnOf: turn 0, the work before the first prompt of a resumed or continued session, opens like any other (SCALE-2)', () => {
  const f = fake().say('이전 대화에서 이어 갑니다.').tool('Read', { file_path: `${P}pay.js` }, { text: 'x' }).tool('Bash', { command: 'npm test' }, { text: 'ok' })
    .end('이어서 끝냈습니다.').prompt('이제 문서도').end('문서를 고쳤습니다.');
  const story = buildStory(load(f));
  assert.deepEqual(story.turns.map((x) => [x.n, x.human]), [[0, false], [1, true]], 'the story numbers the work before the first prompt 0');
  const detail = { story };
  assert.equal(turnOf(detail, 0), story.turns[0]);
  assert.equal(turnOf(detail, '0'), story.turns[0], 'as the route gives it');
  assert.equal(turnOf(detail, 1), story.turns[1]);
  assert.equal(turnOf(detail, -1), null);
  assert.equal(turnOf({ story: buildStory(load(fake().prompt('go').end('ok'))) }, 0), null, 'a session that starts with a prompt has no turn 0');
});

test('routes: turn 0 is served like any other turn, not refused as unknown (SCALE-2)', async (t) => {
  const f = fake().say('이전 대화에서 이어 갑니다.').tool('Read', { file_path: `${P}pay.js` }, { text: 'x' }).end('이어서 끝냈습니다.').prompt('이제 문서도').end('문서를 고쳤습니다.').live('idle');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => f.clock);
  const desk = new Desk({ state, clock: () => f.clock });
  const index = new Index({ roots: [root], state, desk, now: () => f.clock, isAlive: () => true, procStartOf: () => null });
  await index.scan();
  const tower = createTower({ index, state, desk, webDir: WEB, token: TOKEN });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const get = (n) => fetch(`http://127.0.0.1:${tower.server.address().port}/api/sessions/${f.id}/turns/${n}`, { headers: { 'x-centaur-token': TOKEN } });
  const zero = await get(0);
  assert.equal(zero.status, 200);
  assert.deepEqual([(await zero.json()).n, (await (await get(1)).json()).n], [0, 1]);
});

test('routes: lite detail, one turn (404 turn_unknown), the commands', async (t) => {
  const { api, long, index } = await demoTower(t);
  const full = await index.detail(long.id);
  const lite = await (await api(`/api/sessions/${long.id}/lite`)).json();
  assert.equal(lite.id, long.id);
  assert.equal(lite.story.index.length, Math.min(400, full.story.turns.length));
  // For the info sheet: how big the transcript is on disk, and what the session registry says of its process.
  assert.equal(lite.size, (await import('node:fs')).statSync(full.file).size);
  assert.deepEqual(Object.keys(lite.process ?? {}).sort(), ['alive', 'checked', 'pid']);
  const older =await (await api(`/api/sessions/${long.id}/lite?before=10`)).json();
  assert.deepEqual(older.story.index.map((r) => r.n), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const turn = await api(`/api/sessions/${long.id}/turns/2`);
  assert.equal(turn.status, 200);
  assert.deepEqual(await turn.json(), JSON.parse(JSON.stringify(full.story.turns[1])));
  const missing = await api(`/api/sessions/${long.id}/turns/99999`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'turn_unknown');
  assert.equal((await api(`/api/sessions/${long.id}/turns/abc`)).status, 404);
  const commands = await (await api(`/api/sessions/${long.id}/commands`)).json();
  assert.equal(commands.length, full.commands.length);
  assert.equal((await api('/api/sessions/nope/lite')).status, 404);
  const anon = await fetch(new URL(`/api/sessions/${long.id}/lite`, (await api('/api/overview')).url));
  assert.equal(anon.status, 401, 'the routes need the page\'s token');
});

test('routes: the subagents and the background work of a session, without the rest of its detail', async (t) => {
  const { api, index } = await demoTower(t);
  const withAgents = index.overview().sessions.find((r) => r.id.startsWith('22222222'));     // the demo session with subagents
  const full = await index.detail(withAgents.id);
  assert.ok(full.agents.length > 0, 'the session has subagents');
  const res = await api(`/api/sessions/${withAgents.id}/agents`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify({ agents: full.agents, background: full.background })));
  assert.ok(Buffer.byteLength(text) < Buffer.byteLength(JSON.stringify(full)) / 4, 'a part of the detail');
  assert.equal((await api('/api/sessions/nope/agents')).status, 404);
  const anon = await fetch(new URL(`/api/sessions/${withAgents.id}/agents`, (await api('/api/overview')).url));
  assert.equal(anon.status, 401, 'the route needs the page\'s token');
});

test('the overview carries approval heads, never a whole command', async (t) => {
  const root = tmpDir('centaur-claude-');
  const f = fake().prompt('배포해줘').end('대기');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => T0);
  const desk = new Desk({ state, clock: () => T0 });
  const index = new Index({ roots: [root], state, desk, now: () => T0, isAlive: () => true });
  await index.scan();
  const command = `echo ${'x'.repeat(60_000)}`;
  desk.requestApproval({ sessionId: f.id, tool: 'Bash', command, segment: command, rule: 'r', why: 'w', cwd: '/w', timeoutSec: 600 });
  const overview = index.overview();
  assert.equal(overview.approvals.length, 1);
  assert.equal(overview.approvals[0].command, undefined);
  assert.equal(overview.approvals[0].length, command.length);
  assert.ok(Buffer.byteLength(JSON.stringify(overview)) < 50_000);
});

test('the snapshot carries the turn index and the ledger, masked, and the page reads turns from its embedded detail', async (t) => {
  const { index, long } = await demoTower(t);
  const data = await buildSnapshot(index, { redact: true });
  const d = data.sessions[long.id];
  assert.equal(d.flow.index.length, d.story.turns.length);
  assert.ok(Array.isArray(d.flow.decisions));
  // The page's data layer, in snapshot mode (web/js/api.js), with no server.
  const noop = () => {};
  globalThis.window = {
    __CENTAUR_SNAPSHOT__: JSON.parse(JSON.stringify(data)),
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  const { api } = await import('../../web/js/api.js');
  const lite = await api.lite(long.id);
  assert.equal(lite.story.index.length, d.story.turns.length);
  assert.deepEqual(lite.story.last, d.story.turns.at(-1));
  assert.deepEqual(await api.turn(long.id, 2), d.story.turns[1]);
  await assert.rejects(api.turn(long.id, 99999), (e) => e.status === 404);
  assert.equal((await api.commands(long.id)).length, d.commands.length);
  assert.deepEqual(await api.jobs(long.id), d.jobs, 'jobs answer from the embedded detail');
  assert.deepEqual(await api.agents(long.id), { agents: d.agents, background: d.background }, 'and the subagents with the background work');
  await assert.rejects(api.workspace(long.id), (e) => e.status === 404, 'a snapshot has no workspace');
  await assert.rejects(api.lite('no-such-session'), (e) => e.status === 404);
});

/**
 * The page's own modules, in Node (none of these tests renders): the browser globals they bind to at import, stubbed
 * where an earlier test has not already put them there.
 */
async function pageModules() {
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  const flow = await import('../../web/js/flow.js');
  const approvals = await import('../../web/js/approvals.js');
  const pending = await import('../../web/js/pending.js');
  return { ...flow, ...approvals, ...pending };
}

test('page: the turn list folds a run of automatic turns into one entry until it is opened; human-only lists the human turns', async () => {
  const { entriesOf } = await pageModules();
  const rows = [
    { n: 1, human: true }, { n: 2, human: false }, { n: 3, human: false, compactBefore: { preTokens: 9 } }, { n: 4, human: false }, { n: 5, human: true },
  ];
  const folds = [{ from: 2, to: 4, count: 3, byKind: { task: 3 } }];
  const shut = entriesOf(rows, folds);
  assert.deepEqual(shut.map((e) => (e.row ? e.row.n : `f${e.fold.from}`)), [1, 'f2', 5]);
  const open = entriesOf(rows, folds, { opened: new Set([2]) });
  assert.deepEqual(open.map((e) => e.row.n), [1, 2, 3, 4, 5]);
  assert.equal(open[1].fold.from, 2, 'the first row of an opened fold carries the fold, so its head can be drawn above it');
  assert.equal(open[2].row.compactBefore.preTokens, 9);
  assert.deepEqual(entriesOf(rows, folds, { humanOnly: true }).map((e) => e.row.n), [1, 5]);
  assert.deepEqual(entriesOf(rows, folds, { humanOnly: true, opened: new Set([2]) }).map((e) => e.row.n), [1, 5]);
  assert.deepEqual(entriesOf([], null), []);
});

test('page: the rows a list holds keep every row when the lite detail\'s window moves on, its own rows being the freshest', async () => {
  const { pageRows } = await pageModules();
  const row = (n, v = 'old') => ({ n, v });
  const span = (a, b, v) => Array.from({ length: b - a + 1 }, (_, i) => row(a + i, v));
  // The reader paged back: turns 1–2 from the older page, 3–6 from the lite detail.
  const held = pageRows({ rows: span(1, 2), folds: [{ from: 1, to: 2 }] }, span(3, 6, 'own'), [{ from: 5, to: 6 }]);
  assert.deepEqual(held.rows.map((r) => r.n), [1, 2, 3, 4, 5, 6]);
  // A new turn: the window is 4–7. Turn 3 is kept from what the list held; 4–7 are the detail's.
  const next = pageRows(held, span(4, 7, 'new'), [{ from: 5, to: 7 }]);
  assert.deepEqual(next.rows.map((r) => [r.n, r.v]), [[1, 'old'], [2, 'old'], [3, 'own'], [4, 'new'], [5, 'new'], [6, 'new'], [7, 'new']]);
  assert.deepEqual(next.folds, [{ from: 1, to: 2 }, { from: 5, to: 7 }], 'a fold the window covers is the detail\'s');
  assert.deepEqual(pageRows(null, span(1, 2, 'own')).rows.map((r) => r.n), [1, 2]);
  assert.deepEqual(pageRows(held, []).rows.map((r) => r.n), [1, 2, 3, 4, 5, 6], 'an empty window keeps what was held');
});

test('page: the ledger lists each prompt once after the reader paged back, known by its turn and line, never by its words', async () => {
  const { ledgerOf, pageRows } = await pageModules();
  // Eight prompts. Turns 2 and 7 say the same words; turn 4's is longer than either clipping, so its row and its
  // decision carry different texts.
  const words = ['첫 요청', '계속해줘', '세 번째 요청', `네 번째 요청: ${'가나다라마바사 '.repeat(60)}`, '다섯 번째 요청', '여섯 번째 요청', '계속해줘', '여덟 번째 요청'];
  let f = fake();
  for (const w of words) f = f.tick(60_000).prompt(w).end('네.');
  const s = load(f);
  const story = buildStory(s);
  const detail = { id: 'paged', story, commands: s.commands, files: [], intents: s.intents, evidenceDetail: {}, jobs: {}, approvals: [], directives: [] };
  // The lite detail's window is turns 6–8, and its decisions carry the prompts of turns 1–5.
  const lite = liteOf(detail, { limit: 3 });
  assert.deepEqual(lite.story.index.map((r) => r.n), [6, 7, 8]);
  const prompts = (list) => list.filter((x) => x.kind === 'prompt').map((x) => x.ref);
  assert.deepEqual(prompts(ledgerOf(lite.decisions, lite.story.index)), [1, 2, 3, 4, 5, 6, 7, 8], 'before paging back');
  // '이전 턴' reads turns 3–5 into the list; the lite detail's decisions still carry them.
  const older = liteOf(detail, { limit: 3, before: 6 });
  assert.deepEqual(older.story.index.map((r) => r.n), [3, 4, 5]);
  const held = pageRows({ rows: older.story.index, folds: older.story.folds }, lite.story.index, lite.story.folds);
  const ledger = ledgerOf(lite.decisions, held.rows);
  assert.deepEqual(prompts(ledger), [1, 2, 3, 4, 5, 6, 7, 8], 'each prompt once after paging back');
  assert.deepEqual(ledger.filter((x) => x.ref === 2 || x.ref === 7).map((x) => [x.ref, x.text]), [[2, '계속해줘'], [7, '계속해줘']], 'two prompts with the same words are two prompts');
  // The rows' entries are the ones listed for the turns they hold: a prompt is a row's when its line is the row's.
  assert.deepEqual(ledger.filter((x) => x.kind === 'prompt' && x.ref >= 3).map((x) => x.line), held.rows.map((r) => r.line));
  // Every other decision stays, a prompt without a line is known by its turn, and nothing is dropped without a row.
  const steer = { ts: T0, kind: 'steer', line: held.rows[0].line, text: '잠깐, 테스트부터', ref: 3 };
  const unlined = { ts: T0, kind: 'prompt', text: '세 번째 요청', ref: 3 };
  assert.deepEqual(ledgerOf([steer, unlined], held.rows).filter((x) => x.ref === 3).map((x) => x.kind), ['steer', 'prompt']);
  assert.equal(ledgerOf([steer, unlined], held.rows).filter((x) => x.kind === 'prompt' && x.ref === 3).length, 1);
  assert.deepEqual(ledgerOf(lite.decisions, []).filter((x) => x.kind === 'prompt').map((x) => x.ref), [1, 2, 3, 4, 5]);
  assert.deepEqual(ledgerOf(null, null), []);
  // A prompt that was only an image has a row like any other, whichever of the two holds it.
  const image = load(fake().prompt([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]).end('네.').prompt('고쳐줘').end('네.'));
  const wordless = liteOf({ ...detail, story: buildStory(image), commands: image.commands, intents: image.intents }, { limit: 1 });
  assert.deepEqual(prompts(ledgerOf(wordless.decisions, wordless.story.index)), [1, 2], 'before paging back');
  assert.deepEqual(prompts(ledgerOf([], liteOf({ ...detail, story: buildStory(image), commands: image.commands, intents: image.intents }).story.index)), [1, 2], 'as a row of the list');
});

test('page: an answer about some sessions takes their rows\' places on the board, in the board\'s order; a row asked about and not answered is gone', async () => {
  await pageModules();
  const { mergeOverview } = await import('../../web/js/api.js');
  const row = (id, state, score, lastTs, v = 'old') => ({ id, status: { state }, score, lastTs, v });
  const was = { generatedAt: 1, archived: 2, errors: 0, approvals: [], sessions: [row('a', 'needs_you', 5, 10), row('b', 'working', 3, 9), row('c', 'idle', 0, 8), row('d', 'idle', 0, 7)] };
  // b went idle and moved; d is no longer on the board; e is new.
  const part = { generatedAt: 2, archived: 3, errors: 1, approvals: [{ id: 'x' }], sessions: [row('b', 'idle', 0, 20, 'new'), row('e', 'working', 1, 19, 'new')], only: ['b', 'd', 'e'] };
  const board = mergeOverview(was, part);
  assert.deepEqual(board.sessions.map((s) => [s.id, s.v]), [['a', 'old'], ['e', 'new'], ['b', 'new'], ['c', 'old']]);
  assert.deepEqual([board.generatedAt, board.archived, board.errors, board.approvals], [2, 3, 1, [{ id: 'x' }]], 'the gate and the counts are the answer\'s');
  assert.equal(board.only, undefined);
  const whole = { generatedAt: 3, sessions: [row('z', 'idle', 0, 1)], approvals: [] };
  assert.equal(mergeOverview(was, whole), whole, 'the whole overview is the board as it came');
  assert.deepEqual(mergeOverview(null, part).sessions.map((s) => s.id), ['e', 'b'], 'nothing to merge into: the rows answered');
});

test('page: an answer about some sessions that is the first to tell accounts apart, or the first not to, is not enough for the board: the whole one is read', async () => {
  await pageModules();
  const { boardOutdated } = await import('../../web/js/api.js');
  const accounts = [{ id: 'aaaaaaaa' }, { id: 'bbbbbbbb' }];
  const one = { sessions: [{ id: 'a' }] };
  const two = { sessions: [{ id: 'a', account: 'aaaaaaaa' }], accounts };
  const part = { only: ['b'], sessions: [{ id: 'b' }] };
  assert.deepEqual([boardOutdated(one, { ...part, accounts }), boardOutdated(two, part)], [true, true], 'the rows it did not bring name no account yet, or still name one');
  assert.deepEqual([boardOutdated(two, { ...part, accounts }), boardOutdated(one, part)], [false, false]);
  assert.deepEqual([boardOutdated(one, { ...two }), boardOutdated(null, { ...part, accounts })], [false, false], 'a whole answer is the board; there was none');
});

test('page: a folded report shows its first section, and says when there is more', async () => {
  const { firstSection } = await pageModules();
  assert.deepEqual(firstSection('## 요약\n고쳤습니다.\n\n## 자세히\n- a\n- b'), { head: '## 요약\n고쳤습니다.', more: true });
  assert.deepEqual(firstSection('먼저 결론.\n## 근거\n…'), { head: '먼저 결론.', more: true });
  assert.deepEqual(firstSection('한 줄 보고.'), { head: '한 줄 보고.', more: false });
  assert.deepEqual(firstSection('# 제목\n## 첫 절\n본문'), { head: '# 제목\n## 첫 절\n본문', more: false }, 'headings with nothing between them are one section');
  assert.deepEqual(firstSection(null), { head: '', more: false });
});

test('page: the band\'s clock counts down in m:ss, and in h:mm:ss from an hour; no deadline, no clock', async () => {
  const { countdown } = await pageModules();
  const now = 1_000_000;
  assert.equal(countdown(now + 65_000, now), '1:05');
  assert.equal(countdown(now + 59_400, now), '1:00', 'a part of a second still left counts as a second');
  assert.equal(countdown(now + 3_600_000, now), '1:00:00');
  assert.equal(countdown(now + 86_399_000, now), '23:59:59');
  assert.equal(countdown(now - 5_000, now), '0:00');
  assert.equal(countdown(undefined, now), '');
  assert.equal(countdown(null, now), '');
});

test('page: a card asks again for a command it could not have, later each time, never more than 30 s apart', async () => {
  const { retryAfter } = await pageModules();
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(retryAfter), [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  assert.equal(retryAfter(0), 1000);
});

test('page: the band keeps the latest request given back to the open session for ten minutes; a decided one is not given back', async () => {
  const { gaveBackOf } = await pageModules();
  const now = 10_000_000;
  const d = { approvalsDecided: [
    { id: 'a1', decision: 'withdrawn', note: 'answered_in_terminal', decidedAt: now - 9 * 60_000 },
    { id: 'a2', decision: 'expired', decidedAt: now - 60_000 },
    { id: 'a3', decision: 'allow', decidedAt: now - 1_000 },
    { id: 'a4', decision: 'deny', decidedAt: now - 1_000 },
  ] };
  assert.deepEqual(gaveBackOf(d, now).map((x) => x.id), ['a2']);
  assert.deepEqual(gaveBackOf(d, now + 8 * 60_000).map((x) => x.id), ['a2'], 'the older one has gone past its ten minutes');
  assert.deepEqual(gaveBackOf(d, now + 9.5 * 60_000), []);
  assert.deepEqual(gaveBackOf(null, now), []);
  assert.deepEqual(gaveBackOf({ approvalsDecided: 'x' }, now), []);
});

test('page: what is caught — open desk items by kind, edits after the last check, running jobs, requests given back', async () => {
  const { pendingOf } = await pageModules();
  const now = 50_000_000;
  const d = {
    lastTs: now - 30 * 60_000,
    directives: [
      { id: 'd1', status: 'pending', text: 'a', queuedAt: 1, when: 'turnEnd' },
      { id: 'd2', status: 'held', text: 'b', queuedAt: 2, heldWhy: 'unknown_end' },
      { id: 'd3', status: 'draft', text: 'c', queuedAt: 3 },
      { id: 'd4', status: 'copied', text: 'd', queuedAt: 4 },
      { id: 'd5', status: 'delivered', text: 'e', queuedAt: 5 },
      { id: 'd6', status: 'cancelled', text: 'f', queuedAt: 6 },
    ],
    evidence: { editsAfter: 2, last: { ts: 7, category: 'test' } },
    jobs: { runs: [{ runId: 'r1', status: 'running', label: '빌드', startTs: 8 }, { runId: 'r2', status: 'completed' }], shells: [{ taskId: 's1', status: 'running', cmd: 'npm run dev' }], monitors: [] },
    approvalsDecided: [{ id: 'a1', decision: 'withdrawn', note: 'answered_in_terminal', decidedAt: now - 60_000, head: 'git push' }, { id: 'a2', decision: 'allow', decidedAt: now }],
  };
  const got = pendingOf(d, now);
  assert.deepEqual(got.map((x) => x.kind), ['queued', 'held', 'draft', 'copied', 'edits', 'job', 'job', 'gaveBack']);
  assert.equal(got[1].why, 'unknown_end', 'a held item says why');
  assert.equal(got[6].command, true, 'a shell job without a label is shown as the command it runs');
  assert.equal(got[7].why, 'answered_in_terminal');
  assert.deepEqual(pendingOf(null, now), []);
});

test('page: a request the gate stepped aside from (gate.whenUnwatched "pass") is named as not decided at the tower — in the rail, the band, the ledger — and so is an item held after it; ask\'s words stay', async () => {
  const { pendingOf, pendingWhat, gaveBackHead } = await pageModules();
  const { setLang, t } = await import('../../web/js/i18n.js');
  const now = 50_000_000;
  const d = {
    lastTs: now - 60_000,
    directives: [{ id: 'd1', status: 'held', text: '다음엔 문서도', queuedAt: 1, when: 'turnEnd', heldWhy: 'passed' }],
    approvalsDecided: [{ id: 'a1', decision: 'withdrawn', note: 'passed', decidedAt: now - 1000, head: 'git push -f' }, { id: 'a2', decision: 'withdrawn', note: 'unwatched', decidedAt: now - 500, head: 'git push -f' }],
  };
  try {
    for (const [lang, terminal, rail, band] of [['ko', /터미널/, '터미널로 돌아감 — 관제탑을 보는 사람이 없음', '터미널로 돌아간 요청'], ['en', /terminal/, 'back to the terminal — nobody was watching the tower', 'Request given back to the terminal']]) {
      setLang(lang);
      const [held, passed, unwatched] = pendingOf(d, now).map((x) => pendingWhat(x));
      for (const [where, words] of [['held', held], ['rail', passed], ['band', gaveBackHead('passed')], ['ledger', t('flow.ap.passed')], ['reason', t('f.ap.why.passed')], ['held in the terminals', t('f.held.passed')]]) {
        assert.doesNotMatch(words, terminal, `${lang} ${where}: ${words}`);
        assert.ok(!/^(item|pg|flow|f)\./.test(words) && words !== t('dir.held'), `${lang} ${where} has its own words: ${words}`);
      }
      assert.ok(passed.includes(t('f.ap.why.passed')), `${lang}: the rail says why: ${passed}`);
      assert.deepEqual([unwatched, gaveBackHead('unwatched'), gaveBackHead('expired')], [rail, band, band], `${lang}: a request handed to the terminal keeps its words`);
    }
  } finally { setLang('ko'); }
});

test('page: the Commands tab says a call denied before it ran was denied — never "ended with an error" — and does not count it as failed', async () => {
  await pageModules();
  const { commandResult, commandFailed } = await import('../../web/js/deck.js');
  const { setLang, t } = await import('../../web/js/i18n.js');
  const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
  const f = fake().prompt('배포해')
    .tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' })
    .tool('Bash', { command: 'git push --force origin main' }, { error: 'PreToolUse:Bash hook error: [Centaur Tower] force-push — Overwrites history on the remote.' })
    .tool('Bash', { command: 'rm -rf dist' }, { error: REJECTED, denial: 'user-rejected' })
    .tool('Bash', { command: 'npm run e2e' }, { text: '12 passed so far', interrupted: true })
    .tool('Bash', { command: 'npm run lint' }, { error: 'Command was aborted', interrupted: true })
    .tool('Bash', { command: 'npm run e2e | tail -5' }, { text: '12 passed so far', interrupted: true })
    .end('막혔습니다.');
  // What the Commands tab reads (/api/sessions/:id/commands hands the index's list as it is) carries which never ran.
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => T0);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => T0 }), now: () => T0, isAlive: () => true });
  await index.scan();
  const commands = JSON.parse(JSON.stringify(index.commandsOf(f.id).commands));
  assert.deepEqual(commands.map((c) => [c.cmd, c.ok, c.denied]), [['npm test', false, false], ['git push --force origin main', false, true], ['rm -rf dist', false, true], ['npm run e2e', true, false], ['npm run lint', false, false], ['npm run e2e | tail -5', true, false]]);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      assert.deepEqual(commands.map((c) => commandResult(c)), [t('cmd.fail', { n: 1 }), t('cmd.denied'), t('cmd.denied'), t('cmd.cut'), t('cmd.fail.plain'), t('cmd.cut')], lang);
      assert.notEqual(t('cmd.cut'), t('cmd.ok'), lang);
      assert.doesNotMatch(t('cmd.denied'), /exit|cmd\./, lang);
    }
  } finally { setLang('ko'); }
  assert.deepEqual(commands.map((c) => commandFailed(c)), [true, false, false, false, true, false], 'only a call that ran and failed is among the failed; one cut off with no error is neither that nor ok');
});

test('page: the folds the human opened in a session\'s turn list are remembered for that session, for the last 200 sessions', async () => {
  const { openedFolds } = await pageModules();
  const kept = new Map();
  const was = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)) };
  try {
    assert.deepEqual([...openedFolds('a')], [], 'nothing opened yet');
    openedFolds('a', new Set([2, 9]));
    openedFolds('b', new Set([4]));
    assert.deepEqual([...openedFolds('a')].sort((x, y) => x - y), [2, 9]);
    assert.deepEqual([...openedFolds('b')], [4]);
    openedFolds('a', new Set());
    assert.deepEqual([...openedFolds('a')], [], 'closing every fold forgets the session');
    for (let i = 0; i < 205; i += 1) openedFolds(`s${i}`, new Set([1]));
    assert.deepEqual([...openedFolds('b')], [], 'the oldest sessions are let go');
    assert.deepEqual([...openedFolds('s204')], [1]);
    kept.set('centaur.flow.opened', '{not json');
    assert.deepEqual([...openedFolds('s204')], [], 'a damaged memory reads as nothing opened');
    kept.set('centaur.flow.opened', JSON.stringify({ c: [3, 'x', null, 5.5, 7] }));
    assert.deepEqual([...openedFolds('c')], [3, 7], 'only turn numbers are read back');
  } finally { globalThis.localStorage = was; }
});

test('a woken turn\'s row carries the glyph of what woke it, the one every surface draws (words.js WAKE_GLYPH): CI, a monitor and a restart their own', async () => {
  const { kindIcon } = await pageModules();
  const { WAKE_GLYPH } = await import('../../web/js/words.js');
  for (const kind of Object.keys(WAKE_GLYPH)) assert.equal(kindIcon(kind), WAKE_GLYPH[kind], kind);
  assert.equal(kindIcon('task_done'), '⚙');
  assert.equal(kindIcon('peer'), '✉');
  assert.equal(kindIcon('schedule'), '◷', 'one terminal cell, drawn as text (not the two-cell ⏰ emoji)');
  assert.deepEqual(['ci_review', 'monitor', 'restart'].map(kindIcon), ['✓', '◎', '↻']);
  assert.equal(kindIcon('something-new'), '⟲', 'a kind it does not know: the generic one');
});
