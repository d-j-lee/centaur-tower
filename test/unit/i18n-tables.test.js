// What t() reads (web/js/i18n.js): i18n.js's own words, then each feature file's, merged with one Object.assign per
// language. Every surface and every status line run imports i18n.js, and an object literal with two dozen spreads costs
// V8 about 40 ms to build at import (measured, D_NEW_statusline): the own tables stay plain literals, which the strings
// check reads as text (scripts/string-use.js tablesIn), and the merge is a call. The table served is the one the spreads
// made: the same keys, in the same order, with the same words.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tablesIn } from '../../scripts/string-use.js';
import { langKeys, t, tOr, setLang } from '../../web/js/i18n.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'web', 'js', 'i18n.js'), 'utf8');
const LANGS = ['ko', 'en'];

/** The text of i18n.js's own table for `lang`, between its braces, as the strings check reads it. */
function ownText(lang) {
  const { head, start, end } = tablesIn('web/js/i18n.js', SRC).find((x) => x.lang === lang);
  assert.ok(start >= 0, `${head} is in i18n.js`);
  return SRC.slice(start + head.length, end);
}

/** The names the merge for `lang` lists after the own table, in order: `  ko: Object.assign({}, KO, feedKo, …),`. */
function mergedNames(lang) {
  const m = new RegExp(`^  ${lang}: Object\\.assign\\(\\{\\}, ${lang.toUpperCase()}, ([\\w, ]+)\\),$`, 'm').exec(SRC);
  assert.ok(m, `i18n.js builds the ${lang} table t() reads as "  ${lang}: Object.assign({}, ${lang.toUpperCase()}, …),"`);
  return m[1].split(', ');
}

/** The module each imported name is a table of: `import { ko as feedKo, en as feedEn } from './strings/feed.js';`. */
const IMPORTS = new Map([...SRC.matchAll(/^import \{ ko as (\w+), en as (\w+) \} from '\.\/(strings\/[\w-]+\.js)';$/gm)]
  .flatMap((m) => [[m[1], { file: m[3], lang: 'ko' }], [m[2], { file: m[3], lang: 'en' }]]));

test('i18n.js\'s own tables are plain literals: no spread in them (an object literal with spreads costs ~40 ms at import)', () => {
  for (const lang of LANGS) assert.doesNotMatch(ownText(lang), /\.\.\.\s*\w/, `${lang}: i18n.js's own table holds its own words only`);
});

test('the table t() reads is the own words then each feature file\'s, as spreads made it: the same keys, order and words, no key in two places', async () => {
  const served = langKeys();
  for (const lang of LANGS) {
    const names = mergedNames(lang);
    // The own table is data: string keys and string words, nothing to run.
    const own = new Function(`return {${ownText(lang)}};`)();
    const parts = [['own', own]];
    for (const name of names) {
      const from = IMPORTS.get(name);
      assert.ok(from && from.lang === lang, `${lang}: ${name} is a ${lang} table imported from a strings file`);
      parts.push([name, (await import(`../../web/js/${from.file}`))[lang]]);
    }
    const where = new Map();
    for (const [name, table] of parts) {
      for (const key of Object.keys(table)) {
        assert.ok(!where.has(key), `${lang}: ${key} is in ${where.get(key)} and in ${name}`);
        where.set(key, name);
      }
    }
    const expected = Object.assign({}, ...parts.map(([, table]) => table));
    assert.deepEqual(served[lang], Object.keys(expected), `${lang}: the keys, in order`);
    setLang(lang);
    for (const [key, words] of Object.entries(expected)) assert.equal(t(key), words, `${lang}: ${key}`);
  }
  setLang('ko');
});

test('t() falls back to Korean, then to the key; tOr knows a key by the Korean table', () => {
  const [key] = langKeys().ko;
  setLang('en');
  assert.equal(t('no.such.key'), 'no.such.key');
  assert.equal(tOr(key, 'fallback'), t(key));
  assert.equal(tOr('no.such.key', 'fallback'), 'fallback');
  setLang('ko');
});
