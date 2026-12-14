// The live demo can wake a resting session (D93): its docs-site session is hooked, on a Claude Code that can be woken
// (src/core/version.js, WAKE_MIN_CLAUDE) and alive by the registry, and a fake waiter (src/demo/scenarios.js startWaiter)
// arms with the desk and polls it as a real waiter would — through the wake server's armWake and pollWake (I7: the shape
// assumed here until that server merges; a desk without them starts none). When the desk hands it directives it leaves
// what a woken Claude Code would: the waiter's `Wait woke` line, a turn that opens, the hook output with the markers, the
// turn's end, and a new waiter. Waking is turned on in the demo's own policy only, and only where a waiter runs. It arms
// with the transcript as it stands (the newest assistant record, the newest prompt), as the tower's own route arms a real
// waiter (Index wakeArmFacts), so the tower's next read of the transcript does not take the rest for a new turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { buildDemo, writeDemo, startPulse, startWaiter, DEMO_POLL_MS } from '../../src/demo/scenarios.js';
import { encodeCwd } from '../../src/demo/fabricate.js';
import { versionAtLeast, WAKE_MIN_CLAUDE } from '../../src/core/version.js';
import { WAKE_HEADER, WAKE_LOST_MS } from '../../src/core/wake.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

/** A record's time in the transcript's own clock. */
const at = (r) => Date.parse(r.timestamp);
/** The newest of the session's records of a type, by the transcript's clock. */
const newest = (records, type) => Math.max(...records.filter((r) => r.type === type && !r.isSidechain).map(at));

/**
 * A desk with the wake server's two calls, as design-wake §6.2 gives them: answers queued by the test. `armed(n)` resolves
 * once the waiter has armed n times: the test waits on the fake waiter's own steps, never on a fixed time (lesson 10).
 */
function wakeDesk(answers) {
  const calls = { arm: [], poll: [], done: [] };
  const waits = [];
  return {
    calls,
    armed: (n) => new Promise((resolve) => { if (calls.arm.length >= n) resolve(); else waits.push({ n, resolve }); }),
    armWake(body, facts) {
      calls.arm.push({ body, facts });
      for (const w of waits.filter((x) => calls.arm.length >= x.n)) { waits.splice(waits.indexOf(w), 1); w.resolve(); }
      return { until: Date.now() + 3_600_000 };
    },
    pollWake(waiter, ms, o) { calls.poll.push({ waiter, ms, o }); return Promise.resolve(answers.length ? answers.shift() : new Promise(() => {})); },
    wakeDone(waiter, outcome) { calls.done.push({ waiter, outcome }); },
  };
}

test('the demo\'s resting session can be woken once a waiter arms: hooked, a Claude Code new enough, its process alive', () => {
  const demo = buildDemo(Date.now());
  const s5 = demo.waking;
  assert.equal(s5.cwd, '/work/docs-site');
  assert.equal(versionAtLeast(s5.version, WAKE_MIN_CLAUDE), true, s5.version);
  assert.equal(s5.registry?.status, 'idle', 'alive by the registry, its turn over');
  const home = tmpDir('centaur-demo-home-');
  const state = new State(home);
  demo.after({ requestApproval() {}, setNorthStar() {}, queueDirective() {} }, state);
  assert.ok(fs.readFileSync(state.eventsFile(s5.id), 'utf8').split('\n').some((l) => l.includes('SessionStart')), 'hooked: its telemetry is there');
});

test('a desk without the wake server, or one only read, starts no waiter — and the demo\'s policy is left as it was', () => {
  const root = tmpDir('centaur-demo-root-');
  const state = new State(tmpDir('centaur-demo-home-'));
  const session = buildDemo(Date.now()).waking;
  for (const desk of [{}, null, { ...wakeDesk([]), readOnly: true }]) {
    const stop = startWaiter({ root, desk, state, session });
    assert.equal(typeof stop, 'function');
    stop();
    assert.equal(fs.existsSync(state.configFile()), false, 'no policy written');
  }
});

test('the fake waiter arms with the desk, polls it well inside a waiter\'s lost time, and wakes the session when handed directives', { timeout: 20_000 }, async () => {
  const root = tmpDir('centaur-demo-root-');
  const home = tmpDir('centaur-demo-home-');
  const state = new State(home);
  fs.writeFileSync(state.configFile(), JSON.stringify({ gate: { approveGrants: true } }));
  const demo = buildDemo(Date.now(), { tmp: path.join(root, 'tmp') });
  const session = demo.waking;
  const file = path.join(root, 'projects', encodeCwd(session.cwd), `${session.id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  const desk = wakeDesk([{ wake: null }, { wake: { items: [{ id: 'd-wake-1', text: '사이드바 링크도 확인해줘' }], ack: null } }]);
  const stop = startWaiter({ root, desk, state, session, stepMs: 5 });
  try {
    assert.equal(DEMO_POLL_MS < WAKE_LOST_MS, true, 'it polls more often than a waiter is taken for gone');
    const config = JSON.parse(fs.readFileSync(state.configFile(), 'utf8'));
    assert.deepEqual(config, { gate: { approveGrants: true }, wake: { enabled: true } }, 'waking on in the demo\'s own policy, the rest kept');
    assert.equal(desk.calls.arm.length, 1);
    const [{ body, facts }] = desk.calls.arm;
    assert.equal(body.sessionId, session.id);
    assert.match(body.waiter, /^[0-9a-f]{32}$/);
    assert.deepEqual([body.endsOnQuestion, body.background, body.endKey], [false, 0, null]);
    assert.deepEqual([facts.known, facts.headless, facts.version, facts.policy.wake.enabled], [true, false, session.version, true]);
    // The transcript as it stands: its newest assistant record, and no prompt newer than the facts say — what the tower's
    // own route gives a real waiter (Index wakeArmFacts), so its next read sees no new turn.
    const before = [...session.records];
    assert.equal(facts.turnTs, newest(before, 'assistant'));
    assert.ok(Number.isFinite(facts.promptTs) && facts.promptTs >= newest(before, 'user'), `${facts.promptTs}`);
    // The waiter's timers hold no process open (a demo stops with its tower): the test holds it while the steps run.
    const hold = setInterval(() => {}, 1000);
    try { await desk.armed(2); } finally { clearInterval(hold); }
    assert.deepEqual(desk.calls.poll.slice(0, 2).map((p) => p.waiter), [body.waiter, body.waiter], 'it polls again after a poll that handed nothing');
    assert.ok(desk.calls.poll.every((p) => p.ms === DEMO_POLL_MS && p.o.policy.wake.enabled === true));
    // The waiter's line, as src/hooks/waiter.js writes it.
    const events = fs.readFileSync(state.eventsFile(session.id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.event === 'Wait' && e.phase === 'woke' && JSON.stringify(e.ids) === '["d-wake-1"]'), JSON.stringify(events.slice(-3)));
    // The turn the wake opened: its reminder first, as a plain user record — the shape normalize reads as the tower's
    // (not measured, I6) — then the answer and the turn's end. Its markers say the directive reached the session.
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const reminder = lines.find((r) => r.type === 'user' && typeof r.message?.content === 'string' && r.message.content.startsWith(WAKE_HEADER));
    assert.ok(reminder, 'the wake\'s reminder is in the transcript');
    assert.ok(reminder.message.content.includes('[centaur:directive:d-wake-1]\n사이드바 링크도 확인해줘'));
    assert.equal(lines.some((r) => r.type === 'attachment' && r.attachment?.type?.startsWith('hook_')), false, 'no invented hook record');
    const after = lines.slice(lines.indexOf(reminder) + 1);
    assert.ok(after.some((r) => r.type === 'assistant'), 'the turn it opened answers after it');
    assert.equal(lines.at(-1).type, 'assistant');
    // Resting again: a new waiter, armed with the turn the wake opened.
    assert.equal(desk.calls.arm.length, 2);
    assert.notEqual(desk.calls.arm[1].body.waiter, body.waiter);
    assert.equal(desk.calls.arm[1].facts.turnTs, newest(session.records, 'assistant'));
    assert.ok(desk.calls.arm[1].facts.turnTs > facts.turnTs);
  } finally { stop(); }
  assert.deepEqual(desk.calls.done.map((d) => d.outcome), ['deadline'], 'stopped with the demo: the waiter it held is let go');
});

test('the pulse starts and stops what rides with it: a live demo\'s waiter, never a snapshot\'s or a --once run\'s', () => {
  const root = tmpDir('centaur-demo-root-');
  const state = new State(tmpDir('centaur-demo-home-'));
  const desk = { requestApproval() {}, setNorthStar() {}, queueDirective() {} };
  const demo = writeDemo(root, desk, state);
  assert.equal(typeof demo.pulse.alongside, 'function');
  let started = 0;
  let stopped = 0;
  demo.pulse.alongside = () => { started += 1; return () => { stopped += 1; }; };
  assert.equal(started, 0, 'writing the demo starts nothing');
  const stop = startPulse(root, demo.pulse, 60_000);
  assert.equal(started, 1);
  stop();
  assert.equal(stopped, 1);
});

// With the wake server's desk and index (P9a: the desk's armWake and pollWake, the index's observeWake), the live demo's
// resting session is one the tower says can be woken: the waiter armed as the pulse starts outlives the tower's first
// read of the transcript. Until that server is in this tree its desk has no armWake, and there is nothing to arm with.
test('the live demo\'s resting session can be woken by the tower itself: its waiter outlives the tower\'s first read', { skip: typeof Desk.prototype.armWake !== 'function' && 'the wake server (desk armWake) is not in this tree yet', timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-demo-root-');
  const state = new State(tmpDir('centaur-demo-home-'));
  const desk = new Desk({ state });
  const demo = writeDemo(root, desk, state);
  const stop = startPulse(root, demo.pulse, 60_000);
  const index = new Index({ roots: [root], state, desk, isAlive: () => true, procStartOf: () => null });
  try {
    await index.scan();
    const id = demo.waking.id;
    const row = index.overview().sessions.find((r) => r.id === id);
    assert.equal(row.wake?.ready, true, JSON.stringify({ wake: row.wake, last: desk.wakeOf?.(id)?.last ?? null }));
    assert.equal(desk.liveWaiter(id)?.status, 'waiting');
  } finally { stop(); index.stop?.(); }
});
