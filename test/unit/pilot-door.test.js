// The door before any pilot comes in (D111): the registry refuses at start in both directions, the /api paths a person
// uses refuse the pilot, and the desk does not count a pilot as somebody watching. No product code hands out a pilot
// actor yet, so the tests wrap the door themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk, WATCHER_KINDS } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower, registry, loadRoutes, ROUTES_DIR } from '../../src/server/http.js';
import { createAuth, HUMANS } from '../../src/server/auth.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const route = (over = {}) => ({ name: 'test.echo', method: 'POST', path: '/api/test/echo', scope: 'act', actors: [...HUMANS], remote: true, run: async () => ({ status: 200, body: {} }), ...over });
const pilotRoute = (over = {}) => route({ name: 'test.pilot', path: '/api/pilot/actions', scope: 'pilot', actors: ['pilot'], remote: false, ...over });

test('registry: a route outside /api/pilot that lists the pilot or takes its scope, or one inside that lists anyone else, takes another scope or may run beyond loopback, refuses to start (D111)', () => {
  const bad = [
    route({ actors: ['page', 'pilot'] }), route({ actors: ['pilot'] }), route({ scope: 'pilot' }), route({ scope: 'pilot', actors: ['pilot'], remote: false }),
    route({ name: 'x.release', path: '/api/sessions/:id/directives/:did/release', actors: ['page', 'console', 'terminal', 'pilot'] }),
    pilotRoute({ actors: ['page'] }), pilotRoute({ actors: ['pilot', 'page'] }), pilotRoute({ scope: 'act' }), pilotRoute({ remote: true }), pilotRoute({ remote: 'workspace.remote' }),
  ];
  for (const r of bad) assert.throws(() => registry([r]), /\/api\/pilot/, JSON.stringify(r));
  assert.throws(() => registry([route({ path: '/hook/x', scope: 'hook', actors: ['hook', 'pilot'] })]), Error, 'a /hook route keeps the hook actor alone');
  assert.doesNotThrow(() => registry([pilotRoute(), pilotRoute({ name: 'test.read', method: 'GET', path: '/api/pilot/read/fleet' })]));
});

test('registry: an /api route whose second segment is a parameter refuses to start — it would answer the /api/pilot paths at run time (D111)', () => {
  for (const p of ['/api/:area/echo', '/api/:area', '/api/:area/:id/x']) {
    assert.throws(() => registry([route({ path: p })]), /second segment/, p);
    assert.throws(() => registry([route({ path: p, method: 'GET', scope: 'read' })]), /second segment/, `GET ${p}`);
  }
  const ok = registry([route({ path: '/api/test/:id' }), route({ name: 'test.hook', path: '/hook/:what', scope: 'hook', actors: ['hook'] })]);
  assert.equal(ok.match('POST', ['api', 'pilot', 'echo']), null, 'no route of a person answers a pilot path');
});

test('registry: each route\'s actors are frozen as it is registered — a list changed after start cannot let anyone else in (D111)', async () => {
  const actors = ['page', 'console'];
  const table = registry([route({ actors })]);
  assert.ok(Object.isFrozen(actors));
  assert.throws(() => actors.push('pilot'), TypeError);
  assert.deepEqual(table.match('POST', ['api', 'test', 'echo']).route.actors, ['page', 'console']);
  const real = registry(await loadRoutes(ROUTES_DIR)).routes;
  assert.deepEqual(real.filter((r) => !Object.isFrozen(r.actors)).map((r) => r.name), []);
});

test('a tower whose routes give the pilot a path outside /api/pilot does not start, and says why (D111)', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 고쳐줘').end('끝')]);
  const state = new State(tmpDir('centaur-home-'));
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  const tower = createTower({ index, state, desk, webDir: WEB, routes: [route({ name: 'leak', path: '/api/sessions/:id/leak', actors: ['page', 'pilot'] })] });
  await assert.rejects(tower.ready, /\/api\/pilot/);
  await tower.close();
});

test('a route that takes all three human kinds takes them from auth.js (HUMANS): no copy of that list can grow a pilot unseen', () => {
  assert.deepEqual([...HUMANS], ['page', 'console', 'terminal']);
  assert.ok(Object.isFrozen(HUMANS));
  for (const name of fs.readdirSync(ROUTES_DIR).filter((n) => n.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROUTES_DIR, name), 'utf8'), /\['page', 'console', 'terminal'\]/, name);
  }
});

const PILOT = Object.freeze({ kind: 'pilot', id: 'p-test', label: 'pilot·A·개인' });
/** The real door, with one actor more for tests: x-test-pilot: 1 is the pilot. Nothing in the product mints one yet. */
const withPilot = (real) => ({ ...real, who: (h) => (h['x-test-pilot'] === '1' ? PILOT : real.who(h)) });

async function boot(t) {
  const root = tmpDir('centaur-claude-');
  const sessions = [fake().prompt('결제 모듈을 고쳐줘').end('끝')];
  writeTree(root, sessions);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const real = createAuth();
  const tower = createTower({ index, state, desk, webDir: WEB, auth: withPilot(real) });
  await tower.ready;
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const as = { pilot: { 'x-test-pilot': '1' }, page: { 'x-centaur-token': real.token } };
  const call = (who, method, p, body) => fetch(base + p, { method, headers: { ...as[who], ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { call, desk, state, id: sessions[0].id };
}
/** The /api paths of the handlers that predate the registry, read from http.js's api() as routes.test.js reads them. */
function legacyApiPaths() {
  const src = fs.readFileSync(path.join(ROUTES_DIR, '..', 'http.js'), 'utf8');
  const start = src.indexOf('async function api(');
  const body = src.slice(start, src.indexOf('\n  }\n', start));
  return [...body.matchAll(/\bis\('([A-Z]+)'((?:, '[^']*')*)\)/g)].map((m) => [m[1], `/api/${[...m[2].matchAll(/'([^']*)'/g)].map((s) => (s[1] === '*' ? 'x' : s[1])).join('/')}`]);
}

test('the pilot gets 403 not_allowed from every registered /api route, every handler that predates the registry and an unknown path, before anything looks at the session (D111)', async (t) => {
  const b = await boot(t);
  const routes = registry(await loadRoutes(ROUTES_DIR)).routes.filter((r) => r.path.startsWith('/api/'));
  const registered = routes.map((r) => [r.method, r.path.replace(/:\w+/g, 'nobody')]);
  const legacy = legacyApiPaths();
  assert.ok(legacy.some(([m, p]) => m === 'GET' && p === '/api/overview'), 'the legacy handlers were found');
  // The session routes once more with the real session and a body a person's call is taken with, so the end check below
  // would see a directive or a north star that got through.
  const text = { text: '조종사가 보낸 글' };
  const onSession = [
    ...routes.filter((r) => r.path.startsWith('/api/sessions/:id/')).map((r) => [r.method, r.path.replace(':id', b.id).replace(/:\w+/g, 'nobody'), text]),
    ...legacy.filter(([, p]) => p.startsWith('/api/sessions/x')).map(([m, p]) => [m, p.replace('/api/sessions/x', `/api/sessions/${b.id}`), text]),
  ];
  assert.ok(onSession.some(([m, p]) => m === 'POST' && p === `/api/sessions/${b.id}/directives`), 'the session routes were found');
  for (const [method, p, body = {}] of [...registered, ...legacy, ...onSession, ['GET', '/api/test/nothing-here']]) {
    const r = await b.call('pilot', method, p, method === 'GET' ? undefined : body);
    assert.deepEqual([r.status, (await r.json()).code], [403, 'not_allowed'], `${method} ${p}`);
  }
  assert.deepEqual([b.desk.watching(), b.desk.northStar(b.id), b.desk.listDirectives(b.id)], [false, null, []]);
  // The door refuses the pilot alone: the page is answered as before.
  assert.equal((await b.call('page', 'GET', '/api/overview')).status, 200);
  assert.equal((await b.call('page', 'GET', '/api/test/nothing-here')).status, 404);
});

test('the pilot cannot beat, acknowledge a policy change or pin a north star; the page still can (D111, D90)', async (t) => {
  const b = await boot(t);
  fs.writeFileSync(b.state.configFile(), JSON.stringify({ gate: { timeoutSec: 30 } }));
  const health = async () => (await b.call('page', 'GET', '/api/health')).json();
  assert.equal((await health()).policyChanged, true);
  for (const [method, p, body] of [['POST', '/api/presence', {}], ['POST', '/api/presence', { hidden: true, notify: true }], ['POST', '/api/policy/ack', {}], ['PUT', `/api/sessions/${b.id}/northstar`, { text: '조종사의 목표' }], ['POST', `/api/sessions/${b.id}/northstar/confirm`, {}]]) {
    const r = await b.call('pilot', method, p, body);
    assert.deepEqual([r.status, (await r.json()).code], [403, 'not_allowed'], `${method} ${p}`);
  }
  const h = await health();
  assert.deepEqual([h.policyChanged, h.watching, h.watchers, b.desk.northStar(b.id)], [true, false, [], null]);
  assert.equal((await b.call('page', 'POST', '/api/policy/ack', {})).status, 200);
  assert.equal((await health()).policyChanged, false);
});

test('through the real door, a person who says the origin pilot is refused as in 0.5.3 — a new item, an edit, a draft for the pool — and nothing is made (D111)', async (t) => {
  const b = await boot(t);
  const mine = b.desk.queueDirective(b.id, '사람의 글', { when: 'hold' });
  const asked = [
    ['POST', `/api/sessions/${b.id}/directives`, { text: '조종사라고 적은 글', origin: 'pilot' }],
    ['PATCH', `/api/sessions/${b.id}/directives/${mine.id}`, { text: '조종사라고 고친 글', origin: 'pilot', rev: mine.rev }],
    ['POST', '/api/pool', { text: '조종사라고 적은 초안', origin: 'pilot' }],
  ];
  for (const [method, p, body] of asked) {
    const r = await b.call('page', method, p, body);
    assert.deepEqual([r.status, await r.json()], [400, { error: 'origin must be one of typed, pool, memo, assistant' }], `${method} ${p}`);
  }
  assert.deepEqual([b.desk.listDirectives(b.id).map((d) => [d.text, d.origin, d.rev]), b.desk.pool()], [[['사람의 글', 'typed', 1]], []]);
});

test('the desk counts a beat as watching only from a person: a pilot, a hook or a kind it does not know watches nobody, however it beats (D90, D111)', () => {
  const now = { t: T0 };
  const state = new State(tmpDir('centaur-home-'), () => now.t);
  fs.writeFileSync(state.configFile(), JSON.stringify({ gate: { waitForNotified: true } }));
  const desk = new Desk({ state, clock: () => now.t });
  for (const actor of [PILOT, { kind: 'hook', id: 'hook', label: 'hook' }, { kind: 'robot', id: 'r', label: 'r' }]) {
    desk.markWatching(actor);
    desk.markWatching(actor, { notified: true });
  }
  assert.deepEqual([desk.watching(), desk.watchedFor('gate'), desk.watchedFor('question'), desk.watchers()], [false, false, false, []]);
  desk.markWatching();
  assert.deepEqual([desk.watching(), desk.watchers().map((w) => w.kind)], [true, ['page']], 'a caller that names no actor is still the page');
});

test('the desk\'s watcher kinds are the door\'s human kinds', () => {
  assert.deepEqual([...WATCHER_KINDS].sort(), [...HUMANS].sort());
  assert.ok(Object.isFrozen(WATCHER_KINDS));
});
