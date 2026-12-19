// The wake waiter (src/hooks/waiter.js; D93, D94): the asyncRewake hook that waits behind a resting session's Stop for
// what the human sends it from the tower. It ends with 2 only when the tower it armed with hands it directives to wake
// the session with, and with 0 every other way. Its input and output come in as `io`, so these run with no tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { wakeText } from '../../src/core/wake.js';
import { runWaiter, processIo, endKeyOf, WAKE_HARD_SEC, POLL_MS, MIN_GAP_MS, BACKOFF_MS, RECONNECT_GRACE_MS } from '../../src/hooks/waiter.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '11111111-aaaa-4bbb-8ccc-000000000001';
const T0 = 1_800_000_000_000;
const TOWER = { pid: 4242, port: 7373, heartbeatAt: T0 };
const ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const STOP = { session_id: SID, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: '테스트를 모두 통과했습니다.' };
/** The key the tower hands out when it arms (D93): 128 random bits as base64url. Only the tower and this waiter know it. */
const KEY = 'q7X2mN9pL4vR8sT1wY6zAb';
const ARMED = { until: T0 + 3_600_000, pollMs: 25_000, key: KEY };
/** The tower's answers to a poll: nothing yet, or the directives to wake with — each with the key it armed with. */
const IDLE = { key: KEY, wake: null };
const woke = (items, ack = null) => ({ key: KEY, wake: { items, ack } });
const sha =(text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
/** In `towers`: no tower.json at all (the tower's stop removed it), where null is a record whose heartbeat is stale. */
const GONE = Symbol('no tower.json');
/** More requests than any case here makes: a waiter caught in a loop is answered with a close, so the case fails, not hangs. */
const CALL_CAP = 200;

/**
 * A waiter's world with no tower: `script` answers each request by kind (arm, poll, done) in turn, the last answer of a
 * kind repeating; an answer may be a value, an Error to throw, or a function of the request. A poll that answers
 * {wake:null} takes the time it was asked to wait, as a long poll does, unless `instant`. `towers` are the reads of
 * tower.json in turn (the last repeating), `pidAlive` says whether a process is alive.
 */
function world({ input = STOP, config = ON, towers = [TOWER], script = {}, parentAlive = () => true, pidAlive = () => true, argv = [], instant = false } = {}) {
  const t = { now: T0 };
  const calls = [];
  const events = [];
  const errors = [];
  const sleeps = [];
  const order = [];
  const out = { stderr: '', stdout: '' };
  const seen = { arm: 0, poll: 0, done: 0, tower: 0 };
  const exits = [];
  const pids = [];
  let last = null;
  const kindOf = (method, route) => (method === 'POST' && route === '/hook/wake' ? 'arm' : route.endsWith('/done') ? 'done' : 'poll');
  const io = {
    readStdin: async () => (typeof input === 'string' ? input : JSON.stringify(input)),
    config: () => { if (config instanceof Error) throw config; return config; },
    tower: () => { const v = towers[Math.min(seen.tower, towers.length - 1)]; seen.tower += 1; last = v; if (v instanceof Error) throw v; return v === GONE ? null : v; },
    towerRecorded: () => last !== GONE,
    pidAlive: (pid) => { pids.push(pid); return pidAlive(pid, t.now); },
    call: async (tower, method, route, body, timeoutMs) => {
      const kind = kindOf(method, route);
      if (calls.length >= CALL_CAP) return { exit: 'call_cap' };
      const wait = Number(/[?&]wait=(\d+)/.exec(route)?.[1] ?? NaN);
      calls.push({ kind, tower, method, route, body, timeoutMs, wait, at: t.now });
      const list = script[kind] ?? (kind === 'arm' ? [ARMED] : kind === 'poll' ? [IDLE] : [{ ok: true }]);
      let a = list[Math.min(seen[kind], list.length - 1)];
      seen[kind] += 1;
      if (typeof a === 'function') a = a({ kind, route, body, wait, now: t.now });
      if (a instanceof Error) throw a;
      if (kind === 'poll' && a && a.wake === null && !instant && Number.isFinite(wait)) t.now += wait;
      return a;
    },
    now: () => t.now,
    sleep: async (ms) => { sleeps.push(ms); t.now += ms; },
    random: () => 0.5,
    randomHex: (bytes) => 'ab'.repeat(bytes),
    ppid: 777,
    pid: 888,
    parentAlive: (ppid) => parentAlive(ppid, t.now),
    appendEvent: (sessionId, event) => events.push({ sessionId, ...event }),
    logError: (text) => errors.push(text),
    stderr: { write: (chunk, cb) => { order.push('stderr'); out.stderr += chunk; setImmediate(cb); return true; } },
    stdout: { write: (chunk, cb) => { order.push('stdout'); out.stdout += chunk; setImmediate(cb); return true; } },
    exit: (code) => { order.push(`exit ${code}`); exits.push(code); },
  };
  return { io, t, calls, events, errors, sleeps, order, out, seen, exits, pids, run: () => runWaiter(argv, io) };
}
const http404 = () => Object.assign(new Error('tower answered 404'), { status: 404 });
const refused = () => Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

test('the constants: the hook\'s timeout, the poll, the gaps between tries', () => {
  assert.equal(WAKE_HARD_SEC, 43_500);
  assert.equal(POLL_MS, 25_000);
  assert.equal(MIN_GAP_MS, 500);
  assert.deepEqual(BACKOFF_MS, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
  assert.equal(RECONNECT_GRACE_MS, 300_000);
});

test('off (D94, the default): with wake.enabled not true it ends with 0 at once — no tower read, nothing asked', async () => {
  for (const config of [{ wake: { enabled: false } }, {}, { wake: { enabled: 'true' } }]) {
    const w = world({ config });
    assert.equal(await w.run(), 0, JSON.stringify(config));
    assert.deepEqual([w.calls.length, w.seen.tower, w.out.stderr, w.out.stdout, w.exits], [0, 0, '', '', [0]]);
  }
});

test('nobody to wake it, or nothing it should wait for: 0, and nothing asked', async () => {
  const cases = [
    ['no tower running', { towers: [null] }],
    ['a tower record with no usable port', { towers: [{ pid: 4242, heartbeatAt: T0 }] }],
    ['a subagent\'s Stop', { input: { ...STOP, agent_id: 'agent-1' } }],
    ['an unsafe session id', { input: { ...STOP, session_id: '../x' } }],
    ['no session id', { input: { hook_event_name: 'Stop' } }],
    ['input that is not JSON', { input: 'not json' }],
    ['input that is not one object', { input: '[]' }],
    ['no input', { input: '' }],
  ];
  for (const [what, o] of cases) {
    const w = world(o);
    assert.equal(await w.run(), 0, what);
    assert.deepEqual([w.calls.length, w.out.stderr, w.errors.length], [0, '', 0], what);
  }
});

test('arming: the tower is told words and numbers about the turn\'s end, never the message (rule 7)', async () => {
  const message = 'sk-ant-secret 키를 .env에 넣을까요?';
  const w = world({ input: { ...STOP, stop_hook_active: true, last_assistant_message: message, background_tasks: [{ id: 'a' }, { id: 'b' }] }, argv: ['--hard', '600'], script: { poll: [{ exit: 'turn_started' }] } });
  assert.equal(await w.run(), 0);
  const arm = w.calls[0];
  assert.deepEqual([arm.kind, arm.method, arm.route, arm.timeoutMs], ['arm', 'POST', '/hook/wake', 4_000]);
  assert.deepEqual(arm.body, { sessionId: SID, waiter: 'ab'.repeat(16), endsOnQuestion: true, endKey: sha(message), background: 2, stopActive: true, ppid: 777, pid: 888, hardSec: 600 });
  assert.ok(!JSON.stringify(w.calls).includes('sk-ant-secret') && !JSON.stringify(w.events).includes('sk-ant-secret'));
  assert.deepEqual(w.events.map((e) => [e.sessionId, e.event, e.phase, e.why ?? null]), [[SID, 'Wait', 'armed', null], [SID, 'Wait', 'closed', 'turn_started']]);

  // No message: the turn's end is not known (null), and there is no key to match a Stop by.
  const v = world({ input: { session_id: SID, hook_event_name: 'Stop' }, script: { poll: [{ exit: 'off' }] } });
  await v.run();
  assert.deepEqual([v.calls[0].body.endsOnQuestion, v.calls[0].body.endKey, v.calls[0].body.background, v.calls[0].body.stopActive, v.calls[0].body.hardSec], [null, null, 0, false, WAKE_HARD_SEC]);
  // The key is the Stop hook's (C17): SHA-256 of the message, its first 16 hex digits.
  assert.equal(endKeyOf('끝'), sha('끝'));
  assert.equal(endKeyOf(undefined), null);
  assert.equal(endKeyOf(42), null);
  // A --hard out of range is not taken.
  for (const hard of ['0', '86401', 'x', '1.5']) {
    const u = world({ argv: ['--hard', hard], script: { poll: [{ exit: 'off' }] } });
    await u.run();
    assert.equal(u.calls[0].body.hardSec, WAKE_HARD_SEC, hard);
  }
});

test('the tower it armed with is the only one it talks to: a changed tower.json ends it with 0, asking the new one nothing (wake review)', async () => {
  for (const changed of [{ ...TOWER, port: 7374 }, { ...TOWER, pid: 4243 }, { ...TOWER, host: '10.0.0.5' }]) {
    // Read to pin, read before arming, read before the second poll: that one has moved.
    const w = world({ towers: [TOWER, { ...TOWER, heartbeatAt: T0 + 5 }, changed] });
    assert.equal(await w.run(), 0, JSON.stringify(changed));
    assert.deepEqual(w.calls.map((c) => c.kind), ['arm', 'poll'], JSON.stringify(changed));
    for (const c of w.calls) assert.deepEqual([c.tower.pid, c.tower.port, c.tower.host], [TOWER.pid, TOWER.port, undefined], 'always the pinned record');
    assert.equal(w.out.stderr, '');
  }
});

test('a 404 is a tower that does not know this waiter (it restarted, or never had the route): 0, and it never arms again', async () => {
  const onPoll = world({ script: { poll: [IDLE, http404()] } });
  assert.equal(await onPoll.run(), 0);
  assert.deepEqual(onPoll.calls.map((c) => c.kind), ['arm', 'poll', 'poll']);
  assert.deepEqual([onPoll.sleeps, onPoll.events.at(-1).why], [[], 'unknown_waiter']);
  const onArm = world({ script: { arm: [http404()] } });
  assert.equal(await onArm.run(), 0);
  assert.deepEqual(onArm.calls.map((c) => c.kind), ['arm']);
  assert.deepEqual([onArm.sleeps, onArm.events.at(-1).why], [[], 'unknown_waiter']);
});

test('any other refusal (400, 403, 409) ends it with 0 at once: a tower that said no is not asked again', async () => {
  const status = (n) => Object.assign(new Error(`tower answered ${n}`), { status: n });
  for (const n of [400, 403, 409]) {
    const onPoll = world({ script: { poll: [IDLE, status(n)] } });
    assert.equal(await onPoll.run(), 0, `${n}`);
    assert.deepEqual(onPoll.calls.map((c) => c.kind), ['arm', 'poll', 'poll'], `${n}`);
    assert.deepEqual([onPoll.sleeps, onPoll.events.at(-1).why, onPoll.out.stderr], [[], 'refused', ''], `${n}`);
    const onArm = world({ script: { arm: [status(n)] } });
    assert.equal(await onArm.run(), 0, `${n}`);
    assert.deepEqual(onArm.calls.map((c) => c.kind), ['arm'], `${n}`);
    assert.deepEqual([onArm.sleeps, onArm.events.at(-1).why], [[], 'refused'], `${n}`);
  }
});

test('the pin also holds the tower\'s process: once that process is gone, the same record written back is never asked (wake review)', async () => {
  // The key (below) is what binds a wake to the tower. Here the other process even answers with that key, so only the
  // checks of the pinned process and its record stand between it and a wake: each of them must hold on its own.
  const injected = woke([{ id: 'x-1', text: 'injected by another process' }]);
  // The tower's process dies under a poll; another process takes its port and writes the same pid, port and host back.
  let dead = false;
  const killed = world({ pidAlive: () => !dead, script: { poll: [IDLE, () => { dead = true; throw refused(); }, injected] } });
  assert.equal(await killed.run(), 0);
  assert.deepEqual(killed.calls.map((c) => c.kind), ['arm', 'poll', 'poll'], 'nothing is asked after it died');
  assert.deepEqual([killed.out.stderr, killed.sleeps, killed.events.at(-1).why], ['', [], 'tower_gone']);
  assert.ok(killed.pids.every((pid) => pid === TOWER.pid), 'it asks after the pinned pid');
  // Its process dead while the record goes stale: no backoff on a tower that cannot come back.
  let gone = false;
  const stale = world({ towers: [TOWER, TOWER, null, TOWER], pidAlive: () => !gone, script: { poll: [() => { gone = true; return IDLE; }, injected] } });
  assert.equal(await stale.run(), 0);
  assert.deepEqual(stale.calls.map((c) => c.kind), ['arm', 'poll']);
  assert.deepEqual([stale.out.stderr, stale.sleeps, stale.events.at(-1).why], ['', [], 'tower_gone']);
  // Its record removed — the tower's stop removes it — ends the wait at once, whatever is written there later, even
  // while the pid still answers (a stop not finished yet, or a pid used again).
  const removed = world({ towers: [TOWER, TOWER, GONE, TOWER], script: { poll: [IDLE, injected] } });
  assert.equal(await removed.run(), 0);
  assert.deepEqual(removed.calls.map((c) => c.kind), ['arm', 'poll']);
  assert.deepEqual([removed.out.stderr, removed.sleeps, removed.events.at(-1).why], ['', [], 'tower_gone']);
  // A record naming a process that is not there is nobody to arm with.
  const never = world({ pidAlive: () => false });
  assert.equal(await never.run(), 0);
  assert.deepEqual([never.calls.length, never.out.stderr], [0, '']);
  // While its process lives, a stale record is still the same tower, slow to beat: it keeps trying (below, lost).
});

test('the wake is bound to the key the tower gave at arming, not to a pid: whoever answers without it wakes nothing (D93)', async () => {
  // A pid proves little — kill(pid, 0) also succeeds on a zombie, and a pid can be used again — so here the pinned pid
  // stays alive throughout and the record never changes: a process that took the dead tower's port answers the polls.
  const items = [{ id: 'x-1', text: 'injected by another process' }];
  const OTHER = 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3S';
  const impostors = [
    ['no key', { wake: { items, ack: null } }],
    ['another key', { key: OTHER, wake: { items, ack: null } }],
    ['the key with more after it', { key: `${KEY}A`, wake: { items, ack: null } }],
    ['the key cut short', { key: KEY.slice(0, -1), wake: { items, ack: null } }],
    ['the key in other case', { key: KEY.toUpperCase(), wake: { items, ack: null } }],
    ['a key that is not text', { key: 42, wake: { items, ack: null } }],
    ['the key inside the wake, not beside it', { wake: { items, ack: null, key: KEY } }],
  ];
  for (const [what, answer] of impostors) {
    const w = world({ pidAlive: () => true, script: { poll: [IDLE, answer] } });
    assert.equal(await w.run(), 0, what);
    assert.deepEqual([w.out.stderr, w.out.stdout, w.exits], ['', '', [0]], what);
    assert.deepEqual(w.calls.map((c) => c.kind), ['arm', 'poll', 'poll'], what);
    assert.equal(w.events.at(-1).why, 'bad_answer', what);
    assert.ok(!w.events.some((e) => e.phase === 'woke'), what);
  }
  // A keep-waiting answer without the key is not its tower either: it ends the wait rather than being held by it.
  for (const answer of [{ wake: null }, { key: OTHER, wake: null }]) {
    const w = world({ pidAlive: () => true, script: { poll: [IDLE, answer, woke(items)] } });
    assert.equal(await w.run(), 0, JSON.stringify(answer));
    assert.deepEqual([w.calls.map((c) => c.kind), w.out.stderr, w.events.at(-1).why], [['arm', 'poll', 'poll'], '', 'bad_answer'], JSON.stringify(answer));
  }
  // A close wakes nothing, so it ends the wait with or without the key.
  const close = world({ script: { poll: [{ exit: 'expired' }] } });
  assert.equal(await close.run(), 0);
  assert.equal(close.events.at(-1).why, 'expired');
  // The tower it armed with, answering with the key it gave: the session wakes.
  const own = world({ pidAlive: () => true, script: { poll: [IDLE, woke(items)] } });
  assert.equal(await own.run(), 2);
  assert.equal(own.out.stderr, wakeText(items, null));
});

test('arming needs a key of 128 random bits or more: a tower that gives none is not armed with, and nothing is woken', async () => {
  const bad = [
    ['no key', { until: ARMED.until }],
    ['an empty key', { ...ARMED, key: '' }],
    ['21 base64url characters (126 bits)', { ...ARMED, key: KEY.slice(0, 21) }],
    ['31 hex digits (124 bits)', { ...ARMED, key: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d' }],
    ['24 hex digits (96 bits)', { ...ARMED, key: '0123456789abcdef01234567' }],
    ['a key that is not text', { ...ARMED, key: 1234567890123456789012 }],
    ['characters outside base64url', { ...ARMED, key: 'q7X2mN9pL4vR8sT1wY6zA+' }],
    ['a space in it', { ...ARMED, key: 'q7X2mN9pL4vR8sT 1wY6zAb' }],
    ['a key past any sensible length', { ...ARMED, key: 'k'.repeat(129) }],
  ];
  for (const [what, armed] of bad) {
    const w = world({ script: { arm: [armed], poll: [woke([{ id: 'x-1', text: 'go' }])] } });
    assert.equal(await w.run(), 0, what);
    assert.deepEqual(w.calls.map((c) => c.kind), ['arm'], what);
    assert.deepEqual([w.out.stderr, w.events.map((e) => [e.phase, e.why ?? null])], ['', [['closed', 'bad_answer']]], what);
  }
  // 22 base64url characters, 32 hex digits, 43 base64url characters (32 bytes): each is armed with, and wakes with itself.
  for (const key of [KEY, 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6', 'Ab-_'.repeat(10) + 'xyz']) {
    const w = world({ script: { arm: [{ ...ARMED, key }], poll: [{ key, wake: null }, { key, wake: { items: [{ id: 'x-1', text: 'go' }], ack: null } }] } });
    assert.equal(await w.run(), 2, key);
  }
});

test('the key stays in the waiter\'s memory: never sent back to the tower, never in telemetry, stderr or hook-errors.log', async () => {
  const items = [{ id: 'm1-0a1b2c3d4e', text: '테스트부터 돌려줘' }];
  const w = world({ script: { poll: [IDLE, IDLE, woke(items)] } });
  assert.equal(await w.run(), 2);
  const sent = JSON.stringify(w.calls.map((c) => [c.method, c.route, c.body]));
  assert.ok(!sent.includes(KEY), sent);
  assert.ok(!JSON.stringify(w.events).includes(KEY));
  assert.ok(!w.out.stderr.includes(KEY) && !w.out.stdout.includes(KEY));
  // Its end told to the tower, and an exception after arming written down: neither carries it.
  const ended = world({ script: { arm: [{ ...ARMED, until: T0 + 30_000 }] } });
  assert.equal(await ended.run(), 0);
  assert.equal(ended.calls.at(-1).kind, 'done');
  assert.ok(!JSON.stringify(ended.calls).includes(KEY));
  let checks = 0;
  const failed = world({ parentAlive: () => { checks += 1; if (checks > 1) throw new Error('boom'); return true; } });
  assert.equal(await failed.run(), 0);
  assert.ok(!JSON.stringify(failed.calls).includes(KEY) && !failed.errors.join('').includes(KEY));
});

test('the tower closes the wait — a newer turn, the window, the human took it back, another waiter: 0 and nothing woken', async () => {
  for (const why of ['turn_started', 'expired', 'withdrawn', 'superseded', 'evicted', 'off']) {
    const w = world({ script: { poll: [IDLE, { exit: why }] } });
    assert.equal(await w.run(), 0, why);
    assert.deepEqual([w.out.stderr, w.out.stdout], ['', ''], why);
    assert.deepEqual(w.events.at(-1), { sessionId: SID, event: 'Wait', phase: 'closed', why });
  }
  // Closed at arming: never polls.
  const atArm = world({ script: { arm: [{ exit: 'unknown_session' }] } });
  assert.equal(await atArm.run(), 0);
  assert.deepEqual(atArm.calls.map((c) => c.kind), ['arm']);
  // A word that is not a plain word is not written down.
  const odd = world({ script: { poll: [{ exit: 'Not A Word!' }] } });
  assert.equal(await odd.run(), 0);
  assert.equal(odd.events.at(-1).why, null);
  // An answer it does not understand is not a wake either, with the key or without it.
  for (const bad of [{}, null, 'wake', { key: KEY }, { key: KEY, wake: 'yes' }, { key: KEY, wake: {} }, { key: KEY, wake: { items: 'x' } }]) {
    const w = world({ script: { poll: [bad] } });
    assert.equal(await w.run(), 0, JSON.stringify(bad));
    assert.equal(w.out.stderr, '', JSON.stringify(bad));
  }
});

test('the wake: the framed directives on stderr, a short line on stdout, then 2 — in that order', async () => {
  const items = [{ id: 'm1a2b3-0a1b2c3d4e', text: '테스트를 돌리고 결과를 알려줘' }];
  const w = world({ script: { poll: [IDLE, woke(items, 'question')] } });
  assert.equal(await w.run(), 2);
  assert.equal(w.out.stderr, wakeText(items, 'question'));
  assert.equal(w.out.stdout, 'centaur-wake 1\n', 'stdout is never empty when it wakes (hooks.md: an empty stdout and "No such file" on stderr reads as a missing script)');
  assert.deepEqual(w.order, ['stderr', 'stdout', 'exit 2'], 'each write is done before the exit');
  assert.deepEqual(w.exits, [2], 'it exits once');
  assert.deepEqual(w.events.at(-1), { sessionId: SID, event: 'Wait', phase: 'woke', ids: ['m1a2b3-0a1b2c3d4e'] });
  assert.ok(!JSON.stringify(w.events).includes('테스트'), 'the telemetry holds ids, never the words (rule 7)');
  assert.ok(!w.calls.some((c) => c.kind === 'done'));

  // Items it could not frame are dropped; with none left it wakes nothing.
  const none = world({ script: { poll: [woke([{ id: 'bad id', text: 'x' }, { id: 'ok' }])] } });
  assert.equal(await none.run(), 0);
  assert.deepEqual([none.out.stderr, none.out.stdout], ['', '']);
});

test('any exception ends it with 0 and one line in hook-errors.log, never a wake', async () => {
  const boom = new Error('boom');
  const cases = [
    ['reading the tower record', { towers: [boom] }],
    ['reading the policy', { config: boom }],
    ['checking the parent', { parentAlive: () => { throw boom; } }],
    ['reading stdin', {}, (w) => { w.io.readStdin = async () => { throw boom; }; }],
  ];
  for (const [what, o, edit] of cases) {
    const w = world(o);
    edit?.(w);
    assert.equal(await w.run(), 0, what);
    assert.equal(w.errors.length, 1, what);
    assert.match(w.errors[0], / Wait .*boom/, what);
    assert.equal(w.out.stderr, '', what);
  }
  // Once armed, it tells the tower it is gone — best effort, and a failure to tell is not a second error.
  let checks = 0;
  const w = world({ parentAlive: () => { checks += 1; if (checks > 1) throw boom; return true; }, script: { done: [refused()] } });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.calls.map((c) => [c.kind, c.body?.outcome ?? null]), [['arm', null], ['poll', null], ['done', 'error']]);
  assert.equal(w.errors.length, 1);
});

test('its own end: the window the tower gave, or before Claude Code would kill it, whichever is first — and it says so', async () => {
  const w = world({ script: { arm: [{ ...ARMED, until: T0 + 60_000 }] } });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.calls.filter((c) => c.kind === 'poll').map((c) => c.wait), [25_000, 25_000, 10_000], 'it never asks past the window');
  const done = w.calls.at(-1);
  assert.deepEqual([done.kind, done.method, done.route, done.body, done.timeoutMs], ['done', 'POST', `/hook/wake/${'ab'.repeat(16)}/done`, { outcome: 'deadline' }, 1_500]);
  assert.equal(w.t.now, T0 + 60_000);

  // A short hook timeout: 600 s less its margin (a quarter, at most two minutes) comes before the tower's hour.
  const short = world({ argv: ['--hard', '600'] });
  assert.equal(await short.run(), 0);
  assert.equal(short.t.now, T0 + 480_000);
  assert.equal(short.calls.at(-1).body.outcome, 'deadline');
  // An until the tower did not give as a number leaves its own deadline.
  const noUntil = world({ argv: ['--hard', '600'], script: { arm: [{ ...ARMED, until: 'soon' }] } });
  assert.equal(await noUntil.run(), 0);
  assert.equal(noUntil.t.now, T0 + 480_000);
});

test('the session\'s process gone: it says so and ends with 0', async () => {
  const w = world({ parentAlive: (ppid, now) => { assert.equal(ppid, 777); return now < T0 + 50_000; } });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.calls.at(-1).body, { outcome: 'parent_gone' });
});

test('lost: the tower it armed with does not answer — it tries again with growing gaps, and lets go after five minutes', async () => {
  for (const failure of [refused(), Object.assign(new Error('tower answered 503'), { status: 503 })]) {
    const w = world({ script: { poll: [failure] } });
    assert.equal(await w.run(), 0);
    assert.deepEqual(w.sleeps.slice(0, 7), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    assert.ok(w.t.now - T0 > RECONNECT_GRACE_MS && w.t.now - T0 < RECONNECT_GRACE_MS + 31_000, `${w.t.now - T0}`);
    assert.equal(w.out.stderr, '');
    assert.ok(w.calls.every((c) => c.tower.port === TOWER.port));
  }
  // Its record gone stale (no heartbeat) is lost too, not a reason to look elsewhere.
  const stale = world({ towers: [TOWER, TOWER, null] });
  assert.equal(await stale.run(), 0);
  assert.deepEqual(stale.calls.map((c) => c.kind), ['arm', 'poll']);
  // An answer again clears the count: the gaps start over.
  const back = world({ script: { poll: [refused(), refused(), IDLE, refused(), { exit: 'expired' }] } });
  assert.equal(await back.run(), 0);
  assert.deepEqual(back.sleeps, [1_000, 2_000, 1_000]);
});

test('an arm that gets no answer is never sent again: 0 at once, and the next Stop starts a new waiter (D93)', async () => {
  // A second arm would go to whatever holds the port by then, and a process that took it would answer with a key of its
  // own: the key binds a wake only to an arm whose answer came back. So the arm is sent once, and the backoff is only for
  // polls after a keyed arm. The pinned pid stays alive throughout, as a zombie's or a reused pid does.
  const items = [{ id: 'x-1', text: 'injected by another process' }];
  const timedOut = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const http503 = () => Object.assign(new Error('tower answered 503'), { status: 503 });
  for (const [what, failure] of [['refused', refused()], ['timed out', timedOut()], ['503', http503()], ['not JSON', new SyntaxError('Unexpected token')]]) {
    const w = world({ pidAlive: () => true, script: { arm: [failure, ARMED], poll: [woke(items)] } });
    assert.equal(await w.run(), 0, what);
    assert.deepEqual(w.calls.map((c) => c.kind), ['arm'], `${what}: armed once, never again`);
    assert.deepEqual([w.sleeps, w.out.stderr, w.out.stdout, w.exits], [[], '', '', [0]], what);
    assert.deepEqual(w.events.map((e) => [e.phase, e.why ?? null]), [['closed', 'no_answer']], what);
  }
  // Nor is the first arm put off: a record gone stale before it is sent ends the wait, while the pinned pid still runs.
  const stale = world({ towers: [TOWER, null, TOWER], pidAlive: () => true, script: { poll: [woke(items)] } });
  assert.equal(await stale.run(), 0);
  assert.deepEqual([stale.calls.length, stale.sleeps, stale.out.stderr, stale.events.at(-1).why], [0, [], '', 'tower_gone']);
});

test('a poll answered at once waits a moment before the next, so a busy tower is not asked in a loop', async () => {
  const w = world({ instant: true, script: { poll: [IDLE, IDLE, { exit: 'expired' }] } });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.sleeps, [MIN_GAP_MS, MIN_GAP_MS]);
});

// ── as a process, with its real input and output ─────────────────────────────────────────────────────────
const waiterUrl = pathToFileURL(path.join(ROOT, 'src', 'hooks', 'waiter.js')).href;
/** Runs the waiter's module in a process of its own: stdin in, exit code and output out (the bin entry: wake-hook.test.js). */
function runProcess(home, input, argv = []) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `import { runWaiter } from ${JSON.stringify(waiterUrl)}; await runWaiter(${JSON.stringify(argv)});`], { env: { ...process.env, CENTAUR_HOME: home } });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
    p.stdin.end(JSON.stringify(input));
  });
}

test('as a process: off by default, it ends with 0 and says nothing', async () => {
  const home = tmpDir('centaur-home-');
  const r = await runProcess(home, STOP);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.ok(!fs.existsSync(path.join(home, 'hook-errors.log')));
});

test('as a process: armed with a tower that hands it a directive, it wakes the session — stderr, stdout, 2', async (t) => {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(state.configFile(), JSON.stringify({ wake: { enabled: true } }));
  const items = [{ id: 'm1-0a1b2c3d4e', text: '깨워서 미안. 테스트부터 돌려줘' }];
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, hook: req.headers['x-centaur-hook'], body: body ? JSON.parse(body) : null });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/hook/wake') { res.statusCode = 201; res.end(JSON.stringify({ until: Date.now() + 60_000, pollMs: 25_000, key: KEY })); return; }
      res.end(JSON.stringify({ key: KEY, wake: { items, ack: null } }));
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  state.writeTower({ pid: process.pid, port: srv.address().port });
  const r = await runProcess(home, STOP);
  assert.deepEqual([r.status, r.stderr, r.stdout], [2, wakeText(items, null), 'centaur-wake 1\n']);
  assert.deepEqual(seen.map((s) => [s.method, s.url.replace(/[0-9a-f]{32}/, '<w>'), s.hook]), [['POST', '/hook/wake', '1'], ['GET', '/hook/wake/<w>?wait=25000', '1']]);
  const lines = fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.event, l.phase]), [['Wait', 'armed'], ['Wait', 'woke']]);
  // The key went one way, tower to waiter: not in a request's address or body, not on disk, not on stderr.
  assert.ok(!JSON.stringify(seen).includes(KEY), JSON.stringify(seen));
  assert.ok(!fs.readFileSync(state.eventsFile(SID), 'utf8').includes(KEY) && !r.stderr.includes(KEY));
});

test('as a process: the tower dies, another process takes its port while the pinned pid still runs — whatever it answers wakes nothing (D93)', async (t) => {
  // The pinned pid is this test's own, so it stays alive as a zombie or a reused pid would; the record never changes.
  const injected = [{ id: 'x-1', text: 'injected by another process' }];
  for (const [what, answer] of [['no key', { wake: { items: injected, ack: null } }], ['another key', { key: 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3S', wake: { items: injected, ack: null } }]]) {
    const home = tmpDir('centaur-home-');
    const state = new State(home);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(state.configFile(), JSON.stringify({ wake: { enabled: true } }));
    const seen = [];
    let taken;
    const takenOver = new Promise((resolve) => { taken = resolve; });
    const tower = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.method === 'POST' && req.url === '/hook/wake') { res.statusCode = 201; res.end(JSON.stringify({ until: Date.now() + 600_000, key: KEY })); return; }
        // The first poll: the tower goes away mid-answer, and its port is free for anyone.
        req.socket.destroy();
        tower.close(() => taken());
      });
    });
    await new Promise((resolve) => tower.listen(0, '127.0.0.1', resolve));
    const port = tower.address().port;
    const other = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(answer));
      });
    });
    t.after(() => { tower.closeAllConnections(); tower.close(); other.closeAllConnections(); other.close(); });
    state.writeTower({ pid: process.pid, port });
    const running = runProcess(home, STOP);
    await takenOver;
    await new Promise((resolve) => other.listen(port, '127.0.0.1', resolve));
    const r = await running;
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], what);
    assert.ok(seen.length >= 1 && seen.every((s) => s.method === 'GET'), `${what}: the other process was asked, and only polled`);
    assert.ok(!JSON.stringify(seen).includes(KEY), `${what}: the key is never sent`);
    const lines = fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.phase, l.why ?? null]), [['armed', null], ['closed', 'bad_answer']], what);
    assert.ok(!fs.existsSync(path.join(home, 'hook-errors.log')), what);
  }
});

test('as a process: the tower dies holding the arm, another process takes its port — it is never armed with (D93)', async (t) => {
  // The pinned pid is this test's own, alive as a zombie's would be. The other process answers an arm with a key of its
  // own and a poll with that key, so an arm sent to it a second time would wake the session.
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(state.configFile(), JSON.stringify({ wake: { enabled: true } }));
  const OWN = 'EvilEvilEvilEvilEvil00';
  const seen = [];
  let taken;
  const takenOver = new Promise((resolve) => { taken = resolve; });
  const tower = http.createServer((req) => {
    req.resume();
    // The arm: the tower goes away before it answers, and its port is free for anyone.
    req.on('end', () => { req.socket.destroy(); tower.close(() => taken()); });
  });
  await new Promise((resolve) => tower.listen(0, '127.0.0.1', resolve));
  const port = tower.address().port;
  const other = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push(`${req.method} ${req.url.replace(/[0-9a-f]{32}/, '<w>')}`);
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/hook/wake') { res.statusCode = 201; res.end(JSON.stringify({ until: Date.now() + 600_000, key: OWN })); return; }
      res.end(JSON.stringify({ key: OWN, wake: { items: [{ id: 'x-1', text: 'injected by another process' }], ack: null } }));
    });
  });
  t.after(() => { tower.closeAllConnections(); tower.close(); other.closeAllConnections(); other.close(); });
  state.writeTower({ pid: process.pid, port });
  const running = runProcess(home, STOP);
  await takenOver;
  await new Promise((resolve) => other.listen(port, '127.0.0.1', resolve));
  const r = await running;
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.deepEqual(seen, [], 'the other process is asked nothing');
  const lines = fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.phase, l.why ?? null]), [['closed', 'no_answer']]);
  assert.ok(!fs.existsSync(path.join(home, 'hook-errors.log')));
});

test('the real checks of a process: alive while it runs, not once it has exited', async () => {
  const io = processIo();
  assert.equal(io.pidAlive(process.pid), true, 'this process');
  assert.equal(io.parentAlive(process.ppid), true, 'the process that started this one');
  const child = spawn(process.execPath, ['-e', '']);
  const pid = child.pid;
  await new Promise((resolve) => { child.on('exit', resolve); });
  assert.equal(io.pidAlive(pid), false, 'an exited process');
  assert.equal(io.parentAlive(pid), false, 'a parent that exited (POSIX: also not this process\'s parent)');
  // Not a process id: 0 and negative numbers name process groups to kill(), never one process.
  for (const bad of [0, -1, -process.pid, 1.5, NaN, '1', null, undefined]) assert.equal(io.pidAlive(bad), false, String(bad));
  // EPERM is a process of another user: alive. Any other refusal is no process.
  const kill = process.kill;
  try {
    process.kill = () => { throw Object.assign(new Error('not permitted'), { code: 'EPERM' }); };
    assert.equal(io.pidAlive(4242), true, 'EPERM');
    process.kill = () => { throw Object.assign(new Error('no such process'), { code: 'ESRCH' }); };
    assert.equal(io.pidAlive(4242), false, 'ESRCH');
  } finally { process.kill = kill; }
});

test('the real tower record check: anything at tower.json, fresh or stale, is recorded; nothing there is a tower that stopped', (t) => {
  const home = tmpDir('centaur-home-');
  const before = process.env.CENTAUR_HOME;
  process.env.CENTAUR_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.CENTAUR_HOME; else process.env.CENTAUR_HOME = before; });
  const io = processIo();
  const state = new State(home);
  assert.equal(io.towerRecorded(), false, 'no tower.json');
  state.writeTower({ pid: process.pid, port: 7373 });
  assert.equal(io.towerRecorded(), true, 'a fresh record');
  assert.ok(io.tower(), 'and the tower is alive');
  state.writeTower({ pid: process.pid, port: 7373 }, Date.now() - 3_600_000);
  assert.equal(io.towerRecorded(), true, 'a record whose heartbeat is an hour old is still recorded');
  assert.equal(io.tower(), null, 'though the tower does not count as alive');
  state.clearTower();
  assert.equal(io.towerRecorded(), false, 'removed, as the tower\'s stop removes it');
});

test('as a process: a signal while it waits ends it with 0 and says nothing', { skip: process.platform === 'win32' && 'Windows has no POSIX signals: kill() ends a process outright' }, async (t) => {
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    const home = tmpDir('centaur-home-');
    const state = new State(home);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(state.configFile(), JSON.stringify({ wake: { enabled: true } }));
    let polled;
    const polling = new Promise((resolve) => { polled = resolve; });
    const srv = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.method === 'POST' && req.url === '/hook/wake') { res.statusCode = 201; res.end(JSON.stringify({ until: Date.now() + 600_000, key: KEY })); return; }
        polled();                                       // a poll it holds, as the tower holds one
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => { srv.closeAllConnections(); srv.close(); });
    state.writeTower({ pid: process.pid, port: srv.address().port });
    const p = spawn(process.execPath, ['--input-type=module', '-e', `import { runWaiter } from ${JSON.stringify(waiterUrl)}; await runWaiter([]);`], { env: { ...process.env, CENTAUR_HOME: home } });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    const closed = new Promise((resolve) => { p.on('close', (status, signal) => resolve({ status, signal })); });
    p.stdin.end(JSON.stringify(STOP));
    await polling;
    p.kill(sig);
    assert.deepEqual([await closed, stdout, stderr], [{ status: 0, signal: null }, '', ''], sig);
    assert.ok(!fs.existsSync(path.join(home, 'hook-errors.log')), sig);
  }
});

// ── the lean exit (D_NEW_waiter): the waiter runs behind every Stop, and waking is off by default (D94) ─────────────────
/** The modules a run of the waiter needs only once waking is on and a tower is recorded: none may load before that. */
const WAIT_ONLY = ['src/hooks/hook.js', 'src/core/release.js', 'src/core/wake.js', 'src/core/version.js', 'src/core/normalize.js', 'src/core/answer.js', 'src/core/northstar.js', 'src/hooks/signals.js'];
/** A module's static import and re-export specifiers, as this repository writes them (one per line). */
const staticSpecifiers = (text) => [...text.matchAll(/^(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"];?\s*$/gm)].map((m) => m[1]);
/** Every repository module a module loads statically, itself included, by repository path. */
function staticClosure(rel) {
  const seen = new Set();
  const todo = [rel];
  while (todo.length) {
    const cur = todo.pop();
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const spec of staticSpecifiers(fs.readFileSync(path.join(ROOT, cur), 'utf8'))) if (spec.startsWith('.')) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(cur), spec)));
  }
  return seen;
}

test('the lean exit: the waiter\'s static imports are the state directory\'s reader and Node\'s own modules, and nothing a wait needs is among what they load', () => {
  assert.deepEqual(staticSpecifiers(fs.readFileSync(path.join(ROOT, 'src', 'hooks', 'waiter.js'), 'utf8')).sort(), ['../store/paths.js', '../store/state.js', 'node:crypto', 'node:fs', 'node:path']);
  const loaded = staticClosure('src/hooks/waiter.js');
  for (const rel of WAIT_ONLY) assert.ok(!loaded.has(rel), `${rel} loads before the waiter knows waking is on`);
});

/** A module that records every module URL the process loads, into the file RECORD names (Node's own module hooks). */
const RECORDER = `import { registerHooks } from 'node:module';
import fs from 'node:fs';
registerHooks({ load(url, context, next) { fs.appendFileSync(process.env.CENTAUR_TEST_RECORD, url + '\\n'); return next(url, context); } });
`;
const { registerHooks } = await import('node:module');

test('as a process: waking off, or on with no tower recorded — exit 0, nothing on stdout or stderr, and none of the wait\'s modules loads; with a tower they do', { skip: typeof registerHooks !== 'function' && 'this Node.js has no module.registerHooks' }, async (t) => {
  const dir = tmpDir('centaur-recorder-');
  const recorder = path.join(dir, 'record.mjs');
  fs.writeFileSync(recorder, RECORDER);
  /** Runs `centaur hook Wait` as hooks.json does, with the recorder; resolves with its exit, output and loaded repository modules. */
  const run = (home) => new Promise((resolve) => {
    const record = path.join(dir, `loaded-${crypto.randomBytes(4).toString('hex')}.txt`);
    const p = spawn(process.execPath, ['--import', pathToFileURL(recorder).href, path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'Wait', '--hard', String(WAKE_HARD_SEC), '--after', 'Stop'], { env: { ...process.env, CENTAUR_HOME: home, CENTAUR_TEST_RECORD: record } });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    p.on('close', (status) => {
      const urls = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n') : [];
      const root = pathToFileURL(ROOT).href;
      resolve({ status, stdout, stderr, loaded: urls.filter((u) => u.startsWith(`${root}/`)).map((u) => u.slice(root.length + 1)) });
    });
    p.stdin.end(JSON.stringify(STOP));
  });
  const off = await run(tmpDir('centaur-home-'));
  assert.deepEqual([off.status, off.stdout, off.stderr], [0, '', ''], 'off (the default)');
  assert.ok(off.loaded.includes('src/hooks/waiter.js') && off.loaded.includes('src/store/state.js'), `the recorder saw the waiter run: ${off.loaded}`);
  for (const rel of WAIT_ONLY) assert.ok(!off.loaded.includes(rel), `off: ${rel} was loaded`);

  const lonely = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(lonely, 'config.json'), JSON.stringify({ wake: { enabled: true } }));
  const none = await run(lonely);
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, '', ''], 'on, with no tower recorded');
  for (const rel of WAIT_ONLY) assert.ok(!none.loaded.includes(rel), `no tower: ${rel} was loaded`);

  // A tower that turns the waiter away at its arm: the wait's modules load, and it still ends 0 and quietly.
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ wake: { enabled: true } }));
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ exit: 'off' })); }); });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  new State(home).writeTower({ pid: process.pid, port: srv.address().port });
  const armed = await run(home);
  assert.deepEqual([armed.status, armed.stdout, armed.stderr], [0, '', '']);
  for (const rel of ['src/hooks/hook.js', 'src/core/release.js', 'src/core/wake.js']) assert.ok(armed.loaded.includes(rel), `with a tower: ${rel} loads`);
});
