// The assisting session's digest counts the answer requests (D91) as it counts the gate's (src/core/digest.js): every one
// waiting is a tower approval waiting, whatever its kind, and the decisions are grouped by the gate's rule or, for an
// answer request, by its kind (design-answer §6.5) — counts only, so no question, plan or command reaches the assisting
// session (D43). The answer requests' shape is the desk's (design-answer §5.1, built by the answer server in this wave).
import test from 'node:test';
import assert from 'node:assert/strict';
import { digestOf } from '../../src/core/digest.js';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const FENCE = 'a1b2c3d4e5f6';
const detail = (o) => ({
  id: 'abc', project: '/work/shop-api', branch: 'main', status: { state: 'your_turn', basis: 'observed' },
  story: { turns: [{ n: 1, human: true, prompt: 'go', start: 0, line: 0, final: { text: 'done' }, stats: {} }] }, ...o,
});
const towerLines = (d) => d.text.split('\n').filter((l) => /^- (승인 대기|규칙별 결정|approvals waiting|decisions by rule)/.test(l));

test('the decisions are grouped by rule, and an answer request\'s by its kind; the waiting ones are counted whatever their kind', () => {
  const d = digestOf(detail({
    approvals: [{ id: 'ans_1', kind: 'question', decision: null }, { id: 'apr_9', rule: 'rm-rf', decision: null }],
    approvalsDecided: [
      { id: 'apr_1', rule: 'rm-rf', decision: 'allow' }, { id: 'apr_2', kind: 'gate', rule: 'rm-rf', decision: 'deny' },
      { id: 'ans_2', kind: 'question', decision: 'answer', head: 'Which colour? secret-question-text' },
      { id: 'ans_3', kind: 'permission', decision: 'allow', head: 'npm publish --otp 123456' },
      { id: 'ans_4', kind: 'permission', decision: 'deny', rule: null },
      { id: 'ans_5', kind: 'plan', decision: 'reject', head: 'The whole plan' },
    ],
  }), { now: NOW, kind: 'brief', fence: FENCE, lang: 'en' });
  const [waiting, decided] = towerLines(d);
  assert.match(waiting, /approvals waiting 2 /);
  const group = (name, counts) => assert.ok(decided.includes(`${name}⟦/q:${FENCE}⟧ ${counts}`), `${name}: ${decided}`);
  group('rm-rf', 'allow 1, deny 1');
  group('question', 'allow 0, deny 0, other 1');
  group('permission', 'allow 1, deny 1');
  group('plan', 'allow 0, deny 0, other 1');
  for (const text of ['Which colour?', 'secret-question-text', 'npm publish', 'The whole plan']) assert.ok(!d.text.includes(text), text);
});

test('a gate decision that names no rule is counted under "?" as before, never under a kind', () => {
  const d = digestOf(detail({ approvalsDecided: [{ id: 'apr_1', decision: 'allow' }, { id: 'apr_2', kind: 'gate', decision: 'deny' }] }), { now: NOW, kind: 'brief', fence: FENCE, lang: 'en' });
  const [, decided] = towerLines(d);
  assert.ok(decided.includes(`?⟦/q:${FENCE}⟧ allow 1, deny 1`) && !decided.includes('gate'), decided);
});
