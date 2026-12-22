// The autopilot's watch: at the index's beat it looks again, removes the points it already counted and counts the rest —
// account, kind and time only (rule 7). It calls no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { T0 } from '../helpers.js';
import { DEFAULT_CONFIG } from '../../src/store/state.js';
import { createLoop, viewOf, LOOP_MS, REMAKE_MS, SEEN_KEYS } from '../../src/pilot/loop.js';

const ON = { ...DEFAULT_CONFIG, pilot: { enabled: true } };
const row = (id, state, since = T0) => ({ id, partition: 'p1', title: '제목', status: { state, reason: state === 'your_turn' ? 'turn_done' : 'busy', since }, attention: [], rateLimit: null });
/**
 * A loop over a fake index, desk and autopilot desk. `conf.policy` is what the policy reads: an Error is one that cannot
 * be read. What the loop logs is in `logged`, one array of arguments per line.
 */
function rig({ policy = ON, ...more } = {}) {
  const index = Object.assign(new EventEmitter(), { rows: [row('s1', 'working')], made: 0 });
  index.overview = () => { index.made += 1; return { sessions: index.rows, approvals: [] }; };
  const desk = { overviewApprovals: () => [], listDirectives: () => [], watching: () => false, watchingAt: 0 };
  const counted = [];
  const pilot = { partitions: () => [{ id: 'p1' }], directionStamps: () => ({ p1: 0 }), countPoint: (...args) => counted.push(args) };
  const clock = { t: T0 };
  const conf = { policy, reads: 0 };
  const read = () => { conf.reads += 1; if (conf.policy instanceof Error) throw conf.policy; return conf.policy; };
  const logged = [];
  const loop = createLoop({ index, desk, pilot, policy: read, clock: () => clock.t, log: (...args) => logged.push(args), ...more });
  const step = (ms, change = false) => { clock.t += ms; if (change) index.emit('change', ['s1']); return loop.tick(); };
  return { index, desk, pilot, counted, logged, conf, loop, step };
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

test('loop: the overview is made again only after a change, every remakeMs, or when the clock went back', () => {
  const r = rig();
  r.step(0); r.step(1000); r.step(1000);
  assert.equal(r.index.made, 1);
  r.step(1000, true);
  assert.equal(r.index.made, 2);
  r.step(REMAKE_MS);
  assert.equal(r.index.made, 3);
  r.step(-1000);
  assert.equal(r.index.made, 4);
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

test('loop: a look that keeps failing is said once — one line, the error\'s message and nothing of a session — and said again only after a look that went well', () => {
  const r = rig();
  r.step(0);
  const overview = r.index.overview;
  let broken = true;
  r.index.overview = () => { if (broken) throw new Error('the index is half read'); return overview(); };
  for (let i = 0; i < 3; i += 1) assert.deepEqual(r.step(1000, true), []);
  assert.equal(r.logged.length, 1);
  assert.match(r.logged[0][0], /^\[centaur\] .*watch/);
  assert.deepEqual(r.logged[0].slice(1), ['the index is half read']);
  assert.doesNotMatch(JSON.stringify(r.logged), /s1|제목/);
  broken = false;
  r.step(1000, true);
  broken = true;
  r.step(1000, true); r.step(1000, true);
  assert.deepEqual(r.logged.map((l) => l.slice(1)), [['the index is half read'], ['the index is half read']]);
});

test('loop: a look that failed, then the autopilot turned off and on again, says a failure after that again — the beat that found it off ended the run of failures', () => {
  const r = rig();
  r.step(0);
  const overview = r.index.overview;
  r.index.overview = () => { throw new Error('the index is half read'); };
  r.step(1000, true);
  r.conf.policy = {};
  r.step(1000, true);
  r.conf.policy = ON;
  r.step(1000, true);
  assert.deepEqual(r.logged.map((l) => l.slice(1)), [['the index is half read'], ['the index is half read']]);
  r.index.overview = overview;
});

test('loop: a point whose count fails costs the others nothing — the rest of the look is counted, the failed one is not taken as counted and counts when it comes again, and the failure is said once', () => {
  const r = rig();
  const both = (state, since) => [row('a', state, since), row('b', state, since)];
  r.index.rows = both('working', T0);
  r.step(0);
  const countPoint = r.pilot.countPoint;
  let fails = 1;
  r.pilot.countPoint = (...args) => { if (fails > 0) { fails -= 1; throw new Error('points.json could not be written'); } return countPoint(...args); };
  r.index.rows = both('your_turn', T0 + 1);
  assert.deepEqual(r.step(1000, true).map((p) => p.sessionId), ['b']);
  r.index.rows = both('working', T0 + 1); r.step(1000, true);
  r.index.rows = both('your_turn', T0 + 1);
  assert.deepEqual(r.step(1000, true).map((p) => p.sessionId), ['a']);
  assert.deepEqual([r.counted.map((c) => c[1]), r.logged.map((l) => l.slice(1))], [['turn_back', 'turn_back'], [['points.json could not be written']]]);
});

test('loop: a listener that throws stops no count — every point of the look is counted, and the other listeners hear each', () => {
  const r = rig();
  r.index.rows = [row('a', 'working'), row('b', 'working')];
  r.step(0);
  const heard = [];
  r.loop.on('point', () => { throw new Error('a listener\'s own trouble'); });
  r.loop.on('point', (p) => heard.push(p.sessionId));
  r.index.rows = [row('a', 'your_turn', T0 + 1), row('b', 'your_turn', T0 + 1)];
  assert.deepEqual(r.step(1000, true).map((p) => p.sessionId), ['a', 'b']);
  assert.deepEqual([r.counted.length, heard], [2, ['a', 'b']]);
});

test('loop: a session that keeps flapping stays remembered however many newer points pass — a repeat makes its key the newest, so it is counted once', () => {
  const others = Array.from({ length: SEEN_KEYS + 10 }, (_, i) => `o${i}`);
  const r = rig();
  const look = (s1, done) => [row('s1', s1, T0 + 1), ...others.map((id, i) => row(id, i < done ? 'your_turn' : 'working', T0 + 2))];
  let s1 = 0;
  let rest = 0;
  const step = (state, done) => {
    r.index.rows = look(state, done);
    for (const p of r.step(1000, true)) { if (p.sessionId === 's1') s1 += 1; else rest += 1; }
  };
  step('working', 0);
  // s1 hands its turn back and takes it again at every other look, while the others hand theirs back 100 at a time.
  for (let k = 0, done = 0; done < others.length; k += 1) {
    step(k % 2 ? 'working' : 'your_turn', done);
    if (k % 2) done = Math.min(others.length, done + 100);
  }
  step('your_turn', others.length); step('working', others.length); step('your_turn', others.length);
  assert.deepEqual([s1, rest], [1, others.length]);
});

test('loop: it remembers the last SEEN_KEYS points it counted — the one before them is forgotten and counts again, the oldest it remembers does not', () => {
  const ids = Array.from({ length: SEEN_KEYS + 1 }, (_, i) => `s${i}`);
  const r = rig();
  r.index.rows = ids.map((id) => row(id, 'working', T0 + 1));
  r.step(0);
  r.index.rows = ids.map((id) => row(id, 'your_turn', T0 + 1));
  assert.equal(r.step(1000, true).length, SEEN_KEYS + 1);
  r.index.rows = ids.map((id) => row(id, 'working', T0 + 1));
  r.step(1000, true);
  // s1, the oldest still remembered, comes back first; then s0, the one forgotten.
  r.index.rows = [row('s1', 'your_turn', T0 + 1), row('s0', 'your_turn', T0 + 1), ...ids.slice(2).map((id) => row(id, 'working', T0 + 1))];
  assert.deepEqual(r.step(1000, true).map((p) => p.sessionId), ['s0']);
});

// What a module loads, as the raw source text says it: every `from` or `import` not right after an ASCII letter or digit,
// `_`, `$` or `.`, then white space or none, then a quote (as test/unit/r9-export.test.js reads the core), or `import`
// then `(` then a quote — a load at run time, or a JSDoc type, of what the quotes hold. An `import(` of anything else is a
// load nobody can read here, and refused. A comment or a string that reads like a load counts as one.
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
function loadsOf(file) {
  const src = fs.readFileSync(file, 'utf8');
  const named = [...src.matchAll(/(?<![\w$.])(?:from|import)\s*(?:\(\s*)?['"]([^'"]+)['"]/g)].map(([, from]) => from);
  return [
    ...named.map((from) => (/^\.{1,2}\//.test(from) ? path.resolve(path.dirname(file), from) : from)),
    ...(/(?<![\w$.])import\s*\((?!\s*['"])/.test(src) ? ['import() of what no quote says'] : []),
  ];
}
const inside = (target, dir) => target.startsWith(path.join(SRC, dir) + path.sep);
// The dependency rule of src/pilot: it loads src/core, src/store, src/assist and the platform's own modules (`node:`),
// and nothing else — not src/server, src/cli, src/hooks or web, nor a package. Nothing under src/server loads src/pilot:
// the tower makes the watch and hands it over.
const PILOT_MAY = ['core', 'store', 'assist'];
const pilotMay = (target) => target.startsWith('node:') || PILOT_MAY.some((dir) => inside(target, dir));

test('loop: src/pilot loads src/core, src/store, src/assist and node: modules only — never src/server, src/cli, src/hooks or web — and nothing under src/server loads src/pilot', () => {
  const pilot = walk(path.join(SRC, 'pilot'));
  assert.ok(pilot.some((f) => f.endsWith(path.join('pilot', 'loop.js'))), 'the scan reaches src/pilot/loop.js');
  const stray = pilot.flatMap((file) => loadsOf(file).filter((t) => !pilotMay(t)).map((t) => `${path.relative(SRC, file)} loads ${path.isAbsolute(t) ? path.relative(SRC, t) : t}`));
  assert.deepEqual(stray, []);
  const server = walk(path.join(SRC, 'server'));
  assert.ok(server.some((f) => f.endsWith(path.join('routes', 'pilot.js'))), 'the scan reaches src/server/routes/pilot.js');
  const into = server.flatMap((file) => loadsOf(file).filter((t) => inside(t, 'pilot')).map((t) => `${path.relative(SRC, file)} loads ${path.relative(SRC, t)}`));
  assert.deepEqual(into, []);
});
