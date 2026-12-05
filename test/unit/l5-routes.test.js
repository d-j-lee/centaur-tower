// The deck's routes for a long session (src/server/routes/flow.js), as stage 3 measured them on the 101 MB session: the
// Commands tab in pages (SCALE-5) — the newest first, older ones by `before`, new ones by `after`. Without the new
// parameters it answers as before. Sessions come from fake() through writeTree, through the real server.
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

// ── SCALE-5: the Commands tab in pages ────────────────────────────────────────────────────────────────────────────────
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
  // Two new commands: after the last line the page has, only they come.
  const from = f.records.length;
  f.tool('Bash', { command: 'git status' }, { text: '' }).tool('Bash', { command: 'git diff' }, { text: '' });
  fs.appendFileSync(fileOf(root, f), linesAfter(f, from));
  await index.scan();
  const fresh = (await get(`/api/sessions/${id}/commands?after=${newest.commands.at(-1).line}`)).body;
  assert.deepEqual([cmds(fresh), fresh.total, fresh.older, fresh.newer], [['git status', 'git diff'], 9, 7, 0]);
  const none = (await get(`/api/sessions/${id}/commands?after=${fresh.commands.at(-1).line}`)).body;
  assert.deepEqual([none.commands, none.older, none.newer], [[], 9, 0]);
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
