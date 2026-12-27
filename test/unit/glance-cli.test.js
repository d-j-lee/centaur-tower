// The glance leaving the tower: the tower writes it (glanceFileOf, every tick when it changed, removed on stop), and
// `centaur glance` prints it — one file read, or the session files read once when there is no fresh glance.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { writeGlance, readGlance, glancePath, GLANCE_SCHEMA } from '../../src/store/glance.js';
import * as glanceModule from '../../src/cli/glance.js';
import { accountRate } from '../../src/core/fleet.js';
import { runTower, glanceFileWithFaces } from '../../src/cli/tower.js';
import { setLang } from '../../web/js/i18n.js';
import { faceCharacter } from '../../web/js/faces.js';
import { parseArgs, UsageError, OPTIONS } from '../../src/cli/args.js';
import { useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import { staticImports } from '../../scripts/hook-closure.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'centaur.js');
const NOW = T0 + 10 * 60_000;
const ESC = '\u001b';
const FUTURE = Math.floor((NOW + 3 * 3600_000) / 1000);

test.afterEach(() => setLang('ko'));
// The glance read here asks Claude Code's settings of a session a usage limit stopped: its managed settings come from a
// folder of this file's own, never this machine's.
test.before(() => useManagedSettingsDir(tmpDir('centaur-managed-')));
test.after(() => useManagedSettingsDir(null));

/** An index and a desk over a fabricated tree, as the tower holds them. */
async function fleet(sessions, { clock = () => NOW } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const home = tmpDir('centaur-home-');
  const state = new State(home, clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots: [root], state, desk, now: clock, isAlive: () => true });
  await index.scan();
  return { root, home, state, desk, index };
}

/** Claude Code's status-line input for a session, kept as its intake at `at`. */
function intake(state, s, at, over = {}) {
  const info = intakeOf(JSON.stringify(statusLineInput(s, over)), { at });
  assert.equal(writeIntake(state, s.id, info.record, { now: at }), 'written');
}

test('the status line loads no masking: Claude Code starts it every few seconds, and what the glance keeps of a session was masked when it was made', () => {
  const loads = staticImports(ROOT, 'src/cli/statusline.js');
  assert.ok(loads.includes('src/core/fleet.js'), 'the modules are named as this test names them');
  assert.ok(!loads.includes('src/core/redact.js'), 'src/core/redact.js is loaded');
  assert.ok(staticImports(ROOT, 'src/core/glance.js').includes('src/core/redact.js'), 'the module that makes a glance masks');
});

test('glanceFileOf: the fleet in order with the desk\'s counts, approvals by rule only, the rate limits of the freshest report', async () => {
  const working = fake({ cwd: '/work/shop-api' }).prompt('결제 고쳐줘').say('원장 반올림 규칙을 맞춥니다.').pending('Edit', { file_path: '/work/shop-api/a.js' }).live('busy');
  const pushing = fake({ cwd: '/work/mobile-app' }).prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' }).live('busy');
  const done = fake({ cwd: '/work/docs' }).prompt('문서').end('갱신했습니다.');
  const e = await fleet([working, pushing, done]);
  e.desk.requestApproval({ sessionId: pushing.id, tool: 'Bash', command: 'git push --force origin main', rule: 'force-push', timeoutSec: 120 });
  e.desk.queueDirective(working.id, '테스트부터 돌려줘');
  e.desk.memo(working.id, '메모 하나', { by: '페이지' });
  e.desk.memo(working.id, '메모 둘', { by: '페이지' });
  // Two reports of the rate limits: the later one is the one the glance carries.
  intake(e.state, working, NOW - 60_000, { rate_limits: { five_hour: { used_percentage: 10, resets_at: FUTURE }, seven_day: { used_percentage: 20, resets_at: FUTURE } } });
  intake(e.state, pushing, NOW - 5_000, { rate_limits: { five_hour: { used_percentage: 61.5, resets_at: FUTURE }, seven_day: { used_percentage: 33, resets_at: FUTURE } } });
  await e.index.scan();
  const { file, fleet: f } = glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: NOW });
  assert.deepEqual([file.schema, file.at, file.writer, file.tower], [GLANCE_SCHEMA, NOW, { pid: process.pid, kind: 'tower' }, { watching: false, gate: 'on' }]);
  assert.deepEqual(file.sessions.map((s) => s.label), ['mobile-app', 'docs', 'shop-api'], 'whoever waits for the human first, then a report, then work');
  assert.deepEqual(file.sessions.map((s) => s.badge), [1, 2, 3]);
  const [p, , w] = file.sessions;
  assert.deepEqual(p.approvals.map((a) => a.rule), ['force-push']);
  assert.deepEqual([w.queued, w.memos, p.queued, p.memos], [1, 2, 0, 0]);
  assert.deepEqual(file.fleet, { needs_you: 1, working: 1, your_turn: 1, idle: 0, approvals: 1, queued: 1 });
  assert.deepEqual([file.rate.fiveHourPct, file.rate.sevenDayPct], [61.5, 33]);
  assert.equal(w.context.exact, true, 'the status line reported the window');
  assert.equal(w.cost.live, true);
  const json = JSON.stringify(file);
  assert.ok(!json.includes('git push') && !json.includes('테스트부터') && !json.includes('메모 하나'), 'no command, no queued words, no memo text');
  // The badges stay with their sessions when the order changes.
  e.desk.decideApproval(e.desk.pendingApprovals()[0].id, 'allow');
  const again = glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: NOW + 1000, prev: f });
  assert.notEqual(again.file.sessions[0].label, 'mobile-app', 'no longer waiting for the human');
  assert.deepEqual(Object.fromEntries(again.file.sessions.map((s) => [s.label, s.badge])), { 'mobile-app': 1, docs: 2, 'shop-api': 3 });
  // A session that has ended still reported the account's limits last: they count, though its cost is no longer live.
  intake(e.state, done, NOW - 1000, { rate_limits: { five_hour: { used_percentage: 77, resets_at: FUTURE } } });
  const later = new Index({ roots: [e.root], state: e.state, desk: e.desk, now: () => NOW, isAlive: () => true });
  await later.scan();
  const ended = glanceFileOf({ index: later, desk: e.desk, state: e.state, now: NOW }).file;
  assert.equal(ended.rate.fiveHourPct, 77);
  assert.deepEqual(ended.sessions.find((s) => s.label === 'docs').cost, { usd: 0.01234, live: false });
  // The gate as the policy says.
  fs.writeFileSync(e.state.configFile(), JSON.stringify({ gate: { enabled: false } }));
  assert.equal(glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: NOW }).file.tower.gate, 'off');
});

test('glanceFileOf: a waiting approval says what its allow does as its hook filed it (grants), and null for an older hook\'s', async () => {
  const pushing = fake({ cwd: '/work/mobile-app' }).prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' }).live('busy');
  const e = await fleet([pushing]);
  for (const [rule, grants] of [['granting', true], ['braking', false], ['older', undefined]]) {
    e.desk.requestApproval({ sessionId: pushing.id, tool: 'Bash', command: 'git push --force origin main', rule, timeoutSec: 120, ...(grants === undefined ? {} : { grants }) });
  }
  const { file } = glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: NOW });
  const said = Object.fromEntries(file.sessions[0].approvals.map((a) => [a.rule, a.grants]));
  assert.deepEqual(said, { granting: true, braking: false, older: null });
  assert.ok(!JSON.stringify(file).includes('git push'), 'still no command');
});

test('glanceFileOf: the account band — a usage-limit stop is the account\'s, with the session that met it; the limits stay in rate, from the same reading', async () => {
  const resetsAt = NOW + 2 * 3600_000;
  const stopped = fake({ cwd: '/work/shop-api' }).prompt('리팩터링해줘').rateLimited('seven_day', resetsAt);
  const other = fake({ cwd: '/work/docs' }).prompt('문서').say('고치는 중입니다.').live('busy');
  const e = await fleet([stopped, other]);
  intake(e.state, other, NOW - 5_000, { rate_limits: { five_hour: { used_percentage: 40, resets_at: FUTURE } } });
  await e.index.scan();
  const { file } = glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: NOW });
  const band = e.index.account(NOW);
  assert.equal(band.stopped.sessionId, stopped.id);
  assert.deepEqual(file.account, { stopped: band.stopped }, 'the stop, as the overview carries it');
  assert.deepEqual(file.rate, band.intake, 'the limits once in the file, from the band\'s own reading');
  assert.equal(file.rate.fiveHourPct, 40);
  // Nothing stopped: the band says so.
  const calm = await fleet([other]);
  assert.deepEqual(glanceFileOf({ index: calm.index, desk: calm.desk, state: calm.state, now: NOW }).file.account, { stopped: null });
});

const { glanceFileOf, runGlance } = glanceModule;

test('glanceFileOf: each session\'s stop as its detail has it — what became of it and whether it is not reaching the session — for a watch beside the tower (D85, D46)', async () => {
  // At work: each call to the model one message (src/store/index.js batchesOf counts them).
  const working = (cwd) => fake({ cwd }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: `${cwd}/a.js` }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });
  const f = working('/work/shop-api');
  const g = working('/work/docs');
  const clock = { t: Math.max(f.clock, g.clock) + 20_000 };
  const e = await fleet([f, g], { clock: () => clock.t });
  const entry = (file, id) => file.sessions.find((x) => x.id === id);
  assert.equal(Object.hasOwn(entry(glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: clock.t }).file, f.id), 'stop'), false, 'no stop: no field');
  const { stop } = e.desk.armStop(f.id, { by: '페이지' });
  await e.index.scan();
  const said = entry(glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: clock.t }).file, f.id).stop;
  assert.deepEqual(said, { id: stop.id, status: 'armed', outcome: 'requested', unreached: false, awaiting: false, appliedVia: null, agentHits: 0, settled: 0,
    requestedAt: stop.requestedAt, appliedAt: null, endedAt: null, endedBy: null, seenAt: null, by: '페이지' });
  const { stop: detail } = await e.index.detail(f.id);
  for (const k of Object.keys(said)) assert.deepEqual(said[k], detail[k], `${k} as the detail has it`);
  // Only a session that has one carries one.
  assert.equal(Object.hasOwn(entry(glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: clock.t }).file, g.id), 'stop'), false);
  // Two more calls to the model: not reaching the session — and the tower's own glance, faces and all, says so too.
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Bash', { command: 'npm run lint' }, { text: 'ok' });
  writeTree(e.root, [f, g]); clock.t = f.clock + 1000;
  await e.index.scan();
  assert.equal(entry(glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: clock.t }).file, f.id).stop.unreached, true);
  const faced = glanceFileWithFaces({ index: e.index, desk: e.desk, state: e.state, now: clock.t, faces: () => ({ kind: 'code', character: 'daram' }) }).file;
  assert.deepEqual([entry(faced, f.id).stop?.status, entry(faced, f.id).stop?.unreached, entry(faced, f.id).face], ['armed', true, { kind: 'code', character: 'daram' }]);
  // A hook took it at a tool batch's end: the hook point, and the outcome the detail reads.
  e.desk.stopFor(f.id, { via: 'PostToolBatch' });
  await e.index.scan();
  const taken = entry(glanceFileOf({ index: e.index, desk: e.desk, state: e.state, now: clock.t }).file, f.id).stop;
  assert.deepEqual([taken.status, taken.outcome, taken.appliedVia, typeof taken.appliedAt], ['applied', 'applied', 'PostToolBatch', 'number']);
});

test('the glance\'s stop is bounded as every glance field is: known words and finite times, or nothing — written so, and read so (D44)', async () => {
  const { glanceStopOf } = await import('../../src/core/fleet.js');
  assert.equal(glanceStopOf(null), null);
  assert.equal(glanceStopOf({ id: 'st-1', status: 'teleported' }), null, 'a status not known is no stop');
  assert.equal(glanceStopOf({ status: 'armed' }), null, 'nor one with no id');
  const planted = glanceStopOf({ id: `st-${'x'.repeat(200)}`, status: 'applied', outcome: 'exploded', unreached: 'yes', awaiting: 1, appliedVia: 'PreToolUse; rm -rf /',
    agentHits: -3, settled: 'all', requestedAt: 'now', appliedAt: Infinity, endedAt: null, endedBy: '\u001b[2J', seenAt: NaN, by: `${'페이지'.repeat(60)}`, command: 'git push --force' });
  assert.deepEqual(Object.keys(planted).sort(), ['agentHits', 'appliedAt', 'appliedVia', 'awaiting', 'by', 'endedAt', 'endedBy', 'id', 'outcome', 'requestedAt', 'seenAt', 'settled', 'status', 'unreached']);
  assert.deepEqual([planted.status, planted.outcome, planted.unreached, planted.awaiting, planted.appliedVia, planted.agentHits, planted.settled, planted.requestedAt, planted.appliedAt, planted.endedBy, planted.seenAt],
    ['applied', null, false, false, null, 0, 0, null, null, null, null]);
  assert.ok(planted.id.length <= 64 && planted.by.length <= 80, 'cut');
});

test('the glance file\'s rate limits are the core\'s accountRate, said once (C6, D46): glance.js keeps no copy of it, and takes the band the overview reads', () => {
  assert.equal('rateOf' in glanceModule, false, 'no rateOf of its own');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'cli', 'glance.js'), 'utf8');
  // The limits come through Index#account (accountBand, whose `intake` is accountRate's), as the overview's do.
  assert.match(src, /index\.account\(now\)/);
  assert.doesNotMatch(src, /fiveHourPct|sevenDayPct|resetsAt/, 'no window of its own worked out here');
});

test('accountRate, as the glance file has it: the freshest report that has the limits; a window already reset, or a report too old to say, is left out', () => {
  const r = (at, five, fiveAt, seven, sevenAt) => ({ at, rate: { fiveHourPct: five, fiveHourResetsAt: fiveAt, sevenDayPct: seven, sevenDayResetsAt: sevenAt } });
  const later = NOW + 3600_000;
  assert.deepEqual(accountRate([r(NOW - 9000, 10, later, 20, later), r(NOW - 1000, 30, later, 40, later), null, { at: NOW, rate: null }], NOW),
    { fiveHourPct: 30, fiveHourResetsAt: later, sevenDayPct: 40, sevenDayResetsAt: later, at: NOW - 1000 });
  assert.deepEqual(accountRate([r(NOW - 1000, 30, NOW - 1, 40, later)], NOW), { fiveHourPct: null, fiveHourResetsAt: null, sevenDayPct: 40, sevenDayResetsAt: later, at: NOW - 1000 }, 'the five hours have reset');
  assert.deepEqual(accountRate([r(NOW - 1000, 30, null, 40, null)], NOW), { fiveHourPct: 30, fiveHourResetsAt: null, sevenDayPct: 40, sevenDayResetsAt: null, at: NOW - 1000 }, 'no reset time: kept while the report is recent');
  assert.equal(accountRate([r(NOW - 2 * 3600_000, 30, null, 40, null)], NOW), null, 'no reset time and two hours old: nothing to say');
  assert.equal(accountRate([r(NOW - 1000, 30, NOW - 5, 40, NOW - 5)], NOW), null);
  assert.equal(accountRate([], NOW), null);
  assert.equal(accountRate([{ at: NOW + 60_000, rate: { fiveHourPct: 99 } }], NOW), null, 'a report from the future proves nothing');
});

test('the demo tower writes glance.json as it starts, private, and removes it on stop', async () => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  const file = glancePath(app.state.home);
  try {
    assert.ok(fs.existsSync(file), 'the first glance is written before the tower is up');
    const g = readGlance(app.state.home);
    assert.ok(g && !g.stale, 'fresh');
    assert.deepEqual([g.file.schema, g.file.writer.pid, g.file.writer.kind], [GLANCE_SCHEMA, process.pid, 'tower']);
    assert.ok(g.file.sessions.length > 0 && g.file.sessions.length === Object.values(g.file.fleet).slice(0, 4).reduce((a, b) => a + b, 0));
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    // Each session's face (D99): read by the tower from its whole row with the page's kit, and only its two ids kept — the
    // kind, and the character the page draws for that kind (faceCharacter).
    const cast = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/cast/cast.json'), 'utf8'));
    const withFace = g.file.sessions.filter((e) => e.face);
    assert.ok(withFace.length >= g.file.sessions.length - 1, `faces for the demo's sessions: ${withFace.length}/${g.file.sessions.length}`);
    for (const e of withFace) {
      assert.deepEqual(Object.keys(e.face), ['kind', 'character'], e.label);
      assert.equal(e.face.character, faceCharacter(cast, e.face.kind), `${e.label}: ${e.face.kind}`);
    }
    assert.ok(new Set(withFace.map((e) => e.face.kind)).size >= 3, 'the demo\'s sessions are of several kinds');
  } finally { await app.stop(); }
  assert.equal(fs.existsSync(file), false);
});

test('a running tower writes a stop the human asks for into its glance, for a watch in another process to read (D85)', async () => {
  const app = await runTower({ demo: true, port: 0, quiet: true, glanceMs: 50 });
  try {
    const row = app.index.overview().sessions.find((r) => r.status.state === 'working') ?? app.index.overview().sessions[0];
    const { stop } = app.desk.armStop(row.id, { by: 'page' });
    const said = () => readGlance(app.state.home)?.file.sessions.find((e) => e.id === row.id)?.stop ?? null;
    const deadline = Date.now() + 10_000;
    while (!said() && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.deepEqual([said()?.id, said()?.status, said()?.outcome], [stop.id, 'armed', stop.agentHits > 0 ? 'agent' : 'requested'], JSON.stringify(said()));
  } finally { await app.stop(); }
});

test('a tower writes the glance only while the policy says glance.write, and leaves no glance of its own behind', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('작업').say('살펴봅니다.').pending('Read', { file_path: '/work/shop-api/a.js' }).live('busy')]);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ glance: { write: false } }));
  // The glance's ticks are counted, not timed: two whole ticks after a change of policy, the tower has read it.
  let onTick = () => {};
  const ticks = (n = 2) => new Promise((resolve) => { let left = n; onTick = () => { left -= 1; if (left <= 0) { onTick = () => {}; resolve(); } }; });
  const app = await runTower({ home, root: [root], port: 0, quiet: true, glanceMs: 20, onGlance: () => onTick() });
  const file = glancePath(home);
  try {
    await ticks();
    assert.equal(fs.existsSync(file), false, 'glance.write: false');
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ glance: { write: true } }));
    await ticks();
    assert.equal(fs.existsSync(file), true, 'written once the policy allows it');
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ glance: { write: false } }));
    await ticks();
    assert.equal(fs.existsSync(file), false, 'removed once the policy forbids it');
    fs.writeFileSync(path.join(home, 'config.json'), '{}');
    await ticks();
    assert.equal(fs.existsSync(file), true);
  } finally { await app.stop(); }
  assert.equal(fs.existsSync(file), false, 'removed on stop');
  assert.equal(fs.existsSync(path.join(home, 'tower.json')), false);
});

test('a tower whose tower.json cannot be written says in its glance that hooks do not find it: the gate off whatever the policy says, and centaur glance tells why (state.found)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('작업').say('살펴봅니다.')]);
  const home = tmpDir('centaur-home-');
  fs.mkdirSync(path.join(home, 'tower.json', 'in the way'), { recursive: true });
  const app = await runTower({ home, root: [root], port: 0, quiet: true, glanceMs: 20, heartbeatMs: 20, log: () => {} });
  t.after(() => app.stop());
  assert.deepEqual(readGlance(home).file.tower, { watching: false, gate: 'off', found: false });
  const lines = (await glance({ home, plain: true }, { now: Date.now() })).split('\n');
  assert.match(lines[0], / · 자리 비움 · 게이트 꺼짐 · /);
  assert.match(lines.slice(1, 4).join(' '), /^훅이 이 관제탑을 찾지 못합니다 · 승인 게이트가 여기서 묻지 않고.*디스크 공간.*tower\.json/);
});

test('centaur glance: a stale glance says nothing of whether hooks find the tower, which may be gone since', async () => {
  const home = homeWith(GLANCE(SESSIONS, { tower: { watching: false, gate: 'off', found: false } }));
  assert.match(await glance({ home, plain: true }), /훅이 이 관제탑을 찾지 못합니다/, 'fresh');
  assert.doesNotMatch(await glance({ home, plain: true }, { now: T0 + 60_000 }), /찾지 못합니다/, 'stale');
});

// ── centaur glance ───────────────────────────────────────────────────────────────────────────────
const SID = '66666666-aaaa-4bbb-8ccc-000000000006';
const entry = (o = {}) => ({
  id: SID, label: 'shop-api', title: null, state: 'working', basis: 'observed', reason: 'busy', since: T0 - 60_000, signal: null,
  intent: '원장 반올림 규칙을 맞춥니다', tool: { name: 'Edit', since: T0 - 4000 }, evidence: 'stale', editsAfter: 2,
  context: { pct: 41, window: 200_000, exact: false }, agents: { running: 0, failed: 0 }, jobs: { running: 0, unknown: 0 }, approvals: [],
  queued: 0, memos: 0, cost: { usd: null, live: false }, mode: null, unread: false, score: 0, rank: 1, badge: 1, ...o,
});
const SESSIONS = [
  entry({ id: '77777777-aaaa-4bbb-8ccc-000000000007', label: 'mobile-app', state: 'needs_you', reason: 'approval', since: T0 - 18_000, signal: { code: 'approval', level: 3 }, intent: null, tool: null, evidence: 'na',
    approvals: [{ rule: 'force-push', since: T0 - 18_000, deadline: T0 + 100_000 }], badge: 2 }),
  entry(),
  entry({ id: '88888888-aaaa-4bbb-8ccc-000000000008', label: 'docs', state: 'idle', reason: 'done', since: T0 - 3 * 3600_000, intent: null, tool: null, evidence: 'na', badge: 3 }),
  entry({ id: '99999999-aaaa-4bbb-8ccc-000000000009', label: 'infra', state: 'idle', reason: 'done', since: T0 - 5 * 3600_000, intent: null, tool: null, evidence: 'na', badge: 4 }),
];
const GLANCE = (sessions = SESSIONS, over = {}) => ({
  schema: GLANCE_SCHEMA, at: T0, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' },
  fleet: { needs_you: 1, working: 1, your_turn: 0, idle: 2, approvals: 1, queued: 0 }, rate: null, sessions, ...over,
});
const homeWith = (file = GLANCE()) => { const home = tmpDir('centaur-home-'); writeGlance(home, file, { now: T0 }); return home; };

/** `centaur glance` printed into a string, at `now`, in Korean unless `lang` says otherwise. */
async function glance(opts, { now = T0 + 1000, env = {}, tty = false } = {}) {
  let out = '';
  await runGlance(opts, { out: { write: (s) => { out += s; }, isTTY: tty, columns: 120 }, env: { CENTAUR_LANG: 'ko', ...env }, now: () => now });
  return out;
}

test('centaur glance: the tower\'s glance, one line a session, idle sessions folded unless --all', async () => {
  const home = homeWith();
  const text = await glance({ home, plain: true });
  const lines = text.trimEnd().split('\n');
  assert.match(lines[0], /^관제탑 · ⚑ 1 · ● 1 · ○ 2 · 승인 1 · 지켜보는 중 · 게이트 켜짐 · \d\d:\d\d:\d\d 기준$/);
  assert.deepEqual(lines.slice(1), [
    // The account's band, under the header: no status line reported the limits (rate null), so their use is not known.
    '한도 사용률 모름',
    '⚑ mobile-app · 나를 기다림 19초 · ⚑ 관제탑 승인 대기 · force-push · 1:39 · 컨텍스트 41%',
    '● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit 5초 · 수정 후 미검증 · 이후 수정 2건 · 컨텍스트 41%',
    '쉬는 세션 2개 (모두 보려면 --all)',
  ]);
  const all = (await glance({ home, plain: true, all: true })).trimEnd().split('\n');
  assert.equal(all.length, 6);
  assert.match(all[4], /^○ docs · 쉬는 중 3시간/);
  assert.ok(!text.includes(ESC), 'plain: no colour, no link');
  setLang('en');
  const en = (await glance({ home, plain: true }, { env: { CENTAUR_LANG: 'en' } })).trimEnd().split('\n');
  assert.match(en[0], /^Tower · ⚑ 1 · ● 1 · ○ 2 · 1 approval\(s\) · watching · gate on · as of \d\d:\d\d:\d\d$/i);
  assert.equal(en.at(-1), '2 idle session(s) (--all shows them)');
});

test('centaur glance: the account band under the header — a usage-limit stop with the limit it met, then each limit with when it resets (accountWords, D64)', async () => {
  const { accountWords } = await import('../../web/js/words.js');
  const { paint: painted } = await import('../../src/cli/term.js');
  const now = T0 + 1000;
  const rate = { fiveHourPct: 80, fiveHourResetsAt: T0 + 2 * 3600_000, sevenDayPct: 12, sevenDayResetsAt: T0 + 3 * 86_400_000, at: T0 };
  const stopped = { type: 'five_hour', resetsAt: T0 + 3600_000, sessionId: SID, observedAt: T0 - 60_000 };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const home = homeWith(GLANCE(SESSIONS, { rate, account: { stopped } }));
    const lines = (await glance({ home, plain: true }, { now, env: { CENTAUR_LANG: lang } })).trimEnd().split('\n');
    // The glance speaks for the account, not for one session: the stop in the signal's words, without (추정).
    assert.equal(lines[1], painted(accountWords({ stopped, intake: rate }, now)), `${lang}: ${lines.join('\n')}`);
    // A time is "11:00", or "12/1 00:00" where it falls on another day than now's in this time zone (clockAt).
    assert.match(lines[1], lang === 'ko' ? /^사용 한도로 멈춤 · (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d에 풀림 · 5시간 한도 · 5시간 80% (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d 초기화 · 7일 12% .+ 초기화$/
      : /^Stopped by a usage limit .* · 5h 80% resets (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d · 7d 12% resets .+$/, lines[1]);
    assert.doesNotMatch(lines[1], /추정|est\./);
    // A stop whose time has passed, and limits whose windows reset: not said, and their use is then unknown.
    const later = T0 + 4 * 86_400_000;
    const old = homeWith({ ...GLANCE(SESSIONS, { rate, account: { stopped } }), at: later - 1000 });
    const back = (await glance({ home: old, plain: true }, { now: later, env: { CENTAUR_LANG: lang } })).trimEnd().split('\n');
    assert.equal(back[1], lang === 'ko' ? '한도 사용률 모름' : 'Limit use unknown', back.join('\n'));
  }
  setLang('ko');
});

test('centaur glance --json prints the glance file as it was read', async () => {
  const home = homeWith();
  const got = JSON.parse(await glance({ home, json: true }));
  assert.deepEqual(got, GLANCE());
});

test('centaur glance: a session links to its page in the deck when a tower runs, with no token in the link; plain has none', async () => {
  const home = homeWith();
  new State(home, () => T0).writeTower({ pid: process.pid, port: 7373, host: '127.0.0.1', watchingAt: T0 }, T0);
  const text = await glance({ home, color: true });
  // One link a session, on its name.
  assert.ok(text.includes(`${ESC}]8;;http://127.0.0.1:7373/#/s/${SID}${ESC}\\shop-api${ESC}]8;;${ESC}\\`), JSON.stringify(text.slice(0, 400)));
  assert.equal(text.split(`${ESC}]8;;http`).length - 1, 2, 'one link for each of the two sessions shown');
  assert.ok(text.includes(`${ESC}[`), 'colour');
  assert.match(text.replace(/\u001b\[[\d;]*m/g, ''), /덱에서 열기: http:\/\/127\.0\.0\.1:7373\/\n/);
  assert.ok(!/ticket|token/i.test(text));
  const plain = await glance({ home, plain: true });
  assert.ok(!plain.includes(ESC) && plain.includes('덱에서 열기: http://127.0.0.1:7373/'));
  // Not a terminal and not asked for colour: text only.
  assert.ok(!(await glance({ home })).includes(ESC));
  assert.ok((await glance({ home }, { tty: true })).includes(`${ESC}]8;;`));
  assert.ok(!(await glance({ home }, { tty: true, env: { NO_COLOR: '1' } })).includes(ESC));
});

test('centaur glance: the header says when the glance was last confirmed, and since when it has not changed', async () => {
  const hms = (ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };
  const home = tmpDir('centaur-home-');
  assert.equal(writeGlance(home, GLANCE(), { now: T0 }), 'written');
  // A quiet fleet: the tower says the same every tick, so the file is only touched and its `at` stays.
  assert.equal(writeGlance(home, GLANCE(SESSIONS, { at: T0 + 50_000 }), { now: T0 + 50_000 }), 'touched');
  const head = (await glance({ home, plain: true }, { now: T0 + 51_000 })).split('\n')[0];
  assert.ok(head.endsWith(` · ${hms(T0 + 50_000)} 기준 · ${hms(T0)}부터 그대로`), head);
  setLang('en');
  const en = (await glance({ home, plain: true }, { now: T0 + 51_000, env: { CENTAUR_LANG: 'en' } })).split('\n')[0];
  assert.ok(en.endsWith(` · as of ${hms(T0 + 50_000)} · unchanged since ${hms(T0)}`), en);
  setLang('ko');
  // Just written: one time.
  const fresh = tmpDir('centaur-home-');
  writeGlance(fresh, GLANCE(), { now: T0 });
  const one = (await glance({ home: fresh, plain: true }, { now: T0 + 1000 })).split('\n')[0];
  assert.ok(one.endsWith(` · ${hms(T0)} 기준`), one);
});

test('centaur glance: a stale glance says how old it is; what a transcript put in it is shown, never run', async () => {
  const home = homeWith(GLANCE([entry({ label: `evil${ESC}]2;owned${ESC}\\`, intent: `go${ESC}[2J now` })]));
  const text = await glance({ home, plain: true }, { now: T0 + 20_000 });
  assert.match(text, /관제탑의 한눈이 20초 전 것입니다 — 관제탑이 멈췄을 수 있습니다/);
  assert.ok(!text.includes(ESC));
  assert.ok(text.includes('evil⟨U+001B⟩]2;owned⟨U+001B⟩\\'), text);
  const colored = await glance({ home, color: true }, { now: T0 + 20_000 });
  assert.ok(!colored.includes(`${ESC}]2;`) && !colored.includes(`${ESC}[2J`));
});

test('centaur glance with no fresh glance reads the session files once and says so', async () => {
  const root = tmpDir('centaur-claude-');
  const s = fake({ cwd: '/work/web-console' }).prompt('대시보드').say('차트를 그립니다.').pending('Read', { file_path: '/work/web-console/a.js' });
  writeTree(root, [s, fake({ cwd: '/work/docs' }).prompt('문서').end('갱신했습니다.')]);
  const home = tmpDir('centaur-home-');
  const now = Date.now();
  const text = await glance({ home, root: [root], plain: true, all: true }, { now });
  const lines = text.trimEnd().split('\n');
  assert.match(lines[0], /^관제탑 · .* · 관제탑 꺼짐 · 게이트 꺼짐 · \d\d:\d\d:\d\d 기준$/);
  assert.equal(lines[1], '관제탑이 떠 있지 않아 세션 파일을 직접 읽었습니다');
  assert.ok(lines.some((l) => l.includes('web-console')) && lines.some((l) => l.includes('docs')), text);
  assert.equal(fs.existsSync(glancePath(home)), false, 'reading writes no glance');
  // Read here, not written by a tower: the writer is this command ('local') and no tower speaks in it.
  const json = JSON.parse(await glance({ home, root: [root], json: true }, { now }));
  assert.deepEqual([json.schema, json.writer.kind, json.tower], [GLANCE_SCHEMA, 'local', null]);
  // A tower that runs with glance.write: false.
  const state = new State(home, () => now);
  state.writeTower({ pid: process.pid, port: 7373, host: '127.0.0.1', watchingAt: 0 }, now);
  fs.writeFileSync(state.configFile(), JSON.stringify({ glance: { write: false } }));
  const noWrite = await glance({ home, root: [root], plain: true }, { now });
  assert.match(noWrite, /관제탑이 한눈 파일을 쓰지 않아 \(glance\.write: false\) 세션 파일을 직접 읽었습니다/);
  assert.match(noWrite.split('\n')[0], / · 관제탑 켜짐 · 게이트 켜짐 · \d\d:\d\d:\d\d 기준$/, 'the header knows the tower and its gate apart from the file');
  const towerJson = JSON.parse(await glance({ home, root: [root], json: true }, { now }));
  assert.deepEqual([towerJson.writer.kind, towerJson.writer.pid, towerJson.tower], ['local', process.pid, null], 'the file still says only what it is');
  fs.writeFileSync(state.configFile(), '{}');
  assert.match(await glance({ home, root: [root], plain: true }, { now }), /관제탑의 한눈 파일이 없어 세션 파일을 직접 읽었습니다/);
  // Nothing at all.
  const empty = await glance({ home: tmpDir('centaur-home-'), root: [tmpDir('centaur-claude-')], plain: true }, { now });
  assert.match(empty, /보이는 세션이 없습니다/);
});

test('centaur glance with no glance file judges an intake by the clock as it reads it: one the status line writes while the command runs speaks for its session', async () => {
  // A busy live session on a 1M window (165k tokens: 83 % of the 200k window the transcript alone suggests). The command
  // takes its clock as it starts; the session's status line writes its intake 200 ms later, while the command loads its
  // modules and scans. The injected clock moves on as a real one does, 250 ms each time it is read.
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake({ cwd: '/work/shop-api', context: 165_000 }).prompt('테스트를 돌려줘').say('돌립니다.').pending('Bash', { command: 'npm test' }).live('busy', { pid: process.pid });
  writeTree(root, [f]);
  const start = Date.parse(f.records.at(-1).timestamp) + 5000;
  intake(new State(home), f, start + 200, { window: 1_000_000, usedPct: 16.5, usd: 2.5, rate_limits: { five_hour: { used_percentage: 44, resets_at: FUTURE } } });
  const moving = () => { let t = start - 250; return () => (t += 250); };
  let text = '';
  await runGlance({ home, root: [root], plain: true, all: true }, { out: { write: (s) => { text += s; }, columns: 160 }, env: { CENTAUR_LANG: 'ko' }, now: moving() });
  const line = text.split('\n').find((l) => l.includes('shop-api')) ?? '';
  assert.ok(line.includes('컨텍스트 17%') && line.includes('$2.50 (실시간)') && !line.includes('83%'), line);
  assert.match(line, /Bash 5초/, 'what it prints is measured from the time the command started');
  let json = '';
  await runGlance({ home, root: [root], json: true }, { out: { write: (s) => { json += s; } }, env: {}, now: moving() });
  const file = JSON.parse(json);
  assert.deepEqual([file.sessions[0].context, file.sessions[0].cost, file.rate?.fiveHourPct], [{ pct: 17, window: 1_000_000, exact: true }, { usd: 2.5, live: true }, 44], 'and the account\'s limits it reported');
});

test('centaur glance runs from the command line and exits 0', () => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('작업').end('끝')]);
  const r = spawnSync(process.execPath, [BIN, 'glance', '--plain', '--home', home, '--root', root], { encoding: 'utf8', env: { ...process.env, CENTAUR_LANG: 'en' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Tower · /);
  for (const args of [['help'], ['glance', '--help'], ['statusline', '-h']]) {
    const help = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
    assert.equal(help.status, 0, args.join(' '));
    assert.match(help.stdout, /centaur glance \[options\]/);
    assert.match(help.stdout, /centaur statusline \[options\]/);
  }
  assert.equal(spawnSync(process.execPath, [BIN, 'glance', '--setup'], { encoding: 'utf8' }).status, 2, 'an option of another command');
});

test('centaur glance into a pipe whose reader went away (`centaur glance | head -1`) ends quietly, as text and as --json', { timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-claude-');
  for (const args of [['--plain'], ['--json']]) {
    const child = spawn(process.execPath, [BIN, 'glance', ...args, '--home', tmpDir('centaur-home-'), '--root', root], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.destroy();
    let err = '';
    child.stderr.on('data', (b) => { err += b; });
    const code = await new Promise((resolve) => { child.on('close', resolve); });
    assert.deepEqual({ code, err }, { code: 0, err: '' }, args[0]);
  }
});

test('the options of glance and statusline', () => {
  assert.deepEqual(parseArgs(['--all', '--json', '--plain', '--color', '--root', 'a', '--root', 'b', '--home', 'h', '--days', '7', '--lang', 'en'], OPTIONS.glance),
    { _: [], all: true, json: true, plain: true, color: true, root: ['a', 'b'], home: 'h', days: '7', lang: 'en' });
  assert.deepEqual(parseArgs(['--rows', '2', '--then', 'my-line --x', '--home', 'h', '--setup'], OPTIONS.statusline), { _: [], rows: '2', then: 'my-line --x', home: 'h', setup: true });
  assert.deepEqual(parseArgs(['--face', '--rows', '1'], OPTIONS.statusline), { _: [], face: true, rows: '1' });
  assert.deepEqual(parseArgs(['--no-face'], OPTIONS.statusline), { _: [], face: false });
  assert.throws(() => parseArgs(['--rows', '1.5'], OPTIONS.statusline), UsageError);
  assert.throws(() => parseArgs(['--days', 'x'], OPTIONS.glance), UsageError);
  assert.throws(() => parseArgs(['--port', '1'], OPTIONS.glance), UsageError);
});

test('the glance and snapshot skills: front matter as check.js reads it, and the commands they run are real', () => {
  for (const [name, args] of [['glance', ['--plain', '--all']], ['snapshot', ['--out', 'x.html', '--redact-emails']]]) {
    const text = fs.readFileSync(path.join(ROOT, 'skills', name, 'SKILL.md'), 'utf8');
    assert.match(text, /^---\n[\s\S]*?\bname:\s*\S+[\s\S]*?\bdescription:\s*\S+[\s\S]*?\n---\n/);
    const head = text.slice(4, text.indexOf('\n---\n'));
    assert.match(head, new RegExp(`^name: ${name}$`, 'm'));
    assert.match(head, /^argument-hint: "\[[^\]]+\]"$/m);
    assert.ok(text.includes(`centaur ${name}`) && text.includes(`node "\${CLAUDE_PLUGIN_ROOT}/bin/centaur.js" ${name}`), name);
    for (const a of args.filter((x) => x.startsWith('--'))) assert.ok(text.includes(a), `${name} names ${a}`);
    assert.doesNotThrow(() => parseArgs(args, OPTIONS[name]), name);
  }
  const snapshot = fs.readFileSync(path.join(ROOT, 'skills', 'snapshot', 'SKILL.md'), 'utf8');
  assert.match(snapshot, /never add `--no-redact`/);
  assert.match(snapshot, /Do not publish it/);
  assert.match(fs.readFileSync(path.join(ROOT, 'skills', 'glance', 'SKILL.md'), 'utf8'), /Add nothing before or after it/);
});

test('centaur glance read here asks Claude Code\'s settings whether a session continues by itself after a usage limit: those of the config folder it was found under — its CLAUDE_CONFIG_DIR\'s, or the --root\'s — nothing else (D64, D87)', async () => {
  const limited = fake({ cwd: '/work/shop-api' }).prompt('결제 고쳐줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  limited.rateLimited('five_hour', limited.clock + 2 * 3600_000);
  // A HOME of the test's own whose config folder holds the session, and a user settings file there when one is named.
  const configOf = (value) => {
    const home = tmpDir('centaur-userhome-');
    const root = path.join(home, '.claude');
    fs.mkdirSync(root, { recursive: true });
    if (value !== undefined) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: value }));
    writeTree(root, [limited]);
    return { root, env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: root } };
  };
  const signalOf = async (env, opts = {}) => {
    let json = '';
    await runGlance({ home: tmpDir('centaur-home-'), json: true, all: true, ...opts }, { out: { write: (s) => { json += s; } }, env, now: () => limited.clock + 60_000, isAlive: () => false });
    return JSON.parse(json).sessions.find((x) => x.id === limited.id)?.signal ?? null;
  };
  // No settings file names it: on, as Claude Code's default.
  const bare = configOf();
  assert.equal((await signalOf(bare.env))?.auto, true);
  // The user's settings turn it off.
  const off = configOf(false);
  assert.equal(Object.hasOwn((await signalOf(off.env)) ?? {}, 'auto'), false);
  // Read under another account's config root (--root): that root's user settings, the folder Claude Code ran it with —
  // not this process's.
  const on = configOf(true);
  assert.equal((await signalOf(off.env, { root: [on.root] }))?.auto, true, 'the --root\'s settings turn it on');
  assert.equal(Object.hasOwn((await signalOf(on.env, { root: [off.root] })) ?? {}, 'auto'), false, 'the --root\'s settings turn it off');
});
