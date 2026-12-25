import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, growth, load, T0 } from '../helpers.js';
import { createSession, ingestLine, sessionTitle } from '../../src/core/session.js';

test('only human prompts enter the intent ledger', () => {
  const f = fake().prompt('결제 모듈을 리팩터링해줘').meta('Base directory for this skill').end('완료').prompt('테스트도 추가해줘').end('추가했습니다');
  const s = load(f);
  assert.deepEqual(s.intents.map((i) => i.text), ['결제 모듈을 리팩터링해줘', '테스트도 추가해줘']);
  assert.equal(s.counts.prompts, 2);
  assert.equal(s.counts.meta, 1);
});

test('an item a Stop hook handed back, whoever wrote it, is neither an intent nor the human\'s last prompt (D111)', () => {
  const f = fake().prompt('결제 모듈을 고쳐줘').end('끝');
  const promptTs = load(f).lastPromptTs;
  f.stopFeedback('p-1', '조종사가 남긴 다음 걸음').say('이어 갑니다.').end('계속했습니다.');
  const s = load(f);
  assert.deepEqual([s.intents.length, s.lastPromptTs], [1, promptTs]);
});

test('usage is counted once per API message even when it is split across records', () => {
  const f = fake({ context: 1000 }).prompt('go');
  f.say('먼저 파일을 읽겠습니다').tool('Read', { file_path: '/work/shop-api/a.js' }); // text + tool_use share one message
  f.end('done');
  const s = load(f);
  const msgs = new Map(f.records.filter((r) => r.type === 'assistant').map((r) => [r.message.id, r.message.usage]));
  assert.equal(msgs.size, 2);
  const expectOut = [...msgs.values()].reduce((a, u) => a + u.output_tokens, 0);
  assert.equal(s.usage.output, expectOut);
  const last = [...msgs.values()].at(-1);
  assert.equal(s.usage.context, last.input_tokens + last.cache_read_input_tokens + last.cache_creation_input_tokens);
});

test('a tool call without a result stays pending; a finished one does not', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).pending('Bash', { command: 'npm run build' });
  const s = load(f);
  assert.equal(s.pending.size, 1);
  assert.equal([...s.pending.values()][0].name, 'Bash');
  assert.equal(s.counts.tools, 2);
});

test('the file ledger tracks reads, edits and writes with paths relative to the session cwd', () => {
  const f = fake().prompt('go')
    .tool('Read', { file_path: '/work/shop-api/src/pay.js' }, { text: '…' })
    .tool('Edit', { file_path: '/work/shop-api/src/pay.js', old_string: 'a\nb', new_string: 'a\nb\nc\nd' })
    .tool('Write', { file_path: '/work/shop-api/test/pay.test.js', content: '1\n2\n3\n' })
    .tool('Read', { file_path: '/etc/hosts' }, { text: '…' });
  const s = load(f);
  const pay = s.files.get('src/pay.js');
  assert.deepEqual([pay.reads, pay.edits, pay.added, pay.removed], [1, 1, 4, 2]);
  const t = s.files.get('test/pay.test.js');
  assert.deepEqual([t.writes, t.added], [1, 3]);
  assert.ok(s.files.has('/etc/hosts'), 'paths outside the cwd stay absolute');
  assert.equal(s.counts.edits, 2);
});

test('a command record keeps the line its check starts on and what it sends, as the command reader read the full command', () => {
  const s = load(fake().prompt('go')
    .tool('Bash', { command: 'cd app\nnpm test && git push origin main' }, { text: 'ok' })
    .tool('PowerShell', { command: 'Set-Location app\nnpm test' }, { text: 'ok' })
    .tool('Bash', { command: `echo ${'x'.repeat(700)}\nnpm test && gh pr create --fill` }, { text: 'ok' })
    .tool('Bash', { command: 'ls' }, { text: '' })
    .end('done'));
  assert.deepEqual(s.commands.map((c) => [c.checkLine, c.outbound]), [
    [1, [{ kind: 'push', remote: 'origin', branch: 'main', force: false }]],
    [1, []],
    [1, [{ kind: 'pr_create' }]],   // read from the command as typed, not from the clipped text the record keeps
    [null, []],
  ]);
});

test('shell commands record outcome, exit code and a category', () => {
  const f = fake().prompt('go')
    .tool('Bash', { command: 'npm test', description: 'Run tests' }, { error: 'Exit code 1\n1 failing' })
    .tool('Bash', { command: 'git status' }, { text: 'clean' });
  const s = load(f);
  assert.deepEqual(s.commands.map((c) => [c.cmd, c.category, c.ok, c.exit]), [['npm test', 'test', false, 1], ['git status', 'git', true, 0]]);
  assert.equal(s.counts.toolErrors, 1);
});

test('subagents are linked from the Agent tool call to their agent id and status', () => {
  const f = fake().prompt('go').agent({ type: 'Explore', description: '결제 코드 탐색', build: (a) => a.tool('Grep', { pattern: 'charge' }, { text: '3 files' }).end('found') });
  const s = load(f);
  const [a] = s.agents;
  assert.equal(a.type, 'Explore');
  assert.equal(a.description, '결제 코드 탐색');
  assert.equal(a.status, 'completed');
  assert.equal(a.agentId, f.agents[0].agentId);
});

test('task tools rebuild the task list and its status history', () => {
  const f = fake().prompt('go')
    .tool('TaskCreate', { subject: '파서 작성', description: 'd', activeForm: '파서 작성 중' }, { text: 'Task #1 created successfully: 파서 작성' })
    .tool('TaskCreate', { subject: '테스트 작성', description: 'd' }, { text: 'Task #2 created successfully: 테스트 작성' })
    .tool('TaskUpdate', { taskId: '1', status: 'in_progress' }, { text: 'Updated task #1 status' })
    .tool('TaskUpdate', { taskId: '1', status: 'completed' }, { text: 'Updated task #1 status' });
  const s = load(f);
  assert.deepEqual(s.tasks.map((t) => [t.id, t.subject, t.status]), [['1', '파서 작성', 'completed'], ['2', '테스트 작성', 'pending']]);
  assert.deepEqual(s.taskLog.map((t) => [t.id, t.status]), [['1', 'in_progress'], ['1', 'completed']]);
});

test('TodoWrite replaces the whole list', () => {
  const f = fake().prompt('go').tool('TodoWrite', { todos: [{ content: 'A', status: 'completed', activeForm: 'Doing A' }, { content: 'B', status: 'in_progress', activeForm: 'Doing B' }] }, { text: 'ok' });
  const s = load(f);
  assert.deepEqual(s.tasks.map((t) => [t.subject, t.status]), [['A', 'completed'], ['B', 'in_progress']]);
});

test('the title prefers an explicit title over the first prompt', () => {
  const plain = load(fake().prompt('로그인 버그를 고쳐줘\n자세한 내용은…').end('ok'));
  assert.equal(sessionTitle(plain), '로그인 버그를 고쳐줘');
  const titled = load(fake().prompt('로그인 버그를 고쳐줘').title('Auth hotfix').end('ok'));
  assert.equal(sessionTitle(titled), 'Auth hotfix');
});

test('malformed lines and unknown record types are counted, never thrown', () => {
  const f = fake().prompt('go').raw({ type: 'quantum-flux' }).raw({ type: 'quantum-flux' }).end('ok');
  const s = load(f, ['{"type":"user","message":', '   ']);
  assert.equal(s.badLines, 1);
  assert.deepEqual(s.drift.unknown, { 'quantum-flux': 2 });
  assert.equal(s.counts.prompts, 1);
});

test('compaction is counted and interrupts are recorded', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).compact({ preTokens: 170000 }).end('ok');
  f.raw({ type: 'user', timestamp: new Date(T0 + 99000).toISOString(), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
  const s = load(f);
  assert.equal(s.counts.compactions, 1);
  assert.equal(s.counts.interrupts, 1);
  assert.equal(s.usage.contextPeak >= s.usage.context, true);
});

test('session metadata comes from the records', () => {
  const s = load(fake({ branch: 'feat/pay', model: 'claude-model-b' }).prompt('go').end('ok'));
  assert.deepEqual([s.cwd, s.branch, s.model, s.version], ['/work/shop-api', 'feat/pay', 'claude-model-b', '2.1.332']);
  assert.equal(s.firstTs, T0);
  assert.equal(s.last.stop, 'end_turn');
});

test('a queued task notification completes the background agent it names', () => {
  const f = fake().prompt('go').agent({ type: 'Explore', description: '조사', background: true, build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }) });
  const agentId = f.agents[0].agentId;
  assert.equal(load(f).agents[0].status, 'async_launched');
  f.raw({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(f.clock + 5000).toISOString(), content: `<task-notification>\n<task-id>${agentId}</task-id>\n<status>completed</status>\n</task-notification>` });
  const s = load(f);
  assert.deepEqual([s.agents[0].status, s.agents[0].endTs], ['completed', f.clock + 5000]);
  assert.deepEqual(s.drift.unknown, {});
});

// ── regressions from the adversarial design review ────────────────────────────────────────────
test('a question left unanswered is no longer pending once the human moves on', () => {
  const f = fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] });
  f.prompt('됐고, B로 가자').end('B로 진행했습니다');
  const s = load(f);
  assert.equal(s.pending.size, 0);
  assert.equal(s.events.find((e) => e.k === 'U').orphan, true);
});

test('an interrupt also releases whatever was pending', () => {
  const f = fake().prompt('go').pending('Bash', { command: 'npm run build' });
  f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user for tool use]' } });
  assert.equal(load(f).pending.size, 0);
});

test('sidechain records stored inline in the main transcript do not disturb the main session', () => {
  const f = fake({ context: 150_000 }).prompt('go').say('위임합니다');
  const before = load(f).usage.context;
  f.raw({ type: 'assistant', isSidechain: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'msg_side', model: 'claude-model-c', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'side1', name: 'Bash', input: { command: 'npm test' } }], usage: { input_tokens: 4, output_tokens: 9, cache_read_input_tokens: 9000, cache_creation_input_tokens: 960 } } });
  const s = load(f);
  assert.deepEqual([s.usage.context, s.counts.tools, s.pending.size, s.counts.sidechain], [before, 0, 0, 1]);
});

test('a local slash command is neither an intent nor an open turn', () => {
  const f = fake().prompt('리팩터링해줘').end('끝');
  f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '<command-name>/model</command-name><command-message>model</command-message><command-args>model-a</command-args>' } });
  f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '<local-command-stdout>Set model to model-a</local-command-stdout>' } });
  const s = load(f);
  assert.deepEqual(s.intents.map((i) => i.text), ['리팩터링해줘']);
  assert.deepEqual([s.last.kind, s.last.stop], ['assistant', 'end_turn']);
});

test('a message the human typed mid-turn is kept as an intent without opening a new turn', () => {
  const f = fake().prompt('importer를 만들어줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: 'CSV만 지원하면 돼', origin: { kind: 'human' } } });
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', origin: { kind: 'task-notification' } } });
  f.end('끝');
  const s = load(f);
  assert.deepEqual(s.intents.map((i) => [i.text, !!i.queued]), [['importer를 만들어줘', false], ['CSV만 지원하면 돼', true]]);
});

test('shell commands keep a bounded summary plus what the analysis found', () => {
  const body = 'x'.repeat(50_000);
  const f = fake().prompt('go')
    .tool('Bash', { command: `cat > src/big.js <<'EOF'\n${body}\nEOF` }, { text: '' })
    .tool('Bash', { command: 'npm test 2>&1 | tail -5' }, { text: 'ok' });
  const s = load(f);
  assert.ok(s.commands[0].cmd.length <= 600);
  assert.deepEqual([s.commands[0].category, s.commands[0].mutating], ['other', true]);
  assert.deepEqual([s.commands[1].category, s.commands[1].masked], ['test', true]);
  assert.deepEqual(s.changeLines, [s.commands[0].line]);
});

test('a turn that ends on an API error is remembered as failed', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  assert.equal(load(f).last.apiError, true);
});

// ── background work (D37): background shells, monitors, stops, restarts and the human's last prompt ──────────────────────────
const MIN = 60_000;

test('a background shell is kept with its task id, command and output file; its notice closes it and the command row', () => {
  const f = fake().prompt('e2e 돌려줘').background('npm run e2e', { desc: 'e2e 실행', taskId: 'be2e00001' }).end('돌리는 중');
  const open = load(f);
  assert.deepEqual(open.shells.map((x) => [x.taskId, x.cmd, x.desc, x.status, x.endTs, x.outputPath.endsWith('be2e00001.output')]), [['be2e00001', 'npm run e2e', 'e2e 실행', null, null, true]]);
  f.tick(4 * MIN).shellDone('be2e00001', { exit: 0, delivered: true });
  const s = load(f);
  assert.deepEqual(s.shells.map((x) => [x.status, x.exit, x.by]), [['completed', 0, 'notice']]);
  assert.deepEqual(s.commands.map((c) => [c.ok, c.exit, c.background]), [[true, 0, true]]);
  // A notice for a task this transcript never launched changes nothing.
  f.shellDone('bnotmine1', { exit: 2 });
  assert.deepEqual(load(f).shells.map((x) => x.taskId), ['be2e00001']);
});

test('a Bash call Claude Code moved to the background itself is a background run, though the call did not ask for it', () => {
  const f = fake().prompt('go');
  f.tool('Bash', { command: 'npm test' }, { text: 'Command running in background with ID: bauto0001.', structured: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: 'bauto0001' } }).end('ok');
  const s = load(f);
  assert.deepEqual([s.commands[0].background, s.commands[0].ok, s.shells[0].outputPath], [true, null, null], 'its launch is not a passing test');
});

test('a background check with a soft end follows the exit code its notice names; a notice that names none leaves the result hidden', () => {
  const ran = (end) => { const f = fake().prompt('go').background('npm test && git diff --stat', { desc: 'test', taskId: 'b1soft001' }).end('돌리는 중'); const s = load(end ? end(f) : f); const c = s.commands[0]; return [c.ok, c.exit, c.masked]; };
  assert.deepEqual(ran(null), [null, null, false], 'its launch says nothing of how it went');
  assert.deepEqual(ran((f) => f.shellDone('b1soft001', { exit: 0 })), [true, 0, false]);
  assert.deepEqual(ran((f) => f.shellDone('b1soft001', { exit: 1 })), [false, 1, false]);
  assert.deepEqual(ran((f) => f.notify('b1soft001', { summary: 'Background command "test" completed' })), [true, 0, true]);
});

test('a monitor is kept with what it watches; a TaskStop closes it; a restart is remembered by its line', () => {
  const f = fake().prompt('go').monitor('빌드 로그', { taskId: 'bmon00002' }).monitorEvent('bmon00002', 'built', { desc: '빌드 로그' }).stopTask('bmon00002', 'local_bash', 'tail -f log');
  f.restart([{ desc: 'nightly', taskId: 'w0001aaaa' }]).end('ok');
  const s = load(f);
  assert.deepEqual(s.monitors.map((m) => [m.taskId, m.desc, m.events, m.lastEvent, m.status, m.by, m.timeoutMs]), [['bmon00002', '빌드 로그', 1, 'built', 'killed', 'stop', 1_800_000]]);
  assert.equal(s.events.find((ev) => ev.l === s.restart.l), undefined, 'a restart starts nothing and is no event of the story');
  assert.equal(s.counts.wakes, 0);
});

test('the human\'s last prompt: its time and permission mode — a steer counts, a local slash command does not', () => {
  const f = fake().prompt('리팩터링해줘', { mode: 'acceptEdits' }).say('시작합니다.');
  const first = load(f);
  assert.deepEqual([first.promptMode, first.lastPromptTs], ['acceptEdits', Date.parse(f.records[0].timestamp)]);
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: '테스트도 같이', origin: { kind: 'human' } } });
  const steered = load(f);
  assert.deepEqual([steered.promptMode, steered.lastPromptTs], ['acceptEdits', f.clock]);
  f.end('끝').tick(MIN).prompt('<command-name>/cost</command-name>', { mode: 'default' });
  f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '<local-command-stdout>$0.12</local-command-stdout>' } });
  const local = load(f);
  assert.deepEqual([local.promptMode, local.lastPromptTs], ['acceptEdits', steered.lastPromptTs], 'a command that never reached the model is not the human\'s last prompt');
});

test('a plan the human approved ends the plan mode of the prompt before it: no mode is said until their next prompt says one', () => {
  const plan = (res) => fake().prompt('계획부터 세워줘', { mode: 'plan' }).say('읽어 봅니다.').tool('ExitPlanMode', { plan: '1. 고친다' }, res);
  const approved = { text: 'User has approved your plan. You can now start coding.' };
  assert.equal(load(plan({ pending: true })).promptMode, 'plan', 'still asked');
  assert.equal(load(plan({ error: 'The user doesn\'t want to proceed with this tool use. The tool use was rejected.', denial: 'user-rejected' })).promptMode, 'plan', 'refused: planning goes on');
  assert.equal(load(plan({ error: 'You are not in plan mode.' })).promptMode, 'plan', 'it failed by itself');
  assert.equal(load(plan(approved)).promptMode, null, 'approved: which mode follows is not written');
  assert.equal(load(plan(approved).end('했습니다.').prompt('이어서', { mode: 'acceptEdits' })).promptMode, 'acceptEdits');
  assert.equal(load(plan(approved).end('했습니다.').prompt('다시 계획부터', { mode: 'plan' })).promptMode, 'plan');
  // Under another mode the plan was the model's own to enter: what the prompt said is still the last word on the mode.
  assert.equal(load(fake().prompt('고쳐줘', { mode: 'bypassPermissions' }).tool('ExitPlanMode', { plan: '1. 고친다' }, approved)).promptMode, 'bypassPermissions');
  // But not that it is the default one: the human may have approved it into another, and a loose mode is not to be called so.
  assert.equal(load(fake().prompt('고쳐줘', { mode: 'default' }).tool('ExitPlanMode', { plan: '1. 고친다' }, approved)).promptMode, null);
});

test('a plan mode the session entered in the middle of a turn is its mode, until the plan is approved or a prompt says another', () => {
  const enter = (mode, res) => fake().prompt('고쳐줘', { mode }).say('먼저 계획합니다.').tool('EnterPlanMode', {}, res);
  const entered = { text: 'Entered plan mode.' };
  assert.equal(load(enter('acceptEdits', entered)).promptMode, 'plan');
  assert.equal(load(enter(undefined, entered)).promptMode, 'plan', 'a prompt whose record names no mode');
  assert.equal(load(enter('acceptEdits', { pending: true })).promptMode, 'acceptEdits', 'not entered yet');
  assert.equal(load(enter('acceptEdits', { error: 'The user doesn\'t want to proceed with this tool use. The tool use was rejected.', denial: 'user-rejected' })).promptMode, 'acceptEdits', 'refused');
  assert.equal(load(enter('acceptEdits', { error: 'Exit code 1' })).promptMode, 'acceptEdits', 'it failed by itself');
  const approved = { text: 'User has approved your plan. You can now start coding.' };
  assert.equal(load(enter('acceptEdits', entered).tool('ExitPlanMode', { plan: '1. 고친다' }, approved)).promptMode, null, 'approved: which mode follows is not written');
  assert.equal(load(enter('acceptEdits', entered).end('계획했습니다.').prompt('그냥 해줘', { mode: 'acceptEdits' })).promptMode, 'acceptEdits');
});

test('a Stop hook that sent a directive leaves one D event where it arrived, with the human\'s words', () => {
  // As 2.1.332 writes it (attachment, feedback record, summary) and as 2.1.334 does (no attachment): one continuation each.
  for (const attachment of [true, false]) {
    const f = fake().prompt('go').end('끝').stopFeedback('dir-1', 'README도 갱신해줘', { attachment }).say('README를 갱신합니다.').end('갱신했습니다.');
    const s = load(f);
    const first = f.records.findIndex((r) => r.attachment?.type === 'hook_blocking_error' || r.isMeta);
    assert.deepEqual(s.events.filter((ev) => ev.k === 'D').map((ev) => [ev.l, ev.hook, ev.directives]), [[first, 'Stop', [{ id: 'dir-1', text: 'README도 갱신해줘' }]]], `attachment: ${attachment}`);
    assert.deepEqual([...s.deliveredDirectives], ['dir-1']);
    assert.equal(s.counts.prompts, 1, 'the feedback is not a prompt');
  }
});

test('the time of the main transcript\'s last assistant record is kept: tool results, prompts, attachments and system records after it do not move it', () => {
  const f = fake().prompt('테스트를 돌려줘').say('돌립니다.').pending('Bash', { command: 'npm test' });
  const toolUse = f.records.at(-1);
  const said = Date.parse(toolUse.timestamp);
  assert.equal(load(f).lastAssistantTs, said);
  f.tick(60_000);
  const result = f.base('user');
  result.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse.message.content[0].id, content: 'ok', is_error: false }] };
  f.records.push(result);
  f.tick(1000).prompt('다음은?');
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command' } });
  f.raw({ type: 'system', subtype: 'informational', level: 'info', content: '…', timestamp: new Date(f.clock + 1).toISOString() });
  // A subagent's assistant record stored inline (older versions) is not the main transcript's.
  f.raw({ type: 'assistant', isSidechain: true, timestamp: new Date(f.clock + 2).toISOString(), message: { id: 'msg_side', model: 'other-model', stop_reason: 'end_turn', content: [{ type: 'text', text: '…' }], usage: { input_tokens: 4, output_tokens: 9, cache_read_input_tokens: 9000, cache_creation_input_tokens: 960 } } });
  const s = load(f);
  assert.deepEqual([s.lastAssistantTs, s.lastTs > said + 60_000], [said, true]);
  // The next assistant record moves it; one without a time takes the transcript's latest, as every other time here does.
  f.tick(3000).end('통과했습니다.');
  assert.equal(load(f).lastAssistantTs, Date.parse(f.records.at(-1).timestamp));
  const untimed = { ...f.records.at(-1), uuid: 'ffffffff-0000-4000-8000-00000000000f' };
  delete untimed.timestamp;
  assert.equal(load(f, [JSON.stringify(untimed)]).lastAssistantTs, load(f).lastTs);
  assert.equal(load(fake().prompt('아직 답이 없다')).lastAssistantTs, null, 'none yet');
});

test('an edited file keeps the directory its last edit was written from: a read of the same relative path after a cd does not move it (E14)', () => {
  const f = fake({ cwd: '/work/shop' }).prompt('고쳐').tool('Edit', { file_path: '/work/shop/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.tool('Bash', { command: 'cd pkg' }, { text: '' });
  f.cwd = '/work/shop/pkg';
  f.tool('Read', { file_path: '/work/shop/pkg/src/a.js' }, { text: 'x' }).end('봤습니다.');
  const s = load(f);
  const a = s.files.get('src/a.js');
  assert.deepEqual([s.cwdNow, a.edits, a.reads, a.editCwd], ['/work/shop/pkg', 1, 1, '/work/shop'], 'the edit was written from /work/shop; the read since names another file');
  // An edit whose result is an error gives the file back the directory it had; a file only read has none.
  const g = fake({ cwd: '/work/shop' }).prompt('고쳐').tool('Edit', { file_path: '/work/shop/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  g.tool('Bash', { command: 'cd pkg' }, { text: '' });
  g.cwd = '/work/shop/pkg';
  g.tool('Edit', { file_path: '/work/shop/pkg/src/a.js', old_string: 'x', new_string: 'y' }, { error: 'String to replace not found in file.' }).end('못 고쳤습니다.');
  const failed = load(g).files.get('src/a.js');
  assert.deepEqual([failed.edits, failed.editCwd], [1, '/work/shop']);
  const h = fake({ cwd: '/work/shop' }).prompt('봐').tool('Read', { file_path: '/work/shop/src/b.js' }, { text: 'x' }).end('봤습니다.');
  assert.equal(load(h).files.get('src/b.js').editCwd, undefined);
});

test('an edit that fails while a later edit of the same file is still out does not take that edit\'s directory back (E14)', () => {
  // Edited from /work/shop, then from pkg twice in one batch: the first of the two fails, the second is written.
  const batch = (errs) => {
    const f = fake({ cwd: '/work/shop' }).prompt('고쳐').tool('Edit', { file_path: '/work/shop/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
    f.tool('Bash', { command: 'cd pkg' }, { text: '' });
    f.cwd = '/work/shop/pkg';
    const ids = errs.map((_, i) => {
      f.pending('Edit', { file_path: '/work/shop/pkg/src/a.js', old_string: `x${i}`, new_string: `y${i}` });
      return f.records.at(-1).message.content.find((b) => b.type === 'tool_use').id;
    });
    ids.forEach((id, i) => {
      const r = f.base('user');
      r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: errs[i] ? 'String to replace not found in file.' : 'ok', is_error: errs[i] }] };
      f.records.push(r);
      f.tick(300);
    });
    const a = load(f.end('끝.')).files.get('src/a.js');
    return [a.edits, a.editCwd];
  };
  assert.deepEqual(batch([true, false]), [2, '/work/shop/pkg'], 'the first fails: the second, written from pkg, keeps pkg');
  assert.deepEqual(batch([false, true]), [2, '/work/shop/pkg'], 'the second fails: the first was written from pkg too');
  assert.deepEqual(batch([true, true]), [1, '/work/shop'], 'both fail: the edit before them, from /work/shop');
  assert.deepEqual(batch([true, false, true]), [2, '/work/shop/pkg'], 'the first and the last fail: the middle one stands');
});

test('a failed edit takes back only its own directory, in whatever order the results of the edits still out come (W3 fix round 2, item D-6)', () => {
  // Edited from /work/shop, then three edits of the same relative path still out at once, each from its own directory.
  // Whatever fails and in whatever order the results come, the file keeps the directory of its last edit that stands.
  const dirs = ['/work/shop/pkg', '/work/shop/lib', '/work/shop/app'];
  const batch = (errs, order) => {
    const f = fake({ cwd: '/work/shop' }).prompt('고쳐').tool('Edit', { file_path: '/work/shop/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
    const ids = dirs.map((dir, i) => {
      f.cwd = dir;
      f.pending('Edit', { file_path: `${dir}/src/a.js`, old_string: `x${i}`, new_string: `y${i}` });
      return f.records.at(-1).message.content.find((b) => b.type === 'tool_use').id;
    });
    for (const i of order) {
      const r = f.base('user');
      r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: ids[i], content: errs[i] ? 'String to replace not found in file.' : 'ok', is_error: errs[i] }] };
      f.records.push(r);
      f.tick(300);
    }
    const a = load(f.end('끝.')).files.get('src/a.js');
    return [a.edits, a.editCwd];
  };
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (let mask = 0; mask < 8; mask += 1) {
    const errs = dirs.map((_, i) => (mask & (1 << i)) !== 0);
    const stands = dirs.filter((_, i) => !errs[i]);
    const want = [1 + stands.length, stands.at(-1) ?? '/work/shop'];
    for (const order of orders) assert.deepEqual(batch(errs, order), want, `fails ${JSON.stringify(errs)}, results in the order ${order}`);
  }
});

test('edits that fail while many others are still out are taken back in time that grows with their number, not its square', () => {
  // One batch of n edits of n files, every one of which fails: each failure looks for a later edit of its own file.
  const batch = (n) => {
    const f = fake({ cwd: '/work/shop' }).prompt('고쳐');
    const ids = [];
    for (let i = 0; i < n; i += 1) {
      f.pending('Edit', { file_path: `/work/shop/src/f${i}.js`, old_string: 'a', new_string: 'b' });
      ids.push(f.records.at(-1).message.content.find((b) => b.type === 'tool_use').id);
    }
    for (const id of ids) {
      const r = f.base('user');
      r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'String to replace not found in file.', is_error: true }] };
      f.records.push(r);
    }
    return f.records.map((r) => JSON.stringify(r)).join('\n');
  };
  const run = (text) => {
    const s = createSession({ id: 'g', file: 'mem.jsonl', project: 'mem' });
    text.split('\n').forEach((line, i) => ingestLine(s, line, i));
    assert.equal(s.counts.edits, 0);
  };
  // Eight times the edits: linear work takes 8x, square work 64x, against a limit of 24x. At four times (16x square
  // against 12x) work that grew as n^1.7 passed on one runner and failed on another.
  const took = growth(batch(16000), batch(2000), run);
  assert.ok(took.ok, took.detail);
});

test('a GitHub pull request tool\'s call keeps the pull request its input names, and no other event has the key', () => {
  const s = load(fake().prompt('go')
    .tool('mcp__github__merge_pull_request', { owner: 'Acme', repo: 'web', pullNumber: 8 }, { text: 'merged' })
    .tool('mcp__github__create_pull_request', { owner: 'acme', repo: 'web', title: 't', head: 'a', base: 'main' }, { text: '{"number":12}' })
    .tool('mcp__other__merge_pull_request', { id: 3 }, { text: 'merged' })
    .tool('mcp__github__merge_pull_request', { owner: 'a b', repo: 'web', pullNumber: '8' }, { text: 'merged' })
    .tool('mcp__github__pull_request_read', { owner: 'acme', repo: 'web', pullNumber: 8 }, { text: '{}' }).end('ok'));
  const calls = s.events.filter((e) => e.k === 'U');
  assert.deepEqual(calls.map((e) => ('pr' in e ? e.pr : 'none')), [
    { number: 8, repo: 'Acme/web' }, { number: null, repo: 'acme/web' }, { number: null, repo: null }, { number: null, repo: null }, 'none',
  ]);
});

test('a denied call is no tool error, whatever its tool: its event says it was denied, and only a call that ran and failed is counted', () => {
  const no = { error: "The user doesn't want to proceed with this tool use. The tool use was rejected", denial: 'user-rejected' };
  const s = load(fake().prompt('go')
    .tool('Bash', { command: 'git push' }, no).tool('mcp__github__merge_pull_request', { owner: 'acme', repo: 'web', pullNumber: 8 }, no)
    .tool('Agent', { description: 'review', prompt: 'x' }, no).tool('Workflow', { script: 'x' }, no)
    .tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, no)
    .tool('Bash', { command: 'ls nowhere' }, { error: 'Exit code 2\nNo such file' }).tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'a' }).end('ok'));
  const calls = s.events.filter((e) => e.k === 'U');
  assert.deepEqual(calls.map((e) => [e.name, e.err, e.denied ?? null]), [
    ['Bash', true, true], ['mcp__github__merge_pull_request', true, true], ['Agent', true, true], ['Workflow', true, true], ['Edit', true, true], ['Bash', true, null], ['Read', false, null],
  ]);
  assert.ok(calls.slice(5).every((e) => !('denied' in e)), 'the key is there only on a denied call');
  assert.deepEqual([s.counts.tools, s.counts.toolErrors], [7, 1]);
  assert.deepEqual([s.commands.map((c) => c.denied), s.counts.edits], [[true, false], 0], 'the shell path and the edit taken back are as before');
});

test('a denied Agent call started no subagent, so the session lists none; one whose call failed otherwise is still listed as failed', () => {
  const no = { error: "The user doesn't want to proceed with this tool use. The tool use was rejected", denial: 'user-rejected' };
  const unasked = { error: "Claude requested permissions to use Agent, but you haven't granted it yet." };   // told by its body alone
  const call = (description) => ({ description, subagent_type: 'Explore', prompt: 'x' });
  const listed = (f) => load(f).agents.map((a) => [a.description, a.status]);
  assert.deepEqual(listed(fake().prompt('go').tool('Agent', call('a'), no).tool('Agent', call('b'), unasked)), []);
  assert.deepEqual(listed(fake().prompt('go').tool('Agent', call('a'), { error: "Agent type 'Explore' not found" })), [['a', 'failed']]);
  assert.deepEqual(listed(fake().prompt('go').tool('Agent', call('a'), { text: 'done' }).tool('Agent', call('b'), no).tool('Agent', call('c'), { text: 'done' }).pending('Agent', call('d'))),
    [['a', 'completed'], ['c', 'completed'], ['d', 'running']], 'the others keep their order');
});

test('a denied Agent call costs the same however many subagents the session lists', () => {
  const call = { description: 'a', subagent_type: 'Explore', prompt: 'x' };
  const f = fake().prompt('go');
  for (let i = 0; i < 1000; i += 1) f.tool('Agent', call, { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' });
  const lines = f.records.map((r) => JSON.stringify(r));
  const listing = (n) => { const s = load(fake().prompt('go').tool('Agent', call, { text: 'done' })); while (s.agents.length < n) s.agents.push({ ...s.agents[0] }); return s; };
  const sessions = { L: listing(20_000), S: listing(400) };
  let at = 10;
  const run = (k) => { for (const text of lines) ingestLine(sessions[k], text, (at += 1)); };
  // Both inputs have one length, so growth() allows no growth beyond its slack, however many subagents the session lists.
  const g = growth('L', 'S', run);
  assert.ok(g.ok, g.detail);
  assert.deepEqual([sessions.L.agents.length, sessions.S.agents.length], [20_000, 400], 'none of the denied is listed');
});

test('a change made by an Edit or a Write says how many lines it added and removed, and is open while its result is out', () => {
  const f = fake().prompt('go').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a\nb', new_string: 'c' }, { text: 'ok' })
    .tool('MultiEdit', { file_path: '/work/shop-api/b.js', edits: [{ old_string: 'a', new_string: 'b\nc' }, { old_string: 'd', new_string: 'e' }] }, { text: 'ok' })
    .tool('Bash', { command: "sed -i 's/a/b/' c.js" }, { text: '' })
    .pending('Write', { file_path: '/work/shop-api/d.js', content: 'x\ny\nz' });
  const told = (s) => s.changes.map((c) => [c.p ?? null, c.added, c.removed, c.write, c.open]);
  assert.deepEqual(told(load(f)), [
    ['/work/shop-api/a.js', 1, 2, false, false],
    ['/work/shop-api/b.js', 3, 2, false, false],
    [null, undefined, undefined, undefined, undefined],
    ['/work/shop-api/d.js', 3, 0, true, true],
  ]);
  // An error takes the change back.
  assert.deepEqual(load(fake().prompt('go').tool('Write', { file_path: '/work/shop-api/d.js', content: 'x' }, { error: 'no' })).changes, []);
  // One the human moved on from before its result came stays open.
  assert.deepEqual(told(load(fake().prompt('go').pending('Write', { file_path: '/work/shop-api/d.js', content: 'x' }).prompt('never mind'))), [['/work/shop-api/d.js', 1, 0, true, true]]);
});

test('an error whose text does not start with its exit code says so, and so does a failed notice with no number', () => {
  const f = fake();
  f.prompt('go')
    .tool('Bash', { command: 'a' }, { error: 'Exit code 2\nboom' })
    .tool('Bash', { command: 'b' }, { error: 'Command timed out after 2m 0s' })
    .tool('Bash', { command: 'c' }, { error: 'the log says Exit code 7' })
    .tool('Bash', { command: 'd' }, { text: 'ok' })
    .background('e', { taskId: 'bsh1' }).notify('bsh1', { status: 'failed', summary: 'Background command "e" failed' })
    .background('f', { taskId: 'bsh2' }).shellDone('bsh2', { exit: 3 });
  assert.deepEqual(load(f).commands.map((c) => [c.ok, c.exit, c.exitUnsaid]), [[false, 2, undefined], [false, 1, true], [false, 7, true], [true, 0, undefined], [false, 1, true], [false, 3, undefined]]);
});

test('the human\'s words carry the line of the first record of the message written after they were read (heard)', () => {
  const read = (f) => f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const f = fake().prompt('고쳐줘').say('둘을 읽습니다.');                    // 0, 1
  const message = f.openMsg;
  read(f).directivesIn([{ id: 'd1', text: 'README도' }], 'Read');             // 2 3, 4
  f.openMsg = message;
  read(f);                                                                    // 5 6: still the message being written
  read(f).end('됐습니다.');                                                   // 7 8, 9
  f.stopFeedback('d2', '하나 더');
  const heard = (s) => s.events.filter((ev) => ev.k === 'P' || ev.k === 'D').map((ev) => [ev.k, ev.l, ev.heard]);
  assert.deepEqual(heard(load(f)), [['P', 0, 1], ['D', 4, 7], ['D', 10, undefined]]);
  // A record that names no message is a message of its own.
  const g = fake().prompt('고쳐줘').say('읽습니다.');
  read(g).directivesIn([{ id: 'd1', text: 'README도' }], 'Read');
  read(g);
  for (const r of g.records) if (r.type === 'assistant') delete r.message.id;
  assert.deepEqual(heard(load(g)), [['P', 0, 1], ['D', 4, 5]]);
});
