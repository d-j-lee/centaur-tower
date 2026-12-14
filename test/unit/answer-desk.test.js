// Answering from the tower (D91), the desk's side: a question, a plan and a permission check are requests in the same map
// as the gate's, under the same limits; the desk rebuilds each card from the tool input with the same functions the hook
// uses, takes each kind's own decisions on exactly what was shown (D41), says who counts as watching for each kind (C6),
// settles a request answered elsewhere, journals heads only, and tells the release guard what each outcome means (D35).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { Desk, DeskError, ApprovalLimitError } from '../../src/store/desk.js';
import { questionText, inputHash, MAX_SHOWN, MAX_OTHER } from '../../src/core/answer.js';

const SID = 'sess-1';
const T = 5_000_000;
const QUESTIONS = [
  { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }], multiSelect: false },
  { question: 'Which checks?', header: 'Checks', options: [{ label: 'lint' }, { label: 'test' }, { label: 'build' }], multiSelect: true },
];
const Q_INPUT = { questions: QUESTIONS };
const PLAN_INPUT = { plan: '## Plan\n1. parse\n2. test', planFilePath: '/home/me/.claude/plans/p.md' };
const BASH_INPUT = { command: 'npm test', description: 'Run the tests' };
const WHERE = { cwd: '/home/me/project', home: '/home/me' };

function mk({ config = null } = {}) {
  const now = { t: T };
  const home = tmpDir('centaur-answer-desk-');
  const state = new State(home, () => now.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  const desk = new Desk({ state, clock: () => now.t });
  return { now, home, state, desk };
}
const ask = (desk, kind, over = {}) => {
  const base = {
    question: { kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q1', input: Q_INPUT },
    plan: { kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p1', input: PLAN_INPUT },
    permission: { kind: 'permission', tool: 'Bash', toolUseId: null, input: BASH_INPUT },
  }[kind];
  return desk.requestAnswer({ sessionId: SID, ...WHERE, timeoutSec: 60, ...base, ...over });
};
const code = (fn) => { try { fn(); } catch (err) { return err instanceof DeskError ? err.code : err instanceof ApprovalLimitError ? 'limit' : `threw ${err.message}`; } return 'ok'; };
const gate = (desk, over = {}) => desk.requestApproval({ sessionId: SID, tool: 'Bash', command: 'npm test', rule: 'r', timeoutSec: 60, ...over });

test('a request of each kind is filed with the card the desk rebuilt from the tool input — never the words a hook sends beside it', () => {
  const { desk } = mk();
  const q = ask(desk, 'question', { text: 'forged words', questions: [{ question: 'x' }] });
  assert.deepEqual([q.kind, q.tool, q.toolUseId, q.decision, q.inputHash], ['question', 'AskUserQuestion', 'toolu_q1', null, inputHash(Q_INPUT)]);
  const text = questionText(QUESTIONS.map((x) => ({ ...x, options: x.options.map((o) => ({ label: o.label, description: o.description ?? '' })) })));
  assert.deepEqual([q.text, q.command, q.length], [text, text, text.length], 'the card\'s one text, under both names (the page reads `command`)');
  assert.deepEqual(q.questions.map((x) => x.question), ['Which colour?', 'Which checks?']);
  assert.equal(q.deadline - q.requestedAt, 60_000);
  const p = ask(desk, 'plan', { mode: 'plan', priorMode: 'acceptEdits' });
  assert.deepEqual([p.kind, p.text, p.length, p.planFile, p.mode, p.priorMode], ['plan', PLAN_INPUT.plan, PLAN_INPUT.plan.length, PLAN_INPUT.planFilePath, 'plan', 'acceptEdits']);
  const r = ask(desk, 'permission', { input: { command: 'rm build/x', dangerouslyDisableSandbox: true }, mode: 'default', headless: true });
  assert.deepEqual([r.kind, r.toolUseId, r.flags, r.headless, r.again, r.interrupt], ['permission', null, ['unsandboxed'], true, false, false]);
  assert.match(r.text, /^dangerouslyDisableSandbox: true\n\nrm build\/x$/, 'every field of the call is on the card');
});

test('what no card shows is refused with a word: a card that cannot be drawn, a text past 60,000 characters, an input the hook hashed otherwise, a kind no answer has', () => {
  const { desk } = mk();
  assert.equal(code(() => ask(desk, 'question', { input: { questions: [QUESTIONS[0], QUESTIONS[0]] } })), 'unshowable');
  assert.equal(code(() => ask(desk, 'plan', { input: { plan: 'x'.repeat(MAX_SHOWN + 1) } })), 'too_long');
  assert.equal(code(() => ask(desk, 'permission', { tool: 'mcp__s__t', input: { a: 1 } })), 'unshowable');
  assert.equal(code(() => ask(desk, 'permission', { input: { command: 'rm -rf ~' } })), 'unshowable', 'a removal that may reach a critical path stays in the terminal');
  assert.equal(code(() => ask(desk, 'permission', { inputHash: 'ffffffffffffffff' })), 'input_mismatch');
  assert.equal(code(() => ask(desk, 'question', { toolUseId: null })), 'unshowable', 'a question is answered for one tool call');
  assert.equal(code(() => ask(desk, 'gate')), 'answer_kind');
  assert.equal(code(() => ask(desk, 'permission', { tool: 'AskUserQuestion', input: Q_INPUT })), 'unshowable', 'never twice: the answer tools are answered at PreToolUse');
  assert.equal(desk.pendingApprovals().length, 0);
});

test('answer requests share the gate\'s limits: three waiting per session, thirty in all', () => {
  const { desk } = mk();
  gate(desk);
  ask(desk, 'question');
  ask(desk, 'permission');
  assert.equal(code(() => ask(desk, 'plan')), 'limit', 'a fourth for the session');
  assert.equal(code(() => gate(desk)), 'limit');
  for (let i = 0; i < 27; i += 1) desk.requestApproval({ sessionId: `other-${i}`, tool: 'Bash', command: 'x', rule: 'r' });
  assert.equal(code(() => desk.requestAnswer({ sessionId: 'fresh', kind: 'permission', tool: 'Bash', input: BASH_INPUT, ...WHERE })), 'limit', 'thirty in all');
});

test('each kind takes its own decisions, an affirmative one only on the whole text, and refuses the rest with a word (D41)', () => {
  const picks = [{ options: [1], other: null }, { options: [0, 2], other: 'e2e' }];
  const table = [
    // kind, decision, extra, expected
    ['question', 'answer', (a) => ({ shownLength: a.length, picks }), 'ok'],
    ['question', 'answer', (a) => ({ shownLength: a.length - 1, picks }), 'not_shown'],
    ['question', 'answer', () => ({ shownLength: undefined, picks }), 'ok'],
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [5], other: null }, { options: [0] }] }), 'bad_picks'],
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [0, 1], other: null }, { options: [0] }] }), 'bad_picks'],
    ['question', 'answer', (a) => ({ shownLength: a.length }), 'bad_picks'],
    // The picks as given must fit, before anything of them is cut (L6): an "Other" past MAX_OTHER and an option index the
    // desk's copy would drop are refused, never cut and taken.
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [], other: 'x'.repeat(MAX_OTHER + 1) }, { options: [0] }] }), 'bad_picks'],
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [64], other: 'Green' }, { options: [0] }] }), 'bad_picks'],
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [70], other: 'Green' }, { options: [0] }] }), 'bad_picks'],
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [], other: 'x'.repeat(MAX_OTHER) }, { options: [0] }] }), 'ok'],
    ['question', 'handback', () => ({ shownLength: 0 }), 'ok'],
    ['question', 'handback', (a) => ({ shownLength: a.length + 1 }), 'shown_unknown'],
    ['question', 'allow', (a) => ({ shownLength: a.length }), 'bad_decision'],
    ['plan', 'approve', (a) => ({ shownLength: a.length }), 'ok'],
    ['plan', 'approve', () => ({ shownLength: 3 }), 'not_shown'],
    ['plan', 'reject', () => ({ shownLength: 0, note: 'x'.repeat(4000) }), 'ok'],
    ['plan', 'reject', () => ({ shownLength: 0, note: 'x'.repeat(4001) }), 'too_long'],
    ['plan', 'reject', () => ({ shownLength: 0, note: 'ring \u0007' }), 'bad_note'],
    ['plan', 'handback', () => ({ shownLength: 2 }), 'ok'],
    ['plan', 'deny', () => ({ shownLength: 0 }), 'bad_decision'],
    ['permission', 'allow', (a) => ({ shownLength: a.length }), 'ok'],
    ['permission', 'allow', () => ({ shownLength: 1 }), 'not_shown'],
    ['permission', 'allow', (a) => ({ shownLength: a.length, interrupt: true }), 'bad_decision'],
    ['permission', 'deny', () => ({ shownLength: 0, note: 'not now', interrupt: true }), 'ok'],
    ['permission', 'deny', () => ({ shownLength: 0, note: 'x'.repeat(501) }), 'too_long'],
    ['permission', 'handback', () => ({ shownLength: 0, interrupt: true }), 'bad_decision'],
    ['permission', 'approve', () => ({ shownLength: 0 }), 'bad_decision'],
  ];
  for (const [kind, decision, extra, expected] of table) {
    const { desk } = mk();
    const a = ask(desk, kind);
    const { note = '', ...rest } = extra(a);
    assert.equal(code(() => desk.decideApproval(a.id, decision, note, { by: '페이지', ...rest })), expected, `${kind} ${decision} ${JSON.stringify(rest).slice(0, 80)}`);
  }
  // Decided once: the next decision is refused as not pending, with what it has.
  const { desk } = mk();
  const a = ask(desk, 'permission');
  desk.decideApproval(a.id, 'deny', 'not now', { by: '페이지', shownLength: 0, interrupt: true });
  assert.equal(code(() => desk.decideApproval(a.id, 'allow', '', { shownLength: a.length })), 'not_pending');
  const got = desk.getApproval(a.id);
  assert.deepEqual([got.decision, got.note, got.interrupt, got.decidedBy], ['deny', 'not now', true, '페이지']);
  // The gate's own table is the one it had: allow and deny only.
  const g = gate(desk);
  assert.equal(code(() => desk.decideApproval(g.id, 'handback', '', { shownLength: 0 })), 'bad_decision');
});

test('a decision keeps what the hook builds the answer from: the picks, the note with its line breaks made plain, interrupt', () => {
  const { desk } = mk();
  const q = ask(desk, 'question');
  desk.decideApproval(q.id, 'answer', '', { shownLength: q.length, picks: [{ options: [0], other: null }, { options: [], other: 'one\r\ntwo' }] });
  assert.deepEqual(desk.getApproval(q.id).picks, [{ options: [0], other: null }, { options: [], other: 'one\ntwo' }], 'a pasted CRLF is a line feed, not a control character');
  const p = ask(desk, 'plan');
  desk.decideApproval(p.id, 'reject', 'first\r\nsecond\rthird', { shownLength: 0 });
  assert.equal(desk.getApproval(p.id).note, 'first\nsecond\nthird');
});

test('turnFacts: a rejected plan and a denied permission are denials; a hand-back is a withdrawal; an answer, an approval and an allow are nothing (D35)', () => {
  const cases = [
    ['question', 'answer', (a) => ({ shownLength: a.length, picks: [{ options: [0] }, { options: [1] }] }), { deniedSince: false, withdrawnSince: false }],
    ['question', 'handback', () => ({ shownLength: 0 }), { deniedSince: false, withdrawnSince: true, passedOnly: false }],
    ['plan', 'approve', (a) => ({ shownLength: a.length }), { deniedSince: false, withdrawnSince: false }],
    ['plan', 'reject', () => ({ shownLength: 0 }), { deniedSince: true, withdrawnSince: false }],
    ['plan', 'handback', () => ({ shownLength: 0 }), { deniedSince: false, withdrawnSince: true }],
    ['permission', 'allow', (a) => ({ shownLength: a.length }), { deniedSince: false, withdrawnSince: false }],
    ['permission', 'deny', () => ({ shownLength: 0 }), { deniedSince: true, withdrawnSince: false }],
    ['permission', 'handback', () => ({ shownLength: 0 }), { deniedSince: false, withdrawnSince: true }],
  ];
  for (const [kind, decision, extra, want] of cases) {
    const { desk } = mk();
    const a = ask(desk, kind);
    desk.decideApproval(a.id, decision, '', extra(a));
    const facts = desk.turnFacts(SID);
    for (const [k, v] of Object.entries(want)) assert.equal(facts[k], v, `${kind} ${decision}: ${k}`);
  }
  // Withdrawn by the hook (timeout, error), settled elsewhere, expired: withdrawals that went back to the terminal.
  for (const settle of [(d, a) => d.withdrawApproval(a.id, 'timeout'), (d, a) => d.settleElsewhere(SID, { resolvedToolUseIds: [a.toolUseId] }), (d, a, now) => { now.t = a.expiresAt + 1; d.sweep(); }]) {
    const { desk, now } = mk();
    const a = ask(desk, 'question');
    settle(desk, a, now);
    assert.deepEqual([desk.getApproval(a.id).decision !== null, desk.turnFacts(SID).withdrawnSince, desk.turnFacts(SID).passedOnly], [true, true, false]);
  }
  // A stop settles a waiting answer request as it settles the gate's: stopped, counted by stoppedSince alone (C4).
  const { desk } = mk();
  const a = ask(desk, 'plan');
  desk.armStop(SID, { by: '페이지' });
  assert.deepEqual([desk.getApproval(a.id).decision, desk.getApproval(a.id).stopped], ['deny', true]);
  assert.deepEqual([desk.turnFacts(SID).deniedSince, desk.stoppedSince(SID)], [false, true]);
});

test('again: a permission check that follows a gate allow of the same call within a minute, which lifted only the brake (audit H4)', () => {
  const hash = inputHash(BASH_INPUT);
  const allowed = (desk, over = {}) => { const g = gate(desk, { inputHash: hash, grants: false, ...over }); desk.decideApproval(g.id, 'allow', '', { shownLength: g.command.length }); return g; };
  {
    const { desk, now } = mk();
    allowed(desk);
    now.t += 30_000;
    assert.equal(ask(desk, 'permission').again, true);
  }
  {
    const { desk, now } = mk();
    allowed(desk);
    now.t += 61_000;
    assert.equal(ask(desk, 'permission').again, false, 'more than a minute later');
  }
  {
    const { desk } = mk();
    allowed(desk, { inputHash: inputHash({ command: 'npm run build' }) });
    assert.equal(ask(desk, 'permission').again, false, 'another call');
  }
  {
    const { desk } = mk();
    allowed(desk, { grants: true });
    assert.equal(ask(desk, 'permission').again, false, 'an allow that granted it');
  }
  // The same session and the same tool (L7): another session's allow, or another tool's with the same input hash, is not
  // "the same call the gate just allowed".
  {
    const { desk } = mk();
    allowed(desk, { sessionId: 'sess-2' });
    assert.equal(ask(desk, 'permission').again, false, 'an allow in another session');
  }
  {
    const { desk } = mk();
    allowed(desk, { tool: 'mcp__x__run' });
    assert.equal(ask(desk, 'permission').again, false, 'an allow of another tool');
  }
  {
    const { desk } = mk();
    const g = gate(desk, { inputHash: hash, grants: false });
    desk.decideApproval(g.id, 'deny', '', { shownLength: 0 });
    assert.equal(ask(desk, 'permission').again, false, 'a denial');
  }
  {
    const { desk } = mk();
    allowed(desk, { inputHash: 'not a hash at all' });
    assert.equal(ask(desk, 'permission').again, false, 'a gate request whose hash is not one');
    assert.equal(gate(desk, { inputHash: 'x'.repeat(200) }).inputHash, null, 'only a hash is kept');
  }
});

test('watchedFor: a question or a plan needs the page — in view within 30 s, or a hidden tab with notifications on under gate.waitForNotified; a permission check, anyone who watches (C6)', () => {
  const page = { kind: 'page', id: 'page', label: 'page' };
  const consoleActor = { kind: 'console', id: 'c1', label: 'console' };
  const table = [
    // who beats, how long ago, the policy, question/plan, permission
    [[], 0, {}, false, false],
    [[[page, {}]], 1000, {}, true, true],
    [[[page, {}]], 31_000, {}, false, false],
    [[[consoleActor, {}]], 1000, {}, false, true],
    [[[consoleActor, {}], [page, {}]], 1000, {}, true, true],
    [[[page, { notified: true }]], 60_000, {}, false, false],
    [[[page, { notified: true }]], 60_000, { gate: { waitForNotified: true } }, true, true],
    [[[page, { notified: true }]], 151_000, { gate: { waitForNotified: true } }, false, false],
    [[[consoleActor, { notified: true }]], 1000, { gate: { waitForNotified: true } }, false, true],
  ];
  for (const [beats, ago, config, qp, perm] of table) {
    const { desk, now } = mk({ config });
    for (const [actor, opts] of beats) desk.markWatching(actor, opts);
    now.t += ago;
    const label = `${beats.map(([a, o]) => `${a.kind}${o.notified ? '(hidden)' : ''}`).join('+') || 'nobody'} ${ago} ms ${JSON.stringify(config)}`;
    assert.deepEqual([desk.watchedFor('question'), desk.watchedFor('plan'), desk.watchedFor('permission'), desk.watchedFor('gate')], [qp, qp, perm, perm], label);
  }
  // A caller that names no actor is the page.
  const { desk } = mk();
  desk.markWatching();
  assert.equal(desk.watchedFor('question'), true);
});

test('settleElsewhere: a question or a plan whose call got its result, a permission check the index saw passed in its scope — and nothing already decided', () => {
  const { desk } = mk();
  const q = ask(desk, 'question');
  const p = ask(desk, 'plan');
  const r = ask(desk, 'permission');
  assert.deepEqual(desk.settleElsewhere(SID, { resolvedToolUseIds: ['toolu_other'], movedOn: [] }), []);
  assert.deepEqual(desk.settleElsewhere('another-session', { resolvedToolUseIds: ['toolu_q1'], movedOn: [r.id] }), [], 'another session\'s ids settle nothing here');
  assert.deepEqual(desk.settleElsewhere(SID, { resolvedToolUseIds: ['toolu_q1'], movedOn: [q.id] }), [q.id], 'a question by its call; a question id among the moved permissions is not one');
  assert.deepEqual([desk.getApproval(q.id).decision, desk.getApproval(q.id).note], ['withdrawn', 'elsewhere']);
  assert.deepEqual(desk.settleElsewhere(SID, { movedOn: [r.id] }), [r.id]);
  assert.equal(desk.getApproval(p.id).decision, null);
  desk.decideApproval(p.id, 'approve', '', { shownLength: p.length });
  assert.deepEqual(desk.settleElsewhere(SID, { resolvedToolUseIds: ['toolu_p1'] }), [], 'decided: left as decided');
  assert.equal(desk.getApproval(p.id).decision, 'approve');
  assert.deepEqual(desk.settleElsewhere(SID), [], 'nothing asked, nothing settled');
});

test('settleElsewhere: the session ended after the request was filed — every kind is withdrawn as ended, a gate request and a decided one are left (ENDED)', () => {
  const { desk } = mk();
  const q = ask(desk, 'question');
  const p = ask(desk, 'plan');
  const r = ask(desk, 'permission');
  assert.deepEqual(desk.settleElsewhere('another-session', { ended: [q.id, p.id, r.id] }), [], 'another session\'s ids settle nothing here');
  desk.decideApproval(p.id, 'approve', '', { shownLength: p.length });
  const g = gate(desk);
  assert.deepEqual(desk.settleElsewhere(SID, { ended: [q.id, p.id, r.id, g.id] }).sort(), [q.id, r.id].sort());
  for (const a of [q, r]) assert.deepEqual([desk.getApproval(a.id).decision, desk.getApproval(a.id).note], ['withdrawn', 'ended']);
  assert.equal(desk.getApproval(p.id).decision, 'approve', 'decided: left as decided');
  assert.equal(desk.getApproval(g.id).decision, null, 'the gate\'s request is not an answer request');
  // The release guard reads it as any withdrawal (D35).
  assert.deepEqual([desk.turnFacts(SID).withdrawnSince, desk.turnFacts(SID).passedOnly], [true, false]);
});

test('answeringFor: the oldest waiting question, plan or permission request of the session, never a gate request', () => {
  const { desk, now } = mk();
  assert.equal(desk.answeringFor(SID), null);
  gate(desk);
  assert.equal(desk.answeringFor(SID), null, 'the gate\'s request is not an answer');
  const r = ask(desk, 'permission');
  now.t += 10;
  ask(desk, 'question');
  assert.deepEqual(desk.answeringFor(SID), { id: r.id, kind: 'permission' });
  desk.withdrawApproval(r.id, 'timeout');
  assert.equal(desk.answeringFor(SID).kind, 'question');
});

test('approvalHeads: a new kind carries its kind and head, never a rule or grants; the gate\'s heads are as they were', () => {
  const { desk } = mk();
  const g = gate(desk, { grants: false });
  ask(desk, 'question');
  ask(desk, 'permission', { input: { command: 'npm test', run_in_background: true }, mode: 'auto' });
  const heads = desk.approvalHeads();
  assert.deepEqual(Object.keys(heads.find((h) => h.id === g.id)).sort(), ['agentId', 'cwd', 'deadline', 'grants', 'head', 'id', 'length', 'lines', 'requestedAt', 'rule', 'sessionId', 'tool', 'why'].sort());
  const q = heads.find((h) => h.kind === 'question');
  assert.deepEqual([q.questions, 'rule' in q, 'grants' in q, 'why' in q, q.head.startsWith('Colour\nWhich colour?')], [2, false, false, false, true]);
  const r = heads.find((h) => h.kind === 'permission');
  assert.deepEqual([r.again, r.headless, r.mode, r.flags], [false, false, 'auto', ['background']]);
});

test('the journal keeps heads only for the new kinds; read again, kind, picks, interrupt and the note come back; an old line is a gate request', () => {
  const { desk, state, now } = mk();
  const long = `## Big plan\n${'step\n'.repeat(11_000)}`;
  const p = ask(desk, 'plan', { input: { plan: long } });
  desk.decideApproval(p.id, 'reject', 'x'.repeat(3000), { shownLength: 0, by: '페이지' });
  const q = ask(desk, 'question');
  desk.decideApproval(q.id, 'answer', '', { shownLength: q.length, picks: [{ options: [1] }, { options: [0, 2], other: 'e2e' }] });
  const r = ask(desk, 'permission', { input: { command: 'npm test', dangerouslyDisableSandbox: true } });
  desk.decideApproval(r.id, 'deny', 'no', { shownLength: 0, interrupt: true });
  const lines = fs.readFileSync(path.join(state.home, 'approvals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const planLine = lines.find((l) => l.id === p.id);
  assert.deepEqual([planLine.kind, planLine.text.length, planLine.command.length, planLine.length], ['plan', 200, 200, long.length], 'the plan\'s head, its whole length');
  assert.ok(JSON.stringify(lines).length < 10_000, 'not the plan whole');
  assert.ok(!('description' in (lines.find((l) => l.id === q.id).questions[0].options[0])), 'the questions cut to what tells the picks apart');
  // A desk started again reads them back, whole in kind.
  now.t += 1;
  const again = new Desk({ state, clock: () => now.t });
  const back = (id) => again.getApproval(id);
  assert.deepEqual([back(p.id).kind, back(p.id).decision, back(p.id).note.length, back(p.id).length, back(p.id).decidedBy], ['plan', 'reject', 3000, long.length, '페이지']);
  assert.deepEqual([back(q.id).kind, back(q.id).picks, back(q.id).toolUseId], ['question', [{ options: [1], other: null }, { options: [0, 2], other: 'e2e' }], 'toolu_q1']);
  assert.deepEqual([back(r.id).kind, back(r.id).interrupt, back(r.id).flags], ['permission', true, ['unsandboxed']]);
  // An old line (no kind) is the gate's — a gate request carries no kind, as before; a kind nobody knows is not taken for an answer.
  fs.appendFileSync(path.join(state.home, 'approvals.jsonl'), `${JSON.stringify({ id: 'old-1', sessionId: SID, tool: 'Bash', command: 'git push', rule: 'force-push', decision: 'allow', decidedAt: 1 })}\n${JSON.stringify({ id: 'odd-1', sessionId: SID, kind: 'wish', command: 'x', decision: 'allow', decidedAt: 1 })}\n`);
  const third = new Desk({ state, clock: () => now.t });
  assert.deepEqual([third.getApproval('old-1').kind ?? 'gate', third.getApproval('odd-1').kind ?? 'gate', 'kind' in third.getApproval('old-1')], ['gate', 'gate', false]);
  // A read-only desk (watch) reads the same lines.
  const reader = new Desk({ state, clock: () => now.t, readOnly: true });
  assert.equal(reader.getApproval(q.id).kind, 'question');
});

test('the desk has a per-run nonce the tower writes into its record, and knows where it listens once told (D92)', () => {
  const { desk, state, now } = mk();
  assert.match(desk.nonce, /^[A-Za-z0-9_-]{22,}$/);
  assert.notEqual(new Desk({ state, clock: () => now.t }).nonce, desk.nonce, 'another run, another nonce');
  assert.equal(desk.self, null);
  desk.identify({ pid: 4242, port: 7373, host: '127.0.0.1' });
  assert.deepEqual(desk.self, { pid: 4242, port: 7373, host: '127.0.0.1' });
  desk.identify({ pid: 'x', port: 99999, host: 7 });
  assert.deepEqual(desk.self, { pid: null, port: null, host: null }, 'only what it can be');
});
