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
async function boot(t, { extra = [], allowHosts = [], listen = '127.0.0.1', policy = null, sessions: given = null } = {}) {
  const root = tmpDir('centaur-claude-');
  const sessions = given ?? one();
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

test('presence, policy ack and the north star are routes for people, with their scope and remote (D111)', async () => {
  const names = ['presence.beat', 'policy.ack', 'northstar.pin', 'northstar.confirm'];
  const table = Object.fromEntries((await loadRoutes(ROUTES_DIR)).filter((r) => names.includes(r.name)).map((r) => [`${r.method} ${r.path}`, [r.name, r.scope, [...r.actors].sort().join(','), r.remote]]));
  assert.deepEqual(table, {
    'POST /api/presence': ['presence.beat', 'act', 'console,page,terminal', true],
    'POST /api/policy/ack': ['policy.ack', 'act', 'console,page,terminal', true],
    'PUT /api/sessions/:id/northstar': ['northstar.pin', 'act', 'console,page,terminal', true],
    'POST /api/sessions/:id/northstar/confirm': ['northstar.confirm', 'act', 'console,page,terminal', true],
  });
});

test('the autopilot\'s human routes: their scope, the people who may call them, and whether beyond loopback (D112)', async () => {
  const table = Object.fromEntries((await loadRoutes(ROUTES_DIR)).filter((r) => r.name.startsWith('autopilot.')).map((r) => [`${r.method} ${r.path}`, [r.name, r.scope, [...r.actors].sort().join(','), r.remote]]));
  assert.deepEqual(table, {
    'POST /api/autopilot/off': ['autopilot.off', 'act', 'console,page,terminal', true],
    'PUT /api/autopilot/gauge': ['autopilot.gauge', 'admin', 'console,page,terminal', false],
    'PUT /api/autopilot/partitions/:pid': ['autopilot.declare', 'admin', 'console,page,terminal', false],
    'POST /api/autopilot/partitions/:pid/confirm': ['autopilot.confirm', 'admin', 'console,page,terminal', false],
    'GET /api/autopilot/journal': ['autopilot.journal', 'read-sensitive', 'console,page,terminal', true],
    'GET /api/autopilot/directions': ['autopilot.directions', 'read-sensitive', 'console,page,terminal', true],
    'PUT /api/autopilot/direction': ['autopilot.direction.set', 'act', 'console,page,terminal', true],
    'POST /api/autopilot/direction/confirm': ['autopilot.direction.confirm', 'act', 'console,page,terminal', true],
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

/** Steps over the string or template literal that opens at `i`: the index of its closing quote. */
function pastString(text, i) {
  const q = text[i];
  for (i += 1; i < text.length && text[i] !== q; i += 1) if (text[i] === '\\') i += 1;
  return i;
}
/**
 * The argument text of every call `name(…)` in a source, on one line: brackets matched, strings and template literals
 * stepped over, so a comma or a bracket inside a message does not end it, and a call that spans lines is read whole.
 */
function callsOf(text, name) {
  const calls = [];
  for (const m of text.matchAll(new RegExp(`\\b${name}\\(`, 'g'))) {
    let i = m.index + m[0].length;
    const from = i;
    for (let depth = 1; i < text.length && depth > 0; i += 1) {
      const c = text[i];
      if (c === "'" || c === '"' || c === '`') i = pastString(text, i);
      else if ('([{'.includes(c)) depth += 1;
      else if (')]}'.includes(c)) depth -= 1;
    }
    calls.push(text.slice(from, i - 1).replace(/\s+/g, ' ').trim());
  }
  return calls;
}
const httpErrorCalls = (text) => callsOf(text, 'HttpError');
/** A call's arguments (or an object literal's properties), split at the commas outside brackets and strings, each trimmed. */
function argsOf(list) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (c === "'" || c === '"' || c === '`') i = pastString(list, i);
    else if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (c === ',' && depth === 0) { out.push(list.slice(from, i).trim()); from = i + 1; }
  }
  const last = list.slice(from).trim();
  if (last) out.push(last);
  return out;
}
/** Whether an argument is an object literal with a `code` property of its own (`code: …`, or `code` alone) — not the word in a message. */
const hasCode = (arg) => /^\{.*\}$/.test(arg) && argsOf(arg.slice(1, -1)).some((p) => /^(?:code|'code'|"code")\s*(?::|$)/.test(p));
/** Whether an `HttpError(status, message, options)` call gives its refusal a code: in its options, not in its words. */
const coded = (call) => hasCode(argsOf(call)[2] ?? '');

// Every refusal a route makes without a code, and why no surface that words refusals (the page, the cockpit) meets it.
// A refusal not listed here carries a code and the words for it (rule 10, the test above); one listed here that a
// surface can meet needs a code instead.
const UNCODED_ROUTE_REFUSALS = [
  ['authority.js', "400, 'launcher must be true or false'", 'only the cockpit sends `launcher`, and only as true'],
  ['authority.js', "400, 'only a page link goes to a browser launcher'", 'only the cockpit sends `launcher`, and only with a page link'],
  ['desk.js', '400, err.message', "the desk's refusals in UNCODED, each with its reason in UNCODED_DESK_REFUSALS"],
  ['validate.js', "400, 'directive text is empty'", 'the page and the cockpit send a text only when it has more than spaces: their send controls are off otherwise'],
  ['validate.js', "400, `origin must be one of ${PERSON_ORIGINS.join(', ')}`", 'the page sends only an origin it knows (web/js/notes.js HUMAN) — pilot only with the words of a pilot item or draft, of which none is made while the pilot has no route of its own (a person who says pilot is refused here, and only a pilot draft becomes a pilot item); the cockpit\'s client passes one only when a caller gives it, and none does (a new directive, an edit of one, a draft for the pool)'],
  ['validate.js', "400, 'north star text is empty'", 'the page\'s Save is off for a blank text (deck.js), and the cockpit\'s editor sends none (the \'empty\' hint, src/core/keymap.js)'],
  ['validate.js', "400, 'direction text is empty'", 'the page and the cockpit send no blank direction: their save is off while the text is blank (web/js/pilot.js DirectionCard, src/cli/cockpit/app.js sendEditor)'],
  ['validate.js', "400, 'shown is true, or left out'", 'the page and the cockpit send shown only as true, from an editor opened empty on a revision only shown (web/js/pilot.js DirectionEditor, src/cli/cockpit/app.js sendEditor), and leave it out otherwise'],
  ['desk.js', "400, 'decision must be allow or deny'", 'the page\'s buttons and the cockpit\'s keys send allow or deny, nothing else'],
  ['desk.js', "400, 'invalid session id'", 'only the hook calls /hook/context'],
  ['desk.js', "400, 'invalid session id'", 'only the hook calls /hook/approval'],
];
// The desk's own refusals the desk routes pass on without a code (routes/desk.js UNCODED), and why none is met.
const UNCODED_DESK_REFUSALS = {
  empty: 'as "directive text is empty": the page and the cockpit send no blank text (an item, a memo, a draft)',
  bad_origin: 'as the origin refusal above: no surface sends an origin the desk does not know',
  bad_scope: 'the memo routes pass "*" or a session id they have already checked (unsafe_id)',
  bad_decision: 'the route refuses any decision but allow or deny before the desk sees it',
};

const HTTP_JS = path.join(ROUTES_DIR, '..', 'http.js');
// Every refusal src/server/http.js makes itself without a code (the door, the body reader, the static files, the handlers
// that predate the registry), and why: no surface that words refusals (the page, the cockpit) meets it, or each words it
// by its status, or — the Host check alone — only a page left open across a restart can, and the tower's sentence is the
// one that helps there. `send …` is an answer the handler sends without throwing.
const UNCODED_TOWER_REFUSALS = [
  ['http.js', "400, 'invalid JSON'", 'the page\'s and the cockpit\'s clients send JSON.stringify of an object, or no body'],
  ['http.js', "400, 'the body must be a JSON object'", 'the page\'s and the cockpit\'s clients send JSON.stringify of an object, or no body'],
  ['http.js', "404, 'not found'", 'a static file outside web/: the browser fetches the page\'s files, and nothing words what it gets'],
  ['http.js', "404, 'not found'", 'a static file that is not there: the browser fetches the page\'s files, and nothing words what it gets'],
  ['http.js', "404, 'not found'", 'an /api path outside sessions/ that no route or handler answers: the clients ask only for paths this tower answers'],
  ['http.js', "404, 'not found'", 'a sessions/ path no handler answers: the clients ask only for paths this tower answers'],
  ['http.js', "404, 'unknown approval'", 'only the hook asks /hook/approval/<id>'],
  ['http.js', "404, 'not found'", 'a /hook path no handler answers: only the hook calls /hook'],
  ['http.js', "403, 'hook endpoints are not available to browsers'", 'only the hook calls /hook, with its header and no Origin'],
  ['http.js', "400, 'malformed request path'", 'the clients encode every id they put in a path (encodeURIComponent)'],
  ['http.js', "405, 'method not allowed'", 'a write outside /api and /hook: the clients write only under /api'],
  ['http.js', "401, 'not authenticated'", 'met, and worded by its status: the page says it is locked out (err.locked, format.js explain), the cockpit that its credential was let go (port.js, revoked)'],
  ['http.js', "send 404, { error: 'unknown agent' }", 'the page reads a 404 for a subagent by its status (main.js loadDetail), and the cockpit asks for none'],
  ['http.js', '403, hostRefusal(hostname)', 'the page loads only through this check, and the cockpit and the hooks ask at the address the tower\'s record names, which it answers to (src/cli/tower.js); only a page left open while the tower was started again without the name it was opened by meets it, and the tower\'s sentence names that name and the --allow-host that lets it in'],
];

test('every refusal a route makes carries a code the page words, but those listed with the reason no surface meets them (CLAUDE.md rule 10)', async () => {
  // The route modules, and the checks they share with the pilot's routes (src/server/validate.js), whose refusals are theirs.
  const sources = [
    ...fs.readdirSync(ROUTES_DIR).filter((n) => n.endsWith('.js')).sort().map((name) => [name, path.join(ROUTES_DIR, name)]),
    ['validate.js', path.join(ROUTES_DIR, '..', 'validate.js')],
  ];
  const found = [];
  for (const [name, file] of sources) {
    for (const args of httpErrorCalls(fs.readFileSync(file, 'utf8'))) if (!coded(args)) found.push(`${name} ${args}`);
  }
  const listed = UNCODED_ROUTE_REFUSALS.map(([file, args]) => `${file} ${args}`);
  assert.deepEqual(found.sort(), listed.sort(), 'a refusal without a code that is not listed (give it a code and its words), or one listed that is gone');
  // The scan itself finds the coded ones too: it is reading the calls, not missing them.
  const all = sources.flatMap(([, file]) => httpErrorCalls(fs.readFileSync(file, 'utf8')));
  assert.ok(all.length >= 30 && all.some((a) => a.includes("code: 'assist_off'")), `${all.length} calls`);
  const { UNCODED } = await import('../../src/server/routes/desk.js');
  assert.ok(UNCODED instanceof Set, 'routes/desk.js exports the desk refusals it passes on without a code');
  assert.deepEqual([...UNCODED].sort(), Object.keys(UNCODED_DESK_REFUSALS).sort());
});

test('every refusal src/server/http.js makes itself carries a code the page words, but those listed with the reason (CLAUDE.md rule 10)', () => {
  const text = fs.readFileSync(HTTP_JS, 'utf8');
  const calls = httpErrorCalls(text);
  // An answer sent with a 4xx written out and no code in its body is a refusal too, on one line or over several.
  const sends = callsOf(text, 'send').map(argsOf).filter(([res, status]) => res === 'res' && /^4\d\d$/.test(status ?? ''));
  const found = [
    ...calls.filter((args) => !coded(args)).map((args) => `http.js ${args}`),
    ...sends.filter(([, , body]) => !hasCode(body ?? '')).map(([, status, body]) => `http.js send ${status}, ${body}`),
  ];
  const listed = UNCODED_TOWER_REFUSALS.map(([file, args]) => `${file} ${args}`);
  assert.deepEqual(found.sort(), listed.sort(), 'a refusal without a code that is not listed (give it a code and its words), or one listed that is gone');
  assert.ok(UNCODED_TOWER_REFUSALS.every(([, , why]) => why.length > 20), 'each with its reason');
  // The scan finds the coded ones too: it is reading the calls, not missing them.
  assert.ok(calls.length >= 20 && calls.some((a) => a.includes("code: 'origin_refused'")) && calls.some((a) => a.includes("code: 'unsafe_id'")), `${calls.length} calls`);
});

test('a session the tower shows under an id it does not use as a file name: an item, a memo, a draft or a north star for it is refused as unsafe_id, in the page\'s words', async (t) => {
  const odd = fake({ id: 'odd id' }).prompt('hello').end('done');
  const b = await boot(t, { sessions: [odd] });
  assert.ok(b.index.entries.has('odd id'), 'the tower shows it');
  const sid = encodeURIComponent('odd id');
  const said = async (p, init = {}) => { const r = await b.call('page', p, init); return [r.status, (await r.json()).code ?? null]; };
  const post = (p, body) => said(p, { method: 'POST', body: JSON.stringify(body) });
  assert.deepEqual(await post(`/api/sessions/${sid}/directives`, { text: '지시' }), [400, 'unsafe_id']);
  assert.deepEqual(await post(`/api/sessions/${sid}/memos`, { text: '메모' }), [400, 'unsafe_id']);
  assert.deepEqual(await said(`/api/sessions/${sid}/memos`), [400, 'unsafe_id']);
  const draft = b.desk.poolAdd('초안');
  assert.deepEqual(await post(`/api/pool/${draft.id}/assign`, { sessionId: 'odd id', when: 'now', rev: draft.rev }), [400, 'unsafe_id']);
  // The north star, pinned from the page's editor or the cockpit's (both PUT it): the route northstar.pin.
  assert.deepEqual(await said(`/api/sessions/${sid}/northstar`, { method: 'PUT', body: JSON.stringify({ text: '목표' }) }), [400, 'unsafe_id']);
  const { langKeys, setLang, getLang, tOr } = await import('../../web/js/i18n.js');
  const { ko, en } = langKeys();
  assert.ok(ko.includes('err.code.unsafe_id') && en.includes('err.code.unsafe_id'));
  const was = getLang();
  t.after(() => setLang(was));
  for (const [lang, words] of [['ko', [/북극성/, /읽음/, /보좌 세션/]], ['en', [/north star/, /seen/, /assisting session/]]]) {
    setLang(lang);
    for (const w of words) assert.match(tOr('err.code.unsafe_id', ''), w, `${lang}: the words cover ${w}`);
  }
});

test('a session the tower shows under an id it does not use as a file name, marked seen (the page\'s deck, the cockpit\'s key): refused as unsafe_id, not a 500 the tower logs as its own error', async (t) => {
  const ids = ['odd id', '.hidden', 'a'.repeat(200)];
  const b = await boot(t, { sessions: ids.map((id) => fake({ id }).prompt('hello').end('done')) });
  for (const id of ids) {
    assert.ok(b.index.entries.has(id), `the tower shows ${id.slice(0, 20)}`);
    const r = await b.call('page', `/api/sessions/${encodeURIComponent(id)}/seen`, { method: 'POST', body: '{}' });
    const body = await r.json();
    assert.deepEqual([r.status, body.code ?? null], [400, 'unsafe_id'], `${id.slice(0, 20)}: ${JSON.stringify(body)}`);
  }
  assert.deepEqual(b.logged, [], 'nothing the tower takes for its own error');
  // A session whose id is a file name is marked as before.
  const ok = await boot(t);
  assert.equal((await ok.call('page', `/api/sessions/${ok.sessions[0].id}/seen`, { method: 'POST', body: '{}' })).status, 200);
});
