import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createScreen, HELD_MAX } from '../../src/cli/tty/screen.js';
import { setLang } from '../../web/js/i18n.js';
import { decode, newDecoder } from '../../src/cli/tty/input.js';
import { cells } from '../../src/cli/term.js';
import { VT } from '../vt.js';

const ESC = '\u001b';
const RLO = String.fromCharCode(0x202e);

/**
 * A screen drawing into the test terminal. `replies`: the terminal's answers (cursor position, DECRPM) go back
 * to the screen through the real decoder, as the cockpit wires them.
 */
function rig({ cols = 80, rows = 24, reflowCursorLine = false, replies = false, asyncWrites = false, ...opts } = {}) {
  let decoder = newDecoder();
  let screen = null;
  let t = 1_000_000;
  const vt = new VT({ cols, rows, reflowCursorLine, onReply: (s) => {
    if (!replies) return;
    const r = decode(decoder, s, t);
    decoder = r.state;
    for (const reply of r.replies) setImmediate(() => screen.reply(reply));
  } });
  const out = new EventEmitter();
  const writes = [];
  Object.assign(out, {
    isTTY: true, columns: cols, rows,
    write(data, cb) {
      writes.push(String(data));
      vt.write(data);
      if (cb) { if (asyncWrites) setTimeout(cb, 15); else cb(); }
      return true;
    },
  });
  screen = createScreen({ out, now: () => t, color: false, sync: replies ? 'probe' : 'off', cursorRow: reflowCursorLine ? 'char' : 'keep', resizeDelayMs: 0, pollMs: 0, ...opts });
  const resize = async (c, r = vt.rows) => { vt.resize(c, r); out.columns = c; out.rows = r; out.emit('resize'); await screen.flush(); };
  return { vt, out, screen, writes, resize, advance: (ms) => { t += ms; } };
}

const text = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
/**
 * What is wrong with history against what was printed: every printed line once, in order (cut with "…" at the
 * width it was printed at), nothing else; with `repeats`, a run of lines printed again by a redraw is allowed.
 */
function historyProblems(history, printed, { repeats = false } = {}) {
  const is = (h, p) => { const head = h.replace(/…$/, ''); return head.length > 0 && p.startsWith(head); };
  const problems = [];
  let j = 0;
  for (let i = 0; i < history.length; i += 1) {
    if (j < printed.length && is(history[i], printed[j])) { j += 1; continue; }
    // a redraw prints the tail of the stream again: a run of lines already printed, in their order
    const from = repeats ? printed.slice(0, j).findIndex((p) => is(history[i], p)) : -1;
    if (from !== -1) { let m = 1; while (from + m < j && i + m < history.length && is(history[i + m], printed[from + m])) m += 1; i += m - 1; continue; }
    problems.push(`stale or out of order: ${JSON.stringify(history[i])}`);
  }
  if (j < printed.length) problems.push(`lost ${printed.length - j}, first ${JSON.stringify(printed[j])}`);
  return problems;
}

test('the model terminal itself: wraps at cols, wide characters move whole, reflow joins and cuts again', () => {
  const vt = new VT({ cols: 10, rows: 5 });
  vt.write('0123456789abc\r\n가나다라마바');
  assert.deepEqual(vt.screen().slice(0, 4), ['0123456789', 'abc', '가나다라마', '바']);
  assert.deepEqual(vt.logical(), ['0123456789abc', '가나다라마바']);
  vt.write('\r\n');
  vt.resize(5, 5);
  assert.deepEqual(vt.logical(), ['0123456789abc', '가나다라마바', '']);
  vt.resize(20, 5);
  assert.deepEqual(vt.rowsAll().filter((r) => r.text).map((r) => r.text), ['0123456789abc', '가나다라마바']);
  // DSR 6 is answered with the cursor's position
  const got = [];
  const v2 = new VT({ cols: 10, rows: 5, onReply: (s) => got.push(s) });
  v2.write('ab\r\ncd\u001b[6n');
  assert.deepEqual(got, ['\u001b[2;3R']);
});

test('a frame is one write: the new lines, the footer, the empty anchor row, then the caret', async () => {
  const { screen, writes, vt } = rig();
  screen.print([['', 'line one'], 'line two']);
  screen.footer([['⚑ 승인 1'], ['● 작업 중']]);
  screen.caret(4);
  await screen.flush();
  assert.equal(writes.length, 1, JSON.stringify(writes));
  assert.deepEqual(vt.screen().slice(0, 5), ['line one', 'line two', '⚑ 승인 1', '● 작업 중', '']);
  assert.deepEqual(vt.cursor, { x: 4, y: 3 });
  assert.equal(vt.modes.get(25), true, 'the cursor is shown where the caret is');
  screen.caret(null);
  await screen.flush();
  assert.equal(vt.modes.get(25), false, 'no caret: no cursor blinking in the footer');
  assert.deepEqual(vt.cursor, { x: 0, y: 4 }, 'without a caret the cursor rests on the empty row under the footer');
  screen.print(['line three']);
  await screen.flush();
  assert.deepEqual(vt.screen().slice(0, 6), ['line one', 'line two', 'line three', '⚑ 승인 1', '● 작업 중', '']);
});

test('footer heights 2→4→3→2 leave no footer row in history and lose no line', async () => {
  const { screen, vt } = rig({ rows: 12 });
  const printed = [];
  let n = 0;
  const say = (k) => { const lines = Array.from({ length: k }, () => `stream ${n += 1}`); printed.push(...lines); screen.print(lines); };
  const foot = (h, tag) => screen.footer(Array.from({ length: h }, (_, i) => [`FOOT ${tag} row ${i}`]));
  for (const [h, k] of [[2, 3], [4, 0], [4, 5], [3, 0], [3, 7], [2, 1], [2, 0], [4, 9], [3, 2], [2, 4]]) {
    say(k); foot(h, `h${h}`);
    await screen.flush();
  }
  const rows = vt.logical().filter((l) => l.trim());
  const history = rows.slice(0, -2);
  assert.deepEqual(history, printed, 'every line once, in order, nothing else');
  assert.deepEqual(rows.slice(-2), ['FOOT h2 row 0', 'FOOT h2 row 1']);
});

test('lines printed during an overlay come after it, in order; nothing of the stream is drawn on the alternate screen', async () => {
  const { screen, vt } = rig({ rows: 10 });
  screen.print(['before 1', 'before 2']);
  screen.footer([['footer A'], ['footer B']]);
  await screen.flush();
  screen.overlay.open();
  screen.overlay.draw([['bold', '에이전트'], '● explore 12분', '✓ check 8분']);
  await screen.flush();
  assert.equal(vt.alt, true);
  screen.print(['during 1']);
  screen.footer([['footer A2'], ['footer B2']]);
  await screen.flush();
  screen.print(['during 2']);
  await screen.flush();
  const alt = vt.screen().join('\n');
  assert.ok(alt.includes('에이전트') && alt.includes('✓ check 8분'));
  assert.ok(!alt.includes('during') && !alt.includes('before') && !alt.includes('footer'), alt);
  screen.overlay.close();
  await screen.flush();
  assert.equal(vt.alt, false);
  const rows = vt.logical().filter((l) => l.trim());
  assert.deepEqual(rows, ['before 1', 'before 2', 'during 1', 'during 2', 'footer A2', 'footer B2']);
});

test('an overlay left open does not hold lines without end: the oldest give way to a line that counts them', async () => {
  setLang('en');
  const { screen, vt } = rig({ rows: 10 });
  screen.footer(['f']);
  await screen.flush();
  screen.overlay.open();
  await screen.flush();
  for (let i = 0; i < HELD_MAX + 7; i += 1) screen.print([`held ${i}`]);
  screen.overlay.close();
  await screen.flush();
  const rows = vt.logical().filter((l) => l.trim());
  assert.equal(rows[0], '⋯ 7 line(s) that came while an overlay was open left out');
  assert.equal(rows[1], 'held 7');
  assert.equal(rows.at(-2), `held ${HELD_MAX + 6}`);
  setLang('ko');
});

// VS Code (xterm.js) rewraps every row but the cursor's ('keep'); conhost and VTE rewrap that one too and keep the
// cursor with its character ('char'). A terminal not known is asked where the cursor went ('ask'); where neither
// the rule nor the answer tells, the screen draws the window again, and lines may then show twice — never lost,
// never stale. The model terminal (test/vt.js) behaves as 'char' when it rewraps the cursor's row.
const TERMINALS = [
  { name: 'VS Code', reflowCursorLine: false, cursorRow: 'keep' },
  { name: 'a terminal that keeps the cursor with its character', reflowCursorLine: true, cursorRow: 'char' },
  { name: 'a terminal not known', reflowCursorLine: true, cursorRow: 'ask' },
];
for (const { name, reflowCursorLine, cursorRow } of TERMINALS) {
  for (const replies of [false, true]) {
    test(`a resize leaves no stale footer row and loses no line (${name}, cursor reports ${replies ? 'on' : 'off'})`, async () => {
      const { screen, vt, resize } = rig({ cols: 120, rows: 20, reflowCursorLine, replies, cursorRow });
      const printed = [];
      const wide = (i) => `${i} ▸ 게이트웨이 호출부를 어댑터로 분리합니다 — 긴 의도 문장이 화면 폭을 넘어서 잘려야 하는 경우를 시험합니다 ${'·'.repeat(i % 20)}`;
      const foot = (tag) => [[`⚑ 승인 1  ${tag} · mobile-app · 강제 푸시 · git push --force-with-lease origin release/2.4   v 보기 · 1:48 남음`],
        // the editor's row, its caret inside the text as an editor's always is
        [`▶1 shop-api ● 작업 중 7분 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit ledger.ts 4초 · 실패 중 · ctx 41% · ${tag}`], [`${tag} 지시 [지금]> ${'반올림은 원 단위 버림으로 해 '.repeat(6)}`]];
      for (let i = 0; i < 30; i += 1) { printed.push(wide(i)); screen.print([wide(i)]); }
      screen.footer(foot('a'));
      screen.caret(30);
      await screen.flush();
      for (const [c, r, caret] of [[60, 20, 30], [100, 24, 90], [45, 18, 40], [80, 20, 70], [40, 20, 10], [120, 30, 5]]) {
        await resize(c, r);
        printed.push(`after ${c}`);
        screen.print([`after ${c}`]);
        screen.footer(foot(`${c}`));
        const at = Math.min(caret, c - 2);
        screen.caret(at);
        await screen.flush();
        const rows = vt.logical().filter((l) => l.trim());
        // every printed line once, in order (a line printed at a width may have been cut there)
        const history = rows.slice(0, -3);
        assert.deepEqual(historyProblems(history, printed, { repeats: cursorRow === 'ask' }), [], `${c}×${r}:\n${history.slice(-8).join('\n')}`);
        if (cursorRow !== 'ask') assert.equal(history.length, printed.length, 'no line twice where the terminal is known');
        // the footer is the last three rows, each at the current width
        const footer = rows.slice(-3);
        for (const [k, f] of footer.entries()) assert.ok(text(foot(`${c}`)[k]).startsWith(f.replace(/…$/, '')), `${c}: footer row ${k} ${JSON.stringify(f)}`);
        // the caret is on the last footer row, where it was asked to be
        assert.equal(vt.cursor.x, at);
        assert.equal(vt.screen()[vt.cursor.y].replace(/…$/, ''), footer[2].replace(/…$/, ''));
      }
    });
  }
}

test('no row ever reaches the last column, for random Korean, emoji and ASCII text at 40–200 columns', async () => {
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const alphabet = ['가', '나', '한', '글', 'a', 'b', ' ', '·', '⚠️', '✅', '🚀', '〈', '︐', '한', '👨‍👩‍👧', 'x', '1', '—', '\t', '\u001b'];
  const randomText = (n) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
  for (const cols of [40, 41, 57, 80, 119, 120, 200]) {
    const writes = [];
    const out = Object.assign(new EventEmitter(), { isTTY: true, columns: cols, rows: 30, write(d, cb) { writes.push(String(d)); cb?.(); return true; } });
    const screen = createScreen({ out, now: () => 0, color: true, sync: 'off', resizeDelayMs: 0, pollMs: 0 });
    for (let i = 0; i < 40; i += 1) screen.print([[i % 2 ? 'bold' : 'dim', randomText(10 + Math.floor(rand() * 300))]]);
    screen.footer([[['yellow', randomText(400)]], [randomText(200)], [['cyan', randomText(90)]]]);
    await screen.flush();
    await screen.stop();
    const plain = writes.join('').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '');
    for (const row of plain.split(/\r\n|\r|\n/)) assert.ok(cells(row) <= cols - 1, `${cols}: ${cells(row)} cells: ${JSON.stringify(row)}`);
    assert.ok(!plain.includes(ESC));
  }
});

test('title and taskbar never carry an ESC or BEL from what they are given; the taskbar only under Windows Terminal', async () => {
  const { screen, vt, writes } = rig({ wt: true });
  screen.title([['', `⚑2 ${ESC}]0;pwned\u0007 ◆1`], ' · centaur', `${ESC}[2J${RLO}`]);
  screen.taskbar('warning');
  await screen.flush();
  const osc0 = vt.oscs.filter((o) => o.ps === '0');
  assert.equal(osc0.length, 1);
  assert.equal(osc0[0].pt, '⚑2 ]0;pwned ◆1 · centaur[2J');
  assert.ok(vt.oscs.some((o) => o.ps === '9' && o.pt === '4;4;100'));
  assert.equal(vt.titleStack, 1, 'the old title is pushed before the first one');
  // the same title again writes nothing
  const before = writes.length;
  screen.title([['', `⚑2 ${ESC}]0;pwned\u0007 ◆1`], ' · centaur', `${ESC}[2J${RLO}`]);
  screen.taskbar('warning');
  await screen.flush();
  assert.equal(writes.length, before);
  // without WT_SESSION: no taskbar sequence at all
  const plain = rig({ wt: false });
  plain.screen.taskbar('indeterminate');
  await plain.screen.flush();
  await plain.screen.stop();
  assert.ok(!plain.writes.join('').includes(']9;4'), JSON.stringify(plain.writes));
});

test('two bells within 5 s ring once', async () => {
  const { screen, vt, advance } = rig();
  screen.bell();
  await screen.flush();
  advance(4_000);
  screen.bell();
  await screen.flush();
  assert.equal(vt.bells, 1);
  advance(1_500);
  screen.bell();
  await screen.flush();
  assert.equal(vt.bells, 2);
});

test('copy() writes OSC 52 with base64 only', async () => {
  const { screen, vt } = rig();
  const t = `claude --resume 1234 ${ESC}]0;x\u0007 한글`;
  assert.equal(screen.copy(t), true);
  await screen.flush();
  const osc = vt.oscs.find((o) => o.ps === '52');
  assert.match(osc.pt, /^c;[A-Za-z0-9+/=]+$/);
  assert.equal(Buffer.from(osc.pt.slice(2), 'base64').toString('utf8'), t);
  assert.equal(screen.copy('x'.repeat(200_000)), false, 'too long for a terminal to take');
});

test('stop() erases the footer, restores every mode it set and resolves only after the write', async () => {
  const inp = { isTTY: true, raw: [], setRawMode(on) { this.raw.push(on); } };
  const { screen, vt, writes } = rig({ wt: true, asyncWrites: true, inp, rows: 10 });
  screen.print(['kept 1', 'kept 2']);
  screen.footer([['footer 1'], ['footer 2']]);
  screen.caret(3);
  screen.title(['⚑1']);
  screen.taskbar('warning');
  await screen.flush();
  screen.overlay.open();
  screen.overlay.draw(['overlay']);
  await screen.flush();
  let resolved = false;
  const done = screen.stop().then(() => { resolved = true; });
  await new Promise((r) => { setImmediate(r); });
  assert.equal(resolved, false, 'the restore is still being written');
  await done;
  const last = writes.at(-1);
  for (const seq of ['[?1049l', '[?2004l', '[?1004l', '[?25h', '[0m', ']9;4;0;0', '[23;0t']) assert.ok(last.includes(`${ESC}${seq}`), `${seq} in ${JSON.stringify(last)}`);
  assert.deepEqual(inp.raw, [false]);
  assert.equal(vt.alt, false);
  assert.deepEqual(vt.logical().filter((l) => l.trim()), ['kept 1', 'kept 2'], 'the footer is gone, the stream stays');
  assert.deepEqual(vt.cursor, { x: 0, y: 2 }, 'the shell prompt comes right after the stream');
});

test('synchronized output: frames wrapped in ?2026 when the terminal says it knows it', async () => {
  const { screen, writes } = rig({ replies: true });
  await new Promise((r) => { setImmediate(r); });
  screen.print(['a']);
  await screen.flush();
  assert.ok(writes.some((w) => w.includes(`${ESC}[?2026$p`)), 'asked');
  const frame = writes.at(-1);
  assert.ok(frame.startsWith(`${ESC}[?2026h`) && frame.endsWith(`${ESC}[?2026l`), JSON.stringify(frame));
  const off = rig({ sync: 'off' });
  off.screen.print(['a']);
  await off.screen.flush();
  assert.ok(!off.writes.join('').includes('2026'));
});

test('repaint() draws the screen again from what was printed, the footer below it', async () => {
  const { screen, vt } = rig({ rows: 8 });
  for (let i = 0; i < 20; i += 1) screen.print([`line ${i}`]);
  screen.footer([['footer']]);
  await screen.flush();
  vt.write('garbage from somewhere else');
  screen.repaint();
  await screen.flush();
  assert.deepEqual(vt.screen(), ['line 14', 'line 15', 'line 16', 'line 17', 'line 18', 'line 19', 'footer', '']);
});

test('without a terminal (a pipe, a file) the lines are printed plainly and the footer once at stop', async () => {
  const writes = [];
  const out = { isTTY: false, write(d, cb) { writes.push(String(d)); cb?.(); return true; } };
  const screen = createScreen({ out, now: () => 0, color: false, sync: 'on', pollMs: 0 });
  screen.print(['one', [['bold', 'two']]]);
  screen.footer([['footer']]);
  screen.title(['x']); screen.bell(); screen.taskbar('warning');
  assert.equal(screen.copy('x'), false);
  await screen.flush();
  await screen.stop();
  assert.equal(writes.join(''), 'one\ntwo\nfooter\n');
});

test('link() gives a piece the screen prints as an OSC 8 link, alone on a line or among its pieces', async () => {
  const { screen, writes, vt } = rig({ links: true });
  screen.print([screen.link('a.md', 'file:///w/a b.md'), [['', 'see '], screen.link('b.md', 'file:///w/b.md', 'cyan')]]);
  await screen.flush();
  const out = writes.join('');
  assert.ok(out.includes(`${ESC}]8;;file:///w/a%20b.md${ESC}\\a.md${ESC}]8;;${ESC}\\`), JSON.stringify(out));
  assert.ok(out.includes(`see ${ESC}]8;;file:///w/b.md${ESC}\\b.md${ESC}]8;;${ESC}\\`), JSON.stringify(out));
  assert.ok(!out.includes('⟨U+001B⟩'), 'never escaped as text');
  assert.ok(vt.screen().includes('a.md') && vt.screen().includes('see b.md'), JSON.stringify(vt.screen()));
  // links off: the text alone
  const off = rig({ links: false });
  off.screen.print([off.screen.link('a.md', 'file:///w/a b.md')]);
  await off.screen.flush();
  assert.ok(!off.writes.join('').includes(`${ESC}]8`) && off.vt.screen().includes('a.md'));
});

test('the footer is never taller than footerMax nor than the window allows', async () => {
  const { screen, vt } = rig({ rows: 4, footerMax: 4 });
  screen.footer(['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
  await screen.flush();
  assert.deepEqual(vt.screen().filter(Boolean), ['r0', 'r1'], 'the anchor and one line of the stream keep their rows');
  const { screen: s2, vt: v2 } = rig({ rows: 24, footerMax: 2 });
  s2.footer(['a', 'b', 'c']);
  await s2.flush();
  assert.deepEqual(v2.screen().filter(Boolean), ['a', 'b']);
});

test('size() and on("resize") follow the terminal', async () => {
  const { screen, resize } = rig({ cols: 100, rows: 30 });
  assert.deepEqual(screen.size(), { cols: 100, rows: 30 });
  const seen = [];
  screen.on('resize', (s) => seen.push(s));
  await resize(70, 20);
  assert.deepEqual(seen, [{ cols: 70, rows: 20 }]);
});
