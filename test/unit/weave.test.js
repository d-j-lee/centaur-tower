// The touch link over real HTTP, both ends on this machine. A Node client stands for Weave's main process.
// A fresh Agent cannot pick up a link. The page has only its ordinary run token and sees no link credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { T0, tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower, loadRoutes } from '../../src/server/http.js';
import { runTower } from '../../src/cli/tower.js';

const OFF = { connected: false, projects: [], pending: null, last: null, at: null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const valid = (over = {}) => ({
  ref: randomUUID(), rev: randomUUID(), label: '한글 작업', provider: 'claude', phase: 'busy', activity: 'monitor',
  signal: 'tool', lane: 'check', until: null, changes: 0, more: 0, tasks: 0, workers: 0, reserved: 0, secondary: [], ...over,
});
const target = ({ ref, rev }, view = 'attention') => ({ ref, rev, view });
const rejected = (response, status, code) => {
  assert.equal(response.status, status, response.body?.code);
  if (code) assert.equal(response.body.code, code);
};
function agentFor(t) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  return agent;
}

async function boot(t, { bind = '127.0.0.1', ...opts } = {}) {
  const time = { now: T0 };
  const clock = () => time.now;
  const state = new State(tmpDir('centaur-weave-'), clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots: [], state, desk, now: clock });
  const logs = [];
  const tower = createTower({ index, state, desk, clock, log: (...a) => logs.push(a.join(' ')), webDir: 'web', ...opts });
  t.after(() => tower.close());
  await tower.ready;
  tower.server.listen(0, bind);
  await once(tower.server, 'listening');
  const port = tower.server.address().port;
  const host = bind === '0.0.0.0' ? '127.0.0.1' : bind;
  const base = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
  const auth = tower.auth;
  const agent = agentFor(t);
  const request = (method, path, body, headers, connection = false, pause = null) => new Promise((resolve, reject) => {
    const bytes = Buffer.isBuffer(body) ? body : body === undefined ? null : Buffer.from(JSON.stringify(body));
    const json = bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {};
    const req = http.request(base + path, { method, agent: connection, headers: { ...json, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(text), headers: res.headers }); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    if (pause) { req.flushHeaders(); pause.finish = () => req.end(bytes); }
    else req.end(bytes);
  });
  const page = (method, suffix = '', body = method === 'GET' ? undefined : {}, extra = {}, pause) => request(method, '/api/weave' + suffix, body,
    { 'x-centaur-token': auth.token, ...(method === 'GET' ? {} : { origin: base }), ...extra }, false, pause);
  const read = async () => (await page('GET')).body;
  const open = (project, view) => page('POST', '/open', target(project, view));
  const offer = async () => {
    const r = await page('POST', '/offer');
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.deepEqual(Object.keys(r.body).sort(), ['code', 'expires']);
    const [ver, where, secret, rest] = r.body.code.split('.');
    assert.deepEqual([ver, where, rest, r.body.expires], ['CT1', String(port), undefined, clock() + 120_000]);
    assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
    return secret;
  };
  const client = (op, key, body = {}, connection = agent, extra = {}, pause) =>
    request('POST', '/api/weave/' + op, body, { 'x-centaur-weave': key, ...extra }, connection, pause);
  const pair = async (connection = agent) => {
    const code = await offer();
    const r = await client('pair', code, {}, connection);
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.body.version, 1);
    assert.match(r.body.token, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(r.body.token, code);
    assert.ok(createHash('sha256').update(r.body.token).digest('base64url') === code, 'the issuing tower holds the pinned token');
    assert.deepEqual(Object.keys(r.body).sort(), ['token', 'version']);
    return r.body.token;
  };
  const sync = async (token, projects, ack) => {
    const r = await client('sync', token, { projects, ack });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(r.body), ['command']);
    return r.body.command;
  };
  const health = async (headers = { 'x-centaur-token': auth.token }) => (await request('GET', '/api/health', undefined, headers)).body;
  return { time, tower, auth, port, base, logs, agent, request, page, client, offer, pair, open, sync, read, health };
}

test('the link has seven local routes, separating the page from the three requests carrying only a Weave key', async () => {
  const routes = (await loadRoutes()).filter((r) => r.path.startsWith('/api/weave'));
  const local = (kind, scope) => [[kind], scope, false];
  assert.deepEqual(Object.fromEntries(routes.map((r) => [`${r.method} ${r.path}`, [r.actors, r.scope, r.remote]])), {
    'GET /api/weave': local('page', 'read-sensitive'),
    'POST /api/weave/offer': local('page', 'admin'),
    'POST /api/weave/open': local('page', 'act'),
    'DELETE /api/weave': local('page', 'admin'),
    'POST /api/weave/pair': local('anonymous', 'admin'),
    'POST /api/weave/sync': local('anonymous', 'act'),
    'POST /api/weave/leave': local('anonymous', 'act'),
  });
});

test('the page sees the capability only for a direct local, authenticated, non-demo tower', async (t) => {
  const b = await boot(t);
  assert.deepEqual((await b.health()).weave, { available: true });
  assert.equal((await b.health()).demo, false);
  assert.deepEqual(await b.read(), OFF);
  for (const opts of [{ noAuth: true }, { demo: true }, { allowHosts: ['tunnel.invalid'] }, { bind: '0.0.0.0' }]) {
    const other = await boot(t, opts);
    const health = await other.health();
    assert.deepEqual([health.weave, health.demo], [{ available: false }, !!opts.demo]);
    for (const [method, suffix] of [['GET', ''], ['DELETE', ''], ['POST', '/offer'], ['POST', '/open']]) {
      rejected(await other.page(method, suffix), 403, opts.noAuth || opts.demo ? 'weave_unavailable' : 'loopback_only');
    }
    for (const op of ['pair', 'sync', 'leave']) rejected(await other.client(op, 'a'.repeat(43)), 403);
  }
  for (const kind of ['terminal', 'console']) {
    const credentials = kind === 'terminal' ? b.auth.claim(b.auth.mintTicket(kind).ticket) : b.auth.mintConsole();
    const headers = { 'x-centaur-client': credentials.credential };
    assert.deepEqual((await b.health(headers)).weave, { available: false });
    for (const [method, suffix] of [['GET', ''], ['DELETE', ''], ['POST', '/offer'], ['POST', '/open'], ['POST', '/pair'], ['POST', '/sync'], ['POST', '/leave']]) {
      rejected(await b.request(method, '/api/weave' + suffix, method === 'GET' ? undefined : {}, headers), 403, 'not_allowed');
    }
  }
  rejected(await b.request('GET', '/api/weave', undefined, {}), 401);
  rejected(await b.request('POST', '/api/weave/offer', {}, { 'x-centaur-token': b.auth.token }), 403, 'origin_refused');
  for (const headers of [{ origin: 'https://other.invalid' }, { origin: 'null' }, { 'x-centaur-weave': 'a'.repeat(43) },
    { 'x-forwarded-for': '192.0.2.5' }, { via: '1.1 proxy' }, { host: 'localhost:1' }, { 'x-centaur-client': 'extra' }]) {
    rejected(await b.page('GET', '', undefined, headers), 403);
    rejected(await b.page('POST', '/offer', {}, headers), 403);
  }
});

test('the CLI demo keeps its generated sessions apart from real Weave projects', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const headers = { 'x-centaur-token': app.token };
  const health = await (await fetch(app.base + '/api/health', { headers })).json();
  assert.deepEqual([health.demo, health.weave], [true, { available: false }]);
  const offer = await fetch(app.base + '/api/weave/offer', {
    method: 'POST', headers: { ...headers, origin: app.base, 'content-type': 'application/json' }, body: '{}',
  });
  assert.deepEqual([offer.status, (await offer.json()).code], [403, 'weave_unavailable']);
});

test('one short-lived offer, one use, one socket, no other authority, no link secret in status or logs', async (t) => {
  const b = await boot(t);
  const other = agentFor(t);
  const expired = await b.offer();
  b.time.now += 120_000;
  rejected(await b.client('pair', expired, {}, other), 401, 'weave_refused');
  const replaced = await b.offer();
  const code = await b.offer();
  rejected(await b.client('pair', replaced, {}, other), 401, 'weave_refused');
  for (const headers of [{ origin: b.base }, { 'x-centaur-token': b.auth.token }, { 'x-centaur-client': 'invalid' }, { 'x-centaur-hook': '1' }]) {
    rejected(await b.client('pair', code, {}, other, headers), 403);
  }
  const { token } = (await b.client('pair', code)).body;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  rejected(await b.client('pair', code, {}, other), 401, 'weave_refused');
  rejected(await b.page('POST', '/offer'), 409, 'weave_connected');
  assert.deepEqual(await b.read(), { ...OFF, connected: true, at: b.time.now });
  const project = valid();
  for (const op of ['sync', 'leave']) rejected(await b.client(op, token, op === 'sync' ? { projects: [project] } : {}, other), 401, 'weave_refused');
  for (const header of ['x-centaur-token', 'x-centaur-client', 'x-centaur-weave']) {
    rejected(await b.request('GET', '/api/overview', undefined, { [header]: token }), 401);
    rejected(await b.request('GET', '/api/weave', undefined, { [header]: token }), 401);
  }
  assert.equal(await b.sync(token, [project]), null);
  assert.deepEqual(await b.read(), { ...OFF, connected: true, at: b.time.now, projects: [project] });
  const rest = JSON.stringify([await b.health(), b.auth.clients(), b.auth.alarms(), b.auth.waitingTickets(), b.logs]);
  for (const value of [project.ref, project.label, code, token]) assert.equal(rest.includes(value), false);
  assert.equal((await b.health()).watching, false);
  assert.deepEqual((await b.client('leave', token)).body, { ok: true });
  assert.deepEqual(await b.read(), OFF);
});

test('the page asks a particular revision, one command at a time, delivered once and settled by its own acknowledgement', async (t) => {
  const b = await boot(t);
  const projects = [valid(), valid({ provider: 'codex', phase: 'ready', activity: 'tasks', signal: null, lane: 'watch' })];
  const p = projects[1];
  rejected(await b.open(p), 409, 'weave_offline');
  const token = await b.pair();
  assert.equal(await b.sync(token, projects), null);
  rejected(await b.open(valid()), 409, 'weave_stale');
  rejected(await b.open({ ...p, rev: randomUUID() }), 409, 'weave_stale');
  for (const view of ['attention', 'term', 'monitor', 'tasks', 'criteria', 'board', 'flight', 'validation']) {
    const opened = await b.open(p, view);
    assert.equal(opened.status, 200);
    const { id } = opened.body;
    assert.match(id, UUID);
    assert.equal((await b.read()).pending, id);
    rejected(await b.open(projects[0]), 409, 'weave_pending');
    const expires = b.time.now + 3000;
    p.changes += 1;
    b.time.now += 1000;
    assert.deepEqual(await b.sync(token, projects), { id, ...target(p, view), expires });
    assert.equal(await b.sync(token, projects), null);
    const ack = { id, result: view === 'term' ? 'busy' : view === 'board' ? 'stale' : 'requested' };
    assert.equal(await b.sync(token, projects, ack), null);
    assert.deepEqual(await b.read(), { connected: true, at: b.time.now, projects, pending: null, last: ack });
  }
});

test('stale screens and expired approvals never move a project; a lost reply is unknown and cannot replay', async (t) => {
  const b = await boot(t);
  const token = await b.pair();
  let p = valid();
  const codex = valid({ provider: 'codex', phase: 'approval', activity: 'term', until: b.time.now + 2000, signal: 'approval', lane: 'decide' });
  await b.sync(token, [p, codex]);
  const stale = (await b.open(p)).body;
  const previous = p;
  p = { ...p, rev: randomUUID(), more: 2, secondary: ['testStale', 'wake'] };
  assert.equal(await b.sync(token, [p, codex]), null);
  assert.deepEqual((await b.read()).last, { ...stale, result: 'stale' });
  rejected(await b.open(previous), 409, 'weave_stale');
  const timed = (await b.open(codex, 'term')).body;
  assert.deepEqual(await b.sync(token, [p, codex]), { ...timed, ...target(codex, 'term'), expires: codex.until });
  b.time.now = codex.until;
  const read = await b.read();
  assert.deepEqual([read.projects, read.last, read.pending], [[p], { ...timed, result: 'unknown' }, null]);
  rejected(await b.open(codex), 409, 'weave_stale');
  assert.equal(await b.sync(token, [p]), null);
  const slow = (await b.open(p)).body;
  b.time.now += 3000;
  assert.equal(await b.sync(token, [p]), null);
  assert.deepEqual((await b.read()).last, { ...slow, result: 'stale' });
  b.time.now += 5999;
  assert.equal((await b.read()).connected, true);
  b.time.now += 1;
  assert.deepEqual(await b.read(), OFF, 'reading does not renew the link');
  rejected(await b.client('sync', token, { projects: [p] }, agentFor(t)), 401, 'weave_refused');
});

test('the roster may shrink only: removing the target drops its command, and it cannot come back', async (t) => {
  const b = await boot(t);
  const token = await b.pair();
  const roster = Array.from({ length: 5 }, () => valid({ label: '작'.repeat(64), more: 99, changes: 9999, tasks: 9999, workers: 9999, reserved: 9999, secondary: ['validation', 'testStale'] }));
  await b.sync(token, roster);
  const pending = (await b.open(roster[1])).body;
  assert.equal(await b.sync(token, [roster[0]]), null);
  assert.deepEqual((await b.read()).last, { ...pending, result: 'stale' });
  rejected(await b.client('sync', token, { projects: roster }), 400, 'weave_invalid');
  assert.deepEqual(await b.read(), OFF);
});

test('neither a project nor an acknowledgement can smuggle extra data or change the agreed scope', async (t) => {
  const b = await boot(t);
  const p = valid();
  const bad = [
    { provider: 'other' }, { rev: 'untrusted' }, { ref: 'path/../other' }, { label: 'bad\\path' }, { label: 'a/b' },
    { label: 'bad\ntext' }, { label: 'x\u202ey' }, { label: 'x\ud800' }, { label: '' }, { label: ' ' }, { label: ' extra' },
    { label: 'x'.repeat(65) }, { cmd: 'secret words' }, { phase: 'secret words' }, { activity: 'other' }, { signal: '__proto__' },
    { lane: 'other' }, { signal: 'approval' }, { phase: 'approval' }, { until: b.time.now + 1 }, { changes: -1 }, { changes: 10_000 },
    { reserved: '2' }, { workers: -2 }, { tasks: 10_000 }, { secondary: ['tool'] }, { secondary: null },
    { more: 2, secondary: ['validation', 'validation'] }, { more: 2, secondary: ['validation'] },
    ...['unknown', null, 'approval', 'tool', 'criteria'].map((id) => ({ more: 1, secondary: [id] })),
    { more: 100 }, { changes: 1.1 }, { more: '1' }, { label: { text: 'extra' } }, { more: undefined },
  ];
  const approval = valid({ phase: 'approval', signal: 'approval', lane: 'decide', activity: 'term', provider: 'codex' });
  const malformed = [
    ...bad.map((over) => ({ projects: [{ ...p, ...over }] })),
    ...[null, 0, b.time.now, b.time.now - 1, 'tomorrow'].map((until) => ({ projects: [{ ...approval, until }] })),
    { projects: [] }, { projects: [null] }, { projects: [p, p] }, { projects: Array.from({ length: 6 }, () => valid()) },
    { projects: [p], prompt: 'secret words' }, { version: 2, projects: [p] }, { projects: [p], ack: null },
    { projects: [p], ack: { id: randomUUID(), result: 'requested' } }, { projects: [p], ack: { result: 'secret words' } },
  ];
  for (const body of malformed) {
    const token = await b.pair();
    const reply = await b.client('sync', token, body);
    rejected(reply, 400, 'weave_invalid');
    assert.ok(!JSON.stringify(reply.body).includes('secret words'));
    assert.deepEqual(await b.read(), OFF);
  }
  for (const change of [{ label: 'other', rev: randomUUID() }, { provider: 'codex', rev: randomUUID() }, { activity: 'term' }, { phase: 'held' },
    { workers: 1 }, { tasks: 2 }, { reserved: 1 }, { more: 1, secondary: ['testStale'] }]) {
    const token = await b.pair();
    await b.sync(token, [p]);
    rejected(await b.client('sync', token, { projects: [{ ...p, ...change }] }), 400, 'weave_invalid');
    assert.deepEqual(await b.read(), OFF);
  }
  assert.deepEqual(b.logs, []);
});

test('the browser can request only an exact navigation object; neither side accepts arbitrary bytes', async (t) => {
  const b = await boot(t);
  for (const body of [{ text: 'secret words' }, [], null, Buffer.from('{bad'), Buffer.from([123, 34, 255, 34, 58, 48, 125])]) {
    rejected(await b.page('POST', '/offer', body), 400, 'weave_invalid');
  }
  rejected(await b.page('POST', '/offer', {}, { 'content-type': 'text/plain' }), 400, 'weave_invalid');
  rejected(await b.page('POST', '/offer?token=secret'), 400, 'weave_invalid');
  rejected(await b.page('POST', '/offer', Buffer.from('{}' + ' '.repeat(8191))), 413, 'body_too_large');
  const token = await b.pair();
  const p = valid();
  await b.sync(token, [p]);
  for (const extra of [{ view: 'approve' }, { view: 'director' }, { view: 'review' }, { view: [] }, { command: 'secret words' },
    { id: randomUUID() }, { ref: '\n' }, { rev: null }, { rev: '0' }, { view: 'term ' }]) {
    rejected(await b.page('POST', '/open', { ...target(p), ...extra }), 400, 'weave_invalid');
  }
  assert.equal(await b.sync(token, [p]), null);
  rejected(await b.client('sync', token, Buffer.from('{}' + ' '.repeat(8191))), 413, 'body_too_large');
  assert.deepEqual(await b.read(), OFF);
  assert.deepEqual(b.logs, []);
});

test('page cancellation, token rotation, disconnect and shutdown each retire the run and the pending request', async (t) => {
  const b = await boot(t);
  const other = agentFor(t);
  const p = valid();
  for (const end of [async () => { assert.deepEqual((await b.page('DELETE')).body, { ok: true }); }, () => b.auth.rotate()]) {
    const code = await b.offer();
    await end();
    rejected(await b.client('pair', code, {}, other), 401, 'weave_refused');
    const token = await b.pair();
    await b.sync(token, [p]);
    assert.equal((await b.open(p)).status, 200);
    await end();
    assert.deepEqual(await b.read(), OFF);
    rejected(await b.client('sync', token, { projects: [p] }, other), 401, 'weave_refused');
  }
  const token = await b.pair();
  await b.sync(token, [p]);
  const socket = Object.values(b.agent.freeSockets).flat()[0];
  const closed = once(socket, 'close');
  b.agent.destroy();
  await closed;
  assert.deepEqual(await b.read(), OFF);
  const linked = await b.pair();
  await b.sync(linked, [p]);
  const closedAgain = once(Object.values(b.agent.freeSockets).flat()[0], 'close');
  await b.tower.close();
  await closedAgain;
});

test('a page header checked before a rotation cannot finish an offer, a cancellation or an open after it', async (t) => {
  const b = await boot(t);
  const p = valid();
  for (const [method, suffix, body] of [['POST', '/offer', {}], ['DELETE', '', {}], ['POST', '/open', target(p)]]) {
    if (suffix === '/open') await b.sync(await b.pair(), [p]);
    const pause = {};
    const arrived = once(b.tower.server, 'request');
    const reply = b.page(method, suffix, body, {}, pause);
    await arrived;
    await new Promise((resolve) => setImmediate(resolve));
    b.auth.rotate();
    const next = await b.offer();
    pause.finish();
    assert.ok([401, 403, 409].includes((await reply).status));
    assert.equal((await b.client('pair', next)).status, 200, 'old request did not consume or remove the new offer');
    assert.equal((await b.read()).pending, null);
    await b.page('DELETE');
  }
});

test('a code in flight loses to cancellation, renewal, expiry or rotation; it can be claimed only once under contention', async (t) => {
  const b = await boot(t);
  const renew = () => b.offer();
  for (const end of [() => b.page('DELETE'), renew, () => { b.time.now += 120_000; }, () => b.auth.rotate()]) {
    const code = await b.offer();
    const pause = {};
    const arrived = once(b.tower.server, 'request');
    const reply = b.client('pair', code, {}, b.agent, {}, pause);
    await arrived;
    await new Promise((resolve) => setImmediate(resolve));
    await end();
    pause.finish();
    rejected(await reply, 401, 'weave_refused');
    assert.deepEqual(await b.read(), end === renew ? { ...OFF, offerExpires: b.time.now + 120_000 } : OFF);
  }
  const code = await b.offer();
  const attempts = await Promise.all(Array.from({ length: 8 }, () => b.client('pair', code, {}, agentFor(t))));
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 401, 401, 401, 401, 401, 401, 401]);
  assert.equal((await b.read()).connected, true);
});

test('navigation does not cross a link boundary or gain time while its request body is in flight', async (t) => {
  const b = await boot(t);
  const p = valid();
  for (const change of ['replace', 'late', 'slow']) {
    let token = await b.pair();
    await b.sync(token, [p]);
    const pause = {};
    const started = b.time.now;
    const arrived = once(b.tower.server, 'request');
    const reply = b.page('POST', '/open', target(p), {}, pause);
    await arrived;
    await new Promise((resolve) => setImmediate(resolve));
    if (change === 'replace') {
      await b.page('DELETE');
      token = await b.pair();
      await b.sync(token, [p]);  // even if the peer improperly reused its project and revision ids
    } else b.time.now += change === 'late' ? 3000 : 1000;
    pause.finish();
    if (change === 'slow') {
      assert.equal((await reply).status, 200);
      assert.equal((await b.sync(token, [p])).expires, started + 3000);
    } else {
      rejected(await reply, 409, 'weave_stale');
      assert.equal(await b.sync(token, [p]), null);
    }
    await b.page('DELETE');
  }
});

test('the receiver clears a malformed peer sync, a refused acknowledgement and a backwards clock without logging input', async (t) => {
  const b = await boot(t);
  const p = valid();
  for (const how of ['early', 'unexpected', 'text', 'different', 'backwards']) {
    const token = await b.pair();
    await b.sync(token, [p]);
    const { id } = (await b.open(p)).body;
    if (how !== 'early') assert.equal((await b.sync(token, [p])).id, id);
    const ack = { id, result: 'requested' };
    if (how === 'unexpected') ack.extra = 'secret words';
    if (how === 'text') ack.result = 'secret words';
    if (how === 'different') ack.id = randomUUID();
    if (how === 'backwards') b.time.now -= 1;
    const reply = await b.client('sync', token, { projects: [p], ack });
    rejected(reply, how === 'backwards' ? 401 : 400, how === 'backwards' ? 'weave_refused' : 'weave_invalid');
    assert.deepEqual(await b.read(), OFF);
  }
  assert.deepEqual(b.logs, []);
});

test('the exact 8 KiB boundary, invalid UTF-8 in a label and a broken JSON document', async (t) => {
  const b = await boot(t);
  const p = valid();
  const data = Buffer.from(JSON.stringify({ projects: [p] }));
  const token = await b.pair();
  const max = Buffer.concat([data, Buffer.alloc(8192 - data.length, 32)]);
  assert.equal((await b.client('sync', token, max)).status, 200);
  const bytes = Buffer.from(data);
  bytes[bytes.indexOf(p.label)] = 255;
  rejected(await b.client('sync', token, bytes), 400, 'weave_invalid');
  assert.deepEqual(await b.read(), OFF);
  const next = await b.pair();
  rejected(await b.client('sync', next, Buffer.from('{"projects": ["secret words"')), 400, 'weave_invalid');
  assert.deepEqual(await b.read(), OFF);
  assert.deepEqual(b.logs, []);
});

test('a second tower knows neither the offer nor the projects, and allowing a tunnel retires a previously local link', async (t) => {
  const b = await boot(t);
  const other = await boot(t);
  const code = await b.offer();
  rejected(await other.client('pair', code), 401, 'weave_refused');
  const { token } = (await b.client('pair', code)).body;
  await b.sync(token, [valid()]);
  assert.deepEqual(await other.read(), OFF);
  rejected(await other.client('sync', token, { projects: [valid()] }), 401, 'weave_refused');
  const closed = once(Object.values(b.agent.freeSockets).flat()[0], 'close');
  b.tower.allowHost('tunnel.invalid');
  await closed;
  assert.deepEqual((await b.health()).weave, { available: false });
  rejected(await b.page('GET'), 403, 'loopback_only');
});

test('a Weave key never travels as an extra Tower credential and its bound socket cannot switch to a page', async (t) => {
  const b = await boot(t);
  const token = await b.pair();
  const p = valid();
  await b.sync(token, [p]);
  const page = { 'x-centaur-token': b.auth.token, origin: b.base };
  const mixed = { ...page, 'x-centaur-weave': token };
  rejected(await b.request('POST', '/api/presence', {}, mixed), 403, 'not_allowed');
  rejected(await b.request('POST', '/api/claim', {}, { 'x-centaur-ticket': b.auth.mintTicket('page').ticket, 'x-centaur-weave': token }), 403, 'not_allowed');
  assert.equal((await b.health()).watching, false);
  assert.equal((await b.read()).connected, true, 'a different socket cannot interfere');
  rejected(await b.request('POST', '/api/presence', {}, page, b.agent), 403, 'not_allowed');
  assert.equal((await b.health()).watching, false);
  assert.deepEqual(await b.read(), OFF);
});

test('a peer cannot claim an offer on a closing connection or sync with conflicting content types', async (t) => {
  const b = await boot(t);
  const code = await b.offer();
  rejected(await b.client('pair', code, {}, agentFor(t), { connection: 'close' }), 400, 'weave_invalid');
  const { token } = (await b.client('pair', code)).body;
  assert.ok(token);
  const headers = { 'content-type': ['application/json', 'text/plain'] };
  rejected(await b.client('sync', token, { projects: [valid()] }, b.agent, headers), 400, 'weave_invalid');
  assert.deepEqual(await b.read(), OFF);
});

test('a bad Host on the paired socket retires the link without echoing that name', async (t) => {
  const b = await boot(t);
  const token = await b.pair();
  const p = valid();
  await b.sync(token, [p]);
  const reply = await b.client('sync', token, { projects: [p] }, b.agent, { host: 'wrong.invalid' });
  rejected(reply, 403, 'not_allowed');
  assert.ok(!JSON.stringify(reply.body).includes('wrong.invalid'));
  assert.deepEqual(await b.read(), OFF);
});
