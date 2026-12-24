// The decision-free skeleton of the briefing: per account, which sessions are done — only with an observed mark —, in
// progress, or waiting on the human. Rows are made from fabricated sessions through the real status and evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { inferStatus, TIMING } from '../../src/core/status.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { PLAN_BUCKETS, DONE_IDLE, DONE_TURN, planOf, planCounts } from '../../src/core/pilot/plan.js';
import { standing } from '../../src/core/pilot/status.js';
import { accountKeyOf } from '../../src/core/partition.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const F = '/work/shop-api/src/pay.js';
const edit = (f) => f.tool('Edit', { file_path: F, old_string: 'a', new_string: 'b' });
/** A row as src/store/index.js summary names its fields, from the real status and evidence (no registry: inferred). */
const rowOf = (f, { partition = 'p1', now = f.clock + 1000, unread = false } = {}) => {
  const s = load(f);
  return { id: f.id, label: f.id.slice(0, 8), partition, status: inferStatus(s, { now }), evidence: evidenceFor(s).state, unread };
};

test('plan: a turn that ended after a passing check after its last edit is done, marked verified', () => {
  const f = edit(fake().prompt('결제 모듈 고쳐줘')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('고쳤습니다');
  const row = rowOf(f);
  assert.deepEqual([row.status.state, row.evidence], ['your_turn', 'verified']);
  const plan = planOf([row], { now: f.clock });
  assert.deepEqual(plan.p1, { at: f.clock, done: [{ id: f.id, label: row.label, mark: { kind: 'verified' }, unread: false }], working: [], waiting: [], resting: 0 });
  assert.deepEqual([...PLAN_BUCKETS], ['done', 'working', 'waiting']);
});

test('plan: the session\'s own "done" is not done — no check ran, its turn is the human\'s', () => {
  const f = edit(fake().prompt('결제 모듈 고쳐줘')).end('모두 끝났고 테스트도 통과합니다');
  const row = rowOf(f);
  assert.equal(row.evidence, 'none');
  const p = planOf([row], { now: f.clock }).p1;
  assert.deepEqual([p.done, p.waiting], [[], [{ id: f.id, label: row.label, why: 'your_turn', reason: 'turn_done' }]]);
});

test('plan: a check that passed before the last edit, or a turn with no change at all, is waiting, not done (no observed mark)', () => {
  const stale = edit(edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' })).end('하나 더 고쳤습니다');
  const talk = fake().prompt('이 함수 설명해줘').end('설명입니다');
  const rows = [rowOf(stale), rowOf(talk)];
  assert.deepEqual(rows.map((r) => r.evidence), ['stale', 'na']);
  assert.deepEqual(planOf(rows, { now: T0 }).p1.waiting.map((w) => w.why), ['your_turn', 'your_turn']);
});

test('plan: a session at work is in progress; one asking the human is waiting, why needs_you, with its reason', () => {
  const w = rowOf(fake().prompt('테스트 돌려줘').pending('Bash', { command: 'npm test' }));
  const q = rowOf(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  assert.deepEqual([w.status.state, q.status.state, q.status.reason], ['working', 'needs_you', 'question']);
  const p = planOf([w, q], { now: T0 }).p1;
  assert.deepEqual([p.working, p.waiting], [[{ id: w.id, label: w.label }], [{ id: q.id, label: q.label, why: 'needs_you', reason: 'question' }]]);
});

test('plan: a verified session long at rest is only counted as resting; a reviewed one is done; an unread one carries unread', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('끝');
  const parked = rowOf(f, { now: load(f).lastTs + TIMING.parkMs });
  assert.deepEqual([parked.status.state, parked.status.reason, parked.evidence], ['idle', 'parked', 'verified']);
  const reviewed = { id: 'r1', label: 'r1', partition: 'p1', status: { state: 'idle', reason: 'reviewed', since: T0 }, evidence: 'verified', unread: false };
  const unread = rowOf(f, { unread: true });
  const p = planOf([parked, reviewed, unread], { now: T0 }).p1;
  assert.deepEqual([p.resting, p.done.map((d) => [d.id, d.unread])], [1, [['r1', false], [f.id, true]]]);
  assert.deepEqual([...DONE_IDLE], ['reviewed', 'headless_done']);
});

test('plan: verified evidence alone is not done — a verified session that asks the human waits, one still at work is in progress, an idle one that ran headless to its end is done', () => {
  const checked = (f) => edit(f.prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  const asks = rowOf(checked(fake()).pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  const works = rowOf(checked(fake()).pending('Bash', { command: 'ls' }));
  assert.deepEqual([asks.status.state, asks.evidence, works.status.state, works.evidence], ['needs_you', 'verified', 'working', 'verified']);
  const headless = { id: 'h1', label: 'h1', partition: 'p1', status: { state: 'idle', reason: 'headless_done', since: T0 }, evidence: 'verified', unread: false };
  const p = planOf([asks, works, headless], { now: T0 }).p1;
  assert.deepEqual([p.done.map((d) => d.id), p.working.map((w) => w.id), p.waiting.map((w) => [w.id, w.why, w.reason])],
    [['h1'], [works.id], [[asks.id, 'needs_you', 'question']]]);
});

test('plan: a turn the human holds is done only where it ended as a turn ends — interrupted, stopped by a usage limit, a limit lifted with nobody continuing, an API error: each waits, why your_turn, with its reason, verified or not', () => {
  assert.deepEqual([...DONE_TURN], ['turn_done']);
  const row = (reason) => ({ id: reason, label: reason, partition: 'p1', status: { state: 'your_turn', reason, since: T0 }, evidence: 'verified', unread: false });
  const reasons = ['turn_done', 'interrupted', 'rate_limited', 'limit_lifted', 'turn_failed'];
  const p = planOf(reasons.map(row), { now: T0 }).p1;
  assert.deepEqual(p.done.map((d) => d.id), ['turn_done']);
  assert.deepEqual(p.waiting, reasons.slice(1).map((reason) => ({ id: reason, label: reason, why: 'your_turn', reason })));
});

test('plan: a session that passed its check, said it would go on and was stopped by a usage limit, and one whose turn ended in an API error, are waiting, not done', () => {
  const checked = (f) => edit(f.prompt('결제 모듈 고쳐줘')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  const limited = checked(fake()).say('이제 나머지 절반을 고칩니다').rateLimited();
  const failed = checked(fake()).say('이어서');
  failed.raw({ type: 'assistant', uuid: failed.uid(), timestamp: new Date(failed.clock += 1000).toISOString(), isApiErrorMessage: true,
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500 Internal server error' }] } });
  const rows = [rowOf(limited), rowOf(failed)];
  assert.deepEqual(rows.map((r) => [r.status.state, r.status.reason, r.evidence]), [['your_turn', 'rate_limited', 'verified'], ['your_turn', 'turn_failed', 'verified']]);
  const p = planOf(rows, { now: T0 }).p1;
  assert.deepEqual([p.done, p.waiting.map((w) => [w.why, w.reason])], [[], [['your_turn', 'rate_limited'], ['your_turn', 'turn_failed']]]);
});

test('plan: each account its own; a row in no account is in none; an empty fleet gives no account', () => {
  const a = rowOf(fake().prompt('go').pending('Bash', { command: 'ls' }), { partition: 'p1' });
  const b = rowOf(fake().prompt('go').pending('Bash', { command: 'ls' }), { partition: 'p2' });
  const c = rowOf(fake().prompt('go').pending('Bash', { command: 'ls' }), { partition: null });
  assert.deepEqual(Object.keys(planOf([a, b, c], { now: T0 })), ['p1', 'p2']);
  assert.deepEqual(planOf([], { now: T0 }), {});
});

test('plan: an account\'s id is its own key, whatever it reads — __proto__ makes an own key and leaves the prototype alone', () => {
  const row = { id: 'w1', label: 'w1', partition: '__proto__', status: { state: 'working', reason: 'busy', since: T0 }, evidence: 'na', unread: false };
  const plan = planOf([row], { now: T0 });
  assert.equal(Object.getPrototypeOf(plan), Object.prototype);
  assert.ok(Object.hasOwn(plan, '__proto__'));
  assert.deepEqual(plan.__proto__.working, [{ id: 'w1', label: 'w1' }]);
});

test('plan: a row of a state the skeleton does not place still makes its account, every column empty', () => {
  const odd = { id: 'o1', label: 'o1', partition: 'p1', status: { state: 'unknown', reason: 'x', since: T0 }, evidence: 'na', unread: false };
  const plan = planOf([odd], { now: T0 });
  assert.deepEqual(Object.keys(plan), ['p1']);
  assert.deepEqual([plan.p1, planCounts(plan.p1)], [{ at: T0, done: [], working: [], waiting: [], resting: 0 }, { done: 0, working: 0, waiting: 0, resting: 0 }]);
});

test('plan: an empty-string partition is a string, so its rows make an account keyed by the empty string', () => {
  const row = { id: 'e1', label: 'e1', partition: '', status: { state: 'working', reason: 'busy', since: T0 }, evidence: 'na', unread: false };
  const plan = planOf([row], { now: T0 });
  assert.deepEqual(Object.keys(plan), ['']);
  assert.deepEqual(plan[''].working, [{ id: 'e1', label: 'e1' }]);
});

test('plan: it needs now, and says numbers and ids, never words', () => {
  assert.throws(() => planOf([], {}), TypeError);
  const p = planOf([rowOf(edit(fake().prompt('go')).end('끝'))], { now: T0 }).p1;
  assert.deepEqual(Object.keys(p).sort(), ['at', 'done', 'resting', 'waiting', 'working']);
  assert.deepEqual(Object.keys(p.waiting[0]).sort(), ['id', 'label', 'reason', 'why']);
});

test('planCounts: the four numbers of an account, zeros for one with no row', () => {
  const done = rowOf(edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('끝'));
  const waiting = rowOf(edit(fake().prompt('go')).end('끝'));
  assert.deepEqual(planCounts(planOf([done, waiting], { now: T0 }).p1), { done: 1, working: 0, waiting: 1, resting: 0 });
  assert.deepEqual(planCounts(undefined), { done: 0, working: 0, waiting: 0, resting: 0 });
});

test('index: given the autopilot\'s desk, each row says its account and, while the autopilot stands, the overview carries the plan by account; without the desk, neither', async () => {
  const root = tmpDir('centaur-claude-');
  const done = edit(fake().prompt('결제 모듈 고쳐줘')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('고쳤습니다');
  writeTree(root, [done]);
  const now = () => done.clock + 1000;
  const state = new State(tmpDir('centaur-home-'), now);
  const make = (pilot) => new Index({ roots: [root], state, desk: new Desk({ state, clock: now, readOnly: true }), now, isAlive: () => true, ...(pilot ? { pilot } : {}) });
  const on = make({ partitionFor: (r) => (r === root ? '0a1b2c3d' : null), stands: () => true });
  await on.scan();
  const o = on.overview();
  assert.equal(o.sessions[0].partition, '0a1b2c3d');
  assert.deepEqual(planCounts(o.plan['0a1b2c3d']), { done: 1, working: 0, waiting: 0, resting: 0 });
  const off = make(null);
  await off.scan();
  assert.deepEqual([off.overview().sessions[0].partition, 'plan' in off.overview()], [null, false]);
});

test('index: while the autopilot does not stand, each row still says its account and the overview has no plan; the desk is asked once per overview, not once per row', async () => {
  const root = tmpDir('centaur-claude-');
  const works = fake().prompt('테스트 돌려줘').pending('Bash', { command: 'npm test' });
  const waits = edit(fake().prompt('결제 모듈 고쳐줘')).end('고쳤습니다');
  writeTree(root, [works, waits]);
  const now = () => Math.max(works.clock, waits.clock) + 1000;
  const state = new State(tmpDir('centaur-home-'), now);
  let stands = false;
  let asked = 0;
  const pilot = { partitionFor: (r) => (r === root ? '0a1b2c3d' : null), stands: () => { asked += 1; return stands; } };
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now, readOnly: true }), now, isAlive: () => true, pilot });
  await index.scan();
  let before = asked;
  const off = index.overview();
  assert.deepEqual([off.sessions.map((r) => r.partition), 'plan' in off, asked - before], [['0a1b2c3d', '0a1b2c3d'], false, 1]);
  stands = true;
  before = asked;
  const on = index.overview();
  assert.deepEqual([on.sessions.map((r) => r.partition), Object.keys(on.plan), asked - before], [['0a1b2c3d', '0a1b2c3d'], ['0a1b2c3d'], 1]);
  assert.deepEqual(planCounts(on.plan['0a1b2c3d']), { done: 0, working: 1, waiting: 1, resting: 0 });
});

test('index: with two accounts the desk is still asked once per overview, and the accounts\' names and the plan are of that one answer', async () => {
  const roots = [tmpDir('centaur-claude-'), tmpDir('centaur-claude-')];
  const works = fake().prompt('테스트 돌려줘').pending('Bash', { command: 'npm test' });
  const waits = edit(fake().prompt('결제 모듈 고쳐줘')).end('고쳤습니다');
  writeTree(roots[0], [works]);
  writeTree(roots[1], [waits]);
  const now = () => Math.max(works.clock, waits.clock) + 1000;
  const state = new State(tmpDir('centaur-home-'), now);
  const keyOf = (root) => accountKeyOf(root, { win: process.platform === 'win32' });
  // The answer turns with every question, as when the policy changes between two of them.
  let asked = 0;
  const pilot = { partitionFor: keyOf, partitions: () => roots.map((root, i) => ({ id: keyOf(root), name: `계정 ${i}`, declared: null, confirmed: false })), stands: () => { asked += 1; return asked % 2 === 1; } };
  const index = new Index({ roots, state, desk: new Desk({ state, clock: now, readOnly: true }), now, isAlive: () => true, pilot });
  await index.scan();
  asked = 0;
  const said = () => { const o = index.overview(); return [o.accounts.map((a) => a.name).sort(), Object.keys(o.plan ?? {}).length, asked]; };
  assert.deepEqual(said(), [['계정 0', '계정 1'], 2, 1], 'it stands: the names and the plan');
  assert.deepEqual(said(), [[null, null], 0, 2], 'it does not: neither');
});

test('index: an overview hands the desk the policy the index already holds — unchanged, the policy file is not read again', async () => {
  const root = tmpDir('centaur-claude-');
  const done = edit(fake().prompt('결제 모듈 고쳐줘')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('고쳤습니다');
  writeTree(root, [done]);
  const now = () => done.clock + 1000;
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ pilot: { enabled: true } }));
  const state = new State(home, now);
  // As the desk answers: by the policy it is handed, else by the one in force, read now.
  const pilot = { partitionFor: () => '0a1b2c3d', stands: (config) => standing(config === undefined ? state.config() : config) };
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now, readOnly: true }), now, isAlive: () => true, pilot });
  await index.scan();
  index.overview();
  const read = state.config.bind(state);
  let reads = 0;
  state.config = () => { reads += 1; return read(); };
  const plans = [index.overview(), index.overview()].map((o) => Object.keys(o.plan ?? {}));
  assert.deepEqual([plans, reads], [[['0a1b2c3d'], ['0a1b2c3d']], 0]);
});

test('index: a pilot without both partitionFor and stands is no pilot — rows are in no account and the overview has no plan', async () => {
  const root = tmpDir('centaur-claude-');
  const done = edit(fake().prompt('결제 모듈 고쳐줘')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('고쳤습니다');
  writeTree(root, [done]);
  const now = () => done.clock + 1000;
  const state = new State(tmpDir('centaur-home-'), now);
  for (const pilot of [{ partitionFor: () => '0a1b2c3d' }, { stands: () => true }, { partitionFor: '0a1b2c3d', stands: () => true }]) {
    const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now, readOnly: true }), now, isAlive: () => true, pilot });
    await index.scan();
    const o = index.overview();
    assert.deepEqual([o.sessions[0].partition, 'plan' in o], [null, false], Object.keys(pilot).join());
  }
});
