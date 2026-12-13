// The tower's side of a stop (D85): the human's routes to ask for one and take it back, what a hook gets at its points
// (/hook/context's control, the gate's /hook/approval), what the index shows of it (row, detail, unreached) and the
// rest it sees (C19); and the presence of a hidden tab with notifications on (D90).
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
import { langKeys } from '../../web/js/i18n.js';

const { ko, en } = Object.fromEntries(Object.entries(langKeys()).map(([lang, keys]) => [lang, Object.fromEntries(keys.map((k) => [k, true]))]));

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A tower on a fake tree, its clock a little after the sessions' last records unless told: the sessions are at work. */
async function towerEnv(t, sessions, { at = Math.max(...sessions.map((s) => s.clock)) + 20_000, config = null, hooked = sessions } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: at };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  for (const s of hooked) state.appendEvent(s.id, { event: 'UserPromptSubmit', chars: 4 });
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', clock: () => clock.t });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const send = async (p, method, body, headers) => {
    const res = await fetch(`${base}${p}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return {
    root, state, desk, index, clock, sessions,
    api: (method, p, body, headers = { 'x-centaur-token': 'tok' }) => send(p, method, body, headers),
    hook: (method, p, body) => send(p, method, body, { 'x-centaur-hook': '1' }),
    rewrite: () => writeTree(root, sessions),
  };
}
// At work: its last record a tool's result, each call to the model one message (a tool call after narration would share its message).
const working = () => fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });
const stopPath = (id) => `/api/sessions/${id}/stop`;

test('session.stop: a working session with a hook seen gets a stop (201); asked again, the same one (200); the human\'s actor names it', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const first = await e.api('POST', stopPath(f.id), {});
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual([first.body.stop.status, first.body.stop.sessionId, typeof first.body.stop.by], ['armed', f.id, 'string']);
  const again = await e.api('POST', stopPath(f.id), {});
  assert.deepEqual([again.status, again.body.stop.id], [200, first.body.stop.id]);
  assert.deepEqual([(await e.api('POST', stopPath(f.id), {}, {})).status], [401], 'no credential: the door refuses before the route');
});

test('session.stop refuses with a code the page words: no hook seen, nothing to stop, a terminal question, an unknown session, an unsafe id', async (t) => {
  const quiet = working();
  const resting = fake().prompt('README를 고쳐줘').end('고쳤습니다.');
  const asking = fake().prompt('어떻게 할까요').tool('AskUserQuestion', { questions: [{ question: '어느 쪽?', header: '방향', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, { pending: true });
  const unsafe = fake({ id: '_unsafe-session' }).prompt('go').say('working');
  const e = await towerEnv(t, [quiet, resting, asking, unsafe], { hooked: [resting, asking] });
  const cases = [
    [quiet.id, 409, 'no_hook'],
    [resting.id, 409, 'nothing_to_stop'],
    [asking.id, 409, 'waits_terminal'],
    ['no-such-session', 404, 'unknown_session'],
    [unsafe.id, 400, 'unsafe_id'],
  ];
  for (const [id, status, code] of cases) {
    const res = await e.api('POST', stopPath(id), {});
    assert.deepEqual([res.status, res.body.code], [status, code], id);
    if (code !== 'unknown_session' && code !== 'unsafe_id') assert.equal(e.desk.stopState(id), null, `${code}: nothing armed`);
    for (const strings of [ko, en]) assert.ok(strings[`err.code.${code}`], `err.code.${code} is worded`);
  }
});

test('session.unstop: an armed stop is taken back; one a hook took is gone to the session (409); an unknown or finished one is not there (404)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  const missing = await e.api('DELETE', `${stopPath(f.id)}/not-that-one`);
  assert.deepEqual([missing.status, missing.body.code], [404, 'stop_unknown']);
  const back = await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`);
  assert.deepEqual([back.status, back.body], [200, { ok: true }]);
  assert.equal(e.desk.stopOf(f.id).status, 'cancelled');
  assert.equal((await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`)).body.code, 'stop_unknown');
  const next = (await e.api('POST', stopPath(f.id), {})).body.stop;
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PreToolUse', want: { control: true } });
  const late = await e.api('DELETE', `${stopPath(f.id)}/${next.id}`);
  assert.deepEqual([late.status, late.body.code], [409, 'already_applied']);
  for (const code of ['stop_unknown', 'already_applied']) for (const strings of [ko, en]) assert.ok(strings[`err.code.${code}`], code);
});

test('/hook/context: control.stop at a tool call, a tool batch\'s end, a permission check — the main session\'s applies it, a subagent\'s counts; never without want.control', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const ctx = (body) => e.hook('POST', '/hook/context', { sessionId: f.id, ...body });
  assert.deepEqual((await ctx({ via: 'PreToolUse', want: { control: true } })).body.control, { stop: null }, 'no stop: null');
  const { stop } = e.desk.armStop(f.id, { by: '페이지' });
  assert.deepEqual((await ctx({ via: 'PostToolBatch', want: { directives: false } })).body.control, { stop: null }, 'a hook that does not ask for it is not given it, and takes nothing');
  assert.equal(e.desk.stopState(f.id), 'armed');
  const agent = await ctx({ via: 'PostToolBatch', agentId: 'a1b2c3', want: { control: true } });
  assert.deepEqual(agent.body.control.stop, { id: stop.id, scope: 'agent' });
  assert.deepEqual([e.desk.stopState(f.id), e.desk.stopOf(f.id).agentHits], ['armed', 1]);
  const main = await ctx({ via: 'PermissionRequest', want: { control: true } });
  assert.deepEqual(main.body.control.stop, { id: stop.id, scope: 'main' });
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).appliedVia], ['applied', 'PermissionRequest']);
  assert.deepEqual((await ctx({ via: 'PreToolUse', want: { control: true } })).body.control.stop, { id: stop.id, scope: 'main' }, 'handed out again');
  // An agent id that is not a short string is no agent's.
  const odd = await ctx({ via: 'PostToolBatch', agentId: 'x'.repeat(201), want: { control: true } });
  assert.equal(odd.body.control.stop.scope, 'main');
});

test('/hook/context: while a stop is live no now item goes; at Stop the first turn-end item is held as stopped and the stop is told, then ended', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const now = e.desk.queueDirective(f.id, '테스트도 돌려줘');
  const end = e.desk.queueDirective(f.id, '끝나면 문서도', { when: 'turnEnd' });
  const { stop } = e.desk.armStop(f.id, { by: '페이지' });
  const batch = await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PostToolBatch', want: { directives: true, control: true } });
  assert.deepEqual([batch.body.directives, batch.body.control.stop.id], [[], stop.id]);
  assert.equal(e.desk.getDirective(f.id, now.id).status, 'pending', 'it goes with the human\'s next prompt');
  const atStop = await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'Stop', want: { directives: true, turnEnd: true, control: true }, ended: { by: 'stop' }, stopActive: false, endsOnQuestion: false });
  assert.deepEqual([atStop.body.directives, atStop.body.control.stop.id, atStop.body.held], [[], stop.id, [{ id: end.id, why: 'stopped' }]]);
  assert.deepEqual([e.desk.getDirective(f.id, end.id).status, e.desk.getDirective(f.id, end.id).heldWhy], ['held', 'stopped']);
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'stop']);
  // A hook of an older version asks for no control at Stop: the tower still does not hand out a turn-end item over a live stop.
  const g = working();
  const old = await towerEnv(t, [g]);
  const item = old.desk.queueDirective(g.id, '다음 프롬프트', { when: 'turnEnd' });
  old.desk.armStop(g.id, { by: '페이지' });
  const res = await old.hook('POST', '/hook/context', { sessionId: g.id, via: 'Stop', want: { directives: true }, stopActive: false, endsOnQuestion: false });
  assert.deepEqual([res.body.directives, old.desk.getDirective(g.id, item.id).heldWhy], [[], 'stopped']);
});

test('/hook/context: a turn end a hook reports ends the live stop (StopFailure, Interrupt with its words, a prompt after the stop was taken); a subagent never collects directives', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const ctx = (body) => e.hook('POST', '/hook/context', { sessionId: f.id, ...body });
  e.desk.armStop(f.id, { by: '페이지' });
  await ctx({ via: 'StopFailure', want: {}, ended: { by: 'stopFailure' } });
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'stopFailure']);
  e.desk.armStop(f.id, { by: '페이지' });
  await ctx({ via: 'Interrupt', want: {}, ended: { by: 'interrupt', source: 'user', reason: 'stop' } });
  assert.equal(e.desk.stopOf(f.id).endedBy, 'interrupt');
  assert.equal(e.desk.stoppedSince(f.id), true, 'an Esc of the user\'s is a stopped turn');
  e.desk.armStop(f.id, { by: '페이지' });
  await ctx({ via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  assert.equal(e.desk.stopState(f.id), 'armed', 'a prompt does not end a stop no hook took');
  await ctx({ via: 'PreToolUse', want: { control: true } });
  await ctx({ via: 'UserPromptSubmit', want: { control: true }, ended: { by: 'prompt' } });
  assert.equal(e.desk.stopOf(f.id).endedBy, 'prompt');
  // A report whose words do not belong to its point ends nothing.
  e.desk.armStop(f.id, { by: '페이지' });
  await ctx({ via: 'PostToolBatch', want: {}, ended: { by: 'stop' } });
  await ctx({ via: 'Stop', want: {}, ended: { by: 'interrupt' } });
  await ctx({ via: 'Stop', want: {}, ended: 'stop' });
  assert.equal(e.desk.stopState(f.id), 'armed');
  e.desk.cancelStop(f.id, e.desk.stopOf(f.id).id, {});
  e.desk.queueDirective(f.id, '서브에이전트에게는 가지 않는다');
  assert.deepEqual((await ctx({ via: 'PostToolBatch', agentId: 'a1', want: { directives: true, control: true } })).body.directives, []);
});

test('/hook/context: a session the tower does not show gets the empty answer it always got, with nothing armed for it', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const res = await e.hook('POST', '/hook/context', { sessionId: 'ghost-session', via: 'PreToolUse', want: { control: true } });
  assert.deepEqual([res.status, res.body], [200, { directives: [], northStar: null, watching: false, held: [] }]);
});

test('/hook/approval: with a stop live the gate files nothing — it is told to stop, and the stop is taken there; GET says stop only for a request a stop settled', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  e.desk.markWatching({ kind: 'page', id: 'page', label: '페이지' });
  const filed = await e.hook('POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', timeoutSec: 60 });
  assert.equal(filed.status, 201);
  const { stop } = e.desk.armStop(f.id, { by: '페이지' });
  const got = await e.hook('GET', `/hook/approval/${filed.body.id}?wait=0`);
  assert.deepEqual(got.body, { id: filed.body.id, decision: 'deny', note: '', stop: true });
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).appliedVia], ['applied', 'approval'], 'the hook that waited took it');
  const before = e.desk.recentApprovals(Infinity).length;
  const told = await e.hook('POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command: 'rm -rf build', rule: 'rm-recursive', agentId: 'a1', timeoutSec: 60 });
  assert.deepEqual([told.status, told.body.id, told.body.stop], [200, null, true]);
  assert.deepEqual([e.desk.pendingApprovals().length, e.desk.recentApprovals(Infinity).length, e.desk.stopOf(f.id).agentHits], [0, before, 1], 'nothing filed, nothing recorded');
  assert.equal(stop.id, e.desk.stopOf(f.id).id);
  // A human's denial whose reason reads "stopped" is a denial.
  const g = working();
  const h = await towerEnv(t, [g]);
  h.desk.markWatching({ kind: 'page', id: 'page', label: '페이지' });
  const req = await h.hook('POST', '/hook/approval', { sessionId: g.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', timeoutSec: 60 });
  h.desk.decideApproval(req.body.id, 'deny', 'stopped');
  assert.deepEqual((await h.hook('GET', `/hook/approval/${req.body.id}?wait=0`)).body, { id: req.body.id, decision: 'deny', note: 'stopped', stop: false });
});

test('the row and the detail carry the stop; armed with two more calls to the model in the transcript, it is not reaching the session — one more is not yet', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  const detail = async () => (await e.api('GET', `/api/sessions/${f.id}`)).body;
  const row = async () => (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.deepEqual([(await row()).stop, (await detail()).stop.status, (await detail()).stop.unreached], ['armed', 'armed', false]);
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  assert.equal((await detail()).stop.unreached, false, 'one batch may have been on its way');
  f.tool('Bash', { command: 'npm run lint' }, { text: 'ok' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  assert.equal((await detail()).stop.unreached, true);
});

test('applied by a report anyone could send, with two more calls to the model after it, the stop is not reaching the session either (review: applied is "the hook took it")', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PreToolUse', want: { control: true } });
  await e.index.scan();
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Bash', { command: 'npm run lint' }, { text: 'ok' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  const d = (await e.api('GET', `/api/sessions/${f.id}`)).body;
  assert.deepEqual([d.stop.status, d.stop.unreached, d.stop.seenAt], ['applied', true, null]);
});

test('the index sees the main turn rest: an armed stop ends, so the human\'s next turn is not cut at its first tool batch (C19, review 3); an applied one ends seen', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  f.end('끝났습니다.');
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).endedBy], ['ended', 'rest']);
  f.prompt('이번엔 테스트를 돌려줘').tool('Bash', { command: 'npm test' }, { text: 'ok' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  const next = await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  assert.deepEqual(next.body.control, { stop: null });
  // Applied, then the transcript shows the turn over: the stop ends seen.
  f.say('계속합니다.');
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  await e.api('POST', stopPath(f.id), {});
  await e.hook('POST', '/hook/context', { sessionId: f.id, via: 'PostToolBatch', want: { control: true } });
  f.end('멈췄습니다.');
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  const s = e.desk.stopOf(f.id);
  assert.deepEqual([s.status, s.endedBy, s.seenAt], ['ended', 'rest', e.clock.t]);
});

test('/api/presence: a hidden tab says so with notifications on — a notified beat; hidden without them it says nothing; otherwise a beat as before (D90)', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f], { config: { gate: { waitForNotified: true } } });
  assert.equal((await e.api('POST', '/api/presence', { hidden: true, notify: false })).status, 200);
  assert.deepEqual([e.desk.watchingAt, e.desk.notifiedAt, e.desk.watching()], [0, 0, false]);
  await e.api('POST', '/api/presence', { hidden: true, notify: true });
  assert.deepEqual([e.desk.watchingAt, e.desk.notifiedAt, e.desk.watching()], [0, e.clock.t, true]);
  const health = (await e.api('GET', '/api/health')).body;
  assert.deepEqual(health.watchers.map((w) => [w.kind, w.notified]), [['page', true]]);
  await e.api('POST', '/api/presence', { hidden: 'yes', notify: 1 });
  assert.equal(e.desk.watchingAt, e.clock.t, 'anything but true is not hidden: a beat in view');
  await e.api('POST', '/api/presence');
  assert.equal(e.desk.watchingAt, e.clock.t);
});
