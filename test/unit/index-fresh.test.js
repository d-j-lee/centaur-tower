// What the scan reads again of a session that has gone quiet: its transcript when it changed, and — for a session whose
// state a report of Claude Code's hooks can still change — its tower-side events file when that changed (D86). Claude
// Code's quota notices come at the reset of a usage limit, after a quiet wait longer than the index's hot window; an MCP
// server's dialog or an interrupt can come after a long tool. Every other cold session costs no more than it did.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;

/** An index over `sessions` on a clock the test moves; no registry folder, so nothing proves a process gone. */
async function fleetOf(sessions, { at, ...extra } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: at };
  const home = tmpDir('centaur-home-');
  const state = new State(home, () => clock.t);
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true, ...extra });
  await index.scan();
  const status = (f) => { const r = index.overview().sessions.find((s) => s.id === f.id); return `${r.status.state} · ${r.status.reason}`; };
  return { root, home, state, desk, index, clock, status };
}

/** An interactive session a five-hour limit stopped, the reset 30 minutes after the stop. */
function limited() {
  const f = fake().prompt('refactor payments').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const stopAt = f.clock;
  f.rateLimited('five_hour', stopAt + 30 * MIN);
  return { f, stopAt, resetsAt: stopAt + 30 * MIN };
}

test('a quota notice that comes at the reset, after a long quiet wait, is read for a session with no live registry entry: waiting for Enter (D86, D87)', async () => {
  const { f, stopAt, resetsAt } = limited();
  const t = await fleetOf([f], { at: stopAt + MIN, autoContinue: () => true });
  t.state.appendEvent(f.id, { ts: stopAt - 1000, event: 'UserPromptSubmit', chars: 4 });
  await t.index.scan();
  assert.equal(t.status(f), 'your_turn · rate_limited');
  // Half an hour on, Claude Code wakes at the reset and finds it slept: it waits for Enter in its terminal.
  t.clock.t = resetsAt + MIN;
  t.state.appendEvent(f.id, { ts: t.clock.t, event: 'Notification', notification_type: 'quota_auto_resume_stale' });
  await t.index.scan();
  assert.equal(t.status(f), 'needs_you · quota_enter');
});

test('a notice that Claude Code ended its wait is read as well: the limit lifted, nobody continues (D86, D87)', async () => {
  const { f, stopAt, resetsAt } = limited();
  const t = await fleetOf([f], { at: stopAt + MIN, autoContinue: () => true });
  t.clock.t = resetsAt + MIN;
  t.state.appendEvent(f.id, { ts: t.clock.t, event: 'Notification', notification_type: 'quota_auto_resume_disabled' });
  await t.index.scan();
  assert.equal(t.status(f), 'your_turn · limit_lifted', 'not working · resuming');
});

test('an MCP server\'s dialog or an interrupt that comes after a long quiet tool is read: MCP input, interrupted (D86)', async () => {
  const mcp = fake().prompt('look up the orders').pending('mcp__db__query', { sql: 'select 1' });
  const long = fake().prompt('run the suite').pending('Bash', { command: 'npm test' });
  const t = await fleetOf([mcp, long], { at: mcp.clock + MIN });
  // Twenty quiet minutes into each tool: past the hot window.
  t.clock.t = mcp.clock + 20 * MIN;
  await t.index.scan();
  assert.deepEqual([t.status(mcp), t.status(long)], ['needs_you · maybe_blocked', 'needs_you · maybe_blocked']);
  t.state.appendEvent(mcp.id, { ts: t.clock.t, event: 'Notification', notification_type: 'elicitation_dialog' });
  t.state.appendEvent(long.id, { ts: t.clock.t, event: 'Interrupt', source: 'user' });
  await t.index.scan();
  assert.deepEqual([t.status(mcp), t.status(long)], ['needs_you · elicitation', 'your_turn · interrupted']);
});

test('an MCP server\'s dialog a background subagent opens after a long quiet call is read, though the main turn is over: MCP input (D86)', async () => {
  // The main turn ended after it launched a background agent; the agent's MCP call has been quiet for twenty minutes,
  // past the hot window, when its server opens a dialog. No registry entry says anything of the process.
  const f = fake().prompt('audit the orders table');
  f.agent({ type: 'general-purpose', description: 'query orders', background: true, build: (sub) => sub.say('Querying.').pending('mcp__db__query', { sql: 'select 1' }) });
  f.end('Started a background audit.');
  const t = await fleetOf([f], { at: f.clock + MIN });
  assert.equal(t.status(f), 'working · background');
  t.clock.t = f.clock + 20 * MIN;
  await t.index.scan();
  assert.equal(t.status(f), 'working · background');
  const agentId = t.index.entries.get(f.id).agents.keys().next().value;
  t.state.appendEvent(f.id, { ts: t.clock.t, event: 'Notification', notification_type: 'elicitation_dialog', agent_id: agentId });
  await t.index.scan();
  assert.equal(t.status(f), 'needs_you · elicitation');
});

test('a subagent\'s dialog is read by either sign of its work: background work launched with no transcript here, a subagent still at it past the open tail\'s window (D86)', async () => {
  // A background agent whose transcript is not in this tree: only the launch says it works.
  const away = fake().prompt('audit the orders table');
  away.agent({ type: 'general-purpose', description: 'query orders', background: true, build: (sub) => sub.say('Querying.').pending('mcp__db__query', { sql: 'select 1' }) });
  away.end('Started a background audit.');
  away.agents.length = 0;
  // A foreground agent the main turn has waited on for seven hours: past the six an open tail is watched for.
  const long = fake().prompt('migrate the archive');
  long.agent({ type: 'general-purpose', description: 'copy rows', running: true, build: (sub) => sub.say('Copying.').pending('mcp__db__copy', { table: 'archive' }) });
  const t = await fleetOf([away, long], { at: Math.max(away.clock, long.clock) + MIN });
  assert.equal(t.index.entries.get(away.id).agents.size, 0, 'no transcript of its own');
  t.clock.t = away.clock + 20 * MIN;
  await t.index.scan();
  assert.equal(t.status(away), 'working · background');
  t.state.appendEvent(away.id, { ts: t.clock.t, event: 'Notification', notification_type: 'elicitation_dialog', agent_id: 'a0001' });
  await t.index.scan();
  assert.equal(t.status(away), 'needs_you · elicitation');
  t.clock.t = long.clock + 7 * 60 * MIN;
  await t.index.scan();
  assert.equal(t.status(long), 'idle · abandoned');
  t.state.appendEvent(long.id, { ts: t.clock.t, event: 'Notification', notification_type: 'elicitation_dialog', agent_id: t.index.entries.get(long.id).agents.keys().next().value });
  await t.index.scan();
  assert.equal(t.status(long), 'needs_you · elicitation');
});

/** Counts the stats the scan makes of files in the tower's events folder, by file name. */
function eventStats(t, home) {
  const dir = path.join(home, 'events');
  const seen = new Map();
  const was = fs.statSync;
  t.mock.method(fs, 'statSync', function (file, ...rest) {
    if (typeof file === 'string' && file.startsWith(dir)) seen.set(path.basename(file), (seen.get(path.basename(file)) ?? 0) + 1);
    return was.call(this, file, ...rest);
  });
  return seen;
}

test('a cold session no report can change costs no stat of its events file; one a report can change costs one a scan (D86)', async (t) => {
  const done = fake().prompt('fix the typo').end('Fixed.');
  const { f: waiting, stopAt } = limited();
  const quiet = await fleetOf([done, waiting], { at: stopAt + 40 * MIN, autoContinue: () => true });
  for (const f of [done, waiting]) quiet.state.appendEvent(f.id, { ts: stopAt, event: 'Stop' });
  await quiet.index.scan();
  const seen = eventStats(t, quiet.home);
  await quiet.index.scan();
  await quiet.index.scan();
  assert.deepEqual(Object.fromEntries(seen), { [`${waiting.id}.jsonl`]: 2 }, 'the limited session\'s, once a scan; the finished one\'s, never');
  // A report on the finished session is not read until its transcript moves: nothing it says changes what it shows.
  quiet.state.appendEvent(done.id, { ts: quiet.clock.t, event: 'Notification', notification_type: 'elicitation_dialog' });
  await quiet.index.scan();
  assert.equal(quiet.index.entries.get(done.id).hook.elicitSince, null);
});

test('a session whose process is known gone is not watched: nothing more comes from it (D86)', async (t) => {
  const { f, stopAt } = limited();
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  // A registry folder every entry of which can be checked, with no entry for this session: its process is gone.
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  const home = tmpDir('centaur-home-');
  const now = stopAt + 40 * MIN;
  const state = new State(home, () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true, autoContinue: () => true });
  state.appendEvent(f.id, { ts: stopAt, event: 'Stop' });
  await index.scan();
  const seen = eventStats(t, home);
  await index.scan();
  assert.deepEqual(Object.fromEntries(seen), {});
});

test('a quiet session with a live stop is watched whatever else it shows: the report that ends its turn is read (D85, D86)', async (t) => {
  // A call left pending for seven hours: given up on (idle · abandoned), past the window an open tail is watched in.
  const f = fake().prompt('deploy').pending('Bash', { command: './deploy.sh' });
  const tt = await fleetOf([f], { at: f.clock + MIN });
  tt.clock.t = f.clock + 7 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · abandoned');
  const seen = eventStats(t, tt.home);
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 0, 'not watched for its tail alone');
  tt.desk.armStop(f.id, { by: 'page' });
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 1, 'watched while the stop is live');
  tt.state.appendEvent(f.id, { ts: tt.clock.t, event: 'Interrupt', source: 'user' });
  await tt.index.scan();
  assert.equal(tt.index.entries.get(f.id).hook.interruptedAt, tt.clock.t);
});

test('an MCP dialog still open keeps its session watched past the open tail\'s window: the answer is read (D86)', async (t) => {
  const f = fake().prompt('look up the orders').pending('mcp__db__query', { sql: 'select 1' });
  const tt = await fleetOf([f], { at: f.clock + MIN });
  tt.clock.t = f.clock + 20 * MIN;
  tt.state.appendEvent(f.id, { ts: tt.clock.t, event: 'Notification', notification_type: 'elicitation_dialog' });
  await tt.index.scan();
  assert.equal(tt.status(f), 'needs_you · elicitation');
  // Seven hours after the call: past the six an open tail is watched for. The dialog is what keeps it watched.
  tt.clock.t = f.clock + 7 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'needs_you · maybe_blocked');
  const seen = eventStats(t, tt.home);
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 1, 'watched for the dialog alone');
  tt.state.appendEvent(f.id, { ts: tt.clock.t, event: 'Notification', notification_type: 'elicitation_response' });
  await tt.index.scan();
  assert.equal(tt.index.entries.get(f.id).hook.elicitSince, null, 'the answer is read');
  assert.equal(tt.status(f), 'idle · abandoned', 'no dialog waits any more: the quiet call is given up on, as before it opened');
});

test('a stop a turn\'s reported end closed is watched while it is still awaited: the process that ends after it is read, and the stop seen at rest (D85, D86)', async (t) => {
  // A call left pending for seven hours (idle · abandoned, past the window an open tail is watched in). A stop is asked
  // for, a hook takes it, and a Stop report ends it: no longer live, but awaited for fifteen minutes (Index.awaiting).
  const f = fake().prompt('deploy').pending('Bash', { command: './deploy.sh' });
  const tt = await fleetOf([f], { at: f.clock + MIN });
  tt.clock.t = f.clock + 7 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · abandoned');
  tt.desk.armStop(f.id, { by: 'page' });
  assert.equal(tt.desk.stopFor(f.id, { via: 'PreToolUse' })?.scope, 'main');
  await tt.index.scan();
  assert.equal(tt.desk.turnEnded(f.id, { via: 'Stop' }), true);
  await tt.index.scan();
  assert.equal(tt.desk.stopOf(f.id).status, 'ended');
  assert.equal(tt.index.awaiting(tt.index.entries.get(f.id)), true, 'awaited: not seen at rest yet');
  const seen = eventStats(t, tt.home);
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 1, 'watched while awaited');
  // The human quits the session: its process is gone, and the turn is over.
  tt.state.appendEvent(f.id, { ts: tt.clock.t, event: 'SessionEnd', reason: 'prompt_input_exit' });
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · interrupted');
  assert.equal(typeof tt.desk.stopOf(f.id).seenAt, 'number', 'seen at rest: the stop stopped the turn');
});

test('a usage-limit stop is watched until it rests, twelve hours after the reset, and not after (D86, D87)', async (t) => {
  const { f, resetsAt } = limited();
  const tt = await fleetOf([f], { at: resetsAt + 11 * 60 * MIN, autoContinue: () => true });
  await tt.index.scan();
  const seen = eventStats(t, tt.home);
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 1, 'eleven hours after the reset: watched');
  tt.clock.t = resetsAt + 13 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · parked');
  seen.clear();
  await tt.index.scan();
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 0, 'thirteen hours after it: at rest, no report changes it, no stat');
});

test('background work with no notice and no transcript here keeps its session watched until it is counted done, twelve hours after the launch, and not after (D86)', async (t) => {
  // A background agent whose transcript is not in this tree, and whose completion notice never came: only its launch says
  // it works, for as long as status.js counts it open with no live process to ask (backgroundOpen).
  const f = fake().prompt('audit the orders table');
  f.agent({ type: 'general-purpose', description: 'query orders', background: true, build: (sub) => sub.say('Querying.').pending('mcp__db__query', { sql: 'select 1' }) });
  f.end('Started a background audit.');
  f.agents.length = 0;
  const tt = await fleetOf([f], { at: f.clock + MIN });
  const launch = tt.index.entries.get(f.id).session.agents.find((a) => a.background === true).startTs;
  assert.equal(tt.index.entries.get(f.id).agents.size, 0, 'no transcript of its own');
  tt.clock.t = launch + 11 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'working · background');
  const seen = eventStats(t, tt.home);
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 1, 'eleven hours after the launch: watched');
  tt.clock.t = launch + 13 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · parked');
  seen.clear();
  await tt.index.scan();
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 0, 'thirteen hours after it: no longer counted at work, no report changes it, no stat');
});

test('a subagent that never finished keeps its session\'s events file watched for twelve hours after its last record, and not after: a crashed session costs no events stat after that (D86)', async (t) => {
  // A foreground agent the main turn waits on, quiet mid-call, with no registry to say its process went. A prompt or a
  // dialog of its own comes as it asks, right after its last record: twelve hours on, none is coming.
  const f = fake().prompt('migrate the archive');
  f.agent({ type: 'general-purpose', description: 'copy rows', running: true, build: (sub) => sub.say('Copying.').pending('mcp__db__copy', { table: 'archive' }) });
  const tt = await fleetOf([f], { at: f.clock + MIN });
  const sub = tt.index.entries.get(f.id).agents.values().next().value;
  const quiet = sub.session.lastTs;
  assert.ok(Number.isFinite(quiet), 'the subagent\'s records carry their time');
  tt.clock.t = quiet + 11 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · abandoned', 'past the window its open tail is watched in');
  const seen = eventStats(t, tt.home);
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 1, 'eleven hours after the subagent\'s last record: watched');
  tt.clock.t = quiet + 13 * 60 * MIN;
  await tt.index.scan();
  seen.clear();
  await tt.index.scan();
  await tt.index.scan();
  assert.equal(seen.get(`${f.id}.jsonl`) ?? 0, 0, 'thirteen hours after it: no events stat');
});

test('a subagent that never finished, quiet past the twelve hours, that then writes again is read: the bound is the events file\'s only, never on the subagent\'s own transcript (D86)', async (t) => {
  // A subagent's tool may run longer than twelve hours and then return. Its transcript is still stat'ed on every full scan
  // (agentsMoved), one stat per scan by design, so what it writes then is read; only the events file is no longer watched.
  const f = fake().prompt('migrate the archive');
  f.agent({ type: 'general-purpose', description: 'copy rows', running: true, build: (sub) => sub.say('Copying.').pending('Bash', { command: 'pg_dump archive' }) });
  const tt = await fleetOf([f], { at: f.clock + MIN });
  const sub = tt.index.entries.get(f.id).agents.values().next().value;
  const quiet = sub.session.lastTs;
  tt.clock.t = quiet + 13 * 60 * MIN;
  await tt.index.scan();
  assert.equal(tt.status(f), 'idle · abandoned', 'the scenario: thirteen hours quiet');
  const stats = new Map();
  const was = fs.statSync;
  const spy = t.mock.method(fs, 'statSync', function (file, ...rest) {
    if (typeof file === 'string') stats.set(file, (stats.get(file) ?? 0) + 1);
    return was.call(this, file, ...rest);
  });
  try { await tt.index.scan(); } finally { spy.mock.restore(); }
  assert.equal(stats.get(sub.file) ?? 0, 1, 'its transcript: one stat on a full scan');
  assert.equal([...stats.keys()].filter((p) => p.startsWith(path.join(tt.home, 'events'))).length, 0, 'the events file: none');
  // The tool returns and the subagent writes its result, nothing else on disk changing.
  const use = JSON.parse(fs.readFileSync(sub.file, 'utf8').trim().split('\n').at(-1)).message.content.find((b) => b.type === 'tool_use');
  const at = new Date(tt.clock.t).toISOString();
  fs.appendFileSync(sub.file, `${JSON.stringify({ type: 'user', sessionId: f.id, isSidechain: true, agentId: sub.agentId, uuid: 'u-later', timestamp: at,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'dumped', is_error: false }] } })}\n`);
  tt.clock.t += 1000;
  await tt.index.scan();
  assert.equal(tt.index.entries.get(f.id).agents.values().next().value.session.lastTs, Date.parse(at), 'what it wrote is read');
  assert.equal(tt.status(f), 'working · recent_activity', 'and the session reads at work again');
});

test('a full scan of cold sessions stats each transcript once, the hooks\' error log once, and the events file of each session a report can change once: in proportion to their number (D86)', async (t) => {
  // Deterministic where a timing is not: a quadratic scan of a few hundred cold sessions still runs in a few milliseconds.
  // Half the sessions are watched (a usage limit whose wait is not over), half finished (nothing a report says matters).
  const fleet = async (n) => {
    const sessions = [];
    for (let i = 0; i < n; i += 1) sessions.push(i % 2 ? limited().f : fake().prompt('fix the typo').end('Fixed.'));
    const at = Math.max(...sessions.map((f) => f.clock)) + 40 * MIN;
    const tt = await fleetOf(sessions, { at, autoContinue: () => true });
    for (const f of sessions) tt.state.appendEvent(f.id, { ts: at - MIN, event: 'Stop' });
    await tt.index.scan();
    await tt.index.scan();
    return tt;
  };
  const statsOf = async (tt) => {
    const events = path.join(tt.home, 'events');
    let all = 0;
    let ofEvents = 0;
    const was = fs.statSync;
    const spy = t.mock.method(fs, 'statSync', function (file, ...rest) {
      all += 1;
      if (typeof file === 'string' && file.startsWith(events)) ofEvents += 1;
      return was.call(this, file, ...rest);
    });
    try { await tt.index.scan(); } finally { spy.mock.restore(); }
    return { all, ofEvents };
  };
  for (const n of [40, 160]) {
    const watched = n / 2;
    const got = await statsOf(await fleet(n));
    assert.deepEqual(got, { all: n + 1 + watched, ofEvents: watched }, `${n} cold sessions, ${watched} of them watched`);
  }
});
