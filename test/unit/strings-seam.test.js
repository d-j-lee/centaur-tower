// The strings seam of 0.5.0 (design C16): each feature that 0.5.0 adds speaks from its own strings file, which
// web/js/i18n.js loads like the others, and the keys the features rewrite live with their owner (web/js/strings/notes.js,
// page.js) instead of in i18n.js's own tables, and t() says their words as the owner file has them. The move changed no
// word; from then on the words are the owner's to change, so none is pinned here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keysOf, tablesIn } from '../../scripts/string-use.js';
import { bundleModules } from '../../src/snapshot/bundle.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file, root = ROOT) => fs.readFileSync(path.join(root, file), 'utf8');
const { langKeys } = await import('../../web/js/i18n.js');

/** The feature files 0.5.0 speaks from, one per feature. */
const FEATURES = ['delivery', 'states', 'stop', 'answer', 'wake', 'launch', 'view'];

/** The keys a table of `file` under `root` defines, read as text the way scripts/check.js reads them. */
function tableKeys(file, root = ROOT) {
  const src = read(file, root);
  return Object.fromEntries(tablesIn(file, src).map(({ lang, start, end }) => [lang, start === -1 ? null : keysOf(src.slice(start, end))]));
}

test('each feature has a strings file of the shape the strings check reads: a Korean and an English table with the same keys', async () => {
  for (const name of FEATURES) {
    const file = `web/js/strings/${name}.js`;
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} exists`);
    const tables = tableKeys(file);
    assert.ok(tables.ko && tables.en, `${file}: "export const ko = {" and "export const en = {"`);
    assert.deepEqual([...tables.en].sort(), [...tables.ko].sort(), `${file}: English mirrors Korean key for key`);
    const mod = await import(`../../web/js/strings/${name}.js`);
    assert.deepEqual(Object.keys(mod).sort(), ['en', 'ko'], `${file} exports its two tables and nothing else`);
    assert.deepEqual(Object.keys(mod.en).sort(), Object.keys(mod.ko).sort(), `${file}: the tables as loaded`);
  }
});

test('i18n.js loads each feature file in the one-line form the snapshot bundler knows, and merges it into both tables', async () => {
  const src = read('web/js/i18n.js');
  const served = langKeys();
  for (const name of FEATURES) {
    const lines = src.split('\n').filter((line) => line.includes(`'./strings/${name}.js'`));
    assert.equal(lines.length, 1, `${name}: imported once`);
    const m = /^import \{ ko as (\w+), en as (\w+) \} from '\.\/strings\/[\w-]+\.js';$/.exec(lines[0]);
    assert.ok(m, `${name}: a one-line import of ko and en (CLAUDE.md rule 9): ${lines[0]}`);
    // One Object.assign per language builds what t() reads (test/unit/i18n-tables.test.js): the feature's table is named in it.
    const merged = (lang) => (src.split('\n').find((l) => l.startsWith(`  ${lang}: Object.assign({}, ${lang.toUpperCase()}, `)) ?? '').split(/[(),\s]+/);
    assert.ok(merged('ko').includes(m[1]), `${name}: its Korean table is merged into the Korean one t() reads`);
    assert.ok(merged('en').includes(m[2]), `${name}: its English table is merged into the English one t() reads`);
    const mod = await import(`../../web/js/strings/${name}.js`);
    for (const lang of ['ko', 'en']) for (const key of Object.keys(mod[lang])) assert.ok(served[lang].includes(key), `${name}: ${lang} ${key} is served`);
  }
});

test('the snapshot bundle carries every strings file once, the new feature files among them', () => {
  const js = bundleModules(path.join(ROOT, 'web', 'js'), 'main.js');
  const files = fs.readdirSync(path.join(ROOT, 'web', 'js', 'strings')).filter((f) => f.endsWith('.js'));
  for (const name of FEATURES) assert.ok(files.includes(`${name}.js`), `${name}.js is a strings file`);
  for (const file of files) assert.equal(js.split(`__def("./strings/${file}"`).length - 1, 1, file);
  assert.doesNotThrow(() => new Function(js), 'the bundle parses as a script');
});

/** The keys the features of 0.5.0 rewrite, and the file each lives in. Every health.* key lives in page.js. */
// (nav.theme, moved here by W0, is gone: the view popover took the head's brightness button, D97.)
const OWNED = { 'compose.p': 'notes', 'compose.short': 'notes', 'compose.idle': 'notes', 'empty.p': 'page' };
const ownerOf = (key) => OWNED[key] ?? (key.startsWith('health.') ? 'page' : null);

/**
 * What is wrong with the seam under `root` (a directory holding web/js/i18n.js and web/js/strings/): a key the features
 * rewrite that i18n.js's own tables define, one its owner file does not define, or one whose words t() does not take
 * from its owner file. Empty when the seam holds. The words themselves are the owner's to change: that the move changed
 * none was checked on every key when it was made, and is not pinned here.
 */
async function seamProblems(root) {
  const problems = [];
  const own = tableKeys('web/js/i18n.js', root);
  for (const lang of ['ko', 'en']) for (const key of own[lang].filter((k) => ownerOf(k))) problems.push(`i18n.js's own ${lang} table defines ${key}`);
  const i18n = await import(pathToFileURL(path.join(root, 'web/js/i18n.js')).href);
  const owners = {};
  for (const name of ['notes', 'page']) {
    const file = `web/js/strings/${name}.js`;
    owners[name] = { keys: tableKeys(file, root), words: await import(pathToFileURL(path.join(root, file)).href) };
  }
  const served = i18n.langKeys();
  try {
    for (const lang of ['ko', 'en']) {
      i18n.setLang(lang);
      for (const key of served[lang].filter((k) => ownerOf(k))) {
        const owner = owners[ownerOf(key)];
        if (!owner.keys[lang].includes(key)) problems.push(`${lang} ${key} is not defined in strings/${ownerOf(key)}.js`);
        else if (i18n.t(key) !== owner.words[lang][key]) problems.push(`${lang} ${key}: t() does not say what strings/${ownerOf(key)}.js says`);
      }
    }
  } finally {
    i18n.setLang('ko');
  }
  return problems;
}

/** web/js/i18n.js and web/js/strings/ copied under a new directory, each file passed through `edit[file]` when there is one. */
function copyStrings(ctx, edit = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-seam-'));
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'web', 'js', 'strings'), { recursive: true });
  const files = ['web/js/i18n.js', ...fs.readdirSync(path.join(ROOT, 'web', 'js', 'strings')).filter((f) => f.endsWith('.js')).map((f) => `web/js/strings/${f}`)];
  for (const file of files) fs.writeFileSync(path.join(root, file), (edit[file] ?? ((src) => src))(read(file)));
  return root;
}

/** `src` (the strings file `file`) with `key` in its `lang` table saying `words`, or gone where `words` is null. */
function rewrite(file, src, lang, key, words) {
  const { start, end } = tablesIn(file, src).find((x) => x.lang === lang);
  const entry = new RegExp(`'${key.replace(/\./g, '\\.')}':\\s*'(?:[^'\\\\]|\\\\.)*',?\\s*`);
  const table = src.slice(start, end);
  assert.match(table, entry, `${file}: ${lang} ${key} is there to rewrite`);
  const next = table.replace(entry, words === null ? '' : `'${key}': '${words.replace(/[\\']/g, '\\$&')}',\n  `);
  return src.slice(0, start) + next + src.slice(end);
}

test('the keys the features rewrite are defined by their owner file, not by i18n.js\'s own tables, and t() says their words', async () => {
  assert.deepEqual(await seamProblems(ROOT), []);
  assert.ok(langKeys().ko.some((key) => key.startsWith('health.')), 'there are health.* keys to own');
});

test('the package that owns a moved key may reword it or drop it in its owner file, and the seam still holds', async (ctx) => {
  // The kind of change the owners of strings/page.js and strings/notes.js make: new words for a line, and a key that
  // nothing uses any more taken out of both languages.
  const page = 'web/js/strings/page.js';
  const notes = 'web/js/strings/notes.js';
  const root = copyStrings(ctx, {
    [page]: (src) => {
      src = rewrite(page, src, 'ko', 'empty.p', 'Claude Code를 실행하면 여기에 스트립이 생깁니다. 먼저 둘러보려면 {cmd}를 실행하세요.');
      src = rewrite(page, src, 'en', 'empty.p', 'Start Claude Code and its strip appears here. To look around first, run {cmd}.');
      src = rewrite(page, src, 'ko', 'health.hooks', '훅이 보인 세션 {n}개');
      src = rewrite(page, src, 'en', 'health.hooks', '{n} session(s) where hooks were seen');
      for (const lang of ['ko', 'en']) src = rewrite(page, src, lang, 'health.nodrift', null);
      return src;
    },
    [notes]: (src) => {
      src = rewrite(notes, src, 'ko', 'compose.p', '지금 보내면 다음 훅 지점에 전달됩니다.');
      src = rewrite(notes, src, 'en', 'compose.p', 'Sent now, it goes in at the next hook point.');
      for (const lang of ['ko', 'en']) for (const key of ['compose.short', 'compose.idle']) src = rewrite(notes, src, lang, key, null);
      return src;
    },
  });
  const i18n = await import(pathToFileURL(path.join(root, 'web/js/i18n.js')).href);
  assert.equal(i18n.t('empty.p'), 'Claude Code를 실행하면 여기에 스트립이 생깁니다. 먼저 둘러보려면 {cmd}를 실행하세요.', 'the copy speaks the new words');
  assert.ok(!i18n.langKeys().en.includes('health.nodrift'), 'and has dropped health.nodrift');
  assert.deepEqual(await seamProblems(root), []);
});

test('a moved key written back into i18n.js\'s own tables breaks the seam', async (ctx) => {
  const file = 'web/js/i18n.js';
  const root = copyStrings(ctx, { [file]: (src) => src.replace('const KO = {\n', "const KO = {\n  'empty.p': '빈 랙',\n").replace('const EN = {\n', "const EN = {\n  'empty.p': 'The empty rack',\n") });
  assert.deepEqual(await seamProblems(root), ['i18n.js\'s own ko table defines empty.p', 'i18n.js\'s own en table defines empty.p']);
});
