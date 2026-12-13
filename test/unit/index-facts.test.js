// The key metadata a session's row carries, the cheap facts the desk asks for, and what the index hands the desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index, SYNTHETIC_EVENTS } from '../../src/store/index.js';
import { glanceEntries } from '../../src/core/fleet.js';
import fs from 'node:fs';
import path from 'node:path';

const MIN = 60_000;

async function indexOf(sessions, { now = T0 + 30 * MIN, desk = null, ...extra } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: desk ?? new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true, ...extra });
  await index.scan();
  return { index, state };
}
const rowOf = (index, id) => index.overview().sessions.find((r) => r.id === id);

test('a prompt under bypassPermissions shows as the row\'s mode; the default mode shows as none', async () => {
  const bypass = fake().prompt('배포 스크립트를 고쳐줘', { mode: 'default' }).end('고쳤습니다.').prompt('이제 바로 적용해줘', { mode: 'bypassPermissions' }).end('적용했습니다.');
  const plain = fake().prompt('README를 고쳐줘').end('고쳤습니다.');
  const steered = fake().prompt('리팩터링해줘', { mode: 'acceptEdits' }).say('시작합니다.');
  const { index } = await indexOf([bypass, plain, steered]);
  assert.deepEqual([rowOf(index, bypass.id).mode, rowOf(index, plain.id).mode, rowOf(index, steered.id).mode], ['bypassPermissions', null, 'acceptEdits']);
});

test('the row names the repository, and a worktree after ⑂; it carries the last prompt\'s time, the version and the entrypoint', async () => {
  const tree = fake({ cwd: '/work/shop-api/.claude/worktrees/refund', version: '2.1.334', entrypoint: 'remote' }).prompt('환불 API를 만들어줘').end('만들었습니다.');
  const home = fake({ cwd: '/work/shop-api' }).prompt('결제 흐름을 정리해줘').tick(5 * MIN).prompt('테스트도 추가해줘').end('추가했습니다.');
  const windows = fake({ cwd: 'C:\\Users\\dev\\shop-api\\.claude\\worktrees\\fix-ci' }).prompt('CI를 고쳐줘').end('고쳤습니다.');
  const { index } = await indexOf([tree, home, windows]);
  const t = rowOf(index, tree.id);
  assert.deepEqual([t.label, t.version, t.entrypoint, t.project], ['shop-api ⑂refund', '2.1.334', 'remote', 'refund']);
  const h = rowOf(index, home.id);
  assert.deepEqual([h.label, h.lastPromptTs], ['shop-api', Date.parse(home.records.filter((r) => r.origin?.kind === 'human').at(-1).timestamp)]);
  assert.equal(rowOf(index, windows.id).label, 'shop-api ⑂fix-ci');
});

test('index.facts answers without building the story: last prompt, mode as written, liveness, where it is', async () => {
  const f = fake().prompt('go', { mode: 'auto' }).end('ok').live('idle');
  const { index } = await indexOf([f]);
  const facts = index.facts(f.id);
  assert.deepEqual(facts, { lastPromptTs: Date.parse(f.records[0].timestamp), mode: 'auto', alive: true, cwd: '/work/shop-api' });
  assert.equal(index.facts('no-such-session'), null);
  const dead = await indexOf([f], { isAlive: () => false });
  assert.equal(dead.index.facts(f.id).alive, false);
});

test('the detail carries when the human last looked, and this session\'s finished approval requests by their heads', async () => {
  const f = fake().prompt('배포해줘').end('준비됐습니다.');
  const other = fake().prompt('다른 일').end('ok');
  const now = T0 + 30 * MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f, other]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const long = `git push --force origin main ${'x'.repeat(500)}\nsecond line`;
  for (let i = 0; i < 12; i += 1) desk.decideApproval(desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: i === 11 ? long : `rm -rf build${i}`, rule: 'rm-recursive' }).id, i % 2 ? 'allow' : 'deny', '');
  desk.withdrawApproval(desk.requestApproval({ sessionId: other.id, tool: 'Bash', command: 'git push -f', rule: 'force-push' }).id, 'timeout');
  state.markSeen(f.id, now - MIN);
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  const d = await index.detail(f.id);
  assert.equal(d.seenAt, now - MIN);
  assert.equal(d.approvalsDecided.length, 10, 'the last ten');
  const last = d.approvalsDecided.at(-1);
  assert.deepEqual([last.decision, last.head.length, last.length, last.lines, 'command' in last, 'segment' in last], ['allow', 200, long.length, 2, false, false]);
  assert.ok(d.approvalsDecided.every((a) => a.sessionId === f.id));
  assert.equal((await index.detail(other.id)).approvalsDecided[0].decision, 'withdrawn');
});

test('a finished approval keeps its reason live: the feed tells why it was denied or handed back (index → viewOf → observe)', async () => {
  // The feed (src/core/feed.js) reads the reason from `note`; the index is what hands it over. Each side's own tests fake the other.
  const { viewOf } = await import('../../src/cli/lines.js');
  const { newMemory, observe } = await import('../../src/core/feed.js');
  const f = fake().prompt('배포해줘').end('준비됐습니다.');
  const now = Date.parse(f.records.at(-1).timestamp) + MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  const denied = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push -f origin main', rule: 'force-push', why: 'Overwrites history on the remote.' });
  const handed = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'rm -rf build', rule: 'rm-recursive', why: 'Deletes a folder tree.' });
  const mem = newMemory();
  observe(mem, viewOf(await index.detail(f.id)));
  desk.decideApproval(denied.id, 'deny', '운영 브랜치에는 밀지 마세요');
  desk.withdrawApproval(handed.id, 'timeout');
  const d = await index.detail(f.id);
  const byId = Object.fromEntries(d.approvalsDecided.map((a) => [a.id, a]));
  assert.deepEqual([byId[denied.id].note, byId[denied.id].why], ['운영 브랜치에는 밀지 마세요', 'Overwrites history on the remote.']);
  assert.deepEqual([byId[handed.id].note, byId[handed.id].why], ['timeout', 'Deletes a folder tree.']);
  const told = observe(mem, viewOf(d)).filter((b) => b.kind === 'approval').map((b) => [b.aid, b.step, b.reason]);
  assert.deepEqual(told, [[denied.id, 'denied', '운영 브랜치에는 밀지 마세요'], [handed.id, 'withdrawn', 'timeout']]);
});

test('a snapshot carries a decided approval\'s rule and why, decision, actor and time, its masked command head and a hand-back\'s reason — never the human\'s note or the cwd', async () => {
  const { runSnapshot } = await import('../../src/snapshot/snapshot.js');
  const f = fake({ cwd: '/home/kim/work/shop-api' }).prompt('배포해줘').end('준비됐습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const now = Date.parse(f.records.at(-1).timestamp) + MIN;
  const desk = new Desk({ state: new State(home, () => now), clock: () => now });
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const a = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: `curl -H "Authorization: Bearer ${token}" https://api.example.com/deploy && rm -rf build`, rule: 'network', why: 'network call', cwd: '/home/kim/work/shop-api' });
  desk.decideApproval(a.id, 'deny', 'not now, call Kim at 010-1234-5678');
  desk.withdrawApproval(desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', why: 'rewrites the remote' }).id, 'unwatched');
  for (const redact of [true, false]) {
    const out = `${tmpDir('centaur-out-')}/snap.html`;
    const log = console.log; console.log = () => {};
    try { await runSnapshot({ root: [root], home, out, redact, days: 100_000 }); } finally { console.log = log; }
    const html = (await import('node:fs')).readFileSync(out, 'utf8');
    const data = JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)[1]);
    const [decided, handed] = Object.values(data.sessions)[0].approvalsDecided;
    assert.deepEqual(Object.keys(decided).sort(), ['decidedAt', 'decidedBy', 'decision', 'grants', 'head', 'id', 'length', 'lines', 'requestedAt', 'rule', 'sessionId', 'tool', 'why'], `redact: ${redact}`);
    assert.deepEqual([decided.rule, decided.decision, decided.lines, decided.why], ['network', 'deny', 1, 'network call']);
    assert.deepEqual([handed.decision, handed.note], ['withdrawn', 'unwatched'], 'the reason a request went back to the terminal is the tower\'s word, not the human\'s: it goes');
    assert.ok(!html.includes('010-1234-5678') && !html.includes('call Kim'), 'the note stays on this machine');
    if (redact) assert.ok(!decided.head.includes(token) && decided.head.startsWith('curl -H'), decided.head);
  }
});

test('the north star falls back on the first prompt that states the work, in the row and in the detail', async () => {
  const f = fake().prompt('?').end('무엇을 할까요?').prompt('주문 서비스를 TypeScript로 옮겨줘').end('옮기겠습니다.');
  const { index } = await indexOf([f]);
  assert.equal(rowOf(index, f.id).northStar, '주문 서비스를 TypeScript로 옮겨줘');
  const d = await index.detail(f.id);
  assert.deepEqual([d.northStarFull.text, d.northStarFull.source], ['주문 서비스를 TypeScript로 옮겨줘', 'first-prompt']);
});

test('the index hands a desk that takes them the human prompts it has not seen, and asks a desk for its overview of approvals', async () => {
  const f = fake().prompt('첫 번째 요청입니다').end('ok').prompt('두 번째 요청입니다').end('ok');
  const now = T0 + 30 * MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const seen = [];
  desk.observePrompts = (id, prompts) => seen.push([id, prompts.map((p) => p.text)]);
  desk.overviewApprovals = () => [{ id: 'head-1', head: 'git push…' }];
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  await index.scan();
  assert.deepEqual(seen, [[f.id, ['첫 번째 요청입니다', '두 번째 요청입니다']]], 'each prompt once');
  assert.deepEqual(index.overview().approvals, [{ id: 'head-1', head: 'git push…' }]);
  // A desk without these (today's) is not asked: the overview lists its pending approvals.
  const plain = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await plain.scan();
  assert.deepEqual(plain.overview().approvals, []);
});

test('detail.agents carry their phase, how long they have been quiet, and their last tool', async () => {
  const f = fake().prompt('감사를 돌려줘').workflow({ name: 'audit', agents: [{ label: 'find:core', phase: 'Find', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }), done: false }] }).end('띄웠습니다.');
  const last = Date.parse(f.workflows[0].agents[0].records.at(-1).timestamp);
  const { index } = await indexOf([f], { now: last + 5 * MIN });
  const [a] = (await index.detail(f.id)).agents;
  assert.deepEqual([a.phase, a.status, a.quietMs, a.lastTool.name, a.lastTool.since <= last], ['Find', 'quiet', 5 * MIN, 'Grep', true]);
});

test('a row carries the edits after the last check and the subagents that failed in this turn: the glance built from rows counts what the detail counts', async () => {
  const F = '/work/shop-api/a.js';
  const edit = (f, from, to) => f.tool('Edit', { file_path: F, old_string: from, new_string: to });
  const stale = edit(edit(edit(fake().prompt('환불 규칙을 고쳐줘'), 'a', 'b').tool('Bash', { command: 'npm test' }, { text: 'ok' }), 'b', 'c'), 'c', 'd').say('두 군데 더 고쳤습니다.');
  const helper = (f, description) => f.tool('Agent', { description, subagent_type: 'general-purpose', prompt: description }, { error: 'Agent failed: the model stopped' });
  const failing = helper(helper(fake().prompt('어제 일').tick(MIN), '지난 턴의 조사').end('끝냈습니다.').tick(5 * MIN).prompt('오늘 일'), '이번 턴의 조사').say('다시 해 보겠습니다.');
  const { index } = await indexOf([stale, failing]);
  const rows = index.overview().sessions;
  const [s, f] = [stale.id, failing.id].map((id) => glanceEntries(rows).find((e) => e.id === id));
  assert.equal((await index.detail(stale.id)).evidenceDetail.editsAfter, 2);
  assert.deepEqual([rowOf(index, stale.id).editsAfter, s.editsAfter], [2, 2], 'the row and its glance entry say the two edits after the passing check');
  assert.deepEqual([rowOf(index, failing.id).agents.failed, f.agents.failed], [1, 1], 'the subagent that failed in this turn counts; the one from the turn before does not');
  assert.deepEqual([rowOf(index, stale.id).agents.failed, s.agents.failed], [0, 0]);
});

// ── whether the session's process runs: true, false, or not known (D84) ──────────────────────────────────────────────
// `live` stays the boolean it was (true only for a live registry entry); `alive` says, beside it, whether "not live" was
// seen or only not seen: false where the registry can be read here and proves the process gone, null where it cannot.
const NS = 'pid:[4026531836]';
const here = `linux:abc123:${NS}`;
const elsewhere = 'linux:def456:pid:[4026532999]';
const liveness = (index, id) => { const r = rowOf(index, id); return [r.alive, r.live]; };

test('a session with a live registry entry is alive (true) — remote or headless alike: the entrypoint does not decide', async () => {
  const cli = fake().prompt('go').say('working').live('busy', { pidDomain: here });
  const remote = fake({ entrypoint: 'remote' }).prompt('환불 API를 만들어줘').say('만듭니다.').live('busy', { pidDomain: here });
  const headless = fake().headless().prompt('README 요약해줘').say('요약합니다.').live('busy', { pidDomain: here });
  const { index } = await indexOf([cli, remote, headless], { pidNamespace: () => NS });
  for (const f of [cli, remote, headless]) assert.deepEqual(liveness(index, f.id), [true, true], f.id);
  const d = await index.detail(remote.id);
  assert.deepEqual([d.alive, d.live, d.entrypoint], [true, true, 'remote'], 'the detail carries what the row carries');
});

test('where the registry can be read here, no entry or a dead pid proves the process gone (false): a finished `claude -p`, a closed terminal', async () => {
  const running = fake().prompt('go').say('working').live('busy', { pidDomain: here });   // the registry folder is there and readable
  const done = fake().headless().prompt('README 요약해줘').end('요약했습니다.');           // `-p` exited: its entry went with it
  const closed = fake({ entrypoint: 'remote' }).prompt('환불 API').end('만들었습니다.');   // a remote session whose process ended
  const { index } = await indexOf([running, done, closed], { pidNamespace: () => NS });
  assert.deepEqual(liveness(index, done.id), [false, false]);
  assert.deepEqual(liveness(index, closed.id), [false, false]);
  assert.equal((await index.detail(done.id)).alive, false);
  // An entry whose pid no longer answers is gone too.
  const dead = await indexOf([fake().prompt('go').end('ok').live('idle', { pidDomain: here })], { pidNamespace: () => NS, isAlive: () => false });
  assert.deepEqual(dead.index.overview().sessions.map((r) => [r.alive, r.live]), [[false, false]]);
});

test('where the registry cannot be seen from here, alive is not known (null) and live stays false: no registry, another pid namespace, no /proc', async () => {
  // No registry folder at all (a tree with no live session, an older Claude Code, another machine's copy).
  const bare = fake().prompt('go').end('ok');
  const none = await indexOf([bare], { pidNamespace: () => NS });
  assert.deepEqual(liveness(none.index, bare.id), [null, false]);
  assert.equal((await none.index.detail(bare.id)).alive, null);
  assert.equal(none.index.health().roots[0].registry, false, 'the health says there is no registry to read');
  // A remote session whose entry was written in another pid namespace (a container): its pid cannot be checked here,
  // and nothing in that root proves another session gone either.
  const remote = fake({ entrypoint: 'remote' }).prompt('환불 API').say('만듭니다.').live('busy', { pidDomain: elsewhere });
  const other = fake().prompt('또').end('ok');
  const foreign = await indexOf([remote, other], { pidNamespace: () => NS });
  assert.deepEqual(liveness(foreign.index, remote.id), [null, false]);
  assert.deepEqual(liveness(foreign.index, other.id), [null, false]);
  // No pid namespace to compare (Windows, macOS): an entry written inside Linux cannot be checked.
  const linux = fake().headless().prompt('README 요약해줘').say('요약합니다.').live('busy', { pidDomain: here });
  const noProc = await indexOf([linux], { pidNamespace: () => null });
  assert.deepEqual(liveness(noProc.index, linux.id), [null, false]);
});

test('alive and the status read the registry the same way: a finished `claude -p` rests as done only where its process is known gone', async () => {
  const done = fake().headless().prompt('README 요약해줘').end('요약했습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [done]);
  const state = new State(tmpDir('centaur-home-'), () => T0 + 30 * MIN);
  const make = () => new Index({ roots: [root], state, desk: new Desk({ state, clock: () => T0 + 30 * MIN }), now: () => T0 + 30 * MIN, isAlive: () => true, pidNamespace: () => NS });
  const unknown = make();
  await unknown.scan();
  // An empty registry folder can be read: then no entry proves the process gone.
  fs.mkdirSync(path.join(root, 'sessions'));
  const known = make();
  await known.scan();
  const [u, k] = [rowOf(unknown, done.id), rowOf(known, done.id)];
  assert.deepEqual([u.alive, u.status.basis], [null, 'inferred']);
  assert.notEqual(u.status.reason, 'headless_done', 'not seen is not gone');
  assert.deepEqual([k.alive, k.status.state, k.status.reason, k.status.basis], [false, 'idle', 'headless_done', 'observed']);
});

test('a registry entry that does not read, or a registry folder that does not list, proves nothing gone: alive is null, not false', async () => {
  const at = T0 + 30 * MIN;
  // Each case: a running session whose own entry cannot be read here, beside one whose entry reads.
  const cases = [
    ['an entry torn mid-write', (id) => `{"pid":4242,"sessionId":"${id}","status":"bu`],
    ['an entry that names its session another way', (id) => JSON.stringify({ pid: 4242, session_id: id, status: 'busy', pidDomain: here })],
    ['an entry with no pid to check', (id) => JSON.stringify({ pid: '4242', sessionId: id, status: 'busy', pidDomain: here })],
    ['an entry that is not an object', () => '[]'],
  ];
  for (const [what, entry] of cases) {
    const running = fake().prompt('go').say('working');
    const readable = fake().prompt('또').say('working').live('busy', { pidDomain: here });
    const root = tmpDir('centaur-claude-');
    writeTree(root, [running, readable]);
    fs.writeFileSync(path.join(root, 'sessions', '4242.json'), entry(running.id));
    const state = new State(tmpDir('centaur-home-'), () => at);
    const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
    await index.scan();
    assert.deepEqual(liveness(index, running.id), [null, false], what);
    assert.equal(rowOf(index, running.id).status.basis, 'inferred', `${what}: the status does not observe it gone either`);
    assert.equal((await index.detail(running.id)).alive, null, what);
    assert.deepEqual(liveness(index, readable.id), [true, true], `${what}: an entry that reads is read as before`);
  }
  // A `sessions` that is there but cannot be listed (here a file; a folder this process may not read is the same).
  const quiet = fake().prompt('go').say('working');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [quiet]);
  fs.writeFileSync(path.join(root, 'sessions'), '');
  const state = new State(tmpDir('centaur-home-'), () => at);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
  await index.scan();
  assert.deepEqual(liveness(index, quiet.id), [null, false], 'a registry folder that does not list');
  assert.equal(rowOf(index, quiet.id).status.basis, 'inferred');
});

test('when a root turns from checkable to not (or back), the sessions without an entry there change: the scan reports them', async () => {
  const closed = fake().prompt('go').end('ok');
  const running = fake().prompt('또').say('working').live('busy', { pidDomain: here });   // its own entry decides it: unchanged
  const root = tmpDir('centaur-claude-');
  writeTree(root, [closed, running]);
  const at = T0 + 30 * MIN;
  const state = new State(tmpDir('centaur-home-'), () => at);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
  await index.scan();
  assert.deepEqual([rowOf(index, closed.id).alive, rowOf(index, running.id).alive], [false, true], 'a registry every entry of which reads: no entry proves it gone');
  // A session in another pid namespace (a container sharing the config folder) writes its entry: nothing here can be
  // checked against that root any more.
  const foreign = path.join(root, 'sessions', '77.json');
  fs.writeFileSync(foreign, JSON.stringify({ pid: 77, sessionId: 'someone-else', status: 'busy', pidDomain: elsewhere }));
  assert.deepEqual(await index.scan(), [closed.id]);
  assert.equal(rowOf(index, closed.id).alive, null);
  fs.rmSync(foreign);
  assert.deepEqual(await index.scan(), [closed.id]);
  assert.equal(rowOf(index, closed.id).alive, false);
});

test('an entry removed between listing and reading is a session that ended, not one that did not read: the root stays checkable and nothing flaps', async (t) => {
  const closed = fake().prompt('go').end('ok');
  const running = fake().prompt('또').say('working').live('busy', { pidDomain: here });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [closed, running]);
  const ending = path.join(root, 'sessions', '9999.json');
  fs.writeFileSync(ending, JSON.stringify({ pid: 9999, sessionId: 'just-ended', status: 'idle', pidDomain: here }));
  const at = T0 + 30 * MIN;
  const state = new State(tmpDir('centaur-home-'), () => at);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
  await index.scan();
  assert.equal(rowOf(index, closed.id).alive, false);
  // The session ends while the registry is being read: its entry is listed, then gone before it is read (ENOENT).
  const read = fs.readFileSync;
  const gone = (file, ...rest) => {
    if (path.resolve(String(file)) === path.resolve(ending)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' });
    return read.call(fs, file, ...rest);
  };
  t.mock.method(fs, 'readFileSync', gone);
  assert.deepEqual(await index.scan(), [], 'no session changed');
  assert.deepEqual([rowOf(index, closed.id).alive, rowOf(index, running.id).alive], [false, true]);
  t.mock.restoreAll();
  // An entry that is there but cannot be read (here EACCES) still proves nothing gone.
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.resolve(String(file)) === path.resolve(ending)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return read.call(fs, file, ...rest);
  });
  assert.deepEqual(await index.scan(), [closed.id]);
  assert.equal(rowOf(index, closed.id).alive, null);
});

// ── the tower's own telemetry lines are not Claude Code's hooks (D86) ───────────────────────────────────────────────
test('the tower\'s own telemetry lines (Stopped, Answered, Wait) are read but not counted: hook.count, hook.last and hooked skip them', async () => {
  assert.deepEqual([...SYNTHETIC_EVENTS].sort(), ['Answered', 'Stopped', 'Wait']);
  const f = fake().prompt('go').say('working');
  const quiet = fake().prompt('또').say('working');
  const { index } = await indexOf([f, quiet], { now: f.clock + MIN });
  const at = f.clock;
  index.state.appendEvent(f.id, { ts: at, event: 'UserPromptSubmit' });
  index.state.appendEvent(f.id, { ts: at + 1000, event: 'Stopped', via: 'PreToolUse' });
  index.state.appendEvent(f.id, { ts: at + 2000, event: 'Answered', kind: 'question' });
  index.state.appendEvent(f.id, { ts: at + 3000, event: 'Wait', phase: 'armed' });
  // A session the tower wrote lines for but where no hook of Claude Code's ran is not hooked.
  index.state.appendEvent(quiet.id, { ts: at, event: 'Wait', phase: 'armed' });
  index.state.appendEvent(quiet.id, { ts: at, event: 'Stopped', via: 'Stop' });
  await index.scan();
  const d = await index.detail(f.id);
  assert.deepEqual([d.hook.count, d.hook.last], [1, { event: 'UserPromptSubmit', ts: at }]);
  assert.equal(rowOf(index, f.id).hooked, true);
  const q = await index.detail(quiet.id);
  assert.deepEqual([q.hook.count, q.hook.last, q.hooked], [0, null, false]);
  assert.equal(index.health().hooked, 1);
  // A line of Claude Code's after them is counted as before, and the lines between change nothing it folds.
  index.state.appendEvent(f.id, { ts: at + 4000, event: 'SessionEnd' });
  await index.scan();
  const after = await index.detail(f.id);
  assert.deepEqual([after.hook.count, after.hook.last, after.hook.endedAt], [2, { event: 'SessionEnd', ts: at + 4000 }, at + 4000]);
});
