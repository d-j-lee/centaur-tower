import test from 'node:test';
import assert from 'node:assert/strict';
import { slugOf, anchorsOf } from '../../scripts/anchors.js';

test('a heading\'s anchor is the one GitHub gives it: lower case, punctuation and symbols gone, spaces as hyphens', () => {
  assert.equal(slugOf('독립 검증을 거치지 않은 커밋'), '독립-검증을-거치지-않은-커밋');
  assert.equal(slugOf('`assistant`'), 'assistant');
  assert.equal(slugOf('6. 헤드리스 실행'), '6-헤드리스-실행');
  assert.equal(slugOf('D60. 실측 시나리오는 사람이 돌리는 스크립트 하나가 다시 돈다'), 'd60-실측-시나리오는-사람이-돌리는-스크립트-하나가-다시-돈다');
  assert.equal(slugOf('문서 (돌려 보지 못함)'), '문서-돌려-보지-못함');
  assert.equal(slugOf('한눈과 상태 줄 · 탭'), '한눈과-상태-줄--탭');
  assert.equal(slugOf('S7. 원격 관제'), 's7-원격-관제');
  assert.equal(slugOf('`claude -p`와 `--plugin-dir`'), 'claude--p와---plugin-dir');
  assert.equal(slugOf('snake_case and §3 + $x'), 'snake_case-and-3--x');
  // A link in a heading keeps its words only.
  assert.equal(slugOf('[CI](../.github/workflows/ci.yml) 실행'), 'ci-실행');
});

test('a document\'s anchors: every heading outside fenced code, a repeated heading numbered as GitHub numbers it', () => {
  const md = [
    '# 검증 기록', '', '## 보기', 'text', '```bash', '# not a heading', '```', '### 보기', '#not-a-heading', '## `system` ##', '',
  ].join('\n');
  assert.deepEqual([...anchorsOf(md)], ['검증-기록', '보기', '보기-1', 'system']);
});
