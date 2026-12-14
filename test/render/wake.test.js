// The cockpit's resting sessions (D93 waking, D89 opening a terminal) as a terminal draws them — the real runCockpit
// hosting a real tower over fabricated sessions, written into xterm.js headless with the width rules of VS Code and
// Windows Terminal, at 120, 80 and 60 columns and through a resize:
//   · the editor (i) on a session the tower says can be woken: row B says it, with the minutes left — the composer's
//     sentence (D46) —, and the review chord's confirm line says the send wakes the session, its code after the pause;
//   · the editor on a session that cannot be woken: row B says where the directive goes, then why, whole where it has
//     room (a terminal has no hover); with waking off (the default) the same order, and nothing about waking for a
//     session whose Claude Code is too old or not known;
//   · t on a session whose terminal is open: row C says why it opens nothing, and no confirm line opens; t on a closed one,
//     where the tower lets a link stand: the confirm line, then the link handed to the launcher — or, where the tower
//     does not, why, by the same predicate (web/js/deeplink.js launchWhy, lesson 7).
// The rows carry the wake as src/core/wake.js wakeState makes it and the health its launch (I2, I4: the shapes the wake
// server gives, laid over what the cockpit reads — its rows and its port's health — so the cases hold whatever the tower
// itself would say, its link handler on this computer included). Nothing is ever sent: no directive's code is typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { openRefusal } from '../../src/cli/cockpit/commands.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { CONFIRM_QUIET_MS } from '../../src/core/keymap.js';
import { wakeState } from '../../src/core/wake.js';
import { reopenLink } from '../../web/js/deeplink.js';
import { fake, tmpDir } from '../helpers.js';
import { t, setLang } from '../../web/js/i18n.js';
import { FakeTTY, MODELS, linesOf, rowsOf, wrapsOf } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const trim = (s) => String(s).replace(/\s+$/, '');
const ENV = { vscode: { TERM_PROGRAM: 'vscode' }, wt: { WT_SESSION: '1' }, 'vscode-reflow': {} };
const NAMES = ['문서-사이트-사이드바', 'mobile-app'];
const LAUNCH = { local: true, platform: process.platform, handler: 'registered', off: false };

function sessions() {
  return NAMES.map((name, i) => {
    const f = fake({ start: Date.now() - (30 - i * 5) * 60_000, cwd: `/work/${name}` });
    f.prompt(`${name}: 사이드바 링크를 고쳐줘 ⚠️`);
    f.end(`${name}의 사이드바를 고쳤습니다 ✔️`);
    return f;
  });
}

/** A hosting cockpit in a headless terminal of a model, on a clock the test moves; links it opens are kept, never opened. */
async function rig({ model, cols, rows = 30, lang = 'ko' }) {
  const root = tmpDir('ck-wake-');
  const list = sessions();
  writeTree(root, list);
  const home = tmpDir('ck-wake-home-');
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const tty = new FakeTTY({ cols, rows, model, onReply: (s) => { setImmediate(() => inp.emit('data', s)); } });
  const clock = { t: Date.now() };
  const opened = [];
  const cockpit = await runCockpit({ root: [root], home, port: 0, out: tty, inp, now: () => clock.t, tickMs: 0, lang, color: true, env: ENV[model],
    open: (url) => { opened.push(url); return true; }, screen: (o) => createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 }) });
  const settle = async () => { await cockpit.settle(); await tty.settled(); await sleep(5); await cockpit.settle(); await tty.settled(); };
  await settle();
  const index = cockpit.tower.index;
  const own = index.overview.bind(index);
  // The health's launch (I4) as a case gives it, over the health the cockpit reads through its port — read again once
  // the cockpit's next look is due to ask for the health (every 10 s of its clock).
  const fx = { launch: LAUNCH };
  const port = cockpit.port;
  const ownHealth = port.health.bind(port);
  port.health = async () => ({ ...(await ownHealth()), launch: fx.launch });
  const reread = async () => { clock.t += 11_000; await cockpit.refresh(); await settle(); };
  await reread();
  return {
    tty, term: tty.term, cockpit, list, settle, opened, clock, fx, reread,
    /** The focused session's row as a case gives it. */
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

/** The last rows of the normal screen are exactly the footer the cockpit composed; no row fills the last column; nothing wraps. */
function footerProblems(r, tag, { wraps = true } = {}) {
  const problems = [];
  const { term, cockpit } = r;
  if (term.buffer.active.type !== 'normal') return [`${tag}: the alternate screen is on`];
  const footer = cockpit.view().footer.map(trim);
  const shown = linesOf(term).slice(-footer.length);
  footer.forEach((f, k) => { if (shown[k] !== f) problems.push(`${tag}: footer row ${k} is ${JSON.stringify(shown[k])}, not ${JSON.stringify(f)}`); });
  const b = term.buffer.active;
  for (let y = 0; y < term.rows; y += 1) {
    const line = b.getLine(b.viewportY + y);
    if (b.getLine(b.viewportY + y + 1)?.isWrapped || line?.isWrapped) continue;
    if (line && (line.getCell(term.cols - 1)?.getChars() ?? '') !== '') problems.push(`${tag}: row ${y} fills the last column: ${line.translateToString(true)}`);
  }
  if (wraps && wrapsOf(term) !== 0) problems.push(`${tag}: ${rowsOf(term).filter((x) => x.wrapped).map((x) => x.text).join('\n')}`);
  return problems;
}

const STATUS = (state, reason) => ({ state, reason, basis: 'observed', since: Date.now() - 30_000 });
const rowC = (r) => { const f = r.cockpit.view().footer; return trim(f.length >= 3 && r.term.rows >= 28 ? f.at(-2) : f.at(-1)); };
const footerText = (r) => r.cockpit.view().footer.map(trim).join('\n');
const POLICY = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const resting = (r, o = {}) => ({ hooked: true, alive: true, status: STATUS('your_turn', 'turn_done'),
  wake: wakeState({ policy: POLICY, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: r.clock.t, ...o }) });

for (const model of Object.keys(MODELS)) {
  for (const [cols, next] of [[120, 80], [80, 60], [60, 120]]) {
    test(`${model} ${cols}: the editor on a session that can be woken — row B says so, the confirm line says the send wakes it; then ${next} columns, the footer exact`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        await r.row(resting(r, { waiter: { armedAt: r.clock.t - 60_000, until: r.clock.t + 20 * 60_000, lastPollAt: r.clock.t, endsOnQuestion: false } }));
        await r.keys('i');
        assert.equal(r.cockpit.view().editor?.kind ?? 'directive', 'directive');
        if (cols >= 120) assert.ok(footerText(r).includes(t('dl.now.wake', { min: 18 }).slice(0, 16)) || footerText(r).includes('깨울 수 있음'), `row B: ${footerText(r)}`);
        problems.push(...footerProblems(r, `${cols} editor`));
        await r.keys('사이드바 링크도 봐줘', 300);
        await r.keys('\u0013', 300);       // the review chord: the confirm line
        assert.equal(r.cockpit.view().confirm?.id, 'edit.send');
        const label = r.cockpit.view().fleet.find((e) => e.id === r.cockpit.view().focus).label;
        if (cols >= 120) assert.ok(rowC(r).includes(t('ck.do.wake', { label: '' }).slice(-6)), `row C: ${rowC(r)}`);
        assert.ok(rowC(r).includes(label.slice(0, 2)) || cols < 80, `the session named: ${rowC(r)}`);
        problems.push(...footerProblems(r, `${cols} confirm`));
        await r.later(CONFIRM_QUIET_MS + 100);
        const code = r.cockpit.view().confirm.code;
        assert.ok(rowC(r).includes(code), `the code is never cut: ${rowC(r)}`);
        problems.push(...footerProblems(r, `${cols} code`));
        await r.resize(next, 30);
        problems.push(...footerProblems(r, `${cols}→${next} code`, { wraps: false }));
        assert.ok(rowC(r).includes(code), `the code after the resize: ${rowC(r)}`);
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });

    test(`${model} ${cols}: why a session cannot be woken, in row B; t on an open session says why and opens nothing — the footer exact`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        await r.row(resting(r, { last: { outcome: 'expired' } }));
        await r.keys('t');
        assert.equal(r.cockpit.view().confirm, null, 'no confirm line');
        assert.ok(rowC(r).startsWith(t('launch.ck.open').slice(0, Math.min(10, cols - 2))), `why: ${rowC(r)}`);
        assert.deepEqual(r.opened, []);
        problems.push(...footerProblems(r, `${cols} t refused`));
        await r.keys('i', 5000);
        // Where the directive goes leads row B, as the page's line does (D84); why it cannot be woken follows it, whole
        // where the row has room (a terminal has no hover) — the cut at the row's end takes it first.
        const rowB = r.cockpit.view().footer[0];
        const sentence = t('dl.now.open');
        assert.ok(rowB.includes(` · ${sentence.slice(0, cols >= 80 ? 12 : 6)}`), `row B leads with where it goes: ${rowB}`);
        if (cols >= 120) assert.ok(rowB.includes(` · ${sentence}`), `at 120 the whole sentence: ${rowB}`);
        assert.ok(!rowB.includes(t('wake.no')) || rowB.indexOf(t('wake.no')) > rowB.indexOf(sentence.slice(0, 6)), `why it cannot be woken, where shown, after it: ${rowB}`);
        problems.push(...footerProblems(r, `${cols} cannot`));
        await r.resize(next, 30);
        problems.push(...footerProblems(r, `${cols}→${next} cannot`, { wraps: false }));
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });
  }
}

for (const model of Object.keys(MODELS)) {
  for (const [cols, next] of [[120, 80], [80, 60], [60, 120]]) {
    test(`${model} ${cols}: waking off — the default — on a session it would reach: row B leads with where the directive goes, the off words after it; on one too old, none; then ${next} columns, the footer exact`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        const off = (version) => ({ hooked: true, alive: true, version, status: STATUS('your_turn', 'turn_done'),
          wake: wakeState({ policy: { wake: { enabled: false } }, hooked: true, version, status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: r.clock.t }) });
        await r.row(off('2.1.346'));
        await r.keys('i');
        const rowB = () => r.cockpit.view().footer[0];
        const sentence = t('dl.now.open');
        // At 80 columns where it goes is still there (S8): the name, then the sentence — never the off words first.
        assert.ok(rowB().includes(` · ${sentence.slice(0, cols >= 80 ? 12 : 6)}`), `row B leads with where it goes: ${rowB()}`);
        assert.ok(!rowB().includes(`· ${t('wake.why.off')} · ${sentence.slice(0, 4)}`), rowB());
        if (cols >= 120) assert.ok(rowB().includes(` · ${sentence}`), `at 120 the whole sentence: ${rowB()}`);
        assert.ok(!rowB().includes(t('wake.why.off')) || rowB().indexOf(t('wake.why.off')) > rowB().indexOf(sentence.slice(0, 6)), `the off words, where shown, after it: ${rowB()}`);
        problems.push(...footerProblems(r, `${cols} off`));
        await r.resize(next, 30);
        problems.push(...footerProblems(r, `${cols}→${next} off`, { wraps: false }));
        // A Claude Code too old to wake, or one whose version is not known: turning the key on would not wake it, so
        // nothing about waking is said (S7).
        for (const version of ['2.1.330', null]) {
          await r.row(off(version));
          await r.later(10);
          assert.ok(!r.cockpit.view().footer.join('\n').includes(t('wake.why.off')), `${version}: ${r.cockpit.view().footer.join('\n')}`);
          problems.push(...footerProblems(r, `${cols}→${next} ${version}`, { wraps: false }));
        }
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });
  }
}

test('t on a closed session: where the tower lets a link stand, the confirm line, then /resume handed to the launcher — else why, by the page\'s predicate', async () => {
  setLang('ko');
  const r = await rig({ model: 'vscode', cols: 120, rows: 30 });
  try {
    const closed = { hooked: true, alive: false, status: STATUS('your_turn', 'turn_done'), headless: false, entrypoint: 'cli' };
    await r.row(closed);
    const sid = r.cockpit.view().focus;
    const row = r.cockpit.tower.index.overview().sessions.find((s) => s.id === sid);
    // The tower's computer has no link handler: why, by the page's predicate, and no confirm line.
    r.fx.launch = { ...LAUNCH, handler: 'missing' };
    await r.reread();
    const why = openRefusal(row, r.fx.launch, { host: true, platform: process.platform });
    assert.equal(why, t('launch.why.missing'));
    await r.keys('t');
    assert.equal(r.cockpit.view().confirm, null);
    assert.ok(rowC(r).startsWith(why.slice(0, 20)), rowC(r));
    assert.deepEqual(r.opened, []);
    // It has one: the confirm line.
    r.fx.launch = LAUNCH;
    await r.reread();
    assert.equal(openRefusal(row, LAUNCH, { host: true, platform: process.platform }), null);
    await r.keys('t', 5000);
    assert.equal(r.cockpit.view().confirm?.id, 'session.open');
    assert.ok(rowC(r).includes('/resume'), `the confirm line says how it opens: ${rowC(r)}`);
    await r.later(CONFIRM_QUIET_MS + 100);
    const code = r.cockpit.view().confirm.code;
    for (const d of code) await r.keys(d, 300);
    assert.deepEqual(r.opened, [reopenLink({ cwd: row.resume.cwd, id: sid }).url], 'the folder it is in now, the page\'s link\'s (D46)');
    assert.ok(rowC(r).includes(t('ck.sent.open', { label: '' }).slice(0, 6)), rowC(r));
  } finally { await r.stop(); }
});
