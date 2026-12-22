// The tower's glance writer reads faces on the event loop the hooks' requests share (D99). Its work must follow what
// changed, not the fleet's size: a session's kind is read once while what it is read from stays, however many sessions
// there are — the tower's face maker keeps one kind per session of its fleet, with no cap below the fleet (the page's
// 1,000, web/js/faces.js KEPT, made every rebuild of a larger fleet read every session again) — and it forgets the
// sessions that left the fleet. Faces are read only for the sessions the glance file carries (src/store/glance.js
// MAX_SESSIONS, in the fleet's order). Counted in calls of the kit's classify, never in milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import * as kit from '../../web/cast/cast.js';
import { faceMaker } from '../../web/js/faces.js';
import { MAX_SESSIONS } from '../../src/store/glance.js';
import { glanceFaces, glanceFileWithFaces } from '../../src/cli/tower.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CAST = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'cast', 'cast.json'), 'utf8'));
const TITLES = ['보안 취약점 점검', 'Refactor the payment module', '릴리스 노트 쓰기', 'Fix the flaky login test', '문서 다듬기', 'Review PR 42'];
const idOf = (tag, i) => `${tag}${String(i).padStart(7, '0')}-face-4000-8000-000000000000`;
const rowsOf = (n, tag = 'a') => Array.from({ length: n }, (_, i) => ({
  id: idOf(tag, i), title: `${TITLES[i % TITLES.length]} ${i}`, project: `proj-${i % 40}`,
  status: { state: i % 7 === 0 ? 'working' : 'idle', since: 1_000 + i }, score: i % 13, lastTs: 1_000 + i,
}));
const indexOf = (rows) => ({ overview: () => ({ sessions: rows, approvals: [] }), account: () => ({ intake: null, stopped: null }), stopDetailOf: () => null });
const desk = { watching: () => false };
const state = { config: () => ({ gate: { enabled: true } }) };
const rebuild = (rows, faces) => glanceFileWithFaces({ index: indexOf(rows), faces, desk, state, now: 10_000 });

/** The kit's own rules, each call of classify counted. */
const counted = () => { const seen = { calls: 0 }; return { seen, kit: { BASIS: kit.BASIS, classify: (...a) => { seen.calls += 1; return kit.classify(...a); } } }; };

/** The tower's faces (glanceFaces) over a kit in a web folder of its own whose classify counts its calls. */
async function countingTower() {
  const web = tmpDir('centaur-faces-web-');
  fs.mkdirSync(path.join(web, 'cast'));
  fs.writeFileSync(path.join(web, 'cast', 'cast.json'), JSON.stringify(CAST));
  const real = pathToFileURL(path.join(ROOT, 'web', 'cast', 'cast.js')).href;
  fs.writeFileSync(path.join(web, 'cast', 'cast.js'), `import * as kit from ${JSON.stringify(real)};
export const BASIS = kit.BASIS; export const STATES = kit.STATES;
export const seen = { calls: 0 };
export function classify(...a) { seen.calls += 1; return kit.classify(...a); }
`);
  const faces = await glanceFaces({ web });
  const { seen } = await import(pathToFileURL(path.join(web, 'cast', 'cast.js')).href);
  return { faces, seen };
}

test('the glance carries at most MAX_SESSIONS sessions, and the writer says how many in one place', () => {
  assert.equal(MAX_SESSIONS, 200);
});

test('a page\'s face maker keeps its cap: past 1,000 sessions the one read longest ago is read again', () => {
  const { seen, kit: k } = counted();
  const page = faceMaker(CAST, k);
  const rows = rowsOf(1_001, 'p');
  for (const r of rows) page.of(r);
  assert.equal(seen.calls, 1_001);
  page.of(rows[1_000]);
  assert.equal(seen.calls, 1_001, 'the newest is kept');
  page.of(rows[0]);
  assert.equal(seen.calls, 1_002, 'the oldest went at the 1,001st');
});

test('a face maker with no cap reads each of 2,500 sessions once, however often the board is drawn again; keepOnly forgets the sessions not named', () => {
  const { seen, kit: k } = counted();
  const tower = faceMaker(CAST, k, { kept: Infinity });
  const rows = rowsOf(2_500, 'q');
  for (let pass = 0; pass < 3; pass += 1) for (const r of rows) tower.of(r);
  assert.equal(seen.calls, 2_500, 'every session read once, in three passes');
  tower.keepOnly(new Set(rows.slice(0, 2_000).map((r) => r.id)));
  for (const r of rows) tower.of(r);
  assert.equal(seen.calls, 3_000, 'the 500 forgotten are read again, the 2,000 kept are not');
});

test('a rebuild of 2,500 sessions — more than the page\'s cap — reads faces only for the sessions the glance carries, and a rebuild with nothing changed reads none', async () => {
  const { faces, seen } = await countingTower();
  const rows = rowsOf(2_500);
  const { file } = rebuild(rows, faces);
  const first = seen.calls;
  assert.ok(first > 0, 'faces were read');
  assert.ok(first <= MAX_SESSIONS, `${first} kinds read for a glance that carries ${MAX_SESSIONS}`);
  const carried = file.sessions.slice(0, MAX_SESSIONS);
  assert.ok(carried.every((e) => e.face !== null && typeof e.face.character === 'string'), 'each carried session has its face');
  assert.ok(file.sessions.slice(MAX_SESSIONS).every((e) => e.face === null), 'the ones past it are not read');
  rebuild(rows, faces);
  rebuild(rows, faces);
  assert.equal(seen.calls, first, 'the second and third rebuilds read no kind');
  // A carried session whose title changed is read again, and only that one.
  const at = rows.findIndex((r) => r.id === carried[MAX_SESSIONS - 1].id);
  rows[at] = { ...rows[at], title: 'Security audit of the auth flow' };
  rebuild(rows, faces);
  assert.equal(seen.calls - first, 1);
});

test('the tower\'s faces forget a session that left the fleet, and keep one that only fell out of the glance\'s first MAX_SESSIONS', async () => {
  const { faces, seen } = await countingTower();
  const rows = rowsOf(300, 'r');
  const { file } = rebuild(rows, faces);
  const carried = new Set(file.sessions.slice(0, MAX_SESSIONS).map((e) => e.id));
  const one = rows.find((r) => carried.has(r.id));
  const before = seen.calls;
  // The session leaves the fleet (its transcript went past the index's days) and comes back: its kind is read afresh.
  rebuild(rows.filter((r) => r !== one), faces);
  const after = seen.calls;
  rebuild(rows, faces);
  assert.ok(seen.calls - after >= 1, 'a session that left is read again when it comes back');
  // A session still in the fleet keeps its kind while others push it past the glance's first MAX_SESSIONS.
  const busy = rowsOf(MAX_SESSIONS, 's').map((r) => ({ ...r, status: { state: 'needs_you', since: 9_000 }, score: 99, lastTs: 9_000 }));
  const mixed = rebuild([...rows, ...busy], faces).file;
  assert.ok(mixed.sessions.slice(0, MAX_SESSIONS).every((e) => e.id.startsWith('s')), 'the sessions that wait for the human come first');
  const mark = seen.calls;
  rebuild(rows, faces);
  assert.equal(seen.calls, mark, 'the sessions pushed out and back are not read again');
  assert.ok(before > 0);
});
