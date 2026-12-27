// The terminal's surfaces for answering from the tower (D91) outside the band: the watch's lines of an answer request's end
// (src/cli/lines.js) — nobody watching a question or a plan means no page watched (F4), a withdrawal named after the hook
// that made it (F5), a headless session's request settled as the session went on (K5), one whose session's turn or process
// ended first (note 'ended', the ENDED contract) —; the away recap's counts of them (K4); the glance's kind of a waiting
// request as the read-only cockpit, the watch and the status line word it (K9); and the attached cockpit's approval window
// for a headless request and a request settled elsewhere (F8, K2). Words come from the interface's strings; the beats and
// records are shaped as the feed and the desk make them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { linesOf, awayRows } from '../../src/cli/lines.js';
import { newMemory, observe } from '../../src/core/feed.js';
import { awayDigest, fleetOf } from '../../src/core/fleet.js';
import { glanceOf, glanceEntries } from '../../src/core/glance.js';
import { setLang, t } from '../../web/js/i18n.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { readOnlyPort } from '../../src/cli/cockpit/port.js';
import { footerRows } from '../../src/cli/cockpit/footer.js';
import { runWatch } from '../../src/cli/watch.js';
import { statusRows } from '../../src/cli/statusline.js';
import { paint, cells } from '../../src/cli/term.js';
import { fleetLine } from '../../web/js/words.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { fake, tmpDir } from '../helpers.js';
import { renderApproval } from '../../src/cli/tty/approve.js';
import { createApprovalWindow } from '../../src/cli/cockpit/overlays/approval.js';
import { newKeys, step } from '../../src/core/keymap.js';
import { CODE_QUIET_MS } from '../../src/core/arming.js';

const T = Date.parse('2026-12-13T09:30:00.000Z');
/** The lines as a person reads them. */
const text = (lines) => lines.map((l) => l.map((p) => (Array.isArray(p) ? p[1] : p)).join('')).join('\n');
/** An answer request's beat as the feed tells it (src/core/feed.js tellApprovals, tellUnwatched). */
const ap = (step, extra = {}) => ({ kind: 'approval', sid: 'x', aid: 'ans_1', step, by: null, reason: null, rule: null, head: 'Which colour?', ts: T, at: 0, apKind: 'question', ...extra });
/** The contract's words for note 'ended' (ENDED). */
const ENDED_WORDS = { ko: '답보다 먼저 세션의 턴이나 프로세스가 끝났습니다', en: 'the session\'s turn or process ended before an answer' };

for (const lang of ['ko', 'en']) {
  test(`unwatched: a question or a plan went to the terminal because no page watched — not because nobody watched the tower; a permission check keeps the plain words (${lang}, F4)`, () => {
    setLang(lang);
    for (const apKind of ['question', 'plan']) {
      const said = text(linesOf(ap('unwatched', { apKind, aid: null, head: null })));
      assert.ok(said.includes(t('f.ans.unwatched.page')) && !said.includes(t('f.ans.unwatched')), `${apKind}: ${said}`);
      const headless = text(linesOf(ap('unwatched', { apKind, aid: null, head: null, headless: true })));
      assert.ok(headless.includes(t('f.ans.unwatched.page.headless')) && !/terminal asks|터미널에서 묻습니다/.test(headless), `${apKind}, headless: ${headless}`);
    }
    assert.ok(/page|페이지/.test(t('f.ans.unwatched.page')), 'the words say it was the page nobody watched');
    const perm = text(linesOf(ap('unwatched', { apKind: 'permission', aid: null, head: null })));
    assert.ok(perm.includes(t('f.ans.unwatched')), `any watcher counts for a permission check: ${perm}`);
  });

  test(`a withdrawal is named after the hook that made it, never the tower; its reason is not said twice (${lang}, F5)`, () => {
    setLang(lang);
    for (const [step, apKind] of [['askWithdrawn', 'question'], ['askWithdrawn', 'plan'], ['withdrawn', 'permission']]) {
      for (const reason of ['timeout', 'error']) {
        const said = text(linesOf(ap(step, { apKind, reason })));
        assert.ok(said.includes(t('f.ans.withdrawn')), `${step} ${apKind} ${reason}: ${said}`);
        assert.ok(!/by the tower|관제탑이 거둠/.test(said), `the tower withdrew nothing: ${said}`);
        assert.ok(said.split(t('f.ap.why.timeout')).length - 1 <= 1, `the hook's stopping is said once: ${said}`);
        if (reason === 'error') assert.ok(said.includes(t('f.ap.why.error')), `an error is said: ${said}`);
      }
    }
    for (const apKind of ['question', 'plan']) {
      const said = text(linesOf(ap('askWithdrawn', { apKind, reason: 'timeout', headless: true })));
      assert.ok(said.includes(t('f.ans.withdrawn.headless')) && !/by the tower|관제탑이 거둠/.test(said), said);
    }
    assert.ok(!/tower|관제탑/.test(t('f.ans.withdrawn')) && !/tower|관제탑/.test(t('f.ans.withdrawn.headless')));
  });

  test(`a headless session's request settled as the session went on names no terminal (${lang}, K5)`, () => {
    setLang(lang);
    for (const apKind of ['question', 'plan', 'permission']) {
      const said = text(linesOf(ap('terminal', { apKind, headless: true })));
      assert.ok(said.includes(t('f.ans.elsewhere.headless')), `${apKind}: ${said}`);
      assert.ok(!said.includes(t('f.ans.terminal')) && !said.includes(t('flow.ap.withdrawn.headless')), `${apKind}: no terminal, no denial: ${said}`);
    }
    assert.ok(text(linesOf(ap('terminal'))).includes(t('f.ans.terminal')), 'not headless: answered in the terminal first');
  });

  test(`an answer request whose session's turn or process ended first: the watch says so, the same in a headless session, never that the terminal asks or that it was denied (${lang}, ENDED)`, () => {
    setLang(lang);
    for (const headless of [false, true]) {
      for (const [step, apKind] of [['askWithdrawn', 'question'], ['askWithdrawn', 'plan'], ['withdrawn', 'permission']]) {
        const said = text(linesOf(ap(step, { apKind, reason: 'ended', headless })));
        const tag = `${apKind}${headless ? ', headless' : ''}: ${said}`;
        assert.ok(said.includes(ENDED_WORDS[lang]), tag);
        for (const not of [t('f.ans.withdrawn'), t('f.ans.withdrawn.headless'), t('flow.ap.withdrawn.headless')]) assert.ok(!said.includes(not), `${tag} — not "${not}"`);
      }
    }
  });
}

test('the feed tells a request the desk settled with note \'ended\' as that, and the watch words it so (ENDED, from the record to the line)', () => {
  setLang('en');
  const rec = (o) => ({ id: 'ans_1', sessionId: 's1', kind: 'question', tool: 'AskUserQuestion', requestedAt: T, decision: null, note: null, decidedAt: null, decidedBy: null, head: 'Which colour?', ...o });
  for (const [kind, headless] of [['question', false], ['plan', true], ['permission', false], ['permission', true]]) {
    const mem = newMemory();
    const view = (extra) => ({ id: 's1', status: { state: 'needs_you', reason: kind, basis: 'observed' }, attention: [], story: { turns: [] }, headless, ...extra });
    observe(mem, view({ approvals: [rec({ kind })] }));
    const beats = observe(mem, view({ approvals: [], approvalsDecided: [rec({ kind, decision: 'withdrawn', note: 'ended', decidedAt: T + 5_000, decidedBy: 'hook' })] })).filter((b) => b.kind === 'approval');
    assert.equal(beats.length, 1, kind);
    assert.equal(beats[0].reason, 'ended');
    const said = text(linesOf(beats[0]));
    assert.ok(said.includes(ENDED_WORDS.en), `${kind}${headless ? ', headless' : ''}: ${said}`);
  }
});

test('the away recap counts every way an answer request ended, as what it was: to the terminal, denied in a headless session, ended with no terminal, or ended before an answer (K4, P7b N1, ENDED)', () => {
  const at = (step, o = {}) => ap(step, { ts: T + 1_000, ...o });
  const count = (beats) => { const d = awayDigest(beats, { since: T }); return { withdrawn: d.withdrawn, denied: d.denied, ended: d.ended, asks: d.asks, asksEnded: d.asksEnded, gone: d.gone }; };
  const none = { withdrawn: 0, denied: 0, ended: 0, asks: 0, asksEnded: 0, gone: 0 };
  const cases = [
    // A question's or a plan's withdrawal by the hook: the terminal asked it; headless, it ended with no terminal to ask —
    // counted as questions and plans, which are not approvals (the attached cockpit counts them apart, K9).
    [at('askWithdrawn', { reason: 'timeout' }), { asks: 1 }],
    [at('askWithdrawn', { apKind: 'plan', reason: 'error', headless: true }), { asksEnded: 1 }],
    // Sent back, or gone to the terminal unwatched: the terminal asks; headless, a permission check was denied (-p denies
    // what nobody answers, H8), a question or a plan ended with no terminal to ask.
    [at('handback'), { asks: 1 }],
    [at('handback', { apKind: 'permission' }), { withdrawn: 1 }],
    [at('handback', { apKind: 'permission', headless: true }), { denied: 1 }],
    [at('handback', { apKind: 'plan', headless: true }), { asksEnded: 1 }],
    [at('unwatched', { aid: null }), { asks: 1 }],
    [at('unwatched', { apKind: 'permission', aid: null }), { withdrawn: 1 }],
    [at('unwatched', { apKind: 'permission', aid: null, headless: true }), { denied: 1 }],
    [at('unwatched', { apKind: 'question', aid: null, headless: true }), { asksEnded: 1 }],
    // Answered in the terminal first; headless, Claude Code settled it before an answer — not known as a denial (K5).
    [at('terminal'), { asks: 1 }],
    [at('terminal', { apKind: 'permission' }), { withdrawn: 1 }],
    [at('terminal', { apKind: 'permission', headless: true }), { ended: 1 }],
    [at('terminal', { apKind: 'plan', headless: true }), { asksEnded: 1 }],
    // Expired: a question or a plan as one; a permission check as the gate's.
    [at('expired', { apKind: 'plan' }), { asks: 1 }],
    [at('expired', { headless: true }), { asksEnded: 1 }],
    [at('expired', { apKind: 'permission', headless: true }), { ended: 1 }],
    // A permission check withdrawn, as before.
    [at('withdrawn', { apKind: 'permission', reason: 'timeout' }), { withdrawn: 1 }],
    [at('withdrawn', { apKind: 'permission', reason: 'timeout', headless: true }), { denied: 1 }],
    // Its session's turn or process ended first: none of those, in any session.
    [at('askWithdrawn', { reason: 'ended' }), { gone: 1 }],
    [at('askWithdrawn', { apKind: 'plan', reason: 'ended', headless: true }), { gone: 1 }],
    [at('withdrawn', { apKind: 'permission', reason: 'ended' }), { gone: 1 }],
    [at('withdrawn', { apKind: 'permission', reason: 'ended', headless: true }), { gone: 1 }],
  ];
  for (const [beat, want] of cases) assert.deepEqual(count([beat]), { ...none, ...want }, `${beat.step} ${beat.apKind} ${beat.reason ?? ''}${beat.headless ? ' headless' : ''}`);
  // The gate's, as before.
  assert.deepEqual(count([{ kind: 'approval', sid: 'x', step: 'withdrawn', ts: T + 1, headless: true }]), { ...none, denied: 1 });
  assert.deepEqual(count([{ kind: 'approval', sid: 'x', step: 'withdrawn', ts: T + 1 }]), { ...none, withdrawn: 1 });
  // The away line says the new count in its own words, ko and en.
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const rows = awayRows(awayDigest([at('askWithdrawn', { reason: 'ended' }), at('askWithdrawn', { reason: 'ended', apKind: 'plan' })], { since: T }), 60_000);
    assert.ok(text(rows).includes(t('ck.away.gone', { n: 2 })), text(rows));
    assert.notEqual(t('ck.away.gone', { n: 2 }), 'ck.away.gone');
    // The questions and plans in their own words, never as approvals.
    const asked = text(awayRows(awayDigest([at('askWithdrawn', { reason: 'timeout' }), at('handback', { apKind: 'plan', headless: true })], { since: T }), 60_000));
    assert.ok(asked.includes(t('ck.away.asks', { n: 1 })) && asked.includes(t('ck.away.asksEnded', { n: 1 })), asked);
    assert.ok(!asked.includes(t('ck.away.withdrawn', { n: 1 })) && !asked.includes(t('ck.away.ended', { n: 1 })), asked);
    for (const k of ['ck.away.asks', 'ck.away.asksEnded']) assert.ok(/질문|question/.test(t(k, { n: 1 })), t(k, { n: 1 }));
  }
});

// ── the glance's kind of a waiting request (K9, R1 of the merge review) ──────────────────────────────────────────────

const QUESTION = { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] };
/** A waiting request of each kind for session `sid`, as the desk's heads carry them (the overview's approvals), with the gate's. */
function heads(sid, now) {
  // A session holds three requests at most: the gate's is filed on a desk of its own.
  const gate = new Desk({ state: new State(tmpDir('c-k9-gate-')) });
  gate.requestApproval({ sessionId: sid, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', why: '', cwd: '/w', grants: false });
  const desk = new Desk({ state: new State(tmpDir('c-k9-desk-')) });
  desk.requestAnswer({ sessionId: sid, kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q1', input: { questions: [QUESTION] }, cwd: '/w' });
  desk.requestAnswer({ sessionId: sid, kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p1', input: { plan: '# Plan\n1. ship it' }, cwd: '/w' });
  desk.requestAnswer({ sessionId: sid, kind: 'permission', tool: 'Write', input: { file_path: '/w/a.json', content: '{}' }, cwd: '/w' });
  return [...gate.approvalHeads(), ...desk.approvalHeads()].map((h) => ({ ...h, requestedAt: now - 5_000, deadline: now + 100_000 }));
}
/** The tower's glance entry of one session, as its glance writer makes it (glanceEntries over the overview). */
const entryFor = (sid, approvals) => glanceEntries([{ id: sid, label: 'shop', status: { state: 'needs_you', basis: 'observed', since: T - 60_000 } }], approvals)[0];

test('the glance keeps a waiting request\'s kind — a known word only, never its text — and the gate\'s none (K9, D44, rule 7)', () => {
  const e = entryFor('s1', heads('s1', T));
  assert.deepEqual(e.approvals.map((a) => a.kind ?? null), [null, 'question', 'plan', 'permission']);
  assert.ok(!('kind' in e.approvals[0]), 'a gate request\'s glance entry is as it was');
  assert.ok(!JSON.stringify(e).includes('Which colour?') && !JSON.stringify(e).includes('ship it') && !JSON.stringify(e).includes('a.json'), JSON.stringify(e));
  // A planted or unknown kind is none.
  const planted = glanceOf({ id: 's1', status: { state: 'needs_you' } }, { approvals: [{ kind: 'question\u001b[2J', requestedAt: T }, { kind: 'elicitation', requestedAt: T }, { kind: { x: 1 }, requestedAt: T }] });
  assert.deepEqual(planted.approvals.map((a) => a.kind ?? null), [null, null, null]);
});

test('the read-only cockpit\'s row A says the questions and plans at the band are answered on the page, as the attached cockpit says it — never an approval with an empty rule (K9, D46)', { timeout: 30_000 }, async () => {
  setLang('en');
  const root = tmpDir('c-k9-claude-');
  const home = tmpDir('c-k9-home-');
  const f = fake({ start: Date.now() - 10 * 60_000 }).prompt('색을 골라줘').say('묻겠습니다.');
  writeTree(root, [f]);
  const at = Date.now();
  const write = (approvals) => writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' }, fleet: {}, rate: null,
    sessions: [{ ...entryFor(f.id, approvals), id: f.id }] }, { now: at });
  const state = new State(home);
  const desk = new Desk({ state, readOnly: true });
  const index = new Index({ roots: [root], state, desk, recentDays: 30 });
  await index.scan();
  const port = readOnlyPort({ index, desk, state, home });
  const rowA = async () => {
    const rows = await port.rows();
    const model = { fleet: fleetOf(glanceEntries(rows.sessions, rows.approvals), null), focus: f.id, approvals: rows.approvals, live: null, queued: 0, watchers: [], you: null,
      can: { act: false, why: 'read_only' }, line: null, deliver: null };
    return { rows, a: paint(footerRows(model, { cols: 160, rows: 24, now: at })[0]) };
  };
  try {
    const all = heads(f.id, at);
    write(all.filter((h) => h.kind === 'question' || h.kind === 'plan'));
    let got = await rowA();
    assert.deepEqual(got.rows.approvals.map((a) => a.kind), ['question', 'plan'], 'the port hands the kind on');
    assert.equal(got.a, t('ck.answer.page', { n: 2 }), got.a);
    // The attached cockpit's row A over the desk's heads says the same.
    const attached = paint(footerRows({ fleet: fleetOf(glanceEntries([], []), null), focus: f.id, approvals: all.filter((h) => h.kind === 'question' || h.kind === 'plan'), live: null, queued: 0, watchers: [], you: null,
      can: { act: true, why: null }, line: null, deliver: null }, { cols: 160, rows: 24, now: at })[0]);
    assert.equal(got.a, attached);
    // A permission check: named as Claude Code's own check where a rule would be, with the questions and plans counted.
    write(all.filter((h) => h.kind));
    got = await rowA();
    assert.ok(got.a.includes(t('arm.kind.permission')) && got.a.includes(t('ck.answer.page', { n: 2 })) && got.a.includes(t('ck.footer.atTower')), got.a);
    // The attached cockpit names it the same, before the head it has (D46).
    const attachedPerm = paint(footerRows({ fleet: fleetOf(glanceEntries([], []), null), focus: f.id, approvals: all.filter((h) => h.kind), live: null, queued: 0, watchers: [], you: null,
      can: { act: true, why: null }, line: null, deliver: null }, { cols: 200, rows: 24, now: at })[0]);
    assert.ok(attachedPerm.includes(`${t('arm.kind.permission')} · {`), attachedPerm);
    // A planted kind is none: the request is the gate's, as before.
    write([{ ...all[1], kind: 'nonsense' }]);
    got = await rowA();
    assert.deepEqual(got.rows.approvals.map((a) => a.kind), [undefined]);
  } finally { port.close(); index.stop(); setLang('ko'); }
});

test('the watch\'s live head never counts a question or a plan as an approval: a list with any request answered from the tower is "requests waiting", named by its first — its rule, or its kind; gate requests alone keep "approvals" (K9, N1)', async () => {
  const { waitsHead } = await import('../../src/cli/watch.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const gate = { rule: 'force-push' };
    const question = { kind: 'question', rule: '' };
    assert.equal(waitsHead([gate, { rule: 'rm-rf' }]), t('ck.w.waits', { n: 2, rule: 'force-push' }), `${lang}: gate requests alone, as before`);
    assert.equal(waitsHead([gate, question]), t('ck.w.waits.ask', { n: 2, what: 'force-push' }), `${lang}: a gate request first, a question after`);
    assert.equal(waitsHead([question, gate]), t('ck.w.waits.ask', { n: 2, what: t('f.ans.kind.question') }), `${lang}: a question first`);
    assert.equal(waitsHead([{ kind: 'permission', rule: '' }]), t('ck.w.waits.ask', { n: 1, what: t('f.ans.kind.permission') }));
  }
  setLang('ko');
});

for (const lang of ['ko', 'en']) {
  test(`the watch says a question, a plan or a permission check at the tower by its kind, never an approval with an empty rule — its own line, the live line's head and the others line (${lang}, K9)`, async () => {
    const f = fake().prompt('색을 골라줘').pending('AskUserQuestion', { questions: [QUESTION] });
    const g = fake().prompt('배포 계획').pending('ExitPlanMode', { plan: '# Plan' });
    const root = tmpDir('c-k9-watch-');
    writeTree(root, [f, g]);
    const at = Date.parse(f.records.at(-1).timestamp) + 1000;
    const home = tmpDir('c-k9-watch-home-');
    const asked = heads(f.id, at);
    writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [
      { ...entryFor(f.id, asked.filter((h) => h.kind === 'question')), id: f.id, label: 'shop' },
      { ...entryFor(g.id, heads(g.id, at).filter((h) => h.kind === 'plan')), id: g.id, label: 'deploy' }] }, { now: at });
    let text = '';
    const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, session: f.id, once: true, lang, color: false, now: () => at, out });
    setLang(lang);
    assert.ok(text.includes(t('ck.w.ask.question')), `its own line: ${text}`);
    assert.ok(!text.includes(t('ck.w.approval', { rule: '' }).trim()) && !text.includes(t('ck.w.approval', { rule: '' })), `never an approval with an empty rule: ${text}`);
    // The session not followed: its request by its kind's words, as the status line says it.
    const others = text.split(/\r|\n/).find((r) => r.includes(t('f.others', { n: 1 }).slice(0, 4)) || r.includes('deploy'));
    assert.ok(others && others.includes(t('wd.answer.plan')), `the others line: ${others} — ${text}`);
    assert.ok(!others.includes(t('sig.approval')), others);
    // The live line's head on a terminal: how many wait, the first by its kind.
    const tty = Object.assign(new EventEmitter(), { isTTY: true, columns: 200, rows: 30, text: '' });
    tty.write = (x, cb) => { tty.text += x; if (typeof cb === 'function') setImmediate(cb); return true; };
    const head = t('ck.w.waits.ask', { n: 1, what: t('f.ans.kind.question') });
    const w = await runWatch({ root: [root], home, session: f.id, lang, color: false, now: () => at, out: tty });
    try {
      const deadline = Date.now() + 15_000;
      const plain = () => tty.text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
      while (!plain().includes(head) && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 50); });
      assert.ok(plain().includes(head), `the live line's head: ${plain().slice(-600)}`);
      assert.ok(!plain().includes(t('ck.w.waits', { n: 1, rule: '' })), plain().slice(-600));
    } finally { await w.stop(); }
    setLang('ko');
  });

  test(`the status line says a question, a plan or a permission check waiting at the tower by its kind, in its own line and another session's (${lang}, K9)`, () => {
    setLang(lang);
    const SID = '44444444-aaaa-4bbb-8ccc-000000000004';
    const OTHER = '55555555-aaaa-4bbb-8ccc-000000000005';
    const home = tmpDir('c-k9-sl-');
    const at = T;
    const mine = { ...entryFor(SID, heads(SID, at).filter((h) => h.kind === 'question')), id: SID, label: 'shop-api', badge: 1 };
    const theirs = { ...entryFor(OTHER, heads(OTHER, at).filter((h) => h.kind === 'permission')), id: OTHER, label: 'mobile-app', badge: 2 };
    writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' }, fleet: { needs_you: 2, working: 0, your_turn: 0, idle: 0, approvals: 2, queued: 0 }, rate: null,
      sessions: [mine, theirs] }, { now: at });
    const text = JSON.stringify(statusLineInput(fake({ id: SID, cwd: '/work/shop-api' }), {}));
    const line = statusRows({ text, home, now: at + 1000, cols: 200, write: false }).rows.map((r) => paint(r)).join('\n');
    assert.ok(line.includes(t('wd.answer.question')), `its own: ${line}`);
    assert.ok(line.includes(t('wd.answer.permission')), `another's: ${line}`);
    assert.ok(!line.includes(t('wd.approval')), `never "approval waiting": ${line}`);
    // The gate's request keeps its words.
    const gate = { ...entryFor(SID, heads(SID, at).filter((h) => !h.kind)), id: SID, label: 'shop-api', badge: 1 };
    writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' }, fleet: {}, rate: null, sessions: [gate] }, { now: at });
    assert.ok(statusRows({ text, home, now: at + 1000, cols: 200, write: false }).rows.map((r) => paint(r)).join('\n').includes(t('wd.approval')));
    setLang('ko');
  });
}

for (const lang of ['ko', 'en']) {
  test(`the fleet's counts tell the questions and plans at the band apart from the approvals, as the attached cockpit counts them — the glance file's total kept for older readers; with none, as before (${lang}, K9, N2)`, () => {
    setLang(lang);
    const all = heads('s1', T);
    // The gate's request and a permission check are what the approval window takes (its tab counts them); a question and a
    // plan are answered on the page (ck.answer.page).
    const counts = fleetOf([entryFor('s1', all)], null).counts;
    // The glance file's `approvals` keeps its meaning, every request waiting, and `asks` is the part of it answered on the
    // page: a status line of an older version, which knows no `asks`, still counts a question (N2).
    assert.equal(counts.approvals, 4, JSON.stringify(counts));
    assert.equal(counts.asks, 2, JSON.stringify(counts));
    const line = paint(fleetLine({ counts }, { now: T, width: 200 }));
    assert.ok(line.includes(t('fleet.approvals', { n: 2 })) && line.includes(t('fleet.asks', { n: 2 })), line);
    // Narrow, the approvals are kept longer than the questions and plans, as before answering.
    const tight = paint(fleetLine({ counts }, { now: T, width: cells(`⚑1 ${t('fleet.approvals', { n: 2 })}`) + 1, cells }));
    assert.ok(tight.includes(t('fleet.approvals', { n: 2 })) && !tight.includes(t('fleet.asks', { n: 2 })), `narrow: ${tight}`);
    // When no badge fits, the counts the line makes itself from the entries say the same.
    const crowded = fleetOf(['s1', 's2', 's3', 's4'].map((id) => entryFor(id, heads(id, T))), null);
    const counted = paint(fleetLine({ entries: crowded.entries }, { now: T, width: 60 }));
    assert.ok(counted.includes(t('fleet.approvals', { n: 8 })) && counted.includes(t('fleet.asks', { n: 8 })), `no badge fits: ${counted}`);
    // Only gate requests (answering off): the counts and their line as they were — no new key.
    const gateOnly = fleetOf([entryFor('s1', all.filter((h) => !h.kind))], null).counts;
    assert.deepEqual(Object.keys(gateOnly).sort(), ['approvals', 'idle', 'needs_you', 'queued', 'working', 'your_turn']);
    assert.equal(gateOnly.approvals, 1);
    assert.ok(!paint(fleetLine({ counts: gateOnly }, { now: T, width: 200 })).includes(t('fleet.asks', { n: 0 }).replace(/\d+/, '')));
    setLang('ko');
  });
}

// ── the attached cockpit's approval window: a headless request (F8), a request settled elsewhere (K2, the 409 contract) ──

const rowText = (row) => (Array.isArray(row) ? row.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(row));
const gateCard = (o = {}) => ({ id: 'a1', sessionId: 's-1', label: 'shop-api', tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main',
  rule: 'force-push', why: '', cwd: '/w', agentId: null, requestedAt: T, deadline: T + 120_000, timeoutSec: 120, decision: null, ...o });
const PERM_TEXT = '{"file_path": "/w/a.json", "content": "{}"}';
const permCard = (o = {}) => ({ id: 'p1', sessionId: 's-1', label: 'shop-api', kind: 'permission', tool: 'Write', text: PERM_TEXT, command: PERM_TEXT, length: PERM_TEXT.length,
  requestedAt: T, deadline: T + 120_000, decision: null, ...o });
const drawn = (c, o = {}) => renderApproval(c, { offset: 0, now: T + 1000, ...o }, { cols: 140, rows: 30 }).rows.map(rowText).join('\n');

for (const lang of ['ko', 'en']) {
  test(`the approval window of a headless session's request says an unanswered one is denied, and never that it went back to a terminal (${lang}, F8)`, async () => {
    setLang(lang);
    for (const c of [permCard({ headless: true }), gateCard({ headless: true })]) {
      const tag = c.kind ?? 'gate';
      assert.ok(drawn(c).includes(t('ans.perm.headless')), `${tag}: ${drawn(c)}`);
      const over = drawn(c, { now: T + 121_000 });
      assert.ok(over.includes(t('arm.over.headless')) && !over.includes(t('arm.over')), `${tag}: ${over}`);
      const withdrawn = drawn({ ...c, decision: 'withdrawn', note: 'timeout', decidedBy: 'hook' });
      assert.ok(withdrawn.includes(t('arm.was.withdrawn.headless')) && !withdrawn.includes(t('approval.was.withdrawn')), `${tag}: ${withdrawn}`);
      const late = drawn(c, { why: 'expired' });
      assert.ok(late.includes(t('arm.why.expired.headless')) && !late.includes(t('arm.why.expired')), `${tag}: ${late}`);
    }
    const back = drawn(permCard({ headless: true, decision: 'handback', decidedBy: 'page' }));
    assert.ok(back.includes(t('flow.ap.handback.headless')), back);
    // Not headless: as before.
    const plain = permCard();
    assert.ok(!drawn(plain).includes(t('ans.perm.headless')));
    assert.ok(drawn(plain, { now: T + 121_000 }).includes(t('arm.over')));
    assert.ok(drawn({ ...plain, decision: 'withdrawn', note: 'timeout' }).includes(t('approval.was.withdrawn')));
    // The cockpit hands the window whether a gate request's session is headless (its row's `headless`; a gate record has none).
    const win = createApprovalWindow({ decide: async () => ({}), fetch: async () => null, now: () => T + 1000, headless: (sid) => sid === 's-1' });
    await win.load([gateCard()]);
    assert.ok(win.render({ cols: 140, rows: 30 }).map(rowText).join('\n').includes(t('ans.perm.headless')));
    const other = createApprovalWindow({ decide: async () => ({}), fetch: async () => null, now: () => T + 1000, headless: () => false });
    await other.load([gateCard()]);
    assert.ok(!other.render({ cols: 140, rows: 30 }).map(rowText).join('\n').includes(t('ans.perm.headless')));
  });
}

/** The cockpit's approval window over a port whose decide refuses as the door does (a PortError: code, extra), driven by keys. */
async function decidedElsewhere(card, extra, { headless = () => false } = {}) {
  let clock = T + 1000;
  const fixed = () => 0.5;
  const decide = async () => { throw Object.assign(new Error('not pending'), { status: 409, code: 'not_pending', extra }); };
  const win = createApprovalWindow({ decide, fetch: async () => null, now: () => clock, rand: fixed, headless, track: (p) => p });
  await win.load([card]);
  const size = { cols: 140, rows: 30 };
  win.open(clock);
  win.render(size);
  let s = newKeys({ rand: fixed });
  const press = (k) => {
    clock = k.at;
    const r = step(s, k, { now: clock, mode: 'overlay', overlay: 'approval', armed: win.armed() });
    s = r.s;
    const res = win.key(k, r.out);
    win.render(size);
    return res;
  };
  const key = (c, at) => ({ name: c, text: c, ctrl: false, meta: false, shift: false, at, burst: false, paste: false, escape: false, hangul: null, latin: null });
  clock += 2000; win.render(size);
  assert.equal(press(key('d', clock)).armed, 'deny');
  clock += CODE_QUIET_MS + 200; win.render(size);
  const { code } = win.state();
  for (const c of String(code)) press(key(c, clock + 300));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  return win.render(size).map(rowText).join('\n');
}

for (const lang of ['ko', 'en']) {
  test(`a decision the door refuses as already settled (409 not_pending) is said as it was settled: by a stop, why it was withdrawn — its session ended included —, headless said right (${lang}, K2, C4, ENDED, K5)`, async () => {
    setLang(lang);
    const stopped = await decidedElsewhere(gateCard(), { decision: 'deny', decidedBy: 'hook', stopped: true });
    assert.ok(stopped.includes(t('approval.was.stopped')), `a stop settled it (C4): ${stopped}`);
    assert.ok(!stopped.includes(t('arm.elsewhere', { decision: t('arm.decision.deny'), by: 'hook' })), stopped);
    const ended = await decidedElsewhere(permCard(), { decision: 'withdrawn', decidedBy: 'hook', note: 'ended' });
    assert.ok(ended.includes(t('arm.settled', { why: ENDED_WORDS[lang] })), `its session ended first: ${ended}`);
    const endedHeadless = await decidedElsewhere(permCard({ headless: true }), { decision: 'withdrawn', note: 'ended', headless: true });
    assert.ok(endedHeadless.includes(t('arm.settled', { why: ENDED_WORDS[lang] })), `the same headless: ${endedHeadless}`);
    const elsewhere = await decidedElsewhere(permCard(), { decision: 'withdrawn', note: 'elsewhere' });
    assert.ok(elsewhere.includes(t('arm.settled', { why: t('pg.gaveBack.elsewhere') })), elsewhere);
    // Headless said by the door (the record's `headless`), the card not saying it: no terminal answered it first (K5).
    const headlessElsewhere = await decidedElsewhere(permCard(), { decision: 'withdrawn', note: 'elsewhere', headless: true });
    assert.ok(headlessElsewhere.includes(t('arm.settled', { why: t('f.ans.elsewhere.headless') })) && !headlessElsewhere.includes(t('pg.gaveBack.elsewhere')), headlessElsewhere);
    const timeoutHeadless = await decidedElsewhere(gateCard(), { decision: 'withdrawn', note: 'timeout', headless: true });
    assert.ok(timeoutHeadless.includes(t('arm.was.withdrawn.headless')), timeoutHeadless);
    // A decision someone made keeps its words, with who made it.
    const allowed = await decidedElsewhere(gateCard(), { decision: 'allow', decidedBy: 'page' });
    assert.ok(allowed.includes(t('arm.elsewhere', { decision: t('arm.decision.allow'), by: 'page' })), allowed);
    // The same from a card the list already holds decided.
    assert.ok(drawn(permCard({ decision: 'withdrawn', note: 'ended', decidedBy: 'hook' })).includes(t('arm.settled', { why: ENDED_WORDS[lang] })));
    assert.ok(drawn(gateCard({ decision: 'deny', stopped: true, decidedBy: 'hook' })).includes(t('approval.was.stopped')));
  });
}
