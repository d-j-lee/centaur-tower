// The cockpit's stop (D85: X, the page's key) as a terminal draws it — the real runCockpit hosting a real tower over fabricated
// sessions, written into xterm.js headless with the width rules of VS Code and Windows Terminal, at 120, 80 and 60
// columns and through a resize:
//   · X on a session whose turn runs: the confirm line names the session and where the stop reaches it, cut to the
//     width, and stays the footer's row C exactly as the cockpit composed it; its code appears after the pause;
//   · X where no stop can reach (a question answered in the terminal): row C says why, and no confirm line opens;
//   · a stop that stands for the focused session: row C says it after the live line, kept where the row has room;
//   · a stop not reaching the session, at 80 columns in both languages: row C keeps what to do (Esc in its terminal)
//     beside the session's name and state.
// The tower's rows carry the stop in the shape design-truth §4.5 gives them, laid over the index's own overview (the
// stop routes are the server wave's). Nothing is ever sent: the code is not typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { CONFIRM_QUIET_MS } from '../../src/core/keymap.js';
import { fake, tmpDir } from '../helpers.js';
import { t, setLang } from '../../web/js/i18n.js';
import { FakeTTY, MODELS, linesOf, rowsOf, wrapsOf } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const trim = (s) => String(s).replace(/\s+$/, '');
const ENV = { vscode: { TERM_PROGRAM: 'vscode' }, wt: { WT_SESSION: '1' }, 'vscode-reflow': {} };
const NAMES = ['결제-서비스-환불-경로', 'mobile-app'];

/** Fabricated sessions started minutes ago, Korean and emoji in what they said. */
function sessions() {
  return NAMES.map((name, i) => {
    const f = fake({ start: Date.now() - (30 - i * 5) * 60_000, cwd: `/work/${name}` });
    f.prompt(`${name}: 부분 환불 API를 추가하고 테스트를 돌려줘 ⚠️`);
    f.say(`환불 경로를 붙입니다 ✔️ 🇰🇷 ${name}의 refund.ts부터 봅니다.`);
    f.tool('Bash', { command: 'npm test -- --runInBand' }, { text: 'Tests: 40 passed' });
    return f;
  });
}

/** A hosting cockpit in a headless terminal of a model, on a clock the test moves. */
async function rig({ model, cols, rows = 30, lang = 'ko' }) {
  const root = tmpDir('ck-stop-');
  const list = sessions();
  writeTree(root, list);
  const home = tmpDir('ck-stop-home-');
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const tty = new FakeTTY({ cols, rows, model, onReply: (s) => { setImmediate(() => inp.emit('data', s)); } });
  const clock = { t: Date.now() };
  const cockpit = await runCockpit({ root: [root], home, port: 0, out: tty, inp, now: () => clock.t, tickMs: 0, lang, color: true, env: ENV[model],
    screen: (o) => createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 }) });
  const settle = async () => { await cockpit.settle(); await tty.settled(); await sleep(5); await cockpit.settle(); await tty.settled(); };
  await settle();
  const index = cockpit.tower.index;
  const own = index.overview.bind(index);
  return {
    tty, term: tty.term, cockpit, list, settle,
    /** The focused session's row as a case gives it: its status, its hook, the stop that stands. */
    async row(over) {
      const sid = cockpit.view().focus;
      index.overview = () => { const o = own(); return { ...o, sessions: o.sessions.map((r) => (r.id === sid ? { ...r, ...over } : r)) }; };
      await cockpit.refresh();
      await settle();
    },
    async keys(s, ms = 2000) { clock.t += ms; inp.emit('data', s); await settle(); },
    async later(ms) { clock.t += ms; cockpit.redraw(); await settle(); },
    async resize(c, r) { await tty.resize(c, r); await settle(); },
    async stop() { await cockpit.stop(); await tty.settled(); tty.dispose(); },
  };
}

/**
 * The last rows of the normal screen are exactly the footer the cockpit composed; no row fills the last column; and, at
 * the width it was all printed at (`wraps`), nothing wraps — after a resize the terminal rewraps what came before.
 */
function footerProblems(r, tag, { wraps = true } = {}) {
  const problems = [];
  const { term, cockpit } = r;
  if (term.buffer.active.type !== 'normal') return [`${tag}: the alternate screen is on`];
  const footer = cockpit.view().footer.map(trim);
  const shown = linesOf(term).slice(-footer.length);
  footer.forEach((f, k) => { if (shown[k] !== f) problems.push(`${tag}: footer row ${k} is ${JSON.stringify(shown[k])}, not ${JSON.stringify(f)}`); });
  const b = term.buffer.active;
  for (let y = 0; y < term.rows; y += 1) {
    // A line printed at a wider window that the terminal rewrapped — the row its next row continues, and that row — is the
    // terminal's reflow, not a row drawn.
    const line = b.getLine(b.viewportY + y);
    if (b.getLine(b.viewportY + y + 1)?.isWrapped || line?.isWrapped) continue;
    if (line && (line.getCell(term.cols - 1)?.getChars() ?? '') !== '') problems.push(`${tag}: row ${y} fills the last column: ${line.translateToString(true)}`);
  }
  if (wraps && wrapsOf(term) !== 0) problems.push(`${tag}: ${rowsOf(term).filter((x) => x.wrapped).map((x) => x.text).join('\n')}`);
  return problems;
}

const STATUS = (state, reason) => ({ state, reason, basis: 'observed', since: Date.now() - 30_000 });
/** Row C: the row before the key hints where the window has them (from 28 rows), else the last. */
const rowC = (r) => { const f = r.cockpit.view().footer; return trim(f.length >= 3 && r.term.rows >= 28 ? f.at(-2) : f.at(-1)); };

for (const model of Object.keys(MODELS)) {
  for (const [cols, next] of [[120, 80], [80, 60], [60, 120]]) {
    test(`${model} ${cols}: X on a running turn — the confirm line names where the stop reaches, the code after the pause; then ${next} columns, the footer exact`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        await r.row({ hooked: true, status: STATUS('working', 'busy'), stop: null });
        await r.keys('X');
        assert.equal(r.cockpit.view().confirm?.id, 'session.stop');
        assert.equal(r.cockpit.view().confirm.ready, false, 'the code waits for the pause');
        const label = r.cockpit.view().fleet.find((e) => e.id === r.cockpit.view().focus).label;
        assert.ok(rowC(r).includes(label.slice(0, 4)) || cols < 80, `row C names the session: ${rowC(r)}`);
        problems.push(...footerProblems(r, `${cols} waiting`));
        await r.later(CONFIRM_QUIET_MS + 100);
        assert.equal(r.cockpit.view().confirm.ready, true);
        const code = r.cockpit.view().confirm.code;
        assert.ok(rowC(r).includes(code), `the code is never cut: ${rowC(r)}`);
        if (cols >= 120) assert.ok(rowC(r).includes(t('stop.where.working').slice(0, 10)), `where the stop reaches: ${rowC(r)}`);
        problems.push(...footerProblems(r, `${cols} code`));
        await r.resize(next, 30);
        problems.push(...footerProblems(r, `${cols}→${next} code`, { wraps: false }));
        assert.ok(rowC(r).includes(code), `the code after the resize: ${rowC(r)}`);
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });

    test(`${model} ${cols}: X on a question answered in the terminal says why and opens nothing; a stop that stands is said in row C — the footer exact`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        await r.row({ hooked: true, status: STATUS('needs_you', 'question'), stop: null });
        await r.keys('X');
        assert.equal(r.cockpit.view().confirm, null, 'no confirm line');
        assert.ok(rowC(r).startsWith(t('stop.where.answer').slice(0, Math.min(10, cols - 2))), `why: ${rowC(r)}`);
        problems.push(...footerProblems(r, `${cols} refused`));
        await r.row({ hooked: true, status: STATUS('working', 'busy'), stop: 'armed' });
        await r.later(10_000);              // the hint has gone: row C is the live line again
        const said = t('stop.armed');
        if (cols >= 80) assert.ok(rowC(r).includes(said.slice(0, 8)), `the stop that stands: ${rowC(r)}`);
        problems.push(...footerProblems(r, `${cols} armed`));
        await r.resize(next, 30);
        problems.push(...footerProblems(r, `${cols}→${next} armed`, { wraps: false }));
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });
  }
}

for (const model of Object.keys(MODELS)) {
  for (const lang of ['ko', 'en']) {
    test(`${model} 80 ${lang}: a stop not reaching the session — row C keeps what to do, Esc in its terminal, beside the session's name and state; the footer exact`, async () => {
      setLang(lang);
      const r = await rig({ model, cols: 80, rows: 30, lang });
      const problems = [];
      try {
        const label = r.cockpit.view().fleet.find((e) => e.id === r.cockpit.view().focus).label;
        for (const stop of ['armed', 'applied']) {
          await r.row({ hooked: true, status: STATUS('working', 'busy'), stop, stopNote: 'unreached' });
          await r.later(10_000);
          const c = rowC(r);
          assert.ok(c.includes(t('stop.unreached.row')) && c.includes('Esc'), `${stop}, the alarm whole: ${c}`);
          const states = [t('state.working'), t('state.idle'), t('state.your_turn'), t('state.needs_you')];
          assert.ok(c.includes(label.slice(0, 2)) && states.some((w) => c.includes(w)), `${stop}, the name and state: ${c}`);
          problems.push(...footerProblems(r, `${lang} ${stop} unreached`));
        }
      } finally { await r.stop(); setLang('ko'); }
      assert.deepEqual(problems, []);
    });
  }
}
