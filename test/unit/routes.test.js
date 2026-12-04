// The route registry (src/server/http.js): every act is a registered route with a scope, the actors that may
// call it and whether it may run while the tower listens beyond loopback. The registry is loaded once, refuses
// two routes for one method and path, and gives each route the actor the server attached — never one a body names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower, registry, loadRoutes, ROUTES_DIR } from '../../src/server/http.js';
import { createAuth } from '../../src/server/auth.js';
import { routes as authorityRoutes } from '../../src/server/routes/authority.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const one = () => [fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다')];

/** A route as a module declares it; `over` changes what the test is about. */
const route = (over = {}) => ({ name: 'test.echo', method: 'POST', path: '/api/test/echo', scope: 'act', actors: ['page', 'console', 'terminal'], remote: true, run: async () => ({ status: 200, body: { ok: true } }), ...over });

/** A tower with the real routes plus `extra`, an authority the test holds, and helpers per actor. */
async function boot(t, { extra = [], allowHosts = [], listen = '127.0.0.1', policy = null } = {}) {
  const root = tmpDir('centaur-claude-');
  const sessions = one();
  writeTree(root, sessions);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  if (policy) { const real = state.config.bind(state); state.config = () => ({ ...real(), ...policy }); }
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const auth = createAuth();
  const logged = [];
  const tower = createTower({ index, state, desk, webDir: WEB, auth, allowHosts, routes: extra, log: (...a) => logged.push(a.join(' ')) });
  await tower.ready;
  await new Promise((resolve) => tower.server.listen(0, listen, resolve));
  t.after(() => tower.close());
  const port = tower.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const terminal = auth.claim(auth.mintTicket('terminal', { label: 'WT pane 2' }).ticket, { peer: 'test' });
  const console_ = auth.mintConsole('관제 터미널');
  const as = { page: { 'x-centaur-token': auth.token }, terminal: { 'x-centaur-client': terminal.credential }, console: { 'x-centaur-client': console_.credential } };
  const call = (who, p, init = {}) => fetch(base + p, { ...init, headers: { ...(who ? as[who] : {}), ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });
  return { base, port, call, as, auth, desk, index, state, sessions, tower, terminal, console: console_, logged };
}

test('registry: two routes for one method and path refuse to start, whatever their parameters are called', () => {
  assert.throws(() => registry([route(), route({ name: 'test.other' })]), /POST \/api\/test\/echo.*test\.echo.*test\.other/);
  assert.throws(() => registry([route({ path: '/api/x/:id/y' }), route({ name: 'b', path: '/api/x/:sid/y' })]), /two routes/);
  assert.throws(() => registry([route(), route({ method: 'GET' }), route({ name: 'test.echo', path: '/api/test/other' })]), /name.*test\.echo/);
  const r = registry([route(), route({ name: 'test.get', method: 'GET' })]);
  assert.equal(r.routes.length, 2);
});

test('registry: a route says what it is — scope, actors, a remote flag, a run function — or the tower does not start', () => {
  const bad = [
    { scope: 'everything' }, { actors: [] }, { actors: ['page', 'root'] }, { remote: 'yes please' }, { remote: undefined }, { run: null },
    { method: 'TRACE' }, { path: 'api/no-slash' }, { path: '/elsewhere/x' }, { name: '' },
    { path: '/hook/x', actors: ['page'], scope: 'hook' }, { path: '/hook/x', actors: ['hook'], scope: 'act' }, { path: '/api/x', actors: ['hook'], scope: 'hook' },
  ];
  for (const over of bad) assert.throws(() => registry([route(over)]), Error, JSON.stringify(over, (k, v) => (v === undefined ? 'undefined' : v)));
  assert.doesNotThrow(() => registry([route({ path: '/hook/test', actors: ['hook'], scope: 'hook' }), route({ name: 'w', remote: 'workspace.remote' })]));
});

test('registry: a literal segment wins over a parameter in the same place, and parameters come back decoded', () => {
  const r = registry([route({ name: 'by-id', method: 'GET', path: '/api/memos/:mid' }), route({ name: 'literal', method: 'GET', path: '/api/memos/all' })]);
  assert.equal(r.match('GET', ['api', 'memos', 'all']).route.name, 'literal');
  const m = r.match('GET', ['api', 'memos', 'a b/c']);
  assert.deepEqual([m.route.name, m.params], ['by-id', { mid: 'a b/c' }]);
  assert.equal(r.match('POST', ['api', 'memos', 'all']), null, 'another method is another route');
  assert.equal(r.match('GET', ['api', 'memos']), null);
});

test('the loader reads every module in src/server/routes in file-name order; the real tree loads', async () => {
  const real = await loadRoutes(ROUTES_DIR);
  assert.ok(real.some((r) => r.name === 'auth.claim'));
  assert.doesNotThrow(() => registry(real));
  const dir = tmpDir('centaur-routes-');
  const src = (name, p) => `export function routes() { return [{ name: '${name}', method: 'GET', path: '${p}', scope: 'read', actors: ['page'], remote: true, run: async () => ({ status: 200, body: { from: '${name}' } }) }]; }\n`;
  fs.writeFileSync(path.join(dir, 'b.js'), src('b.one', '/api/one'));
  fs.writeFileSync(path.join(dir, 'a.js'), src('a.two', '/api/two'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a module');
  assert.deepEqual((await loadRoutes(dir)).map((r) => r.name), ['a.two', 'b.one']);
  fs.writeFileSync(path.join(dir, 'c.js'), src('c.one', '/api/one'));
  await assert.rejects(loadRoutes(dir).then(registry), /two routes answer GET \/api\/one: b\.one and c\.one/);
});

test('no handler that predates the registry answers a path a route answers: such a branch never runs, and drifts unseen', async () => {
  // The registry is asked first, so a legacy `is(method, …shape)` for a registered method and path is dead code
  // that still reads like the behaviour. Read the two legacy handlers' shapes from the source and ask the registry.
  const table = registry(await loadRoutes(ROUTES_DIR));
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'server', 'http.js'), 'utf8');
  const shapes = [];
  for (const [prefix, fn] of [['api', 'async function api('], ['hook', 'async function hook(']]) {
    const start = src.indexOf(fn);
    assert.ok(start >= 0, `${fn} is where this test looks for it`);
    const body = src.slice(start, src.indexOf('\n  }\n', start));
    for (const m of body.matchAll(/\bis\('([A-Z]+)'((?:, '[^']*')*)\)/g)) {
      const shape = [...m[2].matchAll(/'([^']*)'/g)].map((s) => (s[1] === '*' ? 'x' : s[1]));
      shapes.push([m[1], [prefix, ...shape]]);
    }
  }
  assert.ok(shapes.length >= 10, 'the legacy handlers were found');
  const shadowed = shapes.filter(([method, segs]) => table.match(method, segs)).map(([method, segs]) => `${method} /${segs.join('/')} (${table.match(method, segs).route.name})`);
  assert.deepEqual(shadowed, []);
});

test('a tower whose routes collide does not start, and says why', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const state = new State(tmpDir('centaur-home-'));
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  const tower = createTower({ index, state, desk, webDir: WEB, routes: [route({ name: 'shadow', path: '/api/claim' })] });
  await assert.rejects(tower.ready, /two routes answer POST \/api\/claim/);
  await tower.close();
});

test('an actor a route does not list gets 403 not_allowed; an unauthenticated call is 401 before anything else', async (t) => {
  const { call } = await boot(t, { extra: [route({ name: 'page-only', path: '/api/test/page', actors: ['page'] })] });
  const term = await call('terminal', '/api/test/page', { method: 'POST', body: '{}' });
  assert.deepEqual([term.status, (await term.json()).code], [403, 'not_allowed']);
  assert.equal((await call('console', '/api/test/page', { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await call('page', '/api/test/page', { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await call(null, '/api/test/page', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await call(null, '/api/test/nothing-here')).status, 401, 'an unknown path asked without credentials is 401, as before');
  assert.equal((await call('page', '/api/test/nothing-here')).status, 404);
});

test('remote: false is refused with 403 loopback_only while the tower can be reached beyond loopback; a policy key can open it', async (t) => {
  const routes = [route({ name: 'local', path: '/api/test/local', remote: false }), route({ name: 'by-policy', path: '/api/test/policy', remote: 'workspace.remote' }), route({ name: 'anywhere', path: '/api/test/anywhere' })];
  const local = await boot(t, { extra: routes });
  for (const p of ['/api/test/local', '/api/test/policy', '/api/test/anywhere']) assert.equal((await local.call('page', p, { method: 'POST', body: '{}' })).status, 200, `${p} on loopback`);
  // A name given with --allow-host (a tunnel) makes requests arrive from beyond loopback through a loopback socket.
  const tunnel = await boot(t, { extra: routes, allowHosts: ['tower.example.dev'] });
  const refused = await tunnel.call('page', '/api/test/local', { method: 'POST', body: '{}' });
  assert.deepEqual([refused.status, (await refused.json()).code], [403, 'loopback_only']);
  assert.equal((await tunnel.call('page', '/api/test/policy', { method: 'POST', body: '{}' })).status, 403, 'a policy key that is not set keeps it local');
  assert.equal((await tunnel.call('page', '/api/test/anywhere', { method: 'POST', body: '{}' })).status, 200);
  const opened = await boot(t, { extra: routes, allowHosts: ['tower.example.dev'], policy: { workspace: { remote: true } } });
  assert.equal((await opened.call('page', '/api/test/policy', { method: 'POST', body: '{}' })).status, 200, 'workspace.remote: true opens it');
  assert.equal((await opened.call('page', '/api/test/local', { method: 'POST', body: '{}' })).status, 403);
  const wide = await boot(t, { extra: routes, listen: '0.0.0.0' });
  assert.equal((await wide.call('page', '/api/test/local', { method: 'POST', body: '{}' })).status, 403, 'listening on every address is beyond loopback');
});

test('a route gets the actor the server attached; a `by` in the body is ignored; the hook routes get the hook actor', async (t) => {
  const seen = [];
  const extra = [
    route({ run: async (ctx) => { const body = await ctx.readJson(); seen.push({ by: ctx.actor.label, kind: ctx.actor.kind, claimed: body.by }); return { status: 201, body: { by: ctx.actor.label } }; } }),
    route({ name: 'hook.echo', path: '/hook/test', actors: ['hook'], scope: 'hook', run: async (ctx) => { seen.push({ by: ctx.actor.label, kind: ctx.actor.kind }); return { status: 200, body: {} }; } }),
  ];
  const { call, base } = await boot(t, { extra });
  for (const who of ['page', 'console', 'terminal']) {
    const res = await call(who, '/api/test/echo', { method: 'POST', body: JSON.stringify({ by: 'mallory', text: 'x' }) });
    assert.equal(res.status, 201);
  }
  assert.deepEqual(seen.map((s) => [s.kind, s.by]), [['page', 'page'], ['console', '관제 터미널'], ['terminal', 'WT pane 2']]);
  assert.ok(seen.every((s) => s.claimed === 'mallory'), 'the body said mallory; nobody listened');
  const hook = await fetch(`${base}/hook/test`, { method: 'POST', body: '{}', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' } });
  assert.equal(hook.status, 200);
  assert.deepEqual(seen.at(-1), { by: 'hook', kind: 'hook' });
  assert.equal((await fetch(`${base}/hook/test`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 403, 'the hook header comes first');
});

test('a route that throws a refusal answers with its status and code; anything else is a 500 that names nothing', async (t) => {
  const extra = [
    route({ name: 'refuses', path: '/api/test/refuse', run: async (ctx) => { throw new ctx.HttpError(409, 'it changed', { code: 'changed' }); } }),
    route({ name: 'breaks', path: '/api/test/break', run: async () => { throw new Error('secret detail /home/me'); } }),
    route({ name: 'reads', method: 'GET', path: '/api/test/q/:id', scope: 'read', run: async (ctx, req) => ({ body: { id: req.params.id, q: req.query.get('q'), loopback: ctx.loopback, now: typeof ctx.now(), policy: typeof ctx.policy(), safe: ctx.isSafeId(req.params.id) } }) }),
  ];
  const { call, logged } = await boot(t, { extra });
  const r = await call('page', '/api/test/refuse', { method: 'POST', body: '{}' });
  assert.deepEqual([r.status, await r.json()], [409, { error: 'it changed', code: 'changed' }]);
  const b = await call('page', '/api/test/break', { method: 'POST', body: '{}' });
  assert.deepEqual([b.status, await b.json()], [500, { error: 'internal error' }]);
  assert.ok(logged.some((l) => l.includes('secret detail')), 'the tower log has it');
  const q = await call('terminal', '/api/test/q/abc%20d?q=1');
  assert.deepEqual(await q.json(), { id: 'abc d', q: '1', loopback: true, now: 'number', policy: 'object', safe: false });
});

test('a write from another origin is refused before any route runs; GET is not a write', async (t) => {
  let ran = 0;
  const { call } = await boot(t, { extra: [route({ run: async () => { ran += 1; return { body: {} }; } })] });
  const res = await call('page', '/api/test/echo', { method: 'POST', body: '{}', headers: { origin: 'https://evil.example.com' } });
  assert.equal(res.status, 403);
  assert.equal(ran, 0);
});

test('every authority route is registered with its actors, and the module list matches the spec', () => {
  const table = Object.fromEntries(authorityRoutes().map((r) => [`${r.method} ${r.path}`, [r.scope, [...r.actors].sort().join(','), r.remote]]));
  assert.deepEqual(table, {
    'POST /api/claim': ['admin', 'anonymous,console,page,terminal', true],
    'POST /api/tickets': ['admin', 'console,page', true],
    'GET /api/clients': ['admin', 'console,page', true],
    'DELETE /api/clients/:id': ['admin', 'console,page,terminal', true],
    'POST /api/rotate': ['admin', 'console,page', true],
  });
});

test('every code a refusal of the tower carries is worded in Korean and in English (CLAUDE.md rule 10)', async () => {
  const { langKeys } = await import('../../web/js/i18n.js');
  const { ko, en } = langKeys();
  // The codes as the sources write them: `code: 'x'` (HttpError's { code }, and errors that carry one) and the authority's
  // AuthError(status, message, 'x').
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  const codes = new Map();
  for (const file of ['server', 'store', 'assist'].flatMap((d) => walk(path.join(src, d)))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of [...text.matchAll(/code:\s*'([a-z_]+)'/g), ...text.matchAll(/AuthError\(\d+,[^;]*?'([a-z_]+)'\)/g)]) codes.set(m[1], path.relative(src, file));
  }
  assert.ok(codes.size >= 30, [...codes.keys()].join(' '));
  const missing = [...codes].flatMap(([code, file]) => [['ko', ko], ['en', en]].filter(([, keys]) => !keys.includes(`err.code.${code}`)).map(([lang]) => `${lang} err.code.${code} (${file})`));
  assert.deepEqual(missing, []);
});
