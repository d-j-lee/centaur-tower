// `centaur cockpit` (the real runCockpit hosting a real tower over fabricated sessions) written into xterm.js headless
// with the width rules of VS Code and Windows Terminal, at 120, 80 and 60 columns and through resizes between them:
//   · the footer — the waiting approval, the fleet, the focused session's live line, the key hints, or an open editor —
//     stays the last rows, exactly as the cockpit composed them, with the stream above it whole and in order: no row of
//     an earlier footer left behind, no line lost, nothing wrapped;
//   · the approval window (v) fills the alternate screen with exactly the rows the cockpit drew for this width, none of
//     an earlier width left over, the whole command on it; closed, it gives the stream back with what came meanwhile;
//   · the decisions window (h, d) puts how an allowed call ended under its request, whole, down to 40 columns; and with
//     two config folders the stream's head names the stopped account, once for one limit whoever met it.
// The keyboard is the terminal's: keys and the terminal's answers (cursor reports, DECRPM) reach the cockpit through
// its own input decoder, as they would from a pty.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { paint } from '../../src/cli/term.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { QUIET_ACT_MS } from '../../src/core/keymap.js';
import * as words from '../../web/js/words.js';
import { fake, tmpDir } from '../helpers.js';
import { t, setLang } from '../../web/js/i18n.js';
import { FakeTTY, MODELS, linesOf, screenOf, rowsOf, compareHistory, wrapsOf } from './harness.js';
import { fitHints, FOOTER_HINTS } from '../../src/cli/cockpit/hints.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const plain = (line) => (Array.isArray(line) ? line.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(line ?? ''));
const trim = (s) => String(s).replace(/\s+$/, '');
/** How the cockpit knows the terminal: VS Code by TERM_PROGRAM (it keeps the cursor's row), Windows Terminal by WT_SESSION. */
const ENV = { vscode: { TERM_PROGRAM: 'vscode' }, wt: { WT_SESSION: '1' }, 'vscode-reflow': {} };
const COMMAND = 'git push --force-with-lease origin release/2.4';
const NAMES = ['shop-api', 'mobile-app', 'web-console'];

/** Fabricated sessions under a scratch root, started minutes ago (the cockpit follows what moved in the last hours). */
function sessions(names = NAMES) {
  const list = names.map((name, i) => {
    const f = fake({ start: Date.now() - (40 - i * 5) * 60_000, cwd: `/work/${name}` });
    f.prompt(`${name}: 결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 /charge 응답 형식은 바꾸면 안 돼. ⚠️ 테스트는 꼭 돌려줘`);
    f.say(`기존 결제 흐름을 읽고 어댑터 경계를 잡습니다. ✔️ 원장 반올림 규칙 🇰🇷 漢字 かな — ${name}의 charge.ts와 gateway.ts부터 봅니다.`);
    f.tool('Read', { file_path: `/work/${name}/src/charge.ts` }, { text: 'x' });
    f.tool('Edit', { file_path: `/work/${name}/src/charge.ts`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
    f.tool('Bash', { command: 'npm test -- --runInBand' }, { text: 'Tests: 2 failed, 40 passed', isError: true });
    return f;
  });
  return list;
}

/** The hook's side of an approval: what `src/hooks/hook.js` posts when a rule holds a command. */
function ask(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/hook/approval',
      headers: { 'x-centaur-hook': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let s = '';
      res.on('data', (b) => { s += b; });
      res.on('end', () => resolve(JSON.parse(s || 'null')));
    });
    req.on('error', reject);
    req.end(data);
  });
}

/**
 * A hosting cockpit in a headless terminal of a model. `printed` is every stream line the cockpit handed its screen;
 * `draws` every overlay frame, with the width it was drawn for. `seed(root, home, list)` adds to the sessions or plants
 * journals before anything is written; `work` is the sessions of a second config folder, `claude-work` beside `claude`.
 */
async function rig({ model, cols, rows = 30, names = NAMES, policy = null, seed = null, work = null }) {
  const base = tmpDir('ck-render-');
  const folders = (work ? ['claude', 'claude-work'] : ['claude']).map((name) => path.join(base, name));
  const [root, second] = folders;
  const list = sessions(names);
  const home = tmpDir('ck-render-home-');
  seed?.(root, home, list);
  writeTree(root, list);
  if (work) writeTree(second, work);
  if (policy) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(policy));
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  // The terminal's answers come back on the keyboard's stream, as from a pty.
  const tty = new FakeTTY({ cols, rows, model, onReply: (s) => { setImmediate(() => inp.emit('data', s)); } });
  const printed = [];
  const pieces = [];
  const draws = [];
  let theScreen = null;
  const screen = (o) => {
    const s = createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 });
    const print = s.print;
    s.print = (lines) => { for (const l of lines ?? []) { printed.push(plain(l)); pieces.push(l); } print(lines); };
    const draw = s.overlay.draw;
    s.overlay.draw = (rowsOf_, o2) => { draws.push({ cols: s.size().cols, rows: [...(rowsOf_ ?? [])] }); draw(rowsOf_, o2); };
    theScreen = s;
    return s;
  };
  let t = Date.now();
  const cockpit = await runCockpit({ root: folders, home, port: 0, out: tty, inp, now: () => t, tickMs: 0, lang: 'ko', color: true, env: ENV[model], screen });
  const settle = async () => { await cockpit.settle(); await tty.settled(); await sleep(5); await cockpit.settle(); await tty.settled(); };
  await settle();
  let said = 0;
  return {
    tty, term: tty.term, cockpit, printed, pieces, draws, list, inp, settle, root, second,
    screen: () => theScreen,
    async approval() {
      await ask(cockpit.tower.port, { sessionId: list[0].id, tool: 'Bash', command: COMMAND, segment: COMMAND, rule: 'force-push', timeoutSec: 600 });
      await cockpit.refresh();
      await settle();
    },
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
    /** Keys pressed at once, a moment after the last ones: a letter that follows another at once does nothing (src/core/keymap.js QUIET_ACT_MS). */
    async keys(s) { t += QUIET_ACT_MS; inp.emit('data', s); await settle(); },
    async stop() { await cockpit.stop(); await tty.settled(); tty.dispose(); },
  };
}

/**
 * No row of the screen being shown reaches the last column, by the terminal's own measure — except a line printed at a
 * wider window that the terminal rewrapped (its next row continues it, or it is such a line's last piece): that is the
 * terminal's reflow, not a row drawn.
 */
function lastColumn(term) {
  const b = term.buffer.active;
  const out = [];
  for (let y = 0; y < term.rows; y += 1) {
    const line = b.getLine(b.viewportY + y);
    if (b.getLine(b.viewportY + y + 1)?.isWrapped || line?.isWrapped) continue;
    if (line && (line.getCell(term.cols - 1)?.getChars() ?? '') !== '') out.push(`row ${y} fills the last column: ${line.translateToString(true)}`);
  }
  return out;
}

/**
 * The normal screen after a step: the stream whole and in order above the footer, the footer exactly the rows the cockpit
 * composed for this width, the cursor where it belongs.
 */
function checkMain(r, { tag, exact, editing }) {
  const problems = [];
  const { term, cockpit, printed } = r;
  if (term.buffer.active.type !== 'normal') return [`${tag}: the alternate screen is still on`];
  const footer = cockpit.view().footer.map(trim);
  const lines = linesOf(term);
  const counted = {};
  for (const p of compareHistory(lines.slice(0, -footer.length), printed, { repeats: !exact, counted })) problems.push(`${tag}: ${p}`);
  if (counted.repeats > term.rows) problems.push(`${tag}: ${counted.repeats} lines shown twice, more than a window`);
  const shown = lines.slice(-footer.length);
  footer.forEach((f, k) => { if (shown[k] !== f) problems.push(`${tag}: footer row ${k} is ${JSON.stringify(shown[k])}, not ${JSON.stringify(f)}`); });
  problems.push(...lastColumn(term).map((p) => `${tag}: ${p}`));
  const b = term.buffer.normal;
  const at = screenOf(term)[b.cursorY];
  if (!editing && (b.cursorX !== 0 || at !== '')) problems.push(`${tag}: the cursor is not on the empty row under the footer (${b.cursorX}, ${JSON.stringify(at)})`);
  if (editing && !at.startsWith(footer.at(-1).replace(/…$/, '').slice(0, 10))) problems.push(`${tag}: the cursor is not on the editor's row: ${JSON.stringify(at)}`);
  if (problems.length) problems.push(lines.slice(-8).join('\n'));
  return problems;
}

/** The alternate screen: exactly the rows of the last frame the cockpit drew, for this width; nothing else — with `command` whole on it, where the window is one that shows it whole. */
function checkOverlay(r, { tag, command = COMMAND }) {
  const problems = [];
  const { term, draws } = r;
  if (term.buffer.active.type !== 'alternate') return [`${tag}: the window is not on the alternate screen`];
  const last = draws.at(-1);
  if (!last || last.cols !== term.cols) return [`${tag}: no frame drawn for ${term.cols} columns (last for ${last?.cols})`];
  const want = Array.from({ length: term.rows }, (_, i) => (i < last.rows.length ? trim(paint(last.rows[i], { cols: term.cols - 1 })) : ''));
  // What shows: xterm.js keeps the cells of a row past the right edge when the window narrows (no reflow on the
  // alternate screen), out of sight; the next frame at a wider window erases them (EL) before anyone sees them.
  const b = term.buffer.active;
  const shown = Array.from({ length: term.rows }, (_, y) => trim(b.getLine(b.viewportY + y)?.translateToString(true, 0, term.cols) ?? ''));
  shown.forEach((row, i) => { if (row !== want[i]) problems.push(`${tag}: row ${i} is ${JSON.stringify(row)}, not ${JSON.stringify(want[i])}`); });
  if (command && !shown.join('\n').includes(command)) problems.push(`${tag}: the command is not whole on the window`);
  problems.push(...lastColumn(term).map((p) => `${tag}: ${p}`));
  return problems;
}

// UI-8: below 100 columns a followed session's lines start with its badge and state glyph ("1⚑│ "), not its badge and an
// 11-cell name (16 cells, a fifth of an 80-column pane) — with a 6-cell name only while the footer's fleet row does not
// name it (here the three sessions rest, folded into "○ 3"); its whole name stays on its ━━ line.
for (const [cols, narrow] of [[120, false], [100, false], [80, true], [60, true]]) {
  test(`wt ${cols}: the gutter of a followed session's lines is ${narrow ? 'its badge and state glyph' : 'its badge and name'} (UI-8)`, async () => {
    const r = await rig({ model: 'wt', cols, rows: 30 });
    try {
      const tagged = r.printed.filter((l) => l.includes('│ '));
      assert.ok(tagged.length > 5, r.printed.join('\n'));
      const gutter = narrow ? /^\d[⚑●◆○·](│ | [^│]{6} │ )/ : /^\d [^│]{11} │ /;
      for (const l of tagged) assert.match(l, gutter, l);
      // The gutter is drawn in the session's tag colour, which no state has; below 100 columns its state glyph is drawn
      // in that state's style and only the badge and the rest in the tag's (S7, D78).
      const glyphState = Object.fromEntries(Object.entries(words.STATE_GLYPH).map(([s, g]) => [g, s]));
      let gutters = 0;
      for (const line of r.pieces.filter((l) => Array.isArray(l) && gutter.test(plain(l)))) {
        const parts = [];
        for (const p of line) { parts.push(p); if (plain([p]).includes('│')) break; }
        for (const [style, text] of parts.filter(Array.isArray)) {
          const glyph = [...String(text)].find((ch) => glyphState[ch]);
          if (glyph) assert.equal(style, words.STATE_STYLE[glyphState[glyph]], `${glyph} in ${JSON.stringify(parts)}`);
          if (!glyph || String(text) !== glyph) assert.ok((words.TAG_STYLES ?? []).includes(style), `tag style of ${JSON.stringify(parts)}`);
        }
        gutters += 1;
      }
      assert.ok(gutters > 5, `${gutters} gutters`);
      if (narrow) {
        const rowB = trim(r.cockpit.view().footer[0]);
        for (const l of tagged.filter((x) => /^\d[⚑●◆○·]│ /.test(x))) assert.match(rowB, new RegExp(`${l[1]}${l[0]} \\S`), `${l}\nrow B: ${rowB}`);
        // The name is still on the session's ━━ line.
        for (const n of NAMES) assert.ok(tagged.some((l) => /│ ━━ /.test(l) && l.includes(n)), `${n}: ${tagged.filter((l) => l.includes('━━')).join('\n')}`);
      }
      // The rows on screen fit the window, one cell short of it.
      assert.deepEqual(lastColumn(r.term), []);
      assert.equal(wrapsOf(r.term), 0);
    } finally { await r.stop(); }
  });
}

// UI-8 with more sessions than row B can name: a line that leads with its badge and glyph alone names a session row B
// names; a session row B leaves out ("외 n", "○ n", the counts) or that has no badge (past nine) is named in its own gutter.
const MANY = ['환불-서비스', '배포-정리-작업', '문서-사이트', '상점-API', '모바일-앱', '인프라-테라폼', '데이터-파이프라인', '메모', '결제-게이트웨이', '알림-센터'];
for (const [model, cols] of [['wt', 80], ['vscode', 60], ['wt', 99]]) {
  test(`${model} ${cols}: with ten sessions of Korean names, every line's session is named — in row B or in its own gutter (UI-8)`, async () => {
    const r = await rig({ model, cols, rows: 30, names: MANY });
    try {
      const rowB = trim(r.cockpit.view().footer[0]);
      const tagged = r.printed.filter((l) => /^[\d ][⚑●◆○·]/.test(l) && l.includes('│ '));
      assert.ok(tagged.length > 10, r.printed.join('\n'));
      const bare = new Set();
      for (const l of tagged) {
        const [, badge, glyph, name] = /^([\d ])([⚑●◆○·])(.*?)│ /.exec(l) ?? [];
        assert.ok(glyph, l);
        if (name.trim()) continue;
        bare.add(`${glyph}${badge}`);
        assert.match(rowB, new RegExp(`${glyph}${badge} \\S`), `${l}\nrow B: ${rowB}`);
      }
      assert.ok(tagged.some((l) => /^[\d ][⚑●◆○·] \S/.test(l)), `some session row B leaves out is named in its gutter:\n${rowB}\n${tagged.join('\n')}`);
      // Where row B names a session, its lines keep the 4-cell gutter.
      if (cols >= 80) assert.ok(bare.size >= 1, `${rowB}\n${tagged.join('\n')}`);
      assert.deepEqual(lastColumn(r.term), []);
      assert.equal(wrapsOf(r.term), 0);
    } finally { await r.stop(); }
  });
}

/** Each width, then the other two and back: [start, steps]. Heights move with it (the hint row comes and goes at 28). */
const WIDTHS = {
  120: [[120, 30], [[80, 24], [60, 30], [120, 28]]],
  80: [[80, 30], [[60, 24], [120, 30], [80, 26]]],
  60: [[60, 30], [[120, 24], [80, 30], [60, 28]]],
};
/** VS Code is known (it keeps the cursor's row); the others are asked, and answer through the keyboard's stream. */
const exactOf = (model, editing) => !editing || model === 'vscode';

for (const model of Object.keys(MODELS)) {
  for (const [w, [start, steps]] of Object.entries(WIDTHS)) {
    test(`${model} ${w}: the footer with a waiting approval, through resizes — no stale row, no lost line, footer exact, nothing wraps`, async () => {
      const r = await rig({ model, cols: start[0], rows: start[1] });
      const problems = [];
      try {
        await r.approval();
        assert.ok(r.cockpit.view().footer[0].startsWith('⚑'), r.cockpit.view().footer.join('\n'));
        assert.ok(r.printed.length > 5, 'the cockpit printed the stream');
        problems.push(...checkMain(r, { tag: `${w}`, exact: true }));
        assert.equal(wrapsOf(r.term), 0, rowsOf(r.term).filter((x) => x.wrapped).map((x) => x.text).join('\n'));
        for (const [c, h] of steps) {
          if (problems.length) break;
          await r.resize(c, h);
          problems.push(...checkMain(r, { tag: `${w}→${c}×${h}`, exact: true }));
          await r.more();
          problems.push(...checkMain(r, { tag: `${w}→${c}×${h} +line`, exact: true }));
        }
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });

    test(`${model} ${w}: an editor open under the footer, through resizes — no stale row, no lost line, footer exact`, async () => {
      const r = await rig({ model, cols: start[0], rows: start[1] });
      const exact = exactOf(model, true);
      const problems = [];
      try {
        await r.approval();
        await r.keys('i');
        await r.keys('반올림은 원 단위 버림으로 해 ⚠️ 부분 환불은 /refund로 따로 '.repeat(3));
        assert.equal(r.cockpit.view().editor?.kind, 'directive');
        problems.push(...checkMain(r, { tag: `${w} editing`, exact, editing: true }));
        for (const [c, h] of steps) {
          if (problems.length) break;
          await r.resize(c, h);
          problems.push(...checkMain(r, { tag: `${w}→${c}×${h} editing`, exact, editing: true }));
          await r.more();
          problems.push(...checkMain(r, { tag: `${w}→${c}×${h} editing +line`, exact, editing: true }));
        }
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });

    test(`${model} ${w}: the approval window, through resizes — exactly this width's rows, the whole command; closed, the stream is whole`, async () => {
      const r = await rig({ model, cols: start[0], rows: start[1] });
      const problems = [];
      try {
        await r.approval();
        await r.keys('v');
        assert.equal(r.cockpit.view().overlay, 'approval');
        problems.push(...checkOverlay(r, { tag: `${w}` }));
        for (const [c, h] of steps) {
          if (problems.length) break;
          await r.resize(c, h);
          problems.push(...checkOverlay(r, { tag: `${w}→${c}×${h}` }));
          await r.more();   // the stream goes on behind the window
          problems.push(...checkOverlay(r, { tag: `${w}→${c}×${h} +line` }));
        }
        r.inp.emit('data', '\u001b');
        await sleep(120);
        await r.settle();
        assert.equal(r.cockpit.view().overlay, null);
        problems.push(...checkMain(r, { tag: `${w} closed`, exact: true }));
        if (!problems.length && !linesOf(r.term).some((l) => l.includes('3번째 지시'))) problems.push(`what came while the window was open is not in the stream:\n${linesOf(r.term).slice(-14).join('\n')}`);
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });
  }
}

// Row B with an editor open says when what is written would arrive, in the page's own sentence for that session
// (web/js/delivery.js, D84): a session held at the tower's approval gets it after that approval is decided — not in
// the words of a session at work ("at the next hook point …").
for (const [model, cols] of [['wt', 120], ['vscode', 80], ['wt', 60]]) {
  test(`${model} ${cols}: row B under an open editor — the session's own delivery sentence, cut to the width, the footer exact`, async () => {
    const r = await rig({ model, cols, rows: 30 });
    try {
      setLang('ko');
      // The focused session: its hook seen, and a command of it held at the tower's approval.
      const held = r.list.find((x) => x.id === r.cockpit.view().focus);
      r.cockpit.tower.index.state.appendEvent(held.id, { event: 'SessionStart', source: 'startup' });
      await ask(r.cockpit.tower.port, { sessionId: held.id, tool: 'Bash', command: COMMAND, segment: COMMAND, rule: 'force-push', timeoutSec: 600 });
      await r.cockpit.tower.index.scan();
      await r.cockpit.refresh();
      await r.settle();
      assert.equal(r.cockpit.view().focus, held.id);
      await r.keys('i');
      assert.equal(r.cockpit.view().editor?.kind, 'directive');
      const [rowA, rowB] = r.cockpit.view().footer.map(trim);
      assert.ok(rowA.startsWith('⚑'), rowA);
      const sentence = t('dl.now.approval');
      assert.ok(rowB.startsWith('▶'), rowB);
      assert.ok(rowB.includes(sentence.slice(0, Math.min(sentence.length, Math.max(4, Math.floor((cols - 24) / 2))))), `${rowB}\nwant: ${sentence}`);
      assert.ok(!rowB.includes('계획)에 들어갑니다'), 'not the words of a session at work (dl.now.working)');
      assert.deepEqual(checkMain(r, { tag: `${model} ${cols} editing`, exact: exactOf(model, true), editing: true }), []);
    } finally { await r.stop(); }
  });
}

// With the autopilot on, the north star editor's Tab moves through the direction's scopes: row D says so in the editor's
// own words (Tab 범위, not the delivery time a directive's Tab moves), at every width and in every scope, and row B of a
// direction leads with what it is now; the footer stays exact and nothing wraps.
for (const [model, cols] of [['wt', 80], ['vscode', 60], ['wt', 40]]) {
  test(`${model} ${cols}: the north star editor with the autopilot on — row D says Tab moves the scope, in each scope; the footer exact, nothing wraps`, async () => {
    const r = await rig({ model, cols, rows: 30, policy: { pilot: { enabled: true } } });
    const problems = [];
    try {
      setLang('ko');
      const scoped = trim(fitHints(t('ck.hints.edit.scope'), cols - 1, FOOTER_HINTS));
      const plainHints = trim(fitHints(t('ck.hints.edit'), cols - 1, FOOTER_HINTS));
      assert.notEqual(scoped, plainHints);
      await r.keys('e');
      for (const scope of ['session', 'project', 'all', 'session']) {
        if (scope !== 'session' || r.cockpit.view().editor?.kind !== 'northStar') await r.keys('\t');
        const { editor, footer } = r.cockpit.view();
        assert.equal(editor?.scope, scope, footer.join('\n'));
        const rows = footer.map(trim);
        if (!rows.includes(scoped)) problems.push(`${cols} ${scope}: row D is not ${JSON.stringify(scoped)}:\n${rows.join('\n')}`);
        if (rows.includes(plainHints)) problems.push(`${cols} ${scope}: row D names the delivery time`);
        if (scope !== 'session' && !rows[0].startsWith(t('ck.dir.none'))) problems.push(`${cols} ${scope}: row B does not lead with the direction now: ${rows[0]}`);
        problems.push(...checkMain(r, { tag: `${model} ${cols} ${scope}`, exact: exactOf(model, true), editing: true }));
      }
      assert.equal(wrapsOf(r.term), 0);
    } finally { await r.stop(); }
    assert.deepEqual(problems, []);
  });
}

/** Adds to the first session a call the human allowed at the tower and its end, and the request as the desk's journal keeps it. */
function allowedPush(root, home, [f]) {
  f.pending('Bash', { command: COMMAND });
  new State(home).appendLog('approvals', { id: 'ap-push', sessionId: f.id, tool: 'Bash', command: COMMAND, segment: COMMAND, rule: 'force-push', why: '', cwd: f.cwd, toolUseId: f.openedLast,
    requestedAt: f.clock + 1000, deadline: f.clock + 600_000, decision: 'allow', decidedAt: f.clock + 3000, decidedBy: 'page' });
  f.tick(5000).result({ text: ' + 4be1c07...9d20f6a release/2.4 -> release/2.4 (forced update)' }).end('원격의 release/2.4를 갱신했습니다.');
}

// A decision's row is cut at the window's edge, and a long command would take what came of it along: that stands under
// the row, indented and whole, over as many rows as the width asks, with the note of what it leaves out at the foot.
for (const [model, cols] of [['wt', 80], ['vscode', 60], ['wt', 40]]) {
  test(`${model} ${cols}: the decisions window puts how the call ended on its own row under the command, and nothing wraps`, async () => {
    const r = await rig({ model, cols, rows: 30, names: ['mobile-app'], seed: allowedPush });
    try {
      setLang('ko');
      await r.keys('h');
      await r.keys('d');
      const rows = r.draws.at(-1).rows.map((row) => trim(plain(row)));
      const at = rows.findIndex((row) => /^\d\d:\d\d 승인 요청 git push --force-with-/.test(row));
      assert.ok(at >= 0 && !rows[at].includes('허용함'), rows.join('\n'));
      const under = rows.slice(at + 1, rows.findIndex((row, k) => k > at && !row.startsWith('      ')));
      assert.equal(under.map((row) => row.trim()).join(' '), '허용함 · 호출이 끝남(오류 기록 없음)', rows.join('\n'));
      assert.equal(under.length, cols === 40 ? 2 : 1, under.join('\n'));
      const [note, keys] = rows.filter(Boolean).slice(-2);
      assert.ok(t('ov.fl.came').startsWith(note.replace(/…$/, '')) && note.startsWith('호출 전체가 어떻게 끝났는지입니다.'), note);
      assert.ok(keys.includes('d 돌아가기'), keys);
      assert.deepEqual(checkOverlay(r, { tag: `${model} ${cols}`, command: null }), []);
      assert.equal(wrapsOf(r.term), 0);
    } finally { await r.stop(); }
  });
}

// An account's stop is the one seen last: another session that met the same limit, its reset told half a minute later, is
// what the overview names then — and no new stop to the stream. The name is said only where there are two accounts.
for (const [model, cols] of [['wt', 120], ['vscode', 60]]) {
  test(`${model} ${cols}: with two accounts the stream's head names the stopped one once`, async () => {
    setLang('ko');
    const lifts = Date.now() + 96 * 60_000;
    const stopped = (cwd, ago, at) => fake({ start: Date.now() - ago * 60_000, cwd }).prompt('빌드해줘').rateLimited('five_hour', at);
    for (const accounts of [2, 1]) {
      const [first, later] = [stopped('/work/billing', 20, lifts), stopped('/work/support-desk', 10, lifts + 30_000)];
      const r = await rig({ model, cols, rows: 30, ...(accounts === 2 ? { work: [first] } : { seed: (root, home, list) => { list.push(first); } }) });
      try {
        writeTree(accounts === 2 ? r.second : r.root, [first, later]);
        await r.cockpit.tower.index.scan();
        await r.cockpit.refresh();
        await r.settle();
        assert.equal(r.cockpit.tower.index.overview().account.stopped.sessionId, later.id, 'the overview names the later one');
        const name = accounts === 2 ? 'claude-work: ' : '';
        const bands = r.printed.filter((line) => line.includes('사용 한도로 멈춤 · ') && !line.includes('│'));
        assert.equal(bands.length, 1, r.printed.join('\n'));
        assert.ok(bands[0].startsWith(`${name}사용 한도로 멈춤 · `), bands[0]);
        assert.equal(r.printed.filter((line) => line.includes('claude')).length, accounts === 2 ? 1 : 0, r.printed.join('\n'));
        assert.deepEqual(checkMain(r, { tag: `${model} ${cols}, ${accounts} account(s)`, exact: true }), []);
        assert.equal(wrapsOf(r.term), 0);
      } finally { await r.stop(); }
    }
  });
}
