// What became of an answer request (D91) as the ledger says it (src/core/flow.js answerOutcome, decisionsOf): one place
// reads the desk's record and the index's reading of it, and every surface says that. "Answered at the tower" stands only
// where the hook said it applied the tower's decision (review-answer issue 12): a decision the tower holds is not yet an
// answer Claude Code received — the hook may have died first (Esc, Claude Code's timeout), or never asked at all (a POST
// from another local process that carried a real tool call id).
//
// The answer requests are the desk's (design-answer §5.1: kind, toolUseId, decision, note, decidedBy, decidedAt,
// stopped — a stop's settling, C4), with the index's reading `applied`: true when the hook's `Answered` telemetry for the
// request's id carried the desk's decision as its outcome. Both are built by the answer server (P7a) in the same wave; the
// shape is pinned here (rec) so that the ledger and the feed read that shape and no other. A story item of an ask tool
// carries its tool call's id (`id`, the session model's) — the story builder does not copy it yet (outOfScope: story.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerOutcome, decisionsOf, liteOf } from '../../src/core/flow.js';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';

const T = Date.parse('2026-11-30T09:30:00.000Z');
const rec = (o) => ({ id: 'ans_1', sessionId: 's1', kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q', requestedAt: T, decision: null, note: null,
  decidedAt: null, decidedBy: null, head: 'Which colour?', ...o });

test('answerOutcome: one word for what became of an answer request, from its record and the index\'s reading alone', () => {
  const rows = [
    [rec(), 'requested'],
    // The tower's decision, applied by the hook that asked: the tower answered.
    [rec({ decision: 'answer', applied: true }), 'tower'],
    [rec({ kind: 'plan', decision: 'approve', applied: true }), 'tower'],
    [rec({ kind: 'plan', decision: 'reject', applied: true }), 'tower'],
    [rec({ kind: 'permission', toolUseId: null, decision: 'allow', applied: true }), 'tower'],
    [rec({ kind: 'permission', toolUseId: null, decision: 'deny', applied: true }), 'tower'],
    // Decided at the tower with no hook saying it applied it: not an answer anybody received, yet or ever.
    [rec({ decision: 'answer' }), 'decided'],
    [rec({ decision: 'answer', applied: 'yes' }), 'decided'],
    [rec({ kind: 'permission', decision: 'allow', applied: false }), 'decided'],
    // The human's stop of the turn settled it (C4): nobody read the card to deny it.
    [rec({ decision: 'deny', note: 'stopped', stopped: true }), 'stopped'],
    [rec({ kind: 'permission', decision: 'deny', stopped: true, applied: true }), 'stopped'],
    // The transcript showed the call's result first: answered in the terminal (settleElsewhere).
    [rec({ decision: 'withdrawn', note: 'elsewhere' }), 'terminal'],
    // The session's turn or process ended before an answer (ENDED): withdrawn, never answered in the terminal.
    [rec({ decision: 'withdrawn', note: 'ended' }), 'withdrawn'],
    [rec({ kind: 'plan', decision: 'withdrawn', note: 'ended' }), 'withdrawn'],
    [rec({ kind: 'permission', toolUseId: null, decision: 'withdrawn', note: 'ended' }), 'withdrawn'],
    [rec({ decision: 'handback' }), 'handback'],
    [rec({ decision: 'withdrawn', note: 'timeout' }), 'withdrawn'],
    [rec({ decision: 'withdrawn', note: 'error' }), 'withdrawn'],
    [rec({ kind: 'plan', decision: 'expired' }), 'withdrawn'],
  ];
  for (const [r, want] of rows) assert.equal(answerOutcome(r), want, JSON.stringify(r));
  // Not an answer request, or a record of a shape not known here: no word.
  for (const none of [null, undefined, 'x', rec({ kind: 'gate', decision: 'allow' }), { id: 'apr_1', decision: 'allow', rule: 'rm-rf' },
    rec({ decision: 'allow', applied: true }), rec({ kind: 'plan', decision: 'answer', applied: true }), rec({ decision: 'deny' }), rec({ decision: 'teleported' })]) {
    assert.equal(answerOutcome(none), null, JSON.stringify(none));
  }
  assert.equal(answerOutcome(rec({ decision: 'answer', applied: true, stopped: true })), 'tower', 'only a denial is a stop\'s');
});

/** A story of one turn whose one step holds the ask items given. */
const storyOf = (items) => ({ turns: [{ n: 1, line: 1, start: T - 60_000, end: null, human: true, prompt: 'go', state: 'working',
  phases: [{ src: 'model', line: 2, start: T - 50_000, steps: [{ cls: 'ask', items }] }] }] });
const ask = (o) => ({ l: 3, rl: 4, t: T - 40_000, name: 'AskUserQuestion', label: 'Which colour?', detail: '', err: false, done: true, orphan: false, id: 'toolu_q', ...o });

test('decisionsOf: a question or plan answered at the tower is its transcript row, saying so and by whom — only where the hook applied it', () => {
  const story = storyOf([ask(), ask({ l: 5, rl: 6, name: 'ExitPlanMode', label: 'plan', detail: 'Fix the parser\nthen the tests', id: 'toolu_p', err: true })]);
  const decided = [rec({ decision: 'answer', applied: true, decidedBy: 'page', decidedAt: T }), rec({ id: 'ans_2', kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p', decision: 'reject', applied: true, decidedBy: 'page', decidedAt: T + 1, note: 'BRAVO too' })];
  const rows = decisionsOf({ story, approvalsDecided: decided });
  const question = rows.find((d) => d.kind === 'question');
  const plan = rows.find((d) => d.kind === 'plan');
  assert.deepEqual([question.outcome, question.via, question.by, question.id], ['answered', 'tower', 'page', 'ans_1']);
  assert.deepEqual([plan.outcome, plan.via, plan.by, plan.id], ['rejected', 'tower', 'page', 'ans_2']);
  // One decision, one row: the request is not a row of its own beside the transcript's.
  assert.equal(rows.filter((d) => d.kind === 'approval').length, 0);
  assert.equal(rows.length, 2);
  // Decided but not applied, applied to another call, or settled otherwise: the transcript's row, and nothing of the tower's.
  for (const other of [rec({ decision: 'answer', decidedBy: 'page' }), rec({ decision: 'answer', applied: true, toolUseId: 'toolu_other' }),
    rec({ decision: 'handback', applied: true }), rec({ decision: 'withdrawn', note: 'elsewhere' }), rec({ decision: 'deny', stopped: true })]) {
    const row = decisionsOf({ story, approvalsDecided: [other] }).find((d) => d.kind === 'question');
    assert.equal(row.outcome, 'answered', JSON.stringify(other));
    for (const key of ['via', 'by', 'id']) assert.equal(Object.hasOwn(row, key), false, `${key}: ${JSON.stringify(other)}`);
  }
  // A story item that carries no tool call id is tied to nothing; its row is as it was.
  const bare = decisionsOf({ story: storyOf([ask({ id: undefined })]), approvalsDecided: decided }).find((d) => d.kind === 'question');
  assert.deepEqual(bare, { ts: T - 40_000, kind: 'question', line: 3, text: 'Which colour?', outcome: 'answered', ref: 1 });
});

test('decisionsOf: a question or a plan is refused only where no complaint of Claude Code\'s own about the call says it failed', () => {
  const outcome = (name, res) => decisionsOf({ story: buildStory(load(fake().prompt('go').tool(name, name === 'ExitPlanMode' ? { plan: 'Fix the parser' } : { questions: [{ question: 'Which colour?' }] }, res).end('ok'))) })
    .find((d) => d.kind === (name === 'ExitPlanMode' ? 'plan' : 'question')).outcome;
  // What Claude Code says of a call it could not take stands in its own tag (GROUND-TRUTH §2): nobody was asked.
  assert.equal(outcome('AskUserQuestion', { error: '<tool_use_error>InputValidationError: AskUserQuestion failed: questions must contain at least 1 element(s)</tool_use_error>' }), 'failed');
  assert.equal(outcome('ExitPlanMode', { error: '<tool_use_error>You are not in plan mode.</tool_use_error>' }), 'failed');
  // One Claude Code sent back unrun did not run, as its turn counts it: it neither failed nor was refused.
  for (const name of ['AskUserQuestion', 'ExitPlanMode']) assert.equal(outcome(name, { error: '<tool_use_error>This call has not run, because a message for you came first.</tool_use_error>' }), 'notRun', name);
  // Every shape a refusal was seen in, the tower's own among them, and one nobody has measured: never a failure.
  const REFUSED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";
  for (const res of [{ error: REFUSED, denial: 'user-rejected' }, { error: REFUSED }, { error: `${REFUSED} To tell you how to proceed, the user said:\nsmaller steps`, denial: 'user-rejected' },
    { error: 'PreToolUse:ExitPlanMode hook error: [Centaur Tower] The operator did not approve this plan in the control tower.' },
    { error: 'PreToolUse:ExitPlanMode hook error: [Centaur Tower] The operator did not approve this plan in the control tower.', denial: 'permission-rule' },
    { error: "Claude requested permissions to use ExitPlanMode, but you haven't granted it yet." }, { error: 'The user chose to stay in plan mode.' }]) {
    for (const name of ['AskUserQuestion', 'ExitPlanMode']) assert.equal(outcome(name, res), 'rejected', `${name}: ${JSON.stringify(res)}`);
  }
  // A plan the tower approved whose call then failed is no refusal at the tower either.
  const [row] = decisionsOf({ story: storyOf([ask({ name: 'ExitPlanMode', id: 'toolu_p', err: true, head: '<tool_use_error>You are not in plan mode.</tool_use_error>' })]),
    approvalsDecided: [rec({ kind: 'plan', toolUseId: 'toolu_p', decision: 'approve', applied: true, decidedBy: 'page' })] });
  assert.equal(row.outcome, 'failed');
});

test('decisionsOf: a permission check is an approval row of its kind, the desk\'s decision its outcome, "at the tower" only where the hook applied it', () => {
  const perm = (o) => rec({ id: 'ans_9', kind: 'permission', tool: 'Bash', toolUseId: null, head: 'rm -rf ./build', requestedAt: T, decidedAt: T + 1, decidedBy: 'page', ...o });
  const [allowed] = decisionsOf({ approvalsDecided: [perm({ decision: 'allow', applied: true })] });
  assert.deepEqual(allowed, { ts: T + 1, kind: 'approval', apKind: 'permission', line: null, text: 'rm -rf ./build', outcome: 'allow', ref: null, reason: null, id: 'ans_9', rule: null, by: 'page', via: 'tower' });
  // Decided at the tower, no hook saying it applied it (answerOutcome 'decided'): the row claims no outcome — nothing says
  // the call was allowed, as the watch says nothing of it (D46) — and still names who decided.
  for (const decision of ['allow', 'deny']) {
    const [unapplied] = decisionsOf({ approvalsDecided: [perm({ decision, note: decision === 'deny' ? 'no' : null })] });
    assert.deepEqual([unapplied.outcome, unapplied.by, unapplied.apKind, Object.hasOwn(unapplied, 'via')], [null, 'page', 'permission', false], decision);
  }
  const [denied] = decisionsOf({ approvalsDecided: [perm({ decision: 'deny', applied: true, note: 'not that folder' })] });
  assert.deepEqual([denied.outcome, denied.reason, denied.via], ['deny', null, 'tower'], 'a denial\'s note is the human\'s words, not a code the page words');
  const [elsewhere] = decisionsOf({ approvalsDecided: [perm({ decision: 'withdrawn', note: 'elsewhere' })] });
  assert.deepEqual([elsewhere.outcome, elsewhere.reason], ['withdrawn', 'elsewhere']);
  const [handback] = decisionsOf({ approvalsDecided: [perm({ decision: 'handback' })] });
  assert.deepEqual([handback.outcome, handback.reason], ['handback', null]);
  const [stopped] = decisionsOf({ approvalsDecided: [perm({ decision: 'deny', note: 'stopped', stopped: true })] });
  assert.deepEqual([stopped.outcome, stopped.reason], ['stopped', null]);
  // A record that carries its card's text and no head: the text, cut as a head is.
  const [whole] = decisionsOf({ approvalsDecided: [perm({ head: undefined, text: `npm publish ${'x'.repeat(400)}`, decision: 'allow', applied: true })] });
  assert.ok(whole.text.startsWith('npm publish ') && whole.text.length <= 241, whole.text);
});

test('decisionsOf: a gate request is the row it was — no kind of answer, nothing "at the tower" — with answering off nothing changes', () => {
  const gate = { id: 'apr_1', sessionId: 's1', tool: 'Bash', rule: 'rm-rf', command: 'rm -rf ./build', head: 'rm -rf ./build', requestedAt: T, decidedAt: T + 1, decidedBy: 'human', decision: 'allow', applied: true };
  for (const g of [gate, { ...gate, kind: 'gate' }]) {
    const [row] = decisionsOf({ approvalsDecided: [g] });
    assert.deepEqual(row, { ts: T + 1, kind: 'approval', line: null, text: 'rm -rf ./build', outcome: 'allow', ref: null, reason: null, id: 'apr_1', rule: 'rm-rf', by: 'human' });
  }
});

test('liteOf: the page reads the answer rows in the lite detail\'s decisions', () => {
  const detail = { id: 's1', story: storyOf([ask()]), commands: [], files: [], intents: [], evidenceDetail: {}, jobs: {}, approvals: [], directives: [],
    approvalsDecided: [rec({ decision: 'answer', applied: true, decidedBy: 'page', decidedAt: T }), rec({ id: 'ans_3', kind: 'permission', toolUseId: null, head: 'npm publish', decision: 'deny', applied: true, decidedAt: T + 2, decidedBy: 'page' })] };
  const { decisions } = liteOf(detail);
  assert.deepEqual(decisions.map((d) => [d.kind, d.outcome, d.via ?? null]), [['question', 'answered', 'tower'], ['approval', 'deny', 'tower']]);
  assert.equal(decisions[1].apKind, 'permission');
});

// The seam with the story builder: a question's or a plan's row is marked as answered at the tower by its tool call's id,
// which the session model has (session.js: `id` on each tool call) and src/core/story.js copies onto the items of the
// tools a human answers (askKind). This runs the whole path from a session the model built (D91, D46).
test('decisionsOf from a session the model built: a question answered at the tower says so, and a plan approved there too', () => {
  const f = fake({ cwd: '/work/app' }).prompt('go').tool('AskUserQuestion', { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] }, { text: 'Red' })
    .tool('ExitPlanMode', { plan: '1. paint it red' }, { text: 'approved' });
  const uses = f.records.flatMap((r) => r.message?.content ?? []).filter((b) => b?.type === 'tool_use');
  const id = (name) => uses.find((b) => b.name === name).id;
  const story = buildStory(load(f));
  const rows = decisionsOf({ story, approvalsDecided: [
    rec({ toolUseId: id('AskUserQuestion'), decision: 'answer', applied: true, decidedBy: 'page', decidedAt: T }),
    rec({ id: 'ans_2', kind: 'plan', tool: 'ExitPlanMode', toolUseId: id('ExitPlanMode'), decision: 'approve', applied: true, decidedBy: 'console', decidedAt: T }),
  ] });
  const question = rows.find((x) => x.kind === 'question');
  const plan = rows.find((x) => x.kind === 'plan');
  assert.deepEqual([question?.outcome, question?.via, question?.by, question?.id], ['answered', 'tower', 'page', 'ans_1']);
  assert.deepEqual([plan?.outcome, plan?.via, plan?.by, plan?.id], ['approved', 'tower', 'console', 'ans_2']);
  // Answered in the terminal (no desk record of its id): the row says nothing of the tower.
  const [plain] = decisionsOf({ story, approvalsDecided: [] }).filter((x) => x.kind === 'question');
  assert.deepEqual([plain.outcome, plain.via ?? null], ['answered', null]);
});
