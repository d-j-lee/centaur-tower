// The status line's one-line face (D99): the tower's glance writer reads each session's kind of work once, from its whole
// overview row with the page's own rules (src/cli/tower.js glanceFaces, web/js/faces.js faceMaker), and puts only the kind
// and the character in the glance entry; `centaur statusline --face` picks that character's face from dj's one-line faces
// (src/cli/termface.js, web/dj/terminal/faces.json). So a session wears the same character in the status line as on the
// page (D46), on every coherence fixture and on rows whose north star, shape or short title decide the kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { FakeSession, writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index, procStartOf } from '../../src/store/index.js';
import { writeGlance } from '../../src/store/glance.js';
import { statusRows } from '../../src/cli/statusline.js';
import { faceText, termFaces, TOWER_GLYPHS } from '../../src/cli/termface.js';
import { glanceFaces, glanceFileWithFaces } from '../../src/cli/tower.js';
import { faceMaker } from '../../web/js/faces.js';
import { STATE_GLYPH, WAKE_GLYPH, wakeGlyph } from '../../web/js/words.js';
import { setLang } from '../../web/js/i18n.js';
import { FIXTURES, sessionOf, statusInputOf, UPTIME } from '../fixtures/surfaces.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FACES = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/dj/terminal/faces.json'), 'utf8')).faces;
const CAST = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/cast/cast.json'), 'utf8'));
const MIN = 60_000;
const NOW = Date.parse('2026-12-12T09:00:00.000Z');

test.afterEach(() => setLang('ko'));

test('faceText: a string of at most 12 characters, with no control or format character, every one a single cell, and none of the tower\'s own glyphs', () => {
  for (const ok of ['ᕦ(ᵒᴥᵒ)ᕤ', '(ᵔᴗᵔ)', '><(((ᵒ>', 'x'.repeat(12)]) assert.equal(faceText(ok), ok, ok);
  for (const bad of [null, undefined, 3, {}, '', 'x'.repeat(13), 'a\u001bb', 'a\u0007b', 'a\nb', 'a‮b', 'a​b', '(한)', '(ᵔ😀ᵔ)', 'é', '(ᵒᴗᵒ)✓', '(ᵔᴗᵔ)!']) {
    assert.equal(faceText(bad), null, JSON.stringify(bad));
  }
  // A wide letter beside a zero-width mark adds up to as many cells as characters, but not one cell each: refused.
  assert.equal(faceText('(o\u{d55c}\u{301}o)'), null, 'a wide letter beside a combining mark');
  // A face never says what the tower's own glyphs say in its terminals (✓ passed or allowed, ● working, ⚑ needs you …).
  for (const g of TOWER_GLYPHS) assert.equal(faceText(`(o${g}o)`), null, g);
});

test('the tower\'s glyphs a face may not hold: the terminals\' vocabulary, and every glyph the words give a state or a wake', () => {
  for (const g of ['✓', '✗', '●', '⚑', '◆', '○', '△', '⊘', '✕', '✎', '!', '↻', '⚙', '✉', ...Object.values(STATE_GLYPH), ...Object.values(WAKE_GLYPH)]) assert.ok(TOWER_GLYPHS.has(g), g);
  // A turn the tower woke (D93) has its glyph beside WAKE_GLYPH's: a face may not hold it either.
  assert.ok(TOWER_GLYPHS.has(wakeGlyph('tower')), wakeGlyph('tower'));
  assert.equal(faceText(`(o${wakeGlyph('tower')}o)`), null);
});

test('termFaces: dj\'s faces by character from web/dj/terminal/faces.json, only those the status line may print; nothing else is a character', () => {
  const face = termFaces();
  assert.equal(typeof face, 'function');
  assert.equal(face('dudeo'), FACES.dudeo.face);
  assert.equal(face('bungeo'), FACES.bungeo.face);
  // The review kind's face ends in ✓, which reads as "verified" in the tower's terminals: it is not printed.
  assert.match(FACES.gotgami.face, /✓/);
  assert.equal(face('gotgami'), null);
  for (const id of ['nobody', '__proto__', 'constructor', 'toString', '', null, 7]) assert.equal(face(id), null, String(id));
});

test('termFaces: none when faces.json is missing, broken or not dj\'s shape — the status line then prints no face', () => {
  const dir = tmpDir('centaur-termface-');
  const at = (body) => { const file = path.join(dir, `${Math.random().toString(16).slice(2)}.json`); if (body !== null) fs.writeFileSync(file, body); return file; };
  assert.equal(termFaces({ file: at(null) }), null, 'missing');
  for (const body of ['{', 'null', '[]', '{"faces":[]}', '{"faces":null}', '{"faces":{"x":{"face":"(한)"}}}', '{"faces":{"x":"(o_o)"}}']) assert.equal(termFaces({ file: at(body) }), null, body);
  assert.equal(termFaces({ read: () => { throw new Error('EACCES'); } }), null, 'unreadable');
  assert.equal(termFaces({ file: at('{"faces":{"x":{"face":"(o_o)"},"y":{"face":"(o✓o)"}}}') })('x'), '(o_o)');
});

/** A session's registry entry whose process is this test's own, as the coherence fixtures write it. */
const alive = (now, extra = {}) => ({ pid: process.pid, startedAt: now - 5000, procStart: procStartOf(process.pid), ...extra });
const extra = (n, o) => new FakeSession({ id: `fd${String(n).padStart(6, '0')}-face-4000-8000-${String(n).padStart(12, '0')}`, cwd: `/work/faces/zz-row${n}`, start: NOW - 10 * MIN, ...o });
/**
 * Rows whose kind is decided by what a glance entry does not carry: a north star that outweighs the title, the shape of the
 * work (files changed), a title too short for the glance to keep, a name the human gave. The kind each one comes to on the page.
 */
const EXTRAS = [
  { kind: 'secure', make: (now) => extra(1).title('Fix flaky login').prompt('보안 취약점을 점검해 주고 정리해 주세요').say('살펴봅니다.').pending('Read', { file_path: '/work/faces/zz-row1/a.js' }).live('busy', alive(now)) },
  {
    kind: 'build',
    make: (now) => {
      const s = extra(2).prompt('abcdefgh ijklmnop');
      for (let i = 0; i < 10; i += 1) s.tool('Edit', { file_path: `/work/faces/zz-row2/f${i}.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
      return s.end('끝났습니다.').live('idle', alive(now));
    },
  },
  { kind: 'review', make: (now) => extra(3).title('abc').prompt('이 변경을 꼼꼼히 리뷰해 주세요').say('봅니다.').pending('Read', { file_path: '/work/faces/zz-row3/a.js' }).live('busy', alive(now)) },
  { kind: 'assist', make: (now) => extra(4, { name: 'release-notes' }).prompt('abcdefgh ijklmnop').say('씁니다.').pending('Read', { file_path: '/work/faces/zz-row4/a.js' }).live('busy', alive(now)) },
];

/** Every coherence fixture and the extra rows in one tree, the index a tower holds over it, and its glance with faces. */
async function towerOver(faces) {
  const dir = tmpDir('centaur-termface-tower-');
  const root = path.join(dir, 'claude');
  const home = path.join(dir, 'home');
  const fixtures = FIXTURES.map((fixture) => ({ fixture, s: sessionOf(fixture, NOW) }));
  const extras = EXTRAS.map((x) => ({ ...x, s: x.make(NOW) }));
  writeTree(root, [...fixtures.map((f) => f.s), ...extras.map((x) => x.s)]);
  const clock = () => NOW;
  const state = new State(home, clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots: [root], state, desk, now: clock, uptime: UPTIME });
  await index.scan();
  const rows = index.overview().sessions;
  const { file } = glanceFileWithFaces({ index, desk, state, now: NOW, faces });
  index.stop?.();
  return { home, rows, file, fixtures, extras };
}

test('the glance carries the character the page draws for the same session (D46) — every coherence fixture, and rows a north star, a shape, a short title or a name decide — and the status line puts that character\'s face first', async () => {
  const faces = await glanceFaces();
  assert.equal(typeof faces, 'function', 'the tower reads faces with the kit it serves');
  const { home, rows, file, fixtures, extras } = await towerOver(faces);
  const page = faceMaker(CAST);
  const byId = new Map(file.sessions.map((e) => [e.id, e]));
  assert.equal(rows.length, FIXTURES.length + EXTRAS.length);
  let drawn = 0;
  for (const row of rows) {
    const seen = page.of(row);
    const entry = byId.get(row.id);
    assert.deepEqual(entry.face, seen ? { kind: seen.kind, character: seen.character } : null, `${row.id}: the glance's face is the page's`);
    if (seen) drawn += 1;
    if (entry.face) assert.deepEqual(Object.keys(entry.face), ['kind', 'character'], `${row.id}: two ids, nothing it was read from`);
  }
  assert.ok(drawn >= rows.length - 2, `the page draws a face for nearly every row (${drawn}/${rows.length})`);
  for (const x of extras) assert.equal(byId.get(x.s.id).face?.kind, x.kind, `${x.kind}: read from the whole row`);

  writeGlance(home, file, { now: NOW });
  const termFace = termFaces();
  const sessions = [...fixtures.map(({ fixture, s }) => ({ s, text: JSON.stringify(statusInputOf(fixture, s, NOW)) })), ...extras.map(({ s }) => ({ s, text: JSON.stringify(statusLineInput(s)) }))];
  let printed = 0;
  for (const { s, text } of sessions) {
    const [first] = statusRows({ text, home, now: NOW, cols: 400, write: false, face: termFace }).rows;
    const character = page.of(rows.find((r) => r.id === s.id))?.character ?? null;
    const want = character && Object.hasOwn(FACES, character) ? faceText(FACES[character].face) : null;
    if (want) {
      printed += 1;
      assert.deepEqual(first.slice(0, 2), [['', want], ['', ' ']], `${s.id}: ${character}'s face first, in no colour (D78)`);
    } else {
      assert.ok(!Object.values(FACES).some((f) => first[0]?.[1] === f.face), `${s.id}: no face where none may be printed (${character})`);
    }
  }
  assert.ok(printed >= sessions.length / 2, `faces printed for most sessions (${printed}/${sessions.length})`);
  // The review kind's face (✓) is not printed: its session's line starts as it does without --face.
  const review = extras.find((x) => x.kind === 'review').s;
  const plain = statusRows({ text: JSON.stringify(statusLineInput(review)), home, now: NOW, cols: 400, write: false }).rows;
  assert.deepEqual(statusRows({ text: JSON.stringify(statusLineInput(review)), home, now: NOW, cols: 400, write: false, face: termFace }).rows, plain);
});

test('the glance writer reads the face with the kit it is given, its data and its rules both (no second copy of the kit mixed in); without a kit, no face', async () => {
  // A kit whose rules call every session's work "care": every face is care's first character the data holds.
  const web = tmpDir('centaur-termface-web-');
  fs.mkdirSync(path.join(web, 'cast'));
  const cast = { ...CAST, roles: CAST.roles.map((r) => (r.id === 'care' ? { ...r, cast: ['noknogi', ...r.cast] } : r)) };
  fs.writeFileSync(path.join(web, 'cast', 'cast.json'), JSON.stringify(cast));
  fs.writeFileSync(path.join(web, 'cast', 'cast.js'), `export const BASIS = { default: 0, shape: 1, keyword: 2, tag: 3, override: 4 };
export function classify() { return { role: 'care', basis: 'keyword', score: 1, reason: 'copy' }; }
`);
  const faces = await glanceFaces({ web });
  const { file } = await towerOver(faces);
  const got = new Set(file.sessions.map((e) => JSON.stringify(e.face)));
  assert.deepEqual([...got], [JSON.stringify({ kind: 'care', character: 'noknogi' })]);
  // No kit where the tower looks, or one that does not read: the glance is written without faces.
  assert.equal(await glanceFaces({ web: tmpDir('centaur-termface-empty-') }), null);
  const broken = tmpDir('centaur-termface-broken-');
  fs.mkdirSync(path.join(broken, 'cast'));
  fs.writeFileSync(path.join(broken, 'cast', 'cast.json'), '{ not json');
  fs.writeFileSync(path.join(broken, 'cast', 'cast.js'), 'export const BASIS = {};\n');
  assert.equal(await glanceFaces({ web: broken }), null);
  const none = await towerOver(null);
  assert.ok(none.file.sessions.every((e) => e.face === null));
});

test('the glance writer keeps a kind through a moment with nothing to read as a page that drew the face before it does; a page that reads after it reads afresh (D99: the status line agrees with that page)', async () => {
  // The tower's faceMaker lives as long as the tower, as a page's lives as long as its faces stay on (web/js/faces.js). So the
  // status line wears the character of a page whose faces drew this session before its words stopped saying its kind; a page
  // that first reads it after that (loaded later, a strip that skipped a blank title, faces switched off and on) reads the
  // kit's default and may show another, as two pages loaded at different times may (accepted, D99 대가).
  const faces = await glanceFaces();
  const open = faceMaker(CAST);
  const said = { id: 'fe000001-face-4000-8000-000000000001', title: '보안 취약점 점검', status: { state: 'working' } };
  const silent = { ...said, title: 'abcd efgh ijkl' };
  const first = faces(said);
  assert.deepEqual(first, { kind: open.of(said).kind, character: open.of(said).character });
  assert.equal(first.kind, 'secure');
  assert.deepEqual(faces(silent), first, 'the glance keeps the kind read before');
  assert.equal(open.of(silent).character, first.character, 'as the page that drew it before does');
  const fresh = faceMaker(CAST).of(silent);
  assert.notEqual(fresh.character, first.character, 'a page loaded after reads the kit\'s default afresh');
  assert.deepEqual((await glanceFaces())(silent), { kind: fresh.kind, character: fresh.character }, 'and so does a tower started after');
});
