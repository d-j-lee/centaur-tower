// SCALE-8: a hot tick reads again only the subagents that may still write — those not done, and those of a workflow run
// still open, which can start more — and leaves the finished ones to the full look every tenth tick, as a cold session's
// subagents are left (agentsMoved). Counted by the reads each subagent's transcript gets, never by milliseconds.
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
const progress = (f, t) => `${JSON.stringify({ type: 'progress', timestamp: new Date(t).toISOString(), sessionId: f.id })}\n`;

/** A session at work with a subagent done, one still running, a closed workflow run's and an open run's (done) subagents. */
function fleetOfAgents() {
  const f = fake().prompt('여러 일을 맡겨줘')
    .agent({ type: 'general-purpose', description: 'done', build: (a) => a.tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('끝') })
    .workflow({ name: 'closed', agents: [{ label: 'c1', build: (a) => a.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }) }], record: 'completed', done: true })
    .workflow({ name: 'open', agents: [{ label: 'o1', build: (a) => a.tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' }) }] })
    .agent({ type: 'general-purpose', description: 'running', running: true, build: (a) => a.tool('Bash', { command: 'npm run build' }, { text: 'ok' }) });
  return f;
}

test('a hot tick reads the subagents still at work and those of an open run; the full tick reads every one', async () => {
  const f = fleetOfAgents();
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const clock = () => f.clock + MIN;
  const state = new State(tmpDir('centaur-home-'), clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  const e = index.entries.get(f.id);
  const names = new Map([...e.agents.values()].map((a) => [a.agentId, a.meta?.description]));
  assert.deepEqual([...names.values()].sort(), ['c1', 'done', 'o1', 'running']);
  const reads = new Map();
  for (const a of e.agents.values()) {
    const read = a.tail.readNew.bind(a.tail);
    a.tail.readNew = (...args) => { reads.set(names.get(a.agentId), (reads.get(names.get(a.agentId)) ?? 0) + 1); return read(...args); };
  }
  const main = path.join(root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
  // A finished subagent that writes once more is read by the next full look.
  const done = [...e.agents.values()].find((a) => a.meta?.description === 'done');
  const rev = done.session.rev;
  fs.appendFileSync(done.file, progress(f, f.clock));
  for (let i = 1; i <= 9; i += 1) {
    fs.appendFileSync(main, progress(f, f.clock));
    await index.tick();
  }
  assert.deepEqual(Object.fromEntries([...reads].sort()), { o1: 9, running: 9 }, 'nine hot ticks: the running subagent and the open run\'s');
  assert.equal(done.session.rev, rev, 'not read yet');
  fs.appendFileSync(main, progress(f, f.clock));
  await index.tick();
  assert.deepEqual(Object.fromEntries([...reads].sort()), { c1: 1, done: 1, o1: 10, running: 10 }, 'the tenth tick looks at every one');
  assert.equal(done.session.rev, rev + 1, 'and reads what the finished one wrote');
});
