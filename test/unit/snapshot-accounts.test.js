// A snapshot of several accounts: the whole fleet's carries every account's band; one session's file carries that
// session's account alone, and says nothing of the other config folder — searched for in the whole file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd, statusLineInput } from '../../src/demo/fabricate.js';
import { accountKeyOf } from '../../src/core/partition.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const NOW = T0 + 10 * 60_000;
const H = 3600_000;

/** Two config folders with a project of one name in both. */
async function two() {
  const base = tmpDir('centaur-snap-');
  const roots = [path.join(base, 'ours-cfg'), path.join(base, 'theirs-cfg')];
  const ours = fake({ cwd: '/work/shop-api' }).prompt('우리 일').end('끝');
  const mate = fake({ cwd: '/work/shop-api' }).prompt('우리 다른 일').rateLimited('five_hour', NOW + 2 * H);
  const theirs = fake({ cwd: '/work/shop-api' }).prompt('저쪽 일').rateLimited('five_hour', NOW + H);
  writeTree(roots[0], [ours, mate]); writeTree(roots[1], [theirs]);
  const state = new State(tmpDir('centaur-home-'), () => NOW);
  const index = new Index({ roots, state, desk: new Desk({ state, clock: () => NOW }), now: () => NOW, isAlive: () => true });
  const said = (s, five) => writeIntake(state, s.id, intakeOf(JSON.stringify(statusLineInput(s, { rate_limits: { five_hour: { used_percentage: five, resets_at: (NOW + 3 * H) / 1000 } } })), { at: NOW - 5000 }).record, { now: NOW - 5000 });
  assert.deepEqual([said(ours, 12), said(theirs, 91)], ['written', 'written']);
  await index.scan();
  const [a, b] = roots.map((root) => accountKeyOf(root, { win: process.platform === 'win32' }));
  return { index, roots, ours, mate, theirs, a, b };
}

test('snapshot: the whole fleet\'s carries every account\'s band, by its folder, and each row\'s account', async () => {
  const { index, ours, mate, theirs, a, b } = await two();
  const { overview, sessions } = await buildSnapshot(index);
  assert.deepEqual(overview.accounts.map((x) => [x.id, x.folder, x.name, x.kind, x.stopped?.sessionId, x.intake?.fiveHourPct]), [[b, 'theirs-cfg', null, null, theirs.id, 91], [a, 'ours-cfg', null, null, mate.id, 12]]);
  assert.deepEqual(Object.fromEntries(overview.sessions.map((s) => [s.id, s.account])), { [ours.id]: a, [mate.id]: a, [theirs.id]: b });
  assert.deepEqual(Object.values(sessions).filter((d) => 'account' in d), [], 'the page reads the account on the rows');
});

test('snapshot: one session\'s file says nothing of another account — not its folder, its stop, its limits or its sessions, anywhere in the file', async () => {
  const { index, roots, ours, mate, theirs, a, b } = await two();
  index.entries.get(theirs.id).error = `EACCES: ${roots[1]}/projects`;
  const data = await buildSnapshot(index, { sessionId: ours.id });
  assert.deepEqual([data.overview.account.stopped?.sessionId, data.overview.account.intake?.fiveHourPct], [mate.id, 12], 'its own account\'s stop and limits');
  assert.ok(!('accounts' in data.overview));
  assert.deepEqual(data.overview.sessions.map((s) => [s.id, 'account' in s]), [[ours.id, false]]);
  assert.deepEqual(data.health.roots.map((r) => r.root), [roots[0]], 'the one folder its session is in');
  assert.deepEqual(data.health.errors, []);
  const html = renderSnapshot(data, WEB);
  for (const word of ['theirs-cfg', theirs.id, b, a, '저쪽 일']) assert.ok(!html.includes(word), `"${word}" is in the file`);
  assert.ok(html.includes('ours-cfg'), 'its own folder is there to be found: the search finds what is written');
  // The other way round: the session of the account that comes first.
  const other = await buildSnapshot(index, { sessionId: theirs.id });
  assert.deepEqual([other.overview.account.stopped?.sessionId, other.overview.account.intake?.fiveHourPct, other.health.roots.map((r) => r.root), other.health.errors.map((e) => e.id)], [theirs.id, 91, [roots[1]], [theirs.id]]);
  assert.ok(!renderSnapshot(other, WEB).includes('ours-cfg'));
});

test('snapshot: with one account a session\'s file holds what the fleet\'s does of the account and the folder', async () => {
  const root = path.join(tmpDir('centaur-snap-'), 'ours-cfg');
  const [one, limited] = [fake().prompt('하나').end('끝'), fake().prompt('둘').rateLimited('five_hour', NOW + H)];
  writeTree(root, [one, limited]);
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => NOW, isAlive: () => true });
  await index.scan();
  const [fleet, single] = [await buildSnapshot(index), await buildSnapshot(index, { sessionId: one.id })];
  assert.deepEqual([single.overview.account, single.health.roots], [fleet.overview.account, fleet.health.roots]);
  assert.equal(single.overview.account.stopped.sessionId, limited.id);
  assert.ok(![fleet, single].some((d) => 'accounts' in d.overview || d.overview.sessions.some((s) => 'account' in s)));
});

test('snapshot: a session read from the archive has its own account\'s band, not that of the only account on the board', async () => {
  const base = tmpDir('centaur-snap-');
  const roots = [path.join(base, 'ours-cfg'), path.join(base, 'theirs-cfg')];
  const [old, theirs] = [fake().prompt('예전 일').end('끝'), fake().prompt('저쪽 일').rateLimited('five_hour', NOW + H)];
  writeTree(roots[0], [old]); writeTree(roots[1], [theirs]);
  const file = path.join(roots[0], 'projects', encodeCwd(old.cwd), `${old.id}.jsonl`);
  const longAgo = (NOW - 40 * 24 * H) / 1000;
  fs.utimesSync(file, longAgo, longAgo);
  const index = new Index({ roots, state: new State(tmpDir('centaur-home-')), now: () => NOW, isAlive: () => false });
  await index.scan();
  assert.deepEqual([index.overview().sessions.map((s) => s.id), index.overview().account.stopped?.sessionId], [[theirs.id], theirs.id]);
  const data = await buildSnapshot(index, { sessionId: old.id });
  assert.deepEqual([data.overview.sessions.map((s) => [s.id, 'account' in s]), 'accounts' in data.overview], [[[old.id, false]], false]);
  assert.deepEqual([data.overview.account, data.health.roots.map((r) => r.root)], [{ stopped: null, intake: null }, [roots[0]]]);
  const html = renderSnapshot(data, WEB);
  for (const word of ['theirs-cfg', theirs.id]) assert.ok(!html.includes(word), `"${word}" is in the file`);
});

test('snapshot: what one session\'s file still tells of another account\'s sessions is how many, and the names of the record kinds the tower does not know', async () => {
  const base = tmpDir('centaur-snap-');
  const roots = [path.join(base, 'ours-cfg'), path.join(base, 'theirs-cfg')];
  const [ours, theirs, old, failed] = [fake().prompt('우리 일').end('끝'), fake().prompt('저쪽 일').raw({ type: 'their-new-kind' }).end('끝'), fake().prompt('예전 일').raw({ type: 'their-old-kind' }).end('끝'), fake().prompt('못 읽은 일').end('끝')];
  writeTree(roots[0], [ours]); writeTree(roots[1], [theirs, old, failed]);
  const fileOf = (s) => path.join(roots[1], 'projects', encodeCwd(s.cwd), `${s.id}.jsonl`);
  fs.appendFileSync(fileOf(theirs), '{not json\n');
  const longAgo = (NOW - 40 * 24 * H) / 1000;
  fs.utimesSync(fileOf(old), longAgo, longAgo);
  const home = tmpDir('centaur-home-');
  const indexOf = async (folders) => { const index = new Index({ roots: folders, state: new State(home), now: () => NOW, isAlive: () => true }); await index.scan(); return index; };
  const both = await indexOf(roots);
  const entry = (s) => both.entries.get(s.id);
  entry(failed).error = 'EACCES'; entry(theirs).session.errors = 2; entry(theirs).hook.count = 1;
  // The same session's file, without the other folder and with it: what differs is what the other account put there.
  const [alone, beside] = [await buildSnapshot(await indexOf([roots[0]]), { sessionId: ours.id }), await buildSnapshot(both, { sessionId: ours.id })];
  const told = (part) => Object.fromEntries(Object.keys({ ...alone[part], ...beside[part] }).filter((k) => JSON.stringify(alone[part][k]) !== JSON.stringify(beside[part][k])).map((k) => [k, [alone[part][k], beside[part][k]]]));
  assert.deepEqual(told('overview'), { archived: [0, 1], errors: [0, 1] });
  assert.deepEqual(told('health'), { sessions: [1, 3], archived: [0, 1], hooked: [0, 1], badLines: [0, 1], recordErrors: [0, 2], drift: [{}, { 'their-new-kind': 1 }] });
  assert.equal(entry(old).session.lines, 0, 'an archived session is counted, not read');
  const html = renderSnapshot(beside, WEB);
  assert.deepEqual(['their-new-kind', 'their-old-kind', 'theirs-cfg', theirs.id, old.id, failed.id].filter((word) => html.includes(word)), ['their-new-kind']);
});
