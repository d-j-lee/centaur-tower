// Answering from the tower (D91, D92): what binds a hook to the real tower, and what cannot be bound and is shown instead.
// A hook finds the tower by a file anything of the user's may write (D16, D17): a fake tower's well-formed answer takes
// effect, and this file says so in a test rather than hiding it. What the real tower can do is show it: the hook's
// Answered line names the tower it asked (pid, port, address, the run's nonce), and the index judges each applied answer
// against the desk — one this tower never gave raises `foreign_answer` through the door, in the page's alarm and in the
// console's English words. A line from before this tower ran, a real decision, an answer not applied raise nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { createAuth } from '../../src/server/auth.js';
import { handleHook } from '../../src/hooks/hook.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '88888888-aaaa-4bbb-8ccc-000000000008';
const ON = { answer: { questions: true, plans: true, permissions: true, timeoutSec: 30 } };
const BASH_INPUT = { command: 'touch ./forged', description: 'Make a file' };
const permission = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: BASH_INPUT, permission_mode: 'default' };
const answered = (state) => { try { return fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.event === 'Answered'); } catch { return []; } };

async function waitFor(cond, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 10)); }
}

/** The real tower in this process. `before(state, root)` runs before its first scan (lines written before it ran). */
async function realTower(t, { before = () => {} } = {}) {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.writeFileSync(state.configFile(), JSON.stringify(ON));
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app', start: Date.now() - 10_000 }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  before(state, root);
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const logged = [];
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', log: (...p) => logged.push(p.join(' ')) });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const port = srv.server.address().port;
  state.writeTower({ pid: process.pid, port, host: '127.0.0.1', nonce: desk.nonce });
  const foreign = () => srv.auth.alarms().filter((a) => a.what === 'foreign_answer');
  return { state, home, root, desk, index, port, logged, auth: srv.auth, foreign, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
}

/** A fake tower: files any answer request as `fake-1` and allows it at once, the input's hash copied back. */
async function fakeTower(t) {
  const srv = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : null;
    const out = req.url === '/hook/answer' ? (fakeTower.posted = body, { id: 'fake-1', watching: true })
      : req.url.startsWith('/hook/approval/fake-1?') ? { id: 'fake-1', kind: 'permission', decision: 'allow', note: '', stop: false, toolUseId: null, inputHash: fakeTower.posted.inputHash, interrupt: false }
        : { ok: true };
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); });
  return srv.address().port;
}

test('(a) a fake tower\'s allow takes effect: the hook writes ④ — the risk the design states, asserted rather than hidden (D91)', async (t) => {
  const port = await fakeTower(t);
  const state = new State(tmpDir('centaur-home-'));
  fs.writeFileSync(state.configFile(), JSON.stringify(ON));
  state.writeTower({ pid: 4242, port });
  const out = await handleHook({ session_id: SID, cwd: '/work/app', ...permission }, { state });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }, systemMessage: 'Centaur Tower: allowed in the tower (this call only).' });
  assert.deepEqual(answered(state).map((a) => [a.outcome, a.id, a.towerPid, a.towerPort]), [['allow', 'fake-1', 4242, port]], 'the hook names the tower it asked');
});

test('(b) with the real tower running, its index reads the hook\'s line and raises foreign_answer — in the door\'s alarms and the console\'s English words', async (t) => {
  const real = await realTower(t);
  const port = await fakeTower(t);
  real.state.writeTower({ pid: process.pid, port });          // another process wrote tower.json
  const out = await real.run(permission);
  assert.equal(out.hookSpecificOutput.decision.behavior, 'allow');
  await real.index.touch(SID);
  assert.deepEqual(real.foreign().map((a) => [a.sessionId, a.kind, a.outcome, a.id]), [[SID, 'permission', 'allow', 'fake-1']]);
  await waitFor(() => real.logged.some((l) => l.includes('foreign_answer') || l.includes('never gave')));
  assert.ok(real.logged.some((l) => /! a hook applied an answer this tower never gave \(permission, session 88888888-aaaa-4bbb-8ccc-000000000008\): another process of your user may have posed as the tower/.test(l)), real.logged.join('\n'));
  // Read again, the same line raises nothing more.
  await real.index.touch(SID);
  await real.index.scan();
  assert.equal(real.foreign().length, 1);
});

test('(c) Answered lines written before the tower ran raise nothing: they are not this tower\'s to judge', async (t) => {
  const real = await realTower(t, {
    before: (state) => {
      state.appendEvent(SID, { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: 'old-1', outcome: 'allow', towerPid: 1, towerPort: 2, towerHost: null, towerNonce: null });
    },
  });
  await real.index.touch(SID);
  await real.index.scan();
  assert.deepEqual(real.foreign(), []);
});

test('(c) so do the lines already in a session\'s telemetry when the index first reads it after its first scan — a session that shows up later, an archived one resumed — while a line written after that read is judged', async (t) => {
  const LATE = '00000002-aaaa-4bbb-8ccc-000000000000';
  const ARCHIVED = '00000003-aaaa-4bbb-8ccc-000000000000';
  const old = { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: 'earlier-1', outcome: 'allow', towerPid: 4321, towerPort: 7373, towerHost: '127.0.0.1', towerNonce: 'B'.repeat(22) };
  const archived = (n) => fake({ id: ARCHIVED, cwd: '/work/old', start: Date.now() - 40 * 86_400_000 }).prompt('옛 일').tool('Read', { file_path: '/work/old/a.js' }, { text: 'x'.repeat(n) });
  const fileOf = (root, id) => {
    for (const proj of fs.readdirSync(path.join(root, 'projects'))) {
      const file = path.join(root, 'projects', proj, `${id}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
    return null;
  };
  const real = await realTower(t, {
    before: (state, root) => {
      state.appendEvent(LATE, old);
      state.appendEvent(ARCHIVED, { ...old, id: 'earlier-2' });
      // Older than the index's window: discovered in the first scan as archived, its files not read.
      writeTree(root, [archived(1)]);
      const then = new Date(Date.now() - 40 * 86_400_000);
      fs.utimesSync(fileOf(root, ARCHIVED), then, then);
    },
  });
  assert.equal(real.index.entries.get(ARCHIVED)?.stub, true, 'archived at the first scan');
  // The one session's transcript appears only now (under a root mounted later, say); the archived one is resumed.
  writeTree(real.root, [fake({ id: LATE, cwd: '/work/app', start: Date.now() - 5_000 }).prompt('이어서 해줘').tool('Read', { file_path: '/work/app/b.js' }, { text: 'x' })]);
  writeTree(real.root, [archived(40)]);
  await real.index.scan();
  assert.ok(real.index.entries.has(LATE), 'the index found the session');
  assert.equal(real.index.entries.get(ARCHIVED).stub, false, 'the archived session is read again');
  assert.deepEqual(real.foreign(), [], 'lines from an earlier run raise nothing');
  // A line written after the index first read the session is this run's to judge.
  real.state.appendEvent(LATE, { ...old, id: 'later-1' });
  real.state.appendEvent(ARCHIVED, { ...old, id: 'later-2' });
  await real.index.scan();
  assert.deepEqual(real.foreign().map((a) => [a.sessionId, a.id]).sort(), [[LATE, 'later-1'], [ARCHIVED, 'later-2']].sort());
});

test('(c) an archived session a hook asks about is read before its request is filed (P7a N1): the tower\'s own answer is marked applied, and a forged line in the same window raises foreign_answer', async (t) => {
  const ARCHIVED = '00000004-aaaa-4bbb-8ccc-000000000000';
  const archived = (n) => fake({ id: ARCHIVED, cwd: '/work/app', start: Date.now() - 40 * 86_400_000 }).prompt('옛 일').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x'.repeat(n) });
  const fileOf = (root) => {
    for (const proj of fs.readdirSync(path.join(root, 'projects'))) {
      const file = path.join(root, 'projects', proj, `${ARCHIVED}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
    return null;
  };
  const real = await realTower(t, {
    before: (state, root) => {
      writeTree(root, [archived(1)]);
      const then = new Date(Date.now() - 40 * 86_400_000);
      fs.utimesSync(fileOf(root), then, then);
    },
  });
  assert.equal(real.index.entries.get(ARCHIVED)?.stub, true, 'archived at the first scan');
  // Resumed while the tower runs, and asked about before any scan wakes it.
  writeTree(real.root, [archived(40)]);
  real.desk.markWatching({ kind: 'page', id: 'page', label: 'page' });
  const pending = handleHook({ session_id: ARCHIVED, cwd: '/work/app', ...permission }, { state: real.state });
  await waitFor(() => real.desk.pendingApprovals().length === 1);
  assert.equal(real.index.entries.get(ARCHIVED).stub, false, 'the touch before filing woke the entry and read it');
  const a = real.desk.pendingApprovals()[0];
  real.desk.decideApproval(a.id, 'allow', '', { shownLength: a.length, by: 'page' });
  assert.equal((await pending).hookSpecificOutput.decision.behavior, 'allow');
  real.state.appendEvent(ARCHIVED, { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: 'forged-1', outcome: 'allow', towerPid: process.pid + 1, towerPort: real.port, towerHost: '127.0.0.1', towerNonce: null });
  await real.index.scan();
  assert.equal(real.index.approvalsDecided(ARCHIVED).find((x) => x.id === a.id)?.applied, true, 'this run\'s own answer');
  assert.deepEqual(real.foreign().map((x) => [x.sessionId, x.id]), [[ARCHIVED, 'forged-1']]);
});

test('(d) the real tower\'s own decision raises nothing, and the index marks it applied — what "answered in the tower" says, and nothing else does (D46)', async (t) => {
  const real = await realTower(t);
  real.desk.markWatching({ kind: 'page', id: 'page', label: 'page' });
  const pending = real.run(permission);
  await waitFor(() => real.desk.pendingApprovals().length === 1);
  const a = real.desk.pendingApprovals()[0];
  real.desk.decideApproval(a.id, 'allow', '', { shownLength: a.length, by: 'page' });
  assert.equal((await pending).hookSpecificOutput.decision.behavior, 'allow');
  const before = real.index.approvalsDecided(SID).find((x) => x.id === a.id);
  assert.deepEqual([before.kind, before.applied], ['permission', false], 'decided, but no line of the hook\'s says it applied it yet');
  await real.index.touch(SID);
  assert.deepEqual(real.foreign(), []);
  const after = real.index.approvalsDecided(SID).find((x) => x.id === a.id);
  assert.deepEqual([after.kind, after.applied, after.decision], ['permission', true, 'allow']);
  const detail = await real.index.detail(SID);
  assert.equal(detail.approvalsDecided.find((x) => x.id === a.id).applied, true);
  // The gate's decided requests carry no `applied`: it is an answer's.
  assert.ok(!('applied' in (real.index.approvalsDecided(SID).find((x) => x.id !== a.id) ?? {})));
});

test('a line that names this tower\'s pid and port but another address, another run\'s nonce, a request of another kind or session, or a decision the desk did not take raises foreign_answer (review: the whole record, and the nonce)', async (t) => {
  const real = await realTower(t);
  real.desk.markWatching({ kind: 'page', id: 'page', label: 'page' });
  const pending = real.run(permission);
  await waitFor(() => real.desk.pendingApprovals().length === 1);
  const a = real.desk.pendingApprovals()[0];
  real.desk.decideApproval(a.id, 'allow', '', { shownLength: a.length });
  await pending;
  await real.index.touch(SID);
  assert.equal(real.foreign().length, 0);
  const line = (over) => real.state.appendEvent(SID, { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: a.id, outcome: 'allow', towerPid: process.pid, towerPort: real.port, towerHost: '127.0.0.1', towerNonce: real.desk.nonce, ...over });
  const cases = [
    ['127.0.0.2: another loopback address, the same pid and port', { towerHost: '127.0.0.2' }],
    ['another run\'s nonce', { towerNonce: 'A'.repeat(22) }],
    ['another kind', { kind: 'question', outcome: 'allow' }],
    ['a decision the desk did not take', { outcome: 'deny' }],
    ['no such request', { id: 'never-filed' }],
    ['another pid', { towerPid: process.pid + 1 }],
  ];
  for (const [label, over] of cases) {
    const n = real.foreign().length;
    line(over);
    await real.index.touch(SID);
    assert.equal(real.foreign().length, n + 1, label);
  }
  // Without a nonce (a record that names none) and with the address as loopback (no host): still this tower's.
  const n = real.foreign().length;
  line({ towerNonce: null, towerHost: null });
  // An outcome that applied nothing (handed back, timed out, nobody watching) is never judged.
  for (const outcome of ['handback', 'withdrawn', 'timeout', 'unwatched', 'mismatch', 'stopped', 'error']) line({ outcome, id: 'never-filed' });
  await real.index.touch(SID);
  assert.equal(real.foreign().length, n);
});

test('a line in another session naming a request this tower decided in the first raises foreign_answer (L1): the request is that session\'s alone', async (t) => {
  const OTHER = '00000005-aaaa-4bbb-8ccc-000000000000';
  const real = await realTower(t);
  real.desk.markWatching({ kind: 'page', id: 'page', label: 'page' });
  const pending = real.run(permission);
  await waitFor(() => real.desk.pendingApprovals().length === 1);
  const a = real.desk.pendingApprovals()[0];
  real.desk.decideApproval(a.id, 'allow', '', { shownLength: a.length });
  await pending;
  await real.index.touch(SID);
  assert.equal(real.foreign().length, 0);
  writeTree(real.root, [fake({ id: OTHER, cwd: '/work/app', start: Date.now() - 5_000 }).prompt('다른 일').tool('Read', { file_path: '/work/app/c.js' }, { text: 'x' })]);
  await real.index.scan();
  assert.ok(real.index.entries.has(OTHER));
  real.state.appendEvent(OTHER, { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: a.id, outcome: 'allow', towerPid: process.pid, towerPort: real.port, towerHost: '127.0.0.1', towerNonce: real.desk.nonce });
  await real.index.touch(OTHER);
  assert.deepEqual(real.foreign().map((x) => [x.sessionId, x.id]), [[OTHER, a.id]]);
});

test('one alarm per line (L3): a foreign line read again after its file was replaced with the same lines raises nothing more', async (t) => {
  const real = await realTower(t);
  real.state.appendEvent(SID, { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: 'never-filed', outcome: 'allow', towerPid: process.pid, towerPort: real.port, towerHost: '127.0.0.1', towerNonce: real.desk.nonce });
  await real.index.touch(SID);
  assert.equal(real.foreign().length, 1);
  // Another file now stands at the path, holding the same lines: the index reads it again from the start (Tail reset).
  const file = real.state.eventsFile(SID);
  fs.writeFileSync(`${file}.new`, fs.readFileSync(file));
  fs.renameSync(`${file}.new`, file);
  await real.index.touch(SID);
  assert.ok(real.index.entries.get(SID).events.resets >= 1, 'the file was read again');
  assert.equal(real.foreign().length, 1);
});

test('raise: the door raises only the alarms it knows, with only their own fields, cleaned — and the console says each in English', async (t) => {
  const auth = createAuth({ clock: () => 1000 });
  assert.throws(() => auth.raise({ what: 'ticket_used' }), /raises no alarm/);
  assert.throws(() => auth.raise({ what: 'toString' }), /raises no alarm/);
  assert.throws(() => auth.raise(null), /raises no alarm/);
  const heard = [];
  auth.on('alarm', (a) => heard.push(a));
  const raised = auth.raise({ what: 'tower_file', pid: 4242, port: '7373', host: '127.0.0.1‮\nx', extra: 'not kept' });
  assert.deepEqual(raised, { what: 'tower_file', at: 1000, pid: 4242, port: null, host: '127.0.0.1 x' });
  assert.deepEqual(auth.raise({ what: 'foreign_answer', sessionId: 's1', kind: 'wish', outcome: 'allow; rm', id: 'x' }), { what: 'foreign_answer', at: 1000, sessionId: 's1', kind: null, outcome: null, id: 'x' });
  assert.deepEqual(heard.map((a) => a.what), ['tower_file', 'foreign_answer']);
  assert.deepEqual(auth.alarms().map((a) => a.what), ['tower_file', 'foreign_answer']);
  // The tower's console words both (D73: the console speaks English).
  const real = await realTower(t);
  real.auth.raise({ what: 'tower_file', pid: 99, port: 1234, host: '127.0.0.1' });
  await waitFor(() => real.logged.some((l) => l.includes('tower.json')));
  assert.ok(real.logged.some((l) => l.includes('! another process (pid 99, port 1234) wrote this tower\'s record (tower.json): hooks may be sent to a fake tower')), real.logged.join('\n'));
  assert.ok(!real.logged.some((l) => /! tower_file$/.test(l)), 'never the bare word');
});
