import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safe, cells, fit, paint } from '../../src/cli/term.js';
import { linesOf } from '../../src/cli/lines.js';
import { runWatch } from '../../src/cli/watch.js';
import { liveLine } from '../../web/js/words.js';
import { setLang } from '../../web/js/i18n.js';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'centaur.js');
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const RLO = String.fromCharCode(0x202e);
const draw = (beat) => linesOf(beat).map((pieces) => paint(pieces)).join('\n');

/** A terminal that records what is written to it; `columns` as a terminal of that width says. */
function fakeTTY(columns, { lag = 0 } = {}) {
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, columns, text: '', flushed: 0 });
  out.write = (s, cb) => {
    out.text += s;
    if (typeof cb === 'function') setTimeout(() => { out.flushed += 1; cb(); }, lag);
    return true;
  };
  return out;
}
/** What a person sees: every row the terminal shows, without its colour codes. */
const rows = (text) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u0007/g, '').split(/\r|\n/).filter((r) => r !== '');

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
  const res = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^━━ /);
  assert.ok(!res.stdout.startsWith('━━ ?') && !res.stdout.includes('⟨U+000A⟩'), res.stdout);
  assert.match(res.stdout, /▍나 {2}\S/);
  assert.match(res.stdout, /▸ /);
  assert.match(res.stdout, /✓ 타입 검사 통과/);
  assert.match(res.stdout.trim().split('\n').at(-1), /^● 작업 중/);
});

test('sessions it does not follow are not forgotten: one line says how many of them wait for the human', () => {
  const res = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  // The demo's other sessions that wait for the human, as following all of them shows them.
  const all = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--all'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.ok(!all.stdout.includes('다른 세션'), 'with --all every recent session is followed');
  const waiting = (text) => text.split('\n').filter((l) => /━━ .* · 나를 기다림$/.test(l)).length;
  const others = waiting(all.stdout) - waiting(res.stdout);
  assert.ok(others > 0, 'the demo has sessions waiting for the human besides the one followed');
  assert.deepEqual(res.stdout.split('\n').filter((l) => l.startsWith('⚑ 다른 세션')), [`⚑ 다른 세션 ${others}개가 나를 기다림`]);
});

test('centaur watch refuses an option it does not have, and a --checks it does not know', () => {
  const res = spawnSync(process.execPath, [CLI, 'watch', '--follow'], { encoding: 'utf8', cwd: ROOT });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /unknown option --follow/);
  const bad = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--checks', 'some'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(bad.status, 2, 'a usage error, like any other value an option does not take');
  assert.match(bad.stderr, /^centaur watch: option --checks takes proof or all, not "some" — see centaur --help/);
  const all = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--checks', 'all'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(all.status, 0, all.stderr);
});

test('an emoji shown as an emoji takes two cells', () => {
  assert.equal(cells('✅❌🚀⚡⭐⌛'), 12);
  assert.equal(cells('●◆▸✓✗⚑⚠'), 7, 'the feed\'s own glyphs stay one cell');
  assert.equal(cells('◇⧉⧗⏎⏸↺✎⤳→↵│'), 11, 'so do the ones feed v2 added (text presentation: no VS16 follows them)');
});

test('a folded wake turn that hands the turn back rings and draws the 내 차례 rule, as an end does', { timeout: 60_000 }, async () => {
  const f = fake().prompt('빌드 돌려 두고 끝나면 알려줘').say('백그라운드로 돌립니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('돌려 두었습니다. 끝나면 알려 드리겠습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const out = fakeTTY(100);
  const w = await runWatch({ root: [root], home: tmpDir('centaur-home-'), session: f.id, out, lang: 'ko', now: () => Date.parse(f.records.at(-1).timestamp) + 60_000 });
  // The wake turn comes after the first look (a first look tells the latest turn in full): a later look folds it.
  const before = out.text.length;
  f.wake('task', { taskId: 'b0001', status: 'failed' });
  f.tool('Read', { file_path: '/work/shop-api/dist/out.log' }, { text: 'ERROR' }).end('빌드가 실패했습니다. 로그를 보면 결제 모듈의 타입 오류입니다. 어떻게 할까요');
  writeTree(root, [f]);
  while (!rows(out.text.slice(before)).includes('──── 내 차례 ────')) await new Promise((resolve) => { setTimeout(resolve, 50); });
  await w.stop();
  const later = out.text.slice(before);
  const shown = rows(later);
  assert.ok(shown.some((r) => /↺ 깨어난 턴 · 작업 알림 {2}빌드가 실패했습니다\./.test(r)), shown.join('\n'));
  assert.ok(!shown.some((r) => /◆ 보고/.test(r)), shown.join('\n'));
  assert.ok(later.includes(BEL), 'the bell rang');
});

test('in a narrow terminal every row is cut one cell short of its width — no floor of 40, the notices too (F2, F3)', async () => {
  const out = fakeTTY(30);
  const w = await runWatch({ demo: true, out, lang: 'ko', color: true, cwd: ROOT });
  await w.stop();
  const shown = rows(out.text);
  assert.ok(shown.some((r) => r.startsWith('── ')), 'the "live from here" notice is printed');
  for (const r of shown) assert.ok(cells(r) <= 29, `${cells(r)}: ${r}`);
});

test('a reader that goes away ends the watch without exiting the process; stop() waits for the last write (F8)', async () => {
  const exit = process.exit;
  let exited = null;
  process.exit = (code) => { exited = code ?? 0; };
  try {
    const out = fakeTTY(100, { lag: 30 });
    const w = await runWatch({ demo: true, out, lang: 'ko', cwd: ROOT });
    const flushedBefore = out.flushed;
    out.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await w.stop();
    const written = out.text.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(exited, null, 'process.exit was not called');
    assert.equal(out.text.length, written, 'nothing is written after the reader left');
    assert.ok(out.flushed >= flushedBefore);
    // A stop that erases the live line resolves only once that write is through.
    const tty = fakeTTY(100, { lag: 40 });
    const v = await runWatch({ demo: true, out: tty, lang: 'ko', cwd: ROOT });
    const before = tty.flushed;
    await v.stop();
    assert.ok(tty.flushed > before, 'stop() resolved after the terminal took its last write');
  } finally { process.exit = exit; }
});

test('Ctrl+C stops centaur watch and it exits by itself, status 0', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const child = spawn(process.execPath, [CLI, 'watch', '--demo', '--no-color'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.on('data', (b) => { text += b; });
  await new Promise((resolve) => { const poll = setInterval(() => { if (text.includes('━━')) { clearInterval(poll); resolve(); } }, 50); });
  const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  child.kill('SIGINT');
  const { code, signal } = await done;
  assert.deepEqual([code, signal], [0, null]);
});
