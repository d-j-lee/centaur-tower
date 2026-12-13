// What scripts/dj-sync.js brought in from dj-assets stays as it brought it: every file web/dj/SOURCE.json lists is there
// with its hash (no hand edit), nothing else sits under web/dj or web/cast but the tower's own README, the bridge only
// sets colour tokens in the tower's three root blocks, and the page links it right after its own sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEMES, hashOf, themeProblems } from '../../scripts/dj-sync.js';
import { cells } from '../../src/cli/term.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel));
const SOURCE = JSON.parse(read('web/dj/SOURCE.json').toString('utf8'));
const OWN = ['web/dj/README.md', 'web/dj/SOURCE.json'];

/** Every file under `dir` (from the checkout), by its path from the checkout. */
const filesUnder = (dir) => {
  const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((n) => walk(path.join(p, n))) : [path.relative(ROOT, p).split(path.sep).join('/')]);
  return fs.existsSync(path.join(ROOT, dir)) ? walk(path.join(ROOT, dir)) : [];
};

test('web/dj/SOURCE.json says where the materials came from: dj-assets, a full commit, a version, a theme, whether faces came, the files by path', () => {
  assert.equal(SOURCE.from, 'dj-assets');
  assert.match(SOURCE.commit, /^[0-9a-f]{40}$/);
  assert.match(SOURCE.version, /^v?\d+\.\d+\.\d+/);
  assert.ok(THEMES.includes(SOURCE.theme), SOURCE.theme);
  assert.equal(typeof SOURCE.faces, 'boolean');
  const paths = Object.keys(SOURCE.files);
  assert.deepEqual(paths, [...paths].sort(), 'by path');
  assert.ok(paths.includes('web/dj/theme.css'));
  assert.equal(paths.some((p) => p.startsWith('web/cast/')), SOURCE.faces, 'web/cast holds files exactly when faces came');
});

/** The terminal's materials every sync brings (D99), by their place in the tower. */
const TERMINAL = ['web/dj/terminal/ansi.json', 'web/dj/terminal/dj-assets.json', 'web/dj/terminal/faces.json'];
const json = (rel) => JSON.parse(read(rel).toString('utf8'));

test('the terminal\'s materials came with the sync (D99): SOURCE.json lists the three of them, and web/dj/README.md\'s table has a row for each', () => {
  for (const rel of TERMINAL) assert.ok(Object.hasOwn(SOURCE.files, rel), `SOURCE.json lists ${rel}`);
  const readme = read('web/dj/README.md').toString('utf8');
  for (const rel of TERMINAL) {
    const name = rel.slice('web/dj/'.length);
    assert.ok(readme.split('\n').some((l) => l.startsWith(`| \`${name}\` |`)), `the README's table has a row for ${name}`);
  }
});

test('the one-line faces are what the status line can print (D99): each a string of at most 12 characters, every one a single cell', () => {
  const { faces } = json('web/dj/terminal/faces.json');
  assert.ok(faces && typeof faces === 'object' && Object.keys(faces).length > 0, 'faces.json has faces');
  for (const [id, f] of Object.entries(faces)) {
    assert.equal(typeof f.face, 'string', id);
    assert.ok([...f.face].length >= 1 && [...f.face].length <= 12, `${id}: ${f.face}`);
    assert.equal(cells(f.face), [...f.face].length, `${id}: every character of ${f.face} is one cell`);
  }
});

test('the colours: ansi.json gives dj 모시 어둠 its 16 colours, background and foreground; the Windows Terminal fragment holds that scheme', () => {
  const dark = json('web/dj/terminal/ansi.json').mosi?.dark;
  assert.equal(dark?.name, 'dj 모시 어둠');
  const names = ['black', 'red', 'green', 'yellow', 'blue', 'purple', 'cyan', 'white'];
  for (const k of [...names, ...names.map((n) => `bright${n[0].toUpperCase()}${n.slice(1)}`), 'background', 'foreground']) {
    assert.match(String(dark[k]), /^#[0-9a-f]{6}$/i, `mosi.dark.${k}`);
  }
  const fragment = json('web/dj/terminal/dj-assets.json');
  assert.ok(Array.isArray(fragment.schemes) && fragment.schemes.some((x) => x?.name === 'dj 모시 어둠'), 'the fragment has dj 모시 어둠');
});

test('every file SOURCE.json lists is there with the hash it was copied with: nobody edits them by hand (scripts/dj-sync.js brings a new one)', () => {
  const wrong = [];
  for (const [rel, sha] of Object.entries(SOURCE.files)) {
    if (!fs.existsSync(path.join(ROOT, rel))) wrong.push(`${rel}: missing`);
    else if (hashOf(rel, read(rel)) !== sha) wrong.push(`${rel}: changed since it was copied (run node scripts/dj-sync.js <dj-assets checkout> instead of editing it)`);
  }
  assert.deepEqual(wrong, []);
});

test('nothing sits under web/dj or web/cast but what SOURCE.json lists and the tower\'s own README', () => {
  const listed = new Set([...Object.keys(SOURCE.files), ...OWN]);
  assert.deepEqual([...filesUnder('web/dj'), ...filesUnder('web/cast')].filter((f) => !listed.has(f)).sort(), []);
  for (const f of OWN) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
});

test('web/dj/README.md names the version and the commit SOURCE.json records', () => {
  const readme = read('web/dj/README.md').toString('utf8');
  assert.ok(readme.includes(SOURCE.version), `README names ${SOURCE.version}`);
  assert.ok(readme.includes(SOURCE.commit.slice(0, 7)), `README names ${SOURCE.commit.slice(0, 7)}`);
  assert.ok(readme.includes('scripts/dj-sync.js'), 'README says how to update');
  // The theme and whether faces came, as SOURCE.json records them: a sync with other options must rewrite the README too.
  const THEME_NAMES = { mosi: '모시', jjok: '쪽빛' };
  assert.ok(THEME_NAMES[SOURCE.theme], `a theme the README can name: ${SOURCE.theme}`);
  assert.ok(readme.includes(`테마 ${THEME_NAMES[SOURCE.theme]}`), `README says 테마 ${THEME_NAMES[SOURCE.theme]}`);
  assert.ok(readme.includes(`dist/bridges/centaur-tower/${SOURCE.theme}.css`), `README names the bridge ${SOURCE.theme}.css`);
  for (const other of Object.keys(THEME_NAMES).filter((t) => t !== SOURCE.theme)) assert.ok(!readme.includes(`${other}.css`), `README names no other bridge (${other}.css)`);
  const row = readme.split('\n').find((l) => l.startsWith('| `theme.css` |')) ?? '';
  assert.ok(row.includes(THEME_NAMES[SOURCE.theme]), `the file table's theme.css row names ${THEME_NAMES[SOURCE.theme]}`);
  for (const [other, name] of Object.entries(THEME_NAMES)) if (other !== SOURCE.theme) assert.ok(!row.includes(name), `the file table's theme.css row names no other theme (${name})`);
  assert.equal(readme.includes('얼굴은 들이지 않았다'), !SOURCE.faces, 'README says whether faces came, as SOURCE.json does');
  assert.equal(readme.includes('얼굴도 들였다'), SOURCE.faces, 'README says whether faces came, as SOURCE.json does');
});

test('theme.css only sets custom properties, in the tower\'s three root blocks (light, dark by the system, dark by choice), and sets some in each', () => {
  const css = read('web/dj/theme.css').toString('utf8');
  assert.deepEqual(themeProblems(css), []);
  for (const head of [/(^|\n):root \{[^}]*--[\w-]+:/, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\) \{[^}]*--[\w-]+:/, /:root\[data-theme="dark"\] \{[^}]*--[\w-]+:/]) {
    assert.match(css.replace(/\/\*[\s\S]*?\*\//g, ''), head);
  }
});

test('the page links the theme on the line right after its own sheet, so the theme\'s tokens win and the tower\'s rules stay', () => {
  const lines = read('web/index.html').toString('utf8').split(/\r?\n/);
  const at = lines.indexOf('<link rel="stylesheet" href="styles.css">');
  assert.ok(at >= 0, 'index.html links styles.css');
  assert.equal(lines[at + 1], '<link rel="stylesheet" href="dj/theme.css">');
  assert.equal(lines.filter((l) => l.includes('dj/theme.css')).length, 1);
});
