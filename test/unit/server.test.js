import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const TOKEN = 'test-token-0123456789';

async function boot(t, build) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'));
  const index = new Index({ roots: [root], state, now: () => T0 + 10 * 60_000, isAlive: () => true });
  await index.scan();
  const tower = createTower({ index, state, webDir: WEB, token: TOKEN });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const port = tower.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const cookie = `centaur_token=${TOKEN}`;
  const api = (p, init = {}) => fetch(base + p, { ...init, headers: { cookie, ...(init.body ? { 'content-type': 'application/json', 'x-centaur': '1', origin: base } : {}), ...init.headers } });
  return { base, port, api, state, index, sessions, tower };
}
const one = () => [fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다')];

test('every API call requires the session cookie', async (t) => {
  const { base, api } = await boot(t, one);
  assert.equal((await fetch(`${base}/api/overview`)).status, 401);
  assert.equal((await fetch(`${base}/api/overview`, { headers: { cookie: 'centaur_token=wrong' } })).status, 401);
  const ok = await api('/api/overview');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).sessions.length, 1);
});

test('the auth link trades the token for an HttpOnly SameSite=Strict cookie', async (t) => {
  const { base } = await boot(t, one);
  const res = await fetch(`${base}/auth?token=${TOKEN}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /centaur_token=test-token-0123456789/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await fetch(`${base}/auth?token=nope`, { redirect: 'manual' })).status, 403);
});

test('requests whose Host is not loopback are refused (DNS rebinding)', async (t) => {
  const { port } = await boot(t, one);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/overview', headers: { host: 'evil.example.com', cookie: `centaur_token=${TOKEN}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 403);
});

test('a state-changing request from another origin is refused even with the cookie', async (t) => {
  const { api, sessions, state } = await boot(t, one);
  const id = sessions[0].id;
  const body = JSON.stringify({ text: 'rm -rf 를 실행해' });
  const cross = await api(`/api/sessions/${id}/directives`, { method: 'POST', body, headers: { origin: 'https://evil.example.com' } });
  assert.equal(cross.status, 403);
  const noMarker = await api(`/api/sessions/${id}/directives`, { method: 'POST', body, headers: { 'x-centaur': '' } });
  assert.equal(noMarker.status, 403);
  assert.deepEqual(state.listDirectives(id), []);
});

test('a directive queued through the API lands in the state directory and on the strip', async (t) => {
  const { api, sessions, state } = await boot(t, one);
  const id = sessions[0].id;
  const res = await api(`/api/sessions/${id}/directives`, { method: 'POST', body: JSON.stringify({ text: '테스트부터 돌려줘' }) });
  assert.equal(res.status, 201);
  assert.deepEqual(state.listDirectives(id).map((d) => [d.text, d.status]), [['테스트부터 돌려줘', 'pending']]);
  const overview = await (await api('/api/overview')).json();
  assert.equal(overview.sessions[0].directivesPending, 1);
  const { id: did } = await res.json();
  assert.equal((await api(`/api/sessions/${id}/directives/${did}`, { method: 'DELETE', headers: { 'x-centaur': '1' } })).status, 200);
  assert.deepEqual(state.listDirectives(id), []);
});

test('empty or oversized directives are rejected', async (t) => {
  const { api, sessions } = await boot(t, one);
  const id = sessions[0].id;
  assert.equal((await api(`/api/sessions/${id}/directives`, { method: 'POST', body: JSON.stringify({ text: '   ' }) })).status, 400);
  assert.equal((await api(`/api/sessions/${id}/directives`, { method: 'POST', body: JSON.stringify({ text: 'x'.repeat(5000) }) })).status, 400);
  assert.equal((await api(`/api/sessions/${id}/directives`, { method: 'POST', body: JSON.stringify({ text: 'x'.repeat(200_000) }) })).status, 413);
  assert.equal((await api('/api/sessions/nope/directives', { method: 'POST', body: JSON.stringify({ text: 'x' }) })).status, 404);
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

test('an approval request is listed and the decision is recorded for the hook to read', async (t) => {
  const { api, sessions, state, index } = await boot(t, one);
  const aid = state.requestApproval({ sessionId: sessions[0].id, tool: 'Bash', summary: 'git push --force origin main', rule: 'force-push' });
  await index.scan();
  const overview = await (await api('/api/overview')).json();
  assert.deepEqual([overview.approvals.length, overview.sessions[0].status.reason], [1, 'approval']);
  const res = await api(`/api/approvals/${aid}`, { method: 'POST', body: JSON.stringify({ decision: 'deny', note: '메인 브랜치입니다' }) });
  assert.equal(res.status, 200);
  assert.deepEqual([state.approvalDecision(aid).decision, state.approvalDecision(aid).note], ['deny', '메인 브랜치입니다']);
  assert.equal((await api(`/api/approvals/${aid}`, { method: 'POST', body: JSON.stringify({ decision: 'allow' }) })).status, 409);
  assert.equal((await api(`/api/approvals/${aid}`, { method: 'POST', body: JSON.stringify({ decision: 'maybe' }) })).status, 400);
});

test('raw records, search, seen and health are served', async (t) => {
  const { api, sessions } = await boot(t, one);
  const id = sessions[0].id;
  const raw = await (await api(`/api/sessions/${id}/raw?from=0&to=1`)).json();
  assert.deepEqual(raw.map((r) => r.record.type), ['user', 'assistant']);
  const hits = await (await api(`/api/search?q=${encodeURIComponent('리팩터링')}`)).json();
  assert.equal(hits[0].id, id);
  assert.equal((await api(`/api/sessions/${id}/seen`, { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await (await api('/api/overview')).json()).sessions[0].unread, false);
  const health = await (await api('/api/health')).json();
  assert.equal(health.sessions, 1);
  assert.equal((await api('/api/sessions/unknown')).status, 404);
});

test('index changes are pushed to connected browsers over SSE', async (t) => {
  const { api, index, tower } = await boot(t, one);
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

test('static files are served with a strict CSP and cannot escape the web directory', async (t) => {
  const { base, port } = await boot(t, one);
  const locked = await fetch(`${base}/`);
  assert.equal(locked.status, 401, 'the app shell is not served without the cookie');
  const page = await fetch(`${base}/`, { headers: { cookie: `centaur_token=${TOKEN}` } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/../package.json', headers: { cookie: `centaur_token=${TOKEN}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 404);
});
