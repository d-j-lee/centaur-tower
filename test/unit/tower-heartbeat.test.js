// The heartbeat's look at tower.json before it writes it again (D92, src/cli/tower.js): hooks find the tower by that
// file alone (D16, D17), so a record some other process wrote there — a fake tower's — is raised as an alarm while the
// real tower runs, once per record, and written over. The whole record is compared with the one this tower last wrote,
// a word of this run among it (`nonce`), so a fake that keeps the real pid and port and moves only the host is seen too,
// and a record left by a tower that died is never taken for another process's: the first beat only writes
// (review-answer issue 4).
//
// The word is the desk's (`desk.nonce`): the one the index checks a hook's Answered line against (D92), so a genuine
// answer the tower gave is never taken for a forged one. Both are for answering from the tower (D91): with every kind of
// it off, the record is written as it was before it, and nothing is looked at (W3: off is as it was).
//
// The alarm goes to the door's list as its other alarms do, through `auth.raise(entry)` — the answer server (P7a) adds
// that method in this wave. The tests hand the heartbeat their own `raise` from the start (opts.raise), so a first beat's
// alarm is seen too, and the entry's shape is pinned here: { what: 'tower_file', at, pid, port, host }. A last test runs
// the answer server's path itself once it is in the tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { readGlance } from '../../src/store/glance.js';
import { Desk } from '../../src/store/desk.js';
import { handleHook } from '../../src/hooks/hook.js';
import { runTower, towerFileWatch } from '../../src/cli/tower.js';

const T = Date.parse('2026-11-30T09:30:00.000Z');
const ON = { answer: { questions: true, plans: true, permissions: true, timeoutSec: 30 } };
const own = { pid: 4242, port: 7373, host: '127.0.0.1', watchingAt: 0, demo: false, nonce: 'n0nce-of-this-run-xxxx', heartbeatAt: T };

test('towerFileWatch: nothing before this tower wrote; its own record is no alarm; another\'s is, once per record', () => {
  const watch = towerFileWatch();
  assert.equal(watch.look({ ...own, pid: 999, heartbeatAt: T - 1000 }), null, 'the first beat only writes: a dead tower\'s record is not another process\'s');
  watch.wrote(own);
  assert.equal(watch.look(own), null);
  assert.equal(watch.look(structuredClone(own)), null, 'read back from the file, the same record');
  assert.equal(watch.look(null), null, 'no record, or a stale one, sends no hook anywhere');
  assert.deepEqual(watch.look({ ...own, pid: 999, port: 8080, heartbeatAt: T + 1 }), { what: 'tower_file', pid: 999, port: 8080, host: '127.0.0.1' });
  watch.wrote({ ...own, heartbeatAt: T + 5000 });
  assert.equal(watch.look({ ...own, pid: 999, port: 8080, heartbeatAt: T + 6000 }), null, 'the same record again: told once');
  assert.equal(watch.look({ ...own, heartbeatAt: T + 5000 }), null);
  assert.equal(watch.look({ ...own, pid: 999, port: 8080, heartbeatAt: T + 11000 }), null, 'still the same record after ours came back between');
  assert.deepEqual(watch.look({ ...own, pid: 1000, port: 8080, heartbeatAt: T + 12000 }), { what: 'tower_file', pid: 1000, port: 8080, host: '127.0.0.1' }, 'another record: told again');
});

test('towerFileWatch: the real pid and port on another loopback address is another process\'s record, and so is another run\'s token', () => {
  const watch = towerFileWatch();
  watch.wrote(own);
  assert.deepEqual(watch.look({ ...own, host: '127.0.0.2' }), { what: 'tower_file', pid: 4242, port: 7373, host: '127.0.0.2' });
  assert.deepEqual(watch.look({ ...own, nonce: 'copied-from-another-run' }), { what: 'tower_file', pid: 4242, port: 7373, host: '127.0.0.1' });
  // Whatever a record holds, the alarm carries a number or null, and an address only of the characters an address has.
  assert.deepEqual(watch.look({ pid: '1; rm -rf ~', port: 1e10, host: '\u001b]0;pwned\u0007', heartbeatAt: T }), { what: 'tower_file', pid: null, port: null, host: null });
});

test('the running tower writes its word into tower.json, writes over a record another process wrote, and raises it once (D92)', async (t) => {
  const { home, root } = towerHome(ON);
  const raised = [];
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {}, raise: (entry) => { raised.push(entry); } });
  t.after(() => app.stop());
  const state = new State(home);
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
  const first = read();
  assert.equal(first.pid, process.pid);
  assert.match(first.nonce, /^[A-Za-z0-9_-]{22,}$/, 'a random word of this run, written beside the pid and the port');
  await waitFor(() => read().heartbeatAt > first.heartbeatAt);
  assert.equal(read().nonce, first.nonce, 'one word for the run');
  assert.deepEqual(raised, [], 'its own record, beat after beat, is no alarm');

  const fakeRecord = { pid: 1, port: 9, host: '127.0.0.1', watchingAt: 0, demo: false };
  state.writeTower(fakeRecord);
  await waitFor(() => raised.length > 0 && read().pid === process.pid);
  assert.deepEqual(raised.map(({ what, pid, port, host }) => ({ what, pid, port, host })), [{ what: 'tower_file', pid: 1, port: 9, host: '127.0.0.1' }]);
  assert.ok(Number.isFinite(raised[0].at));
  assert.equal(read().nonce, first.nonce, 'written over with its own record');
  // The fake keeps writing the same record: told once.
  for (let i = 0; i < 3; i += 1) { state.writeTower(fakeRecord); await waitFor(() => read().pid === process.pid); }
  assert.equal(raised.length, 1);
});

test('a record another process wrote is raised by its heartbeat alone: one far ahead whose process does not run too, which the hooks of 0.6.0 and older still follow; a stale one, which none does, is only written over (D92)', async (t) => {
  const { home, root } = towerHome(ON);
  const raised = [];
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {}, raise: (entry) => { raised.push(entry.port); } });
  t.after(() => app.stop());
  const state = new State(home);
  const write = async (port, at) => {
    state.writeTower({ pid: 2 ** 22 + 12345, port, host: '127.0.0.1', watchingAt: 0, demo: false }, at);
    await waitFor(() => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8')).pid === process.pid);
  };
  await write(8, Date.now() - 20_000);
  assert.deepEqual(raised, []);
  await write(9, Date.now() + 3_600_000);
  assert.deepEqual(raised, [9]);
});

test('the word in tower.json is the desk\'s — the one the index checks a hook\'s Answered line against — and the app\'s (D92)', async (t) => {
  const { home, root } = towerHome(ON);
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {}, raise: () => {} });
  t.after(() => app.stop());
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
  assert.equal(typeof app.desk.nonce, 'string', 'the desk holds the run\'s word');
  assert.equal(read().nonce, app.desk.nonce, 'the heartbeat writes the desk\'s word, not one of its own');
  assert.equal(app.nonce, app.desk.nonce);
  const at = read().heartbeatAt;
  await waitFor(() => read().heartbeatAt > at);
  assert.equal(read().nonce, app.desk.nonce);
});

test('with answering off the record is the one written before it, and nothing is looked at; turned on, the word comes with the next beat (W3)', async (t) => {
  const { home, root } = towerHome(null);
  const raised = [];
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {}, raise: (entry) => { raised.push(entry); } });
  t.after(() => app.stop());
  const state = new State(home);
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
  assert.deepEqual(Object.keys(read()), ['pid', 'port', 'host', 'watchingAt', 'demo', 'heartbeatAt'], 'the keys and their order as before answering');
  state.writeTower({ pid: 1, port: 9, host: '127.0.0.1', watchingAt: 0, demo: false });
  await waitFor(() => read().pid === process.pid);
  const at = read().heartbeatAt;
  await waitFor(() => read().heartbeatAt > at);
  assert.deepEqual(raised, [], 'off, another\'s record is written over as before, and raises nothing');
  // Turned on while the tower runs: the next beats write the word, and its own record of a beat ago is no alarm.
  fs.writeFileSync(state.configFile(), JSON.stringify({ answer: { permissions: true } }));
  await waitFor(() => typeof read().nonce === 'string');
  assert.equal(read().nonce, app.desk.nonce);
  const on = read().heartbeatAt;
  await waitFor(() => read().heartbeatAt > on);
  assert.deepEqual(raised, []);
});

test('a tower started over a record its predecessor left — fresh, another pid — raises nothing: the first beat only writes', async (t) => {
  const { home, root } = towerHome(ON);
  // A pid no process has (the tower refuses to start beside a live one): a tower that crashed a moment ago.
  new State(home).writeTower({ pid: 2 ** 22 + 12345, port: 9, host: '127.0.0.1', watchingAt: 0, demo: false });
  const raised = [];
  // Heard from the first beat on: an alarm the first beat raised would be in the list.
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {}, raise: (entry) => { raised.push(entry); } });
  t.after(() => app.stop());
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
  const at = read().heartbeatAt;
  await waitFor(() => read().heartbeatAt > at);
  assert.equal(read().pid, process.pid);
  assert.deepEqual(raised, []);
});

// The answer server's path (P7a, same wave), run against the real heartbeat once it is in the tree: a decision the tower
// really gave, applied by the hook, is the tower's — `applied`, and no foreign_answer — because the word the hook read
// from tower.json is the desk's. Two words for one run made every genuine answer look forged.
test('a genuine answer, applied by the hook against the real heartbeat\'s tower.json, is the tower\'s: applied, no foreign_answer (D92)', async (t) => {
  if (typeof Desk.prototype.settleElsewhere !== 'function') { t.skip('the answer server (P7a) is not in this tree'); return; }
  const SID = '77777777-aaaa-4bbb-8ccc-000000000007';
  const { home, root } = towerHome(ON, fake({ id: SID, cwd: '/work/app', start: Date.now() - 10_000 }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' }));
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {} });
  t.after(() => app.stop());
  app.desk.markWatching({ kind: 'page', id: 'page', label: 'page' });
  const pending = handleHook({ session_id: SID, cwd: '/work/app', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'touch ./made', description: 'Make a file' }, permission_mode: 'default' }, { state: new State(home) });
  await waitFor(() => app.desk.pendingApprovals().length === 1);
  const a = app.desk.pendingApprovals()[0];
  app.desk.decideApproval(a.id, 'allow', '', { shownLength: a.length, by: 'page' });
  assert.equal((await pending)?.hookSpecificOutput?.decision?.behavior, 'allow');
  await app.index.touch(SID);
  assert.deepEqual(app.auth.alarms().filter((x) => x.what === 'foreign_answer'), []);
  const decided = app.index.approvalsDecided(SID).find((x) => x.id === a.id);
  assert.deepEqual([decided?.kind, decided?.applied], ['permission', true]);
});

// Hooks find the tower by tower.json alone. While it cannot be written and no fresh record of this run is there, the gate
// asks nothing, and no stop and no directive goes: the health says so (`state.found`), and the terminal that started the tower.
const healthState = async (app) => (await (await fetch(`${app.base}/api/health`)).json()).state;

test('a tower.json that cannot be written: the health and the terminal say that hooks cannot find this tower, at the start and once each time it turns, and no more once it is written', async (t) => {
  const { home, root } = towerHome(null);
  const file = path.join(home, 'tower.json');
  const inTheWay = () => fs.mkdirSync(path.join(file, 'in the way'), { recursive: true });
  inTheWay();
  t.mock.method(console, 'log', () => {});
  const said = [];
  const lost = () => said.filter((line) => line.includes('hooks cannot find this tower'));
  const again = () => said.filter((line) => line.includes('hooks find this tower again'));
  const app = await runTower({ home, root: [root], port: 0, auth: false, input: null, heartbeatMs: 25, log: (...parts) => { said.push(parts.join(' ')); } });
  t.after(() => app.stop());
  assert.equal(lost().length, 1, 'said at the start');
  assert.match(lost()[0], /approval gate/);
  assert.match(lost()[0], /no stop and no directive/);
  assert.ok(lost()[0].includes(file), 'names the file to look at');
  const h = await healthState(app);
  assert.deepEqual([h.writable, h.found], [false, false]);
  assert.match(h.foundError, /^tower\.json: /);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.deepEqual([lost().length, again().length], [1, 0], 'beats that change nothing say nothing');

  fs.rmSync(file, { recursive: true });
  await waitFor(() => again().length === 1);
  assert.deepEqual(await healthState(app), { writable: true, lastError: null, found: true, foundError: null });

  // Lost again while it runs. The record this run wrote is gone with the file, so no hook finds the tower from here on.
  fs.rmSync(file);
  inTheWay();
  await waitFor(() => lost().length === 2);
  assert.equal((await healthState(app)).found, false);
});

test('open screens hear at once that hooks lost this tower or found it again: one found event each time it turns, none from the beats between, and from a quiet tower too', async (t) => {
  const { home, root } = towerHome(null);
  const app = await runTower({ home, root: [root], port: 0, quiet: true, auth: false, heartbeatMs: 25, log: () => {} });
  t.after(() => app.stop());
  const ctl = new AbortController();
  t.after(() => ctl.abort());
  const reader = (await fetch(`${app.base}/api/stream`, { signal: ctl.signal })).body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += decoder.decode(value, { stream: true }); } })().catch(() => {});
  let beats = 0;
  const write = app.state.writeTower.bind(app.state);
  t.mock.method(app.state, 'writeTower', (...args) => { beats += 1; return write(...args); });
  /** What the stream told of it by a frame of the test's own, five beats from now. */
  const told = async (mark) => {
    const last = beats + 5;
    await waitFor(() => beats >= last);
    app.tower.broadcast('mark', { mark });
    await waitFor(() => text.includes(`"mark":${mark}`));
    return [...text.matchAll(/^event: found\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]));
  };
  assert.deepEqual(await told(1), [], 'found from the start: nothing is told');
  const file = path.join(home, 'tower.json');
  fs.rmSync(file);
  fs.mkdirSync(path.join(file, 'in the way'), { recursive: true });
  assert.deepEqual(await told(2), [{ found: false }]);
  fs.rmSync(file, { recursive: true });
  assert.deepEqual(await told(3), [{ found: false }, { found: true }]);
});

test('the glance says at the tower\'s next look at it that hooks lost this tower, or find it again, though no session changed (state.found)', { timeout: 30_000 }, async (t) => {
  const { home, root } = towerHome(null);
  let looks = 0;
  const app = await runTower({ home, root: [root], port: 0, quiet: true, auth: false, heartbeatMs: 25, glanceMs: 25, onGlance: () => { looks += 1; }, log: () => {} });
  t.after(() => app.stop());
  const file = path.join(home, 'tower.json');
  /** Whether the glance says it is found, one look after the health said that it is `found`. */
  const next = async (found) => {
    for (;;) { if ((await healthState(app)).found === found) break; }
    const last = looks + 1;
    await waitFor(() => looks >= last);
    return readGlance(home).file.tower.found !== false;
  };
  assert.equal(await next(true), true);
  fs.rmSync(file);
  fs.mkdirSync(path.join(file, 'in the way'), { recursive: true });
  assert.equal(await next(false), false);
  fs.rmSync(file, { recursive: true });
  assert.equal(await next(true), true);
});

test('a heartbeat that failed once is no loss while the record on disk is this run\'s and fresh; another process\'s record there is not this tower (state.found)', async (t) => {
  const { home, root } = towerHome(null);
  const said = [];
  t.mock.method(console, 'log', () => {});
  const app = await runTower({ home, root: [root], port: 0, auth: false, input: null, heartbeatMs: 25, log: (...parts) => { said.push(parts.join(' ')); } });
  t.after(() => app.stop());
  let beats = 0;
  t.mock.method(app.state, 'writeTower', () => { beats += 1; const err = new Error('no space left on device'); app.state.noteWrite('tower.json', err); throw err; });
  await waitFor(() => beats > 2);
  const h = await healthState(app);
  assert.deepEqual([h.writable, h.found, h.foundError], [false, true, null], 'the last record written is there still, and hooks follow it');
  assert.deepEqual(said.filter((line) => line.includes('hooks')), []);
  const file = path.join(home, 'tower.json');
  const own = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...own, port: own.port + 1 }));
  await waitFor(() => said.some((line) => line.includes('hooks cannot find this tower')));
  assert.deepEqual([(await healthState(app)).found, (await healthState(app)).foundError], [false, 'tower.json: no space left on device']);
});

test('the failure of tower.json is the one the health names, whatever of the sessions\' files fails with it', async (t) => {
  const { home, root } = towerHome(null);
  fs.mkdirSync(path.join(home, 'tower.json', 'in the way'), { recursive: true });
  let beats = 0;
  t.mock.method(Desk.prototype, 'own', function own() { beats += 1; this.state.noteWrite('sessions/x/directives.json', new Error('no space left on device')); });
  const app = await runTower({ home, root: [root], port: 0, quiet: true, auth: false, heartbeatMs: 25, log: () => {} });
  t.after(() => app.stop());
  await waitFor(() => beats > 1);
  assert.match((await healthState(app)).lastError, /^tower\.json: /);
});

test('a tower that stops before its next beat writes what the files are still owed: the next one starts with no draft of a directive the human was told was refused, and with every decision', async () => {
  const { home, root } = towerHome(null);
  const app = await runTower({ home, root: [root], port: 0, quiet: true, auth: false, heartbeatMs: 60_000, log: () => {} });
  const sid = app.index.overview().sessions[0].id;
  const { state, desk } = app;
  desk.queueDirective(sid, '첫째');
  const write = state.write; let journals = 0;
  state.write = (id, file, ...rest) => {
    if (file === 'inbox' || (file === 'directives' && (journals += 1) > 1)) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    return write.call(state, id, file, ...rest);
  };
  try { assert.throws(() => desk.queueDirective(sid, '둘째'), /ENOSPC/); } finally { delete state.write; }
  assert.equal(state.read(sid, 'directives').length, 2, 'the journal still holds the refused one');
  // A decision the approvals journal could not take is owed the same way.
  const { id } = desk.requestApproval({ sessionId: sid, tool: 'Bash', command: 'git push --force', rule: 'force-push' });
  state.appendLog = () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  try { desk.decideApproval(id, 'deny'); } finally { delete state.appendLog; }
  await app.stop();
  assert.deepEqual(new State(home).read(sid, 'directives').map((d) => d.text), ['첫째']);
  assert.deepEqual(new State(home).readLog('approvals', 10).map((a) => [a.id, a.decision]), [[id, 'deny']]);
});

test('the demo has no hooks to be found by: a tower.json it cannot write is no loss of the gate; a quiet tower leaves the telling to who started it', async (t) => {
  const block = (home) => fs.mkdirSync(path.join(home, 'tower.json', 'in the way'), { recursive: true });
  const said = [];
  const log = (...parts) => { said.push(parts.join(' ')); };
  const demo = await runTower({ demo: true, port: 0, quiet: true, auth: false, heartbeatMs: 25, log });
  t.after(() => demo.stop());
  fs.rmSync(path.join(demo.state.home, 'tower.json'));
  block(demo.state.home);
  await waitFor(() => demo.state.writeHealth().writable === false);
  assert.equal((await healthState(demo)).found, true);
  const { home, root } = towerHome(null);
  block(home);
  const quiet = await runTower({ home, root: [root], port: 0, quiet: true, auth: false, heartbeatMs: 25, log });
  t.after(() => quiet.stop());
  assert.equal((await healthState(quiet)).found, false);
  assert.deepEqual(said.filter((line) => line.includes('hooks')), []);
});

/** A state directory with the policy given (none: the defaults) and a projects directory with one session. */
function towerHome(policy, session = fake({ cwd: '/work/x' }).prompt('go').end('끝났습니다.')) {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  if (policy) fs.writeFileSync(new State(home).configFile(), JSON.stringify(policy));
  writeTree(root, [session]);
  return { home, root };
}

/** Waits for a condition the heartbeat makes true, for up to five seconds. */
async function waitFor(ok) {
  const until = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}
