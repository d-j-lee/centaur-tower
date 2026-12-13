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
const ARMED = { until: T0 + 3_600_000, pollMs: 25_000 };
const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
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
      const list = script[kind] ?? (kind === 'arm' ? [ARMED] : kind === 'poll' ? [{ wake: null }] : [{ ok: true }]);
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
  const onPoll = world({ script: { poll: [{ wake: null }, http404()] } });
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
    const onPoll = world({ script: { poll: [{ wake: null }, status(n)] } });
    assert.equal(await onPoll.run(), 0, `${n}`);
    assert.deepEqual(onPoll.calls.map((c) => c.kind), ['arm', 'poll', 'poll'], `${n}`);
    assert.deepEqual([onPoll.sleeps, onPoll.events.at(-1).why, onPoll.out.stderr], [[], 'refused', ''], `${n}`);
    const onArm = world({ script: { arm: [status(n)] } });
    assert.equal(await onArm.run(), 0, `${n}`);
    assert.deepEqual(onArm.calls.map((c) => c.kind), ['arm'], `${n}`);
    assert.deepEqual([onArm.sleeps, onArm.events.at(-1).why], [[], 'refused'], `${n}`);
  }
});

test('the pin is the tower\'s process, not three values anyone can write: once that tower is gone, the same record written back is never asked (wake review)', async () => {
  const injected = { wake: { items: [{ id: 'x-1', text: 'injected by another process' }], ack: null } };
  // The tower's process dies under a poll; another process takes its port and writes the same pid, port and host back.
  let dead = false;
  const killed = world({ pidAlive: () => !dead, script: { poll: [{ wake: null }, () => { dead = true; throw refused(); }, injected] } });
  assert.equal(await killed.run(), 0);
  assert.deepEqual(killed.calls.map((c) => c.kind), ['arm', 'poll', 'poll'], 'nothing is asked after it died');
  assert.deepEqual([killed.out.stderr, killed.sleeps, killed.events.at(-1).why], ['', [], 'tower_gone']);
  assert.ok(killed.pids.every((pid) => pid === TOWER.pid), 'it asks after the pinned pid');
  // Its process dead while the record goes stale: no backoff on a tower that cannot come back.
  let gone = false;
  const stale = world({ towers: [TOWER, TOWER, null, TOWER], pidAlive: () => !gone, script: { poll: [() => { gone = true; return { wake: null }; }, injected] } });
  assert.equal(await stale.run(), 0);
  assert.deepEqual(stale.calls.map((c) => c.kind), ['arm', 'poll']);
  assert.deepEqual([stale.out.stderr, stale.sleeps, stale.events.at(-1).why], ['', [], 'tower_gone']);
  // Its record removed — the tower's stop removes it — ends the wait at once, whatever is written there later, even
  // while the pid still answers (a stop not finished yet, or a pid used again).
  const removed = world({ towers: [TOWER, TOWER, GONE, TOWER], script: { poll: [{ wake: null }, injected] } });
  assert.equal(await removed.run(), 0);
  assert.deepEqual(removed.calls.map((c) => c.kind), ['arm', 'poll']);
  assert.deepEqual([removed.out.stderr, removed.sleeps, removed.events.at(-1).why], ['', [], 'tower_gone']);
  // A record naming a process that is not there is nobody to arm with.
  const never = world({ pidAlive: () => false });
  assert.equal(await never.run(), 0);
  assert.deepEqual([never.calls.length, never.out.stderr], [0, '']);
  // While its process lives, a stale record is still the same tower, slow to beat: it keeps trying (below, lost).
});

test('the tower closes the wait — a newer turn, the window, the human took it back, another waiter: 0 and nothing woken', async () => {
  for (const why of ['turn_started', 'expired', 'withdrawn', 'superseded', 'evicted', 'off']) {
    const w = world({ script: { poll: [{ wake: null }, { exit: why }] } });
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
  // An answer it does not understand is not a wake either.
  for (const bad of [{}, null, 'wake', { wake: 'yes' }, { wake: {} }, { wake: { items: 'x' } }]) {
    const w = world({ script: { poll: [bad] } });
    assert.equal(await w.run(), 0, JSON.stringify(bad));
    assert.equal(w.out.stderr, '', JSON.stringify(bad));
  }
});

test('the wake: the framed directives on stderr, a short line on stdout, then 2 — in that order', async () => {
  const items = [{ id: 'm1a2b3-0a1b2c3d4e', text: '테스트를 돌리고 결과를 알려줘' }];
  const w = world({ script: { poll: [{ wake: null }, { wake: { items, ack: 'question' } }] } });
  assert.equal(await w.run(), 2);
  assert.equal(w.out.stderr, wakeText(items, 'question'));
  assert.equal(w.out.stdout, 'centaur-wake 1\n', 'stdout is never empty when it wakes (hooks.md: an empty stdout and "No such file" on stderr reads as a missing script)');
  assert.deepEqual(w.order, ['stderr', 'stdout', 'exit 2'], 'each write is done before the exit');
  assert.deepEqual(w.exits, [2], 'it exits once');
  assert.deepEqual(w.events.at(-1), { sessionId: SID, event: 'Wait', phase: 'woke', ids: ['m1a2b3-0a1b2c3d4e'] });
  assert.ok(!JSON.stringify(w.events).includes('테스트'), 'the telemetry holds ids, never the words (rule 7)');
  assert.ok(!w.calls.some((c) => c.kind === 'done'));

  // Items it could not frame are dropped; with none left it wakes nothing.
  const none = world({ script: { poll: [{ wake: { items: [{ id: 'bad id', text: 'x' }, { id: 'ok' }], ack: null } }] } });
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
  const w = world({ script: { arm: [{ until: T0 + 60_000 }] } });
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
  const noUntil = world({ argv: ['--hard', '600'], script: { arm: [{ until: 'soon' }] } });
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
  const back = world({ script: { poll: [refused(), refused(), { wake: null }, refused(), { exit: 'expired' }] } });
  assert.equal(await back.run(), 0);
  assert.deepEqual(back.sleeps, [1_000, 2_000, 1_000]);
});

test('a poll answered at once waits a moment before the next, so a busy tower is not asked in a loop', async () => {
  const w = world({ instant: true, script: { poll: [{ wake: null }, { wake: null }, { exit: 'expired' }] } });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.sleeps, [MIN_GAP_MS, MIN_GAP_MS]);
});

// ── as a process, with its real input and output ─────────────────────────────────────────────────────────
const waiterUrl = pathToFileURL(path.join(ROOT, 'src', 'hooks', 'waiter.js')).href;
/** Runs the waiter as Claude Code would (without the bin entry, which W4 wires): stdin in, exit code and output out. */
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
      if (req.method === 'POST' && req.url === '/hook/wake') { res.statusCode = 201; res.end(JSON.stringify({ until: Date.now() + 60_000, pollMs: 25_000 })); return; }
      res.end(JSON.stringify({ wake: { items, ack: null } }));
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
        if (req.method === 'POST' && req.url === '/hook/wake') { res.statusCode = 201; res.end(JSON.stringify({ until: Date.now() + 600_000 })); return; }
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
