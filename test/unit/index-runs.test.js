// A hot look (the 1 s tick, D68) leaves a workflow run that is settled: its run record was read on an earlier look and no
// launch of it is still open. Claude Code writes the record only when the run ends (GROUND-TRUTH §1), and a resumed run
// is launched again under the same run id (the resumeFromRunId row), so its open launch keeps it unsettled. The full look
// every tenth tick reads every run as before, so a file written into a settled run shows up to 10 s late. Counted by the
// file-system calls that name a run's files, never by milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;
const SYNC = ['readdirSync', 'lstatSync', 'statSync', 'openSync', 'existsSync', 'readFileSync'];
const ASYNC = ['open', 'stat', 'lstat', 'readdir', 'readFile'];

/** Every path the file system is asked about while it is watched (sync calls and fs.promises, which Tail reads with). */
function watchFs(t) {
  const asked = [];
  // whole: a stat asked as a bigint, which a Tail asks again only where a file's id does not fit a double.
  const note = (name, p, o) => asked.push({ name, p: String(p instanceof URL ? p.pathname : p).replace(/\\/g, '/'), whole: o?.bigint === true });
  for (const name of SYNC) {
    const real = fs[name];
    t.mock.method(fs, name, function watched(p, ...rest) { note(name, p, rest[0]); return real.call(this, p, ...rest); });
  }
  for (const name of ASYNC) {
    const real = fs.promises[name];
    t.mock.method(fs.promises, name, function watched(p, ...rest) { note(`promises.${name}`, p, rest[0]); return real.call(this, p, ...rest); });
  }
  return {
    /** How many calls named one of the run's files or its folder. */
    naming: (runId) => asked.filter(({ p }) => p.includes(`/${runId}`)).length,
    /**
     * How many calls named the run's files or folder, leaving out a stat asked as a bigint: a Tail asks a file's stat
     * again, whole, where its id does not fit a double (src/store/tail.js wholeId), and on Windows that depends on the id
     * each file happened to get, not on the runs. Every other call counts, so a look repeated more often still shows.
     */
    counted: (runId) => asked.filter(({ p, whole }) => !whole && p.includes(`/${runId}`)).length,
    reset: () => { asked.length = 0; },
  };
}

const agentsOf = (label) => [{ label, build: (a) => a.tool('Read', { file_path: `/work/shop-api/${label}.js` }, { text: 'x' }) }];

/** A session at work with `closed` workflow runs its records closed (launches closed too) and one run still open. */
function sessionWith(closed) {
  const f = fake().prompt('워크플로를 돌려줘');
  for (let i = 0; i < closed; i += 1) f.workflow({ name: `closed${i}`, agents: agentsOf(`c${i}`), record: 'completed', done: true });
  f.workflow({ name: 'open', agents: agentsOf('o') });
  const runs = f.workflows.map((w) => w.runId);
  return { f, closedRuns: runs.slice(0, closed), openRun: runs.at(-1) };
}

async function indexOf(f) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const clock = () => f.clock + MIN;                    // a minute after its last record: hot
  const state = new State(tmpDir('centaur-home-'), clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  const runDir = (runId) => path.join(root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', 'workflows', runId);
  return { index, entry: index.entries.get(f.id), runDir };
}

test('a hot look leaves a workflow run its record closed; the full look reads it', async (t) => {
  const { f, closedRuns, openRun } = sessionWith(3);
  const { index, entry } = await indexOf(f);
  assert.equal(entry.runs.recorded().size, 3);
  const fsCalls = watchFs(t);
  await index.scan({ hotOnly: true });
  assert.deepEqual(closedRuns.map(fsCalls.naming), [0, 0, 0], 'a closed run was looked at on a hot look');
  assert.ok(fsCalls.naming(openRun) > 0, 'the open run was not looked at');
  fsCalls.reset();
  await index.scan();
  for (const run of closedRuns) assert.ok(fsCalls.naming(run) > 0, `the full look left ${run}`);
});

test('a resumed run is looked at on every hot look, its record notwithstanding', async (t) => {
  const { f, closedRuns } = sessionWith(2);
  // Resumed: launched again under the same run id, and not yet ended — its record from the first launch is still there.
  f.workflow({ resume: closedRuns[0], name: 'closed0', agents: agentsOf('r') });
  const { index, entry } = await indexOf(f);
  assert.ok(entry.runs.recorded().has(closedRuns[0]));
  const fsCalls = watchFs(t);
  await index.scan({ hotOnly: true });
  assert.ok(fsCalls.naming(closedRuns[0]) > 0, 'the resumed run was left');
  assert.equal(fsCalls.naming(closedRuns[1]), 0);
});

test('a file written late into a closed run is read by the next full look, into an open run by the next hot look', async () => {
  const { f, closedRuns, openRun } = sessionWith(2);
  const { index, entry, runDir } = await indexOf(f);
  const late = (runId, agentId) => fs.writeFileSync(path.join(runDir(runId), `agent-${agentId}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: f.id, timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: 'late' } })}\n`);
  late(closedRuns[1], 'alatez');
  late(openRun, 'alateo');
  await index.scan({ hotOnly: true });
  assert.equal(entry.agents.has('alatez'), false, 'read on a hot look');
  assert.equal(entry.agents.has('alateo'), true, 'the open run\'s new agent waits for the full look');
  await index.scan();
  assert.equal(entry.agents.has('alatez'), true, 'not read on the full look');
});

test('what a hot look does with workflow runs does not grow with the runs that are over', async (t) => {
  const calls = async (closed) => {
    const { f, closedRuns, openRun } = sessionWith(closed);
    const { index } = await indexOf(f);
    const fsCalls = watchFs(t);
    await index.scan({ hotOnly: true });
    const closedCalls = closedRuns.reduce((sum, run) => sum + fsCalls.naming(run), 0);
    const n = [...closedRuns, openRun].reduce((sum, run) => sum + fsCalls.counted(run), 0);
    t.mock.restoreAll();
    return { closedCalls, n };
  };
  const ten = await calls(10);
  const forty = await calls(40);
  assert.deepEqual([ten.closedCalls, forty.closedCalls], [0, 0], 'a run that is over was looked at');
  assert.ok(ten.n > 0);
  assert.equal(forty.n, ten.n, `${forty.n} calls with 40 runs over against ${ten.n} with 10`);
});
