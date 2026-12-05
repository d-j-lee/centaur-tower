#!/usr/bin/env node
// The Windows measurement kit: what this terminal does that no CI runner can show. Run it in the terminal the
// cockpit will run in (Windows Terminal, VS Code's terminal), answer the prompts, and paste back the one JSON
// document it prints. It reads keys in raw mode, asks the terminal a few questions (cursor position, DECRQM) and
// writes a few sequences (taskbar progress, a link) whose effect only a person can see.
//
//   node test/measure/windows-kit.mjs            (CENTAUR_LANG=en for English prompts)
//
// What the answers decide: the cockpit's review chord (does VS Code keep Ctrl+S for itself?), the 2-beolsik map
// for lone jamo, whether bracketed paste and focus reports arrive (Node 20 vs 22 on Windows), the width this
// terminal gives an emoji with VS16, synchronized output, the taskbar default under WT_SESSION, OSC 8 links, and
// what the terminal does to the cursor's own row when the window gets narrower (tty/screen.js's cursorRow).
// It records no file name, user name or path: only the terminal's own names and what it sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startInput } from '../../src/cli/tty/input.js';
import { link, paint } from '../../src/cli/term.js';
import { t, setLang } from '../../web/js/i18n.js';

setLang(process.env.CENTAUR_LANG ?? 'ko');
const ESC = '\u001b';
// How long a step waits for the human; the prompts say these same numbers.
const KEY_WAIT_MS = 15_000;
const FOCUS_WAIT_MS = 12_000;
const out = process.stdout;
const inp = process.stdin;
if (!inp.isTTY || !out.isTTY) {
  console.error(t('tty.kit.notty'));
  process.exitCode = 2;
} else {
  await main();
}

async function main() {
  const report = {
    kit: 'centaur.windows-kit/1',
    at: new Date().toISOString(),
    platform: process.platform, release: os.release(), arch: process.arch, node: process.version,
    // Node ≥ 22.17 puts a Windows console in RAW_VT (VT input, bracketed paste); Node 20 in libuv's RAW.
    rawMode: process.platform !== 'win32' ? 'posix' : nodeAtLeast(22, 17) ? 'RAW_VT (derived from the Node version)' : 'RAW (derived from the Node version)',
    terminal: { WT_SESSION: !!process.env.WT_SESSION, TERM_PROGRAM: process.env.TERM_PROGRAM ?? null, TERM_PROGRAM_VERSION: process.env.TERM_PROGRAM_VERSION ?? null, TERM: process.env.TERM ?? null, COLORTERM: process.env.COLORTERM ?? null },
    size: { cols: out.columns, rows: out.rows },
    widths: {}, modes: {}, keys: {}, seen: {},
  };
  let chunks = [];
  let waiter = null;
  // The bytes as they came, beside the keys the cockpit's own decoder makes of them.
  const onData = (buf) => { chunks.push({ at: Date.now(), hex: Buffer.from(buf).toString('hex') }); };
  inp.on('data', onData);
  const input = startInput({
    inp, out,
    onKey: (k) => waiter?.({ keys: [k], replies: [] }),
    onReply: (r) => waiter?.({ keys: [], replies: [r] }),
    onFocus: (focused) => waiter?.({ keys: [], replies: [{ kind: 'focus', focused }] }),
  });
  const write = (s) => new Promise((resolve) => { out.write(s, () => resolve()); });
  let ctrlC = 0;
  /** Waits for what the terminal sends until `done(collected)` says enough, or `ms` pass; returns it all. */
  const collect = (ms, done = () => false) => new Promise((resolve) => {
    chunks = [];
    const got = { keys: [], replies: [] };
    const finish = () => { waiter = null; clearTimeout(timer); resolve({ ...got, bytes: chunks.map((c) => c.hex).join(' ') }); };
    const timer = setTimeout(finish, ms);
    waiter = (r) => {
      got.keys.push(...r.keys); got.replies.push(...r.replies);
      for (const k of r.keys) if (k.name === 'c' && k.ctrl) { ctrlC += 1; if (ctrlC >= 2) { restore().then(() => process.exit(130)); } }
      if (done(got)) finish();
    };
  });
  const keyView = (k) => ({ name: k.name, text: k.text, ctrl: k.ctrl, meta: k.meta, shift: k.shift, burst: k.burst, paste: k.paste, escape: k.escape, hangul: k.hangul, latin: k.latin });
  const restore = () => write(`${ESC}[0m${ESC}[?25h`).then(() => input.stop());
  const say = (s) => write(`${s}\r\n`);
  /** Asks the terminal where the cursor is. */
  const cursor = async () => {
    await write(`${ESC}[6n`);
    const r = await collect(1500, (g) => g.replies.some((x) => x.kind === 'cpr'));
    return r.replies.find((x) => x.kind === 'cpr') ?? null;
  };

  await say(`== ${t('tty.kit.title')} ==`);
  await say(t('tty.kit.intro'));
  await say('');

  // 1. Widths, by drawing a glyph at the start of a row and asking where the cursor went.
  for (const [name, glyph] of [['vs16 ⚠️', '⚠️'], ['ambiguous ●', '●'], ['middle dot ·', '·'], ['hangul 한', '한'], ['zwsp', '​'], ['zwj family', '👨‍👩‍👧'], ['angle 〈', '〈']]) {
    await write(`\r${glyph}`);
    const at = await cursor();
    report.widths[name] = at ? at.col - 1 : null;
    await write(`\r${ESC}[2K`);
  }
  // 2. Modes the terminal says it knows.
  for (const mode of [2026, 2027, 2004, 1004]) {
    await write(`${ESC}[?${mode}$p`);
    const r = await collect(1000, (g) => g.replies.some((x) => x.kind === 'decrpm'));
    report.modes[mode] = r.replies.find((x) => x.kind === 'decrpm')?.value ?? null;
  }

  // 3. Keys, one at a time.
  const KEYS = [['ctrl+s', 'Ctrl+S'], ['ctrl+d', 'Ctrl+D'], ['ctrl+j', 'Ctrl+J'], ['enter', 'Enter'], ['a', 'a'], ['shift+tab', 'Shift+Tab'], ['alt+enter', 'Alt+Enter'], ['backspace', 'Backspace'], ['up', '↑'], ['escape', 'Esc']];
  for (const [id, label] of KEYS) {
    await say(`▶ ${t('tty.kit.press', { what: label })}`);
    const r = await collect(KEY_WAIT_MS, (g) => g.keys.length > 0);
    await new Promise((resolve) => { setTimeout(resolve, 150); });   // the rest of a sequence
    report.keys[id] = r.keys.length ? { bytes: r.bytes, keys: r.keys.map(keyView) } : { bytes: null, note: `nothing arrived within ${KEY_WAIT_MS / 1000} s` };
    if (!r.keys.length) await say(`  ${t('tty.kit.skip', { s: KEY_WAIT_MS / 1000 })}`);
  }
  await say(`▶ ${t('tty.kit.hangul')}`);
  {
    const r = await collect(20_000, (g) => g.keys.some((k) => k.hangul));
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    report.keys.hangul = { bytes: r.bytes, keys: r.keys.map(keyView) };
  }

  // 4. A paste of two lines.
  await say(`▶ ${t('tty.kit.paste')}`);
  await say('    centaur 붙여넣기 시험 1');
  await say('    centaur 붙여넣기 시험 2');
  {
    const r = await collect(30_000, (g) => g.keys.some((k) => k.paste && /2/.test(k.text)) || g.keys.filter((k) => k.burst).length > 20);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    report.seen.paste = { bytes: r.bytes.slice(0, 2000), bracketed: /1b5b3230307e/.test(r.bytes.replace(/ /g, '')), keys: r.keys.length, pasteKeys: r.keys.filter((k) => k.paste).length, burstKeys: r.keys.filter((k) => k.burst).length };
  }

  // 5. Focus away and back.
  await say(`▶ ${t('tty.kit.focus', { s: FOCUS_WAIT_MS / 1000 })}`);
  {
    const r = await collect(FOCUS_WAIT_MS, (g) => g.replies.filter((x) => x.kind === 'focus').length >= 2);
    report.seen.focus = r.replies.filter((x) => x.kind === 'focus').map((x) => (x.focused ? 'in' : 'out'));
  }

  // 6. The taskbar (Windows Terminal only) and an OSC 8 link.
  // y or n, also typed in 한글 mode (ㅛ, ㅜ sit on y and n)
  const yn = (k) => (/^[yn]$/i.test(k.text) ? k.text.toLowerCase() : ['y', 'n'].includes(k.latin) ? k.latin : null);
  const yesNo = async (question) => {
    await say(`▶ ${t('tty.kit.ask', { q: question })}`);
    const r = await collect(30_000, (g) => g.keys.some((k) => yn(k)));
    const k = r.keys.find((x) => yn(x));
    return k ? yn(k) === 'y' : null;
  };
  if (process.env.WT_SESSION) {
    await write(`${ESC}]9;4;3;0\u0007`);
    report.seen.taskbarSpins = await yesNo(t('tty.kit.taskbar'));
    await write(`${ESC}]9;4;0;0\u0007`);
  } else report.seen.taskbarSpins = 'not Windows Terminal: not asked';
  await say(`    ${paint([link('Centaur 링크', 'https://example.com/centaur-kit')], { links: true })}`);
  report.seen.osc8 = await yesNo(t('tty.kit.link'));

  // 7. A narrower window: what happens to the row the cursor is on. On a cleared screen: a row of A, then a
  //    row of B with the cursor near its end; after the window narrows, where the terminal says the cursor is
  //    tells 'keep' (row as it was), 'char' (cursor with its character) or 'last' (cursor on the row's last row).
  await write(`${ESC}[2J${ESC}[H`);
  const before = { cols: out.columns, rows: out.rows };
  const width = before.cols - 2;
  const caret = Math.max(0, width - 1);
  await write(`${'A'.repeat(width)}\r\n${'B'.repeat(width)}\r\n\r\n▶ ${t('tty.kit.resize')}${ESC}[2;${caret + 1}H`);
  const at0 = await cursor();
  await collect(120_000, (g) => g.keys.some((k) => k.name === 'return'));
  out._refreshSize?.();
  const after = { cols: out.columns, rows: out.rows };
  const at1 = await cursor();
  const W = after.cols;
  const rowsA = Math.ceil(width / W);
  const rowsB = Math.ceil(width / W);
  let rule = null;
  if (at0 && at1 && W < width) {
    const dRow = at1.row - at0.row - (rowsA - 1);   // what the cursor moved within its own row
    const x = at1.col - 1;
    if (dRow === 0 && x === Math.min(caret, W - 1)) rule = 'keep';
    else if (dRow === Math.floor(caret / W) && x === caret % W) rule = 'char';
    else if (dRow === rowsB - 1 && x === Math.min(caret, W - 1)) rule = 'last';
    else rule = `other (moved ${dRow} row(s), column ${x})`;
  } else if (W >= width) rule = 'not measured: the window did not get narrower';
  report.seen.resize = { before, after, cursorBefore: at0, cursorAfter: at1, cursorRow: rule };
  await write(`${ESC}[2J${ESC}[H`);

  await restore();
  inp.off('data', onData);
  const json = JSON.stringify(report, null, 2);
  const file = path.join(os.tmpdir(), `centaur-windows-kit-${Date.now()}.json`);
  try { fs.writeFileSync(file, `${json}\n`); } catch { /* the printed copy is the one that matters */ }
  console.log(t('tty.kit.done'));
  console.log(json);
  console.log(t('tty.kit.saved', { file }));
}

function nodeAtLeast(major, minor) {
  const [a, b] = process.versions.node.split('.').map(Number);
  return a > major || (a === major && b >= minor);
}
