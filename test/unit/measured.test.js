// Record shapes measured against a live Claude Code 2.1.332 session (see docs/GROUND-TRUTH.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir } from '../helpers.js';
import { normalize } from '../../src/core/normalize.js';
import { createSession, ingestLine } from '../../src/core/session.js';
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

test('the record that starts a turn nobody typed names its origin; the same text without a turn origin starts nothing', () => {
  const wake = (sec, origin, content, extra = {}) => ({ ...common(sec), type: 'user', message: { role: 'user', content }, permissionMode: 'auto', origin, promptSource: 'system', sentAtMs: Date.parse(at(sec)), queueSkipAttachments: true, ...extra });
  const turn = (turnIndex, turnOrigin) => ({ turnOrigin, turnPromptId: `p-${turnIndex}`, turnPosition: { promptIndex: 1, turnIndex } });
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
  assert.deepEqual(records.map((r, i) => normalize(r, i)).filter((r) => r.kind === 'wake' || r.kind === 'meta').map((r) => [r.kind, r.wake]), [['wake', 'other'], ['wake', 'other'], ['wake', 'peer'], ['meta', undefined], ['wake', 'task']]);
  assert.deepEqual([s.counts.prompts, s.counts.wakes, s.counts.meta, s.intents.length, s.drift.unknown], [1, 4, 1, 1, {}]);
  assert.deepEqual(buildStory(s).turns.map((t) => [t.wake, t.prompt, t.final.text]), [
    [null, 'open the PR and watch CI', 'The PR is open. Waiting for CI.'],
    ['other', 'notification', 'CI failed on the unit tests.'],
    ['schedule', 'scheduled check-in', 'Scheduled check: nothing new.'],
    ['peer', 'message from another agent', 'The review came back clean.'],
    ['task', 'background task finished', 'The workflow finished with two findings.'],
  ]);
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
  assert.deepEqual([woken.kind, woken.wake, woken.notice.taskId, woken.notice.status], ['wake', 'other', 'bztfon3va', null]);
});

test('TaskStop names the task it stopped and its kind', () => {
  const r = normalize(result(3, 'toolu_ts1', '{"message":"Successfully stopped task: wakpvk2np (Phase 2)"}', { message: 'Successfully stopped task: wakpvk2np (Phase 2)', task_id: 'wakpvk2np', task_type: 'local_workflow', command: 'Phase 2' }), 3);
  assert.deepEqual(r.structured.stopped, { id: 'wakpvk2np', type: 'local_workflow' });
  assert.equal(normalize(result(3, 'toolu_x', 'x', { task_id: 'wakpvk2np' }), 3).structured.stopped, null, 'a task id alone is not a stop');
});

test('a container restart is told twice — a notice with no task id, and a system reminder — and starts nothing either way', () => {
  const lost = NOTICE({ status: 'stopped', summary: 'The container running this session was restarted before background work reported back: "Final verification" (task w702xl096), "Docs pass" (task wpkjbzd9s). That work is lost — no result or further notification will arrive for it.' });
  // Its first copy enters the prompt queue, which names no origin and holds a human's mid-turn message too (measured):
  // the queue copy is not read as a restart. The copies Claude Code writes with an origin, and its reminder, are.
  const queued = normalize(enqueue(500, lost), 7);
  assert.equal(queued.kind, 'aux');
  // The same notice, delivered as a turn of its own (isMeta, rowSource harness): a wake that no task finished.
  const turn = normalize({ ...common(501), type: 'user', message: { role: 'user', content: lost }, isMeta: true, origin: { kind: 'task-notification' }, promptSource: 'system', rowSource: 'harness', turnOrigin: 'task_notification', turnPosition: { promptIndex: 3, turnIndex: 47 }, queueSkipAttachments: true }, 8);
  assert.deepEqual([turn.kind, turn.wake, turn.notice.restart, turn.notice.taskId], ['wake', 'other', true, null]);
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
