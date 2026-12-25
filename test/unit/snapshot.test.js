import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { intakeOf } from '../../src/core/intake.js';
import { partitionId } from '../../src/core/partition.js';
import { redactDeep, MASK } from '../../src/core/redact.js';
import { writeIntake } from '../../src/store/intake.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { bundleModules, transformModule } from '../../src/snapshot/bundle.js';
import { buildSnapshot, renderSnapshot, runSnapshot } from '../../src/snapshot/snapshot.js';
import { fleetSince, liteOf } from '../../src/core/flow.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

test('bundler: imports become lookups and exports become assignments', () => {
  const out = transformModule("import { a, b as c } from './x.js';\nexport function f() { return a + c; }\nexport const k = 1;\nexport async function g() {}\nexport class K {}\nconst inner = 'export const fake = 1';\n", './y.js', (spec) => spec);
  assert.match(out, /const \{ a, b: c \} = __req\("\.\/x\.js"\);/);
  assert.ok(!/^(import|export)\s/m.test(out));
  for (const name of ['f', 'k', 'g', 'K']) assert.match(out, new RegExp(`__exp\\.${name} = ${name};`));
  assert.match(out, /'export const fake = 1'/, 'text that is not at the start of a line is left alone');
});

test('bundler: syntax it does not understand is an error, not a silently broken page', () => {
  for (const src of ["import x from './x.js';", "import * as x from './x.js';", 'export default 1;', 'export { a };', "export * from './x.js';"]) {
    assert.throws(() => transformModule(src, './y.js', (s) => s), /unsupported/);
  }
});

test('bundler: the real UI bundles into one classic script with every module included once', () => {
  const js = bundleModules(path.join(WEB, 'js'), 'main.js');
  assert.ok(!/^(import|export)\s/m.test(js));
  for (const mod of ['main.js', 'lib.js', 'i18n.js', 'api.js', 'rack.js', 'deck.js', 'story.js', 'briefing.js', 'timeline.js', 'format.js', 'icons.js', 'approvals.js', 'drawer.js', 'panes.js', 'route.js', 'pilot.js', 'queue.js']) {
    assert.equal(js.split(`__def("./${mod}"`).length - 1, 1, mod);
  }
  assert.doesNotThrow(() => new Function(js), 'the bundle parses as a script');
});

async function indexOf(sessions) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true });
  await index.scan();
  return index;
}

test('snapshot: carries the fleet, each session and its subagents, with credentials masked', async () => {
  const f = fake().prompt('배포 키는 sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF 야. me@example.com 으로 알려줘')
    .agent({ type: 'Explore', description: '탐색', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }).end('찾음') })
    .tool('Bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345" https://api.example.com' }, { text: 'ok' }).end('끝');
  const index = await indexOf([f]);
  const data = await buildSnapshot(index, { redactEmails: true });
  assert.deepEqual([data.overview.sessions.length, Object.keys(data.sessions).length, Object.keys(data.agents).length], [1, 1, 1]);
  const text = JSON.stringify(data);
  assert.ok(!text.includes('AAAABBBBCCCC') && !text.includes('abcdefghijklmnopqrstuvwxyz012345') && !text.includes('me@example.com'));
  assert.ok(text.includes('배포 키는'));
  assert.equal(data.meta.redacted, true);
  const raw = await buildSnapshot(index, { redact: false });
  assert.ok(JSON.stringify(raw).includes('AAAABBBBCCCC'));
});

test('snapshot: a row carries its status-line meta on purpose, and its PR url and worktree are masked like every text it shows', async () => {
  const TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
  const s = fake({ cwd: '/work/shop-api' }).prompt('작업').end('끝');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [s]);
  const state = new State(tmpDir('centaur-home-'));
  const at = T0 + 1000;
  const input = statusLineInput(s, {
    pr: { number: 7, url: `https://x-access-token:${TOKEN}@github.com/acme/shop-api/pull/7`, review_state: 'pending' },
    worktree: { name: `wt-${TOKEN}`, path: '/work/.claude/worktrees/wt', branch: `fix/${TOKEN}` },
  });
  assert.equal(writeIntake(state, s.id, intakeOf(JSON.stringify(input), { at }).record, { now: at }), 'written');
  // With the index's own mask, as runSnapshot makes it, and without it: the export masks what it carries either way.
  for (const mask of [(v) => redactDeep(v), null]) {
    const index = new Index({ roots: [root], state, now: () => T0 + 600_000, isAlive: () => true, mask });
    await index.scan();
    const data = await buildSnapshot(index);
    const { meta, cost } = data.overview.sessions[0];
    assert.equal(meta.pr.number, 7, 'the meta travels: deliberate');
    assert.ok('live' in cost, 'and so does whether the cost is live');
    assert.ok(!JSON.stringify(data).includes(TOKEN), 'no token anywhere');
    for (const text of [meta.pr.url, meta.worktree.name, meta.worktree.branch]) assert.ok(text.includes(MASK), text);
    assert.ok(meta.pr.url.startsWith('https://'), meta.pr.url);
  }
});

test('snapshot: its ledger carries what left the machine — the pushes and the pull requests — as the live page\'s lite detail does (C2, D46)', async () => {
  const f = fake().prompt('환불 고쳐서 올려')
    .tool('Bash', { command: 'git push origin fix/refund' }, { text: '' })
    .tool('Bash', { command: 'gh pr merge 12' }, { text: 'merged' }).end('합쳤습니다.');
  const index = await indexOf([f]);
  const outward = (rows) => rows.filter((d) => d.kind === 'push' || d.kind === 'pr').map((d) => [d.kind, d.text ?? null, d.outcome ?? null, d.number ?? null]);
  const want = outward(liteOf(await index.detail(f.id)).decisions);
  assert.deepEqual(want, [['push', 'fix/refund', null, null], ['pr', null, 'merged', 12]]);
  assert.deepEqual(outward((await buildSnapshot(index)).sessions[f.id].flow.decisions), want);
  // The pull-request links, when the detail has them: the PR opened is the link Claude Code wrote.
  const real = index.detail.bind(index);
  const prs = [{ number: 12, url: 'https://github.com/o/r/pull/12', t: T0 + 1 }];
  index.detail = async (...args) => ({ ...(await real(...args)), prs });
  const linked = outward(liteOf(await index.detail(f.id)).decisions);
  assert.ok(linked.some(([kind, , outcome, number]) => kind === 'pr' && outcome === 'opened' && number === 12), JSON.stringify(linked));
  assert.deepEqual(outward((await buildSnapshot(index)).sessions[f.id].flow.decisions), linked);
});

test('snapshot: a subagent\'s push and merge are in its ledger as they are in the live page\'s lite detail (D46)', async () => {
  const f = fake().prompt('배포해줘').say('서브에이전트에게 맡깁니다.').end('맡겼습니다.');
  const index = await indexOf([f]);
  const at = T0 + 30_000;
  const sentByAgents = [
    { ts: at, ok: true, denied: false, agentId: 'a1', outbound: [{ kind: 'push', remote: 'origin', branch: 'feat/pay', force: false }] },
    { ts: at + 1000, ok: true, denied: false, agentId: 'a1', outbound: [{ kind: 'pr_merge', number: 12 }] },
  ];
  const real = index.detail.bind(index);
  index.detail = async (id, agentId) => (agentId ? real(id, agentId) : { ...(await real(id)), sentByAgents });
  const outward = (rows) => rows.filter((d) => d.kind === 'push' || d.kind === 'pr').map((d) => [d.kind, d.text ?? null, d.number ?? null, d.agentId ?? null]);
  const want = outward(liteOf(await index.detail(f.id)).decisions);
  assert.deepEqual(want, [['push', 'feat/pay', null, 'a1'], ['pr', null, 12, 'a1']]);
  assert.deepEqual(outward((await buildSnapshot(index)).sessions[f.id].flow.decisions), want);
});

test('snapshot: its health has the fields the live API sends, so the page needs no special case for a snapshot', async () => {
  const data = await buildSnapshot(await indexOf([fake().prompt('go').end('끝')]));
  assert.deepEqual(data.health.policy, { problems: [] });
  assert.deepEqual(data.health.state, { writable: true, lastError: null });
  assert.deepEqual([data.health.policyChanged, data.health.watching], [false, false]);
});

test('snapshot: fragment mode leaves the document shell to the host and starts with the title', async () => {
  const f = fake().prompt('go').end('끝');
  const html = renderSnapshot(await buildSnapshot(await indexOf([f])), WEB, { fragment: true });
  assert.ok(html.startsWith('<title>Centaur Tower</title>'));
  assert.ok(!/<!doctype|<html[\s>]|<head[\s>]|<body[\s>]|Content-Security-Policy/i.test(html));
  assert.match(html, /<style>[\s\S]*<\/style>[\s\S]*<div id="app">[\s\S]*<script>/);
});

test('snapshot: holds nothing of the human\'s memos — not their words, and not how many there are', async () => {
  const s = fake({ cwd: '/work/payments' }).prompt('고쳐줘').end('끝');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [s]);
  const state = new State(tmpDir('centaur-home-'), () => T0 + 60_000);
  const writer = new Desk({ state, clock: () => T0 + 60_000 });
  writer.memo(s.id, 'MEMO-ONE the client is difficult');
  writer.memo(s.id, 'MEMO-TWO');
  writer.memo('*', 'MEMO-FLEET');
  // Read as runSnapshot reads them: a read-only desk on the same state directory.
  const index = new Index({ roots: [root], state, desk: new Desk({ state, readOnly: true }), now: () => T0 + 600_000, isAlive: () => true });
  await index.scan();
  assert.equal(index.overview().sessions[0].memos, 2, 'the live row counts them (the glance shows the count)');
  for (const data of [await buildSnapshot(index), await buildSnapshot(index, { sessionId: s.id }), await buildSnapshot(index, { redact: false })]) {
    const text = JSON.stringify(data);
    assert.ok(!text.includes('MEMO-'), 'no memo\'s words');
    assert.deepEqual(text.match(/"memos"\s*:[^,}\]]*/g), null, 'no count of them, in a row or in a detail');
  }
});

test('snapshot: a single session can be exported on its own', async () => {
  const a = fake().prompt('첫 번째').end('끝');
  const b = fake().prompt('두 번째').end('끝');
  const data = await buildSnapshot(await indexOf([a, b]), { sessionId: b.id });
  assert.deepEqual([data.overview.sessions.map((s) => s.id), Object.keys(data.sessions)], [[b.id], [b.id]]);
});

test('snapshot: one session\'s snapshot sums the fleet\'s since over that session only, so its briefing says nothing of the sessions left out', async () => {
  const busy = fake().prompt('고쳐줘').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' })
    .tool('Bash', { command: 'git push origin feat' }, { text: 'done' }).end('끝');
  const quiet = fake().prompt('두 번째').end('끝');
  const index = await indexOf([busy, quiet]);
  const fleet = index.overview().fleetSince;
  assert.deepEqual([fleet.sessions, fleet.filesChanged, fleet.outbound.push], [1, 1, 1], 'the fixture: the busy session changed a file and pushed since its prompt');
  const one = await buildSnapshot(index, { sessionId: quiet.id });
  assert.deepEqual(one.overview.fleetSince, fleetSince(one.overview.sessions), 'the sum of the rows the snapshot carries');
  assert.deepEqual([one.overview.fleetSince.sessions, one.overview.fleetSince.filesChanged, one.overview.fleetSince.outbound.push], [0, 0, 0],
    'nothing happened in the one session: the briefing keeps its subtitle');
  assert.deepEqual((await buildSnapshot(index, { sessionId: busy.id })).overview.fleetSince, fleet, 'the busy one\'s own is the whole of it here');
  assert.deepEqual((await buildSnapshot(index)).overview.fleetSince, fleet, 'the whole fleet\'s snapshot: the whole fleet\'s since');
});

test('snapshot: the page is self-contained, cannot be broken out of, and allows only its own scripts', async () => {
  const f = fake().prompt('</script><script>alert(1)</script> <!-- 주석').end('끝');
  const html = renderSnapshot(await buildSnapshot(await indexOf([f])), WEB);
  assert.ok(!/<script[^>]+src=|<link[^>]+href="(?!data:)|url\((?!["']?data:)/.test(html), 'no external resource is referenced');
  assert.ok(!html.includes('</script><script>alert(1)'));
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 5);
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(csp, /default-src 'none'/);
  assert.ok(!csp.includes("'unsafe-inline' 'sha256") && !/script-src[^;]*unsafe-inline/.test(csp));
  for (const s of scripts) assert.ok(csp.includes(`'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`), 'every inline script is allowed by hash');
  assert.match(html, /window\.__CENTAUR_SNAPSHOT__ = /);
});

test('snapshot: every stylesheet the page links is inside it in the page\'s order, the dj theme right after styles.css, so a snapshot wears the theme the live page does', async () => {
  const html = renderSnapshot(await buildSnapshot(await indexOf([fake().prompt('첫').end('끝')])), WEB);
  const style = /<style>\n([\s\S]*?)\n<\/style>/.exec(html)[1];
  const linked = [...fs.readFileSync(path.join(WEB, 'index.html'), 'utf8').matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(linked.slice(0, 2), ['styles.css', 'dj/theme.css']);
  // Each sheet's last lines (no font in them, so inlined as they are), found in the snapshot's style in the page's order.
  const tail = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8').trimEnd().slice(-240);
  const at = linked.map((rel) => style.indexOf(tail(rel)));
  assert.ok(at.every((i) => i >= 0), `every sheet is inlined: ${JSON.stringify(Object.fromEntries(linked.map((rel, i) => [rel, at[i]])))}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in the page\'s order');
});

test('snapshot: liveness is read from the process table it is given — an export of the same tree reads the same, whatever runs on the machine', async () => {
  const { runSnapshot } = await import('../../src/snapshot/snapshot.js');
  const fs = await import('node:fs');
  // A session mid-turn with a registry entry: alive, it is busy as the entry says; gone, it was interrupted.
  const f = fake({ start: T0, cwd: '/work/shop-api' }).prompt('고쳐줘').tool('Edit', { file_path: '/work/shop-api/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).live('busy');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const read = async (isAlive) => {
    const out = path.join(tmpDir('centaur-out-'), 'snap.html');
    const log = console.log; console.log = () => {};
    try { await runSnapshot({ root: [root], home: tmpDir('centaur-home-'), out, days: 100_000, isAlive, procStartOf: () => null }); } finally { console.log = log; }
    const data = JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(fs.readFileSync(out, 'utf8'))[1]);
    return data.overview.sessions[0].status.reason;
  };
  assert.deepEqual([await read(() => true), await read(() => false)], ['busy', 'interrupted']);
});

test('snapshot: carries no autopilot plan, even from an index whose autopilot stands', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('go').end('끝')]);
  const pilot = { partitionFor: () => '0a1b2c3d', stands: () => true };
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true, pilot });
  await index.scan();
  assert.ok('plan' in index.overview(), 'the index carries one');
  const data = await buildSnapshot(index);
  assert.equal('plan' in data.overview, false, JSON.stringify(Object.keys(data.overview)));
});

test('snapshot: carries no `partition` on its rows or details, not even one that is null', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('go').end('끝'), fake().prompt('again').end('끝')]);
  for (const pilot of [{ partitionFor: () => '0a1b2c3d', stands: () => true }, { partitionFor: () => '0a1b2c3d', stands: () => false }, null]) {
    const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true, pilot });
    await index.scan();
    assert.ok(index.overview().sessions.every((s) => 'partition' in s), 'the index\'s rows carry one');
    const data = await buildSnapshot(index);
    assert.equal(data.overview.sessions.length, 2);
    assert.deepEqual(data.overview.sessions.filter((s) => 'partition' in s).map((s) => s.id), [], 'rows');
    assert.deepEqual(Object.values(data.sessions).filter((d) => 'partition' in d).map((d) => d.id), [], 'details');
    const one = await buildSnapshot(index, { sessionId: data.overview.sessions[0].id });
    assert.deepEqual([...one.overview.sessions, ...Object.values(one.sessions)].filter((s) => 'partition' in s).map((s) => s.id), [], 'one session\'s file');
  }
});

test('snapshot: with two accounts each row says its account\'s key, the same value as the autopilot\'s id of the folder, and an account is called by its folder alone — not by the name or the kind a person gave it', async () => {
  const base = tmpDir('centaur-claude-');
  const roots = ['ours-cfg', 'theirs-cfg'].map((name) => path.join(base, name));
  const [ours, theirs] = [fake().prompt('go').end('끝'), fake().prompt('again').end('끝')];
  writeTree(roots[0], [ours]);
  writeTree(roots[1], [theirs]);
  const idOf = (root) => partitionId(root, { win: process.platform === 'win32' });
  const pilot = { partitionFor: idOf, stands: () => true, partitions: () => roots.map((root) => ({ id: idOf(root), name: '회사 일', declared: 'work', confirmed: true })) };
  const make = async (o) => { const index = new Index({ roots, state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true, ...o }); await index.scan(); return index; };
  const stood = await make({ pilot });
  assert.deepEqual(stood.overview().accounts.map((a) => [a.name, a.kind]), [['회사 일', 'work'], ['회사 일', 'work']], 'the index calls them so');
  for (const index of [stood, await make({})]) {
    const data = await buildSnapshot(index);
    assert.deepEqual(Object.fromEntries(data.overview.sessions.map((s) => [s.id, [s.account, 'partition' in s]])), { [ours.id]: [idOf(roots[0]), false], [theirs.id]: [idOf(roots[1]), false] });
    assert.deepEqual(data.overview.accounts.map((a) => [a.id, a.folder, a.name, a.kind]).sort(), roots.map((root) => [idOf(root), path.basename(root), null, null]).sort());
    assert.ok(!JSON.stringify([data, await buildSnapshot(index, { sessionId: ours.id })]).includes('회사 일'), 'nor anywhere else, nor in one session\'s file');
  }
});

test('snapshot: the file holds every session\'s prompts, so it is created for its owner alone, as the state files are', { skip: process.platform === 'win32' ? 'POSIX modes' : false }, async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('배포해줘').end('끝')]);
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  const log = console.log; console.log = () => {};
  const umask = process.umask(0o022);
  try { await runSnapshot({ root: [root], home: tmpDir('centaur-home-'), out, days: 100_000 }); } finally { process.umask(umask); console.log = log; }
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
});

test('snapshot: written over a file others can read, it is its owner\'s alone before the content is in it; a mode that cannot be set fails no export, and what is no regular file keeps its mode', { skip: process.platform === 'win32' ? 'POSIX modes' : false }, async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('배포해줘').end('끝')]);
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  const older = () => { fs.writeFileSync(out, 'an older page'); fs.chmodSync(out, 0o644); };
  const run = (to) => runSnapshot({ root: [root], home: tmpDir('centaur-home-'), out: to, days: 100_000 });
  t.mock.method(console, 'log', () => {});
  older();
  const write = fs.writeFileSync;
  const asWritten = [];
  const writing = t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (String(rest[0]).includes('배포해줘')) asWritten.push(fs.statSync(out).mode & 0o777);
    return write(file, ...rest);
  });
  await run(out);
  writing.mock.restore();
  assert.deepEqual(asWritten, [0o600]);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(out, 'utf8'), /배포해줘/);

  older();
  const set = t.mock.method(fs, 'fchmodSync', () => { throw Object.assign(new Error('EPERM: operation not permitted, fchmod'), { code: 'EPERM' }); });
  await run(out);
  assert.equal(set.mock.callCount(), 1);
  assert.match(fs.readFileSync(out, 'utf8'), /배포해줘/, 'exported all the same');
  await run('/dev/null');
  assert.equal(set.mock.callCount(), 1, 'a device is not a file of ours');
});
