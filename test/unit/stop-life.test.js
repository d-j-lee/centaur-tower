// The life of a stop at its edges (D85, C19): the human's next prompt after a turn whose end never reached the tower, a
// rest the index sees while a hook's stop is applied — and when that rest has lasted, or is too late to tell anything —
// a session that ran on after a report ended it, a prompt left open in the terminal for hours, what a subagent's taking
// means for taking it back, the tab ring of an answer that ends the turn, and the words of the hold a stop puts on a
// turn-end item.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';
import { Desk, DeskError } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { stopOutput, withSignals } from '../../src/hooks/hook.js';
import { RING } from '../../src/hooks/signals.js';
import { stopOutcome } from '../../src/core/flow.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A tower on a fake tree (the real door, desk and index), its clock a little after the sessions' last records: at work. */
async function towerEnv(t, sessions, { at = Math.max(...sessions.map((s) => s.clock)) + 20_000, config = null } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: at };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  for (const s of sessions) state.appendEvent(s.id, { event: 'UserPromptSubmit', chars: 4 });
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', clock: () => clock.t });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const send = async (p, method, body, headers) => {
    const res = await fetch(`${base}${p}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  /**
   * The page's event stream from now on: `between(fn)` runs fn between two marks the tower itself broadcasts, and gives
   * the frames the stream carried between them (in the order the tower wrote them).
   */
  const stream = async () => {
    const res = await fetch(`${base}/api/stream`, { headers: { 'x-centaur-token': 'tok' } });
    const reader = res.body.getReader();
    t.after(() => reader.cancel().catch(() => {}));
    const decoder = new TextDecoder();
    let text = '';
    const upTo = async (mark) => { while (!text.includes(mark)) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); } };
    let n = 0;
    return {
      between: async (fn) => {
        const [from, to] = [`event: mark\ndata: ${JSON.stringify({ n: ++n })}`, `event: mark\ndata: ${JSON.stringify({ n: ++n })}`];
        srv.broadcast('mark', { n: n - 1 });
        await upTo(from);
        await fn();
        srv.broadcast('mark', { n });
        await upTo(to);
        return text.slice(text.indexOf(from) + from.length, text.indexOf(to));
      },
    };
  };
  return {
    root, state, desk, index, clock, stream,
    api: (method, p, body) => send(p, method, body, { 'x-centaur-token': 'tok' }),
    hook: (body) => send('/hook/context', 'POST', body, { 'x-centaur-hook': '1', 'x-centaur-hook-version': '0.5.0' }),
    rewrite: () => writeTree(root, sessions),
    detail: async (id) => (await send(`/api/sessions/${id}`, 'GET', undefined, { 'x-centaur-token': 'tok' })).body.stop,
  };
}
/** Longer than a rest the index sees must last before it ends a live stop (src/store/index.js STOP_REST_GRACE_MS). */
const REST_GRACE = 11_000;
const MIN = 60_000;
// At work: its last record a tool's result, each call to the model one message.
const working = () => fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });
const stopPath = (id) => `/api/sessions/${id}/stop`;
/** The transcript's own record of an Esc: the turn interrupted, with no hook report of it (Claude Code before Interrupt). */
const esc = (f) => f.tick(2000).raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } });

// ── taking back a stop a subagent obeyed ─────────────────────────────────────────────────────────────────────────────

test('cancelStop: a stop a subagent already obeyed (agentHits) has gone to the session — taking it back is refused as already applied, and it stays armed for the main turn', () => {
  const state = new State(tmpDir('centaur-stop-'), () => 1_000_000);
  const desk = new Desk({ state, clock: () => 1_000_000 });
  const { stop } = desk.armStop('sess-1', { by: '페이지' });
  desk.stopFor('sess-1', { via: 'PostToolBatch', agentId: 'a1' });
  assert.deepEqual([desk.stopOf('sess-1').status, desk.stopOf('sess-1').agentHits], ['armed', 1], 'the scenario: a subagent took it');
  assert.throws(() => desk.cancelStop('sess-1', stop.id, {}), (err) => err instanceof DeskError && err.code === 'already_applied');
  assert.deepEqual([desk.stopOf('sess-1').status, desk.stopState('sess-1')], ['armed', 'armed']);
  assert.deepEqual(desk.stopFor('sess-1', { via: 'PostToolBatch' }), { id: stop.id, scope: 'main' }, 'still there for the main turn');
});

test('stopTakesBack says what Desk.cancelStop does, for every stop the desk keeps: armed and gone nowhere is taken back; taken by the main turn\'s hook or a subagent\'s, having denied a waiting request, ended, run out or taken back already is not (A5, D46)', async () => {
  const { stopTakesBack } = await import('../../web/js/delivery.js');
  let now = 1_000_000;
  const state = new State(tmpDir('centaur-stop-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  /** Each case leaves the desk's record of its own session as the case says; then the desk is asked to take it back. */
  const cases = {
    plain: (sid) => desk.armStop(sid, {}),
    agent: (sid) => { desk.armStop(sid, {}); desk.stopFor(sid, { via: 'PreToolUse', agentId: 'a1' }); },
    settled: (sid) => { desk.requestApproval({ sessionId: sid, tool: 'Bash', command: 'git push --force', rule: 'force-push' }); desk.armStop(sid, {}); },
    applied: (sid) => { desk.armStop(sid, {}); desk.stopFor(sid, { via: 'PostToolBatch' }); },
    ended: (sid) => { desk.armStop(sid, {}); desk.turnEnded(sid, { via: 'Stop' }); },
    expired: (sid) => { desk.armStop(sid, {}); now += 16 * MIN; desk.sweepStops(); },
    agentExpired: (sid) => { desk.armStop(sid, {}); desk.stopFor(sid, { via: 'PreToolUse', agentId: 'a1' }); now += 16 * MIN; desk.sweepStops(); },
    cancelled: (sid) => { const { stop } = desk.armStop(sid, {}); desk.cancelStop(sid, stop.id, {}); },
  };
  const taken = {};
  for (const [name, make] of Object.entries(cases)) {
    const sid = `sess-${name}`;
    make(sid);
    const before = desk.stopOf(sid);
    let accepted = true;
    try { desk.cancelStop(sid, before.id, {}); } catch (err) { assert.ok(err instanceof DeskError, name); accepted = false; }
    assert.equal(stopTakesBack(before), accepted, `${name}: ${JSON.stringify(before)}`);
    taken[name] = accepted;
  }
  assert.deepEqual(Object.keys(taken).filter((k) => taken[k]), ['plain'], 'the cases: only a plain armed stop is taken back');
  assert.equal(desk.stopOf('sess-settled').settled, 1, 'the case: it denied the waiting request');
});

test('DELETE /api/sessions/:id/stop/:sid after a subagent obeyed the stop: 409 already_applied, the record not cancelled', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  const agent = await e.hook({ sessionId: f.id, via: 'PreToolUse', agentId: 'a1b2c3', want: { control: true } });
  assert.deepEqual(agent.body.control.stop, { id: stop.id, scope: 'agent' });
  const back = await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`);
  assert.deepEqual([back.status, back.body.code], [409, 'already_applied']);
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).agentHits], ['armed', 1]);
  assert.equal((await e.detail(f.id)).outcome, 'agent');
});

test('a stop a subagent\'s hook took, then the main turn ends at Stop with no hook of its own taking it: every surface says so — a subagent took it, the turn ended without it — not that the turn ended before the stop reached it (D46)', async (t) => {
  const { setLang, t: say } = await import('../../web/js/i18n.js');
  const { glanceStopOf } = await import('../../src/core/fleet.js');
  const { decisionsOf } = await import('../../src/core/flow.js');
  const { newMemory, observe } = await import('../../src/core/feed.js');
  const { linesOf, viewOf } = await import('../../src/cli/lines.js');
  const { stopWords } = await import('../../web/js/delivery.js');
  const f = working();
  const e = await towerEnv(t, [f]);
  const whole = async () => (await e.api('GET', `/api/sessions/${f.id}`)).body;
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  const agent = await e.hook({ sessionId: f.id, via: 'PreToolUse', agentId: 'a1b2c3', want: { control: true } });
  assert.deepEqual(agent.body.control.stop, { id: stop.id, scope: 'agent' });
  assert.equal((await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`)).status, 409, 'the scenario: it has gone to the session (A5)');
  const mem = newMemory();
  observe(mem, viewOf(await whole()));
  f.end('서브에이전트가 멈춰서 여기까지 했습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  const atStop = await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true }, ended: { by: 'stop' } });
  assert.equal(atStop.body.control.stop?.scope, 'main');
  await e.index.scan();
  const d = await whole();
  assert.deepEqual([d.stop.status, d.stop.endedBy, d.stop.agentHits, d.stop.appliedAt, d.stop.outcome], ['ended', 'stop', 1, null, 'agentFirst']);
  // The glance carries it for the terminals that read no detail (centaur watch).
  assert.equal(glanceStopOf(d.stop).outcome, 'agentFirst');
  const told = observe(mem, viewOf(d)).filter((b) => b.kind === 'stop');
  assert.deepEqual(told.map((b) => b.step), ['agentFirst']);
  const row = decisionsOf({ stop: d.stop }).find((x) => x.kind === 'stop');
  assert.equal(row.outcome, 'agentFirst');
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      // The page's Flow tab and the cockpit's decisions window (stopWords), the watch line (linesOf).
      assert.equal(stopWords(row), say('stop.ended.agentFirst'), lang);
      const line = linesOf(told[0]).flat().map((p) => (Array.isArray(p) ? p[1] : p)).join('');
      assert.ok(line.includes(say('f.stop.agentFirst')), `${lang}: ${line}`);
      for (const said of [stopWords(row), line]) assert.ok(!said.includes(say('stop.ended.first')) && !said.includes(say('f.stop.first')), `${lang}: ${said}`);
    }
  } finally { setLang('ko'); }
});

test('a stop a subagent\'s hook took, then fifteen minutes with no hook point of the main session: every surface says what is known — a subagent took it, the session\'s own turn reached no hook point of its own, the tower no longer waits — never that it was withdrawn (D46)', async (t) => {
  const { setLang, t: say } = await import('../../web/js/i18n.js');
  const { glanceStopOf } = await import('../../src/core/fleet.js');
  const { decisionsOf } = await import('../../src/core/flow.js');
  const { newMemory, observe } = await import('../../src/core/feed.js');
  const { linesOf, viewOf } = await import('../../src/cli/lines.js');
  const { stopWords } = await import('../../web/js/delivery.js');
  // The deck binds to the page's globals at import: stubbed, nothing renders.
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.window.innerWidth ??= 1440;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };
  const { stopView } = await import('../../web/js/deck.js');
  const f = working();
  const e = await towerEnv(t, [f]);
  const whole = async () => (await e.api('GET', `/api/sessions/${f.id}`)).body;
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  const agent = await e.hook({ sessionId: f.id, via: 'PreToolUse', agentId: 'a1b2c3', want: { control: true } });
  assert.deepEqual(agent.body.control.stop, { id: stop.id, scope: 'agent' });
  // What the watch has told by then, from the tower's glance (the stop as glanceStopOf bounds it), and the page's memory of it.
  const watch = newMemory();
  const told = (d) => observe(watch, { ...viewOf(d), stop: glanceStopOf(d.stop) }).filter((b) => b.kind === 'stop');
  assert.deepEqual(told(await whole()).map((b) => b.step), ['agent']);
  // No hook point of the main session for fifteen minutes (a long call in another subagent): the desk's sweep ends it.
  e.clock.t += 15 * MIN + 1000;
  await e.index.tick();
  const d = await whole();
  assert.deepEqual([d.stop.status, d.stop.agentHits, d.stop.appliedAt, d.stop.outcome], ['expired', 1, null, 'agentExpired']);
  // Taking it back stays refused: it went to the session when the subagent took it (A5).
  const back = await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`);
  assert.deepEqual([back.status, back.body.code], [409, 'already_applied']);
  assert.equal(glanceStopOf(d.stop).outcome, 'agentExpired', 'the glance carries it for the terminals that read no detail');
  const beats = told(d);
  assert.deepEqual(beats.map((b) => b.step), ['agentExpired']);
  const row = decisionsOf({ stop: d.stop }).find((x) => x.kind === 'stop');
  assert.equal(row.outcome, 'agentExpired');
  const mark = stopView({ ...d, stop: d.stop }, e.clock.t).mark;
  assert.deepEqual([mark?.key, mark?.cancel], ['stop.expired.agent', false]);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      // The page's Flow tab and the cockpit's decisions window (stopWords), the deck, the watch line (linesOf).
      const line = linesOf(beats[0]).flat().map((p) => (Array.isArray(p) ? p[1] : p)).join('');
      assert.equal(stopWords(row), say('stop.expired.agent'), lang);
      assert.equal(say(mark.key, mark.vars), say('stop.expired.agent'), lang);
      assert.ok(line.includes(say('f.stop.agentExpired')), `${lang}: ${line}`);
      for (const said of [stopWords(row), say(mark.key), line]) {
        assert.ok(!said.includes(say('stop.expired')) && !said.includes(say('f.stop.expired')), `${lang}: not "no hook point came; withdrawn" — ${said}`);
      }
    }
  } finally { setLang('ko'); }
});

test('a stop that denied the approval request waiting for the session, then fifteen minutes with no hook point: every surface says what is known — it denied that request, no hook point came, the tower no longer waits — never that it was withdrawn, while taking it back is refused (D46)', async (t) => {
  const { setLang, t: say } = await import('../../web/js/i18n.js');
  const { glanceStopOf } = await import('../../src/core/fleet.js');
  const { decisionsOf } = await import('../../src/core/flow.js');
  const { newMemory, observe } = await import('../../src/core/feed.js');
  const { linesOf, viewOf } = await import('../../src/cli/lines.js');
  const { stopWords } = await import('../../web/js/delivery.js');
  // The deck binds to the page's globals at import: stubbed, nothing renders.
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.window.innerWidth ??= 1440;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };
  const { stopView } = await import('../../web/js/deck.js');
  const f = working();
  const e = await towerEnv(t, [f]);
  const whole = async () => (await e.api('GET', `/api/sessions/${f.id}`)).body;
  // An approval request waits with no hook left waiting on it (the hook's process went), so no hook point applies the
  // stop: the stop denies the request when it is asked for (settled), and that denial has gone to the session.
  const request = e.desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push --force', rule: 'force-push' });
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  assert.deepEqual([e.desk.stopOf(f.id).settled, e.desk.approvals.get(request.id).decision], [1, 'deny'], 'the scenario: it denied the waiting request');
  const watch = newMemory();
  const told = (d) => observe(watch, { ...viewOf(d), stop: glanceStopOf(d.stop) }).filter((b) => b.kind === 'stop');
  assert.deepEqual(told(await whole()).map((b) => b.step), ['requested']);
  // No hook point for fifteen minutes: the desk's sweep ends it.
  e.clock.t += 15 * MIN + 1000;
  await e.index.tick();
  const d = await whole();
  assert.deepEqual([d.stop.status, d.stop.settled, d.stop.agentHits, d.stop.outcome], ['expired', 1, 0, 'deniedExpired']);
  const back = await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`);
  assert.deepEqual([back.status, back.body.code], [409, 'already_applied'], 'taking it back stays refused: the denial went to the session (A5)');
  // The glance carries it for the terminals that read no detail (centaur watch, the read-only cockpit), whose readers
  // read the record as the index does (stopOutcome): what it settled travels with it.
  assert.equal(glanceStopOf(d.stop).outcome, 'deniedExpired');
  assert.equal(stopOutcome(glanceStopOf(d.stop)), 'deniedExpired', 'the glance\'s record reads as the detail\'s');
  const beats = told(d);
  assert.deepEqual(beats.map((b) => b.step), ['deniedExpired']);
  const row = decisionsOf({ stop: d.stop }).find((x) => x.kind === 'stop');
  assert.equal(row.outcome, 'deniedExpired');
  assert.equal(decisionsOf({ stop: glanceStopOf(d.stop) }).find((x) => x.kind === 'stop').outcome, 'deniedExpired', 'the read-only cockpit\'s ledger, from the glance');
  const mark = stopView({ ...d, stop: d.stop }, e.clock.t).mark;
  assert.deepEqual([mark?.key, mark?.cancel], ['stop.expired.denied', false]);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      // The page's Flow tab and the cockpit's decisions window (stopWords), the deck, the watch line (linesOf).
      const line = linesOf(beats[0]).flat().map((p) => (Array.isArray(p) ? p[1] : p)).join('');
      assert.equal(stopWords(row), say('stop.expired.denied'), lang);
      assert.equal(say(mark.key, mark.vars), say('stop.expired.denied'), lang);
      assert.ok(line.includes(say('f.stop.deniedExpired')), `${lang}: ${line}`);
      for (const said of [stopWords(row), say(mark.key), line]) {
        assert.ok(!said.includes(say('stop.expired')) && !said.includes(say('f.stop.expired')), `${lang}: not "no hook point came; withdrawn" — ${said}`);
      }
    }
  } finally { setLang('ko'); }
});

// ── the tab ring of an answer that ends the turn ─────────────────────────────────────────────────────────────────────

test('the tab ring: an answer that ends the turn (continue:false, or a permission check\'s denial with interrupt) clears it — at a tool batch\'s end, a tool call and a permission check — never the busy ring (Windows Terminal)', () => {
  const WT = { WT_SESSION: 'x' };
  const input = { session_id: '77777777-aaaa-4bbb-8ccc-000000000007' };
  for (const event of ['PostToolBatch', 'PreToolUse', 'Stop']) {
    const out = withSignals(stopOutput(event), { ...input, hook_event_name: event }, event, WT, DEFAULT_CONFIG);
    assert.equal(out.continue, false, event);
    assert.equal(out.terminalSequence, RING.clear, `${event}: the turn ends here`);
  }
  // A permission check's stop reads no `continue`: it denies with interrupt, which ends the turn too (hook.js stopOutput).
  const asked = withSignals(stopOutput('PermissionRequest'), { ...input, hook_event_name: 'PermissionRequest' }, 'PermissionRequest', WT, DEFAULT_CONFIG);
  assert.deepEqual([asked.hookSpecificOutput.decision.interrupt, asked.terminalSequence], [true, RING.clear], 'PermissionRequest: the turn ends here');
  // A permission check answered without ending the turn moves no ring.
  const deny = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'no' } } };
  assert.equal(withSignals(deny, { ...input, hook_event_name: 'PermissionRequest' }, 'PermissionRequest', WT, DEFAULT_CONFIG).terminalSequence, undefined);
  assert.equal(withSignals({ hookSpecificOutput: { ...deny.hookSpecificOutput, decision: { behavior: 'deny', message: 'no', interrupt: false } } }, { ...input, hook_event_name: 'PermissionRequest' }, 'PermissionRequest', WT, DEFAULT_CONFIG).terminalSequence, undefined);
  assert.equal(withSignals(stopOutput('PermissionRequest'), { ...input, agent_id: 'a1', hook_event_name: 'PermissionRequest' }, 'PermissionRequest', WT, DEFAULT_CONFIG).terminalSequence, undefined, 'a subagent\'s: no ring');
  // Not a stop: a tool batch's end goes on working, a tool call says nothing, a subagent's stop moves no ring.
  assert.equal(withSignals(null, { ...input, hook_event_name: 'PostToolBatch' }, 'PostToolBatch', WT, DEFAULT_CONFIG).terminalSequence, RING.busy);
  assert.equal(withSignals(null, { ...input, hook_event_name: 'PreToolUse' }, 'PreToolUse', WT, DEFAULT_CONFIG), null);
  assert.equal(withSignals(stopOutput('PostToolBatch'), { ...input, agent_id: 'a1', hook_event_name: 'PostToolBatch' }, 'PostToolBatch', WT, DEFAULT_CONFIG).terminalSequence, undefined);
  // Off by policy, or outside Windows Terminal: no ring, stop or not.
  assert.equal(withSignals(stopOutput('PostToolBatch'), { ...input, hook_event_name: 'PostToolBatch' }, 'PostToolBatch', {}, DEFAULT_CONFIG).terminalSequence, undefined);
  assert.equal(withSignals(stopOutput('PreToolUse'), { ...input, hook_event_name: 'PreToolUse' }, 'PreToolUse', WT, { ...DEFAULT_CONFIG, terminal: { progress: 'off' } }).terminalSequence, undefined);
});

// ── the words of a hold for a stopped turn ───────────────────────────────────────────────────────────────────────────

test('a turn-end item held for a stop says what is known — a stop was asked for this turn, or Esc cut it — not that the turn was stopped; the hold is as before (cautious, released by hand)', async (t) => {
  const { setLang, t: say } = await import('../../web/js/i18n.js');
  const { linesOf } = await import('../../src/cli/lines.js');
  const { SELF_LIFTING } = await import('../../src/core/release.js');
  // The turn ended before any hook point took the stop: held all the same, while the stop came first.
  const f = working();
  const e = await towerEnv(t, [f]);
  const item = e.desk.queueDirective(f.id, '그다음 운영에 배포해', { when: 'turnEnd' });
  await e.api('POST', stopPath(f.id), {});
  f.end('끝났습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  const atStop = await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true, directives: true, turnEnd: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false });
  assert.deepEqual([atStop.body.directives, atStop.body.held], [[], [{ id: item.id, why: 'stopped' }]]);
  const held = e.desk.getDirective(f.id, item.id);
  assert.deepEqual([held.status, held.heldWhy, SELF_LIFTING.has(held.heldWhy)], ['held', 'stopped', false]);
  assert.equal((await e.detail(f.id)).outcome, 'first', 'the scenario: the stop never reached the turn');
  const words = {
    ko: { item: '보류: 이 턴에 멈춤이 걸렸거나 Esc로 끊김', why: '이 턴에 멈춤이 걸렸거나 Esc로 끊김', held: '보류' },
    en: { item: 'Held: a stop was asked for this turn, or it was cut with Esc', why: 'a stop was asked for this turn, or it was cut with Esc', held: 'Held' },
  };
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      // The page and the cockpit's flow (item.held.*), the watch line and the cockpit's queue (f.held.*).
      assert.equal(say(`item.held.${held.heldWhy}`), words[lang].item, lang);
      assert.equal(say(`f.held.${held.heldWhy}`), words[lang].why, lang);
      const line = linesOf({ kind: 'directive', step: 'held', why: held.heldWhy, ts: e.clock.t, text: held.text }).flat().map((p) => (Array.isArray(p) ? p[1] : p)).join('');
      assert.ok(line.includes(`⏸ ${words[lang].held}: ${words[lang].why}`), `${lang}: ${line}`);
    }
  } finally { setLang('ko'); }
});

// ── a session that runs on after a report ended the stop ───────────────────────────────────────────────────────────────

test('a forged take and a forged early Stop report (D16), then three more calls to the model and the end: never seen as stopped — unconfirmed, and still not reached', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  // Anything local may send these: a control request that takes the stop, then a Stop report that ends it.
  await e.hook({ sessionId: f.id, via: 'PreToolUse', want: { control: true } });
  await e.index.scan();
  await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true }, ended: { by: 'stop' } });
  await e.index.scan();
  let d = await e.detail(f.id);
  assert.deepEqual([d.status, d.endedBy, d.seenAt, d.awaiting, d.outcome], ['ended', 'stop', null, true, 'applied'], 'taken and reported ended: awaited');
  f.tool('Bash', { command: 'rm -rf build' }, { text: '' }).tool('Bash', { command: 'git push -f origin main' }, { text: '' }).tool('Bash', { command: 'npm publish' }, { text: '' }).end('배포했습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  d = await e.detail(f.id);
  assert.deepEqual([d.seenAt, d.unreached, d.awaiting, d.outcome], [null, true, false, 'unconfirmed']);
  assert.equal(stopOutcome(d), 'unconfirmed');
});

test('a reported end, then calls to the model the index sees before any rest: any look with more than one call after the take marks the stop run-on, so the rest after is not "stopped"', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  await e.index.scan();
  await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true }, ended: { by: 'stop' } });
  await e.index.scan();
  f.tool('Bash', { command: 'rm -rf build' }, { text: '' }).tool('Bash', { command: 'npm publish' }, { text: '' });
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  let d = await e.detail(f.id);
  assert.deepEqual([d.seenAt, d.unreached, d.awaiting, d.outcome], [null, true, false, 'unconfirmed'], 'seen at work, two calls after the take');
  f.end('끝났습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  d = await e.detail(f.id);
  assert.deepEqual([d.seenAt, d.unreached, d.outcome], [null, true, 'unconfirmed']);
});

// ── a rest the index sees while a hook's stop is applied ───────────────────────────────────────────────────────────────

test('applied, and the index sees the turn rest before the turn\'s own Stop hook asks: the Stop still finds the stop live — no now item, the turn-end item held, the stop told — and the index then sees the reported end at rest (C19)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const now = e.desk.queueDirective(f.id, '테스트도 돌려');
  const end = e.desk.queueDirective(f.id, '끝나면 문서도', { when: 'turnEnd' });
  const armed = (await e.api('POST', stopPath(f.id), {})).body.stop;
  const batch = await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true, directives: true } });
  assert.deepEqual([batch.body.control.stop?.id, batch.body.directives], [armed.id, []]);
  await e.index.scan();
  f.end('멈췄습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  assert.equal(e.desk.stopState(f.id), 'applied', 'a rest just seen leaves the turn\'s own Stop its say first');
  const atStop = await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true, directives: true, turnEnd: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false, endKey: 'abcd' });
  assert.deepEqual([atStop.body.directives, atStop.body.control.stop?.id], [[], armed.id], 'nothing to block with: the stopped turn does not go on');
  assert.equal(e.desk.getDirective(f.id, now.id).status, 'pending', 'it goes with the human\'s next prompt');
  assert.deepEqual([e.desk.getDirective(f.id, end.id).status, e.desk.getDirective(f.id, end.id).heldWhy], ['held', 'stopped']);
  await e.index.scan();
  const d = await e.detail(f.id);
  assert.deepEqual([d.status, d.endedBy, Number.isFinite(d.seenAt), d.outcome], ['ended', 'stop', true, 'stopped']);
});

test('applied, and no Stop hook asks after the turn ended (continue:false may run none): the rest ends the stop seen once it has lasted the grace (C19)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  await e.index.scan();
  f.end('멈췄습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  assert.equal(e.desk.stopState(f.id), 'applied');
  e.clock.t += REST_GRACE;
  await e.index.scan();
  const d = await e.detail(f.id);
  assert.deepEqual([d.status, d.endedBy, d.seenAt, d.outcome], ['ended', 'rest', e.clock.t, 'stopped']);
});

// ── the human's prompt after a turn whose end never reached the tower ──────────────────────────────────────────────────

test('armed while at work, the turn then cut with Esc and no hook reporting it (a Claude Code before Interrupt), and the human prompts within the grace: the stop ends as a rest ends it — the prompt carries its now item, the new turn is not cut', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const armed = await e.api('POST', stopPath(f.id), {});
  assert.deepEqual([armed.status, armed.body.stop.activeSeen], [201, true]);
  const now = e.desk.queueDirective(f.id, '이번엔 테스트부터 돌려');
  esc(f);
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  assert.equal(e.desk.stopState(f.id), 'armed', 'the scenario: a rest only just seen, and no hook reported the end');
  e.clock.t += 5000;
  const prompt = await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true }, ended: { by: 'prompt' } });
  assert.deepEqual([prompt.body.directives.map((d) => d.id), prompt.body.control.stop], [[now.id], null]);
  const s = e.desk.stopOf(f.id);
  assert.deepEqual([s.status, s.endedBy, s.appliedAt], ['ended', 'rest', null]);
  assert.equal((await e.detail(f.id)).outcome, 'first', 'the turn ended before the stop reached it');
  f.prompt('이번엔 테스트부터 돌려').tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  const next = await e.hook({ sessionId: f.id, via: 'PreToolUse', want: { control: true } });
  assert.deepEqual(next.body.control, { stop: null });
});

test('armed while at work, the Esc written, and the human\'s prompt comes before the index has looked again (the row still reads working): the prompt\'s own read of the transcript ends the stop as a rest — its now item goes, the new turn is not cut (C19)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const now = e.desk.queueDirective(f.id, '이번엔 테스트부터 돌려');
  await e.api('POST', stopPath(f.id), {});
  esc(f);
  e.rewrite(); e.clock.t = f.clock + 1000;
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((x) => x.id === f.id);
  assert.deepEqual([row.status.state, row.stop], ['working', 'armed'], 'the scenario: the index has not read the Esc yet');
  const prompt = await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true }, ended: { by: 'prompt' } });
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'rest']);
  assert.deepEqual(prompt.body.directives.map((d) => d.id), [now.id]);
  assert.equal(e.desk.getDirective(f.id, now.id).status, 'claimed');
  f.prompt('이번엔 테스트부터 돌려').tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' });
  e.rewrite(); e.clock.t = f.clock + 500;
  const next = await e.hook({ sessionId: f.id, via: 'PreToolUse', want: { control: true } });
  assert.deepEqual(next.body.control, { stop: null });
});

test('the human\'s prompt from a hook that reports no turn end (an older hook, D62) and asks for nothing, while the main turn is at rest: step (0) still ends the stop, and the views are told', async (t) => {
  for (const take of [false, true]) {
    const f = working();
    const e = await towerEnv(t, [f]);
    await e.api('POST', stopPath(f.id), {});
    if (take) await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
    await e.index.scan();
    f.end('끝났습니다.');
    e.rewrite(); e.clock.t = f.clock + 1000;
    await e.index.scan();
    assert.equal(e.desk.stopState(f.id), take ? 'applied' : 'armed', 'the scenario: within the grace');
    const s = await e.stream();
    const frames = await s.between(() => e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: {} }));
    assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'rest'], `${take}`);
    assert.ok(frames.includes(`event: change\ndata: ${JSON.stringify({ ids: [f.id] })}`), `${take}: ${frames}`);
  }
});

for (const registry of [false, true]) {
  test(`applied at a tool batch's end, no Stop report after continue:false, the turn shown at rest (${registry ? 'the registry idle, the tail open' : 'a final answer'}), and the human prompts within the grace: the stop ends as the rest the index saw — stopped, not unconfirmed (C19, D85)`, async (t) => {
    const f = working();
    if (registry) f.live('busy');
    const e = await towerEnv(t, [f]);
    await e.api('POST', stopPath(f.id), {});
    const batch = await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
    assert.ok(batch.body.control.stop, 'the scenario: the hook took the stop');
    await e.index.scan();
    if (registry) { f.live('idle'); e.rewrite(); e.clock.t += 1000; } else { f.end('멈췄습니다.'); e.rewrite(); e.clock.t = f.clock + 1000; }
    await e.index.scan();
    assert.equal(e.desk.stopState(f.id), 'applied', 'the scenario: a rest only just seen, within the grace');
    e.clock.t += 3000;
    const prompt = await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
    let d = await e.detail(f.id);
    assert.deepEqual([d.status, d.endedBy, Number.isFinite(d.seenAt), d.unreached, d.outcome], ['ended', 'rest', true, false, 'stopped']);
    assert.equal(prompt.body.control.stop, null, 'ended before the prompt was handled');
    // The human's new turn changes nothing of it.
    if (registry) f.live('busy');
    f.prompt('아니, 이 파일만 고쳐').tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' });
    e.rewrite(); e.clock.t = f.clock + 500;
    await e.index.scan();
    d = await e.detail(f.id);
    assert.deepEqual([d.endedBy, Number.isFinite(d.seenAt), d.outcome], ['rest', true, 'stopped']);
    const next = await e.hook({ sessionId: f.id, via: 'PreToolUse', want: { control: true } });
    assert.deepEqual(next.body.control, { stop: null });
  });
}

test('applied, the session ran on past the take (two calls to the model after it), then rests, and the human prompts within the grace: the stop ends at that rest unseen — unconfirmed and not reached, never stopped (D85, review 2)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  await e.index.scan();
  f.tool('Bash', { command: 'rm -rf build' }, { text: '' }).tool('Bash', { command: 'npm publish' }, { text: '' }).end('배포했습니다.');
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  assert.equal(e.desk.stopState(f.id), 'applied', 'the scenario: within the grace');
  e.clock.t += 3000;
  await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  const d = await e.detail(f.id);
  assert.deepEqual([d.status, d.endedBy, d.seenAt, d.unreached, d.outcome], ['ended', 'rest', null, true, 'unconfirmed']);
});

test('applied, and the human prompts while the main turn is shown at work: the prompt does not end the stop as a rest — it is never seen as stopped (D85)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  await e.index.scan();
  await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  const d = await e.detail(f.id);
  assert.deepEqual([d.endedBy, d.seenAt, d.outcome], ['prompt', null, 'unconfirmed'], 'as before: the prompt ends a stop a hook took, unseen');
});

test('a prompt while the main turn is shown at work — one Claude Code opens mid-turn, or queued input — or after an open tail went quiet (an inferred idle, maybe a long call to the model) leaves an armed stop for the next hook point (review 3, C19)', async (t) => {
  for (const quiet of [0, 3 * MIN]) {
    const f = working();
    const e = await towerEnv(t, [f]);
    const now = e.desk.queueDirective(f.id, '이번엔 테스트부터 돌려');
    const armed = (await e.api('POST', stopPath(f.id), {})).body.stop;
    e.clock.t += quiet;
    await e.index.scan();
    const prompt = await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true }, ended: { by: 'prompt' } });
    assert.deepEqual([prompt.body.directives, e.desk.stopState(f.id)], [[], 'armed'], `${quiet}`);
    assert.equal(e.desk.getDirective(f.id, now.id).status, 'pending', `${quiet}: it waits for the turn's end`);
    const next = await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
    assert.equal(next.body.control.stop?.id, armed.id, `${quiet}`);
  }
});

// ── when a rest counts ─────────────────────────────────────────────────────────────────────────────────────────────────

test('a rest, then the main turn at work again, then a rest: the grace runs from the second rest, not the first (C19)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  f.end('끝났습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  const first = e.clock.t;
  f.tick(9000).prompt('하나 더').tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' });
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  f.tick(3000).end('끝났습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  assert.ok(e.clock.t - first >= REST_GRACE, 'the scenario: past the grace as counted from the first rest');
  await e.index.scan();
  assert.equal(e.desk.stopState(f.id), 'armed', 'the rest it sees now has only just begun');
  e.clock.t += REST_GRACE;
  await e.index.scan();
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'rest']);
});

test('a stop a hook took and a report ended, with no rest seen within the window: a rest the index sees only after it does not make the turn "stopped" (D85)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  await e.index.scan();
  await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true }, ended: { by: 'stop' } });
  await e.index.scan();
  assert.equal((await e.detail(f.id)).awaiting, true);
  e.clock.t += 16 * MIN;
  await e.index.scan();
  f.tick(17 * MIN).end('멈췄습니다.');
  e.rewrite(); e.clock.t = f.clock + 200;
  await e.index.scan();
  const d = await e.detail(f.id);
  assert.deepEqual([d.seenAt, d.awaiting, d.outcome], [null, false, 'unconfirmed']);
});

test('a stop asked for while an MCP server\'s input dialog has been open in the terminal for hours (maybe a session killed with it on screen) ends at the next prompt, as with a permission prompt (review 3)', async (t) => {
  const f = fake().prompt('티켓을 만들어줘').pending('mcp__tracker__create_issue', { title: '결제 오류' });
  const e = await towerEnv(t, [f], { at: f.clock + 1000 });
  e.state.appendEvent(f.id, { event: 'Notification', notification_type: 'elicitation_dialog' });
  e.clock.t += 7 * 60 * MIN;
  await e.index.touch(f.id);
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((x) => x.id === f.id);
  assert.deepEqual([row.status.state, row.status.reason], ['needs_you', 'maybe_blocked'], 'the scenario');
  const armed = await e.api('POST', stopPath(f.id), {});
  assert.deepEqual([armed.status, armed.body.stop.activeSeen], [201, false]);
  await e.hook({ sessionId: f.id, via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'prompt']);
  const next = await e.hook({ sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  assert.deepEqual(next.body.control, { stop: null });
});
