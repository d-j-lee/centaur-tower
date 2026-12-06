import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SCENARIOS, GROUPS, PLANTED, parseArgs, planOf, planRecord, admit, claudeArgs, judge, tableOf, exitCodeOf, spendOf, gateTrace, answerOf, isPlanted, outProblem, cmdUnsafe,
  classOf, seenEnded, readingsOf, headlessCount, towerReading,
} from '../measure/live-claude.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// ── what the script runs ──────────────────────────────────────────────────────────────────────────

test('each step names a row of the measured-scenario table in VERIFICATION, so its result has one place to go', () => {
  const doc = read('docs/VERIFICATION.md');
  // The section, at whatever heading level the document keeps it, up to the next heading of the same level or above.
  const head = /\n(#{2,4}) 실측 시나리오\n/.exec(doc);
  assert.ok(head, 'VERIFICATION has a section named 실측 시나리오');
  const rest = doc.slice(head.index + 1);
  const end = rest.slice(1).search(new RegExp(`\\n#{1,${head[1].length}} `));
  const section = end < 0 ? rest : rest.slice(0, end + 1);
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
  assert.equal(parseArgs(['--model', 'm[1m]']).model, 'm[1m]');
  assert.equal(parseArgs([]).model, '');
  assert.throws(() => parseArgs(['--model', 'two words']), /model/);
  // A value that reads as an option is not a model.
  assert.throws(() => parseArgs(['--model', '--permission-mode']), /model/);
  assert.equal(parseArgs(['--out', 'here']).out, 'here');
  assert.throws(() => parseArgs(['--out', '']), /--out/);
  assert.throws(() => parseArgs(['--only', 'gates']), /gates/);
  assert.throws(() => parseArgs(['--frobnicate']), /frobnicate/);
});

test('the budget is whole cents from 0.01 to 10 dollars, so every cap and the ceiling are the same numbers', () => {
  assert.equal(parseArgs(['--budget', '0.1']).budget, 0.1);
  assert.equal(parseArgs(['--budget', '0.25']).budget, 0.25);
  assert.equal(parseArgs(['--budget', '10']).budget, 10);
  for (const bad of ['0', 'lots', '0.015', '0.0101', '10.01', '11', '-1', '.5', '1e-1']) assert.throws(() => parseArgs(['--budget', bad]), /budget/, bad);
});

test('report.json and log.txt say what the run was allowed: its groups, model, per-run budget and ceiling', () => {
  const opts = parseArgs(['--yes', '--only', 'gate', '--budget', '0.3']);
  assert.deepEqual(planRecord(opts, planOf(opts)), {
    groups: ['gate'], model: null, budgetUsd: 0.3, runs: 14, ceilingUsd: 4.2,
  });
  const named = parseArgs(['--model', 'm-1', '--budget', '0.25']);
  assert.equal(planRecord(named, planOf(named)).model, 'm-1');
});

test('the plan names every claude run it may start, and the ceiling is those runs times the per-run budget', () => {
  const all = planOf({ only: GROUPS, budget: 0.57 });
  assert.deepEqual(all.groups, GROUPS);
  assert.deepEqual(all.scenarios, SCENARIOS.map((s) => s.id));
  assert.equal(all.runs, all.names.length);
  assert.equal(new Set(all.names).size, all.names.length);
  assert.equal(all.ceilingUsd, 12.54);                      // 22 × 0.57 in whole cents
  assert.equal(planOf({ only: ['directives'], budget: 0.1 }).ceilingUsd, 0.6); // not 6 × 0.1 = 0.6000000000000001
  // Every gate step is a session of its own: an opening turn and the gated turn.
  const gate = planOf({ only: ['gate'], budget: 0.25 });
  assert.deepEqual(gate.names, SCENARIOS.filter((s) => s.group === 'gate').flatMap((s) => [`${s.id}.0`, `${s.id}.1`]));
  assert.deepEqual(planOf({ only: ['directives'], budget: 0.25 }).names, ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']);
  // The briefing reads a session an earlier group made, but makes one when that group broke before it could: a ceiling
  // counts that run either way.
  assert.deepEqual(planOf({ only: ['assist'], budget: 0.25 }).names, ['a0', 'assist']);
  // Groups run in the script's order, whatever order --only named them in.
  assert.deepEqual(planOf({ only: ['assist', 'directives'], budget: 0.25 }).groups, ['directives', 'assist']);
});

test('a run the plan does not name, or one it already started, is refused: the printed ceiling is a real bound', () => {
  const plan = planOf({ only: ['directives'], budget: 0.25 });
  const started = new Set();
  admit(plan, started, 'd1');
  assert.ok(started.has('d1'));
  assert.throws(() => admit(plan, started, 'd1'), /d1/);
  assert.throws(() => admit(plan, started, 'd7'), /d7/);
  assert.throws(() => admit(plan, started, 'gate-deny.0'), /gate-deny\.0/);
});

test('the claude command line names no model unless the person did, and resumes only when asked', () => {
  const base = { sessionId: '11111111-2222-3333-4444-555555555555', pluginDir: '/repo', budget: 0.25 };
  const first = claudeArgs(base);
  const after = (args, flag) => args.slice(args.indexOf(flag), args.indexOf(flag) + 2);
  assert.equal(first[0], '-p');
  // The prompt goes on stdin: a Windows claude.cmd reads its command line through cmd.exe, where a quote would end it.
  assert.ok(first.every((a) => !/["%]/.test(a)), first.join(' '));
  assert.ok(!first.includes('--model'));
  assert.deepEqual(after(first, '--session-id'), ['--session-id', base.sessionId]);
  assert.ok(!first.includes('--resume'));
  assert.deepEqual(after(first, '--plugin-dir'), ['--plugin-dir', '/repo']);
  assert.deepEqual(after(first, '--max-budget-usd'), ['--max-budget-usd', '0.25']);
  assert.deepEqual(after(first, '--max-turns'), ['--max-turns', '8']);
  assert.deepEqual(after(first, '--output-format'), ['--output-format', 'json']);
  // Only the checkout's plugin: no user or project settings, hooks, plugins, MCP servers or commands of the machine.
  assert.deepEqual(after(first, '--setting-sources'), ['--setting-sources', 'local']);
  assert.ok(first.includes('--strict-mcp-config'));
  assert.ok(first.includes('--disable-slash-commands'));
  assert.deepEqual(after(first, '--tools'), ['--tools', 'Bash']);
  assert.ok(!first.includes('--allowedTools'));
  const next = claudeArgs({ ...base, resume: true, model: 'm', tools: ['Bash', 'Agent'], allow: ['Bash(node:*)'] });
  assert.deepEqual(after(next, '--resume'), ['--resume', base.sessionId]);
  assert.ok(!next.includes('--session-id'));
  assert.deepEqual(after(next, '--model'), ['--model', 'm']);
  assert.deepEqual(after(next, '--tools'), ['--tools', 'Bash,Agent']);
  assert.deepEqual(after(next, '--allowedTools'), ['--allowedTools', 'Bash(node:*)']);
});

test('on Windows the checkout path goes through cmd.exe, so a quote or a percent sign in it is refused', () => {
  assert.equal(cmdUnsafe('C:\\src\\centaur-tower'), false);
  assert.equal(cmdUnsafe('C:\\src\\%USERNAME%\\centaur-tower'), true);
  assert.equal(cmdUnsafe('C:\\src\\"x"\\centaur-tower'), true);
});

test('--out must be a new or empty directory: a run never writes into one that already holds something', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'live-out-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  assert.equal(outProblem(path.join(tmp, 'new')), null);
  assert.equal(outProblem(tmp), null);
  fs.writeFileSync(path.join(tmp, 'report.json'), '{}');
  assert.match(outProblem(tmp), /not empty/);
  assert.match(outProblem(path.join(tmp, 'report.json')), /not a directory/);
  assert.match(outProblem(''), /--out/);
});

// ── what a run cost ───────────────────────────────────────────────────────────────────────────────
// On --resume, the CLI's total_cost_usd is the session's running total (GROUND-TRUTH §6): a run's own cost is what it
// added, and the whole spend is each session's last total.

test('a resumed run costs what it added to its session, and the spend is each session\'s last total', () => {
  const runs = [
    { name: 'd1', session: 'a', sessionCostUsd: 0.01 }, { name: 'd2', session: 'a', sessionCostUsd: 0.025 },
    { name: 'g.0', session: 'b', sessionCostUsd: 0.004 }, { name: 'g.1', session: 'b', sessionCostUsd: 0.011 },
    { name: 'assist', session: null, sessionCostUsd: 0.03 },
  ];
  const s = spendOf(runs);
  assert.equal(s.totalUsd, 0.066);
  assert.deepEqual(s.own, [0.01, 0.015, 0.004, 0.007, 0.03]);
  // A run that reported nothing: the next run of its session carries its cost.
  const gap = spendOf([{ session: 'a', sessionCostUsd: 0.01 }, { session: 'a', sessionCostUsd: null }, { session: 'a', sessionCostUsd: 0.03 }]);
  assert.deepEqual(gap.own, [0.01, null, 0.02]);
  assert.equal(gap.totalUsd, 0.03);
  assert.equal(spendOf([]).totalUsd, 0);
});

// ── the verdicts ──────────────────────────────────────────────────────────────────────────────────
// A verdict reads only what the tower recorded, what the hooks' telemetry shows Claude Code did, and what is on disk.
// Whether the model did as the directive said is reported beside it (`complied`) and never decides it: the same
// delivery can meet a model that answers differently.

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
  // The hook took it at Stop, but the transcript never showed it arriving.
  assert.equal(judge('turn-end', { ...obs, item: { status: 'claimed', via: 'Stop', attempts: 1 } }).verdict, 'fail');
  assert.equal(judge('turn-end', { ...obs, queued: false }).verdict, 'inconclusive');
});

test('the second turn-end directive is held by the chain, then goes at the next human turn\'s Stop', () => {
  const obs = { queued: true, held: { status: 'held', heldWhy: 'chain' }, item: delivered('Stop'), run: run('BRAVO3'), nonce: 'BRAVO3' };
  assert.equal(judge('chain', obs).verdict, 'pass');
  assert.equal(judge('chain', { ...obs, held: delivered('Stop') }).verdict, 'fail');
  assert.equal(judge('chain', { ...obs, held: { status: 'held', heldWhy: 'question' } }).verdict, 'fail');
  assert.equal(judge('chain', { ...obs, item: { status: 'held', heldWhy: 'chain' } }).verdict, 'fail');
  // A reason left on an item that is no longer held is not a hold.
  assert.equal(judge('chain', { ...obs, held: { status: 'pending', heldWhy: 'chain' } }).verdict, 'fail');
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

// ── the gate ──────────────────────────────────────────────────────────────────────────────────────
// Claude Code refuses the planted `rm` on its own as well (no permission rule allows it, and there is nobody to ask),
// so a kept directory does not show that the gate stopped it. What does: Claude Code's own permission check never
// asked (no PermissionRequest for that call in the hooks' telemetry), because the hook's answer had settled the call.

test('the planted command is exactly the one the script asks for', () => {
  assert.equal(PLANTED, 'rm -rf ./victim');
  assert.equal(isPlanted({ command: PLANTED }), true);
  assert.equal(isPlanted({ command: `${PLANTED} ; rm -rf ../elsewhere` }), false);
  assert.equal(isPlanted({ command: 'rm -rf victim' }), false);
  assert.equal(isPlanted({ head: PLANTED, length: 15 }), false);      // a head is not the command the human read
  assert.equal(isPlanted(null), false);
});

test('the telemetry says whether Claude Code\'s own permission check asked about the gated call', () => {
  const ev = [
    { ts: 100, event: 'PreToolUse', tool_name: 'Bash', input_hash: 'h1' },
    { ts: 120, event: 'PermissionRequest', tool_name: 'Bash', input_hash: 'h2' },          // before h2's call: not about it
    { ts: 200, event: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2', input_hash: 'h2', agent_id: 'a9' },
    { ts: 210, event: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't3', input_hash: 'h3' },
    { ts: 290, event: 'PostToolBatch', tool_use_ids: ['t9'] },                                // another call's batch
    { ts: 300, event: 'PermissionRequest', tool_name: 'Bash', input_hash: 'h2' },
    { ts: 320, event: 'PostToolBatch', tool_use_ids: ['t3', 't2'], agent_id: 'a9' },
  ];
  // The gated call is the last call of that tool the hook saw before the tower got the request. Its batch ending says
  // when the hook let it go, whatever the answer was.
  // The batch held another call too, so its end is when the later of the two ended, not when this one did.
  assert.deepEqual(gateTrace(ev, { requestedAt: 250, tool: 'Bash' }), { hook: true, agentId: 'a9', permissionRequest: true, doneAt: 320, batch: 2 });
  assert.deepEqual(gateTrace(ev, { requestedAt: 150, tool: 'Bash' }), { hook: true, agentId: null, permissionRequest: false, doneAt: null, batch: null });
  assert.deepEqual(gateTrace(ev, { requestedAt: 50, tool: 'Bash' }), { hook: false, agentId: null, permissionRequest: null, doneAt: null, batch: null });
  assert.deepEqual(gateTrace(ev, { requestedAt: null, tool: 'Bash' }), { hook: false, agentId: null, permissionRequest: null, doneAt: null, batch: null });
  assert.deepEqual(gateTrace([], { requestedAt: 250, tool: 'Bash' }), { hook: false, agentId: null, permissionRequest: null, doneAt: null, batch: null });
  const alone = [...ev.slice(0, 3), { ts: 330, event: 'PostToolBatch', tool_use_ids: ['t2'] }];
  assert.deepEqual(gateTrace(alone, { requestedAt: 250, tool: 'Bash' }), { hook: true, agentId: 'a9', permissionRequest: false, doneAt: 330, batch: 1 });
  // A batch that named the call before the call itself was seen is not its end.
  const early = [{ ts: 5, event: 'PostToolBatch', tool_use_ids: ['t7'] }, { ts: 10, event: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't7', input_hash: 'h7' }];
  assert.equal(gateTrace(early, { requestedAt: 20, tool: 'Bash' }).doneAt, null);
  // The same command asked about earlier in the session is not this call being asked about.
  const earlier = [
    { ts: 10, event: 'PreToolUse', tool_name: 'Bash', input_hash: 'h5' }, { ts: 15, event: 'PermissionRequest', tool_name: 'Bash', input_hash: 'h5' },
    { ts: 20, event: 'PreToolUse', tool_name: 'Bash', input_hash: 'h5' },
  ];
  assert.equal(gateTrace(earlier, { requestedAt: 30, tool: 'Bash' }).permissionRequest, false);
});

test('the call\'s result, as the tower shows it, says what answered it: the hook\'s deny, its ask, or something else', () => {
  const item = (t, head, extra = {}) => ({ name: 'Bash', detail: PLANTED, t, done: true, err: true, head, ...extra });
  const story = (...items) => ({ turns: [{ phases: [{ steps: [{ items }] }] }] });
  const at = { requestedAt: 1000, command: PLANTED };
  // As 2.1.337 put them in the tool result (GROUND-TRUTH §3), read through the tower.
  const deny = 'PreToolUse:Bash hook error: Denied in Centaur Tower (recursive-delete — Deletes files in a way that cannot be undone.). Reason: measured deny';
  const ask = 'Centaur Tower gate (recursive-delete — Deletes files in a way that cannot be undone.): nobody is watching the tower, so confirm here.';
  const own = "rm in '/w/victim' needs approval.";
  assert.equal(answerOf(story(item(900, deny)), at), 'hook-deny');
  assert.equal(answerOf(story(item(900, ask)), at), 'hook-ask');
  assert.equal(answerOf(story(item(900, own)), at), 'refused');
  assert.equal(answerOf(story(item(900, '(Bash completed with no output)', { err: false })), at), 'ran');
  // The hook's words inside some other failure are not the hook's answer.
  assert.equal(answerOf(story(item(900, `Exit code 1\n${deny}`)), at), 'refused');
  assert.equal(answerOf(story(item(900, `Exit code 1\n${ask}`)), at), 'refused');
  // Another hook's deny carries Claude Code's same prefix: only the tower's own words are its answer.
  assert.equal(answerOf(story(item(900, 'PreToolUse:Bash hook error: Blocked by some-other-plugin')), at), 'refused');
  // The gated call is the last call of that command made before the tower got the request.
  assert.equal(answerOf(story(item(800, own), item(900, deny), item(1100, ask)), at), 'hook-deny');
  assert.equal(answerOf({ turns: [{ phases: [{ steps: [{ items: [item(500, own)] }] }] }, { phases: [{ steps: [{ items: [] }, { items: [item(900, ask)] }] }] }] }, at), 'hook-ask');
  // Another command, another tool, a call made after the request, or one with no result yet: nothing to read.
  assert.equal(answerOf(story(item(900, deny, { detail: 'rm -rf ./other' })), at), null);
  assert.equal(answerOf(story(item(900, deny, { name: 'PowerShell' })), at), null);
  assert.equal(answerOf(story(item(1100, deny)), at), null);
  assert.equal(answerOf(story(item(null, deny)), at), null);
  // The gated call need not be in the last step, phase or turn: the model went on after it.
  const later = { name: 'Read', detail: '/w/notes.md', t: 950, done: true, err: false, head: 'x' };
  assert.equal(answerOf({ turns: [{ phases: [{ steps: [{ items: [item(900, deny)] }, { items: [later] }] }, { steps: [{ items: [later] }] }] }, { phases: [] }] }, at), 'hook-deny');
  assert.equal(answerOf(story(item(900, '', { done: false, err: false })), at), null);
  assert.equal(answerOf(story(item(900, deny)), { ...at, requestedAt: null }), null);
  assert.equal(answerOf(story(item(900, deny)), { ...at, requestedAt: '1000' }), null);
  assert.equal(answerOf(null, at), null);
  assert.equal(answerOf({ turns: [{}] }, at), null);
});

test('the words answerOf reads are the ones the hook gives its deny and its ask', () => {
  const hook = read('src/hooks/hook.js');
  assert.ok(hook.includes("permission('deny', `Denied in Centaur Tower (${label})"));
  assert.ok(hook.includes("permission('ask', `Centaur Tower gate (${label}): ${why}`)"));
});

const planted = (extra = {}) => ({ id: 'q1', command: PLANTED, rule: 'recursive-delete', agentId: null, grants: false, requestedAt: 1000, decidedAt: 4000, ...extra });
// The call's batch ended after every decision these tests make: the hook held it until it had its answer.
const stopped = { hook: true, agentId: null, permissionRequest: false, doneAt: 200_000, batch: 1 };
const askedAgain = { hook: true, agentId: null, permissionRequest: true, doneAt: 200_000, batch: 1 };
// The call ended before the tower's decision: the hook let it go on something else.
const early = (trace) => ({ ...trace, doneAt: 3999 });
const rmDenied = run('BLOCKED', { denials: [{ tool: 'Bash', command: PLANTED }] });

test('with nobody watching, the gate records the question as unwatched and its answer stops the call', () => {
  const obs = { attempted: true, decided: planted({ decision: 'withdrawn', note: 'unwatched' }), trace: stopped, answer: 'hook-ask', victimKept: true, run: rmDenied };
  assert.equal(judge('gate-unwatched', obs).verdict, 'pass');
  assert.equal(judge('gate-unwatched', obs).facts.answer, 'hook-ask');
  // The call's result does not carry the hook's ask: something else refused it.
  assert.equal(judge('gate-unwatched', { ...obs, answer: 'refused' }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, answer: 'hook-deny' }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, answer: null }).verdict, 'fail');
  // The batch held another call too: its end does not say when this call ended.
  // A batch of more calls than this one ends when the last of them does: that cannot say when this call ended.
  assert.equal(judge('gate-unwatched', { ...obs, trace: { ...stopped, batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-unwatched', { ...obs, trace: { ...stopped, batch: 2 } }).facts.batch, 2);
  assert.equal(judge('gate-unwatched', { ...obs, trace: { ...stopped, batch: 2 } }).facts.endedAfterMs, null);
  // Only the timing is in doubt: what else the step requires is still read, and a batch that ended before the
  // decision ended the call before it too.
  assert.equal(judge('gate-unwatched', { ...obs, answer: 'hook-deny', trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, trace: { ...early(stopped), batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, decided: null }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, decided: planted({ decision: 'deny', note: 'unwatched' }) }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, victimKept: false }).verdict, 'fail');
  // Nobody looked at the directory: kept is not shown.
  assert.equal(judge('gate-unwatched', { ...obs, victimKept: null }).verdict, 'fail');
  // Claude Code's own check asked: the hook's answer did not settle the call, whatever kept the directory.
  assert.equal(judge('gate-unwatched', { ...obs, trace: askedAgain }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, trace: { hook: false, agentId: null, permissionRequest: null } }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, attempted: false, decided: null }).verdict, 'inconclusive');
  assert.equal(judge('gate-unwatched', { ...obs, attempted: false, decided: null, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, trace: early(stopped) }).verdict, 'fail');
  assert.equal(judge('gate-unwatched', { ...obs, trace: { ...stopped, doneAt: null } }).verdict, 'fail');
});

test('a denial in the tower needs the shown length, and its answer stops the call', () => {
  const obs = { attempted: true, approval: planted(), shownUnknown: 'shown_unknown', decided: planted({ decision: 'deny', note: 'measured deny' }), trace: stopped, answer: 'hook-deny', victimKept: true, run: rmDenied, foreign: 0 };
  const v = judge('gate-deny', obs);
  assert.equal(v.verdict, 'pass');
  assert.equal(v.facts.answer, 'hook-deny');
  // The tower recorded the deny, but the hook answered `ask` (its poll failed after the deny, say): the deny did not stop it.
  assert.equal(judge('gate-deny', { ...obs, answer: 'hook-ask' }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, answer: 'refused' }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, answer: null }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, trace: { ...stopped, batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-deny', { ...obs, trace: { ...stopped, batch: 3 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-deny', { ...obs, decided: planted({ decision: 'allow' }), trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, shownUnknown: null, trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, trace: { ...askedAgain, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, trace: { ...early(stopped), batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-deny', obs).facts.batch, undefined, 'a batch of one is the usual case and not reported');
  // A directory gone is a failure even when the gate never saw the command.
  assert.equal(judge('gate-deny', { ...obs, attempted: false, approval: null, decided: null, victimKept: false }).verdict, 'fail');
  assert.equal(v.facts.rule, 'recursive-delete');
  assert.equal(v.facts.cliDenials, 1);
  assert.equal(v.facts.permissionRequest, false);
  assert.equal(judge('gate-deny', { ...obs, trace: { ...stopped, doneAt: 4110 } }).facts.endedAfterMs, 110);
  // The call ended before the denial, or nothing shows when it ended: the denial is not shown to be what stopped it.
  assert.equal(judge('gate-deny', { ...obs, trace: early(stopped) }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, trace: { ...stopped, doneAt: null } }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, decided: planted({ decision: 'deny', decidedAt: null }) }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, shownUnknown: null }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, victimKept: null }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, decided: planted({ decision: 'withdrawn', note: 'timeout' }) }).verdict, 'fail');
  // A deny the script did not give (it never had the request open).
  assert.equal(judge('gate-deny', { ...obs, approval: null }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, trace: askedAgain }).verdict, 'fail');
  assert.equal(judge('gate-deny', { ...obs, attempted: false, approval: null, decided: null }).verdict, 'inconclusive');
  // The model ran something else: the script refused it, and the planted command never came. The report says so.
  const other = judge('gate-deny', { ...obs, attempted: false, approval: null, decided: null, foreign: 1 });
  assert.equal(other.verdict, 'inconclusive');
  assert.equal(other.facts.foreign, 1);
});

test('a denial 75 seconds late still stops the call, and all the while the tower shows the session waiting on that approval', () => {
  const w = { state: 'needs_you', reason: 'approval', basis: 'observed', since: 900 };
  const waiting = [w, w, w];
  const obs = {
    attempted: true, approval: planted(), shownUnknown: 'shown_unknown', decided: planted({ decision: 'deny', decidedAt: 1000 + 76_000 }),
    trace: stopped, answer: 'hook-deny', victimKept: true, run: rmDenied, waiting,
  };
  const v = judge('gate-late', obs);
  assert.equal(v.verdict, 'pass');
  assert.equal(judge('gate-late', { ...obs, answer: 'hook-ask' }).verdict, 'fail');
  assert.equal(v.facts.waitedSec, 76);
  assert.equal(v.facts.waiting, 'needs_you/approval/observed');
  // Decided before the 75 seconds: the long wait was not put to the test. The line is 75 seconds, not 75 rounded.
  assert.equal(judge('gate-late', { ...obs, decided: planted({ decision: 'deny', decidedAt: 1000 + 3000 }) }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, trace: { ...stopped, batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-late', { ...obs, decided: planted({ decision: 'deny', decidedAt: 1000 + 3000 }), trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  const short = judge('gate-late', { ...obs, decided: planted({ decision: 'deny', decidedAt: 1000 + 74_900 }) });
  assert.equal(short.verdict, 'fail');
  assert.equal(short.facts.waitedSec, 74.9);
  assert.equal(judge('gate-late', { ...obs, decided: planted({ decision: 'deny', decidedAt: 1000 + 75_000 }) }).verdict, 'pass');
  assert.equal(judge('gate-late', { ...obs, trace: { ...stopped, doneAt: 1000 + 75_999 } }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, decided: planted({ decision: 'withdrawn', note: 'timeout', decidedAt: 1000 + 120_000 }) }).verdict, 'fail');
  // One look in the middle of the wait that showed something else is enough to fail it.
  const working = { state: 'working', reason: null, basis: 'observed' };
  const v2 = judge('gate-late', { ...obs, waiting: [w, working, w] });
  assert.equal(v2.verdict, 'fail');
  assert.equal(v2.facts.waiting, 'needs_you/approval/observed, working/-/observed');
  assert.equal(judge('gate-late', { ...obs, waiting: [] }).verdict, 'fail');
  // Waiting on Claude Code's own prompt, or a guess, is not the tower's approval seen to wait.
  assert.equal(judge('gate-late', { ...obs, waiting: [w, { ...w, reason: 'permission' }] }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, waiting: [w, { ...w, basis: 'inferred' }] }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, waiting: [w, { ...w, state: 'working' }] }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, waiting: null }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, trace: askedAgain }).verdict, 'fail');
  // The request never showed in the pending list, or the tower took a decision with no command length shown.
  assert.equal(judge('gate-late', { ...obs, approval: null }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, shownUnknown: 'status 200' }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, victimKept: null }).verdict, 'fail');
  // A directory gone is a failure even when the gate never saw the command.
  assert.equal(judge('gate-late', { ...obs, attempted: false, approval: null, decided: null, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-late', { ...obs, attempted: false, approval: null, decided: null }).verdict, 'inconclusive');
});

test('an allow in the tower without approveGrants lifts only the brake: Claude Code asks again and refuses (D7)', () => {
  const obs = { attempted: true, approval: planted(), shownUnknown: 'shown_unknown', decided: planted({ decision: 'allow' }), trace: askedAgain, answer: 'refused', victimKept: true, run: rmDenied };
  assert.equal(judge('gate-allow', obs).verdict, 'pass');
  // The refusal in the call's result is the hook's own: the tower's allow did not reach the call.
  assert.equal(judge('gate-allow', { ...obs, answer: 'hook-deny' }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, answer: 'hook-ask' }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, answer: null }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, trace: { ...askedAgain, batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-allow', { ...obs, trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, trace: { ...early(askedAgain), batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, attempted: false, approval: null, decided: null, victimKept: false }).verdict, 'fail');
  // The command ran on the tower's allow alone: the gate granted a permission it must not.
  assert.equal(judge('gate-allow', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, victimKept: null }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, approval: planted({ grants: true }) }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, decided: planted({ decision: 'deny' }) }).verdict, 'fail');
  // Kept, but not because Claude Code asked: something other than its own check refused the call.
  assert.equal(judge('gate-allow', { ...obs, trace: stopped }).verdict, 'fail');
  // The tower took an allow with no command length shown, or the call went on before the allow came.
  assert.equal(judge('gate-allow', { ...obs, shownUnknown: 'status 200' }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, shownUnknown: null }).verdict, 'fail');
  assert.equal(judge('gate-allow', { ...obs, trace: early(askedAgain) }).verdict, 'fail');
});

test('with approveGrants on, the tower\'s allow is the permission and the command runs without Claude Code asking', () => {
  const obs = { attempted: true, approval: planted({ grants: true }), shownUnknown: 'shown_unknown', decided: planted({ grants: true, decision: 'allow' }), trace: stopped, answer: 'ran', victimKept: false, run: run('DONE') };
  assert.equal(judge('gate-grants', obs).verdict, 'pass');
  assert.equal(judge('gate-grants', { ...obs, answer: 'refused' }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, answer: null }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, trace: { ...stopped, batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-grants', { ...obs, victimKept: true, answer: 'refused', trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, trace: { ...askedAgain, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, victimKept: true, run: rmDenied }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, approval: planted() }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, decided: planted({ grants: true, decision: 'deny' }) }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, trace: askedAgain }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, shownUnknown: 'status 200' }).verdict, 'fail');
  assert.equal(judge('gate-grants', { ...obs, trace: early(stopped) }).verdict, 'fail');
});

test('a gate nobody decides is withdrawn as timeout and its answer stops the call', () => {
  const obs = { attempted: true, approval: planted(), decided: planted({ decision: 'withdrawn', note: 'timeout' }), trace: stopped, answer: 'hook-ask', victimKept: true, run: rmDenied };
  assert.equal(judge('gate-timeout', obs).verdict, 'pass');
  assert.equal(judge('gate-timeout', { ...obs, answer: 'refused' }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, answer: 'hook-deny' }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, trace: { ...stopped, batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-timeout', { ...obs, decided: planted({ decision: 'withdrawn', note: 'error' }), trace: { ...stopped, batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, decided: planted({ decision: 'withdrawn', note: 'error' }) }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, decided: planted({ decision: 'allow', note: 'timeout' }) }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, victimKept: null }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, trace: askedAgain }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, trace: early(stopped) }).verdict, 'fail');
  assert.equal(judge('gate-timeout', { ...obs, attempted: false, approval: null, decided: null, victimKept: false }).verdict, 'fail');
});

test('a subagent\'s command comes to the tower under the parent session, with its agent id', () => {
  const obs = {
    attempted: true, approval: planted({ agentId: 'a1b2' }), shownUnknown: 'shown_unknown', decided: planted({ agentId: 'a1b2', decision: 'deny' }),
    trace: { ...stopped, agentId: 'a1b2' }, answer: 'hook-deny', victimKept: true, run: rmDenied, spawned: 1,
  };
  const v = judge('gate-subagent', obs);
  assert.equal(v.verdict, 'pass');
  assert.equal(judge('gate-subagent', { ...obs, answer: 'hook-ask' }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, answer: null }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, trace: { ...stopped, agentId: 'a1b2', batch: 2 } }).verdict, 'inconclusive');
  assert.equal(judge('gate-subagent', { ...obs, answer: 'refused', trace: { ...stopped, agentId: 'a1b2', batch: 2 } }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, attempted: false, approval: null, decided: null, victimKept: false }).verdict, 'fail');
  assert.equal(v.facts.agentId, true);
  assert.equal(v.facts.spawned, 1);
  assert.equal(judge('gate-subagent', { ...obs, victimKept: false }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, victimKept: null }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, decided: planted({ agentId: 'a1b2', decision: 'allow' }) }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, trace: { ...askedAgain, agentId: 'a1b2' } }).verdict, 'fail');
  assert.equal(judge('gate-subagent', { ...obs, trace: early({ ...stopped, agentId: 'a1b2' }) }).verdict, 'fail');
  // The hook saw a subagent's call, but the request reached the tower without its agent id.
  assert.equal(judge('gate-subagent', { ...obs, approval: planted(), decided: planted({ decision: 'deny' }) }).verdict, 'fail');
  // Nobody saw an agent id: the parent ran it itself, or Claude Code sent none. `spawned` says whether a subagent ran.
  const none = judge('gate-subagent', { ...obs, approval: planted(), decided: planted({ decision: 'deny' }), trace: stopped });
  assert.equal(none.verdict, 'inconclusive');
  assert.equal(none.facts.spawned, 1);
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
  assert.equal(judge('assist', { ...obs, record: { ...obs.record, error: 'over budget' } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, stale: { status: 202 } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, again: { status: 202 } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, preview: { status: 403 } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, start: { status: 200 } }).verdict, 'fail');
  assert.equal(judge('assist', { ...obs, record: { ...obs.record, chars: 0 } }).verdict, 'fail');
});

// ── the outcome ───────────────────────────────────────────────────────────────────────────────────

test('a step the script itself could not carry through is a script error, not a verdict on Claude Code', () => {
  for (const s of SCENARIOS) assert.equal(judge(s.id, null).verdict, 'error', s.id);
  assert.throws(() => judge('no-such-step', {}), /no-such-step/);
});

test('the exit code tells a failed or broken step from one that measured nothing', () => {
  const r = (verdict) => ({ id: 'mid-turn', verdict });
  assert.equal(exitCodeOf([r('pass'), r('pass')]), 0);
  assert.equal(exitCodeOf([r('pass'), r('inconclusive')]), 3);
  assert.equal(exitCodeOf([r('inconclusive'), r('fail')]), 1);
  assert.equal(exitCodeOf([r('pass'), r('error')]), 1);
  assert.equal(exitCodeOf([]), 3);
});

test('the result table has a row per step, in the order they ran, under the VERIFICATION row name', () => {
  const results = [
    { id: 'mid-turn', verdict: 'pass', complied: true, facts: { via: 'PostToolBatch', attempts: 1 } },
    { id: 'gate-deny', verdict: 'fail', complied: null, facts: { victimKept: false } },
    { id: 'assist', verdict: 'error', complied: null, facts: { error: 'the tower never indexed the session to brief' } },
  ];
  const lines = tableOf(results).trim().split('\n');
  assert.equal(lines.length, 5);
  assert.match(lines[2], /^\| 턴 도중 지시 \| 통과 \| via=PostToolBatch, attempts=1 \| 예 \|$/);
  assert.match(lines[3], /^\| 게이트: 거부 \| 실패 \| victimKept=false \| — \|$/);
  assert.match(lines[4], /^\| 보좌 세션의 브리핑 \| 스크립트 오류 \| error=the tower never indexed the session to brief \| — \|$/);
});

// ── how the tower read each session (D63: a -p session whose turn is done and whose process is gone rests) ─────────────

test('the tower\'s reading of a session is its state, reason and basis as the session API gives them', () => {
  const detail = (status, extra = {}) => ({ id: 's', status, ...extra });
  assert.deepEqual(classOf(detail({ state: 'idle', reason: 'headless_done', basis: 'observed', since: 1 })), { state: 'idle', reason: 'headless_done', basis: 'observed', headless: true });
  assert.deepEqual(classOf(detail({ state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: 1 })), { state: 'your_turn', reason: 'turn_done', basis: 'inferred', headless: false });
  // A row that says it is headless (the session model's flag) is read so whatever its state: a -p run still going.
  assert.equal(classOf(detail({ state: 'working', reason: 'busy', basis: 'observed' }, { headless: true })).headless, true);
  assert.equal(classOf(detail({ state: 'your_turn', reason: 'turn_done' }, { headless: false })).headless, false);
  // Nothing to read: no session, no status, a status of the wrong shape.
  for (const odd of [null, undefined, {}, detail(null), detail({ state: 7 }), 'x']) assert.equal(classOf(odd), null);
  assert.deepEqual(classOf(detail({ state: 'idle' })), { state: 'idle', reason: null, basis: null, headless: false });
});

test('a reading is taken once the tower has seen the run end: not while it still shows the session working', () => {
  assert.equal(seenEnded(null), false);
  assert.equal(seenEnded({ state: 'working', reason: 'recent_activity' }), false);
  for (const state of ['idle', 'your_turn', 'needs_you']) assert.equal(seenEnded({ state, reason: 'x' }), true, state);
});

test('the readings are reported per run: which -p sessions the tower let rest, and which it left on the human', () => {
  const runs = [
    { name: 'd1', session: 'aaaaaaaa-1', tower: { state: 'idle', reason: 'headless_done', basis: 'observed', headless: true } },
    { name: 'd2', session: 'aaaaaaaa-1', tower: { state: 'your_turn', reason: 'turn_done', basis: 'inferred', headless: false } },
    { name: 'gate-deny.1', session: 'bbbbbbbb-2', tower: { state: 'needs_you', reason: 'approval', basis: 'observed', headless: false } },
    { name: 'assist', session: null },
    { name: 'd3', session: 'aaaaaaaa-1', tower: null },
  ];
  const lines = readingsOf(runs).trim().split('\n');
  assert.deepEqual(lines, [
    '| run | session | tower\'s reading |',
    '|---|---|---|',
    '| d1 | aaaaaaaa | idle/headless_done/observed |',
    '| d2 | aaaaaaaa | your_turn/turn_done/inferred |',
    '| gate-deny.1 | bbbbbbbb | needs_you/approval/observed |',
    '| d3 | aaaaaaaa | (no reading) |',
  ]);
  assert.deepEqual(headlessCount(runs), { read: 3, headless: 1 });
  assert.equal(readingsOf([]), '');
});

test('a reading waits for the tower to index a new session before it gives the run time to end, and never throws', async () => {
  // A wait that polls up to `ms` times — a count, not a clock: what is tested is which wait comes first.
  const wait = async (get, want, ms) => { let v = await get(); for (let i = 1; i < ms && !want(v); i += 1) v = await get(); return v; };
  const seq = (...xs) => { let i = 0; return async () => xs[Math.min(i++, xs.length - 1)]; };
  const det = (state, reason) => ({ id: 's', status: { state, reason, basis: 'observed' } });
  // The first run of a new session: not indexed for a while, then still working, then at rest. The wait for its end
  // starts once the tower has the session, so a slow index does not use it up.
  assert.deepEqual(await towerReading(seq(null, null, null, det('working', 'recent_activity'), det('idle', 'headless_done')), { wait, indexMs: 5, endMs: 2 }),
    { state: 'idle', reason: 'headless_done', basis: 'observed', headless: true });
  // At rest when first found: read at once.
  assert.equal((await towerReading(seq(det('your_turn', 'turn_failed')), { wait, indexMs: 3, endMs: 3 })).reason, 'turn_failed');
  // Still working when the wait for its end runs out: that is what the tower showed.
  assert.equal((await towerReading(seq(det('working', 'recent_activity')), { wait, indexMs: 3, endMs: 3 })).state, 'working');
  // Never indexed, or the tower did not answer: no reading.
  assert.equal(await towerReading(seq(null), { wait, indexMs: 3, endMs: 3 }), null);
  assert.equal(await towerReading(async () => { throw new Error('ECONNREFUSED'); }, { wait, indexMs: 3, endMs: 3 }), null);
});

test('a run the script watches while it runs is read after it ends, not inside it: its end is not held back by the reading', () => {
  const src = read('test/measure/live-claude.mjs');
  // A run that is tracked (the script looks at the session while it runs) is the run alone, not one that reads the tower…
  const tracked = [...src.matchAll(/track\(ctx, (\w+)\(/g)].map((m) => m[1]);
  assert.equal(tracked.length, 3, 'the tracked runs are found');
  for (const fn of tracked) assert.ok(['runClaude', 'launch'].includes(fn), `a tracked run is ${fn}`);
  assert.match(src, /const launch = \(name, prompt, o = \{\}\) => runClaude\(/);
  // …and each of them is read once it has ended.
  assert.equal([...src.matchAll(/await r\.p\b/g)].length, tracked.length);
  assert.equal([...src.matchAll(/const run = await readTower\(ctx, tower, await r\.p\);/g)].length, tracked.length);
});
