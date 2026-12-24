// How the call a person decided on ended (src/core/outcome.js callOutcome): said only where the transcript says it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, load, growth, T0 } from '../helpers.js';
import { hookClosure, staticImports } from '../../scripts/hook-closure.js';
import { permissionCard } from '../../src/core/answer.js';
import { runOutcome } from '../../src/core/evidence.js';
import { CALL_OUTCOMES, UNSEEN_WHY, callOutcome, findCalls } from '../../src/core/outcome.js';
import { redactDeep } from '../../src/core/redact.js';
import { createSession, ingestLine } from '../../src/core/session.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const PUSH = 'git push --force origin main';
const LIVE = { alive: true, liveSince: T0 - 60_000 };
/** A finished gate request for the last call `f` made; `over` changes it. */
const asked = (f, over = {}) => ({ id: 'apr_1', sessionId: f.id, tool: 'Bash', command: PUSH, segment: PUSH, rule: 'force-push', toolUseId: f.openedLast, agentId: null, requestedAt: T0 + 1000, decidedAt: T0 + 1500, decision: 'allow', ...over });
/** One call of PUSH, answered as `res` says; `over` changes the request. */
const one = (res, over, live = LIVE) => { const f = fake(); f.prompt('push it').tool('Bash', { command: PUSH }, { ms: 5000, ...res }); return callOutcome(asked(f, over), load(f), live); };

test('runOutcome: one word for how a run ended, the first that holds', () => {
  const c = { ok: true, denied: false, background: false, interrupted: false, masked: false };
  assert.deepEqual([
    runOutcome({ ...c, ok: null }), runOutcome({ ...c, ok: false, denied: true, masked: true }), runOutcome({ ...c, background: true, masked: true }), runOutcome({ ...c, interrupted: true, masked: true }),
    runOutcome({ ...c, ok: false, interrupted: true }), runOutcome({ ...c, ok: false, masked: true }), runOutcome(c), runOutcome({ ...c, ok: false }),
  ], ['open', 'denied', 'background', 'cut', 'fail', 'masked', 'pass', 'fail']);
});

test('callOutcome: the closed words, in the order the first that holds is said', () => {
  assert.deepEqual(CALL_OUTCOMES, ['notRun', 'open', 'unseen', 'cut', 'failed', 'launched', 'ended']);
  assert.deepEqual(UNSEEN_WHY, ['agent', 'no_call', 'no_id', 'mismatch', 'ambiguous', 'no_end']);
});

test('callOutcome: each way a call joined by its id can end, observed', () => {
  assert.deepEqual(one({ text: 'ok' }), { what: 'ended', basis: 'observed', line: 1 });
  assert.deepEqual(one({ error: 'Exit code 128\nfatal: rejected' }), { what: 'failed', basis: 'observed', line: 1, exit: 128 });
  assert.deepEqual(one({ error: 'Command timed out after 2m 0s' }), { what: 'failed', basis: 'observed', line: 1 }, 'no number the record does not say');
  assert.deepEqual(one({ error: 'the hook said Exit code 7' }), { what: 'failed', basis: 'observed', line: 1 }, 'a number inside the text is not the exit code');
  assert.deepEqual(one({ text: 'half', interrupted: true }), { what: 'cut', basis: 'observed', line: 1 });
  assert.deepEqual(one({ error: 'half', interrupted: true }), { what: 'cut', basis: 'observed', line: 1 }, 'cut off, whatever else the result is marked');
  assert.deepEqual(one({ error: 'The user doesn\'t want to proceed with this tool use.', denial: 'user-rejected' }), { what: 'notRun', basis: 'observed', line: 1 });
  assert.deepEqual(one({ pending: true }), { what: 'open', basis: 'observed', line: 1 });
});

test('callOutcome: a push the remote rejected, piped to tail, is said to have ended, never to have worked', () => {
  const command = `${PUSH} 2>&1 | tail -5`;
  const f = fake();
  f.prompt('push it').tool('Bash', { command }, { ms: 5000, text: ' ! [rejected] main -> main (stale info)' });
  assert.deepEqual(callOutcome(asked(f, { command }), load(f), LIVE), { what: 'ended', basis: 'observed', line: 1 });
});

test('callOutcome: a call with no result is open only while a live process waits for it', () => {
  const gone = { what: 'unseen', basis: null, line: 1, why: 'no_end' };
  assert.deepEqual(one({ pending: true }, {}, { alive: false, liveSince: null }), gone, 'the process is gone');
  assert.deepEqual(one({ pending: true }, {}, { alive: null, liveSince: null }), gone, 'nobody can tell that it lives');
  assert.deepEqual(one({ pending: true }, {}, { alive: true, liveSince: T0 + 60_000 }), gone, 'closed and opened again: another process');
  const f = fake();
  f.prompt('push it').tool('Bash', { command: PUSH }, { pending: true }).prompt('never mind');
  assert.deepEqual(callOutcome(asked(f), load(f), LIVE), gone, 'the human went on: nobody waits for it');
  const r = fake();
  r.prompt('push it').tool('Bash', { command: PUSH }, { pending: true }).restart([]);
  assert.deepEqual(callOutcome(asked(r), load(r), LIVE), gone, 'before the last restart');
});

test('callOutcome: a subagent\'s call is read in the subagent\'s record, and is open only while that subagent works', () => {
  const sub = fake({ agentId: 'a1' });
  sub.prompt('push it').tool('Bash', { command: PUSH }, { pending: true });
  const r = asked(sub, { agentId: 'a1' });
  assert.deepEqual(callOutcome(r, load(sub), { ...LIVE, agentOpen: true }), { what: 'open', basis: 'observed', line: 1 });
  assert.deepEqual(callOutcome(r, load(sub), { ...LIVE, agentOpen: false }), { what: 'unseen', basis: null, line: 1, why: 'no_end' });
  assert.deepEqual(callOutcome(r, null, LIVE), { what: 'unseen', basis: null, why: 'agent' });
});

test('callOutcome: a background command is open until its notice, whose number decides; one stopped or lost was cut off', () => {
  const back = (then, live = LIVE) => { const f = fake(); f.prompt('push it').background(PUSH, { taskId: 'bsh1' }); const r = asked(f); then?.(f); return callOutcome(r, load(f), live); };
  assert.deepEqual(back(), { what: 'open', basis: 'observed', line: 1 });
  assert.deepEqual(back((f) => f.shellDone('bsh1', { exit: 3 })), { what: 'failed', basis: 'observed', line: 1, exit: 3 });
  assert.deepEqual(back((f) => f.shellDone('bsh1', { exit: 0 })), { what: 'ended', basis: 'observed', line: 1 });
  assert.deepEqual(back((f) => f.notify('bsh1', { status: 'completed', summary: 'Background command "push" completed (exit code 1)' })), { what: 'failed', basis: 'observed', line: 1, exit: 1 });
  assert.deepEqual(back((f) => f.notify('bsh1', { status: 'failed', summary: 'Background command "push" failed' })), { what: 'failed', basis: 'observed', line: 1 });
  assert.deepEqual(back((f) => f.shellDone('bsh1', { limit: true })), { what: 'cut', basis: 'observed', line: 1 }, 'its time limit');
  assert.deepEqual(back((f) => f.stopTask('bsh1')), { what: 'cut', basis: 'observed', line: 1 }, 'the session stopped it');
  assert.deepEqual(back((f) => f.restart([{ desc: 'push', taskId: 'bsh1' }])), { what: 'cut', basis: 'observed', line: 1 }, 'a restart named it lost');
  assert.deepEqual(back(null, { alive: false, liveSince: null }), { what: 'unseen', basis: null, line: 1, why: 'no_end' });
});

test('callOutcome: a subagent\'s background command, which its record tells by its text alone, is open until its notice and while that subagent works', () => {
  const back = (then, { over = {}, agentOpen = true, ...how } = {}) => {
    const sub = fake({ agentId: 'a1' });
    sub.prompt('push it').background(PUSH, { taskId: 'bsh1', ...how });
    const r = asked(sub, { agentId: 'a1', ...over });
    then?.(sub);
    assert.ok(!sub.records.some((rec) => 'toolUseResult' in rec), 'a subagent\'s record of a call that did not fail has no structured side');
    return callOutcome(r, load(sub), { ...LIVE, agentOpen });
  };
  // Asked for by the call, or moved there by Claude Code at its time limit, before it printed anything or after.
  for (const how of [{}, { moved: true }, { moved: true, printed: 'Counting objects: 12\nCompressing objects' }]) {
    const at = JSON.stringify(how);
    assert.deepEqual(back(null, how), { what: 'open', basis: 'observed', line: 1 }, at);
    assert.deepEqual(back(null, { ...how, agentOpen: false }), { what: 'unseen', basis: null, line: 1, why: 'no_end' }, `${at}: the subagent is done, and no notice came`);
    assert.deepEqual(back((f) => f.shellDone('bsh1', { exit: 3 }), how), { what: 'failed', basis: 'observed', line: 1, exit: 3 }, at);
    assert.deepEqual(back((f) => f.shellDone('bsh1', { exit: 0 }), { ...how, agentOpen: false }), { what: 'ended', basis: 'observed', line: 1 }, at);
    assert.deepEqual(back((f) => f.shellDone('bsh1', { limit: true }), how), { what: 'cut', basis: 'observed', line: 1 }, at);
    assert.deepEqual(back((f) => f.stopTask('bsh1'), how), { what: 'cut', basis: 'observed', line: 1 }, `${at}: the subagent stopped it`);
    assert.deepEqual(back(null, { ...how, over: { toolUseId: null } }), { what: 'open', basis: 'inferred', line: 1 }, `${at}: found by its text`);
    assert.deepEqual(back(null, { ...how, over: { decision: 'deny' } }), { what: 'ended', basis: 'observed', line: 1 }, `${at}: launched is run`);
  }
});

test('callOutcome: a call sent to the background whose result names no task is not said to have ended', () => {
  const back = (res, live) => { const f = fake({ agentId: 'a1' }); f.prompt('push it').tool('Bash', { command: PUSH, run_in_background: true }, res); return callOutcome(asked(f, { agentId: 'a1' }), load(f), live); };
  const words = { text: 'Started. Its output is on its way.' };
  assert.deepEqual(back(words, LIVE), { what: 'open', basis: 'observed', line: 1 });
  for (const live of [{ ...LIVE, agentOpen: false }, { alive: false, liveSince: null }, { alive: true, liveSince: T0 + 60_000 }]) assert.deepEqual(back(words, live), { what: 'unseen', basis: null, line: 1, why: 'no_end' }, JSON.stringify(live));
  assert.deepEqual(back({ error: 'Exit code 127\nno such directory' }, LIVE), { what: 'failed', basis: 'observed', line: 1, exit: 127 }, 'an error is the call\'s own end');
});

test('callOutcome: an id that names another call, or one that ended before the request, joins nothing', () => {
  const other = { what: 'unseen', basis: null, why: 'mismatch' };
  assert.deepEqual(one({ text: 'ok' }, { command: 'git push --force origin dev' }), other);
  assert.deepEqual(one({ text: 'ok' }, { tool: 'PowerShell' }), other);
  assert.deepEqual(one({ text: 'ok' }, { requestedAt: T0 + 60_000, decidedAt: T0 + 61_000 }), other, 'its result is older than the request: the hook\'s door has no key');
  assert.deepEqual(one({ text: 'ok' }, { toolUseId: 'toolu_none' }), { what: 'unseen', basis: null, why: 'no_call' });
});

test('callOutcome: a command longer than the session model keeps is compared by what it keeps', () => {
  const command = `echo ${'x'.repeat(700)}`;
  const f = fake();
  f.prompt('say it').tool('Bash', { command }, { ms: 5000 });
  assert.equal(callOutcome(asked(f, { command }), load(f), LIVE).what, 'ended');
  assert.deepEqual(callOutcome(asked(f, { command, toolUseId: null }), load(f), LIVE), { what: 'unseen', basis: null, why: 'no_id' }, 'without an id, a cut text joins nothing');
  assert.deepEqual(callOutcome(asked(f, { command: load(f).commands[0].cmd, toolUseId: null }), load(f), LIVE), { what: 'unseen', basis: null, why: 'no_call' }, 'what is kept of it is not the whole of it');
});

test('callOutcome: a tool that is no shell, joined by its id', () => {
  const mcp = (res, over) => { const f = fake(); f.prompt('merge it').tool('mcp__github__merge_pull_request', { pullNumber: 7 }, { ms: 5000, ...res }); return callOutcome(asked(f, { tool: 'mcp__github__merge_pull_request', command: '{"pullNumber":7}', ...over }), load(f), LIVE); };
  assert.deepEqual(mcp({ text: 'merged' }), { what: 'ended', basis: 'observed', line: 1 });
  assert.deepEqual(mcp({ error: 'Exit code 9 from the server' }), { what: 'failed', basis: 'observed', line: 1 }, 'no exit code: it is no shell');
  assert.deepEqual(mcp({ error: 'refused', denial: 'user-rejected' }), { what: 'notRun', basis: 'observed', line: 1 });
  assert.deepEqual(mcp({ text: 'merged' }, { toolUseId: null }), { what: 'unseen', basis: null, why: 'no_id' });
});

/** How the last call `f` made is said to have ended, that call being no shell's. */
const ofTool = (f, tool, over = {}) => { const { line, basis, ...said } = callOutcome(asked(f, { tool, command: '{}', requestedAt: T0, decidedAt: T0 + 1, ...over }), load(f), LIVE); return said; };

test('callOutcome: a call whose result says only that work was started in the background is said to be launched, however that work goes on', () => {
  const build = (a) => a.end('done');
  const LAUNCHES = [
    ['Workflow', (f) => f.workflow({ name: 'wf', agents: [{ label: 'one', build }] })],
    ['Agent', (f) => f.agent({ type: 'general-purpose', description: 'look', background: true, build })],
    ['Agent', (f) => f.agent({ type: 'general-purpose', description: 'look', background: 'auto', build })],      // Claude Code sent it there by itself
    ['Monitor', (f) => f.monitor('the log', { taskId: 'mon1' })],
  ];
  for (const [tool, launch] of LAUNCHES) {
    const f = fake().prompt('go');
    launch(f);
    const [run] = f.workflows;
    const task = run?.taskId ?? f.agents[0]?.agentId ?? 'mon1';
    assert.deepEqual(ofTool(f, tool), { what: 'launched' }, `${tool}: at work`);
    assert.deepEqual(ofTool(f, tool, { decision: 'deny' }), { what: 'ended' }, `${tool}: launched is run`);
    for (const status of ['completed', 'failed', 'killed']) {
      const g = fake().prompt('go');
      launch(g);
      assert.deepEqual(ofTool(g.tick(5000).notify(task, { status }), tool), { what: 'launched' }, `${tool}: its notice said ${status}`);
    }
  }
  for (const tool of ['Workflow', 'Agent', 'Monitor']) {
    const f = (res) => fake().prompt('go').tool(tool, { description: 'x', run_in_background: true }, res);
    assert.deepEqual(ofTool(f({ error: 'no such script' }), tool), { what: 'failed' }, `${tool}: nothing was started`);
    assert.deepEqual(ofTool(f({ error: 'refused', denial: 'user-rejected' }), tool), { what: 'notRun' }, tool);
    assert.deepEqual(ofTool(f({ pending: true }), tool), { what: 'open' }, tool);
  }
});

test('callOutcome: a call that waited for its subagent has ended; where the record does not say whether it waited, neither is said', () => {
  const waited = fake().prompt('go').agent({ type: 'general-purpose', description: 'look', build: (a) => a.end('done') });
  assert.deepEqual(ofTool(waited, 'Agent'), { what: 'ended' });
  // The session goes on with that subagent later, in the background: how that ends is no word on the call that waited.
  assert.deepEqual(ofTool(waited.tick(5000).notify(waited.agents[0].agentId, { status: 'failed' }), 'Agent'), { what: 'ended' });
  const unsaid = { what: 'unseen', why: 'no_end' };
  // A subagent's record of its own calls has no structured side: only what the call asked for is known of it.
  const sub = (tool, input, res = { text: 'the report' }) => { const f = fake({ agentId: 'a1' }).prompt('go').tool(tool, { description: 'x', ...input }, { ms: 5000, ...res }); return ofTool(f, tool, { agentId: 'a1' }); };
  assert.deepEqual(sub('Agent', {}), unsaid);
  assert.deepEqual(sub('Agent', { run_in_background: true }), { what: 'launched' });
  assert.deepEqual(sub('Agent', {}, { error: 'it broke' }), { what: 'failed' });
  assert.deepEqual([sub('Workflow', {}), sub('Monitor', {})], [{ what: 'launched' }, { what: 'launched' }]);
  assert.deepEqual(sub('mcp__github__merge_pull_request', {}), { what: 'ended' });
});

test('callOutcome: what a subagent\'s call came to rests on what its own result said, whatever a notice says later', () => {
  const [launched, ended, unsaid] = [{ what: 'launched' }, { what: 'ended' }, { what: 'unseen', why: 'no_end' }];
  const BACK = { run_in_background: true };
  const CASES = [
    // what the call asked for · what its result said beside its text · what it came to
    [{}, { agentId: 'a1', status: 'async_launched' }, launched],
    [BACK, { agentId: 'a1', status: 'async_launched' }, launched],
    [{}, { agentId: 'a1', status: 'completed' }, ended],
    [BACK, { agentId: 'a1', status: 'completed' }, ended],
    [{}, { agentId: 'a1', status: 'queued' }, unsaid],
    [BACK, { agentId: 'a1', status: 'queued' }, unsaid],
    [{}, { agentId: 'a1' }, unsaid],
    [BACK, { agentId: 'a1' }, launched],
    [{}, undefined, unsaid],
    [BACK, undefined, launched],
  ];
  for (const [input, structured, came] of CASES) {
    const call = () => fake().prompt('go').tool('Agent', { description: 'x', ...input }, { ms: 5000, text: 'the report\nagentId: a1', structured });
    const at = JSON.stringify([input, structured]);
    assert.deepEqual(ofTool(call(), 'Agent'), came, at);
    for (const status of ['completed', 'failed', 'killed']) {
      const f = call().tick(5000).notify('a1', { status });
      assert.equal(load(f).agents[0].status, status, `${at}: the subagent itself is as its notice says`);
      assert.deepEqual(ofTool(f, 'Agent'), came, `${at}, then a notice: ${status}`);
    }
  }
});

test('callOutcome: a call of any other tool whose result says the work went to the background is launched, and an ordinary one has ended', () => {
  const tool = 'mcp__ci__run_suite';
  const call = (structured) => fake().prompt('go').tool(tool, { suite: 'all' }, { ms: 5000, text: 'ok', structured });
  assert.deepEqual(ofTool(call(undefined), tool), { what: 'ended' });
  assert.deepEqual(ofTool(call({ status: 'async_launched', taskId: 'ci1' }), tool), { what: 'launched' });
  assert.deepEqual(ofTool(call({ status: 'async_launched', taskId: 'ci1' }).tick(5000).notify('ci1', { status: 'failed' }), tool), { what: 'launched' }, 'its notice says how that went, not the call');
});

test('callOutcome without an id: the one shell call that fits is inferred; two or none are not chosen between', () => {
  const two = (second, over) => {
    const f = fake();
    f.prompt('push it').tool('Bash', { command: PUSH }, { ms: 5000 });
    second?.(f);
    return callOutcome(asked(f, { toolUseId: null, ...over }), load(f), LIVE);
  };
  assert.deepEqual(two(), { what: 'ended', basis: 'inferred', line: 1 });
  assert.deepEqual(two((f) => f.tool('Bash', { command: PUSH }, { ms: 5000 })), { what: 'ended', basis: 'inferred', line: 1 }, 'one that came after the request is another call');
  assert.deepEqual(two(null, { requestedAt: T0 + 5000, decidedAt: T0 + 9000 }), { what: 'unseen', basis: null, why: 'no_call' }, 'it had ended before the decision');
  // A call that ran a quarter of an hour: still running when the request came, so only the bound of ten minutes leaves it out.
  const long = (at) => { const g = fake(); g.prompt('push it').tool('Bash', { command: PUSH }, { ms: 900_000 }); return callOutcome(asked(g, { toolUseId: null, requestedAt: at, decidedAt: at + 1000 }), load(g), LIVE); };
  assert.deepEqual(long(T0 + 600_900), { what: 'ended', basis: 'inferred', line: 1 });
  assert.deepEqual(long(T0 + 600_901), { what: 'unseen', basis: null, why: 'no_call' }, 'issued more than ten minutes before');
  assert.deepEqual(two(null, { command: 'git push' }), { what: 'unseen', basis: null, why: 'no_call' });
  const f = fake();
  f.prompt('push it twice');
  f.tool('Bash', { command: PUSH }, { pending: true, ms: 10 });
  f.tool('Bash', { command: PUSH }, { pending: true, ms: 10 });
  assert.deepEqual(callOutcome(asked(f, { toolUseId: null }), load(f), LIVE), { what: 'unseen', basis: null, why: 'ambiguous' });
});

test('callOutcome: a PowerShell call is a shell call, joined by its id or found by its text', () => {
  const f = fake().prompt('push it').tool('PowerShell', { command: PUSH }, { ms: 5000 });
  for (const [toolUseId, basis] of [[f.openedLast, 'observed'], [null, 'inferred']]) assert.deepEqual(callOutcome(asked(f, { tool: 'PowerShell', toolUseId }), load(f), LIVE), { what: 'ended', basis, line: 1 });
  assert.deepEqual(callOutcome(asked(f, { toolUseId: null }), load(f), LIVE), { what: 'unseen', basis: null, why: 'no_call' }, 'the same text in the other shell is another call');
});

test('callOutcome: which requests have one', () => {
  const ok = { text: 'ok' };
  for (const over of [{ kind: 'question' }, { kind: 'plan' }, { decision: null }, { decision: 'deny', toolUseId: null }, { kind: 'permission', decision: 'deny' }, { kind: 'permission', decision: 'allow', applied: false }]) assert.equal(one(ok, { toolUseId: null, ...over }), null, JSON.stringify(over));
  for (const over of [{ decision: 'withdrawn', note: 'gone' }, { decision: 'withdrawn', note: 'passed' }, { decision: 'expired' }]) assert.deepEqual(one(ok, over), { what: 'ended', basis: 'observed', line: 1 }, JSON.stringify(over));
  // Withdrawn because the terminal answered first: the tower hears of it after the call ended.
  assert.deepEqual(one(ok, { toolUseId: null, decision: 'withdrawn', note: 'elsewhere', decidedAt: T0 + 60_000 }), { what: 'ended', basis: 'inferred', line: 1 });
});

test('callOutcome: a permission check is inferred by the command its card holds, and by none once the card was cut', () => {
  const card = `run_in_background: false\n\n${PUSH}\n\ndescription: "push"\ntimeout: 60000`;
  const check = (over) => one({ text: 'ok' }, { kind: 'permission', applied: true, toolUseId: null, command: card, text: card, length: card.length, ...over });
  assert.deepEqual(check(), { what: 'ended', basis: 'inferred', line: 1 });
  assert.deepEqual(check({ command: PUSH, text: PUSH, length: PUSH.length }), { what: 'ended', basis: 'inferred', line: 1 });
  assert.deepEqual(check({ command: `cd /x\n${PUSH}`, text: `cd /x\n${PUSH}`, length: 100 }), { what: 'unseen', basis: null, why: 'no_id' }, 'the journal kept a head of it');
  const longer = `cd /x\n${PUSH}`;
  assert.deepEqual(check({ command: longer, text: longer, length: longer.length }), { what: 'unseen', basis: null, why: 'no_call' }, 'a line of another command is not this command');
});

test('callOutcome: a permission check joins by the card the hook draws of the call, and by none when its command is longer than the model keeps', () => {
  const fields = { description: 'push', timeout: 60_000, run_in_background: false, 'odd key': { a: 1 } };
  const by = (command, more = fields, over = {}) => {
    const input = { command, ...more };
    const f = fake();
    f.prompt('go').tool('Bash', input, { ms: 5000 });
    const { text, length } = permissionCard('Bash', input, { cwd: '/work/shop-api', home: '/home/u' });
    assert.equal(text === command, more !== fields, 'the fields stand on the card beside the command');
    return callOutcome(asked(f, { kind: 'permission', applied: true, toolUseId: null, command: text, text, length, ...over }), load(f), LIVE);
  };
  const joined = { what: 'ended', basis: 'inferred', line: 1 };
  for (const command of [PUSH, `cd /x\n\n${PUSH}\n`, `kind: 1\n\n${PUSH}\n\nname: 2`]) for (const more of [fields, {}]) assert.deepEqual(by(command, more), joined, command);
  assert.deepEqual(by(PUSH, fields, { decision: 'withdrawn', note: 'elsewhere', applied: false }), joined, 'answered at the terminal');
  assert.deepEqual(by(`echo ${'x'.repeat(700)}`), { what: 'unseen', basis: null, why: 'no_id' }, 'not that the record holds no such call');
});

test('callOutcome without an id: a command sent to the background before the decision is not the one decided on', () => {
  const f = fake();
  f.prompt('push it').background(PUSH, { taskId: 'bsh1' });
  assert.deepEqual(callOutcome(asked(f, { toolUseId: null, decidedAt: T0 + 9000 }), load(f), LIVE), { what: 'unseen', basis: null, why: 'no_call' });
  assert.deepEqual(callOutcome(asked(f, { toolUseId: null }), load(f), LIVE), { what: 'open', basis: 'inferred', line: 1 });
});

test('callOutcome: a request is compared as the model shows what it keeps (an export masks both)', () => {
  const command = `curl -H "Authorization: Bearer ghp_${'a1B2'.repeat(9)}" https://api.example.com -d x`;
  const f = fake();
  f.prompt('call it').tool('Bash', { command }, { ms: 5000 });
  const s = createSession({ id: f.id, file: 'mem.jsonl', project: 'mem', mask: (v) => redactDeep(v) });
  f.records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i));
  assert.notEqual(s.commands[0].cmd, command, 'the model keeps it masked');
  for (const [toolUseId, basis] of [[f.openedLast, 'observed'], [null, 'inferred']]) {
    assert.deepEqual(callOutcome(asked(f, { command, toolUseId }), s, { ...LIVE, show: (v) => redactDeep(v) }), { what: 'ended', basis, line: 1 });
  }
});

test('callOutcome: a denied request says nothing, unless the call joined by its id is seen to have run', () => {
  const deny = { decision: 'deny' };
  assert.equal(one({ error: 'PreToolUse:Bash hook error: denied' }, deny), null);
  assert.equal(one({ error: 'Exit code 1', denial: 'permission-rule' }, deny), null, 'the record says it never ran');
  assert.equal(one({ pending: true }, deny), null);
  assert.equal(one({ text: 'ok' }, { ...deny, toolUseId: 'toolu_none' }), null, 'no call to have run');
  assert.equal(one({ error: 'no such tool available' }, deny), null, 'an error is written without a run too');
  assert.deepEqual(one({ text: 'ok' }, deny), { what: 'ended', basis: 'observed', line: 1 });
  assert.deepEqual(one({ text: 'half', interrupted: true }, deny), { what: 'ended', basis: 'observed', line: 1 }, 'it was running when it was cut');
  assert.deepEqual(one({ error: 'Exit code 1\nrejected' }, { ...deny, stopped: true }), { what: 'failed', basis: 'observed', line: 1, exit: 1 });
  const f = fake();
  f.prompt('push it').background(PUSH, { taskId: 'bsh1' });
  assert.deepEqual(callOutcome(asked(f, deny), load(f), LIVE), { what: 'ended', basis: 'observed', line: 1 }, 'launched is run');
});

/** Counts, from now on, how many of a model's events are read. */
function eventReads(s) {
  const seen = { n: 0 };
  s.events = new Proxy(s.events, { get(target, key) { if (typeof key === 'string' && /^\d+$/.test(key)) seen.n += 1; return Reflect.get(target, key); } });
  return seen;
}

test('callOutcome: a call is looked for once; after a new line only that line is read, for a call the record does not hold too', () => {
  for (const cwd of ['/work/shop-api', 'C:\\work\\shop-api']) {
    const f = fake({ cwd }).prompt('push it').tool('Bash', { command: PUSH }, { ms: 5000 });
    const requests = [asked(f), asked(f, { toolUseId: 'toolu_none' }), asked(f, { toolUseId: null }), asked(f, { toolUseId: null, command: 'git push' })];
    for (let i = 0; i < 200; i += 1) f.tick(1000).tool('Read', { file_path: 'a.js' }, { text: 'x' });
    const s = load(f);
    const said = () => requests.map((r) => callOutcome(r, s, LIVE)?.why ?? 'ended');
    assert.deepEqual(said(), ['ended', 'no_call', 'ended', 'no_call']);
    const reads = eventReads(s);
    assert.deepEqual([said(), reads.n], [['ended', 'no_call', 'ended', 'no_call'], 0], `${cwd}: nothing new`);
    const more = f.tool('Edit', { file_path: 'a.js', old_string: 'a', new_string: 'b' }).records.slice(-2);
    more.forEach((r, i) => ingestLine(s, JSON.stringify(r), f.records.length - 2 + i));
    said();
    assert.ok(reads.n > 0 && reads.n <= requests.length, `${cwd}: ${reads.n} events read for ${requests.length} requests after one call more`);
  }
});

test('findCalls: requests of before and new ones looked for together keep each its own call', () => {
  const f = fake().prompt('push it').tool('Bash', { command: PUSH }, { ms: 5000 });
  const byText = asked(f, { toolUseId: null });
  const s = load(f);
  const said = (request) => { const o = callOutcome(request, s, LIVE); return o.why ?? o.what; };
  assert.equal(said(byText), 'ended');
  f.tool('Bash', { command: 'ls' }, { ms: 5000 }).records.slice(-2).forEach((r, i) => ingestLine(s, JSON.stringify(r), f.records.length - 2 + i));
  const last = asked(f, { command: 'ls', requestedAt: f.clock - 4000, decidedAt: f.clock - 3000 });
  const elsewhere = { ...byText, tool: 'PowerShell' };
  findCalls(s, [last, byText, elsewhere, { ...byText, kind: 'question' }, { ...byText, tool: 'WebFetch' }]);
  assert.deepEqual([last, byText, elsewhere].map(said), ['ended', 'ended', 'no_call']);
  const reads = eventReads(s);
  assert.deepEqual([callOutcome({ ...last, toolUseId: f.openedLast.replace(/.$/, 'x') }, s, LIVE).why, reads.n], ['no_call', s.events.length]);
  reads.n = 0;
  assert.deepEqual([[last, byText, elsewhere].map(said), reads.n], [['ended', 'ended', 'no_call'], 0]);
  const anew = load(f);
  const few = eventReads(anew);
  assert.deepEqual([callOutcome(last, anew, LIVE).what, few.n], ['ended', 1], 'a look for an id stops at its call');
});

test('callOutcome: what is kept of a look for a call is what a look anew says, after every line', () => {
  const f = fake().prompt('push it').tick(20 * 60_000);
  const at = f.clock;
  f.tool('Bash', { command: PUSH }, { pending: true });
  const first = f.openedLast;
  const waiting = f.open;
  f.tool('Bash', { command: 'git push' }, { ms: 9000 });
  const second = f.openedLast;
  f.open = waiting;
  f.result({ text: 'ok' });
  // The clock steps back: a call written later was issued, by its time, before the request; then one of long before it.
  const { clock } = f;
  f.clock = at + 100;
  f.tool('Bash', { command: PUSH }, { ms: 60_000 });
  const later = f.openedLast;
  f.clock = at - 15 * 60_000;
  f.tool('Bash', { command: 'ls' });
  f.clock = clock;
  // The id of a call used again: the newest is the one it names.
  const again = f.tool('Bash', { command: PUSH }, { error: 'Exit code 1\nno' }).records.slice(-2).map((r) => JSON.parse(JSON.stringify(r).replaceAll(f.openedLast, first)));
  f.records.splice(-2, 2, ...again);
  const when = { requestedAt: at + 1000, decidedAt: at + 2000 };
  const requests = [first, second, later, 'toolu_none', null].flatMap((toolUseId) => [PUSH, 'git push'].map((command) => asked(f, { ...when, toolUseId, command })));
  const grown = createSession({ id: f.id, file: 'mem.jsonl', project: 'mem' });
  const seen = new Set();
  f.records.forEach((r, i) => {
    ingestLine(grown, JSON.stringify(r), i);
    const anew = load({ id: f.id, records: f.records.slice(0, i + 1) });
    for (const request of requests) {
      const said = callOutcome(request, grown, LIVE);
      assert.deepEqual(said, callOutcome(request, anew, LIVE), `line ${i}: ${request.toolUseId} ${request.command}`);
      seen.add(`${said.what} ${said.why ?? ''}`.trim());
    }
  });
  assert.deepEqual([...seen].sort(), ['ended', 'failed', 'open', 'unseen ambiguous', 'unseen mismatch', 'unseen no_call'], 'each way it can come out');
});

test('callOutcome: the look for a call grows with the session as a line does', () => {
  const session = (n) => { const f = fake(); f.prompt('go'); for (let i = 0; i < n; i += 1) f.tool('Bash', { command: 'ls' }, { ms: 1 }); return { length: n, model: load(f), ask: asked(f, { requestedAt: T0 + 900, decidedAt: T0 + 900 }) }; };
  for (const toolUseId of ['toolu_none', null]) {
    const g = growth(session(8000), session(2000), (s) => { for (let i = 0; i < 20; i += 1) callOutcome({ ...s.ask, tool: toolUseId ? 'mcp__x__y' : 'Bash', toolUseId }, s.model, LIVE); });
    assert.ok(g.ok, g.detail);
  }
});

test('neither the hook nor the status line loads outcome.js', () => {
  assert.ok(!hookClosure(ROOT).some((f) => f.path === 'src/core/outcome.js'));
  assert.ok(!staticImports(ROOT, 'src/cli/statusline.js').includes('src/core/outcome.js'));
});
