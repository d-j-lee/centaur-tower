// The replay table: the requests that server.test.js and the r*-srv tests make, sent through the new door. Each one
// must answer as it did before the door existed — the same status and the fields those tests read — and the same
// for every actor that may make it: the page with the run token, the console with its credential, a terminal with
// its own. A tower built the old way (a `token` argument, as seven test files still do) answers the same again.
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
import { createAuth } from '../../src/server/auth.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const TOKEN = 'test-token-0123456789';
const one = () => [fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다')];
const json = { 'content-type': 'application/json' };

/** One tower per variant: how the caller proves who it is. */
async function boot(variant) {
  const root = tmpDir('centaur-claude-');
  const sessions = one();
  writeTree(root, sessions);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  let tower;
  let who;
  if (variant === 'legacy token') {
    tower = createTower({ index, state, desk, webDir: WEB, token: TOKEN });
    who = { 'x-centaur-token': TOKEN };
  } else {
    const auth = createAuth();
    tower = createTower({ index, state, desk, webDir: WEB, auth });
    if (variant === 'page') who = { 'x-centaur-token': auth.token };
    if (variant === 'console') who = { 'x-centaur-client': auth.mintConsole('관제 터미널').credential };
    if (variant === 'terminal') who = { 'x-centaur-client': auth.claim(auth.mintTicket('terminal', { label: 'WT' }).ticket, { peer: 'replay' }).credential };
  }
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  const port = tower.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const answer = async (res) => { const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ } return { status: res.status, body, headers: res.headers, text }; };
  const api = (p, init = {}) => fetch(base + p, { ...init, headers: { ...who, ...(init.body ? json : {}), ...init.headers } }).then(answer);
  const bare = (p, init = {}) => fetch(base + p, init).then(answer);
  const hook = (p, body, headers = {}) => fetch(base + p, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { 'x-centaur-hook': '1', ...(body ? json : {}), ...headers } }).then(answer);
  const raw = (p, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, headers: { ...who, ...headers } }, (res) => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('error', reject); req.end();
  });
  // A stream never ends: read the head of the answer and drop the connection.
  const stream = () => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/stream', headers: who }, (res) => { resolve({ status: res.statusCode, type: String(res.headers['content-type']).split(';')[0] }); req.destroy(); });
    req.on('error', reject); req.end();
  });
  return { api, bare, hook, raw, stream, base, desk, index, id: sessions[0].id, close: () => tower.close() };
}

const gate = (sessionId) => ({ sessionId, tool: 'Bash', command: 'git push -f origin main', rule: 'force-push', why: 'x', timeoutSec: 60 });
const post = (body) => ({ method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

/** [what, expected status, run → { status, fields }]: `fields` is what the original test reads from the answer. */
const TABLE = [
  ['overview', 200, async (c) => { const r = await c.api('/api/overview'); return [r.status, r.body.sessions.length]; }],
  ['overview without credentials', 401, async (c) => { const r = await c.bare('/api/overview'); return [r.status, r.body]; }],
  ['overview with a wrong token', 401, async (c) => [(await c.bare('/api/overview', { headers: { 'x-centaur-token': 'wrong' } })).status]],
  ['overview with the token in a cookie', 401, async (c) => [(await c.bare('/api/overview', { headers: { cookie: `centaur_token=${TOKEN}` } })).status]],
  ['app shell', 200, async (c) => { const r = await c.bare('/'); return [r.status, /script-src 'self'/.test(r.headers.get('content-security-policy')), r.headers.get('x-content-type-options'), r.text.includes('리팩터링')]; }],
  ['a module', 200, async (c) => [(await c.bare('/js/main.js')).status]],
  ['a path out of web/', 404, async (c) => [(await c.raw('/../package.json')).status]],
  ['a foreign Host', 403, async (c) => [(await c.raw('/api/overview', { host: 'evil.example.com' })).status]],
  ['a directive from another origin', 403, async (c) => [(await c.api(`/api/sessions/${c.id}/directives`, { ...post({ text: 'rm -rf' }), headers: { origin: 'https://evil.example.com' } })).status, c.desk.listDirectives(c.id).length]],
  ['a directive', 201, async (c) => { const r = await c.api(`/api/sessions/${c.id}/directives`, post({ text: '테스트부터 돌려줘' })); c.did = r.body.id; c.drev = r.body.rev; return [r.status, r.body.text, r.body.status, c.desk.listDirectives(c.id).map((d) => d.status)]; }],
  ['an empty directive', 400, async (c) => [(await c.api(`/api/sessions/${c.id}/directives`, post({ text: '   ' }))).status]],
  ['a directive too long', 400, async (c) => { const r = await c.api(`/api/sessions/${c.id}/directives`, post({ text: 'x'.repeat(4001) })); return [r.status, r.body]; }],
  ['a directive body too large', 413, async (c) => [(await c.api(`/api/sessions/${c.id}/directives`, post({ text: 'y'.repeat(100_000) }))).status]],
  ['a directive for nobody', 404, async (c) => { const r = await c.api('/api/sessions/nobody/directives', post({ text: 'x' })); return [r.status, r.body.code]; }],
  ['cancel the directive', 200, async (c) => { const r = await c.api(`/api/sessions/${c.id}/directives/${c.did}?rev=${c.drev}`, { method: 'DELETE' }); return [r.status, r.body]; }],
  // Cancelling bumped the item's revision: the second cancel names the current one, so what answers is the 404 for an item no longer editable.
  ['cancel it again', 404, async (c) => { const r = await c.api(`/api/sessions/${c.id}/directives/${c.did}?rev=${c.drev + 1}`, { method: 'DELETE' }); return [r.status, r.body]; }],
  ['session detail', 200, async (c) => { const r = await c.api(`/api/sessions/${c.id}`); return [r.status, r.body.northStarFull.source]; }],
  ['confirm with nothing pinned', 404, async (c) => { const r = await c.api(`/api/sessions/${c.id}/northstar/confirm`, post({})); return [r.status, r.body]; }],
  ['pin a north star', 200, async (c) => { const r = await c.api(`/api/sessions/${c.id}/northstar`, { method: 'PUT', body: JSON.stringify({ text: 'API 호환 유지' }) }); return [r.status, r.body.text, r.body.confirmed]; }],
  ['a north star too long', 400, async (c) => { const r = await c.api(`/api/sessions/${c.id}/northstar`, { method: 'PUT', body: JSON.stringify({ text: 'x'.repeat(2001) }) }); return [r.status, r.body]; }],
  ['confirm the pin', 200, async (c) => { const r = await c.api(`/api/sessions/${c.id}/northstar/confirm`, post({})); return [r.status, r.body.text]; }],
  ['confirm without credentials', 401, async (c) => [(await c.bare(`/api/sessions/${c.id}/northstar/confirm`, { method: 'POST' })).status]],
  ['approvals', 200, async (c) => { const r = await c.api('/api/approvals'); return [r.status, Object.keys(r.body).sort()]; }],
  ['decide one never asked', 409, async (c) => { const r = await c.api('/api/approvals/never-asked', post({ decision: 'allow' })); return [r.status, r.body]; }],
  ['decide with a wrong word', 400, async (c) => { const a = c.desk.requestApproval({ sessionId: c.id, tool: 'Bash', command: 'npm publish', rule: 'publish' }); c.aid = a.id; return [(await c.api(`/api/approvals/${a.id}`, post({ decision: 'maybe' }))).status]; }],
  ['decide', 200, async (c) => { const r = await c.api(`/api/approvals/${c.aid}`, post({ decision: 'deny', note: '메인 브랜치입니다', shownLength: 'npm publish'.length })); return [r.status, r.body.decision, r.body.note, c.desk.getApproval(c.aid).decision]; }],
  ['decide twice', 409, async (c) => { const r = await c.api(`/api/approvals/${c.aid}`, post({ decision: 'allow' })); return [r.status, r.body.code]; }],
  ['raw records', 200, async (c) => { const r = await c.api(`/api/sessions/${c.id}/raw?from=0&to=1`); return [r.status, r.body.map((x) => x.record.type)]; }],
  ['raw records of nobody', 404, async (c) => [(await c.api('/api/sessions/nobody/raw')).status]],
  ['a malformed path', 400, async (c) => [(await c.raw('/api/sessions/%E0%A4%A')).status]],
  ['search', 200, async (c) => { const r = await c.api(`/api/search?q=${encodeURIComponent('리팩터링')}`); return [r.status, r.body.hits[0].id === c.id, r.body.truncated]; }],
  ['seen', 200, async (c) => { const r = await c.api(`/api/sessions/${c.id}/seen`, post({})); const o = await c.api('/api/overview'); return [r.status, o.body.sessions[0].unread]; }],
  ['timeline', 200, async (c) => { const r = await c.api('/api/timeline?hours=6'); return [r.status, r.body.lanes.length, r.body.hours]; }],
  ['health', 200, async (c) => { const r = await c.api('/api/health'); return [r.status, r.body.sessions, r.body.policyChanged, r.body.watching, r.body.policy, r.body.state.writable]; }],
  ['an unknown session', 404, async (c) => [(await c.api('/api/sessions/unknown')).status]],
  ['presence', 200, async (c) => { const r = await c.api('/api/presence', post({})); return [r.status, r.body, c.desk.watching()]; }],
  ['presence with a list for a body', 400, async (c) => [(await c.api('/api/presence', post('[1]'))).status]],
  ['policy ack', 200, async (c) => { const r = await c.api('/api/policy/ack', post({})); return [r.status, r.body]; }],
  ['hook context', 200, async (c) => { c.desk.queueDirective(c.id, '테스트부터'); const r = await c.hook('/hook/context', { sessionId: c.id, via: 'PostToolBatch', want: { directives: true } }); return [r.status, r.body.directives.map((d) => d.text), r.body.watching]; }],
  ['hook context from a browser', 403, async (c) => [(await c.hook('/hook/context', { sessionId: c.id, via: 'Stop', want: {} }, { origin: 'https://evil.example.com' })).status]],
  ['hook context without the hook header', 403, async (c) => [(await c.bare('/hook/context', { method: 'POST', body: JSON.stringify({ sessionId: c.id }), headers: json })).status]],
  ['hook context with a bad id', 400, async (c) => [(await c.hook('/hook/context', { sessionId: '../etc', via: 'Stop', want: {} })).status]],
  ['hook context too large', 413, async (c) => [(await c.hook('/hook/context', { sessionId: c.id, via: 'Stop', want: {}, pad: 'y'.repeat(100_000) })).status]],
  ['a gate request, watched', 201, async (c) => { const r = await c.hook('/hook/approval', gate(c.id)); c.gid = r.body.id; return [r.status, r.body.watching, typeof r.body.expiresAt]; }],
  ['wait for it', 200, async (c) => { const r = await c.hook(`/hook/approval/${c.gid}?wait=10`); return [r.status, r.body.decision]; }],
  ['withdraw it', 200, async (c) => { const r = await c.hook(`/hook/approval/${c.gid}/withdraw`, { reason: 'timeout' }); return [r.status, r.body, c.desk.getApproval(c.gid).decision]; }],
  ['a gate request for nobody', 404, async (c) => { const r = await c.hook('/hook/approval', gate('ghost')); return [r.status, r.body]; }],
  ['a gate request too long', 413, async (c) => { const r = await c.hook('/hook/approval', { ...gate(c.id), command: 'x'.repeat(60_001) }); return [r.status, r.body.code, r.body.limit]; }],
  ['an old /open address', 404, async (c) => [(await c.bare(`/open/${'A'.repeat(32)}`, { redirect: 'manual' })).status]],
  ['the stream', 200, async (c) => { const r = await c.stream(); return [r.status, r.type]; }],
  ['the stream without credentials', 401, async (c) => [(await c.bare('/api/stream')).status]],
];

const results = new Map();

for (const variant of ['legacy token', 'page', 'console', 'terminal']) {
  test(`replay through the door as ${variant}: every request answers as the tests that made it expect`, async () => {
    const c = await boot(variant);
    try {
      const got = [];
      for (const [what, status, run] of TABLE) {
        const answer = await run(c);
        got.push([what, ...answer]);
        assert.equal(answer[0], status, `${variant}: ${what} → ${JSON.stringify(answer)}`);
      }
      results.set(variant, got);
    } finally { await c.close(); }
  });
}

test('every actor gets the same answers, field for field, as the tower built with a token argument', () => {
  const legacy = results.get('legacy token');
  assert.ok(legacy, 'the legacy run finished');
  for (const variant of ['page', 'console', 'terminal']) assert.deepEqual(results.get(variant), legacy, variant);
});
