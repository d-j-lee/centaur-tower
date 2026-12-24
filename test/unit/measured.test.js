// Record shapes measured against a live Claude Code 2.1.332 session (see docs/GROUND-TRUTH.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir } from '../helpers.js';
import { normalize } from '../../src/core/normalize.js';
import { createSession, ingestLine, sessionTitle } from '../../src/core/session.js';
import { buildStory } from '../../src/core/story.js';
import { State } from '../../src/store/state.js';
import { Index } from '../../src/store/index.js';

test('a directive delivered through a Stop-hook block is recognised as delivered', () => {
  const f = fake().prompt('go').end('끝');
  f.raw({ type: 'attachment', attachment: { type: 'hook_blocking_error', hookEvent: 'Stop', hookName: 'Stop', blockingError: { blockingError: '[Centaur Tower] …\n\n[centaur:directive:abc-123]\nREADME도 갱신해줘', command: 'node' } } });
  f.raw({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'PostToolBatch', content: ['[centaur:directive:def-456]\n테스트부터'] } });
  f.raw({ type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt: ['mentions [centaur:directive:not-a-delivery] in passing'] } });
  assert.deepEqual([...load(f).deliveredDirectives].sort(), ['abc-123', 'def-456']);
});

test('the cost record Claude Code writes at the end of a session is kept, not flagged as drift', () => {
  const f = fake().prompt('go').end('끝');
  f.raw({ type: 'cost-state', totalCostUSD: 0.0421, totalAPIDuration: 9100, totalToolDuration: 7200, totalLinesAdded: 12, totalLinesRemoved: 3, modelUsage: { 'claude-model-c': { inputTokens: 10, outputTokens: 20, costUSD: 0.0421 } } });
  const s = load(f);
  assert.deepEqual(s.cost, { usd: 0.0421, apiMs: 9100, toolMs: 7200, linesAdded: 12, linesRemoved: 3 });
  assert.deepEqual(s.drift.unknown, {});
});

// 2.1.337 (GROUND-TRUTH §2): four fields, no uuid or timestamp; first line of a `claude -p` transcript, and later between
// the other auxiliary records, its two values alternating in a cloud session.
test('the route record 2.1.337 writes is counted as auxiliary, not flagged as drift', () => {
  const route = (provider, credential) => ({ type: 'api-request-route', provider, credential });
  const f = fake().raw(route('anthropic', 'login')).prompt('go').end('끝')
    .raw({ type: 'pr-link', prNumber: 7, prRepository: 'o/r', prUrl: 'https://github.com/o/r/pull/7', timestamp: '2026-12-05T10:45:03.722Z' })
    .raw(route('unrecorded', 'unrecorded')).raw(route('anthropic', 'login'));
  const s = load(f);
  assert.deepEqual(s.drift.unknown, {});
  assert.equal(normalize({ ...route('anthropic', 'login'), sessionId: 's' }, 1).kind, 'aux');
  // The demo writes the same shape.
  const made = fake().route().prompt('go').end('끝').route({ provider: 'unrecorded', credential: 'unrecorded' });
  assert.deepEqual(Object.keys(made.records[0]).sort(), ['credential', 'provider', 'sessionId', 'type']);
  assert.deepEqual(load(made).drift.unknown, {});
});

// A cloud session written by 2.1.337–2.1.358 (GROUND-TRUTH §2): four more kinds with no `version`, `uuid` or `cwd`. Key names
// and value types as measured; every value here is made up. `call-started` alone has a timestamp and no `v`; its `toolUseId`,
// `name` and `input` were those of a `tool_use` in the same file (239 of 239), written before it 218 times.
test('the four auxiliary kinds a cloud session writes are counted as auxiliary, not flagged as drift; a kind nobody has measured still is', () => {
  const sid = '0a1b2c3d-0000-4000-8000-0000000000aa';
  const measured = {
    'derived-from': { type: 'derived-from', v: 1, sessionId: sid, sessions: [{ type: 'made-up', id: sid, via: 'made-up' }] },
    'data-flow-records': { type: 'data-flow-records', v: 1, sessionId: sid, records: [{ listed: ['made-up'], mark_sent_by: 'made-up', response_id: 'r-1' }, { tool_name: 'Bash', tool_use_id: 'toolu_made_up', touched: { action: 'made-up', id: 'x-1', kind: 'made-up' } }] },
    'data-flow-incomplete': { type: 'data-flow-incomplete', v: 1, sessionId: sid, codes: [1, 2] },
    'call-started': { type: 'call-started', sessionId: sid, timestamp: '2026-12-23T10:00:00.000Z', toolUseId: 'toolu_made_up', name: 'Bash', input: { command: 'ls', description: 'list' }, promptUuid: 'u-1', lastRowUuid: 'u-2' },
  };
  for (const [type, record] of Object.entries(measured)) assert.equal(normalize(record, 1).kind, 'aux', type);
  const f = fake().prompt('go');
  for (const record of Object.values(measured)) f.raw(record);
  f.end('끝').raw({ type: 'zz-new' });
  assert.deepEqual(load(f).drift.unknown, { 'zz-new': 1 }, 'the four are known; a kind nobody has measured is still counted');
  // The demo writes the same shapes, one of each.
  const made = fake().derivedFrom().prompt('go').startedCall('Bash', { command: 'ls', description: 'list' }, { text: 'a.txt' }).dataFlow().dataFlowIncomplete().end('끝');
  for (const [type, record] of Object.entries(measured)) {
    assert.deepEqual(made.records.filter((r) => r.type === type).map((r) => Object.keys(r).sort()), [Object.keys(record).sort()], type);
  }
  const started = made.records.find((r) => r.type === 'call-started');
  const use = made.records.find((r) => r.type === 'assistant' && r.message.content[0].type === 'tool_use');
  const block = use.message.content[0];
  assert.deepEqual([started.toolUseId, started.name, started.input], [block.id, block.name, block.input], 'it names the call that follows');
  assert.ok(made.records.indexOf(started) < made.records.indexOf(use), 'and comes before it');
  assert.equal(started.promptUuid, made.records.find((r) => r.type === 'user').uuid);
  assert.equal(made.records.find((r) => r.type === 'derived-from').sessions[0].id, made.id, 'it named its own session, as all 15 measured did');
  assert.deepEqual(load(made).drift.unknown, {});
  // In a subagent's transcript the data-flow record also names its agent (33 of 33).
  const parent = fake().prompt('go').agent({ type: 'general-purpose', description: 'look', build: (a) => a.dataFlow().end('ok') });
  const [{ agentId, records }] = parent.agents;
  assert.deepEqual(records.filter((r) => r.type === 'data-flow-records').map((r) => [Object.keys(r).sort(), r.agentId]), [[['agentId', 'records', 'sessionId', 'type', 'v'], agentId]]);
});

// ── Background work and wakes (measured on this machine, 2.1.332: a cloud session that ran workflows) ──
// The records below are written by hand in the measured shape: real field names, made-up content.
const SID = '0a1b2c3d-0000-4000-8000-000000000001';
const at = (sec) => new Date(Date.parse('2026-11-30T21:00:00.000Z') + sec * 1000).toISOString();
const common = (sec) => ({ parentUuid: null, isSidechain: false, uuid: `u-${sec}`, timestamp: at(sec), userType: 'external', entrypoint: 'remote', cwd: '/home/user', sessionId: SID, version: '2.1.332', gitBranch: 'main' });
const assistant = (sec, block, stop = 'tool_use') => ({ ...common(sec), type: 'assistant', message: { id: `msg_${sec}`, type: 'message', role: 'assistant', model: 'claude-model-a', content: [block], stop_reason: stop, usage: { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 200 } } });
const result = (sec, id, content, toolUseResult) => ({ ...common(sec), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] }, ...(toolUseResult ? { toolUseResult } : {}) });
const human = (sec, text) => ({ ...common(sec), type: 'user', message: { role: 'user', content: text }, permissionMode: 'auto', origin: { kind: 'human' }, promptSource: 'sdk', turnOrigin: 'human', turnPosition: { promptIndex: 1, turnIndex: 1 } });
const ingest = (records) => { const s = createSession({ id: SID, file: 'mem.jsonl', project: 'mem' }); records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i)); return s; };
const TASK_DONE = (taskId, toolUseId, status = 'completed') => `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<output-file>/tmp/claude-0/tasks/${taskId}.output</output-file>\n<status>${status}</status>\n<summary>Workflow "nightly-audit" ${status}</summary>\n<result>{"findings":2}</result>\n<usage>agents: 3</usage>\n</task-notification>`;
const REMOTE = '<task-notification>\n<task-type>queued-remote-notifications</task-type>\n<status>pending</status>\n<summary>1 notification is waiting. Call ReadNotifications.</summary>\n</task-notification>';

test('a Workflow call is answered at once: the run goes to the background under a task id, and a task notice closes it', () => {
  const launch = [
    human(0, 'run the nightly audit'),
    assistant(2, { type: 'tool_use', id: 'toolu_wf1', name: 'Workflow', input: { script: 'export default async () => {}' } }),
    result(3, 'toolu_wf1', 'Workflow launched in background. Task ID: w1a2b3c4d', { status: 'async_launched', taskId: 'w1a2b3c4d', taskType: 'local_workflow', workflowName: 'nightly-audit', runId: 'wf_0a1b2c3d-4e5', summary: 'nightly audit', transcriptDir: `/root/.claude/projects/-home-user/${SID}/subagents/workflows/wf_0a1b2c3d-4e5`, scriptPath: `/root/.claude/projects/-home-user/${SID}/workflows/scripts/nightly-audit-wf_0a1b2c3d-4e5.js` }),
    assistant(5, { type: 'text', text: 'The audit is running in the background.' }, 'end_turn'),
  ];
  const open = ingest(launch);
  assert.deepEqual(open.background, [{ taskId: 'w1a2b3c4d', toolUseId: 'toolu_wf1', tool: 'Workflow', type: 'local_workflow', runId: 'wf_0a1b2c3d-4e5', label: 'nightly-audit', line: 1, startTs: Date.parse(at(2)), endTs: null, status: 'running' }]);
  assert.deepEqual([open.pending.size, open.agents.length, open.drift.unknown], [0, 0, {}]);
  // The completion notice enters the prompt queue; the same text then wakes the session.
  const done = ingest([...launch, { type: 'queue-operation', operation: 'enqueue', timestamp: at(900), sessionId: SID, content: TASK_DONE('w1a2b3c4d', 'toolu_wf1') }, { type: 'queue-operation', operation: 'dequeue', timestamp: at(900), sessionId: SID }]);
  assert.deepEqual(done.background.map((b) => [b.status, b.endTs]), [['completed', Date.parse(at(900))]]);
  assert.deepEqual(ingest([...launch, { type: 'queue-operation', operation: 'enqueue', timestamp: at(900), sessionId: SID, content: TASK_DONE('w1a2b3c4d', 'toolu_wf1', 'failed') }]).background.map((b) => b.status), ['failed']);
  // The same notice is also written where it is delivered: to a busy session as a queued command,
  // to an idle one as a user record. Either closes the task, should the queue record be missing.
  const delivered = { ...common(900), type: 'attachment', attachment: { type: 'queued_command', prompt: TASK_DONE('w1a2b3c4d', 'toolu_wf1'), source_uuid: 'u-899', delivery_id: 'd-1', commandMode: 'task-notification', origin: { kind: 'task-notification', producer: 'session-task' }, rowSource: 'recorded', runId: 'r-1', timestamp: at(900) } };
  const recorded = { ...common(900), type: 'user', message: { role: 'user', content: TASK_DONE('w1a2b3c4d', 'toolu_wf1') }, permissionMode: 'auto', origin: { kind: 'task-notification', producer: 'session-task', runId: 'r-1' }, promptSource: 'system', rowSource: 'recorded', queueSkipAttachments: true, queueTranscriptOnly: true };
  for (const record of [delivered, recorded]) assert.deepEqual(ingest([...launch, record]).background.map((b) => [b.status, b.endTs]), [['completed', Date.parse(at(900))]]);
  // A human who pastes such a notice into a prompt closes nothing.
  assert.deepEqual(ingest([...launch, human(900, `what does this mean? ${TASK_DONE('w1a2b3c4d', 'toolu_wf1')}`)]).background.map((b) => b.status), ['running']);
});

test('an Agent call that did not ask for the background can come back launched in it', () => {
  const s = ingest([
    human(0, 'look into it'),
    assistant(2, { type: 'tool_use', id: 'toolu_ag1', name: 'Agent', input: { description: 'explore', subagent_type: 'Explore', prompt: 'find it' } }),
    result(3, 'toolu_ag1', [{ type: 'text', text: 'Async agent launched successfully.\nagentId: a0123456789abcdef' }], { isAsync: true, status: 'async_launched', agentId: 'a0123456789abcdef', description: 'explore', resolvedModel: 'claude-model-c', prompt: 'find it', outputFile: '/tmp/claude-0/tasks/a0123456789abcdef.output', canReadOutputFile: true, canContinueAgent: true }),
  ]);
  assert.deepEqual(s.agents.map((a) => [a.agentId, a.status, a.background, a.endTs]), [['a0123456789abcdef', 'async_launched', true, null]]);
  assert.deepEqual(s.background, [], 'an agent is tracked as an agent, once');
});

const wake = (sec, origin, content, extra = {}) => ({ ...common(sec), type: 'user', message: { role: 'user', content }, permissionMode: 'auto', origin, promptSource: 'system', sentAtMs: Date.parse(at(sec)), queueSkipAttachments: true, ...extra });
const turn = (turnIndex, turnOrigin) => ({ turnOrigin, turnPromptId: `p-${turnIndex}`, turnPosition: { promptIndex: 1, turnIndex } });

test('the record that starts a turn nobody typed names its origin; the same text without a turn origin starts nothing', () => {
  const records = [
    human(0, 'open the PR and watch CI'),
    assistant(5, { type: 'text', text: 'The PR is open. Waiting for CI.' }, 'end_turn'),
    // Remote notifications are waiting: which kind is only known once they are read.
    wake(600, { kind: 'task-notification' }, REMOTE, { rowSource: 'harness', ...turn(2, 'task_notification') }),
    assistant(602, { type: 'tool_use', id: 'toolu_rn1', name: 'ReadNotifications', input: {} }),
    result(603, 'toolu_rn1', '<wake reason="external-event"><event source="github">check_run completed</event></wake>', { notifications: [{ notification_id: 'n-1', origin: 'github_webhook', queued_at: at(599), content: 'check_run completed', arrived_at: at(599) }], remaining: 0, read_at: at(603) }),
    assistant(605, { type: 'text', text: 'CI failed on the unit tests.' }, 'end_turn'),
    wake(1200, { kind: 'task-notification' }, REMOTE, { rowSource: 'harness', ...turn(3, 'task_notification') }),
    assistant(1202, { type: 'tool_use', id: 'toolu_rn2', name: 'ReadNotifications', input: {} }),
    result(1203, 'toolu_rn2', '<system-reminder>scheduled message</system-reminder>', { notifications: [{ notification_id: 'n-2', origin: 'trigger_fire', queued_at: at(1199), content: 'check the PR again', arrived_at: at(1199) }], remaining: 0, read_at: at(1203) }),
    assistant(1205, { type: 'text', text: 'Scheduled check: nothing new.' }, 'end_turn'),
    // A message from another agent (here a subagent handing back) arrives flagged isMeta.
    wake(1800, { kind: 'peer', from: 'a0123456789abcdef', senderTaskId: 'a0123456789abcdef', body: 'review finished', handback: true, handbackReportText: 'review finished', name: 'general-purpose', handbackToolUseId: 'toolu_ag1' }, 'Message from another agent: review finished', { isMeta: true, queueSkipSlashCommands: true, ...turn(4, 'peer') }),
    assistant(1805, { type: 'text', text: 'The review came back clean.' }, 'end_turn'),
    // A finished background task: first a copy kept for the transcript only (no turn), then the wake itself.
    wake(2400, { kind: 'task-notification', producer: 'session-task', runId: 'r-1' }, TASK_DONE('w1a2b3c4d', 'toolu_wf1'), { rowSource: 'recorded', queueTranscriptOnly: true }),
    wake(2401, { kind: 'task-notification', producer: 'session-task', runId: 'r-1' }, TASK_DONE('w1a2b3c4d', 'toolu_wf1'), { rowSource: 'recorded', ...turn(5, 'task_notification') }),
    assistant(2405, { type: 'text', text: 'The workflow finished with two findings.' }, 'end_turn'),
  ];
  const s = ingest(records);
  // A remote notification is named for what it mostly is (a CI result, a review: ci_review) until its ReadNotifications
  // result says a trigger fired (schedule).
  assert.deepEqual(records.map((r, i) => normalize(r, i)).filter((r) => r.kind === 'wake' || r.kind === 'meta').map((r) => [r.kind, r.wake]), [['wake', 'ci_review'], ['wake', 'ci_review'], ['wake', 'peer'], ['meta', undefined], ['wake', 'task_done']]);
  assert.deepEqual([s.counts.prompts, s.counts.wakes, s.counts.meta, s.intents.length, s.drift.unknown], [1, 4, 1, 1, {}]);
  assert.deepEqual(buildStory(s).turns.map((t) => [t.wake, t.prompt, t.final.text]), [
    [null, 'open the PR and watch CI', 'The PR is open. Waiting for CI.'],
    ['ci_review', 'PR or CI event', 'CI failed on the unit tests.'],
    ['schedule', 'scheduled check-in', 'Scheduled check: nothing new.'],
    ['peer', 'a subagent handed back its report', 'The review came back clean.'],
    ['task_done', 'background task finished', 'The workflow finished with two findings.'],
  ]);
});

test('a subagent\'s hand-back is told from another agent\'s message by the record\'s own field, never by its text', () => {
  const framed = 'Another Claude session sent a message:\n<agent-message from="a0123456789abcdef">\n[Subagent hand-back] done\n</agent-message>';
  const peer = (origin, text = framed) => wake(5, { kind: 'peer', from: 'a0123456789abcdef', senderTaskId: 'a0123456789abcdef', body: 'x', name: 'general-purpose', ...origin }, text, { isMeta: true, queueSkipSlashCommands: true, ...turn(2, 'peer') });
  const sender = (r) => normalize(r, 0).sender;
  assert.deepEqual(sender(peer({ handback: true })), { id: 'a0123456789abcdef', handback: true });
  assert.deepEqual(sender(peer({})), { id: 'a0123456789abcdef', handback: false }, 'the same text without the field');
  for (const not of ['true', 1, null, {}]) assert.equal(sender(peer({ handback: not })).handback, false, JSON.stringify(not));
  assert.deepEqual(sender(peer({ senderTaskId: undefined, from: 'a9', handback: true })), { id: 'a9', handback: true });
  assert.deepEqual(sender(peer({ senderTaskId: 7, from: ['a9'], handback: true })), { id: null, handback: true });
  assert.ok(!('sender' in normalize(wake(5, { kind: 'task-notification' }, REMOTE, { rowSource: 'harness', ...turn(2, 'task_notification') }), 0)), 'only a peer has a sender');
  const woke = (r) => ingest([human(0, 'go'), assistant(1, { type: 'text', text: 'ok' }, 'end_turn'), r]).events.at(-1);
  assert.deepEqual([woke(peer({ handback: true }, 'plain words')).status, woke(peer({ handback: true })).agentId], ['handback', 'a0123456789abcdef']);
  assert.deepEqual([woke(peer({})).status, 'agentId' in woke(peer({}))], [null, false]);
  assert.equal('agentId' in woke(peer({ senderTaskId: null, from: null, handback: true })), false, 'no id in the record, none in the model');
});

test('a hand-back names the subagent the session launched, and the demo writes the measured shape', () => {
  const f = fake().prompt('go').agent({ type: 'general-purpose', description: 'review', build: (a) => a.say('읽습니다.').end('이상 없음') });
  const sent = f.agents[0];
  f.end('맡겼습니다.').wake('peer', { handback: true, from: sent.agentId, toolUseId: 'toolu_hb1', text: '이상 없음' }).end('읽었습니다.').wake('peer', { text: '안녕하세요' }).end('네.');
  const [back, plain] = f.records.filter((r) => r.origin?.kind === 'peer');
  assert.deepEqual(back.origin, { kind: 'peer', from: sent.agentId, senderTaskId: sent.agentId, body: '[Subagent hand-back] 이상 없음', handback: true, handbackReportText: '이상 없음', name: 'general-purpose', handbackToolUseId: 'toolu_hb1' });
  assert.equal(back.message.content, `Another Claude session sent a message:\n<agent-message from="${sent.agentId}">\n[Subagent hand-back] 이상 없음\n</agent-message>`);
  assert.ok(!('handback' in plain.origin) && plain.message.content === '안녕하세요', 'without the option, the record of before');
  const s = load(f);
  assert.deepEqual(s.events.filter((e) => e.k === 'W').map((e) => [e.wake, e.status, e.agentId === s.agents[0].agentId]), [['peer', 'handback', true], ['peer', null, false]]);
  assert.deepEqual(buildStory(s).turns.slice(1).map((t) => [t.wake, t.status, t.prompt]), [['peer', 'handback', 'a subagent handed back its report'], ['peer', undefined, 'message from another agent']]);
});

test('injected user-role records — a skill body, a Stop hook\'s reason, a system reminder — start no turn', () => {
  const meta = (sec, content, extra = {}) => ({ ...common(sec), type: 'user', message: { role: 'user', content }, isMeta: true, ...extra });
  const s = ingest([
    human(0, 'go'),
    assistant(5, { type: 'text', text: 'Done.' }, 'end_turn'),
    meta(6, 'Stop hook feedback: run the tests first', { rowSource: 'hook', hookText: true, hookTextLead: 'Stop hook feedback' }),
    meta(7, [{ type: 'text', text: 'Base directory for this skill: /x' }], { turnCompanion: true, sourceToolUseID: 'toolu_sk1' }),
    meta(8, '<command-message>review</command-message>\n<command-name>/review</command-name>\n<skill-format>true</skill-format>', { turnCompanion: true }),
    meta(9, '<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>', { turnCompanion: true, rowSource: 'recorded', queueSkipAttachments: true }),
    assistant(12, { type: 'text', text: 'Tests pass.' }, 'end_turn'),
  ]);
  assert.deepEqual([s.counts.prompts, s.counts.wakes, s.counts.meta, buildStory(s).turns.length], [1, 0, 4, 1]);
});

test('compaction as written by 2.1.332: a boundary with token counts, then a summary that is not a prompt', () => {
  const s = ingest([
    human(0, 'go'),
    assistant(5, { type: 'tool_use', id: 'toolu_r1', name: 'Read', input: { file_path: '/home/user/a.js' } }),
    result(6, 'toolu_r1', 'x'),
    { ...common(10), type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', level: 'info', logicalParentUuid: 'u-6', compactMetadata: { trigger: 'auto', preTokens: 825_310, postTokens: 57_604, cumulativeDroppedTokens: 767_706, durationMs: 44, precomputed: true, preservedSegment: { headUuid: 'u-0', anchorUuid: 'u-5', tailUuid: 'u-6' } } },
    { ...common(4), type: 'user', message: { role: 'user', content: 'This session is being continued from a previous conversation. Summary: …' }, isVisibleInTranscriptOnly: true, isCompactSummary: true, turnOrigin: 'task_notification', turnPosition: { promptIndex: 1, turnIndex: 7 } },
    assistant(12, { type: 'text', text: 'Continuing.' }, 'end_turn'),
  ]);
  const [turn, ...rest] = buildStory(s).turns;
  assert.deepEqual([s.counts.compactions, s.counts.prompts, s.counts.wakes, rest.length, turn.phases.map((p) => [p.src, p.preTokens ?? null])], [1, 1, 0, 0, [['auto', null], ['compact', 825_310]]]);
});

test('a workflow run keeps its subagents under subagents/workflows/<run>/, and each ends on its structured answer', async () => {
  const root = tmpDir('centaur-claude-');
  const dir = path.join(root, 'projects', '-home-user');
  const run = path.join(dir, SID, 'subagents', 'workflows', 'wf_0a1b2c3d-4e5');
  fs.mkdirSync(run, { recursive: true });
  const lines = (records) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), lines([
    human(0, 'run the nightly audit'),
    assistant(2, { type: 'tool_use', id: 'toolu_wf1', name: 'Workflow', input: { script: 'export default async () => {}' } }),
    result(3, 'toolu_wf1', 'Workflow launched in background. Task ID: w1a2b3c4d', { status: 'async_launched', taskId: 'w1a2b3c4d', taskType: 'local_workflow', workflowName: 'nightly-audit', runId: 'wf_0a1b2c3d-4e5', summary: 'nightly audit', transcriptDir: run, scriptPath: '/x.js' }),
    assistant(5, { type: 'text', text: 'The audit is running in the background.' }, 'end_turn'),
  ]));
  const side = (sec, r) => ({ ...r, ...common(sec), isSidechain: true, agentId: 'a1111111111111111', cwd: '/home/user/.claude/worktrees/wf_0a1b2c3d-4e5-1' });
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.jsonl'), lines([
    side(10, { type: 'user', message: { role: 'user', content: 'Audit the core.' }, rowSource: 'recorded' }),
    side(12, assistant(12, { type: 'tool_use', id: 'toolu_e1', name: 'Edit', input: { file_path: '/home/user/.claude/worktrees/wf_0a1b2c3d-4e5-1/src/a.js', old_string: 'a', new_string: 'b' } })),
    side(13, result(13, 'toolu_e1', 'ok')),
    side(20, assistant(20, { type: 'tool_use', id: 'toolu_so1', name: 'StructuredOutput', input: { findings: [] } })),
    side(20, { type: 'attachment', attachment: { type: 'structured_output', data: { findings: [] }, toolUseID: 'toolu_so1' } }),
    side(21, result(21, 'toolu_so1', 'Structured output provided successfully')),
  ]));
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, worktreePath: '/home/user/.claude/worktrees/wf_0a1b2c3d-4e5-1', spawnedWithWorktree: true, description: 'find:core', workflowPhase: 'Find', spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true, model: 'claude-model-a', modelNotNamed: true, pickedEffortModel: 'claude-model-a', inWorkflowRun: true }));
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.prefix.json'), '{}');
  fs.writeFileSync(path.join(run, 'journal.jsonl'), lines([{ type: 'launched' }, { type: 'started', key: 'k1', agentId: 'a1111111111111111', label: 'find:core', phase: 'Find' }, { type: 'result', key: 'k1', agentId: 'a1111111111111111', result: { findings: [] }, remoteControlDeviceReport: false, toolsUsed: ['Edit'], sessionId: SID }]));

  const now = () => Date.parse(at(600));
  // The session's process is alive (its registry entry, GROUND-TRUTH §1): a run it launched and that has not reported back is running.
  fs.mkdirSync(path.join(root, 'sessions'));
  fs.writeFileSync(path.join(root, 'sessions', '4100.json'), JSON.stringify({ pid: 4100, sessionId: SID, cwd: '/home/user', startedAt: Date.parse(at(-60)), version: '2.1.332', kind: 'interactive', entrypoint: 'remote', status: 'idle', updatedAt: Date.parse(at(5)), statusUpdatedAt: Date.parse(at(5)) }));
  const state = new State(tmpDir('centaur-home-'), now);
  const index = new Index({ roots: [root], state, now, isAlive: () => true });
  await index.scan();
  const d = await index.detail(SID);
  assert.deepEqual(d.agents.map((a) => [a.agentId, a.type, a.description, a.workflow, a.status, a.background, a.tools, a.phase]), [['a1111111111111111', 'workflow-subagent', 'find:core', 'wf_0a1b2c3d-4e5', 'completed', false, 2, 'Find']]);
  // The subagent was given a worktree of its own (`worktreePath`; its records carry it as cwd): the
  // edit it made there changed no file of the session's tree, so the session has nothing to verify.
  assert.deepEqual([d.background.map((b) => [b.taskId, b.runId, b.status]), d.status.state, d.status.reason, d.evidence], [[['w1a2b3c4d', 'wf_0a1b2c3d-4e5', 'running']], 'working', 'background', 'na']);
  // The run's journal says which agent started in which phase and which gave its answer; no record yet (it has not ended).
  assert.deepEqual(d.jobs.runs.map((r) => [r.runId, r.status, r.basis, r.phases.map((p) => [p.title, p.agents.map((a) => [a.agentId, a.state])])]), [['wf_0a1b2c3d-4e5', 'running', 'inferred', [['Find', [['a1111111111111111', 'done']]]]]]);
  assert.deepEqual([(await index.detail(SID, 'a1111111111111111')).files.map((f) => [f.path, f.edits]), d.evidenceDetail.runs], [[['src/a.js', 1]], []], 'its own view still shows what it did');
  assert.deepEqual(index.health().drift, {});

  // A subagent that was given no worktree (measured: its meta has no `worktreePath` at all, and its
  // records carry the session's cwd) works on the session's tree: its edit is the session's change.
  const shared = (sec, r) => ({ ...r, ...common(sec), isSidechain: true, agentId: 'a2222222222222222' });
  fs.writeFileSync(path.join(run, 'agent-a2222222222222222.jsonl'), lines([
    shared(30, { type: 'user', message: { role: 'user', content: 'Fix the core.' }, rowSource: 'recorded' }),
    shared(32, assistant(32, { type: 'tool_use', id: 'toolu_e2', name: 'Edit', input: { file_path: '/home/user/src/a.js', old_string: 'a', new_string: 'b' } })),
    shared(33, result(33, 'toolu_e2', 'ok')),
  ]));
  fs.writeFileSync(path.join(run, 'agent-a2222222222222222.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, description: 'fix:core', workflowPhase: 'Fix', spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true, model: 'claude-model-a', modelNotNamed: true, pickedEffortModel: 'claude-model-a', inWorkflowRun: true }));
  const again = new Index({ roots: [root], state, now, isAlive: () => true });
  await again.scan();
  assert.equal((await again.detail(SID)).evidence, 'none');
});

test('the mode record of a resumed session is known: three fields, kept as the session\'s mode', () => {
  // Measured with `claude -p --resume`: written near the end, between last-prompt and cost-state; no timestamp, no uuid, no cwd.
  const s = ingest([
    human(0, 'continue'),
    assistant(5, { type: 'text', text: 'Done.' }, 'end_turn'),
    { type: 'last-prompt', lastPrompt: 'continue', sessionId: SID },
    { type: 'mode', mode: 'normal', sessionId: SID },
    { type: 'cost-state', totalCostUSD: 0.01, totalAPIDuration: 900, totalToolDuration: 0, totalLinesAdded: 0, totalLinesRemoved: 0 },
  ]);
  assert.deepEqual([s.mode, s.drift.unknown, s.lastTs, s.last.kind, s.cost.usd], ['normal', {}, Date.parse(at(5)), 'assistant', 0.01]);
});

// ── Background shells, monitors, stops and restarts (measured on 2.1.334 and 2.1.335: a cloud session with about ────
// 120 background commands, 3 monitors, 5 TaskStop calls and 3 container restarts). Real field names, made-up content.
const NOTICE = ({ id = null, toolUseId = null, status = null, summary, event = null, extra = '' }) => `<task-notification>\n${id ? `<task-id>${id}</task-id>\n` : ''}${toolUseId ? `<tool-use-id>${toolUseId}</tool-use-id>\n<output-file>/tmp/claude-0/-home-user/${SID}/tasks/${id}.output</output-file>\n` : ''}${status ? `<status>${status}</status>\n` : ''}<summary>${summary}</summary>\n${event === null ? '' : `<event>${event}</event>\n`}${extra}</task-notification>`;
const enqueue = (sec, content) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: at(sec), sessionId: SID, content });

test('a Bash call sent to the background answers at once with a task id and the path its output is written to', () => {
  const bg = { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: 'bplgvtf5h', backgroundOutputPath: `/tmp/claude-0/-home-user/${SID}/tasks/bplgvtf5h.output`, backgroundCwdHint: 'Session cwd remains /home/user; directory changes made by the backgrounded command do not apply to subsequent commands.' };
  const r = normalize(result(3, 'toolu_bg1', `Command running in background with ID: bplgvtf5h. Output is being written to: ${bg.backgroundOutputPath}.`, bg), 3);
  assert.deepEqual(r.structured.bgTask, { id: 'bplgvtf5h', outputPath: bg.backgroundOutputPath, cwdHint: bg.backgroundCwdHint });
  // Seen without the path and the hint too (2.1.334): the id alone still names the task.
  assert.deepEqual(normalize(result(3, 'toolu_bg1', 'Command running in background with ID: bzell4wp8.', { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: 'bzell4wp8' }), 3).structured.bgTask, { id: 'bzell4wp8', outputPath: null, cwdHint: null });
  assert.equal(normalize(result(3, 'toolu_r1', 'x', { stdout: 'x', stderr: '', interrupted: false }), 3).structured.bgTask, null);
});

test('a subagent\'s record has no structured result: its text says that the command is in the background, and under which task id', () => {
  const file = (id) => `/tmp/claude-0/-home-user/${SID}/tasks/${id}.output`;
  const at = (id) => `Output is being written to: ${file(id)}.`;
  const then = 'If it exits while you are still working you will be notified, but it is terminated when you give your final response and no notification can follow that — so do not end your turn to wait for it.';
  const cwd = '\nSession cwd remains /home/user; directory changes made by the backgrounded command do not apply to subsequent commands.';
  const said = (text, structured) => normalize(result(3, 'toolu_bg1', text, structured), 3).structured.bgTask;
  const task = (id) => ({ id, outputPath: file(id), cwdHint: null });
  for (const end of ['', cwd]) {
    // The call asked for it: these words are the whole result.
    assert.deepEqual(said(`Command running in background with ID: b1zjcojt9. ${at('b1zjcojt9')} ${then}${end}`), task('b1zjcojt9'));
    // Claude Code moved it there by itself: these words come after what the command had printed.
    for (const printed of ['', 'ok 1 - a\nok 2 - b\n', '\nCommand line: x\n']) {
      assert.deepEqual(said(`${printed}Command did not complete within its 120s timeout and was moved to the background (ID: b2zjcojt9). ${at('b2zjcojt9')} ${then}${end}`), task('b2zjcojt9'));
      assert.deepEqual(said(`${printed}Command was moved to the background (ID: b3zjcojt9) after running for 600s, the maximum for a foreground command. ${at('b3zjcojt9')} ${then}${end}`), task('b3zjcojt9'));
      assert.deepEqual(said(`${printed}Command was moved to the background (ID: b4zjcojt9) so that a message that arrived while it was running can reach you; it was not interrupted. ${at('b4zjcojt9')} You will be notified when it completes.${end}`), task('b4zjcojt9'));
    }
  }
  assert.deepEqual(said('Command running in background with ID: b5zjcojt9.'), { id: 'b5zjcojt9', outputPath: null, cwdHint: null });
  // A command that prints these words, as one that reads this file does: more follows them, or something stands before the first.
  const quoted = `Command running in background with ID: b6zjcojt9. ${at('b6zjcojt9')}`;
  for (const text of [`${quoted}\nand then more`, `12: ${quoted}`, `a line\n${quoted}`, `Command was moved to the background (ID: b6zjcojt9). ${at('b6zjcojt9')}\n$ `, 'Command was moved', '']) assert.equal(said(text), null, JSON.stringify(text));
  // Where the record has a structured side, it alone says so; and a call that failed is in no background.
  assert.equal(said(quoted, { stdout: quoted, stderr: '', interrupted: false }), null);
  const failed = result(3, 'toolu_bg1', quoted);
  failed.message.content[0].is_error = true;
  assert.equal(normalize(failed, 3).structured.bgTask, null);
});

test('a background command\'s notice says how it ended and with which exit code', () => {
  const cases = [
    [{ id: 'b2jnnwfza', toolUseId: 'toolu_bg1', status: 'completed', summary: 'Background command "Run the audit" completed (exit code 0)' }, ['b2jnnwfza', 'completed', 0]],
    [{ id: 'boxvwgv63', toolUseId: 'toolu_bg2', status: 'failed', summary: 'Background command "Run the oracle" failed with exit code 144' }, ['boxvwgv63', 'failed', 144]],
    // grep found nothing: the status still says completed, the exit code says 1.
    [{ id: 'bfspv6chm', toolUseId: 'toolu_bg3', status: 'completed', summary: 'Background command "Find the marker" completed (exit code 1: No matches found)' }, ['bfspv6chm', 'completed', 1]],
    [{ id: 'bqw7kfn5h', toolUseId: 'toolu_bg4', status: 'killed', summary: 'Background command "Wait for the pass" was stopped after reaching its background time limit', extra: '<note>If the work in progress still needs it, start it again.</note>\n' }, ['bqw7kfn5h', 'killed', null]],
    // The description is the model's: an exit code written inside it is not the command's.
    [{ id: 'b0000aaaa', toolUseId: 'toolu_bg5', status: 'completed', summary: 'Background command "print exit code 3 and stop" completed (exit code 0)' }, ['b0000aaaa', 'completed', 0]],
  ];
  for (const [notice, want] of cases) {
    const r = normalize(enqueue(900, NOTICE(notice)), 9);
    assert.equal(r.kind, 'task_notice');
    assert.deepEqual([r.taskId, r.status, r.exit, r.event, r.restart], [...want, null, false], notice.summary);
  }
});

test('a Monitor answers with its task id and when it expires; each event is a notice with no status, and the last one ends it', () => {
  const started = normalize(result(3, 'toolu_mon1', 'Monitor started (task bztfon3va, expires in 20m unless the source ends first).', { taskId: 'bztfon3va', timeoutMs: 1_200_000, persistent: false }), 3);
  assert.deepEqual(started.structured.watch, { id: 'bztfon3va', timeoutMs: 1_200_000, persistent: false });
  assert.equal(started.structured.launched, null, 'a monitor is not a launched workflow');
  const event = normalize(enqueue(60, NOTICE({ id: 'bztfon3va', summary: 'Monitor event: "CI jobs"', event: 'check (ubuntu-latest, node 20)' })), 4);
  assert.deepEqual([event.kind, event.taskId, event.status, event.event], ['task_notice', 'bztfon3va', null, 'check (ubuntu-latest, node 20)']);
  const ended = normalize(enqueue(120, NOTICE({ id: 'bztfon3va', toolUseId: 'toolu_mon1', status: 'completed', summary: 'Monitor "CI jobs" stream ended', event: 'e2e (windows-latest): complete' })), 5);
  assert.deepEqual([ended.taskId, ended.status, ended.event], ['bztfon3va', 'completed', 'e2e (windows-latest): complete']);
  // An event wakes a resting session like any notice; it is not a task that finished.
  const woken = normalize({ ...common(61), type: 'user', message: { role: 'user', content: NOTICE({ id: 'bztfon3va', summary: 'Monitor event: "CI jobs"', event: 'check (windows-latest, node 22)' }) }, origin: { kind: 'task-notification' }, promptSource: 'system', turnOrigin: 'task_notification', turnPosition: { promptIndex: 1, turnIndex: 4 } }, 6);
  assert.deepEqual([woken.kind, woken.wake, woken.notice.taskId, woken.notice.status], ['wake', 'monitor', 'bztfon3va', null]);
});

test('TaskStop names the task it stopped and its kind', () => {
  const r = normalize(result(3, 'toolu_ts1', '{"message":"Successfully stopped task: wakpvk2np (Phase 2)"}', { message: 'Successfully stopped task: wakpvk2np (Phase 2)', task_id: 'wakpvk2np', task_type: 'local_workflow', command: 'Phase 2' }), 3);
  assert.deepEqual(r.structured.stopped, { id: 'wakpvk2np', type: 'local_workflow' });
  assert.equal(normalize(result(3, 'toolu_x', 'x', { task_id: 'wakpvk2np' }), 3).structured.stopped, null, 'a task id alone is not a stop');
  // A subagent's record has no structured side: its text is the same object, written out.
  const said = (text) => normalize(result(3, 'toolu_ts1', text), 3).structured.stopped;
  const text = JSON.stringify({ message: 'Successfully stopped task: b1zjcojt9 (npm test)', task_id: 'b1zjcojt9', task_type: 'local_bash', command: 'npm test' });
  assert.deepEqual(said(text), { id: 'b1zjcojt9', type: 'local_bash' });
  for (const other of [text.slice(0, -1), text.replace('Successfully stopped', 'Could not stop'), `[${text}]`, '{"message":"Successfully stopped task: b1zjcojt9"}']) assert.equal(said(other), null, other);
});

test('a container restart is told twice — a notice with no task id, and a system reminder — and starts nothing either way', () => {
  const lost = NOTICE({ status: 'stopped', summary: 'The container running this session was restarted before background work reported back: "Final verification" (task w702xl096), "Docs pass" (task wpkjbzd9s). That work is lost — no result or further notification will arrive for it.' });
  // Its first copy enters the prompt queue, which names no origin and holds a human's mid-turn message too (measured):
  // the queue copy is not read as a restart. The copies Claude Code writes with an origin, and its reminder, are.
  const queued = normalize(enqueue(500, lost), 7);
  assert.equal(queued.kind, 'aux');
  // The same notice, delivered as a turn of its own (isMeta, rowSource harness): a wake that no task finished.
  const turn = normalize({ ...common(501), type: 'user', message: { role: 'user', content: lost }, isMeta: true, origin: { kind: 'task-notification' }, promptSource: 'system', rowSource: 'harness', turnOrigin: 'task_notification', turnPosition: { promptIndex: 3, turnIndex: 47 }, queueSkipAttachments: true }, 8);
  assert.deepEqual([turn.kind, turn.wake, turn.notice.restart, turn.notice.taskId], ['wake', 'restart', true, null]);
  const reminder = normalize({ ...common(499), type: 'user', message: { role: 'user', content: '<system-reminder>\nThe container was restarted. The following background tasks were running and are now stopped:\n- long probe stages (task bsmkmy0qv)\nRe-create them if still needed.\n</system-reminder>' }, isMeta: true, rowSource: 'harness' }, 6);
  assert.deepEqual([reminder.kind, reminder.notice?.restart, reminder.notice?.status], ['meta', true, 'stopped']);
  // The worker process restarting is not the container restarting: no background work is said to be lost.
  const worker = normalize({ ...common(502), type: 'user', message: { role: 'user', content: [{ type: 'text', text: "This session's worker process was restarted. If your previous turn was already complete, take no action." }] }, isMeta: true }, 9);
  assert.deepEqual([worker.kind, worker.notice ?? null], ['meta', null]);
  // Remote notifications waiting to be read have no task id either; they are not a restart.
  assert.equal(normalize(enqueue(600, REMOTE), 10).kind, 'aux');
  const s = ingest([human(0, 'go'), assistant(2, { type: 'text', text: 'ok' }, 'end_turn'), enqueue(500, lost), { ...common(501), type: 'user', message: { role: 'user', content: lost }, isMeta: true, origin: { kind: 'task-notification' }, promptSource: 'system', rowSource: 'harness', turnOrigin: 'task_notification', turnPosition: { promptIndex: 1, turnIndex: 2 } }]);
  assert.deepEqual([s.restart?.l, s.restart?.t, s.counts.wakes, s.counts.prompts], [3, Date.parse(at(501)), 1, 1]);
});

// Measured on 2.1.334 (the lead transcript, lines 464–550): one restart is told three times. The queue entry and the
// harness reminder are written together (the reminder's timestamp 140 ms earlier, its line after), and the notice is
// delivered only when the session is next free — there 4.5 minutes later, after the human's "?" and two relaunched
// runs, with sentAtMs the queue entry's time. Both the reminder and the notice name each lost task as "(task <id>)".
test('one restart told three times is placed where it was first told: its notice delivered minutes later does not move it past the work launched since', () => {
  const lost = NOTICE({ status: 'stopped', summary: 'The container running this session was restarted before background work reported back: "Final verification" (task w702xl096), "Docs pass" (task wpkjbzd9s). That work is lost — no result or further notification will arrive for it. Re-create it if still needed, or tell the user what was lost.' });
  const reminder = { ...common(499.86), type: 'user', message: { role: 'user', content: '<system-reminder>\nThe container was restarted. The following background tasks were running and are now stopped:\n- Final verification (task w702xl096)\n- Docs pass (task wpkjbzd9s)\nRe-create them if still needed.\n</system-reminder>' }, isMeta: true, rowSource: 'harness' };
  const delivered = { ...common(775), type: 'user', message: { role: 'user', content: lost }, isMeta: true, permissionMode: 'auto', origin: { kind: 'task-notification' }, promptSource: 'system', sentAtMs: Date.parse(at(500)), rowSource: 'harness', turnOrigin: 'task_notification', turnPosition: { promptIndex: 3, turnIndex: 47 }, queueSkipAttachments: true };
  const launch = (sec, n) => [
    assistant(sec, { type: 'tool_use', id: `toolu_wf${n}`, name: 'Workflow', input: { script: '// final-check' } }),
    result(sec + 1, `toolu_wf${n}`, `Workflow launched in background. Task ID: w${n}relaunch`, { status: 'async_launched', taskId: `w${n}relaunch`, taskType: 'local_workflow', workflowName: 'final-check', runId: `wf_0a1b2c3d-00${n}`, summary: 'final check', transcriptDir: '/x', scriptPath: '/x.js' }),
  ];
  assert.deepEqual(normalize(reminder, 0).notice.lost, ['w702xl096', 'wpkjbzd9s'], 'the reminder names the lost work by task id');
  assert.deepEqual(normalize(delivered, 0).notice.lost, ['w702xl096', 'wpkjbzd9s'], 'the notice names the same work');
  const s = ingest([
    human(0, 'run the final check'), ...launch(2, 1), assistant(5, { type: 'text', text: 'Launched.' }, 'end_turn'),
    enqueue(500, lost), enqueue(500.06, '?'), { type: 'queue-operation', operation: 'dequeue', timestamp: at(502.8), sessionId: SID },
    reminder,                                                              // line 7
    human(505, '?'), ...launch(560, 2), ...launch(610, 3), assistant(615, { type: 'text', text: 'Relaunched both.' }, 'end_turn'),
    { type: 'queue-operation', operation: 'dequeue', timestamp: at(775), sessionId: SID },
    delivered, assistant(780, { type: 'text', text: 'Already relaunched.' }, 'end_turn'),
  ]);
  assert.deepEqual([s.restart?.l, s.restart?.t], [7, Date.parse(at(499.86))], 'the restart stays where the reminder told it');
  assert.deepEqual(s.background.map((b) => [b.taskId, b.line < s.restart.l]), [['w1relaunch', true], ['w2relaunch', false], ['w3relaunch', false]]);
  // A notice that names a task no restart told of yet is a restart of its own: it moves the line.
  const later = { ...delivered, ...common(900), message: { role: 'user', content: lost.replace(/w702xl096/g, 'w2relaunch').replace(/wpkjbzd9s/g, 'w3relaunch') } };
  const again = ingest([human(0, 'go'), reminder, human(505, '?'), ...launch(560, 2), delivered, later]);
  assert.deepEqual([again.restart?.l, again.restart?.t], [6, Date.parse(at(900))]);
});

test('the permission mode of a prompt is read as written: "auto" in this cloud session', () => {
  assert.equal(normalize(human(0, 'go'), 0).mode, 'auto');
  const s = ingest([human(0, 'go'), assistant(2, { type: 'text', text: 'ok' }, 'end_turn')]);
  assert.deepEqual([s.promptMode, s.lastPromptTs], ['auto', Date.parse(at(0))]);
});

test('a directive delivered by a hook marks the line it arrived on, with the text that followed its marker', () => {
  const f = fake().prompt('go').end('끝');
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'hook_blocking_error', hookEvent: 'Stop', hookName: 'Stop', toolUseID: 'toolu_x', blockingError: { blockingError: '[Centaur Tower] The human left this for you.\n\n[centaur:directive:abc-123]\nREADME도 갱신해줘', command: 'node' } } });
  const s = load(f);
  const d = s.events.filter((ev) => ev.k === 'D');
  assert.deepEqual(d.map((ev) => [ev.hook, ev.directives]), [['Stop', [{ id: 'abc-123', text: 'README도 갱신해줘' }]]]);
});

// Measured on 2.1.334 (this cloud session: four Stop continuations): the reason comes back as an isMeta user record
// (rowSource "hook", hookText true, "Stop hook feedback:\n[<hook>]: <reason>") and a system stop_hook_summary carrying it in
// hookErrors — and no hook_blocking_error attachment. On 2.1.332 the attachment came too. Either way it is one continuation.
const STOP_REASON = '[Centaur Tower] The human left this for you.\n\n[centaur:directive:abc-123]\nREADME도 갱신해줘';
const stopMeta = (sec, reason = STOP_REASON) => ({ ...common(sec), type: 'user', message: { role: 'user', content: `Stop hook feedback:\n[command hook]: ${reason}\n` }, isMeta: true, rowSource: 'hook', hookText: true, hookTextLead: 'The text below is the output of a hook that the user, their organization or this environment set up.' });
const stopSummary = (sec, reason = STOP_REASON) => ({ ...common(sec), type: 'system', subtype: 'stop_hook_summary', hookCount: 1, hookInfos: [{ command: 'command hook' }], hookErrors: [`[command hook]: ${reason}\n`], failedHookErrorIndexes: [], hookAdditionalContext: [], preventedContinuation: false, stopReason: '', hasOutput: true, level: 'suggestion', toolUseID: 'f819ed40' });
const stopAttachment = (sec, reason = STOP_REASON) => ({ ...common(sec), type: 'attachment', attachment: { type: 'hook_blocking_error', hookEvent: 'Stop', hookName: 'Stop', toolUseID: 'toolu_x', blockingError: { blockingError: reason, command: 'node' } } });

test('a Stop continuation that left only its feedback record (2.1.334) delivers the directive, once', () => {
  const s = ingest([human(0, 'go'), assistant(2, { type: 'text', text: '끝' }, 'end_turn'), stopMeta(3), stopSummary(3), assistant(5, { type: 'text', text: 'README를 갱신합니다.' }, 'end_turn')]);
  assert.deepEqual(s.events.filter((ev) => ev.k === 'D').map((ev) => [ev.l, ev.hook, ev.directives]), [[2, 'Stop', [{ id: 'abc-123', text: 'README도 갱신해줘' }]]]);
  assert.deepEqual([...s.deliveredDirectives], ['abc-123']);
  assert.deepEqual([s.counts.prompts, s.intents.length], [1, 1], 'the feedback is nobody\'s prompt');
});

test('the attachment and the feedback record of one Stop continuation (2.1.332) are one D event, at the first of them', () => {
  const s = ingest([human(0, 'go'), assistant(2, { type: 'text', text: '끝' }, 'end_turn'), stopAttachment(3), stopMeta(3), stopSummary(3), assistant(5, { type: 'text', text: '갱신합니다.' }, 'end_turn')]);
  assert.deepEqual(s.events.filter((ev) => ev.k === 'D').map((ev) => [ev.l, ev.hook, ev.directives.map((d) => d.id)]), [[2, 'Stop', ['abc-123']]]);
  // A second continuation later in the session, with another directive, is a D event of its own.
  const two = ingest([human(0, 'go'), assistant(2, { type: 'text', text: '끝' }, 'end_turn'), stopAttachment(3), stopMeta(3), assistant(5, { type: 'text', text: '갱신합니다.' }, 'end_turn'),
    stopMeta(7, STOP_REASON.replace('abc-123', 'def-456').replace('README', 'CHANGELOG')), assistant(9, { type: 'text', text: '고칩니다.' }, 'end_turn')]);
  assert.deepEqual(two.events.filter((ev) => ev.k === 'D').map((ev) => [ev.l, ev.directives.map((d) => [d.id, d.text])]), [[2, [['abc-123', 'README도 갱신해줘']]], [5, [['def-456', 'CHANGELOG도 갱신해줘']]]]);
});

test('a marker in injected text that is not a hook\'s feedback delivers nothing', () => {
  const skill = { ...common(3), type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Base directory for this skill\n${STOP_REASON}` }] }, isMeta: true };
  const quoted = { ...common(4), type: 'user', message: { role: 'user', content: `Stop hook feedback:\n${STOP_REASON}` }, isMeta: true, rowSource: 'recorded' };
  const s = ingest([human(0, 'go'), assistant(2, { type: 'text', text: '끝' }, 'end_turn'), skill, quoted, human(5, `이거 봐 Stop hook feedback:\n${STOP_REASON}`)]);
  assert.deepEqual([s.events.filter((ev) => ev.k === 'D').length, s.deliveredDirectives.size], [0, 0]);
});

// ── A call that never ran (measured: a cloud session, 2.1.334–2.1.336; a PreToolUse hook's deny, 2.1.332–2.1.334) ──
// The record of a denied call carries `toolDenialKind`; in `claude -p` a hook's deny is told in the result's body only. A
// call that ran and failed carries neither.
test('a denied call is marked as never run, by the record\'s denial kind or a hook\'s deny; a call that ran and failed is not', () => {
  const sed = (sec) => assistant(sec, { type: 'tool_use', id: `toolu_${sec}`, name: 'Bash', input: { command: 'sed -i s/a/b/ f.txt', description: 'Edit f' } });
  const refused = (sec, body, extra) => ({ ...common(sec), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: body, is_error: true, tool_use_id: `toolu_${sec - 1}` }] },
    sourceToolAssistantUUID: `u-${sec - 1}`, promptId: 'p-1', slug: 'slug', ...extra });
  const USER = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
  const RULE = 'Permission for this command was denied by a built-in Claude Code safety check, not by the user. The check stops removals that can delete far more than intended.';
  const AUTO = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Scope]. If you have other tasks that don\'t depend on this action, continue working on those.';
  const records = [
    human(1, '고쳐줘'),
    sed(2), refused(3, USER, { toolDenialKind: 'user-rejected', toolUseResult: 'User rejected tool use' }),
    sed(4), refused(5, RULE, { toolDenialKind: 'permission-rule', toolUseResult: `Error: ${RULE}` }),
    sed(6), refused(7, AUTO, { toolDenialKind: 'automode-blocked', toolUseResult: `Error: ${AUTO}` }),
    sed(8), refused(9, 'PreToolUse:Bash hook error: [Centaur Tower] sed -i on a project file'),
    sed(10), refused(11, 'Exit code 1\nsed: can\'t read f.txt: No such file or directory', { toolUseResult: "Error: Exit code 1\nsed: can't read f.txt: No such file or directory" }),
  ];
  const denied = records.filter((r, i) => i % 2 === 0 && i > 0).map((r, k) => normalize(r, 3 + 2 * k).results[0].denied);
  assert.deepEqual(denied, [true, true, true, true, false]);
  const s = ingest(records);
  assert.deepEqual(s.commands.map((c) => [c.ok, c.denied]), [[false, true], [false, true], [false, true], [false, true], [false, false]]);
  // The gate's ask after its time ran out, in a cloud session (2.1.334): the kind is the only sign, the body is the gate's reason.
  const asked = refused(13, 'Centaur Tower gate (force-push — Overwrites history on the remote.): no decision in the tower within 15s, so Claude Code asks.',
    { toolDenialKind: 'user-rejected', permissionDecision: { decision: 'reject', source: 'config', reasonCode: 'hook:PreToolUse' }, toolUseResult: 'Error: Centaur Tower gate (force-push)' });
  assert.equal(normalize(asked, 13).results[0].denied, true);
});

// Measured: a question nobody was there to answer (`claude -p`, 2.1.333–2.1.347; the gate's own also carried
// `toolDenialKind` in 334 and 337), and the calls Claude Code sent back unrun (cloud sessions, 2.1.334–2.1.355: shell
// calls, and one Edit), none of which carries it. The body's head is then the only sign, and only the heads that were
// seen are read.
test('a call nobody was there to allow, and one Claude Code sent back unrun, never ran: told by the measured heads alone', () => {
  const said = (body, { error = true } = {}) => normalize({ ...common(3), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: body, is_error: error, tool_use_id: 'toolu_2' }] }, toolUseResult: `Error: ${body}`, sourceToolAssistantUUID: 'u-2' }, 3).results[0].denied;
  const NEVER = [
    'Centaur Tower gate (force-push — Overwrites history on the remote.): nobody is watching the tower, so confirm here.',
    "Claude requested permissions to use Bash, but you haven't granted it yet.",
    "Claude requested permissions to use mcp__github__merge_pull_request, but you haven't granted it yet.",
    '<tool_use_error>This call has not run, because a message for you came first. Read it below, and make the call again if it still fits.</tool_use_error>',
    '<tool_use_error>Blocked: sleep 45 followed by: npm test. To wait for a condition, use Monitor.</tool_use_error>',
    '<tool_use_error>Blocked: standalone sleep 45. To wait for a condition, use Monitor with an until-loop (e.g. `until <check>; do sleep 2; done`).</tool_use_error>',
    'This agent is isolated in the worktree /w/.claude/worktrees/agent-a1, but this command runs git outside it, in the shared checkout or another worktree (/w).',
    'This agent is isolated in the worktree /w/.claude/worktrees/agent-a1, but this command is too complex to verify that it stays inside the worktree.',
    '<tool_use_error>This agent is isolated in the worktree /w/.claude/worktrees/agent-a1. Edit the worktree copy of this file instead of the shared-checkout path.</tool_use_error>',
  ];
  for (const body of NEVER) assert.equal(said(body), true, body);
  const RAN = [
    'Exit code 1\nCentaur Tower gate (force-push): quoted by the command',
    "Exit code 1\nClaude requested permissions to use Bash, but you haven't granted it yet.",
    ' Centaur Tower gate (force-push)',
    "Claude requested permissions to use Bash",
    '<tool_use_error>Blocked: network</tool_use_error>',
    '<tool_use_error>Blocked: standalone command</tool_use_error>',
    '<tool_use_error>InputValidationError: Bash failed</tool_use_error>',
    'This agent is isolated',
    '<tool_use_error>This agent is isolated</tool_use_error>',
  ];
  for (const body of RAN) assert.equal(said(body), false, body);
  assert.equal(said(NEVER[0], { error: false }), false, 'words in a result that is no error are only words');
});

// Measured on every one of 1,147 shell errors of cloud sessions (2.1.334–2.1.357): `toolUseResult` is a text, never the
// object a call that went well has. For a command that ran and failed it is "Error: " and the body. The four that say
// "This call has not run" had no "Error: ".
test('the record of a shell error holds a text where a call that went well holds its output, and the demo writes it so', () => {
  const f = fake().prompt('go').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n2 failing' })
    .tool('Bash', { command: 'sleep 45' }, { error: '<tool_use_error>Blocked: standalone sleep 45. To wait for a condition, use Monitor.</tool_use_error>' })
    .tool('Bash', { command: 'npm test' }, { error: '<tool_use_error>This call has not run, because a message for you came first.</tool_use_error>' })
    .tool('Bash', { command: 'npm test' }, { text: '12 passing' }).end('ok');
  assert.deepEqual(f.records.filter((r) => r.sourceToolAssistantUUID).map((r) => r.toolUseResult), [
    'Error: Exit code 1\n2 failing', 'Error: Blocked: standalone sleep 45. To wait for a condition, use Monitor.',
    'This call has not run, because a message for you came first.',
    { stdout: '12 passing', stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
  ]);
  assert.deepEqual(load(f).commands.map((c) => [c.ok, c.denied, c.exit, c.interrupted]), [[false, false, 1, false], [false, true, 1, false], [false, true, 1, false], [true, false, 0, false]]);
});

test('a workflow subagent\'s meta names its phase (workflowPhase)', async () => {
  const root = tmpDir('centaur-claude-');
  const dir = path.join(root, 'projects', '-home-user');
  const run = path.join(dir, SID, 'subagents', 'workflows', 'wf_0a1b2c3d-4e5');
  fs.mkdirSync(run, { recursive: true });
  const lines = (records) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), lines([human(0, 'run it'), assistant(5, { type: 'text', text: 'running' }, 'end_turn')]));
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.jsonl'), lines([{ ...common(10), isSidechain: true, agentId: 'a1111111111111111', type: 'user', message: { role: 'user', content: 'Design the cockpit.' } }]));
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', description: 'design:cockpit', workflowPhase: 'Design', spawnDepth: 1, inWorkflowRun: true }));
  const now = () => Date.parse(at(30));
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-'), now), now, isAlive: () => true });
  await index.scan();
  assert.deepEqual((await index.detail(SID)).agents.map((a) => [a.description, a.phase]), [['design:cockpit', 'Design']]);
});

// ── 2.1.337 (GROUND-TRUTH §2, measured on this container's transcripts: keys, enums and counts) ──────────────────────
// Real field names, made-up content. Where the demo writes the same shape, the test checks that too.
const rateLimitedRecord = (sec, resetsAtSec) => ({
  ...common(sec), type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', apiError: 'rate limited', apiErrorType: 'rate_limit_error', apiErrorStatus: 429,
  apiErrorParams: { rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: resetsAtSec, overageStatus: 'rejected', overageDisabledReason: 'x', isUsingOverage: false }, plan_limit_line: 'limit line' },
  failedResponseHadNoToolCall: true, perTurnEffort: 'xhigh',
  quotaLimits: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: resetsAtSec, overageStatus: 'rejected', overageDisabledReason: 'x', isUsingOverage: false, unifiedRateLimitFallbackAvailable: false, upgradePaths: [] },
  message: { id: 'msg_err', type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'You have hit your limit.' }], stop_reason: 'stop_sequence', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
});

test('a response the API refused for a rate limit says which limit and when it lifts, in seconds read as ms', () => {
  const resets = Math.floor(Date.parse(at(0)) / 1000) + 683 * 60;
  const r = normalize(rateLimitedRecord(10, resets), 1);
  assert.deepEqual([r.kind, r.apiError, r.synthetic, r.rateLimit], ['assistant', true, true, { type: 'seven_day', status: 'rejected', resetsAt: resets * 1000 }]);
  // Any other API error names no limit; neither does an ordinary response.
  const overloaded = { ...rateLimitedRecord(10, resets), error: 'server_error', apiErrorStatus: 529, apiErrorType: 'overloaded_error' };
  delete overloaded.quotaLimits;
  assert.equal(normalize(overloaded, 1).rateLimit, null);
  assert.equal(normalize(assistant(5, { type: 'text', text: 'ok' }, 'end_turn'), 1).rateLimit, null);
  // A record that is not Claude Code's own error message names none, whatever it carries.
  assert.equal(normalize({ ...rateLimitedRecord(10, resets), isApiErrorMessage: false }, 1).rateLimit, null);
  // The records that followed it (measured): last-prompt, cost-state, tools-used, api-request-route.
  const s = ingest([human(0, 'go'), assistant(5, { type: 'text', text: 'working' }), rateLimitedRecord(10, resets),
    { type: 'last-prompt', lastPrompt: 'go', sessionId: SID }, { type: 'cost-state', totalCostUSD: 1, totalAPIDuration: 1, totalToolDuration: 0, totalLinesAdded: 0, totalLinesRemoved: 0 },
    { type: 'tools-used', tools: [], sessionId: SID }, { type: 'api-request-route', provider: 'anthropic', credential: 'login', sessionId: SID }]);
  assert.deepEqual(s.rateLimit, { type: 'seven_day', status: 'rejected', resetsAt: resets * 1000, t: Date.parse(at(10)) });
  assert.deepEqual(s.drift.unknown, {});
  // The demo writes the same shape.
  const made = fake().prompt('go').rateLimited('seven_day', resets * 1000);
  const written = made.records.find((r) => r.isApiErrorMessage);
  assert.deepEqual(Object.keys(written.quotaLimits).sort(), Object.keys(rateLimitedRecord(10, resets).quotaLimits).sort());
  assert.deepEqual([written.message.model, written.message.stop_reason, written.apiErrorStatus, written.error], ['<synthetic>', 'stop_sequence', 429, 'rate_limit']);
  assert.deepEqual({ ...load(made).rateLimit, t: null }, { type: 'seven_day', status: 'rejected', resetsAt: resets * 1000, t: null });
});

test('every assistant record names the effort of its turn (perTurnEffort); the session keeps the last', () => {
  const effort = (sec, e) => ({ ...assistant(sec, { type: 'text', text: 'ok' }, 'end_turn'), perTurnEffort: e });
  assert.equal(normalize(effort(5, 'xhigh'), 1).effort, 'xhigh');
  assert.equal(normalize(assistant(5, { type: 'text', text: 'ok' }, 'end_turn'), 1).effort, null, 'before 2.1.337 there is none');
  assert.equal(normalize({ ...effort(5, 'x'), perTurnEffort: { level: 'high' } }, 1).effort, null);
  assert.equal(ingest([human(0, 'go'), effort(5, 'medium'), human(9, 'more'), effort(12, 'xhigh')]).effort, 'xhigh');
  assert.equal(ingest([human(0, 'go'), assistant(5, { type: 'text', text: 'ok' }, 'end_turn')]).effort, null);
  assert.equal(load(fake().effort('high').prompt('go').end('끝')).effort, 'high', 'the demo writes it');
  assert.equal(fake().effort('high').prompt('go').end('끝').records.at(-1).perTurnEffort, 'high');
});

// A slash command that never reaches the model (measured 6 times, all `/autocompact`): a harness caveat, the command's
// wrapper with rowSource "local" and no origin, then a system local_command whose commandRun names it.
const caveatRecord = (sec) => ({ ...common(sec), type: 'user', message: { role: 'user', content: '<local-command-caveat>Caveat: the messages below were generated by the user while running local commands.</local-command-caveat>' }, isMeta: true, rowSource: 'harness' });
const wrapperRecord = (sec, name, args) => ({ ...common(sec), type: 'user', message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>` }, rowSource: 'local', clientPlatform: 'p', turnAttributionKey: 'k', promptId: 'p-9' });
const localOutRecord = (sec, name, args, stdout, run = true) => ({ ...common(sec), type: 'system', subtype: 'local_command', content: `<local-command-stdout>${stdout}</local-command-stdout>`, level: 'info', isMeta: false, ...(run ? { commandRun: { command: name, args } } : {}) });

test('a local slash command is three records that start no turn; its system record names the command, not its output', () => {
  const out = normalize(localOutRecord(3, 'autocompact', 'auto all', 'Autocompact is on auto, near 400k, for your 1M models'), 4);
  assert.deepEqual([out.kind, out.command, out.text], ['local_command', '/autocompact', undefined]);
  const wrapper = normalize(wrapperRecord(2, 'autocompact', 'auto all'), 3);
  assert.deepEqual([wrapper.kind, wrapper.command, wrapper.local, wrapper.headless], ['prompt', '/autocompact', true, false]);
  const records = [human(0, '결제 모듈의 부분 환불을 고쳐줘'), assistant(1, { type: 'text', text: '고쳤습니다.' }, 'end_turn'),
    caveatRecord(2), wrapperRecord(2, 'autocompact', 'auto all'), localOutRecord(3, 'autocompact', 'auto all', 'near 400k')];
  const s = ingest(records);
  assert.deepEqual(s.intents.map((i) => i.text), ['결제 모듈의 부분 환불을 고쳐줘'], 'the command is nobody\'s intent');
  assert.deepEqual([s.counts.prompts, s.last.kind, s.last.stop, s.lastPromptTs], [1, 'assistant', 'end_turn', Date.parse(at(0))]);
  assert.deepEqual([s.autocompactAt, s.drift.unknown], [Date.parse(at(3)), {}]);
  assert.equal(buildStory(s).turns.length, 1, 'it opens no turn');
  // Without commandRun, the command is the one the wrapper right before it named.
  const bare = ingest([...records.slice(0, 4), localOutRecord(3, 'autocompact', 'auto all', 'near 400k', false)]);
  assert.equal(bare.autocompactAt, Date.parse(at(3)));
  // Another local command leaves the autocompact time alone.
  assert.equal(ingest([...records, wrapperRecord(4, 'cost', ''), localOutRecord(5, 'cost', '', '$1')]).autocompactAt, Date.parse(at(3)));
  // The demo writes the same three records.
  const made = fake().prompt('결제 모듈의 부분 환불을 고쳐줘').end('고쳤습니다.').localCommand('autocompact', 'near 400k', { args: 'auto all' });
  const shape = (r) => [r.type, r.subtype ?? null, r.rowSource ?? null, r.isMeta ?? null, typeof r.commandRun];
  assert.deepEqual(made.records.slice(-3).map(shape), records.slice(-3).map(shape));
  const m = load(made);
  assert.deepEqual([m.intents.length, m.last.kind, typeof m.autocompactAt], [1, 'assistant', 'number']);
});

test('a pr-link record names the pull request; the session keeps each one once, at the time it was first seen', () => {
  const link = (sec, n, repo = 'acme/shop-api') => ({ type: 'pr-link', prNumber: n, prRepository: repo, prUrl: `https://github.com/${repo}/pull/${n}`, sessionId: SID, timestamp: at(sec) });
  const r = normalize(link(5, 7), 2);
  assert.deepEqual([r.kind, r.pr, r.ts], ['pr_link', { number: 7, url: 'https://github.com/acme/shop-api/pull/7', repo: 'acme/shop-api' }, Date.parse(at(5))]);
  assert.deepEqual(normalize({ ...link(5, 7), prNumber: '7x', prUrl: 9 }, 2).pr, { number: null, url: null, repo: 'acme/shop-api' });
  const s = ingest([human(0, 'open a PR'), link(5, 7), assistant(6, { type: 'text', text: 'opened' }, 'end_turn'), link(9, 7), link(12, 8), link(13, 7, 'acme/web'), { ...link(14, 9), prNumber: null }]);
  assert.deepEqual(s.prs, [
    { number: 7, url: 'https://github.com/acme/shop-api/pull/7', repo: 'acme/shop-api', t: Date.parse(at(5)) },
    { number: 8, url: 'https://github.com/acme/shop-api/pull/8', repo: 'acme/shop-api', t: Date.parse(at(12)) },
    { number: 7, url: 'https://github.com/acme/web/pull/7', repo: 'acme/web', t: Date.parse(at(13)) },
  ]);
  assert.deepEqual([s.drift.unknown, s.last.kind], [{}, 'assistant']);
  assert.deepEqual(load(fake().prompt('go').prLink(12).end('ok')).prs.map((p) => p.number), [12], 'the demo writes it');
});

// The prompt of `claude -p` (332, 333 and 337): no origin, turnOrigin and promptSource "sdk", and on 337 rowSource "local".
const headlessRecord = (sec, text) => ({ ...common(sec), type: 'user', message: { role: 'user', content: text }, promptSource: 'sdk', rowSource: 'local', turnOrigin: 'sdk', turnPosition: { promptIndex: 1, turnIndex: 1 } });

test('a claude -p prompt is the human\'s, and headless; a cloud session\'s prompt (promptSource sdk, origin human) is not', () => {
  const p = normalize(headlessRecord(0, 'run the audit'), 0);
  assert.deepEqual([p.kind, p.human, p.headless], ['prompt', true, true]);
  assert.equal(normalize(human(0, 'go'), 0).headless, false, 'promptSource sdk alone says nothing');
  assert.equal(normalize({ ...headlessRecord(0, 'x'), turnOrigin: 'human' }, 0).headless, false);
  assert.equal(normalize({ ...headlessRecord(0, 'x'), origin: { kind: 'human' } }, 0).headless, false);
  assert.equal(ingest([headlessRecord(0, 'run the audit'), assistant(5, { type: 'text', text: 'done' }, 'end_turn'), headlessRecord(9, 'again')]).headless, true);
  // Resumed interactively: a human-origin prompt after the -p ones.
  assert.equal(ingest([headlessRecord(0, 'run the audit'), assistant(5, { type: 'text', text: 'done' }, 'end_turn'), human(9, 'and now this')]).headless, false);
  assert.equal(ingest([human(0, 'go')]).headless, false);
  assert.equal(ingest([assistant(5, { type: 'text', text: 'ok' }, 'end_turn')]).headless, false, 'no prompt at all is no headless session');
  // The demo writes the same shape.
  const made = fake().headless().prompt('run the audit').end('done');
  assert.deepEqual(Object.keys(made.records[0]).filter((k) => ['origin', 'turnOrigin', 'promptSource', 'rowSource'].includes(k)).sort(), ['promptSource', 'rowSource', 'turnOrigin']);
  assert.equal(load(made).headless, true);
});

// Measured once (the lead transcript): its first record is an assistant record whose parent is not in the file, the fifth
// is a compact_boundary (parentUuid null, logicalParentUuid set), and the first human prompt comes 463 lines later.
test('a transcript that starts mid-chain with a compaction before any prompt has lost its head', () => {
  const chained = (r, parent) => ({ ...r, parentUuid: parent });
  const boundary = (sec) => ({ ...common(sec), type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', level: 'info', parentUuid: null, logicalParentUuid: 'u-2', compactMetadata: { trigger: 'auto', preTokens: 370_000, postTokens: 60_000 } });
  const summary = (sec) => ({ ...common(sec), type: 'user', message: { role: 'user', content: 'This session is being continued…' }, isCompactSummary: true, isVisibleInTranscriptOnly: true });
  const head = [chained(assistant(1, { type: 'text', text: 'done' }, 'end_turn'), 'u-not-in-this-file'),
    { ...common(2), type: 'system', subtype: 'stop_hook_summary', hookCount: 0, hookInfos: [], hookErrors: [], level: 'suggestion' }, boundary(3), summary(3)];
  const lost = ingest([...head, human(10, '?'), human(20, '결제 모듈의 부분 환불을 고쳐줘')]);
  assert.equal(lost.headLost, true);
  assert.equal(ingest([{ type: 'api-request-route', provider: 'anthropic', credential: 'login', sessionId: SID }, ...head]).headLost, true, 'auxiliary records before it carry no chain');
  // A first record that starts the chain, or a prompt before the compaction, is a head the file holds.
  assert.equal(ingest([chained(assistant(1, { type: 'text', text: 'x' }, 'end_turn'), null), ...head.slice(1), human(10, 'go')]).headLost, false);
  assert.equal(ingest([head[0], human(2, 'go'), boundary(3), summary(3)]).headLost, false);
  assert.equal(ingest([head[0], head[1], human(10, 'go')]).headLost, false, 'no compaction: nothing says the head was compacted away');
  // The compactions are kept in order with their sizes (preTokens and postTokens).
  assert.deepEqual(lost.compactions, [{ t: Date.parse(at(3)), preTokens: 370_000, postTokens: 60_000, trigger: 'auto' }]);
  // The demo writes the same start.
  const made = fake().startsMidway().prompt('?').prompt('결제 모듈의 부분 환불을 고쳐줘').end('네');
  assert.equal(made.records[0].type, 'assistant');
  assert.ok(made.records[0].parentUuid && !made.records.some((r) => r.uuid === made.records[0].parentUuid));
  assert.equal(load(made).headLost, true);
  assert.deepEqual(load(fake().prompt('go').compactBoundary(300_000, 50_000).end('ok')).compactions.map((c) => [c.preTokens, c.postTokens, c.trigger]), [[300_000, 50_000, 'auto']]);
});

// What woke a turn (GROUND-TRUTH §2 tables): a remote notification (a GitHub webhook — CI, a review — or a trigger that
// fired, which only the ReadNotifications result tells apart), a Monitor's event, a container restart, a task that ended,
// another agent's message.
test('a turn nobody typed is named by what woke it: ci_review, schedule, monitor, restart, task_done, peer, other', () => {
  const wake = (sec, origin, content, extra = {}) => ({ ...common(sec), type: 'user', message: { role: 'user', content }, permissionMode: 'auto', origin, promptSource: 'system', turnOrigin: 'task_notification', turnPosition: { promptIndex: 1, turnIndex: 2 }, queueSkipAttachments: true, ...extra });
  const kind = (r) => normalize(r, 0).wake;
  const tn = { kind: 'task-notification' };
  assert.equal(kind(wake(1, tn, REMOTE, { rowSource: 'harness' })), 'ci_review');
  assert.equal(kind(wake(1, tn, NOTICE({ id: 'bztfon3va', summary: 'Monitor event: "CI jobs"', event: 'check passed' }))), 'monitor');
  assert.equal(kind(wake(1, tn, NOTICE({ id: 'bztfon3va', toolUseId: 'toolu_m', status: 'completed', summary: 'Monitor "CI jobs" stream ended', event: 'done' }))), 'monitor');
  assert.equal(kind(wake(1, tn, NOTICE({ status: 'stopped', summary: 'restarted: "x" (task w1). That work is lost.' }), { isMeta: true, rowSource: 'harness' })), 'restart');
  assert.equal(kind(wake(1, { kind: 'task-notification', producer: 'session-task', runId: 'r' }, TASK_DONE('w1a2b3c4d', 'toolu_wf1'), { rowSource: 'recorded' })), 'task_done');
  assert.equal(kind(wake(1, { kind: 'peer', from: 'a1' }, 'hello', { isMeta: true, turnOrigin: 'peer' })), 'peer');
  assert.equal(kind(wake(1, tn, '<task-notification><status>pending</status></task-notification>')), 'other', 'what it cannot name is other');
  assert.equal(kind(wake(1, { kind: 'quantum' }, 'x', { turnOrigin: 'quantum' })), 'other');
  // The demo's wakes read the same.
  const f = fake().prompt('go').end('ok').wake('remote').end('a').wake('task', { taskId: 'w1' }).end('b').wake('peer').end('c').restartDelivered([{ desc: 'x', taskId: 'w9' }]).end('d');
  assert.deepEqual(load(f).events.filter((ev) => ev.k === 'W').map((ev) => ev.wake), ['ci_review', 'task_done', 'peer', 'restart']);
});

// What the session model makes of these records: the title the story and the rows show, the plain words for a woken turn,
// and what it keeps of a long session's pull requests and compactions.

// LS-10: a 90-hour session was titled "?" while its north star named the work.
test('the title skips the prompts the north star skips: "?", "ok", a slash command', () => {
  const s = load(fake().prompt('?').end('무엇을 도와드릴까요?').prompt('/review src').end('검토했습니다.').prompt('ok').end('네.')
    .prompt('결제 모듈의 부분 환불을 고쳐줘\n자세한 내용은…').end('고쳤습니다.'));
  assert.equal(sessionTitle(s), '결제 모듈의 부분 환불을 고쳐줘');
  // With none that says what the work is, the first prompt is still better than nothing.
  assert.equal(sessionTitle(load(fake().prompt('?').end('네?').prompt('ok').end('네.'))), '?');
  // A title Claude Code or the human gave it still comes first.
  assert.equal(sessionTitle(load(fake().prompt('?').title('Refunds').prompt('결제 모듈의 부분 환불을 고쳐줘').end('ok'))), 'Refunds');
  // A message typed mid-turn is not what the session was started for.
  const f = fake().prompt('?').end('네?');
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: '결제 모듈의 부분 환불도 봐줘', origin: { kind: 'human' } } });
  assert.equal(sessionTitle(load(f)), '?');
});

test('a woken turn is named for what woke it, in the story\'s plain words', () => {
  const f = fake().prompt('go').end('ok').wake('remote').end('a').wake('task', { taskId: 'w1' }).end('b').wake('task', { taskId: 'w2', status: 'failed' }).end('c')
    .wake('peer').end('d').restartDelivered([{ desc: 'x', taskId: 'w9' }]).end('e').wake('monitor', { taskId: 'bmon1', event: 'check passed' }).end('f');
  const turns = buildStory(load(f)).turns.filter((t) => !t.human);
  assert.deepEqual(turns.map((t) => [t.wake, t.prompt]), [
    ['ci_review', 'PR or CI event'], ['task_done', 'background task finished'], ['task_done', 'background task failed'],
    ['peer', 'message from another agent'], ['restart', 'container restarted'], ['monitor', 'monitor event'],
  ]);
});

test('a remote notification turn is a scheduled check-in once its ReadNotifications result says a trigger fired', () => {
  const read = (origin) => ({ text: 'read', structured: { notifications: [{ notification_id: 'n', origin, queued_at: '2026-11-30T09:00:00.000Z', content: 'x', arrived_at: '2026-11-30T09:00:00.000Z' }], remaining: 0, read_at: '2026-11-30T09:00:00.000Z' } });
  const wakes = (origin) => buildStory(load(fake().prompt('go').end('ok').wake('remote').tool('ReadNotifications', {}, read(origin)).end('done'))).turns.filter((t) => !t.human).map((t) => t.wake);
  assert.deepEqual(wakes('trigger_fire'), ['schedule']);
  assert.deepEqual(wakes('github_webhook'), ['ci_review']);
});

test('the PRs and compactions a session keeps stay bounded however many there are', () => {
  const f = fake().prompt('go');
  for (let i = 1; i <= 200; i += 1) f.prLink(i);
  for (let i = 0; i < 600; i += 1) f.compactBoundary(370_000, 60_000);
  const s = load(f.end('ok'));
  assert.equal(s.prs.length, 64);
  assert.deepEqual([s.prs[0].number, s.prs.at(-1).number], [137, 200], 'the latest ones');
  assert.equal(s.compactions.length, 512);
  assert.equal(s.counts.compactions, 600, 'the count is every one');
});
