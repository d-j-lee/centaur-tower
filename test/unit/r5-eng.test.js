// Fifth verification round — the session model, status inference, evidence and the live index.
// Each test is a regression or a gap the fourth round's skeptic proved by running code against it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, growth, load, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { normalize } from '../../src/core/normalize.js';
import { analyzeCommand } from '../../src/core/shell.js';
import { cwdAt } from '../../src/core/session.js';
import { backgroundOpen, inferStatus, TIMING } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { coversTree, evidenceFor, inTree, otherCheckout } from '../../src/core/evidence.js';
import { excerpt, headline, isScratchPath } from '../../src/core/text.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const P = '/work/shop-api/';
const FAIL = { error: 'Exit code 1' };
const pick = (st) => [st.state, st.reason, st.basis];
const edit = (f, file = `${P}a.js`, res = {}) => f.tool('Edit', { file_path: file, old_string: 'a', new_string: 'b' }, res);
const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);

function tree(build) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  return { root, sessions, home: tmpDir('centaur-home-') };
}
const mkIndex = ({ root, home }, extra = {}) => {
  const now = extra.now ?? (() => T0 + 10 * MIN);
  const state = new State(home, now);
  return new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true, ...extra });
};
const rowOf = (index, id) => index.overview().sessions.find((r) => r.id === id);
/** Writes sessions/<pid>.json the way Claude Code does for a running session. */
function register(t, f, pid, entry) {
  const dir = path.join(t.root, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: f.id, cwd: f.cwd, startedAt: T0, kind: 'interactive', entrypoint: 'cli', ...entry }));
}

// ── F1: background work belongs to the process that launched it ────────────────────────────────
test('F1 status: background work launched before the live process started is not running', () => {
  const launched = T0;
  // registry shows a live process · when that process started · how long ago the launch was · still open?
  const rows = [
    [true, launched - HOUR, 2 * DAY, true, 'launched by the process that is alive: quiet is not finished'],
    [true, launched, 2 * DAY, true, 'the same instant is not "before"'],
    [true, launched + 1, 2 * DAY, false, 'launched by an earlier process: no notice will come'],
    [true, launched + 2 * DAY - MIN, 2 * DAY, false, 'resumed two days later'],
    [true, launched + 10 * MIN, HOUR, false, 'resumed within the hour: the launch is recent, its process is gone all the same'],
    [true, null, 2 * DAY, true, 'an entry that does not say when its process started rules nothing out'],
    [true, undefined, 2 * DAY, true, 'no start time given'],
    [true, 0, 2 * DAY, true, 'no start time recorded'],
    [false, launched + 10 * MIN, HOUR, true, 'no live process to ask: the inferred rule, as before'],
    [false, undefined, 3 * HOUR, true, 'no registry: open until the parking threshold'],
    [false, undefined, TIMING.parkMs + 1, false, 'no registry: not believed past the parking threshold'],
  ];
  for (const [alive, startedAt, ago, expected, why] of rows) assert.equal(backgroundOpen(launched, { now: launched + ago, alive, startedAt }), expected, why);
  // A launch without a clock cannot be placed before anything, and a start time that is not a time says nothing.
  assert.equal(backgroundOpen(null, { now: T0, alive: true, startedAt: T0 + HOUR }), true);
  for (const odd of [String(launched + HOUR), NaN, -5, {}, [], true]) assert.equal(backgroundOpen(launched, { now: launched + DAY, alive: true, startedAt: odd }), true, `startedAt: ${JSON.stringify(odd)}`);
});

/** Background work is launched, Claude Code is quit before it reports, and two days later the session is resumed for one more turn. */
function resumedAfterBackground(kind) {
  const f = fake({ start: T0 - 2 * DAY }).prompt('백그라운드로 돌려줘');
  if (kind === 'agent') f.agent({ type: 'general-purpose', description: '긴 테스트 실행', background: true, build: (sub) => sub.say('테스트를 돌립니다.').pending('Bash', { command: 'npm run e2e' }) });
  else f.workflow({ name: 'nightly', agents: [{ label: 'find:core', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }), done: false }] });
  f.end('띄웠습니다. 끝나면 알려드리겠습니다.');
  f.clock = T0;                                             // `claude --resume`: a new process
  return f.prompt('결과가 어땠어?').end('보고가 오지 않았습니다.');
}

for (const kind of ['agent', 'workflow']) {
  test(`F1 index: a resumed session does not read "working" for a background ${kind} an earlier process launched`, async () => {
    const f = resumedAfterBackground(kind);
    const t = tree(() => [f]);
    const resumedAt = T0 - 1000;
    const at = async (ms) => { const index = mkIndex(t, { now: () => f.clock + ms }); await index.scan(); return rowOf(index, f.id); };
    // The registry entry is the resumed process's: it started two days after the launch and has finished its turn.
    register(t, f, 4101, { startedAt: resumedAt, status: 'idle', updatedAt: f.clock, statusUpdatedAt: f.clock });
    for (const after of [10 * MIN, 6 * HOUR, 3 * DAY]) {
      const row = await at(after);
      assert.deepEqual([...pick(row.status), row.attention.map((a) => a.code).includes('review'), row.unread], ['your_turn', 'turn_done', 'observed', true, true], `+${after / HOUR}h`);
    }
    // Launched by the process that is still alive, the same quiet work is still running.
    register(t, f, 4101, { startedAt: T0 - 3 * DAY, status: 'idle', updatedAt: f.clock, statusUpdatedAt: f.clock });
    assert.deepEqual(pick((await at(10 * MIN)).status), ['working', 'background', 'inferred']);
    // Two processes on one session — the one that launched it and a later `--resume`: while the older one lives, its work does.
    register(t, f, 4101, { startedAt: resumedAt, status: 'idle', updatedAt: f.clock, statusUpdatedAt: f.clock });
    register(t, f, 4102, { startedAt: T0 - 3 * DAY, status: 'idle', updatedAt: T0 - 2 * DAY, statusUpdatedAt: T0 - 2 * DAY });
    assert.deepEqual(pick((await at(10 * MIN)).status), ['working', 'background', 'inferred']);
    const olderGone = mkIndex(t, { now: () => f.clock + 10 * MIN, isAlive: (pid) => pid !== 4102 });
    await olderGone.scan();
    assert.deepEqual(pick(rowOf(olderGone, f.id).status), ['your_turn', 'turn_done', 'observed']);
  });
}

// ── F2: a subagent speaks for the session's evidence only where it works on the session's tree ──
test('F2 evidence: which directory a subagent works in decides whether it works on the session\'s tree', () => {
  const app = '/work/app';
  const feat = '/work/app/.claude/worktrees/feat';
  // the session's first cwd · its current cwd · where the subagent works · on the session's tree?
  const rows = [
    [app, app, '/work/app', true],
    [app, app, '/work/app/', true],
    [app, app, '/work/app/packages/api', true],
    [app, app, '/work/app/./src', true],
    [app, app, '/work/other', false],
    [app, app, '/work/app2', false],
    [app, app, '/work', false],
    [app, app, '/work/app/../other', false],
    [app, app, '/tmp/review/base', false],
    // A worktree under the project is another checkout, unless the session itself is in it.
    [app, app, '/work/app/.claude/worktrees/wf_1-1', false],
    [app, app, '/work/app/.claude/worktrees/wf_1-1/src', false],
    [app, app, '/work/app/.claude/skills/review', true],
    [feat, feat, feat, true],
    [feat, feat, `${feat}/src`, true],
    [feat, feat, '/work/app/.claude/worktrees/other', false],
    [feat, feat, `${feat}/.claude/worktrees/nested`, false],
    [feat, feat, app, false],
    // The session moved: both where it started and where it is now are its tree.
    [app, feat, `${feat}/src`, true],
    [app, feat, '/work/app/src', true],
    [app, feat, '/work/app/.claude/worktrees/other/src', false],
    [app, '/work/web', '/work/web/src', true],
    [app, '/work/web', app, true],
    [app, '/work/web', '/work/api', false],
    ['C:\\Users\\me\\proj', 'C:\\Users\\me\\proj', 'c:/users/me/proj/sub', true],
    ['C:\\Users\\me\\proj', 'C:\\Users\\me\\proj', 'C:\\Users\\me\\proj\\.claude\\worktrees\\w1', false],
    ['C:\\Users\\me\\proj', 'C:\\Users\\me\\proj', 'D:\\other', false],
    // A session started in the root directory has everything below it — except the worktrees it is not in.
    ['/', '/', '/srv/app', true],
    ['/', '/', '/', true],
    ['/', '/', '/srv/app/.claude/worktrees/w1', false],
    ['/', '/', 'srv/app', false],
    // Nothing to place it by: neither yes nor no.
    [app, app, null, null],
    [app, app, '', null],
    [null, null, app, null],
  ];
  for (const [cwd, cwdNow, where, expected] of rows) assert.equal(inTree({ cwd, cwdNow }, where), expected, `session ${cwd} → ${cwdNow}, subagent in ${where}`);
});

test('F2 session: where the session was, line by line', () => {
  const f = bash(edit(fake().prompt('go')), 'npm test');
  f.cwd = '/work/shop-web';
  edit(f, '/work/shop-web/src/app.js');
  f.cwd = '/work/shop-api';
  bash(f, 'npm test').end('끝');
  const s = load(f);
  assert.deepEqual(s.cwdLog, [{ l: 0, cwd: '/work/shop-api' }, { l: 5, cwd: '/work/shop-web' }, { l: 7, cwd: '/work/shop-api' }]);
  assert.deepEqual([0, 4, 5, 6, 7, 99].map((line) => cwdAt(s, line)), ['/work/shop-api', '/work/shop-api', '/work/shop-web', '/work/shop-web', '/work/shop-api', '/work/shop-api']);
  assert.deepEqual([cwdAt(load(fake()), 0), cwdAt({ cwdLog: [{ l: 3, cwd: '/x' }] }, 2), cwdAt({}, 2)], [null, null, null], 'before the first record that says where');
});

/** The session's own work — a change, a passing check — and then a workflow whose subagents do theirs. */
const verifiedThen = (agents, cwd = '/work/shop-api') => bash(edit(fake({ cwd }).prompt('go'), `${cwd}/a.js`), 'npm test').workflow({ name: 'review', agents, done: true }).end('띄웠습니다');
const staleThen = (agents) => edit(bash(edit(fake().prompt('go')), 'npm test'), `${P}b.js`).workflow({ name: 'review', agents, done: true }).end('띄웠습니다');
async function evidenceOf(f) {
  const t = tree(() => [f]);
  const index = mkIndex(t, { now: () => f.clock + MIN });
  await index.scan();
  const d = await index.detail(f.id);
  return { row: rowOf(index, f.id), ev: d.evidenceDetail, d };
}

test('F2 index: a workflow subagent in its own worktree contributes nothing to the session\'s evidence', async () => {
  const failing = verifiedThen([{ label: 'verify', worktree: true, build: (a) => bash(a, 'npm test', FAIL) }]);
  // The measured shape (test/unit/measured.test.js): the meta names the worktree, and every record of the subagent carries it as cwd.
  const sub = failing.workflows[0].agents[0];
  const worktree = `/work/shop-api/.claude/worktrees/${failing.workflows[0].runId}-1`;
  assert.deepEqual([sub.meta.worktreePath, sub.meta.spawnedWithWorktree, [...new Set(sub.records.map((r) => r.cwd))]], [worktree, true, [worktree]]);

  let { row, ev } = await evidenceOf(failing);
  assert.deepEqual([row.evidence, ev.checks, ev.last.agentId, ev.runs.length], ['verified', { test: 'pass' }, null, 1], 'a test that fails in another checkout says nothing about this one');
  ({ row, ev } = await evidenceOf(verifiedThen([{ label: 'fix', worktree: true, build: (a) => edit(a, `${worktree}/src/a.js`) }])));
  assert.deepEqual([row.evidence, ev.editsAfter], ['verified', 0], 'an edit in another checkout changed no file of this one');
  ({ row, ev } = await evidenceOf(staleThen([{ label: 'verify', worktree: true, build: (a) => bash(a, 'npm test') }])));
  assert.deepEqual([row.evidence, ev.editsAfter, ev.last.agentId, row.attention.map((a) => a.code).includes('unverified')], ['stale', 1, null, true], 'a test that passes in another checkout did not check this one\'s edits');
  // A workflow subagent that shares the session's tree still counts, as before.
  ({ row, ev } = await evidenceOf(verifiedThen([{ label: 'verify', build: (a) => bash(a, 'npm test', FAIL) }])));
  assert.deepEqual([row.evidence, ev.last.agentId !== null], ['failing', true]);
});

test('F2 index: the meta alone is enough — a subagent that says it has its own worktree is left out wherever its records say it is', async () => {
  const f = verifiedThen([{ label: 'verify', build: (a) => edit(bash(a, 'npm test', FAIL), `${P}src/x.js`) }]);
  const t = tree(() => [f]);
  const run = path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', 'workflows', f.workflows[0].runId);
  const meta = path.join(run, `agent-${f.workflows[0].agents[0].agentId}.meta.json`);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), worktreePath: '/work/shop-api/.claude/worktrees/wf_x-1', spawnedWithWorktree: true }));
  const index = mkIndex(t, { now: () => f.clock + MIN });
  await index.scan();
  // Its failing test ran on its own checkout and says nothing here; its edit names a file of this tree by its full path, and that file changed.
  assert.equal(rowOf(index, f.id).evidence, 'stale');
  // Whatever stands in that field, the scan goes on; only a path counts as one.
  for (const odd of [5, {}, [], '', null, true]) {
    fs.writeFileSync(meta, JSON.stringify({ agentType: 'workflow-subagent', description: 'verify', worktreePath: odd }));
    const again = mkIndex(t, { now: () => f.clock + MIN });
    await assert.doesNotReject(again.scan());
    assert.equal(rowOf(again, f.id).evidence, 'failing', `worktreePath: ${JSON.stringify(odd)}`);
  }
});

test('F2 index: without such a meta, a subagent\'s work is placed record by record, by where it stood', async () => {
  /** A verified session, then an ordinary subagent that goes to `where`, fails a test there and edits a file there. */
  const delegated = (where, { cwd = '/work/shop-api', moveTo = null } = {}) => {
    const f = bash(edit(fake({ cwd }).prompt('go'), `${cwd}/a.js`), 'npm test');
    if (moveTo) f.cwd = moveTo;
    return f.agent({ type: 'general-purpose', description: '검증', build: (sub) => { sub.cwd = where; edit(bash(sub, 'npm test', FAIL), `${where}/src/x.js`).end('2 failing'); } }).end('끝');
  };
  // where the subagent works · the session · the evidence: [state, runs listed, changes after the last run]
  const BOTH = ['failing', 2, 1];      // its failing test and its edit both count
  const NEITHER = ['verified', 1, 0];  // neither does
  const rows = [
    ['/work/shop-api', {}, BOTH],
    ['/work/shop-api/packages/api', {}, BOTH],
    // Beside the session: its edit is a change, as the session's own edit of a sibling repository would be; its test says nothing here.
    ['/work/other', {}, ['stale', 1, 1]],
    ['/tmp/review/base', {}, NEITHER],
    ['/work/shop-api/.claude/worktrees/agent-1', {}, NEITHER],
    ['/work/shop-api/.claude/worktrees/feat/src', { cwd: '/work/shop-api/.claude/worktrees/feat' }, BOTH],
    ['/work/shop-api/.claude/worktrees/other', { cwd: '/work/shop-api/.claude/worktrees/feat' }, NEITHER],
    ['/work/shop-web/src', { moveTo: '/work/shop-web' }, BOTH],
    ['/work/shop-api', { moveTo: '/work/shop-web' }, BOTH],
  ];
  for (const [where, session, expected] of rows) {
    const { row, ev } = await evidenceOf(delegated(where, session));
    assert.deepEqual([row.evidence, ev.runs.length, ev.editsAfter], expected, `subagent in ${where}, session ${JSON.stringify(session)}`);
  }
  // It is the record's own directory that counts: a subagent that starts in the tree and then leaves it.
  const left = bash(edit(fake().prompt('go')), 'npm test')
    .agent({ type: 'general-purpose', description: '검증', build: (sub) => { edit(sub, `${P}src/x.js`); sub.cwd = '/work/other'; bash(sub, 'npm test', FAIL).end('failing over there'); } }).end('끝');
  const { row, ev } = await evidenceOf(left);
  assert.deepEqual([row.evidence, ev.runs.length, ev.editsAfter], ['stale', 1, 1], 'its edit here counts, its failing test over there does not');
});

test('F2 index: a subagent record that does not say where it ran — its change counts, its check does not', async () => {
  const f = bash(edit(fake().prompt('go')), 'npm test')
    .agent({ type: 'general-purpose', description: '수정', build: (sub) => bash(edit(sub, `${P}src/x.js`), 'npm test').end('고쳤고 통과') }).end('끝');
  for (const r of f.agents[0].records) delete r.cwd;
  const { row, ev } = await evidenceOf(f);
  assert.deepEqual([row.evidence, ev.runs.length, ev.editsAfter], ['stale', 1, 1]);
});

test('F2 session: whether a command ran somewhere else is kept as the command reader says it — absent means here', () => {
  const s = load(bash(bash(fake().prompt('go'), 'npm test'), 'cd /tmp/review/base && npm test'));
  assert.deepEqual(s.commands.map((c) => typeof c.elsewhere), ['boolean', 'boolean']);
  assert.deepEqual(s.commands.map((c) => c.elsewhere), ['npm test', 'cd /tmp/review/base && npm test'].map((cmd) => analyzeCommand(cmd, '/work/shop-api').elsewhere === true));
  assert.equal(s.commands[0].elsewhere, false);
  // A command too long to analyse was read by nobody: it is not "elsewhere", it is not a check at all.
  const long = load(bash(fake().prompt('go'), `npm test # ${'x'.repeat(200_001)}`));
  assert.deepEqual([long.commands[0].elsewhere, long.commands[0].category], [false, 'other']);
});

test('F2 evidence: a check that ran somewhere else is listed and decides nothing', () => {
  const model = (changes, runs) => ({
    changes: changes.map(([l, t]) => ({ l, t })), changeLines: changes.map(([l]) => l),
    commands: runs.map(([line, ts, ok, elsewhere, cmd = 'npm test']) => ({ line, ts, cmd, category: 'test', ok, masked: false, background: false, exit: ok ? 0 : 1, ms: 1, ...(elsewhere === undefined ? {} : { elsewhere }) })),
  });
  const read = (m, extra) => { const ev = evidenceFor(m, extra); return [ev.state, ev.checks, ev.passed, ev.last?.line ?? null, ev.editsAfter, ev.runs.map((r) => r.elsewhere)]; };
  // change [line, time] · run [line, time, ok, elsewhere]
  assert.deepEqual(read(model([[1, 100]], [[2, 200, true, true]])), ['none', {}, [], null, 1, [true]], 'the only check ran in another directory: no check observed');
  assert.deepEqual(read(model([[1, 100]], [[2, 200, true], [3, 300, false, true]])), ['verified', { test: 'pass' }, ['test'], 2, 0, [false, true]], 'a failure over there does not fail this tree');
  assert.deepEqual(read(model([[1, 100], [3, 300]], [[2, 200, true], [4, 400, true, true]])), ['stale', { test: 'pass' }, [], 2, 1, [false, true]], 'a pass over there did not check the edit made here');
  assert.deepEqual(read(model([[1, 100]], [[2, 200, false], [3, 300, true, true]])), ['failing', { test: 'fail' }, [], 2, 0, [false, true]]);
  assert.deepEqual(read(model([[1, 100]], [[2, 200, true, false]])), ['verified', { test: 'pass' }, ['test'], 2, 0, [false]]);
  for (const odd of [null, 0, 'true', 1, {}]) assert.equal(evidenceFor(model([[1, 100]], [[2, 200, true, odd]])).state, 'verified', `elsewhere: ${JSON.stringify(odd)} is not "true"`);
  // The same for a subagent's run.
  const sub = (ts, ok, elsewhere) => ({ ts, cmd: 'cd /tmp/review/base && npm test', category: 'test', ok, masked: false, background: false, exit: ok ? 0 : 1, ms: 5, agentId: 'a1', elsewhere });
  assert.deepEqual(read(model([[1, 100], [3, 300]], [[2, 200, true]]), { runs: [sub(400, true, true)] }), ['stale', { test: 'pass' }, [], 2, 1, [false, true]]);
  assert.deepEqual(read(model([[1, 100]], [[2, 200, true]]), { runs: [sub(400, false, true)] }), ['verified', { test: 'pass' }, ['test'], 2, 0, [false, true]]);
  assert.equal(evidenceFor(model([[1, 100]], [[2, 200, true]]), { runs: [sub(400, false, undefined)] }).state, 'failing', 'a subagent run that says nothing about it ran here');
  assert.deepEqual(Object.keys(evidenceFor(model([[1, 100]], [[2, 200, true, true]]))).sort(), ['checks', 'editsAfter', 'last', 'passed', 'restsOn', 'runs', 'state', 'unclearRun']);
});

test('F2 attention: the check named as failing is the one that decides, not one that ran elsewhere after it', () => {
  const s = load(bash(bash(edit(fake().prompt('fix it')), 'npm test', FAIL), 'cd /tmp/review/base && npm test').end('끝'));
  s.commands[1].elsewhere = true;                           // what the command reader says of the second run
  const ctx = { now: s.lastTs + MIN };
  const signals = attentionFor(s, inferStatus(s, ctx), ctx);
  assert.deepEqual(signals.filter((a) => a.code === 'failing').map((a) => a.text), ['npm test']);
});

test('F2 index: a subagent\'s check that ran somewhere else reaches the list of runs and decides nothing', async () => {
  const f = staleThen([{ label: 'review', build: (a) => bash(a, 'cd /tmp/review/base && npm test') }]);
  const t = tree(() => [f]);
  const index = mkIndex(t, { now: () => f.clock + MIN });
  await index.scan();
  // What the command reader will say of that command (it is being taught to; until then it is said here).
  for (const a of index.entries.get(f.id).agents.values()) for (const c of a.session.commands) c.elsewhere = true;
  const ev = (await index.detail(f.id)).evidenceDetail;
  assert.deepEqual([ev.state, ev.last.agentId, ev.runs.map((r) => [r.agentId !== null, r.elsewhere])], ['stale', null, [[false, false], [true, true]]]);
});

// ── F3: a project is a project wherever it lives, and wherever in it the session stands ────────
test('F3 session: a file at or below the session\'s first or current directory is a project change wherever those are', () => {
  /** The session starts in `first`, changes a file, passes its tests, moves to `now` and writes `file`. */
  const after = (first, now, file) => {
    const f = bash(edit(fake({ cwd: first }).prompt('go'), `${first}${first.includes('\\') ? '\\' : '/'}a.js`), 'npm test');
    f.cwd = now;
    return evidenceFor(load(edit(f, file))).state;
  };
  // first directory · current directory · file written · evidence afterwards
  const rows = [
    ['/tmp/proj', '/tmp/proj/packages/api', '/tmp/proj/README.md', 'stale'],
    ['/tmp/proj', '/tmp/proj/packages/api', '/tmp/proj/packages/web/src/app.js', 'stale'],
    ['/tmp/proj', '/tmp/proj/packages/api', '/tmp/proj/packages/api/src/x.js', 'stale'],
    ['/root/.claude/skills/my-skill', '/root/.claude/skills/my-skill/scripts', '/root/.claude/skills/my-skill/SKILL.md', 'stale'],
    ['/root/.claude/skills/my-skill', '/root/.claude/skills/my-skill/scripts', '/root/.claude/skills/my-skill/scripts/run.sh', 'stale'],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\proj', 'C:\\Users\\me\\AppData\\Local\\Temp\\proj\\sub', 'C:\\Users\\me\\AppData\\Local\\Temp\\proj\\b.js', 'stale'],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\proj', 'C:\\Users\\me\\AppData\\Local\\Temp\\proj\\sub', '/c/Users/me/AppData/Local/Temp/proj/b.js', 'stale'],
    ['/work/shop-api', '/tmp/build', '/tmp/build/out.js', 'stale'],
    ['/work/shop-api', '/tmp/build', '/work/shop-api/src/a.js', 'stale'],
    // Scratch next to such a project is still scratch, and so is Claude Code's own directory inside it.
    ['/tmp/proj', '/tmp/proj/packages/api', '/tmp/other/notes.md', 'verified'],
    ['/tmp/proj', '/tmp/proj/packages/api', '/tmp/proj/.claude/settings.local.json', 'verified'],
    ['/tmp/proj', '/tmp/proj/packages/api', '/tmp/proj/packages/api/.claude/plans/p.md', 'verified'],
    ['/root/.claude/skills/my-skill', '/root/.claude/skills/my-skill/scripts', '/root/.claude/plans/plan.md', 'verified'],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\proj', 'C:\\Users\\me\\AppData\\Local\\Temp\\proj\\sub', 'C:\\Users\\me\\AppData\\Local\\Temp\\other\\x.txt', 'verified'],
  ];
  for (const [first, now, file, expected] of rows) assert.equal(after(first, now, file), expected, `${first} → ${now}: ${file}`);
  // The ledger still names the file from where the session stood.
  const f = edit(fake({ cwd: '/tmp/proj' }).prompt('go'), '/tmp/proj/a.js');
  f.cwd = '/tmp/proj/packages/api';
  assert.deepEqual([...load(edit(edit(f, '/tmp/proj/README.md'), '/tmp/proj/packages/api/src/x.js')).files.keys()], ['a.js', '/tmp/proj/README.md', 'src/x.js']);
});

// ── F4: "." and ".." are resolved before a path is called scratch ──────────────────────────────
test('F4 text: dot segments are resolved before the scratch test, for both kinds of separator', () => {
  // path · scratch?
  const rows = [
    ['/tmp/../work/shop-api/a.js', false],
    ['/work/shop-api/.claude/../src/a.js', false],
    ['.claude/../src/a.js', false],
    ['/tmp/./../etc/hosts', false],
    ['/var/tmp/../../work/a.js', false],
    ['/tmp/x/../../../work/a.js', false],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\..\\..\\..\\proj\\a.js', false],
    ['C:\\Users\\me\\.claude\\..\\proj\\a.js', false],
    ['C:\\Windows\\Temp\\..\\System32\\drivers\\etc\\hosts', false],
    ['~/.claude/../notes.md', false],
    ['~/.cache/../project/a.js', false],
    ['../../tmp/x.txt', false],
    // Nobody can say what the parent of `~` or of a variable is: such a path is not placed, so it is not scratch.
    ['~/../tmp/x.txt', false],
    ['/$BUILD/../tmp/x.txt', false],
    ['$TMPDIR/../x.txt', false],
    ['/work/*/../../tmp/x.txt', false],
    // …and what resolves into a scratch place is scratch.
    ['/work/shop-api/../../tmp/x.txt', true],
    ['/tmp/./a/../b.txt', true],
    ['/tmp/x/..', true],
    ['/work/shop-api/src/../.claude/plans/p.md', true],
    ['C:\\Users\\me\\proj\\..\\AppData\\Local\\Temp\\x.txt', true],
    ['./.claude/./plans/p.md', true],
    ['../.claude/plans/p.md', true],
  ];
  for (const [p, expected] of rows) assert.equal(isScratchPath(p), expected, p);
  // A megabyte of dot segments is still one pass: the cost grows with the length, not with its square.
  for (const [unit, n] of [['a/../', 200_000], ['../', 300_000]]) {
    const cost = growth(`/tmp/${unit.repeat(n)}x`, `/tmp/${unit.repeat(n / 4)}x`, (p) => { isScratchPath(p); });
    assert.ok(cost.ok, cost.detail);
  }
});

test('F4 evidence: a path spelled through ".." is judged by where it leads', () => {
  const start = () => bash(edit(fake().prompt('go')), 'npm test');
  const after = (file) => evidenceFor(load(edit(start(), file))).state;
  for (const file of ['/tmp/../work/shop-api/a.js', '/work/shop-api/.claude/../src/a.js', '/work/shop-api/src/./../b.js', '/tmp/../work/other/a.js']) assert.equal(after(file), 'stale', file);
  for (const file of ['/work/shop-api/../../tmp/x.txt', '/work/shop-api/src/../.claude/plans/p.md', '/work/shop-api/./.claude/settings.local.json']) assert.equal(after(file), 'verified', file);
  // The shell reader asks the same question of what a command writes.
  for (const command of ['echo x > /tmp/../work/shop-api/a.js', 'echo x > /work/shop-api/.claude/../src/a.js', "sed -i 's/a/b/' /tmp/../work/other/a.js"]) {
    assert.equal(analyzeCommand(command, '/work/shop-api').mutating, true, command);
    assert.equal(evidenceFor(load(bash(start(), command, { text: '' }))).state, 'stale', command);
  }
  assert.equal(analyzeCommand('echo x > /tmp/a/../b.txt', '/work/shop-api').mutating, false);
});

// ── F5: the places that are scratch ────────────────────────────────────────────────────────────
test('F5 text: temp roots, per-user temp and cache directories are scratch; their near misses are somebody\'s files', () => {
  const scratch = [
    // what was scratch already
    '/tmp/x.txt', '/tmp/a/b/c.js', '/var/tmp/x', '/private/tmp/x', 'C:\\Users\\me\\AppData\\Local\\Temp\\x.txt', 'c:/users/me/appdata/local/temp/claude/x.txt', '/c/Users/me/AppData/Local/Temp/note.txt',
    '/home/me/.claude/plans/plan.md', '~/.claude/notes.md', '.claude/skills/x/SKILL.md', '/work/shop-api/.claude/settings.local.json', '/work/shop-api/.claude/worktrees/feat/.claude/settings.json', '~/.claude/',
    // the bare temp roots, with or without a trailing slash
    '/tmp', '/tmp/', '/var/tmp', '/var/tmp/', '/private/tmp', '/private/tmp/',
    // the macOS per-user temp directory
    '/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T/x.txt', '/var/folders/zz/abc/T/tmp.Xq1/out.log', '/var/folders/zz/abc/T', '/var/folders/zz/abc/T/', '/private/var/folders/zz/abc/T/x.txt',
    '/dev/shm/x', '/dev/shm/a/b', '/dev/shm', '/dev/shm/',
    // what lies in the user's cache directories
    '~/.cache/tool', '~/.cache/pip/http/a', '~/.cache/', '/home/me/.cache/tool/x', '/home/me/.cache/x', '/root/.cache/x', '/root/.cache/',
    '/Users/me/Library/Caches/com.app/x', '/Users/me/Library/Caches/x',
    // the Windows temp directories, and their roots
    'C:\\Windows\\Temp\\x.txt', 'c:/windows/temp/a/b', 'D:\\WINDOWS\\TEMP\\x', 'C:\\Windows\\Temp', 'C:\\Windows\\Temp\\', 'C:\\Users\\me\\AppData\\Local\\Temp',
  ];
  for (const p of scratch) assert.equal(isScratchPath(p), true, p);
  const somebodys = [
    '/tmpfoo', '/tmpfoo/x', '/tmp2/x', '/work/tmp', '/work/tmp/x.js', '/work/shop-api/tmp/x.js', 'tmp/x.js', '/var/tmpx/a', '/var/data/x', '/private/tmpx', '/private/x',
    '/var/folders', '/var/folders/', '/var/folders/x.txt', '/var/folders/zz/abc', '/var/folders/zz/abc/C/x', '/var/folders/zz/abc/Tx/y', '/var/folders/zz/T/x', '/work/var/folders/zz/abc/T/x', '/private/var/folders',
    '/dev/shmx', '/dev/sda1', '/work/dev/shm/x',
    '~/.cachex', '~/.cachex/y', '~/.cache2', '/home/u/project/.cache/x', '/home/u/project/.cache', '.cache/x', '/work/shop-api/.cache/x', '/root/project/.cache/x', '/home/.cache/x', '/rootx/.cache/y', '~user/.cache/x',
    '/Users/me/project/Library/Caches/x', '/Users/me/Library/Cachesx/y', '/Users/me/Library/Preferences/x', '/Library/Caches/x', '/home/me/Library/Caches/x',
    'C:\\Windows\\Tempx\\a', 'C:\\Windows\\System32\\x', 'C:\\work\\Windows\\Temp\\x', '/work/windows/temp/x.js', 'C:\\Users\\me\\AppData\\Local\\Temporary\\x', 'C:\\Users\\me\\AppData\\Local\\Tempx',
    // A cache directory itself, and spellings of these places that nobody listed, are not taken for scratch.
    '~/.cache', '/home/me/.cache', '/root/.cache', '/Users/me/Library/Caches', '/Users/me/.cache/x', '~/Library/Caches/x', '/c/Windows/Temp/x', '/mnt/c/Windows/Temp/x', '/cygdrive/c/Windows/Temp/x',
    // a worktree is a checkout of the project
    '/work/shop-api/.claude/worktrees/feat/src/a.js', '.claude/worktrees/w1/src/a.js', '/work/shop-api/.claudette/x',
    '/work/shop-web/src/app.js', '/home/me/notes.md', '~/notes.md', '/etc/hosts', 'src/relative.js', '',
  ];
  for (const p of somebodys) assert.equal(isScratchPath(p), false, p);
  for (const odd of [null, undefined, 5, {}, []]) assert.equal(isScratchPath(odd), false);
});

test('F5 evidence: a command that writes to such a place does not make a verified session stale', () => {
  const start = () => bash(edit(fake().prompt('go')), 'npm test');
  const after = (command) => evidenceFor(load(bash(start(), command, { text: '' }))).state;
  for (const command of ['cp a.js /tmp', 'cp a.js /var/tmp/', 'echo x > /var/folders/zz/abc/T/x.txt', 'rm -rf ~/.cache/tool', 'echo x > /dev/shm/x', 'rm -rf /home/me/.cache/pip', 'touch /Users/me/Library/Caches/x']) assert.equal(after(command), 'verified', command);
  for (const command of ['cp a.js /tmpfoo', 'echo x > /work/tmp/x', 'rm -rf .cache', 'rm -rf /home/u/project/.cache/x', 'echo x > ~/.cachex']) assert.equal(after(command), 'stale', command);
  assert.equal(evidenceFor(load(edit(start(), '/var/folders/zz/abc/T/scratch.md'))).state, 'verified');
  assert.equal(evidenceFor(load(edit(start(), '/home/u/project/.cache/x'))).state, 'stale');
});

// ── F6: a refresh that failed is tried again ───────────────────────────────────────────────────
test('F6 index: a session whose refresh failed is retried although nothing moved — at most once every 30 seconds', async () => {
  const old = fake({ cwd: '/work/old', start: T0 - 2 * DAY }).prompt('오래 쉬는 세션').end('끝');
  const other = fake({ cwd: '/work/other', start: T0 - 2 * DAY }).prompt('other').end('끝');
  const t = tree(() => [old, other]);
  // Both have been at rest for two days by their files as well, whatever the wall clock says.
  const fileOf = (f) => path.join(t.root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
  const rest = (f, ms = T0 - 2 * DAY) => fs.utimesSync(fileOf(f), new Date(ms), new Date(ms));
  rest(old);
  rest(other);
  const clock = { t: T0 };
  const index = mkIndex(t, { now: () => clock.t });
  const refreshEntry = index.refreshEntry.bind(index);
  const tries = { [old.id]: 0, [other.id]: 0 };
  let broken = true;
  // The failure comes when the transcript itself has been read — as when a subagent's transcript cannot be.
  index.refreshEntry = async (e) => { tries[e.id] += 1; await refreshEntry(e); if (broken && e.id === old.id) throw new Error('disk on fire'); };
  const errorOf = () => index.overview().sessions.find((r) => r.id === old.id)?.error ?? null;

  assert.deepEqual((await index.scan()).sort(), [old.id, other.id].sort());
  assert.deepEqual([errorOf(), index.health().errors, tries[old.id]], ['disk on fire', [{ id: old.id, message: 'disk on fire' }], 1]);
  // The cause goes away. The transcript does not change, and the session is far from hot.
  broken = false;
  clock.t += 10_000;
  assert.deepEqual([await index.scan(), errorOf(), tries[old.id]], [[], 'disk on fire', 1], 'not yet: one retry in 30 seconds');
  clock.t += 19_000;
  assert.deepEqual([await index.scan({ hotOnly: true }), tries[old.id]], [[], 1]);
  clock.t += 1000;
  assert.deepEqual([await index.scan({ hotOnly: true }), errorOf(), index.health().errors, tries[old.id]], [[old.id], null, [], 2], 'retried on a quick scan too, and the error is gone');
  assert.equal(rowOf(index, old.id).title, '오래 쉬는 세션');
  clock.t += 5 * MIN;
  assert.deepEqual([await index.scan(), tries], [[], { [old.id]: 2, [other.id]: 1 }], 'a session without an error is left alone again');

  // A failure that lasts is retried at that pace, not on every scan.
  broken = true;
  fs.appendFileSync(fileOf(old), `${JSON.stringify({ type: 'user', timestamp: new Date(T0 - DAY).toISOString(), cwd: old.cwd, message: { role: 'user', content: 'x' }, isMeta: true })}\n`);
  rest(old, T0 - DAY);
  await index.scan();
  assert.deepEqual([errorOf(), tries[old.id]], ['disk on fire', 3]);
  for (const [wait, expected] of [[1000, 3], [20_000, 3], [9000, 4], [29_000, 4], [1000, 5], [60_000, 6]]) {
    clock.t += wait;
    await index.scan({ hotOnly: wait !== 20_000 });
    assert.deepEqual([tries[old.id], errorOf()], [expected, 'disk on fire'], `+${wait} ms`);
  }
  assert.equal(tries[other.id], 1);
});

// ── F7: one entry's trouble is that entry's ────────────────────────────────────────────────────
test('F7 index: a directive without a status in the journal does not fail the scan', async () => {
  const f = fake().prompt('go').end('끝');
  const other = fake({ cwd: '/work/other' }).prompt('other').end('끝');
  const t = tree(() => [f, other]);
  const now = () => T0 + 10 * MIN;
  const state = new State(t.home, now);
  state.write(f.id, 'directives', [{ id: 'd-1', text: '상태가 없는 지시' }, { id: 'd-2', text: '숫자 상태', status: 7 }, { id: 'd-3', text: 'ok', status: 'delivered' }]);
  const index = new Index({ roots: [t.root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  assert.deepEqual((await index.scan()).sort(), [f.id, other.id].sort());
  assert.deepEqual(index.overview().sessions.map((r) => [r.id, r.error]).sort(), [[f.id, null], [other.id, null]].sort());
  // The desk drops a journal entry that lacks a string id, text or status when it loads, so only the well-formed one is listed.
  assert.deepEqual([(await index.detail(f.id)).directives.length, index.health().errors], [1, []]);
  assert.deepEqual(await index.scan(), []);
});

test('F7 index: whatever the desk hands back, the signature is a string and the scan goes on', async () => {
  const f = fake().prompt('go').end('끝');
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  const e = index.entries.get(f.id);
  const real = index.desk;
  for (const odd of [null, undefined, 5, 'x', {}, [null, 5, 'x', {}, { status: null }, { status: {} }, { status: ['p'] }]]) {
    index.desk = { listDirectives: () => odd, northStar: () => odd, approvalsFor: () => odd, pendingCount: () => 0, pendingApprovals: () => [] };
    assert.equal(typeof index.signature(e), 'string', JSON.stringify(odd));
    await assert.doesNotReject(index.scan(), JSON.stringify(odd));
  }
  index.desk = real;
});

test('F7 index: per-entry work that throws during a scan is recorded on that entry and the scan goes on', async () => {
  const good = fake({ cwd: '/work/good' }).prompt('잘 되는 세션').end('끝');
  const bad = fake({ cwd: '/work/bad' }).prompt('깨지는 세션').end('끝');
  const t = tree(() => [bad, good]);
  const index = mkIndex(t);
  const signature = index.signature.bind(index);
  let broken = true;
  index.signature = (e) => { if (broken && e.id === bad.id) throw new Error('signature on fire'); return signature(e); };
  let changed;
  await assert.doesNotReject(async () => { changed = await index.scan(); });
  assert.deepEqual(changed.sort(), [bad.id, good.id].sort(), 'the entry that failed is reported, and so is the one after it');
  assert.deepEqual([index.health().errors, rowOf(index, good.id).error, rowOf(index, bad.id).error, rowOf(index, bad.id).title], [[{ id: bad.id, message: 'signature on fire' }], null, 'signature on fire', '깨지는 세션']);
  assert.deepEqual(await index.scan(), [], 'the same failure again is no news');
  broken = false;
  assert.deepEqual(await index.scan(), [bad.id], 'recovering is');
  assert.deepEqual([index.health().errors, rowOf(index, bad.id).error], [[], null]);
  // The quick scan is guarded the same way.
  broken = true;
  await assert.doesNotReject(index.scan({ hotOnly: true }));
  assert.equal(rowOf(index, bad.id).error, 'signature on fire');
});

test('F7 index: confirming a north star that came from disk is a change the scan reports', async () => {
  const f = fake().prompt('go').end('끝');
  const t = tree(() => [f]);
  const now = () => T0 + 10 * MIN;
  const state = new State(t.home, now);
  state.write(f.id, 'northstar', { text: '결제 흐름을 고친다', updatedAt: T0 });
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [t.root], state, desk, now, isAlive: () => true });
  await index.scan();
  assert.deepEqual([desk.northStar(f.id).confirmed, await index.scan()], [false, []]);
  desk.confirmNorthStar(f.id);
  assert.deepEqual([desk.northStar(f.id).updatedAt, await index.scan()], [T0, [f.id]], 'the pin kept its time; only `confirmed` moved');
  assert.deepEqual(await index.scan(), []);
});

// ── F8: the `mode` record ──────────────────────────────────────────────────────────────────────
test('F8 session: a mode record is a known kind, and the session keeps its latest value', () => {
  assert.deepEqual(normalize({ type: 'mode', mode: 'normal', sessionId: 's' }, 4), { line: 4, kind: 'mode', ts: null, uuid: null, sidechain: false, cwd: null, branch: null, version: null, entrypoint: null, mode: 'normal' });
  assert.equal(load(fake().prompt('go').end('끝')).mode, null);
  const f = fake().prompt('go').end('끝').mode();
  assert.deepEqual(f.records.at(-1), { type: 'mode', mode: 'normal', sessionId: f.id }, 'fabricated in the measured shape');
  const s = load(f);
  assert.deepEqual([s.mode, s.drift.unknown, s.lastTs, s.last.kind], ['normal', {}, load(fake({ id: f.id }).prompt('go').end('끝')).lastTs, 'assistant']);
  assert.equal(load(f.mode('plan').mode('auto')).mode, 'auto');
  // A value that cannot be read leaves the last readable one; a megabyte is not kept.
  for (const odd of [null, 5, {}, [], '']) assert.equal(load(fake().prompt('go').mode('plan').raw({ type: 'mode', mode: odd })).mode, 'plan', JSON.stringify(odd));
  const long = load(fake().prompt('go').mode('m'.repeat(1_000_000)));
  assert.deepEqual([long.mode.length <= 200, long.drift.unknown, long.errors], [true, {}, 0]);
});

// ── F9: a span opens where markdown opens one ──────────────────────────────────────────────────
test('F9 text: a marker after "=" or inside a path opens no span', () => {
  const rows = [
    ['git log --format=*%s* done', 'git log --format=*%s* done'],
    ['ran git log --format=**%h** and --name=_x_ today', 'ran git log --format=**%h** and --name=_x_ today'],
    ['set FLAGS=*fast* and MODE=__strict mode__', 'set FLAGS=*fast* and MODE=__strict mode__'],
    ['copied src/*lib*/x.js to out:*lib*', 'copied src/*lib*/x.js to out:*lib*'],
    ['a,*b*,c and x-_y_-z', 'a,*b*,c and x-_y_-z'],
    // …and still opens at the start of the line, after a blank, an opening bracket or a quote.
    ['*em* at the start, and **bold** after a blank', 'em at the start, and bold after a blank'],
    ['_em_ at the start, and __very important__ after a blank', 'em at the start, and very important after a blank'],
    ['(**bold**) [*em*] {_em_} "*quoted*" \'_quoted_\' “**둥근 따옴표**”', '(bold) [em] {em} "quoted" \'quoted\' “둥근 따옴표”'],
    ['결과는 **통과**입니다 (_3건_ 수정)', '결과는 통과입니다 (3건 수정)'],
    ['**`npm test`** passes and *`lint`* too', 'npm test passes and lint too'],
    ['**bold with *nested* emphasis** stays readable', 'bold with nested emphasis stays readable'],
    ['- **Done**: wrote `a_b.js`', 'Done: wrote a_b.js'],
  ];
  for (const [input, expected] of rows) {
    assert.equal(excerpt(input, 400), expected, input);
    assert.equal(headline(input, 400), expected, `headline: ${input}`);
  }
});

// ── F10: names and ids are kept short where they enter the model ───────────────────────────────
test('F10 session: a tool name, a tool id, a branch, a model and a version are clipped to 200 characters', () => {
  const big = (tag) => `${tag}-${'x'.repeat(1_000_000)}`;
  const f = fake().prompt('go');
  const stamp = () => new Date(f.clock).toISOString();
  const call = (name, id) => ({ type: 'assistant', timestamp: stamp(), cwd: '/work/shop-api', gitBranch: big('branch'), version: big('version'), message: { id: 'm-1', model: big('model'), stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input: { command: 'npm test' } }] } });
  const result = (id) => ({ type: 'user', timestamp: stamp(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false }] } });
  f.raw(call(big('Tool'), big('id-1'))).raw(result(big('id-1'))).raw(call(big('Tool'), 'id-2')).raw(call('Bash', big('id-3'))).raw(result(big('id-3'))).raw(call(big('Other'), big('id-4')));
  const s = load(f);
  const calls = s.events.filter((ev) => ev.k === 'U');
  assert.deepEqual(calls.map((ev) => [ev.name.length <= 200, ev.id.length <= 200, ev.done]), [[true, true, true], [true, true, false], [true, true, true], [true, true, false]], 'a clipped id still finds its result');
  assert.deepEqual([Object.keys(s.tools).every((k) => k.length <= 200), Object.keys(s.tools).length, s.tools.Bash], [true, 3, 1]);
  assert.deepEqual([s.branch.length <= 200, s.model.length <= 200, s.version.length <= 200], [true, true, true]);
  assert.deepEqual([s.branch.startsWith('branch-x'), s.model.startsWith('model-x'), s.version.startsWith('version-x'), calls[0].name.startsWith('Tool-x')], [true, true, true, true]);
  assert.deepEqual([[...s.pending.keys()].every((k) => k.length <= 200), s.commands.map((c) => c.id.length <= 200), s.commands[0].ok], [true, [true], true]);
  const ctx = { now: s.lastTs + 10 * MIN };
  const signals = attentionFor(s, inferStatus(s, ctx), ctx);
  assert.ok(signals.length > 0 && signals.every((a) => (a.text ?? '').length <= 500), 'attention text names the tool without carrying it whole');
  assert.ok(JSON.stringify([s.events, s.tools, s.branch, s.model, s.version, signals]).length < 20_000);
  // Ordinary values are kept as they are.
  const plain = load(fake({ branch: 'feature/결제-흐름', model: 'claude-model-a[1m]', version: '2.1.332' }).prompt('go').tool('mcp__github__create_pull_request', { title: 'x' }, { text: 'ok' }));
  assert.deepEqual([plain.branch, plain.model, plain.version, Object.keys(plain.tools)], ['feature/결제-흐름', 'claude-model-a[1m]', '2.1.332', ['mcp__github__create_pull_request']]);
});

// ── Placement, refined: what a subagent CHANGED counts wherever it stood; what it CHECKED counts from the tree or above it ──
// The first rule placed both by where the subagent stood. That dropped a change to the session's own files made from
// the repository root above it, and a failing test run there — both ended in "verified", the direction this must never err in.
test('placement: a check counts from the session\'s tree or from a directory above it, never from another checkout', () => {
  const pkg = '/repo/packages/api';
  // the session's first cwd · its current cwd · where the check ran · does it say something about the session's tree?
  const rows = [
    [pkg, pkg, pkg, true],
    [pkg, pkg, `${pkg}/src`, true],
    [pkg, pkg, '/repo', true],                       // the repository root over a package
    [pkg, pkg, '/repo/', true],
    [pkg, pkg, '/', true],
    [pkg, pkg, '/repo/packages/web', false],         // a sibling
    [pkg, pkg, '/other', false],
    [pkg, pkg, '/tmp/review/base', false],
    [pkg, pkg, '/repo/.claude/worktrees/w1', false], // another checkout, although it lies under a directory above the session
    [pkg, pkg, `${pkg}/.claude/worktrees/w1`, false],
    ['/repo/.claude/worktrees/feat', '/repo/.claude/worktrees/feat', '/repo', true],
    ['C:\\repo\\packages\\api', 'C:\\repo\\packages\\api', 'c:/repo', true],
    ['C:\\repo\\packages\\api', 'C:\\repo\\packages\\api', 'D:\\repo', false],
    [pkg, pkg, null, null],
    [null, null, pkg, null],
  ];
  for (const [cwd, cwdNow, where, expected] of rows) assert.equal(coversTree({ cwd, cwdNow }, where), expected, `session ${cwd} → ${cwdNow}, check in ${where}`);
});

test('placement: only work inside a worktree the session is not in belongs to another checkout', () => {
  const app = '/work/app';
  const rows = [
    [app, app, '/work/app/.claude/worktrees/w1', true],
    [app, app, '/work/app/.claude/worktrees/w1/src', true],
    [app, app, '/elsewhere/.claude/worktrees/w9', true],
    [app, app, '/work/app', false],
    [app, app, '/work', false],
    [app, app, '/work/other', false],
    [app, app, '/work/app/.claude/skills/x', false],
    ['/work/app/.claude/worktrees/feat', '/work/app/.claude/worktrees/feat', '/work/app/.claude/worktrees/feat/src', false],
    [app, '/work/app/.claude/worktrees/feat', '/work/app/.claude/worktrees/feat', false],
    [app, app, null, false],
    [app, app, '', false],
  ];
  for (const [cwd, cwdNow, where, expected] of rows) assert.equal(otherCheckout({ cwd, cwdNow }, where), expected, `session ${cwd} → ${cwdNow}, work in ${where}`);
});

test('placement index: a subagent standing above or beside the session still changes the session\'s evidence the careful way', async () => {
  const pkg = '/repo/packages/api';
  /** A verified session in `cwd`; then a subagent standing in `where` does `work`. */
  const after = (where, work, { cwd = pkg, moveTo = null } = {}) => {
    const f = bash(edit(fake({ cwd }).prompt('go'), `${cwd}/a.js`), 'npm test');
    f.agent({ type: 'general-purpose', description: '위임', build: (sub) => { sub.cwd = where; work(sub).end('끝'); } });
    if (moveTo) f.cwd = moveTo;
    return f.end('끝');
  };
  const rows = [
    // From the repository root, a subagent rewrites one of the session's own files: the passing test no longer covers it.
    ['/repo', (sub) => edit(sub, `${pkg}/src/b.js`), {}, 'stale'],
    // From the repository root, it runs the whole suite and it fails.
    ['/repo', (sub) => bash(sub, 'npm test --workspaces', FAIL), {}, 'failing'],
    // Beside the session, in a sibling repository: its edit is a change like the session's own would be; its test decides nothing.
    ['/other', (sub) => edit(sub, '/other/src/x.js'), {}, 'stale'],
    ['/other', (sub) => bash(sub, 'npm test', FAIL), {}, 'verified'],
    // In a directory the session then leaves: the change still happened.
    ['/work/b', (sub) => edit(sub, '/work/b/x.js'), { cwd: '/work/a', moveTo: '/work/c' }, 'stale'],
    // Another checkout: neither its edits nor its tests are about this tree.
    ['/repo/.claude/worktrees/w1', (sub) => edit(bash(sub, 'npm test', FAIL), '/repo/.claude/worktrees/w1/src/x.js'), {}, 'verified'],
    // Scratch stays scratch.
    ['/tmp/review/base', (sub) => edit(bash(sub, 'npm test', FAIL), '/tmp/review/base/src/x.js'), {}, 'verified'],
  ];
  for (const [where, work, session, expected] of rows) {
    const { row } = await evidenceOf(after(where, work, session));
    assert.equal(row.evidence, expected, `subagent in ${where}, session ${JSON.stringify(session)}`);
  }
  // An unverified session is verified by a passing run from the repository root above it.
  const root = edit(fake({ cwd: pkg }).prompt('go'), `${pkg}/a.js`).agent({ type: 'general-purpose', description: '검증', build: (sub) => { sub.cwd = '/repo'; bash(sub, 'npm test --workspaces').end('통과'); } }).end('끝');
  assert.equal((await evidenceOf(root)).row.evidence, 'verified');
});

test('placement index: a subagent\'s edit of a file in the session\'s tree counts wherever the subagent stood', async () => {
  // Standing in a scratch directory or in another checkout, a subagent can still write into the session's tree by its full path.
  const from = (where) => bash(edit(fake().prompt('go')), 'npm test')
    .agent({ type: 'general-purpose', description: '수정', build: (sub) => { sub.cwd = where; edit(sub, `${P}src/x.js`).end('고침'); } }).end('끝');
  for (const where of ['/tmp/review/base', '/work/shop-api/.claude/worktrees/agent-1']) {
    const { row, ev } = await evidenceOf(from(where));
    assert.deepEqual([row.evidence, ev.editsAfter], ['stale', 1], `subagent standing in ${where}`);
  }
  // Its edit of a file over there is still not this session's change.
  const there = bash(edit(fake().prompt('go')), 'npm test')
    .agent({ type: 'general-purpose', description: '수정', build: (sub) => { sub.cwd = '/tmp/review/base'; edit(sub, '/tmp/review/base/src/x.js').end('고침'); } }).end('끝');
  const { row, ev } = await evidenceOf(there);
  assert.deepEqual([row.evidence, ev.editsAfter], ['verified', 0]);
});

test('index: a session whose transcript was continued in another project folder is read from the newer file', async () => {
  // Measured (GROUND-TRUTH §2): a session restarted in another directory keeps its id and starts a new file in that directory's project folder; the old file stays.
  const id = 'dddddddd-aaaa-4bbb-8ccc-000000000001';
  const old = fake({ id, cwd: '/work/a-old-place' }).prompt('처음 요청').end('옛 보고');
  const now = fake({ id, cwd: '/work/b-new-place', start: old.clock + HOUR }).prompt('이어서').end('새 보고');
  const t = tree(() => [old, now]);
  const file = (f) => path.join(t.root, 'projects', encodeCwd(f.cwd), `${id}.jsonl`);
  fs.utimesSync(file(old), new Date(old.clock), new Date(old.clock));
  fs.utimesSync(file(now), new Date(now.clock), new Date(now.clock));
  const index = mkIndex(t, { now: () => now.clock + MIN });
  await index.scan();
  assert.equal(rowOf(index, id).cwd, '/work/b-new-place', 'the old folder is listed first');
  await index.scan();
  assert.equal(rowOf(index, id).cwd, '/work/b-new-place', 'and it stays with that file');
});
