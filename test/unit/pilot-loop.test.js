// The autopilot's watch: at the index's beat it looks again, removes the points it already counted and counts the rest —
// account, kind and time only (rule 7). It calls no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { T0 } from '../helpers.js';
import { DEFAULT_CONFIG } from '../../src/store/state.js';
import { createLoop, viewOf, LOOP_MS, REMAKE_MS, SEEN_KEYS } from '../../src/pilot/loop.js';

const ON = { ...DEFAULT_CONFIG, pilot: { enabled: true } };
const row = (id, state, since = T0) => ({ id, partition: 'p1', title: '제목', status: { state, reason: state === 'your_turn' ? 'turn_done' : 'busy', since }, attention: [], rateLimit: null });
/** A loop over a fake index, desk and autopilot desk. `conf.policy` is what the policy reads: an Error is one that cannot be read. */
function rig({ policy = ON, ...more } = {}) {
  const index = Object.assign(new EventEmitter(), { rows: [row('s1', 'working')], made: 0 });
  index.overview = () => { index.made += 1; return { sessions: index.rows, approvals: [] }; };
  const desk = { overviewApprovals: () => [], listDirectives: () => [], watching: () => false, watchingAt: 0 };
  const counted = [];
  const pilot = { partitions: () => [{ id: 'p1' }], directionStamps: () => ({ p1: 0 }), countPoint: (...args) => counted.push(args) };
  const clock = { t: T0 };
  const conf = { policy, reads: 0 };
  const read = () => { conf.reads += 1; if (conf.policy instanceof Error) throw conf.policy; return conf.policy; };
  const loop = createLoop({ index, desk, pilot, policy: read, clock: () => clock.t, ...more });
  const step = (ms, change = false) => { clock.t += ms; if (change) index.emit('change', ['s1']); return loop.tick(); };
  return { index, desk, counted, conf, loop, step };
}
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 10)); };

test('loop: its constants — one look a second, the overview again within five seconds without a change, the last 1024 points remembered', () => {
  assert.deepEqual([LOOP_MS, REMAKE_MS, SEEN_KEYS], [1000, 5000, 1024]);
});

test('loop: while pilot.enabled is off nothing is looked at and nothing counted', () => {
  const r = rig({ policy: DEFAULT_CONFIG });
  r.step(0); r.index.rows = [row('s1', 'your_turn', T0 + 1)]; r.step(1000, true);
  assert.deepEqual([r.counted, r.index.made, r.loop.view()], [[], 0, null]);
});

test('loop: a session whose turn came back is counted once, as its account, its kind and the time — no session id, no text (rule 7); the point itself goes to who listens', () => {
  const r = rig();
  const heard = [];
  r.loop.on('point', (p) => heard.push(p.sessionId));
  assert.deepEqual(r.step(0), []);
  r.index.rows = [row('s1', 'your_turn', T0 + 1)];
  r.step(1000, true);
  assert.deepEqual([r.counted, heard], [[['p1', 'turn_back', T0 + 1000, null]], ['s1']]);
});

test('loop: a hold is counted with the guard that held it — its why, never its text (S38, rule 7)', () => {
  const r = rig();
  r.step(0);
  r.desk.listDirectives = () => [{ id: 'd1', status: 'held', heldWhy: 'question', heldAt: T0 + 500, text: '비밀 글' }];
  r.step(1000);
  assert.deepEqual(r.counted, [['p1', 'held', T0 + 1000, 'question']]);
});

test('loop: the overview is made again only after a change or every remakeMs', () => {
  const r = rig();
  r.step(0); r.step(1000); r.step(1000);
  assert.equal(r.index.made, 1);
  r.step(1000, true);
  assert.equal(r.index.made, 2);
  r.step(REMAKE_MS);
  assert.equal(r.index.made, 3);
});

test('loop: a point is counted once by its dedup key, however often the look flips back and forth', () => {
  const r = rig();
  r.step(0);
  for (let i = 0; i < 4; i += 1) { r.index.rows = [row('s1', i % 2 ? 'working' : 'your_turn', T0 + 1)]; r.step(1000, true); }
  assert.deepEqual(r.counted.map((c) => c[1]), ['turn_back']);
});

test('loop: turned off and on again it starts from a first look — what changed meanwhile is not counted in a burst', () => {
  const r = rig();
  r.step(0);
  r.conf.policy = DEFAULT_CONFIG; r.step(1000);
  r.index.rows = [row('s1', 'your_turn', T0 + 1)];
  r.conf.policy = ON; r.step(1000, true);
  assert.deepEqual(r.counted, []);
});

test('loop: a policy that cannot be read is off — nothing looked at, nothing counted, nothing thrown, and the look before is forgotten', () => {
  const r = rig();
  r.step(0);
  r.conf.policy = new Error('the policy file is half written');
  r.index.rows = [row('s1', 'your_turn', T0 + 1)];
  assert.deepEqual(r.step(1000, true), []);
  assert.deepEqual([r.index.made, r.loop.view()], [1, null]);
  r.conf.policy = ON;
  assert.deepEqual([r.step(1000), r.counted], [[], []]);
});

test('loop: a look holds only what a point reads — no title of a session, no text of a request or of a held directive, and holds only in a session with an account (rule 7)', () => {
  const overview = { sessions: [{ ...row('s1', 'working'), title: '비밀 제목', label: '이름표' }, { ...row('s2', 'working'), partition: null }] };
  const desk = {
    overviewApprovals: () => [
      { id: 'a1', sessionId: 's1', rule: 'rm', head: 'rm -rf 비밀', length: 11, requestedAt: T0 },
      { id: 'a2', sessionId: 's1', kind: 'question', head: '질문 글', requestedAt: T0 + 1 },
    ],
    listDirectives: (id) => (id === 's1'
      ? [{ id: 'd1', status: 'held', heldWhy: 'question', heldAt: T0 + 2, text: '비밀 글' }, { id: 'd2', status: 'pending', text: '다음 글' }]
      : [{ id: 'd3', status: 'held', heldWhy: 'stopped', heldAt: T0, text: '칸 밖의 글' }]),
    watching: () => true,
    watchingAt: T0 + 3,
  };
  const v = viewOf({ overview, desk, partitions: ['p1'], stamps: { p1: 2 }, at: T0 + 4 });
  const viewRow = (id, partition) => ({ id, partition, status: { state: 'working', reason: 'busy', since: T0 }, attention: [], rateLimit: null });
  assert.deepEqual(v, {
    at: T0 + 4,
    partitions: ['p1'],
    rows: [viewRow('s1', 'p1'), viewRow('s2', null)],
    approvals: [{ id: 'a1', sessionId: 's1', kind: 'gate', requestedAt: T0 }, { id: 'a2', sessionId: 's1', kind: 'question', requestedAt: T0 + 1 }],
    held: [{ sessionId: 's1', id: 'd1', why: 'question', at: T0 + 2 }],
    watching: true,
    watchedAt: T0 + 3,
    directions: { p1: 2 },
  });
  assert.doesNotMatch(JSON.stringify(v), /비밀|질문|다음|칸 밖|제목|이름표|rm/);
});

test('loop: start looks every everyMs on a timer that holds no process open; stop ends the timer and the listening to the index — twice, or before start, is safe', async (t) => {
  const real = globalThis.setInterval;
  const timers = [];
  globalThis.setInterval = (...args) => { const timer = real(...args); timers.push(timer); return timer; };
  t.after(() => { globalThis.setInterval = real; });
  const r = rig({ everyMs: 5 });
  t.after(() => r.loop.stop());
  assert.equal(r.index.listenerCount('change'), 1, 'it hears the index from the start: a change before start is not missed');
  r.loop.stop();
  assert.equal(r.index.listenerCount('change'), 0, 'stopped before it started');
  r.loop.start(); r.loop.start();
  assert.deepEqual([timers.length, timers[0]?.hasRef(), r.index.listenerCount('change')], [1, false, 1]);
  await until(() => r.conf.reads >= 3);
  assert.ok(r.conf.reads >= 3, `${r.conf.reads} looks`);
  r.loop.stop(); r.loop.stop();
  const reads = r.conf.reads;
  await new Promise((done) => setTimeout(done, 60));
  assert.deepEqual([r.conf.reads, r.index.listenerCount('change')], [reads, 0]);
});

test('loop: a look that fails is not the end of the watch — the timer goes on, and the next look counts what came back', async (t) => {
  const r = rig({ everyMs: 5 });
  t.after(() => r.loop.stop());
  r.step(0);
  const overview = r.index.overview;
  let failed = 0;
  r.index.overview = () => { if (failed === 0) { failed += 1; throw new Error('a scan half done'); } return overview(); };
  r.index.rows = [row('s1', 'your_turn', T0 + 1)];
  r.index.emit('change', ['s1']);
  r.loop.start();
  await until(() => r.counted.length > 0);
  assert.deepEqual([failed, r.counted], [1, [['p1', 'turn_back', T0, null]]]);
});
