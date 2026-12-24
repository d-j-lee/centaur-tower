// scripts/dj-sync.js brings the dj-assets materials in: the bridge of a theme as web/dj/theme.css and, with --faces, the
// session-face kit's code and bust and mark pictures under web/cast/, from a clean checkout, recording where they came
// from in web/dj/SOURCE.json. Tested on a fake dj-assets tree; no network, no real checkout.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpDir } from '../helpers.js';
import { HASH, hashOf, planOf, sync, themeProblems, versionOf } from '../../scripts/dj-sync.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMMIT = 'f2dd9a7a7a25b3cc0050ffee1362a5571ecfd912';
const CLEAN = { commit: COMMIT, dirty: [] };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const THEME = (board) => `/* dj-assets 다리: 손으로 고치지 않는다. */
:root { --board: ${board}; --ink: #26221e; color-scheme: light; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { --board: #1e1b18; --ink: #f2ece1; color-scheme: dark; }
}
:root[data-theme="dark"] { --board: #1e1b18; --ink: #f2ece1; color-scheme: dark; }
`;

/** A tree of files under a fresh directory: { 'rel/path': text or Buffer }. */
function tree(files, prefix = 'centaur-djsync-') {
  const dir = tmpDir(prefix);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

/** A dj-assets checkout as far as the sync reads it, and what it must leave alone. */
const DJ = () => tree({
  'CHANGELOG.md': '# 바뀐 것\n\n## v0.6.2 — 2026-12-07 · 관제탑에 맞춤\n\n- 무엇\n\n## v0.6.1 — 2026-12-07\n',
  'dist/bridges/centaur-tower/mosi.css': THEME('#f6f3ed'),
  'dist/bridges/centaur-tower/jjok.css': THEME('#eef2f6').replace(/\n/g, '\r\n'),
  'dist/bridges/centaur-tower/state-icons.json': '{}\n',
  'dist/public/README.md': '# 얼굴\n',
  'dist/public/cast.js': 'export const STATES = [];\n',
  'dist/public/cast.css': '.cast-body { display: block; }\n',
  'dist/public/cast.json': '{"roles":[]}\n',
  'dist/public/dudeo/bust/working.png': PNG,
  'dist/public/dudeo/bust/idle.png': PNG,
  'dist/public/dudeo/full/working.png': PNG,
  'dist/public/samgye/bust/needs_you.png': PNG,
  'dist/public/marks/alarm.png': PNG,
  'dist/public/marks/notes.txt': 'not a mark\n',
  'dist/public/extra.js': 'export const x = 1;\n',
  'dist/cast/cast.test.js': 'test\n',
  'dist/terminal/ansi.json': '{"mosi":{"dark":{"name":"dj 모시 어둠"}}}\n',
  'dist/terminal/windows-terminal/dj-assets.json': '{"schemes":[{"name":"dj 모시 어둠"}]}\n',
  'dist/terminal/windows-terminal/mosi-dark.json': '{"name":"dj 모시 어둠"}\n',
  'dist/terminal/faces.json': '{"faces":{"dudeo":{"face":"(o_o)"}}}\n',
  'dist/terminal/statusline.mjs': 'export {};\n',
});
/** The terminal's materials, as a sync always brings them: the 16 colours, the Windows Terminal fragment, the one-line faces. */
const TERMINAL = [
  'dist/terminal/ansi.json → web/dj/terminal/ansi.json',
  'dist/terminal/windows-terminal/dj-assets.json → web/dj/terminal/dj-assets.json',
  'dist/terminal/faces.json → web/dj/terminal/faces.json',
];
const TERMINAL_TO = ['web/dj/terminal/ansi.json', 'web/dj/terminal/dj-assets.json', 'web/dj/terminal/faces.json'];
/** A tower checkout as far as the sync writes it: its own web/dj/README.md, and whatever an earlier sync left. */
const TOWER = (extra = {}) => tree({ 'web/dj/README.md': '# 관제탑이 쓴 글\n', 'web/styles.css': ':root { --board: #e2e6e0; }\n', ...extra }, 'centaur-djsync-tower-');

const files = (dir, sub) => {
  const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((n) => walk(path.join(p, n))) : [path.relative(dir, p).split(path.sep).join('/')]);
  return fs.existsSync(path.join(dir, sub)) ? walk(path.join(dir, sub)).sort() : [];
};

test('versionOf: the first heading of CHANGELOG.md that names a version, as it is written', () => {
  assert.equal(versionOf('# 바뀐 것\n\n## v0.6.2 — 2026-12-07 · 맞춤\n\n## v0.6.1\n'), 'v0.6.2');
  assert.equal(versionOf('# Changes\r\n\r\n### 1.4.0-rc.1 (2026)\r\n'), '1.4.0-rc.1');
  assert.equal(versionOf('# 바뀐 것\n\nv9.9.9 in prose is not a heading\n'), null);
});

test('hashOf: sha256 of the content, a text file\'s CRLF read as LF (a Windows checkout hashes the same), a picture\'s bytes as they are', () => {
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  assert.equal(hashOf('web/dj/theme.css', Buffer.from('a\r\nb\n')), sha('a\nb\n'));
  assert.equal(hashOf('web/cast/cast.json', Buffer.from('{}\r\n')), sha('{}\n'));
  assert.equal(hashOf('web/cast/marks/alarm.png', PNG), sha(PNG));
  assert.notEqual(hashOf('web/cast/marks/alarm.png', PNG), sha(Buffer.from(PNG.toString('latin1').replace('\r\n', '\n'), 'latin1')));
});

test('planOf: the theme\'s bridge as web/dj/theme.css, then always the terminal\'s three materials under web/dj/terminal (D99); with faces, the kit\'s code, its README and every bust and mark picture under web/cast at the same path — no full-size pictures, nothing else', () => {
  const dj = DJ();
  assert.deepEqual(planOf(dj, { theme: 'mosi', faces: false }).map((p) => `${p.from} → ${p.to}`), ['dist/bridges/centaur-tower/mosi.css → web/dj/theme.css', ...TERMINAL]);
  assert.deepEqual(planOf(dj, { theme: 'jjok', faces: true }).map((p) => `${p.from} → ${p.to}`), [
    'dist/bridges/centaur-tower/jjok.css → web/dj/theme.css',
    ...TERMINAL,
    'dist/public/README.md → web/cast/README.md',
    'dist/public/cast.css → web/cast/cast.css',
    'dist/public/cast.js → web/cast/cast.js',
    'dist/public/cast.json → web/cast/cast.json',
    'dist/public/dudeo/bust/idle.png → web/cast/dudeo/bust/idle.png',
    'dist/public/dudeo/bust/working.png → web/cast/dudeo/bust/working.png',
    'dist/public/marks/alarm.png → web/cast/marks/alarm.png',
    'dist/public/samgye/bust/needs_you.png → web/cast/samgye/bust/needs_you.png',
  ]);
});

test('themeProblems: a bridge sets custom properties in the tower\'s three root blocks and nothing else (color-scheme as the block\'s own)', () => {
  assert.deepEqual(themeProblems(THEME('#f6f3ed')), []);
  const bad = themeProblems(`${THEME('#fff')}.strip { --board: red; }\n:root { margin: 0; color-scheme: dark; }\n@media (max-width: 560px) { :root { --ink: #000; } }\n`);
  assert.deepEqual(bad, [
    '.strip sets --board: only :root, :root:not([data-theme="light"]) under @media (prefers-color-scheme: dark) and :root[data-theme="dark"] may',
    ':root sets margin: only custom properties, and color-scheme as the block\'s own',
    ':root sets color-scheme: dark: only custom properties, and color-scheme as the block\'s own',
    '@media (max-width: 560px) :root sets --ink: only :root, :root:not([data-theme="light"]) under @media (prefers-color-scheme: dark) and :root[data-theme="dark"] may',
  ]);
  assert.match(themeProblems(':root { --a: 1;')[0], /does not read as CSS/);
});

test('sync: copies the theme and the terminal\'s materials, writes SOURCE.json (commit, CHANGELOG version, theme, faces, each file\'s hash by sorted path) and keeps the tower\'s own README', () => {
  const dj = DJ();
  const root = TOWER();
  const out = sync({ dj, root, theme: 'mosi', faces: false, state: CLEAN });
  assert.equal(fs.readFileSync(path.join(root, 'web/dj/theme.css'), 'utf8'), THEME('#f6f3ed'));
  const source = JSON.parse(fs.readFileSync(path.join(root, 'web/dj/SOURCE.json'), 'utf8'));
  const body = (rel) => fs.readFileSync(path.join(dj, rel));
  assert.deepEqual(source, {
    from: 'dj-assets', commit: COMMIT, version: 'v0.6.2', theme: 'mosi', faces: false,
    hash: source.hash,
    files: {
      'web/dj/terminal/ansi.json': hashOf('web/dj/terminal/ansi.json', body('dist/terminal/ansi.json')),
      'web/dj/terminal/dj-assets.json': hashOf('web/dj/terminal/dj-assets.json', body('dist/terminal/windows-terminal/dj-assets.json')),
      'web/dj/terminal/faces.json': hashOf('web/dj/terminal/faces.json', body('dist/terminal/faces.json')),
      'web/dj/theme.css': hashOf('web/dj/theme.css', Buffer.from(THEME('#f6f3ed'))),
    },
  });
  assert.match(source.hash, /sha256/);
  assert.equal(fs.readFileSync(path.join(root, 'web/dj/README.md'), 'utf8'), '# 관제탑이 쓴 글\n');
  assert.deepEqual(out.written, ['web/dj/theme.css', ...TERMINAL_TO]);
  assert.deepEqual(files(root, 'web/dj'), ['web/dj/README.md', 'web/dj/SOURCE.json', ...TERMINAL_TO, 'web/dj/theme.css']);
  for (const [i, to] of TERMINAL_TO.entries()) assert.deepEqual(fs.readFileSync(path.join(root, to)), body(TERMINAL[i].split(' → ')[0]), `${to} byte for byte`);
});

test('sync --faces: every listed file lands under web/cast byte for byte; a file of an earlier sync no longer listed goes, and without --faces web/cast goes whole', () => {
  const dj = DJ();
  const root = TOWER({ 'web/cast/old/bust/gone.png': PNG, 'web/cast/cast.js': 'stale\n', 'web/dj/stray.css': 'x\n', 'web/dj/terminal/mosi-dark.json': 'x\n' });
  const out = sync({ dj, root, theme: 'jjok', faces: true, state: CLEAN });
  assert.deepEqual(files(root, 'web/cast'), [
    'web/cast/README.md', 'web/cast/cast.css', 'web/cast/cast.js', 'web/cast/cast.json',
    'web/cast/dudeo/bust/idle.png', 'web/cast/dudeo/bust/working.png', 'web/cast/marks/alarm.png', 'web/cast/samgye/bust/needs_you.png',
  ]);
  assert.deepEqual(fs.readFileSync(path.join(root, 'web/cast/marks/alarm.png')), PNG);
  assert.equal(fs.readFileSync(path.join(root, 'web/cast/cast.js'), 'utf8'), 'export const STATES = [];\n');
  assert.ok(!fs.existsSync(path.join(root, 'web/cast/old')), 'an emptied folder goes with its files');
  assert.deepEqual(out.removed, ['web/cast/old/bust/gone.png', 'web/dj/stray.css', 'web/dj/terminal/mosi-dark.json']);
  const source = JSON.parse(fs.readFileSync(path.join(root, 'web/dj/SOURCE.json'), 'utf8'));
  assert.equal(source.theme, 'jjok');
  assert.equal(source.faces, true);
  assert.deepEqual(Object.keys(source.files), [...Object.keys(source.files)].sort());
  assert.equal(Object.keys(source.files).length, 12);
  // jjok.css has CRLF line ends in this checkout: the hash is the one an LF checkout gives.
  assert.equal(source.files['web/dj/theme.css'], hashOf('x.css', Buffer.from(THEME('#eef2f6'))));

  sync({ dj, root, theme: 'mosi', faces: false, state: CLEAN });
  assert.ok(!fs.existsSync(path.join(root, 'web/cast')), 'without --faces nothing is left under web/cast');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'web/dj/SOURCE.json'), 'utf8')).files), [...TERMINAL_TO, 'web/dj/theme.css']);
});

test('sync refuses, writing nothing: a dirty checkout, a theme it does not know or the checkout lacks, a bridge that sets more than the root blocks\' properties, a CHANGELOG with no version', () => {
  const refuse = (opts, pattern, dj = DJ()) => {
    const root = TOWER();
    assert.throws(() => sync({ dj, root, theme: 'mosi', faces: false, state: CLEAN, ...opts }), pattern);
    assert.deepEqual(files(root, 'web'), ['web/dj/README.md', 'web/styles.css'], 'nothing written');
  };
  refuse({ state: { commit: COMMIT, dirty: [' M dist/public/cast.js', '?? notes.txt'] } }, /not clean[\s\S]*cast\.js/);
  refuse({ theme: 'night' }, /theme "night".*mosi, jjok/);
  const dj = DJ();
  fs.rmSync(path.join(dj, 'dist/bridges/centaur-tower/jjok.css'));
  refuse({ theme: 'jjok' }, /dist\/bridges\/centaur-tower\/jjok\.css/, dj);
  const loud = DJ();
  fs.appendFileSync(path.join(loud, 'dist/bridges/centaur-tower/mosi.css'), 'body { background: red; }\n');
  refuse({}, /body sets background/, loud);
  const plain = DJ();
  fs.writeFileSync(path.join(plain, 'CHANGELOG.md'), '# 바뀐 것\n');
  refuse({}, /CHANGELOG\.md/, plain);
  const faceless = DJ();
  fs.rmSync(path.join(faceless, 'dist/public/cast.json'));
  refuse({ faces: true }, /dist\/public\/cast\.json/, faceless);
  // The terminal's materials come with every sync, faces or not: one missing, and nothing is written (D99).
  for (const from of TERMINAL.map((p) => p.split(' → ')[0])) {
    for (const faces of [false, true]) {
      const lacking = DJ();
      fs.rmSync(path.join(lacking, from));
      refuse({ faces }, new RegExp(`${from.replace(/[/.]/g, '\\$&')} is not in the checkout`), lacking);
    }
  }
});

test('sync refuses a symbolic link on the way to or under web/dj and web/cast, writing and removing nothing: it never reaches outside the tower', (t) => {
  const link = (target, at) => {
    try { fs.symlinkSync(target, at, 'junction'); return true; } catch { return false; }
  };
  for (const where of ['web/cast', 'web/dj', 'web/cast/dudeo', 'web/cast/dudeo/bust', 'web/dj/terminal', 'web']) {
    const dj = DJ();
    const root = TOWER({ 'web/cast/cast.js': 'stale\n' });
    const precious = tree({ 'a.txt': 'keep\n', 'sub/b.png': PNG }, 'centaur-djsync-precious-');
    fs.rmSync(path.join(root, where), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(path.join(root, where)), { recursive: true });
    if (!link(precious, path.join(root, where))) { t.skip('this system makes no symbolic links'); return; }
    const before = where === 'web/dj' || where === 'web' ? null : fs.readFileSync(path.join(root, 'web/dj/README.md'), 'utf8');
    for (const faces of [false, true]) {
      assert.throws(() => sync({ dj, root, theme: 'mosi', faces, state: CLEAN }), new RegExp(`symbolic link[\\s\\S]*${where.replace('/', '\\/')}`), `${where}, faces ${faces}`);
    }
    assert.deepEqual(files(precious, ''), ['a.txt', 'sub/b.png'], `nothing under the link's target goes (${where})`);
    assert.ok(!fs.existsSync(path.join(precious, 'dj/SOURCE.json')) && !fs.existsSync(path.join(precious, 'SOURCE.json')), 'no SOURCE.json written through the link');
    if (where !== 'web' && where !== 'web/dj') assert.ok(!fs.existsSync(path.join(root, 'web/dj/SOURCE.json')), 'no SOURCE.json written');
    if (before !== null) assert.equal(fs.readFileSync(path.join(root, 'web/dj/README.md'), 'utf8'), before);
    if (where === 'web/cast/dudeo') assert.equal(fs.readFileSync(path.join(root, 'web/cast/cast.js'), 'utf8'), 'stale\n', 'nothing of the tower changes either');
  }
});

test('sync replaces a file it writes rather than writing into it: a hard link to a file outside the tower keeps that file as it was', (t) => {
  const dj = DJ();
  const root = TOWER();
  const outside = tree({ 'keep.css': 'outside\n' }, 'centaur-djsync-outside-');
  fs.mkdirSync(path.join(root, 'web/dj'), { recursive: true });
  try { fs.linkSync(path.join(outside, 'keep.css'), path.join(root, 'web/dj/theme.css')); } catch { t.skip('this system makes no hard links'); return; }
  sync({ dj, root, theme: 'mosi', faces: false, state: CLEAN });
  assert.equal(fs.readFileSync(path.join(outside, 'keep.css'), 'utf8'), 'outside\n', 'the file outside is untouched');
  assert.equal(fs.readFileSync(path.join(root, 'web/dj/theme.css'), 'utf8'), THEME('#f6f3ed'));
});

test('sync refuses a listed file of the checkout that is a symbolic link: what it copies is what the commit holds, from inside the checkout', (t) => {
  const dj = DJ();
  const outside = tree({ 'secret.png': PNG }, 'centaur-djsync-elsewhere-');
  fs.rmSync(path.join(dj, 'dist/public/marks/alarm.png'));
  try { fs.symlinkSync(path.join(outside, 'secret.png'), path.join(dj, 'dist/public/marks/alarm.png')); } catch { t.skip('this system makes no symbolic links'); return; }
  const root = TOWER();
  assert.throws(() => sync({ dj, root, theme: 'mosi', faces: true, state: CLEAN }), /dist\/public\/marks\/alarm\.png[\s\S]*symbolic link/);
  assert.ok(!fs.existsSync(path.join(root, 'web/cast')), 'nothing copied');
});

test('SOURCE.json says how its hashes are made in the words the script uses', () => {
  const root = TOWER();
  const out = sync({ dj: DJ(), root, theme: 'mosi', faces: false, state: CLEAN });
  assert.equal(out.source.hash, HASH);
  assert.match(HASH, /\.css \.js \.mjs \.json \.md \.txt \.svg \.html/);
});

// Git's own variables (set when a test runs from a git hook) would point the commands below at another repository.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)$/.test(k)));

// The command itself, copied into a fake tower so that it writes there (it writes into the checkout it sits in).
function command(args, root = TOWER()) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const f of ['dj-sync.js', 'started.js']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/dj-sync.js'), ...args], { encoding: 'utf8', env: ENV });
  return { ...r, root };
}

test('the command: no checkout or an unknown option is its usage (exit 2); a folder that is not a git checkout is refused (exit 1) and nothing is written', () => {
  assert.equal(command([]).status, 2);
  const unknown = command(['/nowhere', '--theme', 'mosi', '--fast']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /--fast/);
  assert.match(unknown.stderr, /dj-sync\.js <dj-assets checkout> \[--theme mosi\|jjok\] \[--faces\]/);
  const nameless = command(['/nowhere', '--theme', '--faces']);
  assert.equal(nameless.status, 2, 'a theme with no name is a usage error, not an unknown theme');
  assert.match(nameless.stderr, /--theme with no name/);
  const notGit = command([DJ()]);
  assert.equal(notGit.status, 1, notGit.stderr);
  assert.match(notGit.stderr, /git/);
  assert.ok(!fs.existsSync(path.join(notGit.root, 'web/dj/SOURCE.json')));
});

const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env: ENV });
const hasGit = git(process.cwd(), '--version').status === 0;

test('the command on a git checkout: clean, it syncs and says what it did; with a change not committed, it refuses', { skip: !hasGit && 'git is not installed' }, () => {
  const dj = DJ();
  assert.equal(git(dj, 'init', '-q').status, 0);
  // In the repository's own config, so that the script's `git status` reads the CRLF file as it was added (a Windows
  // runner sets core.autocrlf=true globally).
  assert.equal(git(dj, 'config', 'core.autocrlf', 'false').status, 0);
  assert.equal(git(dj, 'add', '-A').status, 0);
  assert.equal(git(dj, 'commit', '-q', '-m', 'x').status, 0);
  const head = git(dj, 'rev-parse', 'HEAD').stdout.trim();
  const ok = command([dj, '--theme=jjok']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /web\/dj\/theme\.css/);
  const source = JSON.parse(fs.readFileSync(path.join(ok.root, 'web/dj/SOURCE.json'), 'utf8'));
  assert.equal(source.commit, head);
  assert.equal(source.theme, 'jjok');
  fs.appendFileSync(path.join(dj, 'dist/public/cast.js'), '// changed\n');
  const dirty = command([dj, '--faces']);
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /not clean/);
  assert.ok(!fs.existsSync(path.join(dirty.root, 'web/cast')));
});
