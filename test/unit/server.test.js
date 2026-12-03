import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const TOKEN = 'test-token-0123456789';

async function boot(t, build) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const tower = createTower({ index, state, desk, webDir: WEB, token: TOKEN });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const port = tower.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const api = (p, init = {}) => fetch(base + p, { ...init, headers: { 'x-centaur-token': TOKEN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });
  const hook = (p, body, headers = {}) => fetch(base + p, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { 'x-centaur-hook': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...headers } });
  return { base, port, api, hook, state, desk, index, sessions, tower };
}
const one = () => [fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다')];
const rawGet = (port, pathname, headers) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: pathname, headers }, (res) => { res.resume(); resolve(res.statusCode); });
  req.on('error', reject); req.end();
});

test('every API call requires the access token header', async (t) => {
  const { base, api } = await boot(t, one);
  assert.equal((await fetch(`${base}/api/overview`)).status, 401);
  assert.equal((await fetch(`${base}/api/overview`, { headers: { 'x-centaur-token': 'wrong' } })).status, 401);
  assert.equal((await fetch(`${base}/api/overview`, { headers: { cookie: `centaur_token=${TOKEN}` } })).status, 401, 'a cookie is not accepted: cookies leak across ports');
  const ok = await api('/api/overview');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).sessions.length, 1);
});

test('the app shell is public but carries no session data, and is locked down by CSP', async (t) => {
  const { base, port } = await boot(t, one);
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(!(await page.text()).includes('리팩터링'));
  assert.equal(await rawGet(port, '/../package.json', {}), 404);
  assert.equal((await fetch(`${base}/js/main.js`)).status, 200);
});

test('requests whose Host is not loopback are refused (DNS rebinding)', async (t) => {
  const { port } = await boot(t, one);
  assert.equal(await rawGet(port, '/api/overview', { host: 'evil.example.com', 'x-centaur-token': TOKEN }), 403);
  assert.equal(await rawGet(port, '/', { host: 'evil.example.com' }), 403);
});

test('a state-changing request from another origin is refused even with the token', async (t) => {
  const { api, sessions, desk } = await boot(t, one);
  const id = sessions[0].id;
  const cross = await api(`/api/sessions/${id}/directives`, { method: 'POST', body: JSON.stringify({ text: 'rm -rf 를 실행해' }), headers: { origin: 'https://evil.example.com' } });
  assert.equal(cross.status, 403);
  assert.deepEqual(desk.listDirectives(id), []);
});

test('a directive queued through the API is held by the desk and shown on the strip', async (t) => {
  const { api, sessions, desk } = await boot(t, one);
  const id = sessions[0].id;
  const res = await api(`/api/sessions/${id}/directives`, { method: 'POST', body: JSON.stringify({ text: '테스트부터 돌려줘' }) });
  assert.equal(res.status, 201);
  assert.deepEqual(desk.listDirectives(id).map((d) => [d.text, d.status]), [['테스트부터 돌려줘', 'pending']]);
  assert.equal((await (await api('/api/overview')).json()).sessions[0].directivesPending, 1);
  const { id: did } = await res.json();
  assert.equal((await api(`/api/sessions/${id}/directives/${did}?rev=1`, { method: 'DELETE' })).status, 200);
  assert.deepEqual([desk.listDirectives(id)[0].status, desk.pendingCount(id)], ['cancelled', 0]);
});

test('empty or oversized directives are rejected', async (t) => {
  const { api, sessions } = await boot(t, one);
  const id = sessions[0].id;
  const post = (text, sid = id) => api(`/api/sessions/${sid}/directives`, { method: 'POST', body: JSON.stringify({ text }) });
  assert.equal((await post('   ')).status, 400);
  assert.equal((await post('x'.repeat(5000))).status, 400);
  assert.equal((await post('x'.repeat(200_000))).status, 413);
  assert.equal((await post('x', 'nope')).status, 404);
});

test('the north star can be pinned and comes back in the session detail', async (t) => {
  const { api, sessions } = await boot(t, one);
  const id = sessions[0].id;
  const before = await (await api(`/api/sessions/${id}`)).json();
  assert.deepEqual([before.northStarFull.text, before.northStarFull.source], ['결제 모듈을 리팩터링해줘', 'first-prompt']);
  assert.equal((await api(`/api/sessions/${id}/northstar`, { method: 'PUT', body: JSON.stringify({ text: 'API 호환을 유지하며 결제 모듈 리팩터링' }) })).status, 200);
  const after = await (await api(`/api/sessions/${id}`)).json();
  assert.deepEqual([after.northStarFull.text, after.northStarFull.source], ['API 호환을 유지하며 결제 모듈 리팩터링', 'human']);
});

test('an approval is listed, shows the whole command, and can be decided exactly once', async (t) => {
  const { api, sessions, desk } = await boot(t, one);
  const command = `echo ${'x'.repeat(1200)} && git push --force origin main`;
  const a = desk.requestApproval({ sessionId: sessions[0].id, tool: 'Bash', command, rule: 'force-push', why: '원격 이력을 덮어씁니다' });
  const overview = await (await api('/api/overview')).json();
  assert.deepEqual([overview.approvals.length, overview.sessions[0].status.reason], [1, 'approval']);
  assert.equal(overview.approvals[0].command, command, 'nothing is clipped from what the human is asked to approve');
  const res = await api(`/api/approvals/${a.id}`, { method: 'POST', body: JSON.stringify({ decision: 'deny', note: '메인 브랜치입니다' }) });
  assert.equal(res.status, 200);
  assert.deepEqual([desk.getApproval(a.id).decision, desk.getApproval(a.id).note], ['deny', '메인 브랜치입니다']);
  assert.equal((await api(`/api/approvals/${a.id}`, { method: 'POST', body: JSON.stringify({ decision: 'allow' }) })).status, 409);
  assert.equal((await api(`/api/approvals/${a.id}`, { method: 'POST', body: JSON.stringify({ decision: 'maybe' }) })).status, 400);
});

test('raw records, search, seen, timeline and health are served', async (t) => {
  const { api, sessions } = await boot(t, one);
  const id = sessions[0].id;
  const raw = await (await api(`/api/sessions/${id}/raw?from=0&to=1`)).json();
  assert.deepEqual(raw.map((r) => r.record.type), ['user', 'assistant']);
  assert.equal((await (await api(`/api/search?q=${encodeURIComponent('리팩터링')}`)).json()).hits[0].id, id);     // { hits, truncated } since round 5 (S7); this line used to index a bare list
  assert.equal((await api(`/api/sessions/${id}/seen`, { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await (await api('/api/overview')).json()).sessions[0].unread, false);
  assert.equal((await (await api('/api/timeline?hours=6')).json()).lanes.length, 1);
  const health = await (await api('/api/health')).json();
  assert.deepEqual([health.sessions, health.policyChanged, health.watching], [1, false, false]);
  assert.equal((await api('/api/sessions/unknown')).status, 404);
});

test('index changes are pushed over SSE to an authenticated stream', async (t) => {
  const { api, base, index, tower } = await boot(t, one);
  assert.equal((await fetch(`${base}/api/stream`)).status, 401);
  const res = await api('/api/stream');
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await read(), /event: hello/);
  assert.equal(tower.clients(), 1);
  index.emit('change', ['abc']);
  assert.match(await read(), /event: change\ndata: \{"ids":\["abc"\]\}/);
  await reader.cancel();
});

test('a visible tab reports presence, and that is what "watching" means', async (t) => {
  const { api, desk } = await boot(t, one);
  assert.equal(desk.watching(), false);
  assert.equal((await api('/api/presence', { method: 'POST', body: '{}' })).status, 200);
  assert.equal(desk.watching(), true);
});

test('a changed policy file is reported until the human acknowledges it', async (t) => {
  const { api, state } = await boot(t, one);
  const fs = await import('node:fs');
  fs.mkdirSync(state.home, { recursive: true });
  fs.writeFileSync(state.configFile(), JSON.stringify({ gate: { enabled: false } }));
  assert.equal((await (await api('/api/health')).json()).policyChanged, true);
  assert.equal((await api('/api/policy/ack', { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await (await api('/api/health')).json()).policyChanged, false);
});

test('hook endpoints refuse anything that looks like a browser', async (t) => {
  const { hook, base, sessions } = await boot(t, one);
  const body = { sessionId: sessions[0].id, via: 'Stop', want: { directives: true } };
  assert.equal((await hook('/hook/context', body, { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await fetch(`${base}/hook/context`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })).status, 403);
  assert.equal((await hook('/hook/context', body)).status, 200);
});

test('a hook collects pending directives and the pinned north star once', async (t) => {
  const { hook, desk, sessions } = await boot(t, one);
  const id = sessions[0].id;
  desk.queueDirective(id, '테스트부터 돌려줘');
  desk.setNorthStar(id, 'API 호환 유지');
  const first = await (await hook('/hook/context', { sessionId: id, via: 'PostToolUse', want: { directives: true, northStar: true } })).json();
  assert.deepEqual([first.directives.map((d) => d.text), first.northStar.text], [['테스트부터 돌려줘'], 'API 호환 유지']);
  const second = await (await hook('/hook/context', { sessionId: id, via: 'Stop', want: { directives: true } })).json();
  assert.deepEqual([second.directives, second.northStar], [[], null]);
  assert.equal((await hook('/hook/context', { sessionId: '../etc', via: 'Stop', want: {} })).status, 400);
});

test('a gate request waits for the human only while someone is watching', async (t) => {
  const { hook, api, desk, sessions } = await boot(t, one);
  const req = { sessionId: sessions[0].id, tool: 'Bash', command: 'git push -f origin main', rule: 'force-push', why: 'x', timeoutSec: 60 };
  const unwatched = await (await hook('/hook/approval', req)).json();
  assert.deepEqual([unwatched.watching, unwatched.id, desk.pendingApprovals().length], [false, null, 0]);
  await api('/api/presence', { method: 'POST', body: '{}' });
  const watched = await (await hook('/hook/approval', req)).json();
  assert.equal(watched.watching, true);
  const waiting = hook(`/hook/approval/${watched.id}?wait=4000`);
  await api(`/api/approvals/${watched.id}`, { method: 'POST', body: JSON.stringify({ decision: 'allow' }) });
  assert.equal((await (await waiting).json()).decision, 'allow');
});

test('a hook that gives up withdraws its request so nothing stays pending', async (t) => {
  const { hook, api, desk, sessions } = await boot(t, one);
  await api('/api/presence', { method: 'POST', body: '{}' });
  const { id } = await (await hook('/hook/approval', { sessionId: sessions[0].id, tool: 'Bash', command: 'npm publish', rule: 'publish', timeoutSec: 60 })).json();
  assert.equal((await (await hook(`/hook/approval/${id}?wait=10`)).json()).decision, null);
  assert.equal((await hook(`/hook/approval/${id}/withdraw`, { reason: 'timeout' })).status, 200);
  assert.deepEqual([desk.pendingApprovals().length, desk.getApproval(id).decision], [0, 'withdrawn']);
});
