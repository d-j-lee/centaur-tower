// The strings seam of 0.5.0 (design C16): each feature that 0.5.0 adds speaks from its own strings file, which
// web/js/i18n.js loads like the others, and the keys the features rewrite live with their owner (web/js/strings/notes.js,
// page.js) instead of in i18n.js's own tables. Moving a key changes no word of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keysOf, tablesIn } from '../../scripts/string-use.js';
import { bundleModules } from '../../src/snapshot/bundle.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const { langKeys, setLang, t } = await import('../../web/js/i18n.js');

/** The feature files 0.5.0 speaks from, one per feature. */
const FEATURES = ['delivery', 'states', 'stop', 'answer', 'wake', 'launch', 'view'];

/** The keys a table of `file` defines, read as text the way scripts/check.js reads them. */
function tableKeys(file) {
  const src = read(file);
  return Object.fromEntries(tablesIn(file, src).map(({ lang, start, end }) => [lang, start === -1 ? null : keysOf(src.slice(start, end))]));
}

/** The text of i18n.js's own table for `lang`, its spreads included. */
function i18nTable(lang) {
  const src = read('web/js/i18n.js');
  const { start, end } = tablesIn('web/js/i18n.js', src).find((x) => x.lang === lang);
  return src.slice(start, end);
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

test('i18n.js loads each feature file in the one-line form the snapshot bundler knows, and spreads it into both tables', async () => {
  const src = read('web/js/i18n.js');
  const served = langKeys();
  for (const name of FEATURES) {
    const lines = src.split('\n').filter((line) => line.includes(`'./strings/${name}.js'`));
    assert.equal(lines.length, 1, `${name}: imported once`);
    const m = /^import \{ ko as (\w+), en as (\w+) \} from '\.\/strings\/[\w-]+\.js';$/.exec(lines[0]);
    assert.ok(m, `${name}: a one-line import of ko and en (CLAUDE.md rule 9): ${lines[0]}`);
    assert.ok(i18nTable('ko').includes(`...${m[1]},`), `${name}: its Korean table is spread into KO`);
    assert.ok(i18nTable('en').includes(`...${m[2]},`), `${name}: its English table is spread into EN`);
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
const OWNED = { 'compose.p': 'notes', 'compose.short': 'notes', 'compose.idle': 'notes', 'nav.theme': 'page', 'empty.p': 'page' };
const ownerOf = (key) => OWNED[key] ?? (key.startsWith('health.') ? 'page' : null);

test('the keys the features rewrite are defined by their owner file, not by i18n.js\'s own tables', () => {
  const own = tableKeys('web/js/i18n.js');
  for (const lang of ['ko', 'en']) {
    assert.deepEqual(own[lang].filter((key) => ownerOf(key)), [], `i18n.js's own ${lang} table`);
  }
  const owners = { notes: tableKeys('web/js/strings/notes.js'), page: tableKeys('web/js/strings/page.js') };
  const served = langKeys();
  for (const lang of ['ko', 'en']) {
    for (const key of served[lang].filter((k) => ownerOf(k))) assert.ok(owners[ownerOf(key)][lang].includes(key), `${lang} ${key} is defined in strings/${ownerOf(key)}.js`);
  }
  assert.ok(served.ko.some((key) => key.startsWith('health.')), 'there are health.* keys to own');
});

/**
 * What these keys said in i18n.js before they moved (0.5.0, design C16). A key a later change removes is skipped; a
 * change that rewrites one on purpose rewrites its line here.
 */
const BEFORE = {
  ko: {
    'compose.p': '다음 훅 지점(도구 호출 직후, 턴 종료 시, 다음 프롬프트)에 세션 컨텍스트로 전달됩니다.',
    'compose.short': '다음 훅 지점에 전달됩니다',
    'compose.idle': '이 세션은 지금 턴이 끝난 상태라 훅이 돌지 않습니다. 지시는 다음 프롬프트와 함께 전달됩니다. 바로 이어가려면 아래 재개 명령을 터미널에 붙여 넣으세요.',
    'nav.theme': '밝기',
    'empty.p': 'Claude Code를 실행하면 여기에 스트립이 생깁니다. 먼저 둘러보려면 `centaur demo`를 실행하세요.',
    'health.watch': '감시 중',
    'health.sessions': '세션 {n}개 · 보관 {a}개',
    'health.hooks': '훅 신호가 관측된 세션 {n}개',
    'health.drift': '포맷 드리프트: 모르는 레코드 종류 {kinds}',
    'health.nodrift': '포맷 드리프트 없음',
    'health.noroot': 'projects 디렉터리가 없습니다',
    'health.errors': '읽지 못한 세션 {n}개',
    'health.records': '해석하지 못한 레코드 {n}개. 그 세션의 요약에 빠진 것이 있을 수 있습니다.',
  },
  en: {
    'compose.p': 'Delivered into the session context at the next hook point: after a tool call, at the end of the turn, or with the next prompt.',
    'compose.short': 'delivered at the next hook point',
    'compose.idle': 'This session has finished its turn, so no hook is running. The directive goes in with the next prompt. To continue right away, paste the resume command below into a terminal.',
    'nav.theme': 'Theme',
    'empty.p': 'Start Claude Code and its strip appears here. To look around first, run `centaur demo`.',
    'health.watch': 'Watching',
    'health.sessions': '{n} session(s) · {a} archived',
    'health.hooks': '{n} session(s) with hook signals',
    'health.drift': 'Format drift: unknown record kinds {kinds}',
    'health.nodrift': 'No format drift',
    'health.noroot': 'no projects directory here',
    'health.errors': '{n} session(s) could not be read',
    'health.records': '{n} record(s) could not be interpreted. Something may be missing from the summaries of those sessions.',
  },
};

test('moving the keys changed no word: t() says in both languages what i18n.js said before the move', () => {
  const served = langKeys();
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const [key, words] of Object.entries(BEFORE[lang])) if (served[lang].includes(key)) assert.equal(t(key), words, `${lang} ${key}`);
    }
  } finally {
    setLang('ko');
  }
  assert.deepEqual(Object.keys(BEFORE.en), Object.keys(BEFORE.ko));
  assert.deepEqual(Object.keys(BEFORE.ko).filter((key) => !ownerOf(key)), [], 'every pinned key is one the features rewrite');
});
