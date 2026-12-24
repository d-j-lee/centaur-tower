// The deck's routes for a long session (src/server/routes/flow.js), as stage 3 measured them on the 101 MB session: the
// Commands tab in pages (D68) — the newest first, older ones by `before`, new ones by `after` — and the lite detail
// that sends only the turn rows that changed since the revision a page already has (D68). Without the new
// parameters both answer as before. Sessions come from fake() through writeTree, through the real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { createAuth } from '../../src/server/auth.js';
import { rowStamps } from '../../src/server/routes/flow.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const MIN = 60_000;

async function boot(t, sessions) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const now = () => T0 + 10 * MIN;
  const state = new State(tmpDir('centaur-home-'), now);
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const auth = createAuth();
  const tower = createTower({ index, state, desk, webDir: WEB, auth, log: () => {} });
  await tower.ready;
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p, { headers: { 'x-centaur-token': auth.token } }); return { status: r.status, body: await r.json() }; };
  return { get, index, root };
}
const fileOf = (root, f) => path.join(root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
/** The records a fake session adds after `from`, as lines to append. */
const linesAfter = (f, from) => f.records.slice(from).map((r) => `${JSON.stringify(r)}\n`).join('');

/** A session with `n` commands in `turns` turns. */
function busy(n, turns = 1) {
  const f = fake();
  for (let k = 0; k < turns; k += 1) {
    f.prompt(`작업 ${k + 1}`);
    for (let i = 0; i < n / turns; i += 1) f.tool('Bash', { command: `npm run step${k}-${i}` }, { text: 'ok' });
    f.end(`끝 ${k + 1}`);
  }
  return f;
}

// ── the Commands tab in pages ────────────────────────────────────────────────────────────────────────────────
test('/commands without a page asked for: every command, as before', async (t) => {
  const f = busy(5);
  const { get } = await boot(t, [f]);
  const r = await get(`/api/sessions/${f.id}/commands`);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body));
  assert.equal(r.body.length, 5);
});

test('/commands?limit: the newest page; before: the page older than a line; after: what came after one — each saying how many lie beyond', async (t) => {
  const f = busy(7);
  const { get, root, index } = await boot(t, [f]);
  const id = f.id;
  const all = (await get(`/api/sessions/${id}/commands`)).body;
  const cmds = (page) => page.commands.map((c) => c.cmd);
  const newest = (await get(`/api/sessions/${id}/commands?limit=3`)).body;
  assert.deepEqual([cmds(newest), newest.total, newest.older, newest.newer], [all.slice(-3).map((c) => c.cmd), 7, 4, 0]);
  const older = (await get(`/api/sessions/${id}/commands?limit=3&before=${newest.commands[0].line}`)).body;
  assert.deepEqual([cmds(older), older.older, older.newer], [all.slice(1, 4).map((c) => c.cmd), 1, 3]);
  const oldest = (await get(`/api/sessions/${id}/commands?limit=3&before=${older.commands[0].line}`)).body;
  assert.deepEqual([cmds(oldest), oldest.older, oldest.newer], [[all[0].cmd], 0, 6]);
  // Two new commands: after the line the page has read through (`through`), only they come.
  const from = f.records.length;
  f.tool('Bash', { command: 'git status' }, { text: '' }).tool('Bash', { command: 'git diff' }, { text: '' });
  fs.appendFileSync(fileOf(root, f), linesAfter(f, from));
  await index.scan();
  assert.equal(newest.through, from - 1, 'the last line read');
  const fresh = (await get(`/api/sessions/${id}/commands?after=${newest.through}`)).body;
  assert.deepEqual([cmds(fresh), fresh.total, fresh.older, fresh.newer], [['git status', 'git diff'], 9, 7, 0]);
  const none = (await get(`/api/sessions/${id}/commands?after=${fresh.through}`)).body;
  assert.deepEqual([none.commands, none.older, none.newer], [[], 9, 0]);
  // After a command's own line instead, the ones that ended after that line come again besides — the page has them:
  // it merges by id.
  const again = (await get(`/api/sessions/${id}/commands?after=${newest.commands.at(-1).line}`)).body;
  assert.deepEqual(cmds(again), ['npm run step0-6', 'git status', 'git diff']);
  // A page as long as asked, from the line after: the rest is counted.
  const capped = (await get(`/api/sessions/${id}/commands?after=-1&limit=2`)).body;
  assert.deepEqual([cmds(capped), capped.older, capped.newer], [all.slice(0, 2).map((c) => c.cmd), 0, 7]);
});

test('/commands: a page does not split the commands of one record, and a page asked for wrongly is refused with a code', async (t) => {
  const f = busy(2);
  // One assistant record with two calls (older Claude Code versions wrote them together): they share a line.
  const ids = ['toolu_pair_000001', 'toolu_pair_000002'];
  f.raw({ type: 'assistant', timestamp: new Date(f.clock).toISOString(), message: { id: 'msg_pair', role: 'assistant', model: 'claude-model-a', stop_reason: 'tool_use',
    content: ids.map((id, i) => ({ type: 'tool_use', id, name: 'Bash', input: { command: `make pair${i}` } })), usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  f.raw({ type: 'user', timestamp: new Date(f.clock + 500).toISOString(), message: { role: 'user', content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false })) } });
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('끝');
  const { get } = await boot(t, [f]);
  const page = (await get(`/api/sessions/${f.id}/commands?limit=2`)).body;
  assert.deepEqual(page.commands.map((c) => c.cmd), ['make pair0', 'make pair1', 'npm test'], 'the pair travels whole');
  assert.equal(page.older, 2);
  for (const q of ['limit=0', 'limit=abc', 'before=x', 'after=1.5', 'before=1&after=2']) {
    const r = await get(`/api/sessions/${f.id}/commands?${q}`);
    assert.deepEqual([r.status, r.body.code], [400, 'bad_page'], q);
  }
});

// ── the lite detail since a revision ─────────────────────────────────────────────────────────────────────────
test('/lite?since=<rev>: only the turn rows that changed since the page\'s revision, the rest whole; without it, every row as before', async (t) => {
  const f = busy(6, 3);
  const { get, root, index } = await boot(t, [f]);
  const id = f.id;
  const first = (await get(`/api/sessions/${id}/lite`)).body;
  assert.equal(typeof first.rev, 'string');
  assert.deepEqual([first.story.index.map((r) => r.n), first.story.since], [[1, 2, 3], undefined]);
  const same = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(first.rev)}`)).body;
  assert.deepEqual([same.rev, same.story.index, same.story.since, same.story.total, same.story.last], [first.rev, [], first.rev, 3, first.story.last]);
  // The last turn goes on, and a new one starts: those two rows, not the first two.
  const from = f.records.length;
  f.tool('Bash', { command: 'git status' }, { text: '' }).prompt('작업 4').say('시작합니다.');
  fs.appendFileSync(fileOf(root, f), linesAfter(f, from));
  await index.scan();
  const next = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(first.rev)}`)).body;
  assert.notEqual(next.rev, first.rev);
  assert.deepEqual([next.story.index.map((r) => r.n), next.story.since, next.story.total], [[3, 4], first.rev, 4]);
  const whole = (await get(`/api/sessions/${id}/lite`)).body;
  assert.deepEqual(next.story.index, whole.story.index.slice(-2), 'the rows sent are the rows as a whole lite has them');
  assert.deepEqual({ ...next, story: { ...next.story, index: null, since: null } }, { ...whole, story: { ...whole.story, index: null, since: null } }, 'everything else is the whole lite');
});

test('/lite?since: a revision of another reading, a malformed one or an older page gets every row', async (t) => {
  const f = busy(4, 2);
  const { get, root, index } = await boot(t, [f]);
  const id = f.id;
  const first = (await get(`/api/sessions/${id}/lite`)).body;
  for (const since of ['nonsense', `${first.rev}9`, '', 'a.b.c']) {
    const r = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(since)}`)).body;
    assert.deepEqual([r.story.index.length, r.story.since], [2, undefined], JSON.stringify(since));
  }
  const older = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(first.rev)}&before=3`)).body;
  assert.deepEqual([older.story.index.map((r) => r.n), older.story.since], [[1, 2], undefined], 'a page of older turns is whole');
  // The transcript read again from its start: a new reading, whose revisions are not the old one's.
  const g = fake({ id: f.id }).prompt('다른 일').end('끝');
  fs.writeFileSync(fileOf(root, f), g.records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  await index.scan();
  const again = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(first.rev)}`)).body;
  assert.deepEqual([again.story.index.map((r) => r.n), again.story.since], [[1], undefined]);
});

test('/lite?since: two pages at two revisions each get what changed since their own', async (t) => {
  const f = busy(4, 2);
  const { get, root, index } = await boot(t, [f]);
  const id = f.id;
  const a = (await get(`/api/sessions/${id}/lite`)).body;
  const grow = async (build) => { const from = f.records.length; build(); fs.appendFileSync(fileOf(root, f), linesAfter(f, from)); await index.scan(); };
  await grow(() => f.prompt('작업 3').say('시작'));
  const b = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(a.rev)}`)).body;
  assert.deepEqual(b.story.index.map((r) => r.n), [3]);
  await grow(() => f.prompt('작업 4').say('시작'));
  // Page B saw revision b: the new turn, and turn 3 that closed. Page A, still at a: everything since a.
  const fromB = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(b.rev)}`)).body;
  const fromA = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(a.rev)}`)).body;
  assert.deepEqual([fromB.story.index.map((r) => r.n), fromA.story.index.map((r) => r.n)], [[3, 4], [3, 4]]);
  await grow(() => f.say('계속'));
  const fromB2 = (await get(`/api/sessions/${id}/lite?since=${encodeURIComponent(fromB.rev)}`)).body;
  assert.deepEqual(fromB2.story.index.map((r) => r.n), [4]);
});

// ── a command the page holds while it runs: `after` brings how it ended (A2 review) ─────────────────────────────────
test('/commands?after=<line>: a command the page holds while it runs comes again once it ends — at its result, or a background one at its notice', async (t) => {
  const f = fake().prompt('go').tool('Bash', { command: 'npm run lint' }, { text: 'ok' }).background('npm run e2e', { desc: 'e2e' }).pending('Bash', { command: 'npm test' });
  const { get, root, index } = await boot(t, [f]);
  const id = f.id;
  const state = (p) => p.commands.map((c) => [c.cmd, c.ok]);
  const page = (await get(`/api/sessions/${id}/commands?limit=200`)).body;
  assert.deepEqual(state(page), [['npm run lint', true], ['npm run e2e', null], ['npm test', null]]);
  const held = page.commands.at(-1);
  // The result of `npm test` is written: asked after the line of the page's last command, it comes again, ended.
  let from = f.records.length;
  f.raw({ type: 'user', timestamp: new Date(f.clock + 5000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: held.id, content: '3 passing', is_error: false }] },
    toolUseResult: { stdout: '3 passing', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } });
  const resultLine = from;
  fs.appendFileSync(fileOf(root, f), linesAfter(f, from));
  await index.scan();
  const ended = (await get(`/api/sessions/${id}/commands?after=${held.line}`)).body;
  assert.deepEqual([state(ended), ended.newer, ended.through], [[['npm test', true]], 0, resultLine]);
  // Asked after the line the page has read through, what it already has does not come again.
  assert.deepEqual(state((await get(`/api/sessions/${id}/commands?after=${ended.through}`)).body), []);
  // The background command ends at its notice, long after its own line: the page that read through hears it then.
  from = f.records.length;
  f.shellDone(f.shells[0].taskId, { exit: 0 });
  fs.appendFileSync(fileOf(root, f), linesAfter(f, from));
  await index.scan();
  const late = (await get(`/api/sessions/${id}/commands?after=${ended.through}`)).body;
  assert.deepEqual([state(late), late.through], [[['npm run e2e', true]], from]);
  // Each at the line that changed it last, exactly — the lint at its result, the background one at its notice, not its
  // launch: what a page saw in the middle of a read is never lost.
  const read = index.commandsOf(id);
  const lintEnd = f.records.findIndex((r) => r.type === 'user' && r.message?.content?.[0]?.tool_use_id === read.commands[0].id);
  assert.deepEqual([read.commands.map((c) => read.endedAt(c)), read.through], [[lintEnd, from, resultLine], from]);
});

test('/commands?after=<line>: a background command the page holds comes again when its launch result is written, with that line, so its raw button opens the call to its result', async (t) => {
  const f = fake().prompt('go').background('npm run e2e', { desc: 'e2e' });
  const launch = f.records.pop();
  const { get, root, index } = await boot(t, [f]);
  const id = f.id;
  const page = (await get(`/api/sessions/${id}/commands?limit=200`)).body;
  const [held] = page.commands;
  assert.deepEqual([held.background, held.ok, 'rl' in held], [true, null, false], 'sent to the background, and its launch not answered yet');
  const line = f.records.length;
  f.records.push(launch);
  fs.appendFileSync(fileOf(root, f), linesAfter(f, line));
  await index.scan();
  const after = (await get(`/api/sessions/${id}/commands?after=${held.line}`)).body;
  assert.deepEqual([after.commands.map((c) => [c.id, c.ok, c.rl]), after.through], [[[held.id, null, line]], line]);
  assert.deepEqual((await get(`/api/sessions/${id}/commands?after=${after.through}`)).body.commands, [], 'and once');
});

// ── the lite's stamps are kept for the last sessions looked at, and for the newest page's rows only (A2 review) ─────
test('the lite\'s row stamps: kept for the last sessions looked at, and only for the rows still on the newest page', () => {
  const stamp = rowStamps({ sessions: 2 });
  const rev = (m, r) => `abcd1234.${m}.${r}`;
  const rows = (...ns) => ns.map((n) => ({ n, prompt: `작업 ${n}` }));
  assert.equal(stamp('a', rev(1, 1), rows(1, 2, 3), null), null);
  assert.deepEqual(stamp('a', rev(1, 2), rows(2, 3, 4), rev(1, 1)).map((r) => r.n), [4]);
  assert.deepEqual(stamp.kept(), { sessions: 1, rows: 3 }, 'row 1 left the newest page: its stamp went with it');
  stamp('b', rev(2, 1), rows(1), null);
  stamp('c', rev(3, 1), rows(1), null);
  assert.deepEqual(stamp.kept(), { sessions: 2, rows: 2 });
  assert.equal(stamp('a', rev(1, 3), rows(2, 3, 4), rev(1, 2)), null, 'a session let go: every row, as for a page from before');
});
