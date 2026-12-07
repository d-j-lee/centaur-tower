// Session faces (D83): what the page draws when the viewer turns faces on. The kit (web/cast, brought from dj-assets by
// scripts/dj-sync.js --faces) reads a session's kind of work from its name, title, north star, branch and project, and
// the face is that kind's character; its expression is the strip's state, the alarm before it. The face's title is the
// kind in the interface's words, "(추정)" when the kit inferred it — never the character's name, which would be a second
// name for the session (D70). A session keeps its face: other sessions, their order and its own state do not change it,
// and a moment with nothing to read keeps the kind read before. None of it is in the page's boot graph or a snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir, T0 } from '../helpers.js';
import { writeTree, FakeSession } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Index } from '../../src/store/index.js';
import { bundleModules } from '../../src/snapshot/bundle.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { langKeys, setLang } from '../../web/js/i18n.js';
import * as kit from '../../web/cast/cast.js';
import { faceCharacter, faceMaker, facePicture, faceState, loadFaces } from '../../web/js/faces.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const CAST = JSON.parse(fs.readFileSync(path.join(WEB, 'cast', 'cast.json'), 'utf8'));
const STATES = ['needs_you', 'working', 'your_turn', 'idle', 'alarm'];

/** An overview row with only what a face reads. */
const row = (id, o = {}) => ({
  id, name: null, title: id.slice(0, 8), northStar: null, branch: null, project: 'shop', status: { state: 'working' },
  counts: { files: 0 }, agents: { total: 0 }, taskProgress: { total: 0 }, ...o,
});

test('every kind of the kit has its words in Korean and in English', () => {
  const { ko, en } = langKeys();
  const missing = CAST.roles.flatMap((r) => [...(ko.includes(`cast.role.${r.id}`) ? [] : [`ko cast.role.${r.id}`]), ...(en.includes(`cast.role.${r.id}`) ? [] : [`en cast.role.${r.id}`])]);
  assert.deepEqual(missing, []);
});

test('every picture the page can ask for is under web/cast: each kind\'s face, in each expression', () => {
  const missing = [];
  for (const r of CAST.roles) {
    const who = faceCharacter(CAST, r.id);
    assert.ok(who, `the kind ${r.id} has a face`);
    for (const st of STATES) {
      const src = facePicture(CAST, who, st);
      if (!src || !fs.existsSync(path.join(WEB, src))) missing.push(`${r.id} ${who} ${st}: ${src}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('a face says the session\'s kind, "(추정)" when the kit inferred it, never the character\'s name', () => {
  const faces = faceMaker(CAST);
  try {
    setLang('ko');
    const read = faces.of(row('a1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' }));
    assert.equal(read.kind, 'review');
    assert.equal(read.title, '검증 · 리뷰 (추정)');
    const told = faces.of(row('a2', { title: '[리뷰] 결제 모듈' }));
    assert.equal(told.kind, 'review');
    assert.equal(told.title, '검증 · 리뷰', 'a kind the session was tagged with is not inferred');
    const none = faces.of(row('a3'));
    assert.equal(none.kind, CAST.default);
    assert.match(none.title, /\(추정\)$/, 'the kit\'s default is a guess too');
    for (const f of [read, told, none]) {
      assert.ok(!f.title.includes(CAST.characters[f.character].name), `${f.title} does not name ${CAST.characters[f.character].name}`);
      assert.equal(f.character, faceCharacter(CAST, f.kind), 'the face is its kind\'s');
    }
    setLang('en');
    assert.equal(faces.of(row('a1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' })).title, 'Review & verify (inferred)');
  } finally { setLang('ko'); }
});

test('the expression is the strip\'s state, the alarm before it; the picture is the kit\'s for that expression', () => {
  assert.equal(faceState('needs_you', false), 'needs_you');
  assert.equal(faceState('working', false), 'working');
  assert.equal(faceState('working', true), 'alarm');
  assert.equal(faceState('your_turn', true), 'alarm');
  assert.equal(faceState('idle', false), 'idle');
  assert.equal(faceState('gone', false), 'idle', 'a state the kit does not know rests');
  const faces = faceMaker(CAST);
  const at = faces.of(row('b1', { status: { state: 'your_turn' } }), true);
  assert.equal(at.state, 'alarm');
  assert.equal(at.src, facePicture(CAST, at.character, 'alarm'));
  assert.equal(at.src, `cast/${CAST.characters[at.character].bust.alarm}`);
});

test('a picture path from the kit\'s data is followed only as <character>/bust/<state>.png under web/cast: nothing that climbs out, no scheme, no host', () => {
  const at = (p) => ({ ...CAST, characters: { x: { name: 'x', bust: { idle: p, alarm: p } } }, roles: [{ id: 'misc', cast: ['x'] }], host: 'x', default: 'misc' });
  const refused = [];
  for (const p of ['../../js/x.png', 'x/bust/../../../js/idle.png', '/x/bust/idle.png', 'javascript:alert(1)', 'https://evil/x.png', '//evil/x/bust/idle.png',
    'data:image/png;base64,AAAA', 'x/bust/idle.png?x=1', 'x/bust/idle.svg', 'x\\bust\\idle.png', 'x/full/idle.png', '']) {
    if (facePicture(at(p), 'x', 'idle') !== null) refused.push(`facePicture took ${JSON.stringify(p)}`);
    if (faceMaker(at(p)).of(row('p1', { status: { state: 'idle' } })) !== null) refused.push(`a face drawn from ${JSON.stringify(p)}`);
  }
  assert.deepEqual(refused, []);
  assert.equal(facePicture(at('x/bust/idle.png'), 'x', 'idle'), 'cast/x/bust/idle.png', 'the kit\'s own form is followed');
});

test('a session keeps its face: other sessions, their order and its own state do not change it, and a moment with nothing to read keeps its kind', () => {
  const a = row('c1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' });
  const b = row('c2', { title: '배포 스크립트 고쳐줘', branch: 'fix/deploy' });
  const one = faceMaker(CAST);
  const first = one.of(a).character;
  one.of(b);
  assert.equal(one.of(a).character, first);
  const other = faceMaker(CAST);
  other.of(b);
  assert.equal(other.of(a).character, first, 'a board in another order');
  assert.equal(one.of({ ...a, status: { state: 'idle' } }).character, first, 'a change of state is an expression, not a face');
  // The title gone for a moment (the row names it by its id), the branch with it: the kind read before stays.
  assert.equal(one.of({ ...a, title: 'c1', branch: null }).kind, 'review');
  // A tag the session is given is followed at once.
  assert.equal(one.of({ ...a, title: '[디버그] 결제 모듈' }).kind, 'recover');
});

test('the deck\'s face: the kind read from the board\'s row, the expression what the deck\'s own status line says', () => {
  const faces = faceMaker(CAST);
  const a = row('g1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay', status: { state: 'working' } });
  const deck = faces.of(a, false, 'needs_you');
  assert.equal(deck.kind, 'review');
  assert.equal(deck.state, 'needs_you', 'the state the deck says, not the row\'s');
  assert.equal(deck.src, facePicture(CAST, deck.character, 'needs_you'));
  assert.equal(faces.of(a, true, 'needs_you').state, 'alarm', 'the alarm of its line first');
  assert.equal(faces.of(a).state, 'working', 'a strip\'s: the row\'s own state');
});

test('a kit whose data or rules fail draws no face and throws nothing into the board', async () => {
  const odd = { ...CAST, roles: [] };
  assert.equal(faceMaker(odd).of(row('h1', { title: '결제 모듈 리뷰해줘' })), null, 'no kinds: the kit has no default to fall to');
  const loaded = await loadFaces({ get: async () => ({ ok: true, json: async () => odd }) });
  assert.equal(loaded?.of(row('h2')), null);
  const broken = faceMaker(CAST, { ...kit, classify: () => { throw new TypeError('the kit'); } });
  assert.equal(broken.of(row('h3')), null);
  assert.equal(faceMaker({ ...CAST, characters: { x: null } }).of(row('h4')), null, 'a character the kit holds as nothing');
});

test('a face is read once per change of what it is read from: a board drawn again reads no session again', () => {
  let read = 0;
  const faces = faceMaker(CAST, { ...kit, classify: (...args) => { read += 1; return kit.classify(...args); } });
  const a = row('d1', { title: '결제 모듈 리뷰해줘' });
  for (let i = 0; i < 5; i += 1) faces.of(a, i % 2 === 0);
  faces.of({ ...a, status: { state: 'needs_you' }, attention: [{ code: 'question' }] });
  assert.equal(read, 1);
  faces.of({ ...a, title: '결제 모듈 디버그' });
  assert.equal(read, 2);
});

test('a kit that does not load leaves the board without faces, and says nothing', async () => {
  const quiet = [];
  const was = console.error;
  console.error = (...args) => quiet.push(args);
  try {
    assert.equal(await loadFaces({ get: () => Promise.reject(new Error('offline')) }), null);
    assert.equal(await loadFaces({ get: async () => ({ ok: false, json: async () => CAST }) }), null);
    assert.equal(await loadFaces({ get: async () => ({ ok: true, json: async () => ({ roles: 'x' }) }) }), null);
    assert.equal(await loadFaces({ get: async () => ({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } }) }), null);
    const faces = await loadFaces({ get: async (url) => { assert.equal(url, 'cast/cast.json'); return { ok: true, json: async () => CAST }; } });
    assert.equal(typeof faces?.of, 'function');
  } finally { console.error = was; }
  assert.deepEqual(quiet, []);
});

test('faces are not in the page\'s boot graph: main.js asks for faces.js with import() inside a line, and the page links no cast file', () => {
  const js = bundleModules(path.join(WEB, 'js'), 'main.js');
  const ids = [...js.matchAll(/__def\("([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.includes('./main.js') && ids.length > 20, ids.join(' '));
  assert.ok(!ids.includes('./faces.js'), 'faces.js is not imported at boot');
  assert.deepEqual(ids.filter((id) => id.includes('cast')), [], 'nothing of the kit is imported at boot');
  const main = fs.readFileSync(path.join(WEB, 'js', 'main.js'), 'utf8').split('\n');
  const asks = main.filter((l) => l.includes("import('./faces.js')"));
  assert.equal(asks.length, 1, 'one place asks for the faces');
  assert.ok(!/^import/.test(asks[0]), 'not at a line\'s head, where the bundler reads a static import');
  assert.ok(!fs.readFileSync(path.join(WEB, 'index.html'), 'utf8').includes('cast/'), 'index.html links nothing of the kit');
});

test('a snapshot carries no face: no faces.js, nothing of the kit, no picture', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [new FakeSession({ id: 'f0000001-de00-4000-8000-000000000001', cwd: '/work/shop', start: 0, branch: 'review/pay' }).prompt('결제 모듈 리뷰해줘').end('끝')]);
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true });
  await index.scan();
  const html = renderSnapshot(await buildSnapshot(index));
  assert.ok(!html.includes('__def("./faces.js"'), 'faces.js is not bundled');
  for (const what of ['cast/cast.js', 'cast.json', 'cast.css', '/bust/', '.png']) assert.ok(!html.includes(what), what);
});
