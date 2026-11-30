// Record shapes measured against a live Claude Code 2.1.332 session (see docs/GROUND-TRUTH.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';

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
