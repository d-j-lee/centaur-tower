import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../../src/core/normalize.js';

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
    message: { id: 'msg_1', model: 'claude-fable-5-2', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }],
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
