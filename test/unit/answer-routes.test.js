// Answering from the tower (D91), the tower's routes: POST /hook/answer files a question, a plan or a permission check a
// hook holds — or files nothing and says why (off, no auth, nobody who can answer watching, an older hook, a live stop) —
// GET /hook/approval/:id answers in one shape for every kind (C5), POST /api/approvals/:aid takes each kind's decision,
// /api/health says which kinds are on, the row and the detail say what waits at the band, a stop reaches a request waiting
// there (C4), and the index settles a request answered elsewhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { inputHash, questionText } from '../../src/core/answer.js';
import { routes as answerRoutes } from '../../src/server/routes/answer.js';
import { langKeys } from '../../web/js/i18n.js';
import { deliveryOf, stopOf } from '../../web/js/delivery.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const QUESTIONS = [
  { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false },
  { question: 'Which checks?', header: 'Checks', options: [{ label: 'lint' }, { label: 'test' }, { label: 'build' }], multiSelect: true },
];
const Q_INPUT = { questions: QUESTIONS };
const PLAN_INPUT = { plan: '## Plan\n1. parse\n2. test', planFilePath: '/home/me/.claude/plans/p.md' };
const BASH_INPUT = { command: 'npm test', description: 'Run the tests' };
const ON = { answer: { questions: true, plans: true, permissions: true, timeoutSec: 60 } };

/** A tower on a fake tree, its clock a little after the sessions' last records: the sessions are at work. */
async function towerEnv(t, sessions, { config = ON, noAuth = false } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: Math.max(...sessions.map((s) => s.clock)) + 20_000 };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  for (const s of sessions) state.appendEvent(s.id, { event: 'UserPromptSubmit', chars: 4 });
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const logged = [];
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', noAuth, clock: () => clock.t, log: (...parts) => logged.push(parts.join(' ')) });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const send = async (p, method, body, headers) => {
    const res = await fetch(`${base}${p}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return {
    root, state, desk, index, clock, base, logged,
    api: (method, p, body, headers = { 'x-centaur-token': 'tok' }) => send(p, method, body, headers),
    hook: (method, p, body, { version = '0.5.0', headers = {} } = {}) => send(p, method, body, { 'x-centaur-hook': '1', ...(version ? { 'x-centaur-hook-version': version } : {}), ...headers }),
    page: () => desk.markWatching({ kind: 'page', id: 'page', label: 'page' }),
  };
}
const working = (o = {}) => fake(o).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
/** What the hook posts for each kind (src/hooks/hook.js answer). */
const asked = (sessionId, kind, over = {}) => {
  const base = {
    question: { tool: 'AskUserQuestion', toolUseId: 'toolu_q1', input: Q_INPUT },
    plan: { tool: 'ExitPlanMode', toolUseId: 'toolu_p1', input: PLAN_INPUT },
    permission: { tool: 'Bash', toolUseId: null, input: BASH_INPUT },
  }[kind];
  const body = { sessionId, kind, cwd: '/work/shop-api', agentId: null, mode: 'default', timeoutSec: 60, ...base, ...over };
  return { ...body, inputHash: over.inputHash ?? inputHash(body.input) };
};

test('with every kind of answering off the detail carries no lastAnswered key — no Answered line, nothing added (L5)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f], { config: null });
  const detail = await e.index.detail(f.id);
  assert.equal('lastAnswered' in detail.hook, false, JSON.stringify(detail.hook));
  assert.equal('lastAnswered' in (await e.api('GET', `/api/sessions/${f.id}`)).body.hook, false);
});

test('the tower warns at start when any one kind of answering is on without authentication — plans alone, permission checks alone (L8)', async (t) => {
  for (const kind of ['plans', 'permissions', 'questions']) {
    const f = working();
    const e = await towerEnv(t, [f], { noAuth: true, config: { answer: { [kind]: true } } });
    assert.ok(e.logged.some((l) => /answering from the tower is on .* authentication is off/.test(l)), `${kind} alone: ${e.logged.join(' | ')}`);
  }
  const g = working();
  const quiet = await towerEnv(t, [g], { noAuth: true, config: { answer: { questions: false, plans: false, permissions: false } } });
  assert.ok(!quiet.logged.some((l) => /authentication is off/.test(l)), 'every kind off: nothing to warn of');
});

test('/hook/answer refuses with a code what it cannot take: an unsafe id, a kind no answer has, a card too long or one no card shows, an input hashed otherwise, an unknown session', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  const cases = [
    [asked('../x', 'question'), 400, 'unsafe_id'],
    [asked(f.id, 'gate'), 400, 'answer_kind'],
    [asked(f.id, 'plan', { input: { plan: 'x'.repeat(60_001) } }), 413, 'too_long'],
    [asked(f.id, 'question', { input: { questions: [QUESTIONS[0], QUESTIONS[0]] } }), 400, 'unshowable'],
    [asked(f.id, 'permission', { tool: 'mcp__s__t', input: { a: 1 } }), 400, 'unshowable'],
    [asked(f.id, 'permission', { inputHash: 'ffffffffffffffff' }), 400, 'input_mismatch'],
    [asked('00000000-dead-4bbb-8ccc-000000000000', 'permission'), 404, 'unknown_session'],
  ];
  for (const [body, status, code] of cases) {
    const got = await e.hook('POST', '/hook/answer', body);
    assert.deepEqual([got.status, got.body.code], [status, code], JSON.stringify(body).slice(0, 100));
  }
  assert.equal(e.desk.pendingApprovals().length, 0);
  // Every code is worded in both languages (rule 10): only a hook meets them, but the words say what happened.
  const { ko, en } = langKeys();
  for (const code of ['answer_kind', 'unshowable', 'input_mismatch', 'bad_picks', 'bad_note']) assert.ok(ko.includes(`err.code.${code}`) && en.includes(`err.code.${code}`), code);
});

test('/hook/answer turns away what needs no card before it builds one (V3-HOOK-1): an unknown session, a live stop, the kind off, no authentication, nobody watching', async () => {
  // The route takes no token (D16): a request any local process sends with answering off must cost no card. The input
  // counts every look at it — building the card reads it (answerCard, inputHash), a refusal that needs no card does not.
  const run = answerRoutes()[0].run;
  let reads = 0;
  const counted = () => new Proxy({ command: 'npm test' }, {
    get(target, key, receiver) { reads += 1; return Reflect.get(target, key, receiver); },
    ownKeys(target) { reads += 1; return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target, key) { reads += 1; return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  class HttpError extends Error { constructor(status, message, extra = {}) { super(message); Object.assign(this, { status }, extra); } }
  const ctx = (o = {}) => ({
    readJson: async () => ({ sessionId: 'a-session', kind: 'permission', tool: 'Bash', input: counted(), inputHash: 'ffffffffffffffff', cwd: '/w' }),
    isSafeId: () => true, HttpError, tooLong: () => new HttpError(413, 'too long', { code: 'too_long' }),
    knownSession: async () => o.known ?? true,
    index: { touch: async () => {} },
    desk: { stopState: () => (o.stop ? { status: 'armed' } : null), stopFor: () => {}, watchedFor: () => o.watched ?? true, requestAnswer: () => { throw new Error('not filed in this test'); } },
    broadcast: () => {}, policy: () => ({ answer: { permissions: o.on ?? true } }), authOpen: o.open ?? false,
  });
  const headers = { 'x-centaur-hook': '1', 'x-centaur-hook-version': '0.5.0' };
  const cases = [
    ['an unknown session', { known: false }, { status: 404, code: 'unknown_session' }],
    ['a live stop', { stop: true }, { id: null, stop: true }],
    ['the kind off at the tower', { on: false }, { id: null, off: true }],
    ['no authentication', { open: true }, { id: null, why: 'no_auth' }],
    ['nobody watching', { watched: false }, { id: null, watching: false }],
  ];
  for (const [label, o, want] of cases) {
    reads = 0;
    let got;
    try { got = (await run(ctx(o), { headers })).body; } catch (err) { got = { status: err.status, code: err.code }; }
    assert.deepEqual(got, want, label);
    assert.equal(reads, 0, `${label}: the input was read ${reads} times, so a card was built`);
  }
  // A request that could be shown is the one whose card is built: here its hash is not the input's.
  reads = 0;
  await assert.rejects(run(ctx(), { headers }), (err) => err.code === 'input_mismatch');
  assert.ok(reads > 0, 'the card was built');
});

test('/hook/answer: a request no card shows is told the refusal that needs no card first — off, unknown, no authentication, unwatched, a live stop (V3-HOOK-1)', async (t) => {
  const unshowable = (id) => asked(id, 'permission', { tool: 'mcp__s__t', input: { a: 1 } });
  const f = working();
  const off = await towerEnv(t, [f], { config: { answer: { questions: true } } });
  off.page();
  assert.deepEqual((await off.hook('POST', '/hook/answer', unshowable(f.id))).body, { id: null, off: true });
  const unknown = await off.hook('POST', '/hook/answer', { ...unshowable('00000000-dead-4bbb-8ccc-000000000000') });
  assert.deepEqual([unknown.status, unknown.body.code], [404, 'unknown_session']);
  const g = working();
  const open = await towerEnv(t, [g], { noAuth: true });
  open.page();
  assert.deepEqual((await open.hook('POST', '/hook/answer', unshowable(g.id))).body, { id: null, why: 'no_auth' });
  const h = working();
  const nobody = await towerEnv(t, [h]);
  assert.deepEqual((await nobody.hook('POST', '/hook/answer', unshowable(h.id))).body, { id: null, watching: false });
  nobody.desk.armStop(h.id, { by: 'page' });
  assert.deepEqual((await nobody.hook('POST', '/hook/answer', unshowable(h.id))).body, { id: null, stop: true });
  for (const x of [off, open, nobody]) assert.equal(x.desk.pendingApprovals().length + x.desk.recentApprovals().length, 0, 'nothing recorded');
});

test('/hook/answer files nothing and says why: an older hook (D62), a kind off at the tower, a tower without authentication, nobody who can answer watching', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  for (const version of [null, '0.4.0']) {
    const got = await e.hook('POST', '/hook/answer', asked(f.id, 'permission'), { version });
    assert.deepEqual([got.status, got.body], [200, { id: null, off: true }], `${version}`);
  }
  const g = working();
  const off = await towerEnv(t, [g], { config: { answer: { questions: true } } });
  off.page();
  assert.deepEqual((await off.hook('POST', '/hook/answer', asked(g.id, 'plan'))).body, { id: null, off: true }, 'the tower reads the switch too');
  const h = working();
  const open = await towerEnv(t, [h], { noAuth: true });
  open.page();
  assert.deepEqual((await open.hook('POST', '/hook/answer', asked(h.id, 'question'))).body, { id: null, why: 'no_auth' });
  assert.ok(open.logged.some((l) => /answering from the tower is on .* authentication is off/.test(l)), 'the tower says so when it starts');
  assert.ok(!e.logged.some((l) => /authentication is off/.test(l)), 'not with authentication on');
  const i = working();
  const nobody = await towerEnv(t, [i]);
  assert.deepEqual((await nobody.hook('POST', '/hook/answer', asked(i.id, 'permission'))).body, { id: null, watching: false });
  nobody.desk.markWatching({ kind: 'console', id: 'c1', label: 'console' });
  assert.deepEqual((await nobody.hook('POST', '/hook/answer', asked(i.id, 'question'))).body, { id: null, watching: false }, 'a question needs the page');
  for (const x of [e, off, open, nobody]) assert.equal(x.desk.pendingApprovals().length + x.desk.recentApprovals().length, 0, 'nothing recorded');
});

test('/hook/answer: a page watching files the request (201), the stream hears it with its kind, and the request is the stop check — a live stop files nothing', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  const ctl = new AbortController();
  const stream = await fetch(`${e.base}/api/stream`, { headers: { 'x-centaur-token': 'tok' }, signal: ctl.signal });
  const reader = stream.body.getReader();
  const filed = await e.hook('POST', '/hook/answer', asked(f.id, 'question'));
  assert.equal(filed.status, 201, JSON.stringify(filed.body));
  assert.deepEqual([typeof filed.body.id, filed.body.watching, filed.body.deadline - e.clock.t], ['string', true, 60_000]);
  let text = '';
  while (!/event: approval\ndata: .*"kind":"question"/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  ctl.abort();
  const a = e.desk.getApproval(filed.body.id);
  assert.deepEqual([a.kind, a.sessionId, a.toolUseId, a.mode, a.text], ['question', f.id, 'toolu_q1', 'default', questionText(QUESTIONS.map((q) => ({ ...q, options: q.options.map((o) => ({ label: o.label, description: '' })) })))]);
  // A stop: the waiting request is settled, and the next request files nothing.
  e.desk.armStop(f.id, { by: 'page' });
  const told = await e.hook('POST', '/hook/answer', asked(f.id, 'permission'));
  assert.deepEqual([told.status, told.body], [200, { id: null, stop: true }]);
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).appliedVia, e.desk.pendingApprovals().length], ['applied', 'PermissionRequest', 0]);
});

test('/hook/answer takes a live stop before anything else (C3): with the kind off at the tower, without authentication, with nobody watching', async (t) => {
  const cases = [
    ['the kind off at the tower', { config: { answer: { questions: false, plans: false, permissions: false } } }, true],
    ['no authentication', { noAuth: true }, true],
    ['nobody watching', {}, false],
  ];
  for (const [label, opts, watch] of cases) {
    const f = working();
    const e = await towerEnv(t, [f], opts);
    if (watch) e.page();
    e.desk.armStop(f.id, { by: 'page' });
    for (const kind of ['question', 'permission']) {
      const told = await e.hook('POST', '/hook/answer', asked(f.id, kind));
      assert.deepEqual([told.status, told.body], [200, { id: null, stop: true }], `${label}: ${kind}`);
    }
    assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).appliedVia, e.desk.pendingApprovals().length + e.desk.recentApprovals().length], ['applied', 'PreToolUse', 0], label);
  }
});

test('GET /hook/approval/:id answers in one shape (C5): the gate\'s as before with its kind, an answer\'s with its call, its input\'s hash, the picks or interrupt', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  const q = (await e.hook('POST', '/hook/answer', asked(f.id, 'question'))).body;
  const qa = e.desk.getApproval(q.id);
  e.desk.decideApproval(q.id, 'answer', '', { shownLength: qa.length, picks: [{ options: [1] }, { options: [0, 2], other: 'e2e' }] });
  assert.deepEqual((await e.hook('GET', `/hook/approval/${q.id}?wait=0`)).body, {
    id: q.id, decision: 'answer', note: '', kind: 'question', stop: false, toolUseId: 'toolu_q1', inputHash: inputHash(Q_INPUT),
    picks: [{ options: [1], other: null }, { options: [0, 2], other: 'e2e' }],
  });
  const r = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  e.desk.decideApproval(r.id, 'deny', 'not now', { shownLength: 0, interrupt: true });
  assert.deepEqual((await e.hook('GET', `/hook/approval/${r.id}?wait=0`)).body, { id: r.id, decision: 'deny', note: 'not now', kind: 'permission', stop: false, toolUseId: null, inputHash: inputHash(BASH_INPUT), interrupt: true });
  const p = (await e.hook('POST', '/hook/answer', asked(f.id, 'plan'))).body;
  e.desk.decideApproval(p.id, 'handback', '', { shownLength: 0 });
  assert.deepEqual((await e.hook('GET', `/hook/approval/${p.id}?wait=0`)).body, { id: p.id, decision: 'handback', note: '', kind: 'plan', stop: false, toolUseId: 'toolu_p1', inputHash: inputHash(PLAN_INPUT) });
  const g = await e.hook('POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', timeoutSec: 60, toolUseId: 'toolu_g1' });
  e.desk.decideApproval(g.body.id, 'deny', 'no', { shownLength: 0 });
  assert.deepEqual((await e.hook('GET', `/hook/approval/${g.body.id}?wait=0`)).body, { id: g.body.id, decision: 'deny', note: 'no', kind: 'gate', stop: false });
});

test('POST /api/approvals/:aid takes each kind\'s decision as the page sends it, and refuses what does not fit with a code', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  const q = (await e.hook('POST', '/hook/answer', asked(f.id, 'question'))).body;
  const length = e.desk.getApproval(q.id).length;
  const short = await e.api('POST', `/api/approvals/${q.id}`, { decision: 'answer', picks: [{ options: [1] }, { options: [0] }], shownLength: length - 1 });
  assert.deepEqual([short.status, short.body.code], [409, 'not_shown']);
  const misfit = await e.api('POST', `/api/approvals/${q.id}`, { decision: 'answer', picks: [{ options: [9] }, { options: [0] }], shownLength: length });
  assert.deepEqual([misfit.status, misfit.body.code], [400, 'bad_picks']);
  const allow = await e.api('POST', `/api/approvals/${q.id}`, { decision: 'allow', shownLength: length });
  assert.equal(allow.status, 400, 'a question takes no allow');
  const ok = await e.api('POST', `/api/approvals/${q.id}`, { decision: 'answer', picks: [{ options: [1] }, { options: [0] }], shownLength: length });
  assert.deepEqual([ok.status, ok.body.decision, ok.body.decidedBy, ok.body.picks], [200, 'answer', 'page', [{ options: [1], other: null }, { options: [0], other: null }]]);
  const p = (await e.hook('POST', '/hook/answer', asked(f.id, 'plan'))).body;
  const long = await e.api('POST', `/api/approvals/${p.id}`, { decision: 'reject', note: 'x'.repeat(4001), shownLength: 0 });
  assert.deepEqual([long.status, long.body.code, long.body.limit], [400, 'too_long', 4000], 'a plan\'s feedback is refused past its limit, never cut');
  const rej = await e.api('POST', `/api/approvals/${p.id}`, { decision: 'reject', note: 'x'.repeat(4000), shownLength: 0 });
  assert.deepEqual([rej.status, rej.body.note.length], [200, 4000]);
  const r = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  const deny = await e.api('POST', `/api/approvals/${r.id}`, { decision: 'deny', note: 'not now', interrupt: true, shownLength: 0 });
  assert.deepEqual([deny.status, deny.body.interrupt], [200, true]);
  // The gate's request takes allow or deny, as it did.
  const g = await e.hook('POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', timeoutSec: 60 });
  assert.equal((await e.api('POST', `/api/approvals/${g.body.id}`, { decision: 'handback', shownLength: 0 })).status, 400);
});

test('an answer\'s note is taken whole or refused, never cut: line breaks are made plain before its limit is counted', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  // 4200 code units as sent with CRLF, 3600 once each break is a line feed: within the plan's 4000.
  const crlf = 'abcde\r\n'.repeat(600);
  const p = (await e.hook('POST', '/hook/answer', asked(f.id, 'plan'))).body;
  const rej = await e.api('POST', `/api/approvals/${p.id}`, { decision: 'reject', note: crlf, shownLength: 0 });
  assert.deepEqual([rej.status, rej.body.note], [200, 'abcde\n'.repeat(600).trim()], JSON.stringify(rej.body).slice(0, 200));
  // Past the limit even with plain breaks: refused, as before.
  const q = (await e.hook('POST', '/hook/answer', asked(f.id, 'plan', { toolUseId: 'toolu_p2' }))).body;
  const long = await e.api('POST', `/api/approvals/${q.id}`, { decision: 'reject', note: 'abcde\r\n'.repeat(700), shownLength: 0 });
  assert.deepEqual([long.status, long.body.code, long.body.limit], [400, 'too_long', 4000]);
  // A permission's denial, 520 code units with CRLF and 390 without: within its 500.
  const r = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  const deny = await e.api('POST', `/api/approvals/${r.id}`, { decision: 'deny', note: 'ab\r\n'.repeat(130), shownLength: 0 });
  assert.deepEqual([deny.status, deny.body.note], [200, 'ab\n'.repeat(130).trim()]);
});

test('/hook/answer is a hook route like the others: a browser\'s Origin, or no hook header, is refused at the door', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  assert.equal((await e.hook('POST', '/hook/answer', asked(f.id, 'question'), { headers: { origin: 'http://evil.example' } })).status, 403);
  const bare = await fetch(`${e.base}/hook/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(asked(f.id, 'question')) });
  assert.equal(bare.status, 403);
  assert.equal(e.desk.pendingApprovals().length, 0);
});

test('/api/health says which kinds of answer are on and for how long; the row and the detail say what waits at the band (answering, answerable)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f], { config: { answer: { questions: true, timeoutSec: 90 } } });
  e.page();
  assert.deepEqual((await e.api('GET', '/api/health')).body.answer, { questions: true, plans: false, permissions: false, timeoutSec: 90 });
  const none = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.deepEqual([none.answering, none.answerable], [null, false]);
  const q = (await e.hook('POST', '/hook/answer', asked(f.id, 'question'))).body;
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.deepEqual([row.answering, row.answerable], [{ id: q.id, kind: 'question' }, true]);
  const detail = (await e.api('GET', `/api/sessions/${f.id}`)).body;
  assert.deepEqual([detail.answering, detail.answerable], [{ id: q.id, kind: 'question' }, true]);
  const heads = (await e.api('GET', '/api/overview')).body.approvals;
  assert.deepEqual(heads.map((h) => [h.kind, h.questions]), [['question', 2]]);
  const whole = (await e.api('GET', `/api/approvals/${q.id}`)).body;
  assert.deepEqual([whole.kind, typeof whole.command, whole.command === whole.text, whole.questions.length], ['question', 'string', true, 2], 'the page reads the whole text as it reads a command');
  // Without authentication the tower files no request whatever the policy says (no_auth): health says what the tower takes,
  // one answer for every reader, not the switches to be combined with `auth` (D46).
  const g = working();
  const open = await towerEnv(t, [g], { noAuth: true, config: { answer: { questions: true, plans: true, permissions: true, timeoutSec: 90 } } });
  const said = (await open.api('GET', '/api/health', undefined, {})).body;
  assert.deepEqual([said.auth, said.answer], [false, { questions: false, plans: false, permissions: false, timeoutSec: 90 }]);
});

test('a permission check waiting at the band is a question of the band, not the gate\'s approval (C4): its status is the permission prompt, the stop withdraws it, a directive goes after it is answered', async (t) => {
  const f = fake().prompt('테스트 돌려줘').tool('Bash', BASH_INPUT, { pending: true });
  const e = await towerEnv(t, [f]);
  e.page();
  const toolUseId = [...e.index.entries.get(f.id).session.pending.keys()][0];
  e.state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: toolUseId, mode: 'default' });
  e.state.appendEvent(f.id, { event: 'PermissionRequest', tool_name: 'Bash' });
  const r = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.deepEqual([row.status.state, row.status.reason, row.answering], ['needs_you', 'permission', { id: r.id, kind: 'permission' }]);
  assert.deepEqual(stopOf(row), { can: true, key: 'stop.where.band' });
  assert.equal(deliveryOf(row, 'now', { now: e.clock.t }).key, 'dl.now.answer.band');
  // The gate's own request still reads as the gate's approval.
  const g = await e.hook('POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', timeoutSec: 60 });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const both = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.deepEqual([both.status.state, both.status.reason], ['needs_you', 'approval']);
});

test('a stop reaches a request waiting at the band (C4): the session can be stopped, the request is settled stopped, and the hook is told so; a question in the terminal still cannot', async (t) => {
  const asking = fake().prompt('어떻게 할까요').tool('AskUserQuestion', Q_INPUT, { pending: true });
  const e = await towerEnv(t, [asking]);
  e.page();
  const before = await e.api('POST', `/api/sessions/${asking.id}/stop`, {});
  assert.deepEqual([before.status, before.body.code], [409, 'waits_terminal'], 'no request at the band: the question is the terminal\'s');
  const toolUseId = [...e.index.entries.get(asking.id).session.pending.keys()][0];
  const q = (await e.hook('POST', '/hook/answer', asked(asking.id, 'question', { toolUseId }))).body;
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === asking.id);
  assert.deepEqual([row.status.state, row.status.reason, row.answering?.kind], ['needs_you', 'question', 'question']);
  const stopped = await e.api('POST', `/api/sessions/${asking.id}/stop`, {});
  assert.equal(stopped.status, 201, JSON.stringify(stopped.body));
  assert.deepEqual([e.desk.getApproval(q.id).decision, e.desk.getApproval(q.id).stopped], ['deny', true]);
  const got = await e.hook('GET', `/hook/approval/${q.id}?wait=0`);
  assert.deepEqual([got.body.stop, got.body.toolUseId, got.body.kind], [true, toolUseId, 'question']);
});

test('the index settles a request answered elsewhere: a question whose call got its result; a permission check whose scope went on — not another scope\'s', async (t) => {
  const pendingQ = (o) => fake(o).prompt('어떻게 할까요').tool('AskUserQuestion', Q_INPUT, { pending: true });
  const f = pendingQ();
  const e = await towerEnv(t, [f]);
  e.page();
  const toolUseId = [...e.index.entries.get(f.id).session.pending.keys()][0];
  const q = (await e.hook('POST', '/hook/answer', asked(f.id, 'question', { toolUseId }))).body;
  await e.index.touch(f.id);
  assert.equal(e.desk.getApproval(q.id).decision, null, 'still waiting');
  // The transcript now holds the call's result: the human answered in the terminal, or pressed Esc.
  const done = fake({ id: f.id }).prompt('어떻게 할까요').tool('AskUserQuestion', Q_INPUT, { text: 'User answered: Blue' });
  writeTree(e.root, [done]);
  await e.index.touch(f.id);
  assert.deepEqual([e.desk.getApproval(q.id).decision, e.desk.getApproval(q.id).note], ['withdrawn', 'elsewhere']);
  // A permission check: the index notes it once, then a tool batch's end in its scope is the scope going on.
  const g = working();
  const h = await towerEnv(t, [g]);
  h.page();
  const main = (await h.hook('POST', '/hook/answer', asked(g.id, 'permission'))).body;
  const sub = (await h.hook('POST', '/hook/answer', asked(g.id, 'permission', { agentId: 'agent-7' }))).body;
  await h.index.touch(g.id);
  h.state.appendEvent(g.id, { event: 'PostToolBatch', agent_id: 'agent-9', tool_use_ids: [] });
  h.state.appendEvent(g.id, { event: 'SessionStart', source: 'compact' });
  await h.index.touch(g.id);
  assert.deepEqual([h.desk.getApproval(main.id).decision, h.desk.getApproval(sub.id).decision], [null, null], 'another subagent\'s batch moves neither, nor does a compaction');
  h.state.appendEvent(g.id, { event: 'PostToolBatch', tool_use_ids: [] });
  await h.index.touch(g.id);
  assert.deepEqual([h.desk.getApproval(main.id).decision, h.desk.getApproval(main.id).note, h.desk.getApproval(sub.id).decision], ['withdrawn', 'elsewhere', null]);
  h.state.appendEvent(g.id, { event: 'PostToolBatch', agent_id: 'agent-7', tool_use_ids: [] });
  await h.index.touch(g.id);
  assert.equal(h.desk.getApproval(sub.id).decision, 'withdrawn', 'its own scope\'s batch');
});

test('a permission check is settled against its scope as it stood when it was filed (S1): a move written right after filing settles it with no look between; one written before filing does not', async (t) => {
  for (const ev of [{ event: 'PostToolBatch', tool_use_ids: [] }, { event: 'Interrupt', source: 'user' }]) {
    const f = working();
    const e = await towerEnv(t, [f]);
    e.page();
    const r = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
    e.state.appendEvent(f.id, ev);                     // the human answered in the terminal, or pressed Esc, before the next look
    for (let i = 0; i < 3; i += 1) await e.index.tick();
    assert.deepEqual([e.desk.getApproval(r.id).decision, e.desk.getApproval(r.id).note], ['withdrawn', 'elsewhere'], `${ev.event} after filing`);
    const g = working();
    const h = await towerEnv(t, [g]);
    h.page();
    h.state.appendEvent(g.id, ev);                     // the scope's last move before the hook asked
    const r2 = (await h.hook('POST', '/hook/answer', asked(g.id, 'permission'))).body;
    for (let i = 0; i < 3; i += 1) await h.index.tick();
    await h.index.touch(g.id);
    assert.equal(h.desk.getApproval(r2.id).decision, null, `${ev.event} before filing`);
  }
});

test('a session that ends after a request was filed settles every waiting request of it as ended — a question and a plan too; a scope\'s own move and an Interrupt say elsewhere; a subagent\'s end settles nothing of the main scope (ENDED, F7, S2, L2, H-N1)', async (t) => {
  const kinds = { question: (f) => asked(f.id, 'question'), plan: (f) => asked(f.id, 'plan'), permission: (f) => asked(f.id, 'permission') };
  const table = [
    // [the event, the permission check's note, whether a question or a plan is settled by it]
    [{ event: 'PostToolBatch', tool_use_ids: [] }, 'elsewhere', false],
    [{ event: 'UserPromptSubmit', chars: 3 }, 'elsewhere', false],
    [{ event: 'Stop' }, 'elsewhere', false],
    [{ event: 'Interrupt', source: 'user' }, 'elsewhere', false],
    [{ event: 'StopFailure', error: 'overloaded' }, 'ended', true],
    [{ event: 'SessionEnd', reason: 'other' }, 'ended', true],
    // Only a resume ends what a session's earlier process left waiting. Startup, clear and fork start a new session id with
    // nothing waiting, and since 0.5.3 their hook runs in the background (D103), so its line can land after this
    // session's first request was filed: it must not end that request.
    [{ event: 'SessionStart', source: 'startup' }, null, false],
    [{ event: 'SessionStart', source: 'resume' }, 'ended', true],
    [{ event: 'SessionStart', source: 'clear' }, null, false],
    [{ event: 'SessionStart', source: 'fork' }, null, false],
    [{ event: 'SessionStart', source: 'compact' }, null, false],
    // A subagent's (it carries agent_id): its own end, not the session's — the main scope's requests wait on (H-N1).
    [{ event: 'StopFailure', error: 'overloaded', agent_id: 'agent-9' }, null, false],
    [{ event: 'SessionEnd', reason: 'other', agent_id: 'agent-9' }, null, false],
  ];
  for (const [ev, note, all] of table) {
    const f = working();
    const e = await towerEnv(t, [f]);
    e.page();
    const ids = {};
    for (const [kind, body] of Object.entries(kinds)) ids[kind] = (await e.hook('POST', '/hook/answer', body(f))).body.id;
    e.state.appendEvent(f.id, ev);
    await e.index.touch(f.id);
    const label = `${ev.event}${ev.source ? ` (${ev.source})` : ''}`;
    const got = (kind) => [e.desk.getApproval(ids[kind]).decision, e.desk.getApproval(ids[kind]).note];
    assert.deepEqual(got('permission'), note ? ['withdrawn', note] : [null, ''], `${label}: the permission check`);
    for (const kind of ['question', 'plan']) assert.deepEqual(got(kind), all ? ['withdrawn', 'ended'] : [null, ''], `${label}: the ${kind}`);
  }
});

test('which move came first after filing names how a permission check ended; a question\'s own result comes before the session\'s end; a session that ended before filing settles nothing (ENDED)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  const a = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  for (const ev of [{ event: 'PostToolBatch', tool_use_ids: [] }, { event: 'SessionEnd', reason: 'other' }]) e.state.appendEvent(f.id, ev);
  await e.index.touch(f.id);
  assert.deepEqual([e.desk.getApproval(a.id).decision, e.desk.getApproval(a.id).note], ['withdrawn', 'elsewhere'], 'answered in the terminal, then the session ended');
  const g = working();
  const h = await towerEnv(t, [g]);
  h.page();
  const b = (await h.hook('POST', '/hook/answer', asked(g.id, 'permission'))).body;
  for (const ev of [{ event: 'SessionEnd', reason: 'other' }, { event: 'SessionStart', source: 'resume' }, { event: 'UserPromptSubmit', chars: 5 }]) h.state.appendEvent(g.id, ev);
  await h.index.touch(g.id);
  assert.deepEqual([h.desk.getApproval(b.id).decision, h.desk.getApproval(b.id).note], ['withdrawn', 'ended'], 'the process ended, a new one took a prompt');
  // A question whose call got its result, then the session ended: answered in the terminal.
  const asking = fake().prompt('어떻게 할까요').tool('AskUserQuestion', Q_INPUT, { pending: true });
  const k = await towerEnv(t, [asking]);
  k.page();
  const toolUseId = [...k.index.entries.get(asking.id).session.pending.keys()][0];
  const q = (await k.hook('POST', '/hook/answer', asked(asking.id, 'question', { toolUseId }))).body;
  writeTree(k.root, [fake({ id: asking.id }).prompt('어떻게 할까요').tool('AskUserQuestion', Q_INPUT, { text: 'User answered: Blue' })]);
  k.state.appendEvent(asking.id, { event: 'SessionEnd', reason: 'other' });
  await k.index.touch(asking.id);
  assert.deepEqual([k.desk.getApproval(q.id).decision, k.desk.getApproval(q.id).note], ['withdrawn', 'elsewhere']);
  // The session's end written before the request: the request is this process's, nothing settles it.
  const m = working();
  const n = await towerEnv(t, [m]);
  n.page();
  n.state.appendEvent(m.id, { event: 'SessionEnd', reason: 'other' });
  n.state.appendEvent(m.id, { event: 'SessionStart', source: 'resume' });
  const ids = [];
  for (const kind of ['question', 'plan', 'permission']) ids.push((await n.hook('POST', '/hook/answer', asked(m.id, kind))).body.id);
  for (let i = 0; i < 2; i += 1) await n.index.tick();
  await n.index.touch(m.id);
  assert.deepEqual(ids.map((id) => n.desk.getApproval(id).decision), [null, null, null]);
});

test('an Interrupt in the main scope moves every scope, a subagent\'s moves only its own (S3, lead decision): whether a background subagent outlives an Esc is not measured, so a main Esc errs toward the terminal and grants nothing', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  const main = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  const sub = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission', { agentId: 'agent-7' }))).body;
  e.state.appendEvent(f.id, { event: 'Interrupt', source: 'user', agent_id: 'agent-7' });
  await e.index.touch(f.id);
  assert.equal(e.desk.getApproval(main.id).decision, null, 'a subagent\'s Interrupt does not settle the main scope\'s check');
  e.state.appendEvent(f.id, { event: 'Interrupt', source: 'user' });
  await e.index.touch(f.id);
  assert.deepEqual([e.desk.getApproval(sub.id).decision, e.desk.getApproval(sub.id).note], ['withdrawn', 'elsewhere'], 'the main Interrupt settles the subagent\'s waiting check');
  assert.deepEqual([e.desk.getApproval(main.id).decision, e.desk.getApproval(main.id).note], ['withdrawn', 'elsewhere']);
});

test('the mode before a plan is the later of the last call\'s, as the hooks wrote it, and the last prompt\'s that was not in plan mode', async (t) => {
  const f = fake().prompt('테스트를 돌려줘', { mode: 'default' }).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('통과했습니다.');
  const called = f.clock;
  f.tick(60_000).prompt('이제 고쳐줘', { mode: 'bypassPermissions' });
  const typed = Date.parse(f.records.at(-1).timestamp);
  f.tool('EnterPlanMode', {}, { text: 'Entered plan mode.' });
  /** The card's mode, with the hooks' line of a call under `mode` written at `ts`. */
  const before = async (s, mode, ts) => {
    const e = await towerEnv(t, [s]);
    e.page();
    e.state.appendEvent(s.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', mode, ts });
    const p = (await e.hook('POST', '/hook/answer', asked(s.id, 'plan', { mode: 'plan' }))).body;
    assert.equal(e.desk.getApproval(p.id).priorMode, e.index.priorModeOf(s.id));
    return e.desk.getApproval(p.id).priorMode;
  };
  assert.equal(await before(f, 'default', called), 'bypassPermissions', 'they switched it after that call');
  assert.equal(await before(f, 'acceptEdits', typed + 5000), 'acceptEdits', 'a call after their prompt');
  assert.equal(await before(f, 'acceptEdits', typed), 'acceptEdits', 'the same moment: a call follows the prompt it answers');
  assert.equal(await before(f, 'acceptEdits', null), 'acceptEdits', 'a line without a time is not older than the prompt for that');
  // What they typed in the middle of the turn names no mode: the prompt that named one is no newer for it.
  const steered = fake().prompt('고쳐줘', { mode: 'default' }).say('읽어 봅니다.');
  const said = steered.clock;
  steered.tick(60_000).raw({ type: 'attachment', timestamp: new Date(steered.clock).toISOString(), attachment: { type: 'queued_command', prompt: '먼저 계획해줘', origin: { kind: 'human' } } })
    .tool('EnterPlanMode', {}, { text: 'Entered plan mode.' });
  assert.equal(await before(steered, 'bypassPermissions', said), 'bypassPermissions');
  // A prompt written in plan mode says nothing of the mode before it, and does not hide the one that does.
  const planned = fake().prompt('README를 고쳐줘', { mode: 'bypassPermissions' }).end('고쳤습니다.').tick(60_000).prompt('계획부터', { mode: 'plan' });
  assert.equal(await before(planned, 'default', Date.parse(planned.records[0].timestamp) - 60_000), 'bypassPermissions');
  // A prompt's mode that is no word is none, and hides no call's.
  const odd = () => fake().prompt('고쳐줘', { mode: 'bypass permissions' }).tool('EnterPlanMode', {}, { text: 'Entered plan mode.' });
  assert.equal(await before(odd(), null, null), null);
  assert.equal(await before(odd(), 'acceptEdits', 1), 'acceptEdits');
});

test('a plan request carries the mode the tower last saw before plan mode; any request of a headless session says it is headless', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.page();
  for (const mode of ['acceptEdits', 'plan']) e.state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Read', tool_use_id: `r-${mode}`, mode });
  // A subagent's mode is its own: only the main turn's says what the session's plan came from (L4).
  e.state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r-sub', mode: 'bypassPermissions', agent_id: 'agent-3' });
  await e.index.touch(f.id);
  assert.equal(e.index.priorModeOf(f.id), 'acceptEdits');
  const p = (await e.hook('POST', '/hook/answer', asked(f.id, 'plan', { mode: 'plan' }))).body;
  assert.deepEqual([e.desk.getApproval(p.id).mode, e.desk.getApproval(p.id).priorMode], ['plan', 'acceptEdits']);
  // No hook spoke of a mode yet, and the session entered plan mode itself: the human's last prompt says what came before it.
  const own = fake().prompt('고쳐줘', { mode: 'acceptEdits' }).tool('EnterPlanMode', {}, { text: 'Entered plan mode.' });
  const o = await towerEnv(t, [own]);
  assert.deepEqual([o.index.facts(own.id).mode, o.index.priorModeOf(own.id)], ['plan', 'acceptEdits']);
  // A slash command that never reached the model is no prompt of theirs, whatever mode its record names.
  own.tick(1000).prompt('<command-name>/cost</command-name>', { mode: 'default' });
  own.raw({ type: 'user', timestamp: new Date(own.clock).toISOString(), message: { role: 'user', content: '<local-command-stdout>$0.12</local-command-stdout>' } });
  const local = await towerEnv(t, [own]);
  assert.deepEqual([local.index.facts(own.id).mode, local.index.priorModeOf(own.id)], ['plan', 'acceptEdits']);
  const g = fake().headless().prompt('run the tests').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const h = await towerEnv(t, [g]);
  h.page();
  const r = (await h.hook('POST', '/hook/answer', asked(g.id, 'permission'))).body;
  assert.equal(h.desk.getApproval(r.id).headless, true);
  const none = (await e.hook('POST', '/hook/answer', asked(f.id, 'permission'))).body;
  assert.equal(e.desk.getApproval(none.id).headless, false);
});
