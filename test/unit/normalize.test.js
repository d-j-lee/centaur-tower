import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../../src/core/normalize.js';
import { growth } from '../helpers.js';
import { wakeText } from '../../src/core/wake.js';

const user = (extra) => ({ type: 'user', uuid: 'u1', timestamp: '2026-11-30T09:00:00.000Z', sessionId: 's', ...extra });

test('a string message with origin.kind=human is a human prompt', () => {
  const r = normalize(user({ message: { role: 'user', content: '결제 모듈을 리팩터링해줘' }, origin: { kind: 'human' } }), 3);
  assert.equal(r.kind, 'prompt');
  assert.equal(r.human, true);
  assert.equal(r.text, '결제 모듈을 리팩터링해줘');
  assert.equal(r.line, 3);
  assert.equal(r.ts, Date.parse('2026-11-30T09:00:00.000Z'));
});

test('isMeta text is never counted as a human prompt', () => {
  const r = normalize(user({ isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill' }] } }), 0);
  assert.equal(r.kind, 'meta');
});

test('a non-human origin is not a human prompt', () => {
  const r = normalize(user({ message: { role: 'user', content: 'background task finished' }, origin: { kind: 'task-notification' } }), 0);
  assert.equal(r.kind, 'meta');
});

test('legacy records without origin are prompts unless they are synthetic wrappers', () => {
  assert.equal(normalize(user({ message: { role: 'user', content: 'fix the flaky test' } }), 0).kind, 'prompt');
  assert.equal(normalize(user({ message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' } }), 0).kind, 'meta');
  assert.equal(normalize(user({ message: { role: 'user', content: '<task-notification>done</task-notification>' } }), 0).kind, 'meta');
});

test('a slash command wrapper becomes a readable prompt', () => {
  const r = normalize(user({ message: { role: 'user', content: '<command-name>/review</command-name><command-message>review</command-message><command-args>src/pay</command-args>' } }), 0);
  assert.equal(r.kind, 'prompt');
  assert.equal(r.text, '/review src/pay');
});

test('an interrupt marker is its own kind', () => {
  const r = normalize(user({ message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }), 0);
  assert.equal(r.kind, 'interrupt');
});

test('tool results keep id, error flag and a text body for string and block content', () => {
  const r = normalize(user({
    message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 't1', content: 'Exit code 1\nboom', is_error: true },
      { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'hello' }, { type: 'tool_reference', tool_name: 'X' }] },
    ] },
    toolUseResult: { interrupted: true },
  }), 0);
  assert.equal(r.kind, 'tool_result');
  assert.deepEqual(r.results.map((x) => [x.id, x.error, x.text]), [['t1', true, 'Exit code 1\nboom'], ['t2', false, 'hello']]);
  assert.equal(r.structured.interrupted, true);
});

test('assistant records expose the block, message id, stop reason and usage', () => {
  const r = normalize({
    type: 'assistant', uuid: 'a1', timestamp: '2026-11-30T09:00:05.000Z', thinkingDurationMs: 1200,
    message: { id: 'msg_1', model: 'claude-model-a', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }],
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 } },
  }, 0);
  assert.equal(r.kind, 'assistant');
  assert.equal(r.msgId, 'msg_1');
  assert.equal(r.stop, 'tool_use');
  assert.deepEqual(r.usage, { input: 10, output: 20, cacheRead: 300, cacheCreate: 40 });
  assert.deepEqual(r.blocks, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }]);
});

test('compaction boundary, titles and bookkeeping records are classified', () => {
  assert.equal(normalize({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 150000 } }, 0).kind, 'compact');
  assert.equal(normalize(user({ isCompactSummary: true, message: { role: 'user', content: 'summary' } }), 0).kind, 'compact_summary');
  assert.equal(normalize({ type: 'custom-title', customTitle: 'Payments' }, 0).kind, 'title');
  assert.equal(normalize({ type: 'last-prompt', lastPrompt: 'x' }, 0).kind, 'aux');
  assert.equal(normalize({ type: 'attachment', attachment: { type: 'hook_success' } }, 0).kind, 'attachment');
});

test('unrecognised record types are reported as unknown, not dropped silently', () => {
  const r = normalize({ type: 'quantum-flux', payload: 1 }, 9);
  assert.equal(r.kind, 'unknown');
  assert.equal(r.rawType, 'quantum-flux');
});

// ── background work (D37): notices, background launches and stops in odd shapes ───────────────────────────────────────────
test('a task notice is read inside its own block, and an odd one is no notice — never an exception', () => {
  const q = (content) => normalize({ type: 'queue-operation', operation: 'enqueue', content }, 0);
  assert.deepEqual(['kind', 'taskId', 'status', 'exit'].map((k) => q('<task-notification><task-id>b1</task-id><status>failed</status><summary>Background command "x" failed with exit code 7</summary></task-notification>')[k]), ['task_notice', 'b1', 'failed', 7]);
  // A notice without its closing tag is read to the end of the text.
  assert.equal(q('<task-notification><task-id>b2</task-id><status>completed</status>').status, 'completed');
  assert.equal(q('<task-notification><task-id>b3</task-id></task-notification>').kind, 'aux', 'an id alone says nothing');
  assert.equal(q('<task-notification><status>pending</status></task-notification>').kind, 'aux');
  // A restart names no task: only a record that says by its origin that Claude Code wrote it tells one, never the queue.
  assert.equal(q('<task-notification><status>stopped</status></task-notification>').kind, 'aux');
  // Only an entry that is a notice is read: one that quotes a notice after other words is a human's message.
  assert.equal(q('끝났어? <task-notification><task-id>b6</task-id><status>completed</status></task-notification>').kind, 'aux');
  assert.equal(q(' \n<task-notification><task-id>b7</task-id><status>completed</status></task-notification>').status, 'completed');
  // Tags after the block are not the notice's.
  assert.equal(q('<task-notification><task-id>b4</task-id></task-notification><status>completed</status>').kind, 'aux');
  // A number too long to be an exit code is none — not one with its end cut off.
  assert.equal(q(`<task-notification><task-id>b5</task-id><status>completed</status><summary>completed (exit code ${'9'.repeat(40)})</summary></task-notification>`).exit, null);
});

test('background launches, monitors and stops in odd shapes are read as far as they are typed', () => {
  const result = (toolUseResult) => normalize({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] }, toolUseResult }, 0).structured;
  assert.deepEqual(result({ backgroundTaskId: 12345, backgroundOutputPath: { x: 1 } }).bgTask, { id: '12345', outputPath: null, cwdHint: null });
  assert.equal(result({ backgroundTaskId: '' }).bgTask, null);
  assert.equal(result({ taskId: 'w1', timeoutMs: 'soon' }).watch, null);
  assert.deepEqual(result({ taskId: 'b9', timeoutMs: -5, persistent: 'yes' }).watch, { id: 'b9', timeoutMs: 0, persistent: false });
  assert.equal(result({ status: 'async_launched', taskId: 'w2', timeoutMs: 1000 }).watch, null, 'a launched workflow is not a monitor');
  assert.equal(result({ task_id: 'w3', task_type: 7 }).stopped, null);
  for (const odd of [null, 'x', 42, [], { toString: 1 }]) assert.doesNotThrow(() => result(odd));
});

test('only the harness\'s system reminder can say the container was restarted — a human, a skill or a peer who writes the same words cannot', () => {
  const text = '<system-reminder>\nThe container was restarted. The following background tasks were running and are now stopped:\n- x (task b1)\n</system-reminder>';
  assert.equal(normalize({ type: 'user', message: { role: 'user', content: text }, isMeta: true, rowSource: 'harness' }, 0).notice?.restart, true);
  const typed = normalize({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' } }, 0);
  assert.equal(typed.notice, undefined);
  // Injected, but not by the harness: a skill body (no rowSource), a hook's text, a peer's transcript-only copy.
  for (const extra of [{}, { rowSource: 'hook' }, { rowSource: 'recorded' }, { rowSource: 'harness', origin: { kind: 'peer' } }]) {
    assert.equal(normalize({ type: 'user', message: { role: 'user', content: text }, isMeta: true, ...extra }, 0).notice?.restart ?? false, false, JSON.stringify(extra));
  }
});

test('a restart names the work it lost by task id, each once and in order, up to 64 — however long its text', () => {
  const reminder = (list) => normalize({ type: 'user', message: { role: 'user', content: `<system-reminder>\nThe container was restarted. The following background tasks were running and are now stopped:\n${list}\nRe-create them if still needed.\n</system-reminder>` }, isMeta: true, rowSource: 'harness' }, 0).notice;
  const notice = (summary) => normalize({ type: 'user', message: { role: 'user', content: `<task-notification>\n<status>stopped</status>\n<summary>${summary}</summary>\n</task-notification>` }, isMeta: true, origin: { kind: 'task-notification' }, rowSource: 'harness', turnOrigin: 'task_notification' }, 0).notice;
  assert.deepEqual(reminder('- a (task w1)\n- b (task b2)\n- a again (task w1)').lost, ['w1', 'b2']);
  assert.deepEqual(notice('restarted: "a" (task w1), "b" (task b2). That work is lost.').lost, ['w1', 'b2']);
  assert.deepEqual(notice('restarted before background work reported back.').lost, [], 'a restart that names nothing');
  assert.deepEqual(notice('"x" (task w1)</summary><summary>"y" (task w9)').lost, ['w1'], 'only its own summary');
  const many = Array.from({ length: 100 }, (_, i) => `- t${i} (task w${i})`).join('\n');
  assert.deepEqual(reminder(many).lost, Array.from({ length: 64 }, (_, i) => `w${i}`));
  const filler = (n) => '(task '.repeat(n) + '(task w1) '.repeat(n);
  const g = growth(filler(200_000), filler(50_000), (text) => reminder(text));
  assert.ok(g.ok, g.detail);
});

test('the fields 2.1.337 added are read as far as they are typed: odd values are none, never an exception', () => {
  const asst = (extra) => normalize({ type: 'assistant', message: { id: 'm', model: '<synthetic>', content: [] }, ...extra }, 0);
  for (const quotaLimits of [null, 'x', [], 7, { resetsAt: 'soon' }, { resetsAt: -5 }, { resetsAt: 1e300 }, { rateLimitType: { x: 1 }, status: 9 }]) {
    const r = asst({ isApiErrorMessage: true, quotaLimits });
    assert.ok(r.rateLimit === null || (r.rateLimit.resetsAt === null && r.rateLimit.type === null), JSON.stringify(quotaLimits));
  }
  assert.deepEqual(asst({ isApiErrorMessage: true, quotaLimits: { rateLimitType: 'x'.repeat(5000), resetsAt: 1 } }).rateLimit.type.length <= 200, true, 'a name is cut as any is');
  for (const perTurnEffort of [null, 7, {}, [], '']) assert.equal(asst({ perTurnEffort }).effort, null, JSON.stringify(perTurnEffort));
  const link = (extra) => normalize({ type: 'pr-link', prNumber: 7, prUrl: 'https://github.com/o/r/pull/7', prRepository: 'o/r', ...extra }, 0).pr;
  for (const prNumber of [0, -1, 1.5, '7', null, 2 ** 60]) assert.equal(link({ prNumber }).number, null, String(prNumber));
  assert.equal(link({ prUrl: 'h'.repeat(100_000) }).url.length <= 500, true);
  const local = (commandRun) => normalize({ type: 'system', subtype: 'local_command', content: '<local-command-stdout>x</local-command-stdout>', commandRun }, 0).command;
  for (const commandRun of [null, 'autocompact', {}, { command: 7 }, { command: 'two words' }, { command: '' }]) assert.equal(local(commandRun), null, JSON.stringify(commandRun));
  assert.equal(local({ command: '/autocompact' }), '/autocompact');
  for (const parentUuid of [null, 7, {}, '']) assert.equal(normalize({ type: 'user', parentUuid, message: { content: 'x' } }, 0).parent, undefined, JSON.stringify(parentUuid));
  for (const turnOrigin of [null, 7, 'SDK', 'human']) assert.equal(normalize({ type: 'user', turnOrigin, message: { content: 'x' } }, 0).headless, false, String(turnOrigin));
});

test('an exit code is read as a process can end: up to ten digits, signed, or in hex (Windows NTSTATUS)', () => {
  const exit = (code) => normalize({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>b1</task-id><status>failed</status><summary>Background command "x" failed with exit code ${code}</summary></task-notification>` }, 0).exit;
  assert.deepEqual(['0', '255', '3221225477', '3221225786', '-1073741819', '0xC0000005', '0xc000013a', '12345678901', '0x1C0000005'].map(exit),
    [0, 255, 3221225477, 3221225786, -1073741819, 0xC0000005, 0xC000013A, null, null]);
});

test('a wake\'s reminder (isWakeText) is the tower\'s record wherever it lands: never the human\'s prompt, with the directives its markers name', () => {
  // Where Claude Code writes it is not measured (design-wake §1.2): a plain user record, a queued command not of the
  // human's typing, or a record with an origin of its own are all read the same way.
  const text = wakeText([{ id: 'd-1', text: '테스트부터 돌려줘' }, { id: 'd-2', text: '가'.repeat(3_600) }], null);
  const ts = '2026-12-14T00:00:00.000Z';
  const plain = normalize({ type: 'user', uuid: 'u1', timestamp: ts, message: { role: 'user', content: text } }, 0);
  assert.deepEqual([plain.kind, plain.human, plain.woke, plain.directives.map((d) => [d.id, d.text.length])], ['prompt', false, true, [['d-1', 9], ['d-2', 3_600]]]);
  const queued = normalize({ type: 'attachment', uuid: 'u2', timestamp: ts, attachment: { type: 'queued_command', prompt: text, origin: { kind: 'hook' } } }, 1);
  assert.deepEqual([queued.kind, queued.human, queued.queued, queued.woke, queued.directives.map((d) => d.id)], ['prompt', false, true, true, ['d-1', 'd-2']]);
  // A queued command with the human's origin is a message they typed mid-turn (measured, GROUND-TRUTH §2): theirs (FA-5).
  const typed = normalize({ type: 'attachment', uuid: 'u5', timestamp: ts, attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } } }, 4);
  assert.deepEqual([typed.kind, typed.human, typed.queued, typed.woke ?? null], ['prompt', true, true, null]);
  const tagged = normalize({ type: 'user', uuid: 'u3', timestamp: ts, origin: { kind: 'hook' }, message: { role: 'user', content: text } }, 2);
  assert.deepEqual([tagged.kind, tagged.hookEvent, tagged.woke, tagged.directives.map((d) => d.id)], ['meta', 'Wake', true, ['d-1', 'd-2']]);
  // A prompt that only quotes the header is the human's.
  const quoted = normalize({ type: 'user', uuid: 'u4', timestamp: ts, message: { role: 'user', content: `이게 뭐야? ${text}` } }, 3);
  assert.deepEqual([quoted.kind, quoted.human, quoted.woke ?? null], ['prompt', true, null]);
});
