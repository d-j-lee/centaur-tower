// Decision points: two looks compared, deterministically, from the normalized rows and the desk; each point with the key
// that removes its repeats and the key that counts them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { T0, growth, fake, load } from '../helpers.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { POINT_KINDS, BLOCKED_REASONS, SIGNAL_CODES, SIGNAL_LEVEL, BACK_MINUTES, viewRowOf, pointsOf, dedupKey, triggerKey, mergeByPartition } from '../../src/core/pilot/triggers.js';

const REASON = { your_turn: 'turn_done', needs_you: 'waiting', working: 'busy', idle: 'parked' };
const row = (id, state, { partition = 'p1', reason = REASON[state], since = T0, attention = [], rateLimit = null } = {}) => ({ id, partition, status: { state, reason, since }, attention, rateLimit });
const view = ({ at = T0, partitions = ['p1'], rows = [], approvals = [], held = [], watching = false, watchedAt = 0, directions = {}, bg } = {}) => ({ at, partitions, rows, approvals, held, watching, watchedAt, directions, ...(bg ? { bg } : {}) });
const kinds = (points) => points.map((p) => p.kind);

test('triggers: the first look raises nothing', () => {
  assert.deepEqual(pointsOf(null, view({ rows: [row('s1', 'your_turn')] })), []);
});

test('turn_back: working → your_turn raises one point keyed by state, reason and since; the same look again raises nothing; a new reason raises again under the same triggerKey', () => {
  const a = view({ rows: [row('s1', 'working')] });
  const b = view({ at: T0 + 60_000, rows: [row('s1', 'your_turn', { since: T0 + 60_000 })] });
  const [p, ...rest] = pointsOf(a, b);
  assert.deepEqual([p, rest], [{ kind: 'turn_back', partition: 'p1', sessionId: 's1', ref: `your_turn:turn_done:${T0 + 60_000}`, at: T0 + 60_000,
    dedupKey: `turn_back|s1|your_turn:turn_done:${T0 + 60_000}`, triggerKey: 'turn_back|s1' }, []]);
  assert.deepEqual(pointsOf(b, b), []);
  const c = view({ at: T0 + 90_000, rows: [row('s1', 'your_turn', { reason: 'turn_failed', since: T0 + 90_000 })] });
  const again = pointsOf(b, c).filter((x) => x.kind === 'turn_back');
  assert.deepEqual([again.length, again[0].triggerKey === p.triggerKey, again[0].dedupKey === p.dedupKey], [1, true, false]);
});

test('blocked, not turn_back: a session that turns to wait on a question, a plan, a permission or an MCP dialog raises blocked alone; waiting on the human otherwise is turn_back', () => {
  assert.deepEqual([...BLOCKED_REASONS], ['question', 'plan', 'permission', 'elicitation']);
  const working = view({ rows: [row('s1', 'working')] });
  for (const reason of BLOCKED_REASONS) {
    const asks = view({ rows: [row('s1', 'needs_you', { reason })] });
    assert.deepEqual(kinds(pointsOf(working, asks)), ['blocked'], reason);
    assert.deepEqual(pointsOf(asks, asks), [], `${reason}, seen again`);
  }
  for (const reason of ['waiting', 'maybe_blocked', 'quota_enter']) assert.deepEqual(kinds(pointsOf(working, view({ rows: [row('s1', 'needs_you', { reason })] }))), ['turn_back'], reason);
});

test('blocked: a request the tower holds raises blocked once, by its id; the status it makes raises nothing more; a request of a session in no account raises nothing', () => {
  const a = view({ rows: [row('s1', 'working')] });
  const b = view({ rows: [row('s1', 'needs_you', { reason: 'approval' })], approvals: [{ id: 'a-1', sessionId: 's1', kind: 'gate', requestedAt: T0 }] });
  assert.deepEqual(pointsOf(a, b).map((p) => [p.kind, p.dedupKey]), [['blocked', 'blocked|s1|a-1']]);
  assert.deepEqual(pointsOf(b, b), []);
  assert.deepEqual(pointsOf(a, view({ rows: [row('s1', 'working')], approvals: [{ id: 'a-2', sessionId: 'nobody', kind: 'gate', requestedAt: T0 }] })), []);
});

test('held: an item newly held raises held with its id and time; one already held raises nothing', () => {
  const a = view({ rows: [row('s1', 'your_turn')] });
  const b = view({ rows: [row('s1', 'your_turn')], held: [{ sessionId: 's1', id: 'd-1', why: 'question', at: T0 + 5 }] });
  assert.deepEqual(pointsOf(a, b).map((p) => [p.kind, p.dedupKey]), [['held', `held|s1|d-1:${T0 + 5}`]]);
  assert.deepEqual(pointsOf(b, b), []);
});

test('held: a hold is told by its id and its time together — the same item held again later raises again, another item held at the same time too', () => {
  const b = view({ rows: [row('s1', 'your_turn')], held: [{ sessionId: 's1', id: 'd-1', why: 'question', at: T0 + 5 }] });
  const again = view({ rows: [row('s1', 'your_turn')], held: [{ sessionId: 's1', id: 'd-1', why: 'off', at: T0 + 9 }] });
  assert.deepEqual(pointsOf(b, again).map((p) => p.dedupKey), [`held|s1|d-1:${T0 + 9}`]);
  const other = view({ rows: [row('s1', 'your_turn')], held: [{ sessionId: 's1', id: 'd-2', why: 'question', at: T0 + 5 }] });
  assert.deepEqual(pointsOf(b, other).map((p) => p.dedupKey), [`held|s1|d-2:${T0 + 5}`]);
});

test('signal: error_loop or turn_failed at level 2 newly seen raises signal; context_high, blocked_loop, review and a lower level do not', () => {
  assert.deepEqual([[...SIGNAL_CODES], SIGNAL_LEVEL], [['error_loop', 'turn_failed'], 2]);
  const sig = (code, level) => [{ code, level, since: T0 + 7 }];
  const a = view({ rows: [row('s1', 'working')] });
  for (const code of SIGNAL_CODES) {
    const b = view({ rows: [row('s1', 'working', { attention: sig(code, 2) })] });
    assert.deepEqual(pointsOf(a, b).map((p) => [p.kind, p.dedupKey]), [['signal', `signal|s1|${code}:${T0 + 7}`]], code);
    assert.deepEqual(pointsOf(b, b), [], `${code}, seen again`);
  }
  for (const [code, level] of [['context_high', 2], ['blocked_loop', 2], ['review', 1], ['error_loop', 1]]) assert.deepEqual(pointsOf(a, view({ rows: [row('s1', 'working', { attention: sig(code, level) })] })), [], code);
});

test('signal: one error loop seen across two looks is one signal, though its since moves with every failed call; the loop ending and starting again is a second', () => {
  const f = fake().prompt('go');
  const fail = () => f.tool('Bash', { command: 'npm test' }, { error: 'boom' });
  const look = () => {
    const s = load(f);
    const now = f.clock + 1000;
    const status = inferStatus(s, { now });
    return view({ at: now, rows: [viewRowOf({ id: f.id, partition: 'p1', status, attention: attentionFor(s, status, { now }), rateLimit: null })] });
  };
  const loopOf = (l) => l.rows[0].attention.filter((a) => a.code === 'error_loop');
  fail(); fail();
  const two = look();
  fail();
  const three = look();
  fail();
  const four = look();
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
  const passed = look();
  fail(); fail(); fail();
  const again = look();
  assert.deepEqual([two, three, four, passed, again].map((l) => [l.rows[0].status.state, loopOf(l).length]), [['working', 0], ['working', 1], ['working', 1], ['working', 0], ['working', 1]]);
  assert.notEqual(loopOf(three)[0].since, loopOf(four)[0].since);
  const first = pointsOf(two, three);
  assert.deepEqual(first.map((p) => [p.kind, p.dedupKey]), [['signal', `signal|${f.id}|error_loop:${loopOf(three)[0].since}`]]);
  assert.deepEqual([pointsOf(three, four), pointsOf(four, passed)], [[], []]);
  const second = pointsOf(passed, again);
  assert.deepEqual(second.map((p) => [p.kind, p.dedupKey]), [['signal', `signal|${f.id}|error_loop:${loopOf(again)[0].since}`]]);
  assert.equal(second[0].triggerKey, first[0].triggerKey);
});

test('signal: a code that rises to the level raises signal; one that stays at the level under a new since does not', () => {
  const at = (level, since) => view({ rows: [row('s1', 'working', { attention: [{ code: 'error_loop', level, since }] })] });
  assert.deepEqual(pointsOf(at(1, T0), at(2, T0)).map((p) => p.dedupKey), [`signal|s1|error_loop:${T0}`]);
  assert.deepEqual(pointsOf(at(2, T0), at(2, T0 + 1)), []);
});

test('lifted: rate_limited → limit_lifted or resuming raises lifted keyed by when it lifts, and no turn_back; rate_limited again raises nothing', () => {
  const resetsAt = T0 + 3_600_000;
  const a = view({ rows: [row('s1', 'your_turn', { reason: 'rate_limited', rateLimit: { resetsAt } })] });
  const b = view({ rows: [row('s1', 'your_turn', { reason: 'limit_lifted', since: resetsAt, rateLimit: { resetsAt } })] });
  assert.deepEqual(pointsOf(a, b).map((p) => [p.kind, p.dedupKey]), [['lifted', `lifted|s1|${resetsAt}`]]);
  assert.deepEqual(kinds(pointsOf(a, view({ rows: [row('s1', 'working', { reason: 'resuming', rateLimit: { resetsAt } })] }))), ['lifted']);
  assert.deepEqual(pointsOf(a, a), []);
});

test(`back: someone watching again after ${BACK_MINUTES} minutes without raises back in every account; after 30 seconds it does not`, () => {
  assert.equal(BACK_MINUTES, 5);
  const away = view({ partitions: ['p1', 'p2'], watching: false, watchedAt: T0 });
  assert.deepEqual(pointsOf(away, view({ at: T0 + 30_000, partitions: ['p1', 'p2'], watching: true, watchedAt: T0 + 30_000 })), []);
  const back = view({ at: T0 + 300_000, partitions: ['p1', 'p2'], watching: true, watchedAt: T0 + 300_000 });
  assert.deepEqual(pointsOf(away, back).map((p) => [p.kind, p.partition, p.sessionId, p.dedupKey]), [['back', 'p1', null, `back|p1|${T0 + 300_000}`], ['back', 'p2', null, `back|p2|${T0 + 300_000}`]]);
  assert.deepEqual(pointsOf(away, back, { backMinutes: 10 }), []);
});

test('direction: an account whose saved directions rose raises direction there alone', () => {
  const a = view({ partitions: ['p1', 'p2'], directions: { p1: 1, p2: 0 } });
  const b = view({ partitions: ['p1', 'p2'], directions: { p1: 2, p2: 0 } });
  assert.deepEqual(pointsOf(a, b).map((p) => [p.kind, p.partition, p.dedupKey]), [['direction', 'p1', 'direction|p1|2']]);
  assert.deepEqual([pointsOf(b, a), pointsOf(b, b)], [[], []]);
});

test('direction: a count is an own finite number of the look — text or one the record only inherits counts as none', () => {
  const none = view({ partitions: ['p1'], directions: {} });
  assert.deepEqual(pointsOf(none, view({ partitions: ['p1'], directions: { p1: '2' } })), []);
  assert.deepEqual(pointsOf(none, view({ partitions: ['p1'], directions: Object.create({ p1: 3 }) })), []);
  assert.deepEqual(pointsOf(none, view({ partitions: ['p1'], directions: { p1: 1 } })).map((p) => p.dedupKey), ['direction|p1|1']);
});

test('bg_state: no bg in the looks, no point; a session whose background state moved raises bg_state (no look carries bg yet)', () => {
  assert.deepEqual(pointsOf(view({ rows: [row('s1', 'working')] }), view({ rows: [row('s1', 'working')] })), []);
  const a = view({ rows: [row('s1', 'working')], bg: { s1: 'running' } });
  assert.deepEqual(pointsOf(a, view({ rows: [row('s1', 'working')], bg: { s1: 'done' } })).map((p) => [p.kind, p.dedupKey]), [['bg_state', 'bg_state|s1|done']]);
});

test('bg_state: like every session point, only for a session whose row is in both looks and in an account', () => {
  const was = { bg: { s1: 'running' } };
  const now = { bg: { s1: 'done' } };
  assert.deepEqual(pointsOf(view({ rows: [], ...was }), view({ rows: [row('s1', 'working')], ...now })), [], 'first seen now');
  assert.deepEqual(pointsOf(view({ rows: [row('s1', 'working')], ...was }), view({ rows: [], ...now })), [], 'gone from the later look');
  assert.deepEqual(pointsOf(view({ rows: [row('s1', 'working')], ...was }), view({ rows: [row('s1', 'working', { partition: null })], ...now })), [], 'in no account');
});

test('a row in no account raises nothing; a session first seen now is no change — unlike chime in src/core/fleet.js, which counts it as new', () => {
  assert.deepEqual(pointsOf(view({ rows: [row('s1', 'working', { partition: null })] }), view({ rows: [row('s1', 'your_turn', { partition: null })] })), []);
  assert.deepEqual(pointsOf(view({ rows: [] }), view({ rows: [row('s9', 'your_turn')] })), []);
});

test('a session\'s point is in its row\'s account, whether or not the look lists that account', () => {
  const pts = pointsOf(view({ partitions: ['p2'], rows: [row('s1', 'working')] }), view({ partitions: ['p2'], rows: [row('s1', 'your_turn')] }));
  assert.deepEqual(pts.map((p) => [p.kind, p.partition, p.sessionId]), [['turn_back', 'p1', 's1']]);
});

test('determinism: the same two looks give the same points, in POINT_KINDS order', () => {
  assert.deepEqual([...POINT_KINDS], ['turn_back', 'blocked', 'held', 'signal', 'lifted', 'back', 'direction', 'bg_state']);
  const prev = view({ rows: [row('s1', 'working'), row('s2', 'working')], directions: { p1: 0 } });
  const next = view({ at: T0 + 400_000, rows: [row('s1', 'your_turn', { since: T0 + 1 }), row('s2', 'working', { attention: [{ code: 'error_loop', level: 2, since: T0 + 2 }] })],
    held: [{ sessionId: 's1', id: 'd', why: 'question', at: T0 + 3 }], directions: { p1: 1 } });
  const once = pointsOf(prev, next);
  assert.deepEqual(once, pointsOf(prev, next));
  assert.deepEqual(kinds(once), ['turn_back', 'held', 'signal', 'direction']);
});

test('keys: the dedup key names the point, the trigger key its kind and session (or account); a point with no session keys by its account', () => {
  assert.deepEqual([dedupKey({ kind: 'held', partition: 'p1', sessionId: 's1', ref: 'd:1' }), triggerKey({ kind: 'held', partition: 'p1', sessionId: 's1', ref: 'd:1' })], ['held|s1|d:1', 'held|s1']);
  assert.deepEqual([dedupKey({ kind: 'back', partition: 'p1', sessionId: null, ref: '5' }), triggerKey({ kind: 'back', partition: 'p1', sessionId: null, ref: '5' })], ['back|p1|5', 'back|p1']);
});

test('mergeByPartition: one point per account, the latest winning, in the order the accounts first came', () => {
  const pts = [{ kind: 'turn_back', partition: 'p1', sessionId: 's1', ref: 'a', at: T0 }, { kind: 'held', partition: 'p2', sessionId: 's2', ref: 'b', at: T0 },
    { kind: 'signal', partition: 'p1', sessionId: 's3', ref: 'c', at: T0 + 1 }, { kind: 'back', partition: 'p1', sessionId: null, ref: 'd', at: T0 + 1 }];
  assert.deepEqual(mergeByPartition(pts).map((p) => [p.partition, p.ref]), [['p1', 'd'], ['p2', 'b']]);
});

test('viewRowOf: the fields a point reads and nothing else — no title, no text', () => {
  const r = viewRowOf({ id: 's1', partition: 'p1', title: '비밀 제목', status: { state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: T0 },
    attention: [{ code: 'review', level: 1, since: T0, text: '보고 글' }], rateLimit: { type: 'five_hour', status: 'rejected', resetsAt: T0 + 1, t: T0 } });
  assert.deepEqual(r, { id: 's1', partition: 'p1', status: { state: 'your_turn', reason: 'turn_done', since: T0 }, attention: [{ code: 'review', level: 1, since: T0 }], rateLimit: { resetsAt: T0 + 1 } });
});

test('growth: points grow with the rows, not their square (D21)', () => {
  const pair = (n) => { const ids = Array.from({ length: n }, (_, i) => `s${i}`); return [view({ rows: ids.map((id) => row(id, 'working')) }), view({ at: T0 + 1, rows: ids.map((id) => row(id, 'your_turn', { since: T0 + 1 })) })]; };
  const looks = new Map([[4000, pair(4000)], [1000, pair(1000)]]);
  const g = growth('x'.repeat(4000), 'x'.repeat(1000), (s) => { const [a, b] = looks.get(s.length); pointsOf(a, b); });
  assert.ok(g.ok, g.detail);
});
