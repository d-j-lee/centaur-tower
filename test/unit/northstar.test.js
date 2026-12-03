// The north star a session falls back on with no pin (D18 as amended): the first human prompt that states the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { northStarOf, statesWork } from '../../src/core/northstar.js';

test('a prompt states the work when it holds eight letters or digits and is not a command or a word to go on', () => {
  const table = [
    ['결제 모듈을 리팩터링해줘', true],         // 10 Hangul syllables: each is a letter
    ['버그 고쳐줘', false],                      // 5
    ['테스트 돌려줘요', false],                    // 7
    ['테스트를 돌려줘요', true],                   // 8
    ['fix the flaky test', true],
    ['?', false], ['ok', false], ['OK!', false], ['  ', false], ['', false],
    ['continue', false], ['Continue.', false], ['go ahead', false], ['keep going!', false], ['please continue', false],
    ['계속', false], ['계속 진행해줘', false], ['계속해줘!', false], ['이어서 해줘', false], ['좋아', false],
    ['/review src/payments', false], ['/compact', false],
    ['12345678', true], ['1234567', false],
    ['continue with the refund API, but keep /charge unchanged', true],
  ];
  for (const [text, expected] of table) assert.equal(statesWork(text), expected, JSON.stringify(text));
  for (const odd of [null, undefined, 42, {}, []]) assert.equal(statesWork(odd), false);
});

test('northStarOf: the first such prompt, skipping steers typed mid-turn', () => {
  const intents = [
    { n: 1, text: '?', ts: 1 },
    { n: 2, text: 'ok', ts: 2 },
    { n: 3, text: '/review', ts: 3 },
    { n: 4, text: '먼저 이것부터 확인해줘 그리고 정리', ts: 4, queued: true },
    { n: 5, text: '야간 ETL을 증분 적재로 바꿔줘', ts: 5 },
    { n: 6, text: '두 번째 요청: 문서도 갱신해줘', ts: 6 },
  ];
  assert.equal(northStarOf(intents).n, 5);
  assert.equal(northStarOf(intents.slice(0, 3)), null);
  assert.equal(northStarOf(null), null);
  assert.equal(northStarOf([null, { text: 42 }]), null);
});

test('through the session: a "?" first prompt is not the north star, the first prompt that states the work is', () => {
  const f = fake().prompt('?').end('무엇을 도와드릴까요?').prompt('주문 서비스를 TypeScript로 옮겨줘').end('옮기겠습니다.');
  const s = load(f);
  assert.equal(northStarOf(s.intents).text, '주문 서비스를 TypeScript로 옮겨줘');
});
