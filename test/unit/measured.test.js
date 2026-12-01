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
  f.raw({ type: 'cost-state', totalCostUSD: 0.0421, totalAPIDuration: 9100, totalToolDuration: 7200, totalLinesAdded: 12, totalLinesRemoved: 3, modelUsage: { 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 20, costUSD: 0.0421 } } });
  const s = load(f);
  assert.deepEqual(s.cost, { usd: 0.0421, apiMs: 9100, toolMs: 7200, linesAdded: 12, linesRemoved: 3 });
  assert.deepEqual(s.drift.unknown, {});
});

// ── Background work and wakes (measured on this machine, 2.1.332: a cloud session that ran workflows) ──
// The records below are written by hand in the measured shape: real field names, made-up content.
const SID = '0a1b2c3d-0000-4000-8000-000000000001';
const at = (sec) => new Date(Date.parse('2026-11-30T21:00:00.000Z') + sec * 1000).toISOString();
const common = (sec) => ({ parentUuid: null, isSidechain: false, uuid: `u-${sec}`, timestamp: at(sec), userType: 'external', entrypoint: 'remote', cwd: '/home/user', sessionId: SID, version: '2.1.332', gitBranch: 'main' });
const assistant = (sec, block, stop = 'tool_use') => ({ ...common(sec), type: 'assistant', message: { id: `msg_${sec}`, type: 'message', role: 'assistant', model: 'claude-fable-5-2', content: [block], stop_reason: stop, usage: { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 200 } } });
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
    result(3, 'toolu_ag1', [{ type: 'text', text: 'Async agent launched successfully.\nagentId: a0123456789abcdef' }], { isAsync: true, status: 'async_launched', agentId: 'a0123456789abcdef', description: 'explore', resolvedModel: 'claude-haiku-5-5', prompt: 'find it', outputFile: '/tmp/claude-0/tasks/a0123456789abcdef.output', canReadOutputFile: true, canContinueAgent: true }),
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
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, worktreePath: '/home/user/.claude/worktrees/wf_0a1b2c3d-4e5-1', spawnedWithWorktree: true, description: 'find:core', workflowPhase: 'Find', spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true, model: 'claude-fable-5-2', modelNotNamed: true, pickedEffortModel: 'claude-fable-5-2', inWorkflowRun: true }));
  fs.writeFileSync(path.join(run, 'agent-a1111111111111111.prefix.json'), '{}');
  fs.writeFileSync(path.join(run, 'journal.jsonl'), lines([{ type: 'launched' }, { type: 'started', key: 'k1', agentId: 'a1111111111111111', label: 'find:core', phase: 'Find' }, { type: 'result', key: 'k1', agentId: 'a1111111111111111', result: { findings: [] }, remoteControlDeviceReport: false, toolsUsed: ['Edit'], sessionId: SID }]));

  const now = () => Date.parse(at(600));
  const state = new State(tmpDir('centaur-home-'), now);
  const index = new Index({ roots: [root], state, now, isAlive: () => true });
  await index.scan();
  const d = await index.detail(SID);
  assert.deepEqual(d.agents.map((a) => [a.agentId, a.type, a.description, a.workflow, a.status, a.background, a.tools]), [['a1111111111111111', 'workflow-subagent', 'find:core', 'wf_0a1b2c3d-4e5', 'completed', false, 2]]);
  // The subagent was given a worktree of its own (`worktreePath`; its records carry it as cwd): the
  // edit it made there changed no file of the session's tree, so the session has nothing to verify.
  assert.deepEqual([d.background.map((b) => [b.taskId, b.runId, b.status]), d.status.state, d.status.reason, d.evidence], [[['w1a2b3c4d', 'wf_0a1b2c3d-4e5', 'running']], 'working', 'background', 'na']);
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
  fs.writeFileSync(path.join(run, 'agent-a2222222222222222.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, description: 'fix:core', workflowPhase: 'Fix', spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true, model: 'claude-fable-5-2', modelNotNamed: true, pickedEffortModel: 'claude-fable-5-2', inWorkflowRun: true }));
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
