import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir, growth } from '../helpers.js';
import { slugOf, anchorsOf, unknownCommands, versionPins } from '../../scripts/anchors.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };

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


// README and GUIDE name the release a colleague downloads (Releases' v<x.y.z>) and the tag the plugin is pinned to
// (centaur-tower#v<x.y.z>). The documents step of check.js holds each to package.json's version, so a version bump cannot
// leave one pointing at the last release. Every form those two documents write is read; a Node major (`v22`), a bare
// version (Claude Code 2.1.335) and a v glued to a word are not pins.
test('versionPins: the release and the pinned tag a document names, with its line, a pinned tag in code blocks too', () => {
  const md = [
    'Releases의 v0.5.1에 붙은 Source code (zip)을 받아 푼다.',
    '| 판을 고정해 설치 | `claude plugin marketplace add d-j-lee/centaur-tower#v0.5.1` 다음 같은 `install` |',
    '그 판(`v0.5.1`)에 고정해 넣는다, or the source zip of the v0.4.0 release.',
    '`v22` 이상. Claude Code 2.1.335, Node 22.23.5, dev1.2.3, node-v22.12.0-win-x64.zip',
    '```',
    'claude plugin marketplace add org/centaur-tower#v0.5',
    '```',
    'https://github.com/d-j-lee/centaur-tower/releases/tag/v1.0.0-rc.1.',
  ].join('\n');
  assert.deepEqual(versionPins(md).map((p) => `${p.line}:${p.version}`), ['1:0.5.1', '2:0.5.1', '3:0.5.1', '3:0.4.0', '6:0.5', '8:1.0.0-rc.1']);
  assert.deepEqual(versionPins('no pin here: v22, 2.1.345\n'), []);
});

// Another project's version in a URL or a ref is not this project's release: a check that read it could only be met by
// writing someone else's version wrong. A pin is read in this project's own places only — centaur-tower#v…,
// centaur-tower/releases/(tag|download)/v…, and a v<x.y.z> in the text outside a URL or a link target — and a word
// after a hyphen (`v0.5.1-only`) is not part of the version, while a pre-release (`-rc.1`, `-beta`) is.
test('versionPins: another project\'s version in a URL, a ref or a link target is not read; a hyphen word ends the version', () => {
  const others = [
    'Node: https://nodejs.org/dist/v22.12.0/node-v22.12.0-x64.msi, or nodejs.org/dist/v22.12.0/… by hand.',
    'Git for Windows: https://github.com/git-for-windows/git/releases/tag/v2.47.1.windows.1 (git-for-windows …/tag/v2.47.1.windows.1).',
    '- uses: actions/checkout@v4.2.2',
    '[v2 계획](#v2-계획)으로 미룬다(#v2-계획). [notes](https://example.com/notes/v1.2.3) and [old](CHANGELOG.md#v0.4.0-notes)',
    '[ref]: https://example.com/releases/v9.9.9',
    'image: node:v22.1.0, tag=v1.2.3, ref:v3.4.5, path/v4.5.6, other-project#v5.6.7',
  ].join('\n');
  assert.deepEqual(versionPins(others), []);
  // Fenced code is a command or a file, not the text: only this project's tag is read there.
  const fenced = ['```yaml', '- uses: actions/setup-node@v4', '  with: { node-version: v22.12.0 }', 'git checkout v1.2.3', '```', 'claude plugin marketplace add d-j-lee/centaur-tower#v0.5.1',
    '~~~', 'claude plugin marketplace add d-j-lee/centaur-tower#v0.5.1', 'git tag v0.5.1', '~~~', 'then v0.5.1 in the text'].join('\n');
  assert.deepEqual(versionPins(fenced).map((p) => `${p.line}:${p.version}`), ['6:0.5.1', '8:0.5.1', '11:0.5.1']);
  const ours = [
    '이 판은 v0.5.1-only의 기능이고, the v0.5.1-only path.',
    'https://github.com/d-j-lee/centaur-tower/releases/download/v0.5.1/centaur-tower.zip',
    '<https://github.com/d-j-lee/centaur-tower/releases/tag/v0.5.1>',
    'v1.0.0-beta, v1.0.0-beta.2와 v1.0.0-rc1, then v1.0.0-0.',
    '[the release](https://github.com/d-j-lee/centaur-tower/releases/tag/v0.5.1) — or v0.5.1 by hand.',
  ].join('\n');
  assert.deepEqual(versionPins(ours).map((p) => `${p.line}:${p.version}`),
    ['1:0.5.1', '1:0.5.1', '2:0.5.1', '3:0.5.1', '4:1.0.0-beta', '4:1.0.0-beta.2', '4:1.0.0-rc1', '4:1.0.0-0', '5:0.5.1', '5:0.5.1']);
  // The five pins README and GUIDE write today, as they write them (README.md:44, 71, 650; docs/GUIDE.md:33, 39).
  const today = [
    '| 1. 받기 | 둘 중 하나. **ZIP**: 저장소 첫 화면의 초록 Code 단추 → Download ZIP을 받아 푼다. 첫 화면 오른쪽의 Releases에 v0.5.1이 있으면 거기 붙은 Source code (zip)을 받아도 된다.',
    'Releases의 ZIP으로 받았으면 플러그인도 그 판(`v0.5.1`)에 고정해 넣는다. 고정하는 줄은 GUIDE의 [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면) 표에 있다.',
    '1. **Get the code**, either as a ZIP — Code → Download ZIP on this page, or the source zip of the v0.5.1 release once Releases lists it (until then, Download ZIP)',
    '| 판을 고정해 설치(Releases의 ZIP으로 받았을 때) | `claude plugin marketplace add d-j-lee/centaur-tower#v0.5.1` 다음 같은 `install` |',
    '(Releases에 그 판이 아직 없을 때의 받기는 [설치와 첫 실행](../README.md#설치와-첫-실행)). 태그 `v0.5.1`에 고정한 등록은 갱신해도 그 태그에 머문다.',
  ].join('\n');
  assert.deepEqual(versionPins(today).map((p) => `${p.line}:${p.version}`), ['1:0.5.1', '2:0.5.1', '3:0.5.1', '4:0.5.1', '5:0.5.1']);
});

// A fence closes only on the character it opened with, at least as long, with nothing after it but spaces, and runs to the
// end of the document when it never closes (CommonMark 0.31, Fenced code blocks): a ```` fence that shows a ``` block, or
// a ~~~ fence that holds ```, keeps everything inside it code, and the text after it is read again.
test('versionPins: fenced code ends where CommonMark ends it, not on any line that starts with ``` or ~~~', () => {
  const pins = (md) => versionPins(md).map((p) => `${p.line}:${p.version}`);
  // [document, pins] — each fence holds a git checkout v1.2.3 that is another project's, and text after it names v0.5.1
  const rows = [
    [['````md', '```', 'git checkout v1.2.3', '```', '````', 'then v0.5.1 in the text'], ['6:0.5.1']],
    [['~~~', '```', 'git checkout v1.2.3', '~~~', 'then v0.5.1'], ['5:0.5.1']],
    [['```', '~~~', 'git checkout v1.2.3', '```', 'then v0.5.1'], ['5:0.5.1']],
    // a closing fence has no info string; a longer one closes; one that is shorter does not
    [['```', '```js', 'git checkout v1.2.3', '```', 'then v0.5.1'], ['5:0.5.1']],
    [['```', 'git checkout v1.2.3', '`````', 'then v0.5.1'], ['4:0.5.1']],
    [['````', 'git checkout v1.2.3', '```', 'still code: v1.2.3', '````', 'then v0.5.1'], ['6:0.5.1']],
    // a backtick fence's info string has no backtick: such a line is a code span in the text, and fences nothing
    [['```x``` then v0.5.1', 'and v0.5.1 again'], ['1:0.5.1', '2:0.5.1']],
    // a fence that never closes runs to the end: this project's own tag is still read there, the text form is not
    [['then v0.5.1', '```', 'git checkout v1.2.3', 'claude plugin marketplace add d-j-lee/centaur-tower#v0.5.1', 'v0.4.0'], ['1:0.5.1', '4:0.5.1']],
    // indented, as in a list item; the closing fence may be indented differently
    [['1. step', '   ```bash', '   git checkout v1.2.3', '   ```', '   then v0.5.1'], ['5:0.5.1']],
  ];
  for (const [lines, want] of rows) assert.deepEqual(pins(lines.join('\n')), want, lines.join(' / '));
});

// This repository's address names a release in more places than the two above: the Source code archive GitHub attaches to
// a release (archive/refs/tags/v….zip, .tar.gz), a tree or a file at the tag, a git URL's #ref and an owner/repo@ref. Any
// path segment that is v<x.y.z> under centaur-tower/ is read, anywhere; another project's address, a link target on another
// site, a segment that only starts with a version and fenced text are not.
test('versionPins: this repository\'s archive, tree, blob, .git# and @ forms name its release; other projects\' versions stay unread', () => {
  const pins = (md) => versionPins(md).map((p) => `${p.line}:${p.version}`);
  const ours = [
    'https://github.com/d-j-lee/centaur-tower/archive/refs/tags/v0.5.1.zip',
    '[Source code (tar.gz)](https://github.com/d-j-lee/centaur-tower/archive/refs/tags/v0.5.1.tar.gz)',
    '<https://github.com/d-j-lee/centaur-tower/tree/v0.5.1>, https://github.com/d-j-lee/centaur-tower/blob/v0.5.1/README.md',
    '`npm i -g git+https://github.com/d-j-lee/centaur-tower.git#v0.5.1`, d-j-lee/centaur-tower@v0.5.1',
    '```', 'git clone --branch v1.2.3 https://github.com/d-j-lee/centaur-tower/tree/v0.5.1', '```',
    'https://github.com/d-j-lee/centaur-tower/tree/v0.5.1.',
  ].join('\n');
  assert.deepEqual(pins(ours), ['1:0.5.1', '2:0.5.1', '3:0.5.1', '3:0.5.1', '4:0.5.1', '4:0.5.1', '6:0.5.1', '8:0.5.1']);
  const others = [
    'https://github.com/d-j-lee/centaur-tower-extras/tree/v1.2.3 and centaur-towers/tree/v1.2.3',
    'https://github.com/other/thing/archive/refs/tags/v1.2.3.zip, [notes](https://example.com/centaur/v1.2.3)',
    'https://github.com/d-j-lee/centaur-tower/blob/main/docs/v2-plan.md, …/centaur-tower/compare/v0.4.0...v0.5.0',
    'https://nodejs.org/dist/v22.12.0/node-v22.12.0-x64.msi, actions/checkout@v4.2.2',
    '```', 'git checkout v1.2.3', '```',
  ].join('\n');
  assert.deepEqual(pins(others), []);
  // Only the first seven segments after centaur-tower/ are looked at: a line of many of them costs no more than its length.
  assert.deepEqual(pins('https://github.com/d-j-lee/centaur-tower/a/b/c/d/e/f/v1.2.3, https://github.com/d-j-lee/centaur-tower/a/b/c/d/e/f/g/v1.2.3'), ['1:1.2.3']);
  const took = growth('centaur-tower/'.repeat(80_000), 'centaur-tower/'.repeat(20_000), versionPins);
  assert.ok(took.ok, took.detail);
});

// GitHub ends an address before the marks that close a sentence (GFM autolinks: a trailing ? ! . , : * _ ~ is not part of
// the link), so a bare address followed by `:` and the text, or closed by `_`, `__` or `~~` emphasis, still names the
// release at that segment. Inside the segment, or before a word, the mark is part of it, and the segment is not a version.
test('versionPins: a version segment ends before trailing : _ ~ marks at the end of the line, a blank or a closer, as GitHub ends the address', () => {
  const pins = (md) => versionPins(md).map((p) => p.version);
  const rows = [
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0: 여기', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:', ['0.4.0']],
    ['_https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_ 참고', ['0.4.0']],
    ['__https://github.com/d-j-lee/centaur-tower/blob/v0.4.0__', ['0.4.0']],
    ['~~https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~~ 지난 판', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v1.0.0-rc.1: 여기, …/centaur-tower/tree/v0.4.0.: 끝', ['1.0.0-rc.1', '0.4.0']],
    ['```', 'git clone https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:', '```', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:x https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:/x', []],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_beta https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~1', []],
    ['https://github.com/other/thing/tree/v1.2.3: 여기, https://github.com/d-j-lee/centaur-tower-extras/tree/v1.2.3: 저기', []],
    // … and before a closer that follows such marks: `,` `;` `)` `<` (GFM drops the marks there too).
    ['__https://github.com/d-j-lee/centaur-tower/tree/v0.4.0__, 그리고', ['0.4.0']],
    ['_https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_, 그리고', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:, 그리고', ['0.4.0']],
    ['(_https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_)', ['0.4.0']],
    ['(https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:)', ['0.4.0']],
    ['~~https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~~; 지난 판', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:<br>', ['0.4.0']],
    // `?` is one of those marks too; a mark that a letter or another closer follows stays inside the address (GFM keeps it).
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_?', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:? 저기', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0.?', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_!x https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_*x', []],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~;x https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_]', []],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_>', []],
    // cmark-gfm's autolink_delim also leaves off `'` and `"`, and every `)` the address did not open; a table cell ends the address at its `|`.
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:"', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_" 여기', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~"<br>', ['0.4.0']],
    ["https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:'", ['0.4.0']],
    ["https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_' 여기", ['0.4.0']],
    ["https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~'<br>", ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:))', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_)) 여기', ['0.4.0']],
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:)_)<br>', ['0.4.0']],
    ['| x | https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:|', ['0.4.0']],
    ['| x | https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_| y |', ['0.4.0']],
    ['| x | https://github.com/d-j-lee/centaur-tower/tree/v0.4.0~|', ['0.4.0']],
    ['"https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:"', ['0.4.0']],
    ['(https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:))', ['0.4.0']],
    // … but a mark a letter follows still stays in the address
    ['https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:"x https://github.com/d-j-lee/centaur-tower/tree/v0.4.0_\'x https://github.com/d-j-lee/centaur-tower/tree/v0.4.0:)x', []],
  ];
  for (const row of rows) {
    const want = row.pop();
    assert.deepEqual(pins(row.join('\n')), want, row.join(' / '));
  }
  // a run of such marks before a letter is looked through once: a long one costs its length
  const run = (n) => `https://github.com/d-j-lee/centaur-tower/tree/v0.4.0${':)\'"_|'.repeat(n / 6)}x`;
  const took = growth(run(240_000), run(60_000), versionPins);
  assert.ok(took.ok, took.detail);
});

// The masking of addresses in the text looks for a URL's scheme only where a run of letters, digits and + . - starts, and
// stops looking for a link target once no `)` is left on the line, so a line that is one long run, or one `](` after
// another, costs its length, not its square: 'a'.repeat(16 000) took 118 ms, four times as many letters sixteen times
// as long. What it masks is what it masked: a run that starts with a digit or a hyphen before its scheme is still a URL,
// a link target still runs to the first `)`, and the text after a `](` that never closes is still read.
test('versionPins: a long run of letters, digits, version-like words or link brackets costs no more than its length', () => {
  for (const unit of ['a', '1', 'a1', 'v1.2.3-rc', 'a+', '](']) {
    const of = (length) => unit.repeat(Math.ceil(length / unit.length));
    const took = growth(of(64_000), of(16_000), versionPins);
    assert.ok(took.ok, `${JSON.stringify(unit)}: ${took.detail}`);
  }
  const pins = (md) => versionPins(md).map((p) => `${p.line}:${p.version}`);
  assert.deepEqual(pins(['1https://example.com/a,v1.2.3 -https://example.com/a,v1.2.3', 'x.1+https://example.com/a(v1.2.3)'].join('\n')), []);
  assert.deepEqual(pins('[a](x](y v1.2.3) [b](v1.2.3 "title") then v0.5.1'), ['1:0.5.1']);
  assert.deepEqual(pins(['[a](b v0.5.1 https://example.com/a,v1.2.3', '[a](b) v0.5.1 [c](d v0.4.0', '](](v0.5.1'].join('\n')), ['1:0.5.1', '2:0.5.1', '2:0.4.0', '3:0.5.1']);
});

// In the text, a v<x.y.z> glued after `:` or `=` is another tool's ref as often as this project's (`node:v22.1.0`,
// `tag=v1.2.3`), and nothing in the words tells `--branch=v0.5.1` of this repository from that of another: it is not read,
// and CLAUDE.md says so, so README and GUIDE write the current version with a space before it instead.
test('versionPins: a v<x.y.z> glued after : or = is not read, as CLAUDE.md says', () => {
  assert.deepEqual(versionPins('태그:v0.5.1, `git clone --branch=v0.5.1`, image: node:v22.1.0, tag=v1.2.3'), []);
  assert.deepEqual(versionPins('태그: v0.5.1, `git clone --branch v0.5.1`').map((p) => p.version), ['0.5.1', '0.5.1']);
});

/** A throwaway checkout with what scripts/check.js reads, at version `version`, and the two documents given. */
function pinCheckout(version, readme, guide) {
  const root = tmpDir();
  for (const f of ['check.js', 'anchors.js', 'string-use.js', 'css-use.js', 'hook-closure.js', 'project-rules.js', 'started.js']) write(root, `scripts/${f}`, fs.readFileSync(path.join(repo, 'scripts', f), 'utf8'));
  write(root, 'scripts/hook-closure.json', '{"version":"released","sha256":""}');
  write(root, 'package.json', JSON.stringify({ type: 'module', version }));
  write(root, '.claude-plugin/plugin.json', JSON.stringify({ name: 'mini', version }));
  write(root, '.claude-plugin/marketplace.json', '{"plugins":[{"name":"mini"}]}');
  write(root, 'hooks/hooks.json', '{"hooks":{}}');
  write(root, 'src/hooks/hook.js', '');
  write(root, 'bin/centaur.js', '');
  write(root, 'web/js/i18n.js', 'const KO = {};\nconst EN = {};\nexport const langKeys = () => ({ ko: [], en: [] });\n');
  write(root, 'README.md', readme);
  write(root, 'docs/GUIDE.md', guide);
  return root;
}
const checkDocs = (root) => spawnSync(process.execPath, [path.join(root, 'scripts', 'check.js'), '--no-tests'], { encoding: 'utf8', cwd: root });

test('check.js: the documents step fails on a release or pin in README or GUIDE that is not package.json\'s version', () => {
  const guide = '# 사용 설명서\n\n| 판을 고정해 설치 | `claude plugin marketplace add d-j-lee/centaur-tower#v0.5.1` |\n';
  const stale = checkDocs(pinCheckout('0.5.2', '# README\n\nReleases의 v0.5.2에 붙은 Source code (zip)\n', guide));
  assert.notEqual(stale.status, 0);
  assert.match(stale.stdout, /^ FAIL  documents/m, stale.stdout);
  const named = stale.stdout.split('\n').filter((l) => /names v\d/.test(l));
  assert.deepEqual(named, ['  - docs/GUIDE.md:3: names v0.5.1, but package.json is 0.5.2: a v<version> in README and GUIDE is the release to download or the tag to pin, so it moves with the version (write another project\'s version without the v)']);

  const fresh = checkDocs(pinCheckout('0.5.1', '# README\n\nReleases의 v0.5.1에 붙은 Source code (zip)\n', guide));
  assert.match(fresh.stdout, /^ {2}ok {3}documents .*2 version pins/m, fresh.stdout);
  assert.doesNotMatch(fresh.stdout, /names v\d/);
  // Another document may name an old release: only README and GUIDE tell a colleague what to download.
  const root = pinCheckout('0.5.1', '# README\n', guide);
  write(root, 'docs/VERIFICATION.md', '# 검증\n\nv0.5.0 태그가 아직 없다.\n');
  assert.match(checkDocs(root).stdout, /^ {2}ok {3}documents/m);
});
