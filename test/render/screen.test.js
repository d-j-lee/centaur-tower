// screen.js drawn into xterm.js headless with the width rules of VS Code and Windows Terminal: what the human
// would see, row by row, after streams, footers of changing height, overlays and resizes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScreen } from '../../src/cli/tty/screen.js';
import { decode, newDecoder } from '../../src/cli/tty/input.js';
import { paint, steady } from '../../src/cli/term.js';
import { FakeTTY, MODELS, widthIn, linesOf, screenOf, rowsOf, compareHistory, wrapsOf } from './harness.js';

/** What the cockpit would pass for the terminal: VS Code is known by TERM_PROGRAM; the others are asked. */
const CURSOR_ROW = { vscode: 'keep', wt: 'ask', 'vscode-reflow': 'ask' };
function rig({ cols = 120, rows = 24, model = 'vscode', replies = false, cursorRow = CURSOR_ROW[model], resizeDelayMs = 0 } = {}) {
  let decoder = newDecoder();
  let screen = null;
  const tty = new FakeTTY({ cols, rows, model, onReply: (s) => {
    if (!replies) return;
    const r = decode(decoder, s, Date.now());
    decoder = r.state;
    for (const reply of r.replies) setImmediate(() => screen.reply(reply));
  } });
  screen = createScreen({ out: tty, now: Date.now, color: true, sync: replies ? 'probe' : 'off', wt: MODELS[model].wt, cursorRow, resizeDelayMs, pollMs: 0 });
  const flush = async () => { await screen.flush(); await tty.settled(); };
  const resize = async (c, r = tty.rows) => { await tty.resize(c, r); await flush(); };
  return { tty, screen, flush, resize, term: tty.term };
}

const plain = (pieces) => (Array.isArray(pieces) ? pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : pieces);
/** A footer row as the screen draws it: in the steady alphabet (term.js steady()), the same cells in every terminal. */
const footText = (pieces) => steady(plain(pieces));
const STREAM = [
  '14:02 ▍나  결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 /charge 응답 형식은 바꾸면 안 돼. ↵+2',
  '14:03   ▸ 기존 결제 흐름을 읽고 어댑터 경계를 잡습니다.',
  '          탐색 6 · 편집 2 (charge.ts, gateway.ts) · 가려진 검사 2 · 1분 12초',
  '14:04 ◆ 보고  ✔️ 차트 컴포넌트와 ⚠️ 키보드 조작을 붙였습니다 ❤️ ☑️ ⬆️ 1️⃣   검증됨 (테스트) · 파일 3 · 6분',
  '14:06 ⚠ 잇달아 실패 3회 — npm test 〈중요〉 ︐ 𖿠 漢字 かな 🚀 👨‍👩‍👧 🇰🇷',
  '14:08 ⚑ 승인 대기 · 강제 푸시 — git push --force-with-lease origin release/2.4',
];
const footerOf = (tag, h = 3) => [
  [['bold yellow', `⚑ 승인 1  2 mobile-app · 강제 푸시 · git push --force-with-lease origin release/2.4      v 보기 · 1:48 남음 ${tag}`]],
  [['', `⚑2 mobile-app 1분 │ ●1 shop-api 7분 │ ◆3 web-console 보고 ✔️ │ ●4 infra ⚠️3 │ ○5 docs      관제: 이 터미널 ${tag}`]],
  [['cyan', `▶1 shop-api ● 작업 중 7분 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit ledger.ts 4초 · 실패 중 · ctx 41% · ⏎1 ${tag}`]],
  [['dim', `i 지시 · n 다음 프롬프트 · Tab 다음 세션 · g 작업 · h 흐름 · p 대기열 · ? 도움말 ${tag}`]],
].slice(4 - h);
/** A footer whose last row is an open editor: the caret is inside its text, as an editor's always is. */
const editingOf = (tag) => [...footerOf(tag, 2), [['', `${tag} 지시 [지금]> ${'반올림은 원 단위 버림으로 해 '.repeat(8)}`]]];

test('the oracle: the grapheme model counts an emoji with VS16 as two cells, VS Code\'s as one', async () => {
  assert.equal(await widthIn('wt', '⚠️'), 2);
  assert.equal(await widthIn('wt', '🚀'), 2);
  assert.equal(await widthIn('vscode', '⚠️'), 1);
  assert.equal(await widthIn('vscode', '한'), 2);
});

for (const model of Object.keys(MODELS)) {
  for (const cols of [120, 80, 60]) {
    test(`${model} ${cols}: stream above a footer whose height changes — no wrap, no lost line, no footer row left behind, caret exact`, async () => {
      const { screen, flush, term, tty } = rig({ cols, rows: 16, model });
      const printed = [];
      let n = 0;
      for (const h of [2, 4, 3, 2, 4, 1, 3]) {
        for (let i = 0; i < 4; i += 1) { const l = `${n += 1} ${STREAM[n % STREAM.length]}`; printed.push(l); screen.print([l]); }
        screen.footer(footerOf(`h${h}`, h));
        screen.caret(Math.min(17, cols - 2));
        await flush();
        assert.equal(wrapsOf(term), 0, `${model} ${cols}: a row wrapped\n${rowsOf(term).filter((r) => r.wrapped).map((r) => r.text).join('\n')}`);
      }
      const lines = linesOf(term);
      const footer = lines.slice(-3);
      assert.deepEqual(compareHistory(lines.slice(0, -3), printed), []);
      footer.forEach((f, k) => assert.ok(footText(footerOf('h3', 3)[k]).startsWith(f.replace(/…$/, '')), `footer row ${k}: ${f}`));
      const b = term.buffer.normal;
      assert.equal(b.cursorX, Math.min(17, cols - 2));
      assert.ok(screenOf(term)[b.cursorY].startsWith(footer[2].replace(/…$/, '')));
      // no row reaches the last column, by the terminal's own measure
      const nb = term.buffer.normal;
      for (let i = 0; i < nb.length; i += 1) assert.equal(nb.getLine(i).getCell(term.cols - 1)?.getChars() ?? '', '', `row ${i} fills the last column: ${nb.getLine(i).translateToString(true)}`);
      await screen.stop(); await tty.settled(); tty.dispose();
    });
  }
}

for (const model of Object.keys(MODELS)) {
  test(`${model}: an overlay holds the stream and gives it back in order; nothing of the stream on the alternate screen`, async () => {
    const { screen, flush, term, tty } = rig({ cols: 100, rows: 14, model });
    screen.print(['before 1', 'before 2']);
    screen.footer(footerOf('a', 2));
    await flush();
    screen.overlay.open();
    screen.overlay.draw([[['bold', '에이전트와 작업']], '● explore:data  12분  도구 25', '✓ check:keyboard 8분 ⚠️ 경고 1']);
    await flush();
    screen.print(['during 1']);
    screen.footer(footerOf('b', 2));
    await flush();
    screen.print(['during 2']);
    await flush();
    const alt = screenOf(term).join('\n');
    assert.equal(term.buffer.active.type, 'alternate');
    assert.ok(alt.includes('에이전트와 작업') && alt.includes('✓ check:keyboard'), alt);
    assert.ok(!/before|during|mobile-app/.test(alt), alt);
    screen.overlay.close();
    await flush();
    assert.equal(term.buffer.active.type, 'normal');
    const lines = linesOf(term);
    assert.deepEqual(lines.slice(0, 4), ['before 1', 'before 2', 'during 1', 'during 2']);
    assert.equal(lines.length, 6);
    await screen.stop(); await tty.settled(); tty.dispose();
  });
}

// Resizes: the width of the user's window moves (120→60→100, 80→40, 120→40), its height too. The cursor rests on
// the empty row under the footer (no editor), or an editor is open with its caret at the start or the end of its
// text. VS Code is known; the others are asked (cursor reports) or, where the answer cannot tell, the window is
// drawn again — then lines may show twice in history (counted, bounded), never lost or stale. A terminal whose
// rule the cockpit is told ('last', as xterm.js's reflowCursorLine) is exact.
const RESIZES = {
  '120→60→100': { start: [120, 20], steps: [[60, 20], [100, 26], [120, 18]] },
  '80→40': { start: [80, 20], steps: [[40, 20], [80, 24]] },
  '120→40': { start: [120, 20], steps: [[40, 20], [120, 30]] },
};
const CASES = [['vscode', false], ['vscode', true], ['wt', false], ['wt', true], ['vscode-reflow', false], ['vscode-reflow', true],
  ['wt', false, 'last'], ['vscode-reflow', true, 'last']];
/** Runs a stream and footer through `steps` of resizes and checks every step. */
async function resizeRun({ model, replies, cursorRow, start, steps, caretAt }) {
  const { screen, flush, resize, term, tty } = rig({ cols: start[0], rows: start[1], model, replies, cursorRow });
  const exact = caretAt === null || (cursorRow ?? CURSOR_ROW[model]) !== 'ask';
  const printed = [];
  let n = 0;
  const say = (k) => { for (let i = 0; i < k; i += 1) { const l = `${n += 1} ${STREAM[n % STREAM.length]}`; printed.push(l); screen.print([l]); } };
  const footer = (tag) => (caretAt === null ? footerOf(tag, 3) : editingOf(tag));
  const caretFor = (cols) => (caretAt === null ? null : caretAt === 0 ? 0 : cols - 2);
  say(25);
  screen.footer(footer(`${start[0]}`));
  screen.caret(caretFor(start[0]));
  await flush();
  const problems = [];
  for (const [c, r] of steps) {
    await resize(c, r);
    say(3);
    screen.footer(footer(`${c}`));
    screen.caret(caretFor(c));
    await flush();
    const lines = linesOf(term);
    const counted = {};
    for (const p of compareHistory(lines.slice(0, -3), printed, { repeats: !exact, counted })) problems.push(`${c}×${r}: ${p}`);
    if (counted.repeats > r) problems.push(`${c}×${r}: ${counted.repeats} lines repeated, more than a window`);
    lines.slice(-3).forEach((f, k) => { if (!footText(footer(`${c}`)[k]).startsWith(f.replace(/…$/, ''))) problems.push(`${c}: footer row ${k}: ${f}`); });
    const b = term.buffer.normal;
    if (caretAt === null) {
      if (b.cursorX !== 0 || screenOf(term)[b.cursorY] !== '') problems.push(`${c}: the cursor is not on the empty row under the stream`);
    } else {
      if (b.cursorX !== caretFor(c)) problems.push(`${c}: caret at ${b.cursorX}, not ${caretFor(c)}`);
      if (!screenOf(term)[b.cursorY].startsWith(lines.at(-1).replace(/…$/, ''))) problems.push(`${c}: the cursor is not on the last footer row`);
    }
    if (problems.length) { problems.push(lines.slice(-8).join('\n')); break; }
  }
  await screen.stop(); await tty.settled(); tty.dispose();
  return problems;
}
for (const [name, { start, steps }] of Object.entries(RESIZES)) {
  for (const [model, replies, cursorRow] of CASES) {
    for (const caretAt of [null, 0, 'end']) {
      const told = cursorRow ? ` told '${cursorRow}'` : '';
      test(`${model}${replies ? ' + cursor reports' : ''}${told} ${name}, ${caretAt === null ? 'no editor' : `editor caret at ${caretAt}`}: no stale row, no lost line, footer and cursor exact`, async () => {
        assert.deepEqual(await resizeRun({ model, replies, cursorRow, start, steps, caretAt }), []);
      });
    }
  }
}

// A footer holding what the terminals draw at different widths — an emoji with VS16 (VS Code 1 cell, Windows Terminal 2),
// a flag and a ZWJ family (one cluster of 2 cells in Windows Terminal, 2 and 6 cells in VS Code) — resized from 120
// columns to every width from 20 to 119 (verify F1, wave 1: the way back up was counted by cells(), which counts these
// wider than VS Code draws them, so the screen climbed into the stream and erased its last lines).
const EMOJI = '⚠️ ✔️ 🇰🇷 👨‍👩‍👧';
const emojiFooter = (tag) => [
  [['bold yellow', `⚑ 승인 1 ${EMOJI} 강제 푸시 · git push --force-with-lease origin release/2.4 ${EMOJI} v 보기 · 1:48 남음 ${tag}`]],
  [['', `⚑2 mobile-app 1분 │ ●1 shop-api 7분 │ ◆3 web-console 보고 ✔️ │ ●4 infra ⚠️3 │ ○5 docs 🇰🇷 👨‍👩‍👧 관제: 이 터미널 ${tag}`]],
  [['dim', `${EMOJI} i 지시 · n 다음 프롬프트 · Tab 다음 세션 · ${EMOJI} · ? 도움말 ${tag}`]],
];
const emojiEditing = (tag) => [...emojiFooter(tag).slice(0, 2), [['', `${tag} 지시> 경고 ⚠️ 확인 후 진행 🇰🇷 서버 점검 👨‍👩‍👧 사진 `.repeat(4)]]];
/** From 120 columns to `to`: the stream is whole and in order, the footer is the one last drawn, the cursor where it belongs. */
async function emojiRun({ model, to, editing = false, cursorRow }) {
  const { screen, flush, resize, term, tty } = rig({ cols: 120, rows: 20, model, cursorRow });
  const printed = [];
  for (let i = 0; i < 12; i += 1) { const l = `line ${i} ${STREAM[i % STREAM.length]}`; printed.push(l); screen.print([l]); }
  const foot = editing ? emojiEditing : emojiFooter;
  screen.footer(foot('a'));
  screen.caret(editing ? 60 : null);
  await flush();
  await resize(to);
  printed.push(`after ${to}`);
  screen.print([`after ${to}`]);
  screen.footer(foot('b'));
  screen.caret(editing ? Math.min(60, to - 2) : null);
  await flush();
  const lines = linesOf(term);
  const problems = compareHistory(lines.slice(0, -3), printed).map((p) => `${model} 120→${to}: ${p}`);
  const want = foot('b').map((r) => paint(r, { cols: to - 1, steady: true }).replace(/\s+$/, ''));
  lines.slice(-3).forEach((f, k) => { if (f !== want[k]) problems.push(`${model} 120→${to}: footer row ${k} ${JSON.stringify(f)} is not ${JSON.stringify(want[k])}`); });
  const b = term.buffer.normal;
  if (!editing && (b.cursorX !== 0 || screenOf(term)[b.cursorY] !== '')) problems.push(`${model} 120→${to}: the cursor is not on the empty row under the footer`);
  if (editing && b.cursorX !== Math.min(60, to - 2)) problems.push(`${model} 120→${to}: caret at ${b.cursorX}`);
  await screen.stop(); await tty.settled(); tty.dispose();
  return problems;
}
for (const model of Object.keys(MODELS)) {
  test(`${model}: a footer of emoji drawn at different widths, from 120 columns to every width from 20 to 119 — no lost line, no stale row, footer exact`, async () => {
    const problems = [];
    for (let to = 20; to < 120 && problems.length === 0; to += 1) problems.push(...await emojiRun({ model, to }));
    assert.deepEqual(problems, []);
  });
}
// With an editor open, where the screen is told how the terminal treats the cursor's row (VS Code keeps it; xterm.js's
// reflowCursorLine moves the cursor to its last row): exact too.
for (const [model, cursorRow] of [['vscode', 'keep'], ['wt', 'last'], ['vscode-reflow', 'last']]) {
  test(`${model} told '${cursorRow}': an editor row of emoji under an emoji footer, from 120 to every width from 20 to 119 — exact`, async () => {
    const problems = [];
    for (let to = 20; to < 120 && problems.length === 0; to += 1) problems.push(...await emojiRun({ model, to, editing: true, cursorRow }));
    assert.deepEqual(problems, []);
  });
}

// The screen waits out a resize (`resizeDelayMs`, 60 ms unless told otherwise) so that a drag is absorbed once. The
// terminal has rewrapped the footer at the new width the moment it resized, and how many rows that made is counted only
// when the resize is absorbed: a frame drawn in the wait climbed back by the rows the footer had before and left its top
// in history (F4: a stale live line in `watch --demo` on a loaded CI runner, where a tick fell into the wait).
for (const [model, replies, cursorRow] of CASES) {
  for (const caretAt of [null, 0]) {
    const told = cursorRow ? ` told '${cursorRow}'` : '';
    test(`${model}${replies ? ' + cursor reports' : ''}${told}, ${caretAt === null ? 'no editor' : 'editor'}: a frame asked for while a resize is waited out is drawn once it is absorbed — no stale row (F4)`, async () => {
      const { screen, flush, term, tty } = rig({ cols: 120, rows: 20, model, replies, cursorRow, resizeDelayMs: 60 });
      const exact = caretAt === null || (cursorRow ?? CURSOR_ROW[model]) !== 'ask';
      const footer = (tag) => (caretAt === null ? footerOf(tag, 3) : editingOf(tag));
      const printed = [];
      for (let i = 0; i < 12; i += 1) { const l = `line ${i} ${STREAM[i % STREAM.length]}`; printed.push(l); screen.print([l]); }
      screen.footer(footer('120'));
      screen.caret(caretAt);
      await flush();
      await tty.resize(80);                 // the terminal has rewrapped; the screen is still waiting the resize out
      printed.push('in the wait');
      screen.print(['in the wait']);        // a tick: a line and a new footer, as watch's clock and stream give them
      screen.footer(footer('80'));
      screen.caret(caretAt);
      await flush();
      const lines = linesOf(term);
      const problems = compareHistory(lines.slice(0, -3), printed, { repeats: !exact });
      lines.slice(-3).forEach((f, k) => { if (!footText(footer('80')[k]).startsWith(f.replace(/…$/, ''))) problems.push(`footer row ${k}: ${f}`); });
      await screen.stop(); await tty.settled(); tty.dispose();
      assert.deepEqual(problems, [], lines.slice(-8).join('\n'));
    });
  }
}

test('with no editor open, any window cut is exact in every model: no line twice', async () => {
  for (const [model, replies] of CASES) assert.deepEqual(await resizeRun({ model, replies, start: [120, 20], steps: [[40, 20], [30, 12], [120, 30], [30, 20]], caretAt: null }), [], model);
});

// CJK small form variants (U+FE50–FE6B), which cells() counted one cell and both terminals draw in two (verify F3, wave 1):
// a stream line of them wrapped, and a footer row of them left half a row behind when the footer changed.
for (const model of ['vscode', 'wt']) {
  test(`${model}: small form variants neither wrap a line nor leave a footer row behind`, async () => {
    const { screen, flush, term, tty } = rig({ cols: 80, rows: 10, model });
    screen.print([`${'가'.repeat(20)}${'﹐'.repeat(30)}`, 'next line']);
    screen.footer([`상태 ${'﹖'.repeat(50)}`]);
    await flush();
    assert.equal(wrapsOf(term), 0, rowsOf(term).map((r) => `${r.wrapped ? '+' : ' '}${r.text}`).join('\n'));
    screen.footer(['short']);
    await flush();
    const lines = linesOf(term);
    assert.deepEqual(lines.slice(1), ['next line', 'short']);
    assert.ok(lines[0].startsWith('가가') && lines[0].endsWith('…'), lines[0]);
    await screen.stop(); await tty.settled(); tty.dispose();
  });
}

// A window cut so far that the rewrapped footer is taller than the window: its top went into the terminal's history,
// where no program can erase it. Recorded as a limit (VERIFICATION), not hidden.
test('known limit: a footer rewrapped taller than the window leaves its top in history', { todo: '120×30 → 25×8: three 119-cell rows become 15 rows in an 8-row window' }, async () => {
  assert.deepEqual(await resizeRun({ model: 'vscode', replies: false, start: [120, 30], steps: [[25, 8]], caretAt: null }), []);
});

test('a resize while an overlay is open: the stream and the footer come back whole when it closes', async () => {
  for (const [model, replies, cursorRow] of CASES) {
    for (const editing of [false, true]) {
      const { screen, flush, resize, term, tty } = rig({ cols: 120, rows: 20, model, replies, cursorRow });
      const exact = !editing || (cursorRow ?? CURSOR_ROW[model]) !== 'ask';
      const printed = [];
      for (let i = 0; i < 12; i += 1) { const l = `${i} ${STREAM[i % STREAM.length]}`; printed.push(l); screen.print([l]); }
      screen.footer(editing ? editingOf('x') : footerOf('x', 3));
      screen.caret(editing ? 100 : null);
      await flush();
      screen.overlay.open();
      screen.overlay.draw(['overlay']);
      await flush();
      await resize(60, 20);
      await resize(90, 22);
      screen.print(['held']);
      printed.push('held');
      screen.overlay.close();
      screen.footer(footerOf('y', 3));
      screen.caret(null);
      await flush();
      const lines = linesOf(term);
      assert.deepEqual(compareHistory(lines.slice(0, -3), printed, { repeats: !exact }), [], `${model}${replies ? ' + reports' : ''}${editing ? ', editing' : ''}:\n${lines.slice(-6).join('\n')}`);
      await screen.stop(); await tty.settled(); tty.dispose();
    }
  }
});

test('the first frame starts where the shell left the cursor: no blank rows between the command and the stream', async () => {
  const { screen, flush, term, tty } = rig({ cols: 80, rows: 20 });
  tty.write('$ centaur cockpit\r\n');
  await tty.settled();
  screen.print(['first line']);
  screen.footer(['footer']);
  await flush();
  assert.deepEqual(screenOf(term).slice(0, 4), ['$ centaur cockpit', 'first line', 'footer', '']);
  await screen.stop();
  await tty.settled();
  assert.deepEqual(screenOf(term).slice(0, 3), ['$ centaur cockpit', 'first line', ''], 'stop() takes the footer away');
  tty.dispose();
});

test('stop() leaves no mode on: alternate screen, cursor, paste and focus reports', async () => {
  const { screen, flush, term, tty } = rig({ cols: 80, rows: 10 });
  tty.write('\u001b[?2004h\u001b[?1004h');
  screen.footer(['f']);
  screen.caret(null);
  await flush();
  screen.overlay.open();
  await flush();
  await screen.stop();
  await tty.settled();
  assert.equal(term.buffer.active.type, 'normal');
  assert.equal(term.modes.bracketedPasteMode, false);
  assert.equal(term.modes.sendFocusMode, false);
  tty.dispose();
});
