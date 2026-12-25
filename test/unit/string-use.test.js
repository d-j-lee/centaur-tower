import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { DYNAMIC_PREFIXES, blankComments, jsPieces, stringUse } from '../../scripts/string-use.js';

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

test('a key named only in a comment is used nowhere: a comment says what was, not what the code shows', () => {
  const root = tmpDir();
  const keys = ['c.line', 'c.block', 'c.doc', 'c.tail', 'c.url', 'c.re', 'c.div', 'c.tpl', 'c.nest', 'c.after'];
  write(root, 'web/js/i18n.js', `${table('KO', keys)}${table('EN', keys)}`);
  write(root, 'web/js/page.js', [
    "// formerly t('c.line')",
    "/* t('c.block') */",
    "/**\n * The card says t('c.doc').\n */",
    "export const a = () => t('c.url') + 'http://example.com/'; // t('c.tail')",   // a `//` inside a string opens no comment
    "export const b = (s) => /['\"/]+/.test(s) && t('c.re');",   // nor does a quote or a slash inside a regular expression
    "export const c = (n) => n / 2 + t('c.div') + n / 3;",   // a division is not a regular expression
    "export const d = (k) => `${k} /* ${t('c.tpl')} */ ${`${'//'}`} ${t('c.nest')}`;",   // nor is text inside a template a comment
    "export const e = { x: 1 }; t('c.after');",
  ].join('\n'));
  assert.deepEqual(stringUse(root, keys, { prefixes: [] }).unused, ['c.block', 'c.doc', 'c.line', 'c.tail']);
});

test('blankComments blanks every comment to spaces, keeps every line, and reads strings, templates and regular expressions through', () => {
  const src = "#!/usr/bin/env node\nconst a = '//no'; // yes\nconst b = `/*${'x'}*/`; /* one\ntwo */ const c = /\\/\\*/g;\n";
  const out = blankComments(src);
  assert.equal(out.length, src.length);
  assert.deepEqual(out.split('\n').map((l) => l.length), src.split('\n').map((l) => l.length));
  assert.equal(out, "#!/usr/bin/env node\nconst a = '//no';" + ' '.repeat(7) + "\nconst b = `/*${'x'}*/`;" + ' '.repeat(7) + '\n' + ' '.repeat(7) + "const c = /\\/\\*/g;\n");
});

test('blankComments tells a division from a regular expression after ++ and --, a condition\'s ")", a property named like a keyword, and a number', () => {
  // Each line ends in a comment that names a key; only the comment is blanked, whatever comes before it.
  const tail = " // 'k.one'";
  const lines = [
    'x = a++ / 2;', 'x = a-- / 2;', 'x = a++ / b / 2;',                                     // after a postfix ++ or --: a division
    "if (x) /'/.test(y);", "while (f(x)) /'/.test(y);", "for (;;) /'/.test(y);",           // after a condition's ")": a regular expression
    "for await (const v of it) /'/.test(v);", "if (a) { b(); } else if (f(g(x))) /'/.test(y);",
    'x = y.return / 2;', 'x = y?.typeof / 2;', 'x = y.in / z.of / 2;', 'x = this.delete / 2;',   // a property, not the keyword: a division
    'x = 1./2;', 'x = 1.5 / 2;', 'x = 0x1f / 2;',                                         // a number, with its point: a division
    // and what was read right before stays so
    "x = f(a) / 2;", "x = (a) / b / 2;", "x = a[0] / 2;", "return /'/.test(y);", "x = typeof /'/;", "x = [.../'/];",
  ];
  for (const line of lines) {
    const src = `${line}${tail}\nexport const after = 1;\n`;
    const out = blankComments(src);
    assert.equal(out, `${line}${' '.repeat(tail.length)}\nexport const after = 1;\n`, line);
  }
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

/**
 * A throwaway checkout with what scripts/check.js reads, its string tables holding `keys`, and one page that uses some.
 * `edit` rewrites the copy of scripts/string-use.js.
 */
function miniCheckout(keys, { edit = (src) => src } = {}) {
  const root = tmpDir();
  for (const f of ['check.js', 'anchors.js', 'string-use.js', 'css-use.js', 'hook-closure.js', 'project-rules.js', 'started.js']) write(root, `scripts/${f}`, fs.readFileSync(path.join(repo, 'scripts', f), 'utf8'));
  write(root, 'scripts/hook-closure.json', '{"version":"released","sha256":""}');   // a release other than 0.0.0: the hook closure step passes
  write(root, 'scripts/string-use.js', edit(fs.readFileSync(path.join(repo, 'scripts', 'string-use.js'), 'utf8')));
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

test('check.js: the interface strings step fails on a listed prefix no key needs, and on one inside another', () => {
  const i18nLines = (stdout) => stdout.split('\n').filter((l) => /^\s+- i18n:/.test(l));
  const [first, ...rest] = DYNAMIC_PREFIXES.map(([p]) => p);
  const idle = check(miniCheckout(['zz.used', ...rest.map((p) => `${p}zz`)]));
  assert.match(idle.stdout, /^ FAIL  interface strings/m, idle.stdout);
  assert.deepEqual(i18nLines(idle.stdout), [`  - i18n: scripts/string-use.js lists the prefix "${first}", but no key needs it (each one it covers is named outright, or there is none): take it off the list`]);

  const inner = `${first}zz.`;
  const nested = check(miniCheckout(['zz.used', ...[first, ...rest].map((p) => `${p}zz`), `${inner}deep`], {
    edit: (src) => src.replace('export const DYNAMIC_PREFIXES = [', `export const DYNAMIC_PREFIXES = [\n  ['${inner}', 'a test: inside ${first}'],`),
  }));
  assert.match(nested.stdout, /^ FAIL  interface strings/m, nested.stdout);
  assert.deepEqual(i18nLines(nested.stdout), [`  - i18n: scripts/string-use.js lists the prefix "${inner}" inside "${first}", which covers it already`]);
});

test('jsPieces says where each piece of a string or template lies in the source, and where each regular expression does', () => {
  const src = "const a = 'one';\nconst t = `${x.y} is ${f(`in${z}`)} done`;\nconst r = /from 'x'/g.test(a);\n";
  const { strings, regexes } = jsPieces(src);
  const at = (needle) => src.indexOf(needle);
  // Read back from the source by the spans, the text is the text: a quoted string's one span, a template's every piece.
  const read = (piece) => piece.spans.map(([from, to]) => src.slice(from, to));
  assert.deepEqual(read(strings.find((p) => p.at === at("'one'"))), ['one']);
  const outer = strings.find((p) => p.at === at('`${x.y}'));
  assert.deepEqual(read(outer), ['', ' is ', ' done']);
  const inner = strings.find((p) => p.at === at('`in'));
  assert.deepEqual(read(inner), ['in', '']);
  // Spans never cover a substitution's code.
  for (const piece of strings) for (const [from, to] of piece.spans) assert.ok(!src.slice(from, to).includes('${'), src.slice(from, to));
  assert.deepEqual(regexes.map(([from, to]) => src.slice(from, to)), ["/from 'x'/g"]);
});
