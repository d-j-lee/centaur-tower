// The tower's routes for waking a resting session (D93; off by default, D94): the waiter's three routes, which take no
// token (D16) and speak only for sessions the tower shows; the human's — a new directive sent by waking, and an item
// already queued woken — refused before anything is made (design-wake §6.5) with a code the page words; the Stop's key
// that tells a continued turn (C17); and health's wake and launch (I4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk, WAKE_SETTLE_MS } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower, loadRoutes } from '../../src/server/http.js';
import { openPilot } from '../../src/store/pilotdesk.js';
import { routes as wakeRoutes, WAKE_HARD_SEC as ROUTE_HARD_SEC, POLL_MS as ROUTE_POLL_MS } from '../../src/server/routes/wake.js';
import { WAKE_HARD_SEC, POLL_MS } from '../../src/hooks/waiter.js';
import { langKeys } from '../../web/js/i18n.js';
import { WAKE_MIN_CLAUDE } from '../../src/core/version.js';
import { wakeText } from '../../src/core/wake.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { ko, en } = Object.fromEntries(Object.entries(langKeys()).map(([lang, keys]) => [lang, Object.fromEntries(keys.map((k) => [k, true]))]));
const ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const HUMANS = 'console,page,terminal';
const hex = () => crypto.randomBytes(16).toString('hex');

/**
 * A tower on a fake tree; the sessions rest, alive, on a Claude Code that wakes, with a hook seen — unless told.
 * pilot: with the autopilot's desk and journals for the tree's folder, as src/cli/tower.js opens them (`e.pilot`).
 */
async function towerEnv(t, sessions, { config = ON, hooked = sessions, handMs = 400, deepLinkHandler, pilot = false } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: Math.max(...sessions.map((s) => s.clock)) + 20_000 };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  for (const s of hooked) state.appendEvent(s.id, { event: 'UserPromptSubmit', ts: s.clock - 1_000 });
  const desk = new Desk({ state, clock: () => clock.t, limits: { wakeHandMs: handMs } });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const parts = pilot ? openPilot({ state, roots: [root], clock: () => clock.t }) : null;
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', clock: () => clock.t, ...(deepLinkHandler ? { deepLinkHandler } : {}), ...(parts ? { pilot: { desk: parts.desk, journals: parts.journals } } : {}) });
  parts?.desk.takeOwnership();
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const open = new Set();
  const polls = new Set();
  // Every waiter still waiting is let go and its poll answered before the server closes: a poll cut off by the close is
  // a failed request in whatever test left it.
  t.after(async () => { for (const w of open) desk.wakeDone(w, 'deadline'); await Promise.allSettled([...polls]); await srv.close(); });
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const send = async (p, method, body, headers) => {
    const res = await fetch(`${base}${p}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, text };
  };
  const hook = (method, p, body) => send(p, method, body, { 'x-centaur-hook': '1', 'x-centaur-hook-version': '0.5.0' });
  const e = {
    root, clock, state, desk, index, srv, open, sessions, pilot: parts,
    api: (method, p, body, headers = { 'x-centaur-token': 'tok' }) => send(p, method, body, headers),
    hook,
    rewrite: () => writeTree(root, sessions),
    /** A waiter arms for a session, as src/hooks/waiter.js does: its answer and its id. */
    arm: async (f, o = {}) => {
      const waiter = o.waiter ?? hex();
      const res = await hook('POST', '/hook/wake', { sessionId: f.id, waiter, endsOnQuestion: false, endKey: null, background: 0, ppid: 7000 + open.size, pid: 7001, hardSec: 43_500, ...o });
      if (res.status === 201) open.add(waiter);
      return { waiter, ...res };
    },
    /** A poll as the waiter makes it: the promise of its answer. */
    poll: (waiter, wait = 25_000) => { const p = hook('GET', `/hook/wake/${waiter}?wait=${wait}`); polls.add(p); return p; },
    /** Arms and starts polling: the poll's promise. */
    ready: async (f, o = {}) => {
      const armed = await e.arm(f, o);
      assert.equal(armed.status, 201, armed.text);
      const poll = e.poll(armed.waiter);
      for (let i = 0; i < 100 && !desk.wakeHanging(f.id); i += 1) await new Promise((r) => { setTimeout(r, 5); });
      return { ...armed, poll };
    },
  };
  return e;
}
const resting = (o = {}) => fake({ version: '2.1.346', ...o }).prompt('README를 고쳐줘').end('고쳤습니다.').live('idle');
const asks = () => fake({ version: '2.1.346' }).prompt('README를 고쳐줘').end('어느 쪽으로 할까요?').live('idle');
const dirs = (id) => `/api/sessions/${id}/directives`;
const worded = (code) => { for (const strings of [ko, en]) assert.ok(strings[`err.code.${code}`], `err.code.${code} is worded`); };

test('the routes: the waiter\'s three take the hook alone and no token (D16); the human\'s wake is an act of the human actors', async () => {
  const table = Object.fromEntries(wakeRoutes().map((r) => [`${r.method} ${r.path}`, [r.name, r.scope, [...r.actors].sort().join(','), r.remote]]));
  assert.deepEqual(table, {
    'POST /hook/wake': ['hook.wake.arm', 'hook', 'hook', true],
    'GET /hook/wake/:waiter': ['hook.wake.poll', 'hook', 'hook', true],
    'POST /hook/wake/:waiter/done': ['hook.wake.done', 'hook', 'hook', true],
    'POST /api/sessions/:id/directives/:did/wake': ['directive.wake', 'act', HUMANS, true],
  });
  // The registry takes them with every other module's.
  assert.ok((await loadRoutes()).some((r) => r.name === 'hook.wake.arm'));
  // The waiter's numbers, which the tower writes rather than imports (it loads no hook module).
  assert.deepEqual([ROUTE_HARD_SEC, ROUTE_POLL_MS], [WAKE_HARD_SEC, POLL_MS]);
});

test('a browser cannot reach the waiter\'s routes; a malformed arm or report is refused with a code, and an unknown waiter is a 404', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const port = e.srv.server.address().port;
  const fromPage = await fetch(`http://127.0.0.1:${port}/hook/wake`, { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'x-centaur-hook': '1', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(fromPage.status, 403);
  for (const [body, code] of [[{ sessionId: '../x', waiter: hex() }, 'unsafe_id'], [{ sessionId: f.id, waiter: 'not-hex' }, 'bad_waiter'], [{ sessionId: f.id }, 'bad_waiter']]) {
    const r = await e.hook('POST', '/hook/wake', body);
    assert.deepEqual([r.status, r.body.code], [400, code], JSON.stringify(body));
    worded(code);
  }
  const unknown = await e.poll(hex(), 10);
  assert.deepEqual([unknown.status, unknown.body.code], [404, 'unknown_waiter']);
  worded('unknown_waiter');
  assert.deepEqual([(await e.hook('GET', '/hook/wake/nothex?wait=1')).status], [400]);
  const { waiter } = await e.arm(f);
  const bad = await e.hook('POST', `/hook/wake/${waiter}/done`, { outcome: 'woke' });
  assert.deepEqual([bad.status, bad.body.code], [400, 'bad_outcome']);
  worded('bad_outcome');
  assert.deepEqual((await e.hook('POST', `/hook/wake/${waiter}/done`, { outcome: 'deadline' })).body, { ok: true });
  assert.deepEqual((await e.poll(waiter, 10)).body, { exit: 'deadline' });
});

test('off (D94, the default): an arm is told off and nothing is kept; health says so; a directive sent without waking is what it always was', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f], { config: null });
  const r = await e.arm(f);
  assert.deepEqual([r.status, r.body], [200, { exit: 'off' }]);
  assert.equal(e.desk.wakeWaiting(), 0);
  assert.equal(e.desk.wakeLast.size, 0, 'nothing kept of it either');
  const item = await e.api('POST', dirs(f.id), { text: '다음에 테스트도 돌려줘' });
  assert.equal(item.status, 201);
  assert.deepEqual(Object.keys(item.body).sort(), ['by', 'id', 'origin', 'queuedAt', 'rev', 'sessionId', 'status', 'text', 'via', 'when', 'attempts'].sort());
  const off = await e.api('POST', dirs(f.id), { text: '깨워서', wake: true });
  assert.deepEqual([off.status, off.body.code], [409, 'wake_off']);
  worded('wake_off');
  assert.equal(e.desk.listDirectives(f.id).length, 1, 'refused before an item was made');
  // The Stop's answer to its hook is what it always was.
  const ctx = await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, control: true }, ended: { by: 'stop' }, endsOnQuestion: false, endKey: 'a1b2c3d4e5f60718' });
  assert.deepEqual(Object.keys(ctx.body).sort(), ['control', 'directives', 'held', 'northStar', 'watching']);
  const health = (await e.api('GET', '/api/health')).body;
  assert.deepEqual(health.wake, { enabled: false, windowMinutes: 60, maxSessions: 8, waiting: 0, minClaude: WAKE_MIN_CLAUDE });
});

test('arming: an unknown session is told so; a known one gets its window, the poll time and a key; odd words are read as not known', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  assert.deepEqual((await e.arm({ id: '99999999-aaaa-4bbb-8ccc-000000000099' })).body, { exit: 'unknown_session' });
  const r = await e.arm(f, { endsOnQuestion: 'maybe', background: -3, ppid: 'x', hardSec: 0, endKey: 'NOTHEX' });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(Object.keys(r.body).sort(), ['key', 'pollMs', 'until']);
  assert.equal(r.body.pollMs, 25_000);
  const w = e.desk.wakeWaiters.get(r.waiter);
  assert.deepEqual([w.endsOnQuestion, w.background, w.ppid, w.endKey], [null, 0, null, null]);
  // A poll is answered under the key, with nothing to do.
  assert.deepEqual((await e.poll(r.waiter, 10)).body, { key: r.body.key, wake: null });
  assert.equal((await e.api('GET', '/api/health')).body.wake.waiting, 1);
});

test('a new directive sent by waking: refused before anything is made — off, not ready (with why), a question unconfirmed, not a now item; else handed to the waiter', async (t) => {
  const f = resting();
  const q = asks();
  const e = await towerEnv(t, [f, q]);
  // No waiter for this rest yet.
  const none = await e.api('POST', dirs(f.id), { text: '깨워서 보내', wake: true });
  assert.deepEqual([none.status, none.body.code, none.body.why], [409, 'wake_not_ready', 'not_armed']);
  worded('wake_not_ready');
  const late = await e.api('POST', dirs(f.id), { text: '턴 끝에', when: 'turnEnd', wake: true });
  assert.deepEqual([late.status, late.body.code], [400, 'wake_when']);
  worded('wake_when');
  assert.equal(e.desk.listDirectives(f.id).length, 0, 'nothing was made');
  // Its last reply asked a question: the human confirms they read it (D35).
  const wq = await e.ready(q, { endsOnQuestion: true });
  const unconfirmed = await e.api('POST', dirs(q.id), { text: '왼쪽으로', wake: true });
  assert.deepEqual([unconfirmed.status, unconfirmed.body.code, unconfirmed.body.ask], [409, 'wake_question', 'question']);
  worded('wake_question');
  assert.equal(e.desk.listDirectives(q.id).length, 0);
  const sent = await e.api('POST', dirs(q.id), { text: '왼쪽으로', wake: true, ack: true });
  assert.equal(sent.status, 201, sent.text);
  assert.deepEqual([sent.body.status, sent.body.via, sent.body.wakeAck], ['claimed', 'Wake', 'question']);
  const answer = (await wq.poll).body;
  assert.deepEqual(answer, { key: wq.body.key, wake: { items: [{ id: sent.body.id, text: '왼쪽으로' }], ack: 'question' } });
  // A plain rest needs no confirming.
  const wf = await e.ready(f);
  const plain = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  assert.equal(plain.status, 201, plain.text);
  assert.deepEqual((await wf.poll).body.wake.ack, null);
});

test('the hand-over waits for the waiter\'s next poll rather than refuse a wake between two polls (review-wake 8); with no poll, 409 lost and nothing made', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f], { handMs: 1_500 });
  const { waiter } = await e.arm(f);
  // Armed, no poll yet: the request waits, and the poll that comes takes it.
  const sending = e.api('POST', dirs(f.id), { text: '잠깐 사이에 보낸 글', wake: true });
  await new Promise((r) => { setTimeout(r, 100); });
  const poll = e.poll(waiter);
  const sent = await sending;
  assert.equal(sent.status, 201, sent.text);
  assert.deepEqual((await poll).body.wake.items.map((i) => i.text), ['잠깐 사이에 보낸 글']);
  // The handed waiter asks again (its answer lost on the way): the same, at once.
  assert.deepEqual((await e.poll(waiter)).body.wake.items.map((i) => i.text), ['잠깐 사이에 보낸 글']);
  const g = resting();
  const e2 = await towerEnv(t, [g], { handMs: 150 });
  await e2.arm(g);
  const lost = await e2.api('POST', dirs(g.id), { text: '아무도 묻지 않음', wake: true });
  assert.deepEqual([lost.status, lost.body.code, lost.body.why], [409, 'wake_not_ready', 'lost']);
  assert.equal(e2.desk.listDirectives(g.id).length, 0);
});

test('an item already queued can be sent by waking: rev, its status and its delivery time are checked as an edit is, then the same wake checks', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const queued = (await e.api('POST', dirs(f.id), { text: '쉬기 전에 넣은 글' })).body;
  const wakePath = `${dirs(f.id)}/${queued.id}/wake`;
  assert.deepEqual([(await e.api('POST', wakePath, {})).status, (await e.api('POST', wakePath, {})).body.code], [400, 'no_rev']);
  assert.deepEqual((await e.api('POST', wakePath, { rev: 9 })).body.code, 'stale');
  assert.deepEqual((await e.api('POST', wakePath, { rev: queued.rev })).body.why, 'not_armed', 'no waiter: not ready');
  const turnEnd = (await e.api('POST', dirs(f.id), { text: '턴 끝 글', when: 'turnEnd' })).body;
  assert.deepEqual((await e.api('POST', `${dirs(f.id)}/${turnEnd.id}/wake`, { rev: turnEnd.rev })).body.code, 'wake_when');
  const copied = (await e.api('POST', dirs(f.id), { text: '복사한 글', when: 'hold' })).body;
  const c = (await e.api('POST', `${dirs(f.id)}/${copied.id}/copied`, { rev: copied.rev })).body;
  assert.deepEqual((await e.api('POST', `${dirs(f.id)}/${copied.id}/wake`, { rev: c.rev })).body.code, 'wake_when');
  assert.equal((await e.api('POST', `${dirs(f.id)}/no-such-item/wake`, { rev: 1 })).status, 404);
  const w = await e.ready(f);
  const r = await e.api('POST', wakePath, { rev: queued.rev });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.status, r.body.via], ['claimed', 'Wake']);
  assert.deepEqual((await w.poll).body.wake.items.map((i) => i.id), [queued.id]);
  // On its way: not again, and not taken back (woken or claimed is as good as delivered for a cancel).
  const again = await e.api('POST', wakePath, { rev: r.body.rev });
  assert.deepEqual([again.status, again.body.code], [409, 'not_pending']);
  const cancel = await e.api('DELETE', `${dirs(f.id)}/${queued.id}?rev=${r.body.rev}`);
  assert.deepEqual([cancel.status, cancel.body.code], [409, 'already_delivered']);
  e.desk.confirmWake(f.id, { woke: new Set([queued.id]), turnTs: Date.now() * 2, resting: false });
  assert.equal(e.desk.getDirective(f.id, queued.id).status, 'woken');
  const cancelWoken = await e.api('DELETE', `${dirs(f.id)}/${queued.id}?rev=${r.body.rev}`);
  assert.deepEqual([cancelWoken.status, cancelWoken.body.code, cancelWoken.body.item?.status], [409, 'already_delivered', 'woken']);
});

test('a wake the human sent is a person\'s line in the session\'s account journal, as the directive was (D113)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f], { config: { ...ON, pilot: { enabled: true } }, pilot: true });
  const queued = (await e.api('POST', dirs(f.id), { text: '쉬기 전에 넣은 글' })).body;
  const w = await e.ready(f);
  const r = await e.api('POST', `${dirs(f.id)}/${queued.id}/wake`, { rev: queued.rev });
  assert.equal(r.status, 200, r.text);
  await w.poll;
  const id = e.pilot.desk.partitions()[0].id;
  assert.deepEqual(e.pilot.journals.get(id).recent().map((l) => [l.choice.action, l.trigger.ref, l.actor.label]), [['queue', queued.id, 'page'], ['wake', queued.id, 'page']]);
});

test('a new directive sent by waking is one person\'s line, a wake, with no queue line beside it; a wake refused before anything is made leaves none (D113)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f], { config: { ...ON, pilot: { enabled: true } }, pilot: true });
  const journal = () => e.pilot.journals.get(e.pilot.desk.partitions()[0].id).recent();
  const none = await e.api('POST', dirs(f.id), { text: '깨워서 보내', wake: true });
  assert.deepEqual([none.status, none.body.code], [409, 'wake_not_ready'], 'no waiter yet');
  assert.deepEqual(journal(), []);
  const w = await e.ready(f);
  const sent = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  assert.equal(sent.status, 201, sent.text);
  await w.poll;
  assert.deepEqual(journal().map((l) => [l.choice.action, l.trigger.ref, l.situation.facts.when, l.situation.facts.origin, l.situation.gauge.cls]), [['wake', sent.body.id, 'now', 'typed', 'reversible']]);
});

test('C19: a session with a stop armed is not woken — wake_not_ready, why stopping', async (t) => {
  const f = fake({ version: '2.1.346' }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).live('busy');
  const e = await towerEnv(t, [f]);
  e.desk.armStop(f.id);
  // The turn ended at rest with the stop still armed (its grace, C19): resting, but stopping.
  f.tick(2_000).end('끝냈습니다.');
  f.registry.status = 'idle';
  e.rewrite();
  await e.index.scan();
  await e.ready(f);
  assert.equal(e.index.wakeFor(f.id).why, 'stopping');
  const r = await e.api('POST', dirs(f.id), { text: '깨워서', wake: true });
  assert.deepEqual([r.status, r.body.code, r.body.why], [409, 'wake_not_ready', 'stopping']);
  assert.equal(e.desk.listDirectives(f.id).length, 0);
});

test('C17 through the routes: the Stop that hands out a directive closes its waiter by its key, before or after the arm; another Stop\'s waiter stays', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const key = 'a1b2c3d4e5f60718';
  const w = await e.ready(f, { endKey: key });
  e.desk.queueDirective(f.id, '이어서 문서도', { when: 'turnEnd' });
  const ctx = await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, turnEnd: true, control: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false, endKey: key });
  assert.equal(ctx.body.directives.length, 1, 'the Stop continued the turn');
  assert.deepEqual((await w.poll).body, { exit: 'continued' });
  // The next Stop's report first, handing nothing out: its waiter arms.
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, control: true }, ended: { by: 'stop' }, stopActive: true, endsOnQuestion: false, endKey: '0f0f0f0f0f0f0f0f' });
  assert.equal((await e.arm(f, { endKey: '0f0f0f0f0f0f0f0f' })).status, 201);
});

test('C17 on the same words through the routes: the continued turn\'s Stop and its waiter both say it followed a continuation (stop_hook_active)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const key = 'a1b2c3d4e5f60718';
  // S1 hands a turn-end item out, so the turn goes on; its waiter never armed.
  e.desk.queueDirective(f.id, '이어서 문서도', { when: 'turnEnd' });
  const s1 = await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, turnEnd: true, control: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false, endKey: key });
  assert.equal(s1.body.directives.length, 1);
  // The continued turn ends on the same words; its waiter arms before S2's report, as the waiter sends it (stopActive).
  e.clock.t += 5_000;
  const w2 = await e.arm(f, { endKey: key, stopActive: true });
  assert.equal(w2.status, 201, w2.text);
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, control: true }, ended: { by: 'stop' }, stopActive: true, endsOnQuestion: false, endKey: key });
  assert.equal(e.desk.liveWaiter(f.id)?.waiter, w2.waiter, 'the waiter of this rest stays');
  // A waiter that does not say is judged by the key alone, as before.
  const g = resting();
  const e2 = await towerEnv(t, [g]);
  e2.desk.queueDirective(g.id, '이어서 문서도', { when: 'turnEnd' });
  await e2.hook('POST', '/hook/context', { sessionId: g.id, via: 'Stop', want: { directives: true, turnEnd: true, control: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false, endKey: key });
  assert.deepEqual((await e2.arm(g, { endKey: key, stopActive: 'yes' })).body, { exit: 'continued' });
});

test('a newer turn closes the waiter: a hook point of the main session (the human\'s prompt), but no subagent\'s', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PostToolBatch', agentId: 'agent-7', want: { directives: true } });
  assert.notEqual(e.desk.wakeOf(f.id).waiter, null, 'a background subagent\'s batch is no new turn of the session');
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true } });
  assert.deepEqual((await w.poll).body, { exit: 'turn_started' });
});

test('a directive that cannot be written down keeps no hook point from being noted: a prompt closes the waiter, and a Stop\'s report tells its late waiter that a prompt came since; the directive goes once there is room', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const at = async (via, o = {}) => { const r = await e.hook('POST', '/hook/context', { sessionId: f.id, via, want: { directives: true, control: true }, ...o }); return [r.status, r.body.directives?.map((d) => d.text)]; };
  const w = await e.ready(f);
  e.desk.queueDirective(f.id, '테스트부터 돌려줘');
  const { write } = e.state;
  e.state.write = (id, name, ...rest) => { if (name === 'directives') throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); return write.call(e.state, id, name, ...rest); };
  assert.deepEqual(await at('UserPromptSubmit'), [200, []]);
  assert.deepEqual((await w.poll).body, { exit: 'turn_started' });
  assert.deepEqual(await at('Stop', { ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false, endKey: STOP_KEY }), [200, []]);
  assert.deepEqual(await at('UserPromptSubmit', { ended: { by: 'prompt' } }), [200, []]);
  assert.deepEqual((await e.arm(f, { endKey: STOP_KEY })).body, { exit: 'turn_started' });
  delete e.state.write;
  assert.deepEqual([await at('PostToolBatch'), await at('PostToolBatch')], [[200, ['테스트부터 돌려줘']], [200, []]]);
});

test('every other hook point of the main turn closes the waiter too (review-wake 2): a tool batch, a tool call, a permission check, an interrupt, the gate\'s request — no subagent\'s', async (t) => {
  for (const via of ['PostToolBatch', 'PreToolUse', 'PermissionRequest', 'Interrupt']) {
    const f = resting();
    const e = await towerEnv(t, [f]);
    const w = await e.ready(f);
    const ended = via === 'Interrupt' ? { ended: { by: 'interrupt', source: 'user' } } : {};
    await e.hook('POST', '/hook/context', { sessionId: f.id, via, agentId: 'agent-7', want: { directives: true }, ...ended });
    assert.notEqual(e.desk.wakeOf(f.id).waiter, null, `${via} of a subagent is no new turn of the session`);
    await e.hook('POST', '/hook/context', { sessionId: f.id, via, want: { directives: true, control: true }, ...ended });
    assert.deepEqual((await w.poll).body, { exit: 'turn_started' }, via);
  }
  // The gate files its request from a turn at work (nobody watches here: it is withdrawn at once, and the waiter still goes).
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  const gate = { sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', timeoutSec: 60 };
  assert.equal((await e.hook('POST', '/hook/approval', { ...gate, agentId: 'agent-7' })).status, 200);
  assert.notEqual(e.desk.wakeOf(f.id).waiter, null, 'a subagent\'s gate request is no new turn of the session');
  assert.equal((await e.hook('POST', '/hook/approval', gate)).status, 200);
  assert.deepEqual((await w.poll).body, { exit: 'turn_started' });
  assert.equal(e.index.wakeFor(f.id).why, 'not_armed');
});

test('moved, as the waiter asks (review-wake 20): a waiter whose Claude Code process the registry names for another session is closed by its poll', async (t) => {
  const f = resting();
  const g = resting().live('idle', { pid: 7123 });
  const e = await towerEnv(t, [f, g]);
  // After /clear the process runs g; the old session's waiter arms with it as its parent (no other waiter names it yet).
  const armed = await e.arm(f, { ppid: 7123 });
  assert.equal(armed.status, 201, armed.text);
  assert.deepEqual((await e.poll(armed.waiter, 10)).body, { exit: 'moved' });
  assert.equal(e.index.wakeFor(f.id).why, 'moved');
  // A waiter whose process runs its own session polls as any other.
  const own = await e.arm(g, { ppid: 7123 });
  assert.deepEqual((await e.poll(own.waiter, 10)).body, { key: own.body.key, wake: null });
});

test('the arm\'s race (lesson 10): the Stop\'s own last record, not read yet when its waiter arms, is read first — and is no newer turn', async (t) => {
  const f = fake({ version: '2.1.346' }).prompt('README를 고쳐줘').say('고치는 중입니다.').live('idle');
  const e = await towerEnv(t, [f]);
  // The turn's last answer is written, its Stop runs and its waiter arms — before the tower's next scan.
  f.tick(4_000).end('고쳤습니다.');
  e.rewrite();
  const stale = e.index.entries.get(f.id).session.lastAssistantTs;
  const w = await e.ready(f);
  const kept = e.desk.wakeWaiters.get(w.waiter).turnTs;
  assert.ok(kept > stale, `the arm read the transcript first: ${kept} > ${stale}`);
  e.clock.t += 2_000;
  await e.index.scan();
  assert.notEqual(e.desk.wakeOf(f.id).waiter, null, 'still waiting: the record it ended on is no newer turn');
  // Against the order: armed with the facts as last scanned, the same record is the Stop's own answer only within the
  // settle time (WAKE_SETTLE_MS); a next look that comes later reads it as a newer turn and closes the waiter.
  const g = fake({ version: '2.1.346' }).prompt('README를 고쳐줘').say('고치는 중입니다.').live('idle');
  const e2 = await towerEnv(t, [g]);
  g.tick(4_000).end('고쳤습니다.');
  e2.rewrite();
  e2.desk.armWake({ sessionId: g.id, waiter: hex(), endsOnQuestion: false, endKey: null, background: 0, ppid: 7100, pid: 7101, hardSec: 43_500 }, { ...e2.index.wakeArmFacts(g.id), policy: ON });
  e2.clock.t += WAKE_SETTLE_MS;
  await e2.index.scan();
  assert.equal(e2.desk.wakeOf(g.id).last?.outcome, 'turn_started');
});

test('W3\'s seams: a session whose question waits at the band, a turn cut by Esc, a session-level move — no wake, and the old waiter goes', async (t) => {
  // (1) A question at the band (D91, C4): the session asks — not a rest. Its earlier waiter went with the new turn.
  const f = resting();
  const e = await towerEnv(t, [f], { config: { ...ON, answer: { questions: true } } });
  const w = await e.ready(f);
  f.tick(3_000).prompt('질문해줘').tool('AskUserQuestion', { questions: [{ question: '어느 쪽?', header: '방향', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, { pending: true });
  e.rewrite();
  e.clock.t += 5_000;
  await e.index.scan();
  assert.deepEqual((await w.poll).body, { exit: 'turn_started' });
  const r = await e.api('POST', dirs(f.id), { text: '깨워서', wake: true });
  assert.deepEqual([r.status, r.body.code, r.body.why], [409, 'wake_not_ready', null], 'not a rest: the screen says why itself');
  // (2) Esc after the human typed (no Stop hook: the old waiter would judge the wrong turn's end, review-wake 2).
  const g = resting();
  const e2 = await towerEnv(t, [g]);
  const w2 = await e2.ready(g);
  await e2.hook('POST', '/hook/context', { sessionId: g.id, via: 'UserPromptSubmit', want: { directives: true } });
  assert.deepEqual((await w2.poll).body, { exit: 'turn_started' });
  g.tick(3_000).prompt('다른 걸 해줘').say('하는 중').tick(1_000).raw({ type: 'user', timestamp: new Date(g.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } });
  e2.rewrite();
  await e2.hook('POST', '/hook/context', { sessionId: g.id, via: 'Interrupt', ended: { by: 'interrupt', source: 'user' }, want: { control: true } });
  e2.clock.t += 5_000;
  await e2.index.scan();
  assert.equal(e2.index.wakeFor(g.id).why, 'interrupted');
  // (3) A session-level move (ENDED): a new process for the session, a failed turn — the waiter goes, nothing is handed.
  const h = resting();
  const e3 = await towerEnv(t, [h]);
  const w3 = await e3.ready(h);
  await e3.hook('POST', '/hook/context', { sessionId: h.id, via: 'SessionStart', ended: { by: 'start', source: 'clear' }, want: {} });
  assert.deepEqual((await w3.poll).body, { exit: 'turn_started' });
  const w4 = await e3.ready(h);
  await e3.hook('POST', '/hook/context', { sessionId: h.id, via: 'StopFailure', ended: { by: 'stopFailure' }, want: {} });
  assert.deepEqual((await w4.poll).body, { exit: 'turn_started' });
});

test('a restarted tower knows no waiter: the old one\'s poll is a 404, and it never arms again (D6, lead decision)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const { waiter } = await e.arm(f);
  const fresh = new Desk({ state: e.state, clock: () => e.clock.t });
  assert.equal(await fresh.pollWake(waiter, 10, { policy: ON }), null);
});

test('health carries wake and launch (I4): the policy and its limits, the waiters, the version it needs; whether this request is local, the platform, the link handler, the policy\'s off', async (t) => {
  const f = resting();
  let asked = 0;
  const e = await towerEnv(t, [f], { config: { ...ON, terminal: { launch: 'off' } }, deepLinkHandler: async (o) => { asked += 1; assert.equal(o.platform, process.platform); assert.equal(typeof o.run, 'function'); assert.equal(typeof o.exists, 'function'); return 'registered'; } });
  await e.ready(f);
  await new Promise((r) => { setTimeout(r, 20); });
  const h = (await e.api('GET', '/api/health')).body;
  assert.deepEqual(h.wake, { enabled: true, windowMinutes: 60, maxSessions: 8, waiting: 1, minClaude: WAKE_MIN_CLAUDE });
  assert.deepEqual(h.launch, { local: true, platform: os.platform(), handler: 'registered', off: true });
  assert.equal(asked, 1, 'asked once at the start, then every five minutes: not per request');
  // Without a handler check (none given), the handler is not known.
  const g = resting();
  const e2 = await towerEnv(t, [g]);
  assert.deepEqual((await e2.api('GET', '/api/health')).body.launch, { local: true, platform: os.platform(), handler: 'unknown', off: false });
  // A check that fails or says something else is not known either.
  const e3 = await towerEnv(t, [resting()], { deepLinkHandler: async () => { throw new Error('reg.exe timed out'); } });
  await new Promise((r) => { setTimeout(r, 20); });
  assert.equal((await e3.api('GET', '/api/health')).body.launch.handler, 'unknown');
});

test('runTower takes a link handler check of its own (I4): what health says of the handler can be fixed, the demo\'s too', async (t) => {
  const { runTower } = await import('../../src/cli/tower.js');
  const health = async (app) => (await (await fetch(`${app.base}/api/health`, { headers: { 'x-centaur-token': app.token } })).json()).launch;
  const settled = async (app, word) => { for (let i = 0; i < 100 && (await health(app)).handler !== word; i += 1) await new Promise((r) => { setTimeout(r, 10); }); return health(app); };
  const asked = [];
  const demo = await runTower({ port: 0, demo: true, home: tmpDir('centaur-home-'), quiet: true, log: () => {}, deepLinkHandler: async (o) => { asked.push(o.platform); return 'registered'; } });
  t.after(() => demo.stop());
  assert.equal((await settled(demo, 'registered')).handler, 'registered', 'the demo asks the check it was given');
  assert.deepEqual(asked, [process.platform]);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [resting()]);
  const real = await runTower({ port: 0, root: [root], home: tmpDir('centaur-home-'), quiet: true, log: () => {}, deepLinkHandler: async () => 'missing' });
  t.after(() => real.stop());
  assert.equal((await settled(real, 'missing')).handler, 'missing', 'so does a tower on real sessions, instead of this computer\'s');
});

// ── a newer turn against the settle window and the arm (W4-WAKE-1), the hand-over's own reason (W4-WAKE-3, S1), and an
// unconfirmed wake whose turn shows after all (F2) — through the tower, as the verifier's probes drove it ──────────────

const STOP_KEY = 'a1b2c3d4e5f60718';
/** The Stop's report as the hook sends it at a turn's end that hands nothing out (C17). */
const stopReport = (e, f, endKey = STOP_KEY) => e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, control: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false, endKey });

test('(a) a turn Claude Code opens by itself within the settle window, ending on a question, is no late answer of the waiter\'s: it closes, and the wake is refused (W4-WAKE-1)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f, { endsOnQuestion: false });
  e.clock.t += 1_500;
  f.wake('task', { taskId: 'b123', status: 'completed', summary: 'build failed' }).end('빌드가 실패했습니다. 다시 돌릴까요?');
  e.rewrite();
  await e.index.touch(f.id);
  assert.deepEqual((await w.poll).body, { exit: 'turn_started' });
  const wake = e.index.wakeFor(f.id);
  assert.deepEqual([wake.ready, wake.ask], [false, null]);
  const r = await e.api('POST', dirs(f.id), { text: '그래 다시 돌려', wake: true });
  assert.deepEqual([r.status, r.body.code], [409, 'wake_not_ready']);
  assert.equal(e.desk.listDirectives(f.id).length, 0, 'nothing made, nothing handed');
});

test('(a\') a turn Claude Code opened by itself before the waiter armed is never taken for the prompt its Stop answered: that turn\'s quick answer closes it (W4-WAKE-1)', async (t) => {
  // The notification's record is on disk and read when the waiter arms (no Stop report: the arm guard judges nothing).
  const f = resting();
  const e = await towerEnv(t, [f]);
  f.tick(500).wake('task', { taskId: 'b9', status: 'completed', summary: 'build failed' });
  e.rewrite();
  await e.index.touch(f.id);
  const w = await e.ready(f, { endsOnQuestion: false });
  assert.equal(e.desk.wakeWaiters.get(w.waiter).openTs, null, 'a notification opened the newest turn: no prompt to except');
  e.clock.t += 1_000;
  f.end('빌드가 실패했습니다. 다시 돌릴까요?');
  e.rewrite();
  await e.index.touch(f.id);
  assert.deepEqual((await w.poll).body, { exit: 'turn_started' });
  assert.equal(e.index.wakeFor(f.id).ready, false);
});

test('(b) the human types right after the turn ends, before its waiter arms: the Stop\'s report, then the prompt\'s hook point — that waiter is refused at arming (W4-WAKE-1)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  await stopReport(e, f);
  f.prompt('그럼 배포 스크립트도 봐줘');
  e.rewrite();
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  e.clock.t += 300;
  const armed = await e.arm(f, { endKey: STOP_KEY, endsOnQuestion: false });
  assert.deepEqual([armed.status, armed.body], [200, { exit: 'turn_started' }], 'the waiter ends with 0: nothing waits');
  e.clock.t += 2_000;
  f.end('스크립트를 봤습니다. 프로덕션에 바로 배포할까요?');
  e.rewrite();
  await e.index.touch(f.id);
  assert.equal(e.index.wakeFor(f.id).ready, false);
  const r = await e.api('POST', dirs(f.id), { text: '응', wake: true });
  assert.deepEqual([r.status, r.body.code], [409, 'wake_not_ready']);
});

test('the waiter\'s own Stop answer written late is still its own: a turn of one message — its prompt read, its only answer not yet — stays ready (W4-WAKE-1)', async (t) => {
  // The prompt is on disk and read when the waiter arms; the answer is written after (the race WAKE_SETTLE_MS is for).
  const f = resting();
  const e = await towerEnv(t, [f]);
  f.prompt('한 줄로 답해');
  e.rewrite();
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  await e.index.touch(f.id);
  await stopReport(e, f);
  const w = await e.ready(f, { endKey: STOP_KEY });
  e.clock.t += 1_000;
  f.end('네.');
  e.rewrite();
  await e.index.touch(f.id);
  assert.equal(e.desk.liveWaiter(f.id)?.waiter, w.waiter, 'still waiting: the answer is its own Stop\'s');
  assert.equal(e.index.wakeFor(f.id).ready, true);
  // The same for a turn the tower woke: the wake's reminder opened it, and its one answer comes late.
  const g = resting();
  const e2 = await towerEnv(t, [g]);
  g.tick(2_000).promptRaw(wakeText([{ id: 'dw1', text: '세금은 따로' }], null));
  e2.rewrite();
  await e2.index.touch(g.id);
  const w2 = await e2.ready(g);
  e2.clock.t += 1_000;
  g.end('나눴습니다.');
  e2.rewrite();
  await e2.index.touch(g.id);
  assert.equal(e2.desk.liveWaiter(g.id)?.waiter, w2.waiter, 'a woken turn\'s late answer is its own too');
});

test('after a hand-over the row says the waiter took the message (handed), and a second wake of the same session is refused with that why; the woken turn\'s Stop arms anew (W4-WAKE-3, S1)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  const sent = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  assert.equal(sent.status, 201, sent.text);
  await w.poll;
  assert.equal(e.index.wakeFor(f.id).why, 'handed');
  const again = await e.api('POST', dirs(f.id), { text: '하나 더', wake: true });
  assert.deepEqual([again.status, again.body.code, again.body.why], [409, 'wake_not_ready', 'handed']);
  // The woken turn opens and ends; its Stop's waiter arms: ready again.
  f.tick(2_000).promptRaw(wakeText([{ id: sent.body.id, text: '테스트부터 돌려줘' }], null)).end('돌렸습니다.');
  e.rewrite();
  await e.index.touch(f.id);
  assert.equal(e.index.wakeFor(f.id).why, 'handed', 'the woken turn closed the handed waiter as woke: still that turn\'s');
  await e.ready(f);
  assert.equal(e.index.wakeFor(f.id).ready, true);
});

test('an unconfirmed wake comes to woken once the index sees the turn after all — the waiter\'s woke line and a newer answer (F2, W4-WAKE-2)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  const sent = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  await w.poll;
  // A minute passes with no sign of a turn: unconfirmed.
  e.clock.t += 61_000;
  await e.index.touch(f.id);
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'unconfirmed');
  // The waiter's line says it woke with it, and a turn shows whose record the index does not read as the wake's.
  e.state.appendEvent(f.id, { event: 'Wait', phase: 'woke', ids: [sent.body.id] });
  f.tick(70_000).say('이어서 테스트를 돌립니다.').end('끝났습니다.');
  e.rewrite();
  await e.index.scan();
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'woken');
});

test('an unconfirmed wake stays unconfirmed when the turn that shows is the human\'s own: the waiter\'s woke line is there for every hand-over, so a later prompt is no sign of the woken turn (FA-2)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  const sent = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  await w.poll;
  // The waiter notes it woke with the item as it hands over, whether or not Claude Code acts on it.
  e.state.appendEvent(f.id, { event: 'Wait', phase: 'woke', ids: [sent.body.id] });
  e.clock.t += 61_000;
  await e.index.touch(f.id);
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'unconfirmed');
  // Twenty minutes on the human types in the terminal: their prompt's hook point, then the prompt and its answer.
  e.clock.t += 20 * 60_000;
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true } });
  f.tick(20 * 60_000).prompt('README 오타만 고쳐줘').end('고쳤습니다.');
  e.rewrite();
  await e.index.scan();
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'unconfirmed', 'the human\'s own turn says nothing of the wake');
  // Still the human's to send again or take back.
  const item = e.desk.getDirective(f.id, sent.body.id);
  const gone = await e.api('DELETE', `${dirs(f.id)}/${sent.body.id}?rev=${item.rev}`);
  assert.equal(gone.status, 200, gone.text);
});

test('a wake still on its way is not woken by the human\'s own turn inside the confirm time: their prompt\'s hook point and its answer say nothing of the wake, and it comes to unconfirmed for them to send again (FA-N1)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  const sent = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  await w.poll;
  e.state.appendEvent(f.id, { event: 'Wait', phase: 'woke', ids: [sent.body.id] });
  // Claude Code never opens the woken turn; twenty seconds on the human types in the terminal. Their prompt's hook point
  // and a tool call of their turn come before the transcript shows the prompt: the route tells the desk which was the
  // human's (noteHookPoint's via), so neither is taken for the woken turn.
  e.clock.t += 20_000;
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true } });
  e.clock.t += 1_000;
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PreToolUse', want: { directives: true, control: true } });
  await e.index.touch(f.id);
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'claimed', 'hook points of the human\'s turn, the transcript not written yet');
  f.tick(20_000).prompt('README 오타만 고쳐줘').end('고쳤습니다.');
  e.rewrite();
  await e.index.scan();
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'claimed', 'not woken: the page would say the words went by waking');
  e.clock.t += 61_000;
  await e.index.touch(f.id);
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'unconfirmed');
});

test('the woken turn\'s own prompt is not the human\'s: its UserPromptSubmit names the items its wake text carries, and with the waiter\'s word and its answer the item is woken though the transcript holds no record normalize reads as the wake (FA-N1, verifier probe D)', async (t) => {
  const f = resting();
  const e = await towerEnv(t, [f]);
  const w = await e.ready(f);
  const sent = await e.api('POST', dirs(f.id), { text: '테스트부터 돌려줘', wake: true });
  await w.poll;
  e.state.appendEvent(f.id, { event: 'Wait', phase: 'woke', ids: [sent.body.id] });
  e.clock.t += 2_000;
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'UserPromptSubmit', want: { directives: true, control: true }, ended: { by: 'prompt' }, wakeIds: [sent.body.id] });
  e.clock.t += 1_000;
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PreToolUse', want: { control: true } });
  // Claude Code wrote the reminder in a shape normalize does not read (a turn opened by a task-like record, the header not first).
  f.tick(3_000).raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: 'Background work finished.' }, origin: { kind: 'task-notification' }, turnOrigin: 'task-notification' }).end('테스트를 돌렸습니다.');
  e.rewrite();
  await e.index.scan();
  assert.equal(e.desk.getDirective(f.id, sent.body.id).status, 'woken');
});
