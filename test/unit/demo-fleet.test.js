// The demo's fleet is one a person could have (src/demo/scenarios.js): what its sessions say of each other can be true.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { buildDemo, writeDemo } from '../../src/demo/scenarios.js';
import { liteOf } from '../../src/core/flow.js';
import { isScratchPath } from '../../src/core/text.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { runTower } from '../../src/cli/tower.js';
import { afterWords } from '../../web/js/ledger.js';
import { wakeLabel } from '../../web/js/words.js';
import { t } from '../../web/js/i18n.js';

const NOW = Date.parse('2026-12-23T09:00:00.000Z');
/** The checkout a path is in: a worktree under .claude/worktrees is one of its own, else /work/<name>. */
const checkoutOf = (p) => /^\/work\/[^/]+\/\.claude\/worktrees\/[^/]+/.exec(p)?.[0] ?? /^\/work\/[^/]+/.exec(p)?.[0] ?? null;
/** From a session's first record to its last, or to now while its process runs. */
function spanOf(s) {
  const at = s.records.map((r) => Date.parse(r.timestamp)).filter(Number.isFinite);
  return [Math.min(...at), s.registry ? NOW : Math.max(...at)];
}
const name = (s) => `${s.name} (${s.cwd}, ${s.branch})`;

test('no two sessions of the demo that overlap in time share a checkout on two branches', () => {
  const { sessions } = buildDemo(NOW);
  const clash = [];
  for (const [i, a] of sessions.entries()) {
    for (const b of sessions.slice(i + 1)) {
      const [[aFrom, aTo], [bFrom, bTo]] = [spanOf(a), spanOf(b)];
      if (checkoutOf(a.cwd) === checkoutOf(b.cwd) && a.branch !== b.branch && aFrom <= bTo && bFrom <= aTo) clash.push(`${name(a)} with ${name(b)}`);
    }
  }
  assert.deepEqual(clash, []);
});

test('every file a session of the demo reads or writes is in the checkout it stands in, or a scratch file', () => {
  const { sessions } = buildDemo(NOW);
  const stray = [];
  let seen = 0;
  for (const s of sessions) {
    const calls = s.records.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : [])).filter((b) => b.type === 'tool_use');
    for (const { input } of calls) {
      for (const p of [input?.file_path, input?.path]) {
        if (typeof p !== 'string' || !p.startsWith('/')) continue;
        seen += 1;
        if (checkoutOf(p) !== checkoutOf(s.cwd) && !isScratchPath(p)) stray.push(`${name(s)}: ${p}`);
      }
    }
  }
  assert.ok(seen > 40, `${seen} paths looked at`);
  assert.deepEqual(stray, []);
});

const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
/** The demo written into as many config folders as there are names, and read by one index. */
async function demoIndex(names) {
  const dir = tmpDir('centaur-demo-fleet-');
  const roots = names.map((n) => path.join(dir, n));
  const state = new State(path.join(dir, 'home'), () => NOW);
  const desk = new Desk({ state, clock: () => NOW });
  const demo = writeDemo(roots.length === 1 ? roots[0] : roots, desk, state, NOW);
  const index = new Index({ roots, state, desk, now: () => NOW, isAlive: () => true, procStartOf: () => null });
  await index.scan();
  return { roots, demo, index };
}
const callsOf = (records) => records.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : [])).filter((b) => b.type === 'tool_use');

test('the demo shows a decided approval, a delivered directive, a subagent that changed files and a hand-back', async () => {
  const { demo, index } = await demoIndex(['claude']);
  const d = await index.detail(DEMO(8));
  const rows = liteOf(d).decisions;
  // The approval: decided while its call waited, tied to the call by its id, and the call ended.
  const allowed = rows.find((r) => r.kind === 'approval');
  assert.deepEqual([allowed.outcome, allowed.came.what, allowed.came.basis], ['allow', 'ended', 'observed']);
  const [a] = d.approvalsDecided;
  const records = demo.sessions[7].records;
  const result = records.find((r) => r.type === 'user' && r.message.content?.[0]?.content === 'DROP TABLE');
  const use = records.find((r) => r.message?.content?.[0]?.id === result.message.content[0].tool_use_id);
  assert.ok(Date.parse(use.timestamp) <= a.requestedAt && a.requestedAt < a.decidedAt && a.decidedAt < Date.parse(result.timestamp));
  // The directive: one file of the session's own and a passing test came after it, in that turn.
  const told = rows.find((r) => r.kind === 'directive');
  assert.deepEqual([told.outcome, told.after], ['delivered', { files: 1, checks: [{ cat: 'test', outcome: 'pass' }] }]);
  assert.equal(afterWords(told.after), '그 뒤 파일 1개 변경 · 테스트 통과');
  const [item] = d.directives;
  assert.deepEqual([item.id, item.status, item.via, item.queuedAt < item.deliveredAt], [told.id, 'delivered', 'Stop', true], 'the desk holds it too, as it was handed over');
  // The subagent's two files are listed and counted with the session's own.
  assert.deepEqual(d.filesByAgents.map((f) => f.path).sort(), ['migrations/021_events_index.sql', 'queries/weekly.sql']);
  assert.deepEqual([d.counts.files, d.counts.filesAtLeast], [3, false]);
  assert.deepEqual(d.story.turns.map((x) => [x.human, x.wake]), [[true, null], [true, null], [false, 'peer']]);
});

test('every hand-back of the demo comes from a background agent of its own session, by a call in that agent\'s record, and the turn it opened says so; a workflow\'s subagent ends with its structured answer', async () => {
  const { demo, index } = await demoIndex(['claude']);
  const seen = [];
  for (const s of demo.sessions) {
    const from = s.records.filter((r) => r.origin?.kind === 'peer');
    if (!from.length) continue;
    const d = await index.detail(s.id);
    // Only an agent the session sent to the background ends with that call (GROUND-TRUTH §2).
    const sent = new Set(callsOf(s.records).filter((b) => b.name === 'Agent' && b.input.run_in_background === true).map((b) => b.id));
    const subagents = s.agents.filter((a) => sent.has(a.meta.toolUseId));
    for (const { origin, timestamp } of from) {
      assert.equal(origin.handback, true, s.id);
      const sender = subagents.find((a) => a.agentId === origin.senderTaskId);
      assert.ok(sender && d.agents.some((a) => a.agentId === sender.agentId && a.status === 'completed'), `${s.id}: ${origin.senderTaskId}`);
      // The call the message names is the subagent's own that handed the result over, before the message came.
      assert.deepEqual(callsOf(sender.records).filter((b) => b.id === origin.handbackToolUseId).map((b) => b.name), ['SubagentHandback'], s.id);
      assert.ok(Date.parse(sender.records.at(-1).timestamp) <= Date.parse(timestamp), s.id);
    }
    assert.deepEqual(d.story.turns.filter((x) => x.wake === 'peer').map(wakeLabel), from.map(() => t('turn.wake.peer.handback')));
    seen.push(s.id);
  }
  assert.deepEqual(seen, [DEMO(8), DEMO(10)]);
  // A run's subagent that finished ends with StructuredOutput, whichever run it is of, and nothing comes after it.
  for (const s of demo.sessions) for (const w of s.workflows) for (const a of w.agents) {
    const done = w.journal.some((x) => x.type === 'result' && x.agentId === a.agentId);
    const names = callsOf(a.records).map((b) => b.name);
    assert.deepEqual([names.includes('SubagentHandback'), names.at(-1) === 'StructuredOutput'], [false, done], `${s.id} ${a.meta.description}`);
  }
});

test('two accounts only when asked: the first is the demo everyone sees, file for file, and the second shares no process and no session with it', async () => {
  const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
  const one = await demoIndex(['claude']);
  const two = await demoIndex(['claude', 'claude-work']);
  assert.deepEqual(files(two.roots[0]), files(one.roots[0]));
  assert.equal(one.demo.work, undefined);
  assert.deepEqual(two.demo.sessions.map((s) => s.id), Array.from({ length: 10 }, (_, i) => DEMO(i + 1)));
  assert.deepEqual(two.demo.work.map((s) => [s.id, s.cwd]), [[DEMO(12), '/work/billing'], [DEMO(13), '/work/support-desk']]);
  const [a, b] = two.roots.map((r) => fs.readdirSync(path.join(r, 'sessions')));
  assert.deepEqual([b.length, a.filter((x) => b.includes(x))], [2, []]);
  assert.deepEqual([one, two].map((x) => (x.index.overview().accounts ?? []).length), [0, 2]);
  const stopped = two.index.overview().sessions.filter((r) => r.rateLimit);
  assert.deepEqual(stopped.map((r) => [r.id, r.status.state, r.status.reason]).sort(), [[DEMO(12), 'your_turn', 'rate_limited'], [DEMO(13), 'your_turn', 'rate_limited']]);
});

test('runTower: two config folders in the demo only for demoAccounts 2', async () => {
  for (const [demoAccounts, folders, rows] of [[undefined, 1, 10], [1, 1, 10], [2, 2, 12], [3, 1, 10]]) {
    const app = await runTower({ demo: true, port: 0, quiet: true, demoAccounts });
    try { assert.deepEqual([app.index.roots.length, app.index.overview().sessions.length], [folders, rows]); } finally { await app.stop(); }
  }
});
