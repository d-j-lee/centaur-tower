import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safe, cells, fit, paint } from '../../src/cli/term.js';
import { linesOf, liveLine } from '../../src/cli/watch.js';
import { setLang } from '../../web/js/i18n.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const RLO = String.fromCharCode(0x202e);
const draw = (beat) => linesOf(beat).map((pieces) => paint(pieces)).join('\n');

test('no control character from a transcript reaches the terminal as itself', () => {
  // A prompt that would write to the clipboard (OSC 52) and recolour the screen if printed as it is.
  const prompt = `run this${ESC}]52;c;cm0gLXJmIH4=${BEL} then ${ESC}[2J${RLO}fdp.exe`;
  const out = draw({ kind: 'turn', ts: 0, human: true, prompt });
  assert.ok(!out.includes(ESC) && !out.includes(BEL) && !out.includes(RLO), JSON.stringify(out));
  assert.match(out, /⟨U\+001B⟩\]52;c;cm0gLXJmIH4=⟨U\+0007⟩ then ⟨U\+001B⟩\[2J⟨U\+202E⟩fdp\.exe/);
  assert.equal(safe('a\tb\r\nc'), 'a b⟨U+000D⟩⟨U+000A⟩c');
});

test('lines are cut by terminal cells, so Korean text does not wrap', () => {
  assert.equal(cells('한글ab'), 6);
  assert.equal(fit('한글한글', 5), '한글…');
  assert.equal(cells(fit('결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘', 20)) <= 20, true);
  const line = paint([['bold', '▍나'], '  ', '결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 응답 형식은 유지.'], { cols: 30 });
  assert.ok(cells(line) <= 30, line);
});

test('colours are codes only when asked for, and never come from the text', () => {
  assert.equal(paint([['red', 'x']]), 'x');
  assert.equal(paint([['bold red', 'x']], { color: true }), `${ESC}[1;31mx${ESC}[0m`);
});

test('a turn handed back says so, with what was verified', () => {
  setLang('ko');
  const out = draw({ kind: 'end', ts: 0, state: 'done', report: '수정했습니다.', yourTurn: true, stats: { files: 2, tools: 9, errors: 0 }, ms: 65_000,
    evidence: { state: 'stale', editsAfter: 2, last: { cmd: 'npm test', category: 'test', outcome: 'pass' } } });
  assert.match(out, /◆ 보고 {2}수정했습니다\./);
  assert.match(out, /수정 후 미검증 \(테스트: npm test\) · 이후 수정 2건 · 파일 2 · 도구 9 · 1분 5초/);
  assert.match(out, /내 차례/);
  setLang('en');
  assert.match(draw({ kind: 'check', ts: 0, cmd: 'npm test', category: 'test', outcome: 'fail', ms: 3000 }), /✗ test failed {2}npm test {2}3s/);
  setLang('ko');
});

test('the live line leads with the state and what is running now', () => {
  setLang('ko');
  const now = 1_000_000;
  const out = paint(liveLine({ state: 'working', turnStart: now - 192_000, phase: '빌드를 확인합니다.', tool: { name: 'Bash', label: 'npm run build', since: now - 12_000 }, evidence: 'stale', context: 64, agents: 0 }, now));
  assert.equal(out, '● 작업 중 3분 12초 · ▸ 빌드를 확인합니다. · Bash npm run build 12초 · 수정 후 미검증 · 컨텍스트 64%');
  const waiting = paint(liveLine({ state: 'needs_you', since: now - 420_000, signal: { code: 'question', level: 3, text: 'A로 갈까요?' }, phase: null, evidence: 'na' }, now));
  assert.equal(waiting, '⚑ 나를 기다림 7분 · 질문 — A로 갈까요?');
});

test('centaur watch --once prints the latest turn of the demo session and exits', () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'watch', '--demo', '--once', '--no-color'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^━━ /);
  assert.match(res.stdout, /▍나 {2}\S/);
  assert.match(res.stdout, /▸ /);
  assert.match(res.stdout, /✓ 타입 검사 통과/);
  assert.match(res.stdout.trim().split('\n').at(-1), /^● 작업 중/);
});

test('centaur watch refuses an option it does not have', () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'watch', '--follow'], { encoding: 'utf8', cwd: ROOT });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /unknown option --follow/);
});

test('an emoji shown as an emoji takes two cells', () => {
  assert.equal(cells('✅❌🚀⚡⭐⌛'), 12);
  assert.equal(cells('●◆▸✓✗⚑⚠'), 7, 'the feed\'s own glyphs stay one cell');
});
