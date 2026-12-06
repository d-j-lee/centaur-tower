import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { DYNAMIC_PREFIXES, stringUse } from '../../scripts/string-use.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
const table = (name, keys) => `const ${name} = {\n${keys.map((k) => `  '${k}': '${k}',`).join('\n')}\n};\n`;

test('a key is used when the code names it as a string, or when it begins with a prefix the code builds keys from', () => {
  const root = tmpDir();
  const keys = ['a.called', 'a.listed', 'a.dead', 'b.kind.one', 'b.kind.two', 's.dead', 'kit.title'];
  write(root, 'web/js/i18n.js', `${table('KO', keys.slice(0, 5))}${table('EN', keys.slice(0, 5))}export const t = (k) => k;\n`);
  // A strings file's own tables name every key: they are not a use.
  write(root, 'web/js/strings/more.js', `export const ko = {\n  's.dead': 'x', 'kit.title': 'y',\n};\nexport const en = {\n  's.dead': 'x', 'kit.title': 'y',\n};\n`);
  write(root, 'web/js/page.js', "import { t } from './i18n.js';\nexport const words = (kind) => [t('a.called'), t(`b.kind.${kind}`)];\n");
  write(root, 'src/cli/list.js', 'export const LIST = ["a.listed"];\n');
  write(root, 'test/measure/kit.mjs', "console.log(t('kit.title'));\n");
  write(root, 'test/unit/x.test.js', "t('a.dead'); t('s.dead');\n");   // a test naming a key does not make the interface show it

  const prefixes = [['b.kind.', 'web/js/page.js builds it from a kind']];
  assert.deepEqual(stringUse(root, keys, { prefixes }), { unused: ['a.dead', 's.dead'], idle: [], nested: [] });
  // Without the prefix, the keys built from it are unused too.
  assert.deepEqual(stringUse(root, keys, { prefixes: [] }).unused, ['a.dead', 'b.kind.one', 'b.kind.two', 's.dead']);
  // A listed prefix that no key needs is reported, and so is one inside another listed prefix.
  const more = [...prefixes, ['c.', 'nothing builds it'], ['b.kind.one.', 'inside b.kind.'], ['a.', 'covers a.dead']];
  assert.deepEqual(stringUse(root, keys, { prefixes: more }), { unused: ['s.dead'], idle: ['c.', 'b.kind.one.'], nested: [['b.kind.one.', 'b.kind.']] });
});

test('every dynamic prefix says where the code builds its keys, and none lies inside another', () => {
  assert.ok(DYNAMIC_PREFIXES.length > 0);
  const seen = new Set();
  for (const [prefix, why] of DYNAMIC_PREFIXES) {
    assert.match(prefix, /^[\w-]+(\.[\w-]+)*\.$/, `${prefix}: a prefix ends at a dot`);
    assert.ok(!seen.has(prefix), `${prefix} is listed twice`);
    seen.add(prefix);
    assert.ok(typeof why === 'string' && why.length > 10 && !why.includes('\n'), `${prefix}: a one-line reason`);
  }
});

/** A throwaway checkout with what scripts/check.js reads, its string tables holding `keys`, and one page that uses some. */
function miniCheckout(keys) {
  const root = tmpDir();
  for (const f of ['check.js', 'anchors.js', 'string-use.js', 'css-use.js']) write(root, `scripts/${f}`, fs.readFileSync(path.join(repo, 'scripts', f), 'utf8'));
  write(root, 'package.json', '{"type":"module","version":"0.0.0"}');
  write(root, '.claude-plugin/plugin.json', '{"name":"mini","version":"0.0.0"}');
  write(root, '.claude-plugin/marketplace.json', '{"plugins":[{"name":"mini"}]}');
  write(root, 'hooks/hooks.json', '{"hooks":{}}');
  write(root, 'src/hooks/hook.js', '');
  write(root, 'bin/centaur.js', '');
  write(root, 'web/js/i18n.js', `${table('KO', keys)}${table('EN', keys)}export const langKeys = () => ({ ko: Object.keys(KO), en: Object.keys(EN) });\nexport const t = (k) => KO[k] ?? k;\n`);
  write(root, 'web/js/page.js', "import { t } from './i18n.js';\nexport const words = () => [t('zz.used')];\n");
  return root;
}
const check = (root) => spawnSync(process.execPath, [path.join(root, 'scripts', 'check.js'), '--no-tests'], { encoding: 'utf8', cwd: root });

test('check.js: the interface strings step fails on a key no code uses, and passes on keys built from a listed prefix', () => {
  // One key under every listed prefix, none of them named outright: each is used only because its prefix is listed.
  const prefixed = DYNAMIC_PREFIXES.map(([p]) => `${p}zz`);
  const failing = check(miniCheckout(['zz.used', 'zz.dead', ...prefixed]));
  assert.notEqual(failing.status, 0);
  assert.match(failing.stdout, /^ FAIL  interface strings/m, failing.stdout);
  assert.match(failing.stdout, /"zz\.dead" \(web\/js\/i18n\.js\) is used nowhere/);
  const named = failing.stdout.split('\n').filter((l) => /^\s+- i18n:/.test(l));
  assert.equal(named.length, 1, named.join('\n'));

  const passing = check(miniCheckout(['zz.used', ...prefixed]));
  assert.match(passing.stdout, /^ {2}ok {3}interface strings/m, passing.stdout);
  assert.doesNotMatch(passing.stdout, /i18n:/);
});
