// Wave B, lane L6: what a terminal reads before it shows anything. A watch pane reads the project of the folder it
// stands in and that project's worktrees (SCALE-7); `snapshot --session` takes an id's start as watch does and refuses
// one that names no session, or more than one, before it reads any (ENV-11); a terminal says what it is reading while it
// reads (SCALE-3's progress line).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir, growth } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { projectsOf, resolveSession, readingOf, encodeCwd } from '../../src/cli/scope.js';
import { runWatch, watchFolder } from '../../src/cli/watch.js';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import { setLang } from '../../web/js/i18n.js';

const ID = (n) => `${String(n).padStart(8, '0')}-cafe-4bbb-8ccc-000000000000`;

/** A Claude directory with sessions in the shop's checkout, one of its worktrees, a folder inside it, and another project. */
function tree() {
  const root = tmpDir('centaur-claude-');
  const here = fake({ id: ID(1), cwd: '/work/shop-api' }).prompt('결제').end('끝');
  const tree = fake({ id: ID(2), cwd: '/work/shop-api/.claude/worktrees/settlement' }).prompt('정산').end('끝');
  const inside = fake({ id: ID(3), cwd: '/work/shop-api/packages/web' }).prompt('화면').end('끝');
  const other = fake({ id: ID(4), cwd: '/work/docs-site' }).prompt('문서').end('끝');
  const sibling = fake({ id: '00000005-beef-4bbb-8ccc-000000000000', cwd: '/work/shop-api-v2' }).prompt('다음 판').end('끝');
  writeTree(root, [here, tree, inside, other, sibling]);
  return { root, ids: { here: here.id, tree: tree.id, inside: inside.id, other: other.id, sibling: sibling.id } };
}

test('an Index given a project filter discovers only the projects it names, and reads no other transcript', async () => {
  const { root, ids } = tree();
  const state = new State(tmpDir('centaur-home-'));
  const all = new Index({ roots: [root], state, desk: new Desk({ state, readOnly: true }) });
  await all.scan();
  assert.equal(all.entries.size, 5);
  const only = new Index({ roots: [root], state, desk: new Desk({ state, readOnly: true }), projects: (name) => name === '-work-docs-site' });
  await only.scan();
  assert.deepEqual([...only.entries.keys()], [ids.other]);
  assert.equal(only.overview().sessions.length, 1);
});

test('the projects of a folder: its own and every folder under it (its worktrees too), as Claude Code names them; else the nearest folder above it that has some; none found is all', () => {
  const { root } = tree();
  const take = projectsOf([root], '/work/shop-api');
  const names = fs.readdirSync(path.join(root, 'projects'));
  assert.deepEqual(names.filter(take).sort(), ['-work-shop-api', '-work-shop-api--claude-worktrees-settlement', '-work-shop-api-packages-web', '-work-shop-api-v2'].sort(),
    'shop-api-v2 is read too (its name starts the same way); the watch still follows only sessions in this folder');
  // A folder no session ran in, inside one that has some: that one's projects (a session started there can cd in).
  const below = projectsOf([root], '/work/shop-api/docs');
  assert.deepEqual(names.filter(below).sort(), names.filter(take).sort());
  assert.deepEqual(names.filter(projectsOf([root], '/work/nowhere')).sort(), names.sort(), '/work holds them all');
  assert.equal(projectsOf([root], '/elsewhere/nowhere'), null, 'no folder above it has a project: every project, as before');
  assert.equal(projectsOf([tmpDir('centaur-empty-')], '/work/shop-api'), null);
  // A Windows folder in any letter case; a path Claude Code cut at 200 characters and gave a hash.
  assert.equal(encodeCwd('C:\\Users\\me\\shop-api'), 'C--Users-me-shop-api');
  const winRoot = tmpDir('centaur-claude-');
  fs.mkdirSync(path.join(winRoot, 'projects', 'C--Users-me-shop-api'), { recursive: true });
  assert.ok(projectsOf([winRoot], 'c:\\users\\me\\shop-api')?.('C--Users-me-shop-api'));
  const long = `/work/${'a'.repeat(240)}`;
  const longRoot = tmpDir('centaur-claude-');
  const cut = `${encodeCwd(long).slice(0, 200)}-1x2y3z`;
  fs.mkdirSync(path.join(longRoot, 'projects', cut), { recursive: true });
  assert.ok(projectsOf([longRoot], long)?.(cut));
});

test('the folder a watch stands in: an absolute one as written (on Windows too, where resolving it adds a drive), a relative one from here', () => {
  // Claude Code names a project folder after the cwd as it wrote it; resolving '/work/shop-api' on Windows makes it
  // 'D:\\work\\shop-api', which encodes to another project's name (the Windows CI failures of fd9455e).
  assert.equal(watchFolder('/work/shop-api', { pathMod: path.win32, here: () => 'D:\\elsewhere' }), '/work/shop-api');
  assert.equal(watchFolder('D:\\work\\shop-api', { pathMod: path.win32, here: () => 'C:\\x' }), 'D:\\work\\shop-api');
  assert.equal(watchFolder('shop-api', { pathMod: path.win32, here: () => 'D:\\work' }), 'D:\\work\\shop-api');
  assert.equal(watchFolder(undefined, { pathMod: path.win32, here: () => 'D:\\work' }), 'D:\\work');
  assert.equal(watchFolder('/work/shop-api', { pathMod: path.posix, here: () => '/x' }), '/work/shop-api');
  assert.equal(watchFolder('shop-api', { pathMod: path.posix, here: () => '/work' }), '/work/shop-api');
});

test('the walk up ends before a root: a session once run at a Windows drive root or a share\'s root does not stand for the folders below it', () => {
  const rootWith = (...names) => {
    const root = tmpDir('centaur-claude-');
    for (const n of names) fs.mkdirSync(path.join(root, 'projects', n), { recursive: true });
    return root;
  };
  // C:\ encodes to "C--": its filter would take "C--" alone, never "C--Users-me-newproj" that a session started there
  // later is kept in — so nothing the watch could follow. Every project instead, as with no folder above at all.
  const drive = rootWith('C--', 'D--work-other');
  assert.equal(encodeCwd('C:\\'), 'C--');
  for (const cwd of ['C:\\Users\\me\\newproj', 'c:\\users\\me\\newproj', 'C:/Users/me/newproj', 'C:\\']) assert.equal(projectsOf([drive], cwd), null, cwd);
  // A share's root (\\server\share\) the same.
  const share = rootWith('--server-share-', '--server-share-other');
  assert.equal(projectsOf([share], '\\\\server\\share\\me\\newproj'), null);
  // A folder above that is not a root still stands for the ones below it, a drive's first level too.
  const users = rootWith('C--', 'C--Users-me', 'D--work-other');
  const take = projectsOf([users], 'C:\\Users\\me\\newproj');
  assert.ok(take, 'C:\\Users\\me has sessions');
  assert.deepEqual(['C--', 'C--Users-me', 'C--Users-me-newproj', 'D--work-other'].filter(take), ['C--Users-me', 'C--Users-me-newproj']);
  const first = rootWith('C--', 'C--work');
  assert.deepEqual(['C--', 'C--work', 'C--work-newproj'].filter(projectsOf([first], 'C:\\work\\newproj') ?? (() => false)), ['C--work', 'C--work-newproj']);
  // POSIX: "/" encodes to "-", nothing; unchanged.
  assert.equal(projectsOf([rootWith('-')], '/home/me/newproj'), null);
});

test('watch with neither --all nor --session reads only the folder\'s projects; with --all, every one', async () => {
  const { root, ids } = tree();
  const home = tmpDir('centaur-home-');
  let text = '';
  const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
  const at = Date.now();
  const here = await runWatch({ root: [root], home, cwd: '/work/shop-api', once: true, lang: 'ko', color: false, now: () => at, out });
  assert.deepEqual(here.read.sort(), [ids.here, ids.tree, ids.inside, ids.sibling].sort(), 'never the docs site');
  const all = await runWatch({ root: [root], home, cwd: '/work/shop-api', all: true, once: true, lang: 'ko', color: false, now: () => at, out });
  assert.equal(all.read.length, 5);
  const nowhere = await runWatch({ root: [root], home, cwd: '/elsewhere/nowhere', once: true, lang: 'ko', color: false, now: () => at, out });
  assert.equal(nowhere.read.length, 5, 'no project here nor above: every one, as before');
  const below = await runWatch({ root: [root], home, cwd: '/work/shop-api/docs', once: true, lang: 'ko', color: false, now: () => at, out });
  assert.deepEqual(below.read.sort(), [ids.here, ids.tree, ids.inside, ids.sibling].sort(), 'a folder with no session of its own: the nearest folder above it that has some');
  // --session reads the projects that hold a session of that id.
  const one = await runWatch({ root: [root], home, session: ids.other.slice(0, 8), once: true, lang: 'ko', color: false, now: () => at, out });
  assert.deepEqual(one.read, [ids.other]);
});

test('resolveSession: an id or a unique start of one, refused when it names none or more than one — from the file names alone', () => {
  const { root, ids } = tree();
  assert.deepEqual(resolveSession([root], ids.other), { id: ids.other, projects: ['-work-docs-site'] });
  assert.deepEqual(resolveSession([root], ids.other.slice(0, 8)), { id: ids.other, projects: ['-work-docs-site'] });
  assert.throws(() => resolveSession([root], '0000000'), (err) => err.code === 'ambiguous' && err.matches === 5 && /0000000/.test(err.message));
  assert.throws(() => resolveSession([root], 'ffff'), (err) => err.code === 'unknown' && /ffff/.test(err.message));
  assert.throws(() => resolveSession([root], ''), (err) => err.code === 'unknown');
  // The same id in two project folders (a session restarted elsewhere): one session, both folders.
  const again = fake({ id: ids.other, cwd: '/work/docs-site-moved' }).prompt('다시').end('끝');
  writeTree(root, [again]);
  assert.deepEqual(resolveSession([root], ids.other.slice(0, 8)), { id: ids.other, projects: ['-work-docs-site', '-work-docs-site-moved'] });
});

test('snapshot --session takes the start of an id, and refuses an unknown or ambiguous one with no snapshot written (ENV-11)', async () => {
  const { root, ids } = tree();
  const home = tmpDir('centaur-home-');
  const dir = tmpDir('centaur-out-');
  const log = console.log;
  console.log = () => {};
  try {
    const out = await runSnapshot({ root: [root], home, session: ids.inside.slice(0, 8), out: path.join(dir, 'one.html') });
    const html = fs.readFileSync(out, 'utf8');
    assert.ok(html.includes(ids.inside) && !html.includes(ids.other), 'that session alone');
    await assert.rejects(runSnapshot({ root: [root], home, session: '0000000', out: path.join(dir, 'many.html') }), /0000000 is the start of 5 sessions/);
    await assert.rejects(runSnapshot({ root: [root], home, session: 'ffffffff', out: path.join(dir, 'none.html') }), /no session ffffffff/);
    assert.deepEqual(fs.readdirSync(dir), ['one.html']);
  } finally { console.log = log; }
});

test('a live watch says what it reads, on its live row, until the first look takes the row; a watch into a pipe does not', async () => {
  const { root } = tree();
  const out = new (await import('node:events')).EventEmitter();
  Object.assign(out, { isTTY: true, columns: 100, text: '' });
  out.write = (s, cb) => { out.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
  const at = Date.now();
  const w = await runWatch({ root: [root], home: tmpDir('centaur-home-'), cwd: '/work/shop-api', lang: 'ko', color: false, now: () => at, out });
  await w.stop();
  const plain = out.text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
  assert.match(plain, /세션 4개를 읽는 중 \(0\.0 MB\)…/, 'the four sessions of this folder\'s projects');
  for (const lang of ['ko', 'en']) {
    let text = '';
    const pipe = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home: tmpDir('centaur-home-'), cwd: '/work/shop-api', once: true, lang, color: false, now: () => at, out: pipe });
    assert.doesNotMatch(text, /읽는 중|Reading \d/, `${lang}: ${text}`);
  }
  setLang('en');
  const en = new (await import('node:events')).EventEmitter();
  Object.assign(en, { isTTY: true, columns: 100, text: '' });
  en.write = (s, cb) => { en.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
  const w2 = await runWatch({ root: [root], home: tmpDir('centaur-home-'), cwd: '/work/docs-site', lang: 'en', color: false, now: () => at, out: en });
  await w2.stop();
  assert.match(en.text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ''), /Reading 1 session\(s\) \(0\.0 MB\)…/);
  setLang('ko');
});

test('the reading a terminal says it does: the sessions it will read and their size, its subagents\' files counted with them', () => {
  const { root, ids } = tree();
  const project = path.join(root, 'projects', '-work-shop-api');
  const sub = path.join(project, ids.here, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), 'x'.repeat(2 * 1024 * 1024));
  const all = readingOf([root], { now: Date.now(), days: 30 });
  assert.equal(all.sessions, 5);
  assert.ok(all.bytes >= 2 * 1024 * 1024, String(all.bytes));
  const here = readingOf([root], { now: Date.now(), days: 30, projects: (name) => name === '-work-shop-api' });
  assert.equal(here.sessions, 1);
  assert.ok(here.bytes >= 2 * 1024 * 1024 && here.bytes < all.bytes + 1);
  // A session the index would only archive (older than --days) is not read: not counted.
  const old = readingOf([root], { now: Date.now() + 40 * 86_400_000, days: 30 });
  assert.equal(old.sessions, 0);
  setLang('ko');
});

test('finding a folder\'s projects, what they hold and an id\'s session grows with the number of projects, not faster (SCALE-7)', () => {
  /** A Claude directory of n projects, one small transcript in each: a folder deep inside one of them that has none. */
  const many = (n) => {
    const root = tmpDir('centaur-claude-');
    for (let i = 0; i < n; i += 1) {
      const dir = path.join(root, 'projects', encodeCwd(`/work/repo-${i}`));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${String(i).padStart(8, '0')}-feed-4bbb-8ccc-000000000000.jsonl`), '{}\n');
    }
    return { length: n, roots: [root] };
  };
  const run = ({ roots, length }) => {
    const take = projectsOf(roots, `/work/repo-${length - 1}/a/b/c`);
    assert.ok(take);
    readingOf(roots, { now: Date.now(), projects: take });
    resolveSession(roots, String(length - 1).padStart(8, '0'));
  };
  const r = growth(many(1200), many(300), run);
  assert.ok(r.ok, r.detail);
});
