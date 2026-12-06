import test from 'node:test';
import assert from 'node:assert/strict';
import { slugOf, anchorsOf, unknownCommands } from '../../scripts/anchors.js';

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

// The documents step of check.js asks whether a document names a centaur command the CLI does not have. Before this
// test it could never fail: it failed only on `␠centaur.js X`, a form no document writes (they write bin/centaur.js X
// and `centaur X`), so two documents named `centaur approve`, which never existed, and passed. Each form the documents write is caught here.
test('unknownCommands: a centaur command the CLI lacks is caught in every form the documents write, inside code blocks too', () => {
  const known = new Set(['tower', 'watch', 'doctor', 'hook']);
  const md = [
    'Run `centaur watch` beside it.',
    'node bin/centaur.js tower --open',
    '`centaur approve` decides.',
    'node bin/centaur.js frobnicate --now',
    'centaur.js nope',
    '- `centaur doctor --integrations`',
    'claude plugin install centaur@centaur-tower',
    'Centaur Tower reads the files; centaur-tower is the repository.',
    '`centaur`는 저장소 안에서 `node bin/centaur.js`다. centaur hook <Event>',
    '```',
    'centaur ghost',
    'node <checkout>/bin/centaur.js watch',
    '```',
  ].join('\n');
  assert.deepEqual(unknownCommands(md, known).map((x) => `${x.line}:${x.cmd}`), ['3:approve', '4:frobnicate', '5:nope', '11:ghost']);
  assert.deepEqual(unknownCommands('centaur watch\n', known), []);
  // Prose that only names the plugin or a session is not a command; a command quoted in JSON, followed by punctuation or
  // glued to a hyphen, or written with a Windows path is.
  const more = [
    'the centaur plugin and a centaur session, and centaur and its hooks',
    '"command": "centaur statsline"',
    'Run \`centaur approve\`. Then \`centaur approve-all\` too.',
    'node bin\\centaur.js nopetwo',
  ].join('\n');
  assert.deepEqual(unknownCommands(more, known).map((x) => `${x.line}:${x.cmd}`), ['2:statsline', '3:approve', '3:approve', '4:nopetwo']);
});

