// Two config folders with sessions are two accounts, each with its own usage limits. The index says each account's band
// and which account a row is of; with one account nothing is added.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { accountKeyOf } from '../../src/core/partition.js';
import { redactDeep } from '../../src/core/redact.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { PilotDesk } from '../../src/store/pilotdesk.js';
import { useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import { ACCOUNTS_MAX, FOLDERS_MAX, writeGlance } from '../../src/store/glance.js';
import { glanceFileOf, runGlance } from '../../src/cli/glance.js';
import { statusRows } from '../../src/cli/statusline.js';
import { paint } from '../../src/cli/term.js';
import { glanceFileWithFaces } from '../../src/cli/tower.js';

const NOW = T0 + 10 * 60_000;
const H = 3600_000;
const keyOf = (root) => accountKeyOf(root, { win: process.platform === 'win32' });
test.before(() => useManagedSettingsDir(tmpDir('centaur-managed-')));
test.after(() => useManagedSettingsDir(null));

/** An index over config folders (name → its sessions). `limits`: [session, its status line's limits]. `mask`: an export's. */
async function over(folders, { limits = [], pilot = null, clock = () => NOW, mask = null } = {}) {
  const base = tmpDir('centaur-two-');
  const roots = Object.keys(folders).map((name) => path.join(base, name));
  Object.values(folders).forEach((sessions, i) => { fs.mkdirSync(roots[i], { recursive: true }); writeTree(roots[i], sessions); });
  const state = new State(tmpDir('centaur-home-'), clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots, state, desk, now: clock, isAlive: () => true, pilot: pilot ? pilot({ roots, state, clock }) : null, mask });
  for (const [s, rate_limits] of limits) assert.equal(writeIntake(state, s.id, intakeOf(JSON.stringify(statusLineInput(s, { rate_limits })), { at: NOW - 5000 }).record, { now: NOW - 5000 }), 'written');
  await index.scan();
  return { roots, state, desk, index };
}
const USED = { five_hour: { used_percentage: 12, resets_at: (NOW + 3 * H) / 1000 }, seven_day: { used_percentage: 20, resets_at: (NOW + 11 * H) / 1000 } };
const pair = () => ({
  mine: fake({ cwd: '/work/blog' }).prompt('글 다듬어줘').end('다듬었습니다.'),
  theirs: fake({ cwd: '/work/shop-api' }).prompt('리팩터링해줘').rateLimited('five_hour', NOW + 4 * H),
});

test('two accounts: each has its own stop and limits, the stopped one first, and `account` is the first one\'s', async () => {
  const { mine, theirs } = pair();
  const e = await over({ '.claude': [mine], '.claude-work': [theirs] }, { limits: [[mine, USED]] });
  const [a, b] = e.roots.map(keyOf);
  const o = e.index.overview();
  assert.deepEqual(o.accounts.map((x) => ({ ...x, stopped: x.stopped?.sessionId ?? null, intake: x.intake?.fiveHourPct ?? null })), [
    { id: b, folder: '.claude-work', name: null, kind: null, stopped: theirs.id, intake: null },
    { id: a, folder: '.claude', name: null, kind: null, stopped: null, intake: 12 },
  ]);
  assert.deepEqual(o.account, { stopped: o.accounts[0].stopped, intake: null }, 'not the other account\'s limits beside its stop');
  assert.deepEqual(Object.fromEntries(o.sessions.map((r) => [r.id, r.account])), { [mine.id]: a, [theirs.id]: b });
  assert.deepEqual([e.index.accounts(NOW), e.index.account(NOW)], [o.accounts, o.account]);
  let read = 0;
  const { index } = e;
  index.bandRows = () => { read += 1; return Index.prototype.bandRows.call(index); };
  index.overview();
  assert.equal(read, 1, 'one overview reads the rows\' limits once, for `accounts` and `account` together');
});

test('no accounts are said while one folder alone has sessions, or one folder is given twice', async () => {
  const { mine, theirs } = pair();
  for (const folders of [{ '.claude': [mine, theirs] }, { '.claude': [mine, theirs], '.claude-work': [] }]) {
    const o = (await over(folders)).index.overview();
    assert.ok(!('accounts' in o) && o.sessions.every((r) => !('account' in r)), Object.keys(folders).join());
    assert.equal(o.account.stopped.sessionId, theirs.id);
  }
  const e = await over({ '.claude': [mine], '.claude-work': [theirs] });
  const twice = new Index({ roots: [e.roots[0], `${e.roots[0]}${path.sep}`], state: e.state, desk: e.desk, now: () => NOW, isAlive: () => true });
  await twice.scan();
  assert.deepEqual(twice.accounts(NOW), []);
});

test('an account is called by the name a person gave it, or by the kind confirmed in this run, and only while the autopilot is on', async () => {
  const { mine, theirs } = pair();
  let on = true;
  let desk;
  const pilot = ({ roots, state, clock }) => { desk = new PilotDesk({ state, roots, clock, readOnly: true }); return { partitionFor: (root) => desk.partitionFor(root), partitions: () => desk.partitions(), stands: () => on }; };
  const e = await over({ '.claude': [mine], '.claude-work': [theirs] }, { pilot });
  const said = () => Object.fromEntries(e.index.accounts(NOW).map((x) => [x.folder, [x.name, x.kind]]));
  assert.deepEqual(said(), { '.claude': [null, null], '.claude-work': [null, null] }, 'an account nobody declared is work to the autopilot, and has no name here');
  const [a, b] = e.roots.map(keyOf);
  Object.assign(desk.parts.get(a), { declared: 'personal', confirmed: true });
  Object.assign(desk.parts.get(b), { name: '회사 일', declared: 'work', confirmed: false, fromDisk: true });
  assert.deepEqual(said(), { '.claude': [null, 'personal'], '.claude-work': ['회사 일', null] }, 'a kind read from disk and not confirmed is not said');
  on = false;
  assert.deepEqual(said(), { '.claude': [null, null], '.claude-work': [null, null] });
});

test('an index that masks what it shows masks what an account is called: its folder\'s name and the name a person gave it', async () => {
  const { mine, theirs } = pair();
  const pilot = ({ roots }) => ({ partitionFor: keyOf, stands: () => true, partitions: () => [{ id: keyOf(roots[1]), name: '회사 lee@example.com', declared: 'work', confirmed: true }] });
  const e = await over({ '.claude': [mine], 'kim@example.com': [theirs] }, { pilot, mask: (v) => redactDeep(v, { emails: true }) });
  assert.deepEqual(e.index.accounts(NOW).map((x) => [x.folder, x.name]), [['‹email›', '회사 ‹email›'], ['.claude', null]]);
});

test('glance.json carries the accounts and each session\'s, with the faces and without; an index that says none adds nothing', async () => {
  const { mine, theirs } = pair();
  const e = await over({ '.claude': [mine], '.claude-work': [theirs] }, { limits: [[mine, USED]] });
  const o = { desk: e.desk, state: e.state, now: NOW };
  const { file } = glanceFileOf({ index: e.index, ...o });
  assert.equal(file.schema, 'centaur.glance/1');
  assert.deepEqual(file.accounts, e.index.accounts(NOW));
  assert.deepEqual([file.account, file.rate], [{ stopped: file.accounts[0].stopped }, null], 'what an older reader reads is the first account\'s');
  assert.deepEqual(Object.fromEntries(file.sessions.map((s) => [s.id, s.account])), { [mine.id]: keyOf(e.roots[0]), [theirs.id]: keyOf(e.roots[1]) });
  assert.deepEqual(glanceFileWithFaces({ index: e.index, faces: () => null, ...o }).file.accounts, file.accounts);
  const older = { overview: () => ({ sessions: [], approvals: [] }), account: () => ({ stopped: null, intake: null }), stopDetailOf: () => null };
  for (const faces of [null, () => null]) assert.ok(!('accounts' in glanceFileWithFaces({ index: older, faces, ...o }).file));
});

test('glance.json always names the config folders the tower reads, with the faces and without, and `centaur glance --json` does not print them', async () => {
  const { mine, theirs } = pair();
  for (const folders of [{ '.claude': [mine], '.claude-work': [theirs] }, { '.claude-work': [theirs] }]) {
    const e = await over(folders);
    const o = { desk: e.desk, state: e.state, now: NOW };
    const { file } = glanceFileOf({ index: e.index, ...o });
    assert.deepEqual(file.folders, e.roots);
    assert.deepEqual(glanceFileWithFaces({ index: e.index, faces: () => null, ...o }).file.folders, e.roots);
    writeGlance(e.state.home, file, { now: NOW });
    let text = '';
    await runGlance({ home: e.state.home, json: true }, { out: { write: (s) => { text += s; } }, env: {}, now: () => NOW, isAlive: () => true });
    const { folders: _, ...said } = JSON.parse(JSON.stringify(file));
    assert.deepEqual(JSON.parse(text), said);
  }
});

test('a tower started for the company\'s folder only: the status line of a private session says neither the company\'s stop nor its usage; a new session of that folder says both', async () => {
  const { mine, theirs } = pair();
  const e = await over({ '.claude-work': [theirs] }, { limits: [[theirs, { five_hour: { used_percentage: 96, resets_at: (NOW + 4 * H) / 1000 } }]] });
  const { file } = glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: NOW });
  writeGlance(e.state.home, file, { now: NOW });
  const second = (root) => {
    const input = statusLineInput(mine, { transcriptPath: path.join(root, 'projects', '-work-blog', `${mine.id}.jsonl`), rate_limits: undefined });   // no limits of its own reported yet
    return paint(statusRows({ text: JSON.stringify(input), home: e.state.home, now: NOW, cols: 200, rows: 2, isAlive: () => true, write: false }).rows[1]);
  };
  const [work] = e.roots;
  assert.match(second(work), /사용 한도로 멈춤 · .*\(추정\) · 5시간 한도 · 5시간 96%/);
  const beside = second(path.join(path.dirname(work), '.claude'));
  assert.ok(beside.endsWith(' │ 한도 사용률 모름'), beside);
  assert.doesNotMatch(beside, /\(추정\)|96%/);
});

test('glance.json names each config folder by its whole path however it was typed (CLAUDE_CONFIG_DIR with `..`, a doubled separator, an end separator, a relative path), so a new session\'s transcript is known to be in it', async () => {
  const { mine, theirs } = pair();
  const e = await over({ '.claude-work': [theirs] }, { limits: [[theirs, { five_hour: { used_percentage: 96, resets_at: (NOW + 4 * H) / 1000 } }]] });
  const [work] = e.roots;
  const up = path.dirname(work);
  const typed = [`${up}${path.sep}other${path.sep}..${path.sep}.claude-work`, `${up}${path.sep}${path.sep}.claude-work`, `${work}${path.sep}`, path.relative(process.cwd(), work)];
  for (const root of typed) {
    const index = new Index({ roots: [root], state: e.state, desk: e.desk, now: () => NOW, isAlive: () => true });
    await index.scan();
    const { file } = glanceFileOf({ index, desk: e.desk, state: e.state, now: NOW });
    assert.deepEqual(file.folders, [work], root);
    writeGlance(e.state.home, file, { now: NOW });
    const input = statusLineInput(mine, { transcriptPath: path.join(work, 'projects', '-work-blog', `${mine.id}.jsonl`), rate_limits: undefined });
    assert.match(paint(statusRows({ text: JSON.stringify(input), home: e.state.home, now: NOW, cols: 200, rows: 2, isAlive: () => true, write: false }).rows[1]), /5시간 96%/, root);
  }
});

test('glance.json names the first 64 config folders at most, as its reader keeps', async () => {
  const e = await over({ '.claude': [pair().mine] });
  const roots = Array.from({ length: 65 }, (_, i) => path.join(path.dirname(e.roots[0]), `.claude-${i}`));
  const index = { roots, overview: () => ({ sessions: [], approvals: [] }), account: () => ({ stopped: null, intake: null }) };
  const { file } = glanceFileOf({ index, desk: e.desk, state: e.state, now: NOW });
  assert.equal(FOLDERS_MAX, 64);
  assert.deepEqual(file.folders, roots.slice(0, 64));
});

test('glance.json carries the first 16 accounts at most, in the index\'s order', async () => {
  const e = await over({ '.claude': [pair().mine] });
  const all = Array.from({ length: 17 }, (_, i) => ({ id: `000000${10 + i}`, folder: `.claude-${i}`, name: null, kind: null, stopped: null, intake: null }));
  const index = { overview: () => ({ sessions: [], approvals: [] }), account: () => ({ stopped: null, intake: null }), accounts: () => all };
  const { file } = glanceFileOf({ index, desk: e.desk, state: e.state, now: NOW });
  assert.equal(ACCOUNTS_MAX, 16);
  assert.deepEqual(file.accounts, all.slice(0, 16));
});
