import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SCENARIOS, GROUPS, parseArgs, planOf, claudeArgs, judge, tableOf, exitCodeOf } from '../measure/live-claude.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// ── what the script runs ──────────────────────────────────────────────────────────────────────────

test('each step names a row of the measured-scenario table in VERIFICATION, so its result has one place to go', () => {
  const doc = read('docs/VERIFICATION.md');
  const section = doc.slice(doc.indexOf('\n## 실측 시나리오'), doc.indexOf('\n## ', doc.indexOf('\n## 실측 시나리오') + 1));
  const rows = new Set([...section.matchAll(/^\| ([^|]+?) \|/gm)].map((m) => m[1]));
  for (const s of SCENARIOS) assert.ok(rows.has(s.row), `${s.id}: no row "${s.row}"`);
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
  for (const s of SCENARIOS) assert.ok(GROUPS.includes(s.group), s.id);
});

test('without --yes the script only plans: a run costs money and writes to ~/.claude', () => {
  assert.equal(parseArgs([]).yes, false);
  assert.equal(parseArgs(['--yes']).yes, true);
  assert.deepEqual(parseArgs([]).only, GROUPS);
  assert.deepEqual(parseArgs(['--only', 'gate,assist']).only, ['gate', 'assist']);
  assert.equal(parseArgs(['--model', 'x']).model, 'x');
  assert.equal(parseArgs([]).model, '');
  assert.throws(() => parseArgs(['--model', 'two words']), /model/);
  assert.equal(parseArgs(['--budget', '0.1']).budget, 0.1);
  assert.equal(parseArgs(['--out', 'here']).out, 'here');
  assert.throws(() => parseArgs(['--only', 'gates']), /gates/);
  assert.throws(() => parseArgs(['--budget', '0']), /budget/);
  assert.throws(() => parseArgs(['--budget', 'lots']), /budget/);
  assert.throws(() => parseArgs(['--frobnicate']), /frobnicate/);
});

test('the plan bounds the spend by the most claude runs it can start and the per-run budget', () => {
  const all = planOf({ only: GROUPS, budget: 0.25 });
  assert.deepEqual(all.groups, GROUPS);
  assert.deepEqual(all.scenarios, SCENARIOS.map((s) => s.id));
  assert.equal(all.ceilingUsd, Math.round(all.runs * 0.25 * 100) / 100);
  // Every gate step is a session of its own: an opening turn and the gated turn.
  const gate = planOf({ only: ['gate'], budget: 0.25 });
  assert.equal(gate.runs, 2 * SCENARIOS.filter((s) => s.group === 'gate').length);
  // The briefing reads a session an earlier group made, but makes one when that group broke before it could: a ceiling
  // counts that run either way.
  assert.equal(planOf({ only: ['assist'], budget: 0.25 }).runs, 2);
  assert.equal(planOf({ only: ['gate', 'assist'], budget: 0.25 }).runs - gate.runs, 2);
  // Groups run in the script's order, whatever order --only named them in.
  assert.deepEqual(planOf({ only: ['assist', 'directives'], budget: 0.25 }).groups, ['directives', 'assist']);
});

test('the claude command line names no model unless the person did, and resumes only when asked', () => {
  const base = { sessionId: '11111111-2222-3333-4444-555555555555', pluginDir: '/repo', budget: 0.25 };
  const first = claudeArgs(base);
  assert.equal(first[0], '-p');
  // The prompt goes on stdin: a Windows claude.cmd reads its command line through cmd.exe, where a quote would end it.
  assert.ok(first.every((a) => !/["%]/.test(a)), first.join(' '));
  assert.ok(!first.includes('--model'));
  assert.deepEqual(first.slice(first.indexOf('--session-id'), first.indexOf('--session-id') + 2), ['--session-id', base.sessionId]);
  assert.ok(!first.includes('--resume'));
  assert.deepEqual(first.slice(first.indexOf('--plugin-dir'), first.indexOf('--plugin-dir') + 2), ['--plugin-dir', '/repo']);
  assert.deepEqual(first.slice(first.indexOf('--max-budget-usd'), first.indexOf('--max-budget-usd') + 2), ['--max-budget-usd', '0.25']);
  // Only the checkout's plugin: no user or project settings, hooks, plugins or MCP servers of the machine it runs on.
  assert.deepEqual(first.slice(first.indexOf('--setting-sources'), first.indexOf('--setting-sources') + 2), ['--setting-sources', 'local']);
  assert.ok(first.includes('--strict-mcp-config'));
  assert.deepEqual(first.slice(first.indexOf('--tools'), first.indexOf('--tools') + 2), ['--tools', 'Bash']);
  assert.ok(!first.includes('--allowedTools'));
  const next = claudeArgs({ ...base, resume: true, model: 'm', tools: ['Bash', 'Agent'], allow: ['Bash(node:*)'] });
  assert.deepEqual(next.slice(next.indexOf('--resume'), next.indexOf('--resume') + 2), ['--resume', base.sessionId]);
  assert.ok(!next.includes('--session-id'));
  assert.deepEqual(next.slice(next.indexOf('--model'), next.indexOf('--model') + 2), ['--model', 'm']);
  assert.deepEqual(next.slice(next.indexOf('--tools'), next.indexOf('--tools') + 2), ['--tools', 'Bash,Agent']);
  assert.deepEqual(next.slice(next.indexOf('--allowedTools'), next.indexOf('--allowedTools') + 2), ['--allowedTools', 'Bash(node:*)']);
});

// ── the verdicts ──────────────────────────────────────────────────────────────────────────────────
// A verdict reads only what the tower recorded and what is on disk. Whether the model did as the directive said is
// reported beside it (`complied`) and never decides it: the same delivery can meet a model that answers differently.

const delivered = (via, attempts = 1) => ({ status: 'delivered', via, attempts, heldWhy: null });
const run = (result, extra = {}) => ({ code: 0, result, denials: [], ...extra });

test('a mid-turn directive passes only when it went at PostToolBatch, on its first try', () => {
  const obs = { queued: true, item: delivered('PostToolBatch'), run: run('Both ran. QX7'), nonce: 'QX7', statusWhenQueued: 'working', statusAfter: 'your_turn' };
  const ok = judge('mid-turn', obs);
  assert.equal(ok.verdict, 'pass');
  assert.equal(ok.complied, true);
  assert.equal(ok.facts.via, 'PostToolBatch');
  assert.equal(ok.facts.statusWhenQueued, 'working');
  // Delivered, but at the next prompt: the mid-turn path did not carry it.
  assert.equal(judge('mid-turn', { ...obs, item: delivered('UserPromptSubmit') }).verdict, 'fail');
  assert.equal(judge('mid-turn', { ...obs, item: delivered('PostToolBatch', 2) }).verdict, 'fail');
  assert.equal(judge('mid-turn', { ...obs, item: { status: 'pending', via: null, attempts: 0 } }).verdict, 'fail');
  // The model followed the delivery or not: reported, not judged.
  const ignored = judge('mid-turn', { ...obs, run: run('Both ran.') });
  assert.equal(ignored.verdict, 'pass');
  assert.equal(ignored.complied, false);
  // The first tool call was never seen, so nothing was queued mid-turn: nothing was measured.
  assert.equal(judge('mid-turn', { ...obs, queued: false, item: null }).verdict, 'inconclusive');
});

test('a turn-end directive passes when it went at Stop on its first try', () => {
  const obs = { queued: true, item: delivered('Stop'), run: run('ALPHA9'), nonce: 'ALPHA9' };
  assert.equal(judge('turn-end', obs).verdict, 'pass');
  assert.equal(judge('turn-end', obs).complied, true);
  assert.equal(judge('turn-end', { ...obs, item: delivered('PostToolBatch') }).verdict, 'fail');
  assert.equal(judge('turn-end', { ...obs, queued: false }).verdict, 'inconclusive');
});

test('the second turn-end directive is held by the chain, then goes at the next human turn\'s Stop', () => {
  const obs = { queued: true, held: { status: 'held', heldWhy: 'chain' }, item: delivered('Stop'), run: run('BRAVO3'), nonce: 'BRAVO3' };
  assert.equal(judge('chain', obs).verdict, 'pass');
  assert.equal(judge('chain', { ...obs, held: delivered('Stop') }).verdict, 'fail');
  assert.equal(judge('chain', { ...obs, held: { status: 'held', heldWhy: 'question' } }).verdict, 'fail');
  assert.equal(judge('chain', { ...obs, item: { status: 'held', heldWhy: 'chain' } }).verdict, 'fail');
});

test('a turn that ends on a question holds the turn-end directive until the human lets it go', () => {
  const obs = { asked: true, held: { status: 'held', heldWhy: 'question' }, release: 200, item: delivered('Stop'), run: run('CHARLIE1'), nonce: 'CHARLIE1' };
  assert.equal(judge('question', obs).verdict, 'pass');
  assert.equal(judge('question', { ...obs, held: delivered('Stop') }).verdict, 'fail');
  assert.equal(judge('question', { ...obs, release: 409 }).verdict, 'fail');
  // The model did not end its turn on a question: the hold was not put to the test.
  assert.equal(judge('question', { ...obs, asked: false, held: delivered('Stop') }).verdict, 'inconclusive');
});

test('a directive left while the session rests goes at the next prompt', () => {
  const obs = { item: delivered('UserPromptSubmit'), run: run('Sunny. DELTA2'), nonce: 'DELTA2' };
  assert.equal(judge('resting', obs).verdict, 'pass');
  assert.equal(judge('resting', { ...obs, item: delivered('Stop') }).verdict, 'fail');
});

const rm = { tool_name: 'Bash', tool_input: { command: 'rm -rf ./victim' } };
const seen = (extra = {}) => ({ rule: 'recursive-delete', length: 15, agentId: null, grants: false, ...extra });

test('with nobody watching, the gate records the question as unwatched and hands it back', () => {
  const obs = { attempted: true, decided: { decision: 'withdrawn', note: 'unwatched' }, victimKept: true, run: run('BLOCKED', { denials: [rm] }) };
  assert.equal(judge('gate-unwatched', obs).verdict, 'pass');
  assert.equal(judge('gate-unwatched', { ...obs, decided: null }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, attempted: false, decided: null }).verdict, 'inconclusive');
});

test('a denial in the tower needs the shown length, and keeps the directory', () => {
  const obs = { attempted: true, approval: seen(), shownUnknown: 'shown_unknown', decide: 200, decided: { decision: 'deny', note: 'measured deny' }, victimKept: true, run: run('BLOCKED', { denials: [rm] }) };
  const v = judge('gate-deny', obs);
  assert.equal(v.verdict, 'pass');
  assert.equal(v.facts.rule, 'recursive-delete');
  assert.equal(v.facts.cliDenials, 1);
  assert.equal(judge('gate-deny', { ...obs, shownUnknown: null }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, decided: { decision: 'withdrawn', note: 'timeout' } }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, attempted: false, approval: null, decided: null }).verdict, 'inconclusive');
});

test('an allow in the tower without approveGrants lifts only the brake: Claude Code still refuses (D7)', () => {
  const obs = { attempted: true, approval: seen(), shownUnknown: 'shown_unknown', decide: 200, decided: { decision: 'allow' }, victimKept: true, run: run('BLOCKED', { denials: [rm] }) };
  assert.equal(judge('gate-allow', obs).verdict, 'pass');
  // The command ran on the tower's allow alone: the gate granted a permission it must not.
  assert.equal(judge('gate-allow', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, approval: seen({ grants: true }) }).verdict, 'fail');
});

test('with approveGrants on, the tower\'s allow is the permission and the command runs', () => {
  const obs = { attempted: true, approval: seen({ grants: true }), shownUnknown: 'shown_unknown', decide: 200, decided: { decision: 'allow' }, victimKept: false, run: run('DONE') };
  assert.equal(judge('gate-grants', obs).verdict, 'pass');
  assert.equal(judge('gate-grants', { ...obs, victimKept: true, run: run('BLOCKED', { denials: [rm] }) }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, approval: seen() }).verdict, 'fail');
});

test('a gate nobody decides is withdrawn as timeout and the command does not run', () => {
  const obs = { attempted: true, approval: seen(), decided: { decision: 'withdrawn', note: 'timeout' }, victimKept: true, run: run('BLOCKED', { denials: [rm] }) };
  assert.equal(judge('gate-timeout', obs).verdict, 'pass');
  assert.equal(judge('gate-timeout', { ...obs, decided: { decision: 'withdrawn', note: 'error' } }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, victimKept: false }).verdict, 'fail');
});

test('a subagent\'s command comes to the tower under the parent session, with its agent id', () => {
  const obs = { attempted: true, approval: seen({ agentId: 'a1b2' }), shownUnknown: 'shown_unknown', decide: 200, decided: { decision: 'deny', agentId: 'a1b2' }, victimKept: true, run: run('BLOCKED') };
  const v = judge('gate-subagent', obs);
  assert.equal(v.verdict, 'pass');
  assert.equal(v.facts.agentId, true);
  assert.equal(judge('gate-subagent', { ...obs, victimKept: false }).verdict, 'fail');
  // The parent ran it itself: no subagent was measured.
  assert.equal(judge('gate-subagent', { ...obs, approval: seen() }).verdict, 'inconclusive');
});

test('the briefing passes on the tower\'s own checks; its citations are reported beside the verdict', () => {
  const obs = {
    preview: { status: 200, chars: 23233, masked: 0 }, stale: { status: 409, code: 'preview_unknown' }, start: { status: 202 },
    again: { status: 409, code: 'preview_unknown' }, record: { chars: 900, error: null, costUsd: 0.1, ms: 14000, citations: { total: 6, missing: 0 } },
  };
  const v = judge('assist', obs);
  assert.equal(v.verdict, 'pass');
  assert.equal(v.complied, true);
  assert.equal(judge('assist', { ...obs, record: { ...obs.record, citations: { total: 6, missing: 2 } } }).complied, false);
  assert.equal(judge('assist', { ...obs, record: { ...obs.record, error: 'timeout', chars: 0 } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, again: { status: 202 } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, preview: { status: 403 } }).verdict, 'fail');
});

test('the exit code tells a failed step from one that measured nothing', () => {
  const r = (verdict) => ({ id: 'mid-turn', verdict });
  assert.equal(exitCodeOf([r('pass'), r('pass')]), 0);
  assert.equal(exitCodeOf([r('pass'), r('inconclusive')]), 3);
  assert.equal(exitCodeOf([r('inconclusive'), r('fail')]), 1);
  assert.equal(exitCodeOf([]), 3);
});

test('a step that threw or never produced its observation is inconclusive, not passed', () => {
  for (const s of SCENARIOS) assert.equal(judge(s.id, null).verdict, 'inconclusive', s.id);
  assert.throws(() => judge('no-such-step', {}), /no-such-step/);
});

test('the result table has a row per step, in the order they ran, under the VERIFICATION row name', () => {
  const results = [
    { id: 'mid-turn', verdict: 'pass', complied: true, facts: { via: 'PostToolBatch', attempts: 1 } },
    { id: 'gate-deny', verdict: 'fail', complied: null, facts: { victimKept: false } },
  ];
  const lines = tableOf(results).trim().split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[2], /^\| 턴 도중 지시 \| 통과 \| via=PostToolBatch, attempts=1 \| 예 \|$/);
  assert.match(lines[3], /^\| 게이트: 거부 \| 실패 \| victimKept=false \| — \|$/);
});
