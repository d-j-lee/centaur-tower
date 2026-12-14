// Answering from the tower (D91) in the cockpit, as a terminal draws it — the real runCockpit hosting a real tower over
// fabricated sessions, written into xterm.js headless with the width rules of VS Code and Windows Terminal, at 120, 80
// and 60 columns and through a resize:
//   · footer row A while a question and a plan wait with a permission check: the window's count and its first request,
//     and how many questions and plans are answered on the page — the row exactly as the cockpit composed it, one cell
//     short of the window, nothing wrapped; with only questions and plans waiting, that count alone;
//   · v: the approval window holds the permission check (not the question, not the plan) and draws it whole, named as
//     Claude Code's own check, with what its allow does and that the gate just allowed the same call — on the alternate
//     screen, no row filling the last column.
// The tower's overview carries the requests of the new kinds as the answer server makes them — filed on a desk of their
// own (src/store/desk.js requestAnswer), the permission check right after the gate allowed the same call — laid over the
// index's own; the whole record of the permission check is answered where the port asks the desk. Nothing is decided: no
// code is typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { inputHash } from '../../src/core/answer.js';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { fake, tmpDir } from '../helpers.js';
import { t, setLang } from '../../web/js/i18n.js';
import { FakeTTY, MODELS, linesOf, rowsOf, screenOf, wrapsOf } from './harness.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const trim = (s) => String(s).replace(/\s+$/, '');
const ENV = { vscode: { TERM_PROGRAM: 'vscode' }, wt: { WT_SESSION: '1' }, 'vscode-reflow': {} };
const NAMES = ['결제-서비스-설정', 'mobile-app'];
const PERM = '{\n  "file_path": "/work/결제-서비스-설정/app.config.json",\n  "content": "{\\"retries\\": 3}"\n}';
const WRITE = { file_path: `/work/${NAMES[0]}/app.config.json`, content: '{"retries": 3}' };
const QUESTION = { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] };
const PLAN = '# 배포 계획\n\n1. 스테이징에 올린다\n2. 본 서버에 올린다';

/** Fabricated sessions started minutes ago, Korean and emoji in what they said. */
function sessions() {
  return NAMES.map((name, i) => {
    const f = fake({ start: Date.now() - (30 - i * 5) * 60_000, cwd: `/work/${name}` });
    f.prompt(`${name}: 설정 파일을 고쳐줘 ⚠️`);
    f.say(`설정을 봅니다 ✔️ ${name}의 app.config.json부터.`);
    return f;
  });
}

/**
 * The heads of a question, a plan and a permission check for session `sid`, and the permission check's whole record, as
 * the answer server makes them: filed through requestAnswer on a desk of their own, the permission check right after the
 * gate allowed the same call (`again`, H4), then given this file's ids and timed on the test's clock.
 */
function requests(sid, now) {
  const desk = new Desk({ state: new State(tmpDir('ck-answer-desk-')) });
  const cwd = `/work/${NAMES[0]}`;
  const g = desk.requestApproval({ sessionId: sid, tool: 'Write', command: PERM, segment: PERM, rule: 'write', why: '', cwd, grants: false, inputHash: inputHash(WRITE) });
  desk.decideApproval(g.id, 'allow', '', { by: 'page', shownLength: PERM.length });
  const filed = [
    desk.requestAnswer({ sessionId: sid, kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q1', input: { questions: [QUESTION] }, cwd }),
    desk.requestAnswer({ sessionId: sid, kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p1', input: { plan: PLAN }, cwd }),
    desk.requestAnswer({ sessionId: sid, kind: 'permission', tool: 'Write', input: WRITE, cwd }),
  ];
  assert.equal(filed[2].text, PERM, 'the permission check\'s text is the server\'s');
  const fixed = { question: 'ans-q1', plan: 'ans-p1', permission: 'ans-r1' };
  const ago = { question: 5, plan: 4, permission: 3 };
  const ids = new Map(filed.map((a) => [a.id, fixed[a.kind]]));
  const timed = (a) => ({ ...a, id: ids.get(a.id), requestedAt: now - ago[a.kind] * 1000, deadline: now + 110_000,
    ...(Number.isFinite(a.expiresAt) ? { expiresAt: now + 110_000 + (a.expiresAt - a.deadline) } : {}) });
  const heads = desk.approvalHeads().filter((h) => ids.has(h.id)).map(timed);
  return { heads, whole: { 'ans-r1': timed(desk.getApproval(filed[2].id)) } };
}

/** A hosting cockpit in a headless terminal of a model, on a clock the test moves. */
async function rig({ model, cols, rows = 30, lang = 'ko' }) {
  const root = tmpDir('ck-answer-');
  writeTree(root, sessions());
  const home = tmpDir('ck-answer-home-');
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const tty = new FakeTTY({ cols, rows, model, onReply: (s) => { setImmediate(() => inp.emit('data', s)); } });
  const clock = { t: Date.now() };
  const cockpit = await runCockpit({ root: [root], home, port: 0, out: tty, inp, now: () => clock.t, tickMs: 0, lang, color: true, env: ENV[model],
    screen: (o) => createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 }) });
  const settle = async () => { await cockpit.settle(); await tty.settled(); await sleep(5); await cockpit.settle(); await tty.settled(); };
  await settle();
  const index = cockpit.tower.index;
  const desk = cockpit.tower.desk;
  const own = index.overview.bind(index);
  const ownApproval = desk.getApproval.bind(desk);
  return {
    tty, term: tty.term, cockpit, settle, clock,
    /** The tower's overview with these requests waiting, and their whole records where the port asks for them. */
    async waiting(kinds) {
      const sid = cockpit.view().focus;
      const { heads, whole } = requests(sid, clock.t);
      const shown = heads.filter((h) => kinds.includes(h.kind));
      index.overview = () => { const o = own(); return { ...o, approvals: [...(o.approvals ?? []), ...shown] }; };
      desk.getApproval = (id) => (Object.hasOwn(whole, id) && shown.some((h) => h.id === id) ? { ...whole[id] } : ownApproval(id));
      await cockpit.refresh();
      await settle();
    },
    async keys(s, ms = 2000) { clock.t += ms; inp.emit('data', s); await settle(); },
    async resize(c, r) { await tty.resize(c, r); await settle(); },
    async stop() { await cockpit.stop(); await tty.settled(); tty.dispose(); },
  };
}

/** No row of the screen in use fills the last column (a row the terminal rewrapped after a resize is its reflow). */
function lastColumn(term, tag) {
  const b = term.buffer.active;
  const out = [];
  for (let y = 0; y < term.rows; y += 1) {
    const line = b.getLine(b.viewportY + y);
    if (b.getLine(b.viewportY + y + 1)?.isWrapped || line?.isWrapped) continue;
    if (line && (line.getCell(term.cols - 1)?.getChars() ?? '') !== '') out.push(`${tag}: row ${y} fills the last column: ${line.translateToString(true)}`);
  }
  return out;
}

/** The last rows of the normal screen are exactly the footer the cockpit composed; nothing wraps at the width it was printed at. */
function footerProblems(r, tag, { wraps = true } = {}) {
  const { term, cockpit } = r;
  if (term.buffer.active.type !== 'normal') return [`${tag}: the alternate screen is on`];
  const problems = [];
  const footer = cockpit.view().footer.map(trim);
  const shown = linesOf(term).slice(-footer.length);
  footer.forEach((f, k) => { if (shown[k] !== f) problems.push(`${tag}: footer row ${k} is ${JSON.stringify(shown[k])}, not ${JSON.stringify(f)}`); });
  problems.push(...lastColumn(term, tag));
  if (wraps && wrapsOf(term) !== 0) problems.push(`${tag}: ${rowsOf(term).filter((x) => x.wrapped).map((x) => x.text).join('\n')}`);
  return problems;
}

for (const model of Object.keys(MODELS)) {
  for (const [cols, next] of [[120, 80], [80, 60], [60, 120]]) {
    test(`${model} ${cols}: footer row A holds the window's requests and counts the questions and plans answered on the page; then ${next} columns, the footer exact`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        await r.waiting(['question', 'plan']);
        const only = trim(r.cockpit.view().footer[0]);
        assert.ok(only.startsWith(t('ck.answer.page', { n: 2 }).slice(0, Math.min(12, cols - 2))), `questions and plans only: ${only}`);
        assert.ok(!only.includes(t('arm.tab', { n: 2 })), only);
        problems.push(...footerProblems(r, `${cols} page only`));
        await r.waiting(['question', 'plan', 'permission']);
        const row = trim(r.cockpit.view().footer[0]);
        assert.ok(row.startsWith(t('arm.tab', { n: 1 })), `the window holds the permission check: ${row}`);
        if (cols >= 120) assert.ok(row.includes(t('ck.answer.page', { n: 2 })), `and the page's count: ${row}`);
        problems.push(...footerProblems(r, `${cols} mixed`));
        await r.resize(next, 30);
        problems.push(...footerProblems(r, `${cols}→${next} mixed`, { wraps: false }));
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });

    test(`${model} ${cols}: v opens the window on the permission check alone — whole, named as Claude Code's own check, what its allow does and that the gate just allowed it; then ${next} columns`, async () => {
      setLang('ko');
      const r = await rig({ model, cols, rows: 30 });
      const problems = [];
      try {
        await r.waiting(['question', 'plan', 'permission']);
        await r.keys('v');
        assert.equal(r.cockpit.view().overlay, 'approval');
        const check = (tag) => {
          if (r.term.buffer.active.type !== 'alternate') { problems.push(`${tag}: not on the alternate screen`); return; }
          const screen = screenOf(r.term).join('\n');
          for (const want of [t('arm.kind.permission'), '"file_path"']) if (!screen.includes(want.slice(0, Math.min(want.length, r.term.cols - 4)))) problems.push(`${tag}: ${want} is not on the window:\n${screen}`);
          if (!screen.includes(t('arm.title', { i: 1, n: 1 }))) problems.push(`${tag}: the window holds one request:\n${screen}`);
          if (screen.includes('Which colour?') || screen.includes('# 배포 계획')) problems.push(`${tag}: a question or a plan in the window:\n${screen}`);
          problems.push(...lastColumn(r.term, tag));
        };
        check(`${cols}`);
        if (r.term.cols >= 80) {
          const screen = screenOf(r.term).join('\n');
          assert.ok(screen.includes(t('arm.permission.again')), screen);
          assert.ok(screen.includes(t('arm.permission.allow').slice(0, 20)), screen);
        }
        await r.resize(next, 30);
        check(`${cols}→${next}`);
      } finally { await r.stop(); }
      assert.deepEqual(problems, []);
    });
  }
}
