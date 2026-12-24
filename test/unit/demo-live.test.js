// The live demo answers the person who tries it: its one approval request ends as a real session's would once the person
// decides — a denied push did not run and an allowed one did, and either way the turn is over —, and the session that
// moves takes a directive, or a stop, at a shell command, as the page says it will. Everything runs through the desk itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { writeDemo, startPulse, startGate, DEMO_TAKE_MS } from '../../src/demo/scenarios.js';
import { encodeCwd } from '../../src/demo/fabricate.js';
import { decisionsOf } from '../../src/core/flow.js';
import { stopOutput } from '../../src/hooks/hook.js';

const PUSH = 'git push --force-with-lease origin release/2.4';
/** Waits on what the demo does, never on a fixed time; the demo's own timers hold no process open, this one does. */
async function until(fn, what) {
  for (const end = Date.now() + 10_000; Date.now() < end;) { const got = fn(); if (got) return got; await new Promise((r) => { setTimeout(r, 10); }); }
  return assert.fail(`never came: ${what}`);
}
async function live() {
  const root = tmpDir('centaur-demo-root-');
  const state = new State(tmpDir('centaur-demo-home-'));
  const at = { skew: 0 };
  const now = () => Date.now() + at.skew;
  const desk = new Desk({ state, clock: now });
  const demo = writeDemo(root, desk, state);
  const read = (s) => fs.readFileSync(path.join(root, 'projects', encodeCwd(s.cwd), `${s.id}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true, procStartOf: () => null });
  const row = async (s) => { await index.scan(); return { row: index.overview().sessions.find((r) => r.id === s.id), detail: await index.detail(s.id) }; };
  return { root, state, desk, demo, read, row, at };
}

for (const [decision, note] of [['deny', '릴리스 가지는 두세요'], ['allow', '']]) {
  test(`the demo's force push, ${decision === 'deny' ? 'denied, did not run' : 'allowed, ran'}: the call has its result and the session's turn is over`, async () => {
    const e = await live();
    const session = e.demo.gated;
    const before = (await e.row(session)).row;
    assert.deepEqual([before.status.state, before.status.reason], ['needs_you', 'approval'], 'the request waits for the person');
    const stop = startGate({ root: e.root, desk: e.desk, session, asked: e.demo.asked, stepMs: 5 });
    try {
      e.desk.decideApproval(e.demo.asked, decision, note);
      const records = await until(() => { const r = e.read(session); return r.at(-1).message?.stop_reason === 'end_turn' && r; }, 'the end of the turn');
      const use = records.findLast((r) => r.type === 'assistant' && r.message.content[0].type === 'tool_use');
      assert.equal(use.message.content[0].input.command, PUSH);
      const result = records.find((r) => r.type === 'user' && r.message.content?.[0]?.tool_use_id === use.message.content[0].id);
      assert.equal(result.message.content[0].is_error, decision === 'deny');
      if (decision === 'deny') {
        assert.equal(result.toolDenialKind, 'permission-rule', 'a hook\'s denial, as Claude Code records it');
        assert.ok(result.message.content[0].content.includes(note), 'with what the person wrote');
      }
      const { row, detail } = await e.row(session);
      assert.deepEqual([row.status.state, row.status.reason], ['your_turn', 'turn_done']);
      assert.ok(!JSON.stringify(row.activity ?? null).includes(PUSH), 'the push is not shown as running');
      // The ledger ties the decision to its call by the call's id: an allowed one ended, and of a denied one there is nothing to say.
      const said = decisionsOf({ intents: detail.intents, story: detail.story, directives: detail.directives, approvalsDecided: detail.approvalsDecided, commands: detail.commands }).find((r) => r.kind === 'approval');
      assert.deepEqual([said.outcome, said.came ? [said.came.what, said.came.basis] : null], decision === 'deny' ? ['deny', null] : ['allow', ['ended', 'observed']]);
    } finally { stop(); }
  });
}

test('the demo\'s moving session takes a waiting directive at its next shell command, once the person had time to see it wait', async () => {
  const e = await live();
  const session = e.demo.pulse;
  assert.ok(DEMO_TAKE_MS >= 5_000, 'long enough to be read, edited or cancelled');
  const d = e.desk.queueDirective(session.id, '범례의 색 대비를 먼저 봐줘');
  assert.deepEqual(session.mail(DEMO_TAKE_MS), [], 'just left: it waits');
  assert.equal(e.desk.getDirective(session.id, d.id).status, 'pending');
  const took = session.mail;
  session.mail = () => took(0);
  const stop = startPulse(e.root, session, 5);
  try {
    const records = await until(() => { const r = e.read(session); return r.some((x) => x.type === 'attachment' && JSON.stringify(x).includes(d.id)) && r; }, 'the directive in the transcript');
    const at = records.findIndex((r) => r.type === 'attachment' && JSON.stringify(r).includes(d.id));
    assert.deepEqual([records[at].attachment.type, records[at].attachment.hookEvent], ['hook_additional_context', 'PreToolUse']);
    assert.ok(records[at].attachment.content[0].includes(`[centaur:directive:${d.id}]\n범례의 색 대비를 먼저 봐줘`));
    assert.equal(records.slice(0, at).findLast((r) => r.type === 'assistant').message.content[0].name, 'Bash', 'with a shell command, as the page says');
  } finally { stop(); }
  await e.row(session);
  assert.equal(e.desk.getDirective(session.id, d.id).status, 'delivered', 'the tower saw it reach the session');
});

/** What followed the last shell command in the moving session's transcript: that call's result, and any words of the model's after it. */
const afterLastCall = (records) => {
  const at = records.findLastIndex((r) => r.type === 'assistant' && r.message.content[0].type === 'tool_use');
  return { result: records.slice(at).find((r) => r.type === 'user'), said: records.slice(at + 1).filter((r) => r.type === 'assistant').length };
};

for (const first of ['stop', 'directive']) {
  test(`the demo's moving session stops when it is asked to, at its next shell command, and rests; a directive left ${first === 'stop' ? 'after' : 'before'} the stop is not handed to the turn that stops`, async () => {
    const e = await live();
    const session = e.demo.pulse;
    const leave = () => e.desk.queueDirective(session.id, '범례의 색 대비를 먼저 봐줘');
    let d = first === 'directive' ? leave() : null;
    await e.row(session);
    e.desk.armStop(session.id, { by: '페이지' });
    d ??= leave();
    const took = session.mail; session.mail = () => took(0);   // the directive has waited long enough to be taken
    const stop = startPulse(e.root, session, 5);
    try {
      await until(() => e.desk.stopState(session.id) === 'applied', 'the stop taken');
      const n = e.read(session).length;
      await new Promise((r) => { setTimeout(r, 100); });
      assert.equal(e.read(session).length, n, 'nothing moves after it');
    } finally { stop(); }
    const { result, said } = afterLastCall(e.read(session));
    assert.deepEqual([result.message.content[0].is_error, said], [true, 0], 'the call did not run and the model was not asked again');
    assert.equal(e.desk.getDirective(session.id, d.id).status, 'pending');
    await e.row(session);
    e.at.skew += 30_000;                                   // a rest is believed once it has lasted a while
    const { row, detail } = await e.row(session);
    assert.deepEqual([row.status.state, detail.stop.outcome], ['your_turn', 'stopped'], 'the page says the turn stopped');
  });
}

test('the demo\'s asked session has a hook the tower heard from, and stopping it there denies the call and ends its turn', async () => {
  const e = await live();
  const session = e.demo.gated;
  assert.equal((await e.row(session)).row.hooked, true, 'its gate is what asks');
  const stop = startGate({ root: e.root, desk: e.desk, session, asked: e.demo.asked, stepMs: 5 });
  try {
    e.desk.armStop(session.id, { by: '페이지' });
    await until(() => e.desk.stopState(session.id) === 'applied', 'the stop taken');
    await until(() => afterLastCall(e.read(session)).result, 'the call\'s result');
  } finally { stop(); }
  const { result, said } = afterLastCall(e.read(session));
  assert.deepEqual([result.message.content[0].is_error, said], [true, 0]);
  assert.ok(result.message.content[0].content.endsWith(stopOutput('PreToolUse').hookSpecificOutput.permissionDecisionReason), 'in the words the hook denies with');
  await e.row(session);
  e.at.skew = 30_000;
  assert.equal((await e.row(session)).detail.stop.outcome, 'stopped');
});

test('what a live demo runs beside its moving session: the end of the asked call, and the directive taken once it has waited; both end with the pulse', async (t) => {
  const e = await live();
  const session = e.demo.gated;
  const stop = e.demo.pulse.alongside();
  try {
    e.desk.decideApproval(e.demo.asked, 'deny', '');
    await until(() => e.read(session).at(-1).message?.stop_reason === 'end_turn', 'the end of the asked session\'s turn');
  } finally { stop(); }
  const other = await live();
  other.demo.pulse.alongside()();
  other.desk.decideApproval(other.demo.asked, 'deny', '');
  const n = other.read(other.demo.gated).length;
  await new Promise((r) => { setTimeout(r, 700); });
  assert.equal(other.read(other.demo.gated).length, n, 'ended with the pulse');
  const d = e.desk.queueDirective(e.demo.pulse.id, '범례의 색 대비를 먼저 봐줘');
  assert.deepEqual(e.demo.pulse.mail(), [], 'just left: it waits');
  const later = Date.now() + e.at.skew + DEMO_TAKE_MS;
  t.mock.method(Date, 'now', () => later);
  assert.deepEqual(e.demo.pulse.mail().map((x) => x.id), [d.id]);
});

test('writing the demo, all a snapshot or a --once run does, starts no timer: nothing decides, takes or moves', async (t) => {
  const started = [];
  for (const name of ['setInterval', 'setTimeout']) t.mock.method(globalThis, name, (fn, ms) => { started.push(`${name} ${ms}`); return { unref() {} }; });
  await live();
  t.mock.restoreAll();
  assert.deepEqual(started, []);
});
