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
import { Desk } from '../../src/store/desk.js';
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

test('every route module takes its human kinds from auth.js (HUMANS): no copy of the list can grow a pilot unseen', () => {
  assert.deepEqual([...HUMANS], ['page', 'console', 'terminal']);
  assert.ok(Object.isFrozen(HUMANS));
  for (const name of fs.readdirSync(ROUTES_DIR).filter((n) => n.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROUTES_DIR, name), 'utf8'), /\['page', 'console', 'terminal'\]/, name);
  }
});
