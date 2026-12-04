// The cockpit's inspection windows — jobs (g), flow (h), the queue (p), changed files (w) and the brief (b) — in the real
// runCockpit hosting a real tower over fabricated sessions, written into xterm.js headless with the width rules of VS Code
// and Windows Terminal, at 120, 80 and 60 columns and through a resize:
//   · each window fills the alternate screen with exactly the rows the cockpit drew for this width, none of an earlier
//     width left over, nothing in the last column (wide characters, emoji and links included);
//   · closed, it gives the stream back whole and in order, with what the stream said while it was open, under the footer
//     exactly as the cockpit composed it.
// The keyboard is the terminal's: keys and the terminal's answers reach the cockpit through its own input decoder.
// Helpers copied from test/render/cockpit.test.js (not moved: that suite stands on its own).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { paint } from '../../src/cli/term.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { fake, tmpDir } from '../helpers.js';
import { FakeTTY, MODELS, linesOf, screenOf, compareHistory } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const plain = (line) => (Array.isArray(line) ? line.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(line ?? ''));
const trim = (s) => String(s).replace(/\s+$/, '');
/** How the cockpit knows the terminal: VS Code by TERM_PROGRAM (it keeps the cursor's row), Windows Terminal by WT_SESSION. */
const ENV = { vscode: { TERM_PROGRAM: 'vscode' }, wt: { WT_SESSION: '1' }, 'vscode-reflow': {} };
const NAMES = ['shop-api', 'mobile-app', 'web-console'];
/** The windows, by key, in the order they are opened. */
const WINDOWS = [['g', 'jobs'], ['h', 'flow'], ['p', 'queue'], ['w', 'files'], ['b', 'brief']];

/**
 * Fabricated sessions under a scratch root, started minutes ago: wide characters and emoji in what they say, a subagent
 * with a phase, a failing and then a passing check, an edit after the pass, files whose names need escaping in a link.
 */
function sessions() {
  return NAMES.map((name, i) => {
    const f = fake({ start: Date.now() - (40 - i * 5) * 60_000, cwd: `/work/${name}` });
    f.prompt(`${name}: 결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 /charge 응답 형식은 바꾸면 안 돼. ⚠️ 테스트는 꼭 돌려줘`);
    f.say(`기존 결제 흐름을 읽고 어댑터 경계를 잡습니다. ✔️ 원장 반올림 규칙 🇰🇷 漢字 かな — ${name}의 charge.ts와 gateway.ts부터 봅니다.`);
    f.agent({ type: 'general-purpose', description: `환불 경로 조사 🇰🇷 ${name}`, build: (sub) => sub.say('경로를 찾습니다 ✔️').tool('Read', { file_path: `/work/${name}/src/refund.ts` }, { text: 'x' }).end('찾았습니다') });
    f.tool('Read', { file_path: `/work/${name}/src/charge.ts` }, { text: 'x' });
    f.tool('Edit', { file_path: `/work/${name}/src/charge.ts`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
    f.tool('Bash', { command: 'npm test -- --runInBand' }, { error: 'Exit code 1\nTests: 2 failed, 40 passed' });
    f.tool('Edit', { file_path: `/work/${name}/src/환불 경로 #1.ts`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
    f.tool('Bash', { command: 'npm test -- --runInBand' }, { text: 'Tests: 42 passed' });
    f.tool('Edit', { file_path: `/work/${name}/src/gateway 🇰🇷.ts`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
    return f;
  });
}

/**
 * A hosting cockpit in a headless terminal of a model. `printed` is every stream line the cockpit handed its screen;
 * `draws` every overlay frame, with the width it was drawn for.
 */
async function rig({ model, cols, rows = 30 }) {
  const root = tmpDir('ov-render-');
  const list = sessions();
  writeTree(root, list);
  const home = tmpDir('ov-render-home-');
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  // The terminal's answers come back on the keyboard's stream, as from a pty.
  const tty = new FakeTTY({ cols, rows, model, onReply: (s) => { setImmediate(() => inp.emit('data', s)); } });
  const printed = [];
  const draws = [];
  const screen = (o) => {
    const s = createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 });
    const print = s.print;
    s.print = (lines) => { for (const l of lines ?? []) printed.push(plain(l)); print(lines); };
    const draw = s.overlay.draw;
    s.overlay.draw = (rowsOf_, o2) => { draws.push({ cols: s.size().cols, rows: [...(rowsOf_ ?? [])] }); draw(rowsOf_, o2); };
    return s;
  };
  // The cockpit's clock, moved by the test: a key is pressed a while after the last one, as a person would.
  const clock = { t: Date.now() };
  const cockpit = await runCockpit({ root: [root], home, port: 0, out: tty, inp, now: () => clock.t, tickMs: 0, lang: 'ko', color: true, env: ENV[model], screen });
  const settle = async () => { await cockpit.settle(); await tty.settled(); await sleep(5); await cockpit.settle(); await tty.settled(); };
  await settle();
  let said = 0;
  return {
    tty, term: tty.term, cockpit, printed, draws, list, inp, settle,
    said: () => said,
    /** A new turn in the focused session (its prompt, a phase, a tool), seen by the tower and the cockpit. */
    async more() {
      said += 1;
      const f = list.find((x) => x.id === cockpit.view().focus) ?? list[0];
      f.tick(1000).prompt(`${said}번째 지시: 부분 환불 경로를 /refund로 따로 빼고 기존 /charge 응답은 그대로 둬 🇰🇷`);
      f.tick(1000).say(`${said}번째 보고: 부분 환불 경로를 붙였습니다 ⚠️ 키보드 조작은 아직 · 테스트 3개 남음 ${'· 확인 '.repeat(said % 3)}`);
      f.tool('Read', { file_path: `/work/refund-${said}.ts` }, { text: 'x' });
      writeTree(root, list);
      // The tower scans on its own timer too; a scan asked for while one runs may not see the write yet.
      const seen = () => (cockpit.tower.index.overview().sessions.find((s) => s.id === f.id)?.counts?.prompts ?? 0) >= 1 + said;
      for (let i = 0; i < 100 && !seen(); i += 1) { await cockpit.tower.index.scan(); if (!seen()) await sleep(10); }
      assert.ok(seen(), 'the tower saw the new turn');
      await cockpit.refresh();
      await settle();
    },
    async resize(c, r) { await tty.resize(c, r); await settle(); },
    async keys(s) { clock.t += 2000; inp.emit('data', s); await settle(); },
    async stop() { await cockpit.stop(); await tty.settled(); tty.dispose(); },
  };
}

/**
 * No row of the screen being shown reaches the last column, by the terminal's own measure — except a line printed at a
 * wider window that the terminal rewrapped (its next row continues it): that is the terminal's reflow, not a row drawn.
 */
function lastColumn(term) {
  const b = term.buffer.active;
  const out = [];
  for (let y = 0; y < term.rows; y += 1) {
    const line = b.getLine(b.viewportY + y);
    if (b.getLine(b.viewportY + y + 1)?.isWrapped) continue;
    if (line && (line.getCell(term.cols - 1)?.getChars() ?? '') !== '') out.push(`row ${y} fills the last column: ${line.translateToString(true)}`);
  }
  return out;
}

/** The normal screen after a window closed: the stream whole and in order above the footer, the footer exact. */
function checkMain(r, { tag }) {
  const problems = [];
  const { term, cockpit, printed } = r;
  if (term.buffer.active.type !== 'normal') return [`${tag}: the alternate screen is still on`];
  const footer = cockpit.view().footer.map(trim);
  const lines = linesOf(term);
  const counted = {};
  for (const p of compareHistory(lines.slice(0, -footer.length), printed, { repeats: false, counted })) problems.push(`${tag}: ${p}`);
  if (counted.repeats > term.rows) problems.push(`${tag}: ${counted.repeats} lines shown twice, more than a window`);
  const shown = lines.slice(-footer.length);
  footer.forEach((f, k) => { if (shown[k] !== f) problems.push(`${tag}: footer row ${k} is ${JSON.stringify(shown[k])}, not ${JSON.stringify(f)}`); });
  problems.push(...lastColumn(term).map((p) => `${tag}: ${p}`));
  const b = term.buffer.normal;
  const at = screenOf(term)[b.cursorY];
  if (b.cursorX !== 0 || at !== '') problems.push(`${tag}: the cursor is not on the empty row under the footer (${b.cursorX}, ${JSON.stringify(at)})`);
  if (problems.length) problems.push(lines.slice(-8).join('\n'));
  return problems;
}

/** The alternate screen: exactly the rows of the last frame the cockpit drew, for this width; nothing else. */
function checkOverlay(r, { tag }) {
  const problems = [];
  const { term, draws } = r;
  if (term.buffer.active.type !== 'alternate') return [`${tag}: the window is not on the alternate screen`];
  const last = draws.at(-1);
  if (!last || last.cols !== term.cols) return [`${tag}: no frame drawn for ${term.cols} columns (last for ${last?.cols})`];
  // The last row is row C's (an editor, a confirm line, a hint) and stays empty when it says nothing.
  if (last.rows.length > term.rows || last.rows.length < term.rows - 1) problems.push(`${tag}: ${last.rows.length} rows drawn for a window of ${term.rows}`);
  const want = Array.from({ length: term.rows }, (_, i) => (i < last.rows.length ? trim(paint(last.rows[i], { cols: term.cols - 1 })) : ''));
  // What shows: xterm.js keeps the cells of a row past the right edge when the window narrows (no reflow on the
  // alternate screen), out of sight; the next frame at a wider window erases them (EL) before anyone sees them.
  const b = term.buffer.active;
  const shown = Array.from({ length: term.rows }, (_, y) => trim(b.getLine(b.viewportY + y)?.translateToString(true, 0, term.cols) ?? ''));
  shown.forEach((row, i) => { if (row !== want[i]) problems.push(`${tag}: row ${i} is ${JSON.stringify(row)}, not ${JSON.stringify(want[i])}`); });
  problems.push(...lastColumn(term).map((p) => `${tag}: ${p}`));
  return problems;
}

/** Each width, and the window it goes to and comes back from: [start, step]. */
const WIDTHS = {
  120: [[120, 30], [[80, 24], [60, 30]]],
  80: [[80, 30], [[60, 24], [120, 30]]],
  60: [[60, 30], [[120, 24], [80, 30]]],
};

for (const model of Object.keys(MODELS)) {
  for (const [w, [start, steps]] of Object.entries(WIDTHS)) {
    test(`${model} ${w}: g h p w b — each window exactly this width's rows, through a resize and back; closed, the stream is whole with what came meanwhile`, async () => {
      const r = await rig({ model, cols: start[0], rows: start[1] });
      const problems = [];
      try {
        for (const [i, [key, id]] of WINDOWS.entries()) {
          if (problems.length) break;
          await r.keys(key);
          assert.equal(r.cockpit.view().overlay, id, `${key} opens ${id}`);
          problems.push(...checkOverlay(r, { tag: `${w} ${key}` }));
          const [c, h] = steps[i % steps.length];
          await r.resize(c, h);
          problems.push(...checkOverlay(r, { tag: `${w}→${c}×${h} ${key}` }));
          await r.more();   // the stream goes on behind the window
          problems.push(...checkOverlay(r, { tag: `${w}→${c}×${h} ${key} +line` }));
          await r.resize(start[0], start[1]);
          problems.push(...checkOverlay(r, { tag: `${w} ${key} back` }));
          await r.keys('\u001b');
          await sleep(120);
          await r.settle();
          assert.equal(r.cockpit.view().overlay, null, `${key}: Esc closes`);
          problems.push(...checkMain(r, { tag: `${w} ${key} closed` }));
          const told = `${r.said()}번째 지시`;
          if (!problems.length && !linesOf(r.term).some((l) => l.includes(told))) problems.push(`${key}: what came while the window was open is not in the stream:\n${linesOf(r.term).slice(-14).join('\n')}`);
        }
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });
  }
}
