import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { CLASS_PREFIXES, cssUse } from '../../scripts/css-use.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };

test('a rule is dead when a class or id in each of its selectors is named nowhere in the page\'s code, nor built from a listed prefix', () => {
  const root = tmpDir();
  write(root, 'web/index.html', '<div id="app" class="shell"></div>\n');
  write(root, 'web/js/page.js', "export const row = (state, flag) => html`<div class=${cx('row', `st-${state}`, flag && `is-${flag}`)}>`;\n");
  // A word only a string table says is not a class the page draws.
  write(root, 'web/js/strings/x.js', "export const ko = {\n  'x.faint': 'faint',\n};\nexport const en = {\n  'x.faint': 'faint',\n};\n");
  write(root, 'src/snapshot/snapshot.js', 'const head = `<main class="snap">`;\n');
  write(root, 'web/styles.css', [
    '/* .old is mentioned only in this comment */',
    '#app, .shell { margin: 0; }',
    '.row.st-working { color: red; }',
    '.row .faint { color: gray; }',
    '.row, .pips i.done { display: flex; }',
    '@media (max-width: 900px) {',
    '  .snap .is-gone { display: none; }',
    '  .old-thing { display: none; }',
    '}',
    '@keyframes pulse { from { opacity: 1; } 50% { opacity: 0.5; } to { opacity: 0; } }',
    '.row[data-kind=".hidden"] { color: blue; }',
    '',
  ].join('\n'));
  const prefixes = [['st-', 'web/js/page.js: a state'], ['is-', 'web/js/page.js: a flag']];
  const r = cssUse(root, { prefixes });
  assert.deepEqual(r.dead.map((d) => `${d.file}:${d.line} ${d.selector}`), [
    'web/styles.css:4 .row .faint',
    'web/styles.css:5 .pips i.done',
    'web/styles.css:8 .old-thing',
  ]);
  assert.deepEqual([r.idle, r.nested], [[], []]);
  // Without its prefix, a class built at run time is dead too; a listed prefix nothing needs, or one inside another, is reported.
  assert.deepEqual(cssUse(root, { prefixes: [['is-', 'a flag']] }).dead.map((d) => d.selector).slice(0, 1), ['.row.st-working']);
  const more = [...prefixes, ['zz-', 'nothing'], ['is-x', 'inside is-']];
  assert.deepEqual(cssUse(root, { prefixes: more }).idle, ['zz-', 'is-x']);
  assert.deepEqual(cssUse(root, { prefixes: more }).nested, [['is-x', 'is-']]);
});

test('a class the page\'s code names only in a comment is not drawn, as a key named only in a comment is not used (string-use.js)', () => {
  const root = tmpDir();
  write(root, 'web/js/page.js', [
    '// .ghost was drawn here once; /* .shade */ too',
    "export const row = () => html`<div class=\"row\">// not a comment: .tint</div>`;",
    '/** The rows (.halo once). */',
    '',
  ].join('\n'));
  write(root, 'web/styles.css', '.row { margin: 0; }\n.ghost { color: red; }\n.shade { color: gray; }\n.halo { color: blue; }\n.tint { color: green; }\n');
  const r = cssUse(root, { prefixes: [] });
  assert.deepEqual(r.dead.map((d) => d.selector), ['.ghost', '.shade', '.halo']);
});

test('every class prefix says where the page builds its classes', () => {
  assert.ok(CLASS_PREFIXES.length > 0);
  for (const [prefix, why] of CLASS_PREFIXES) {
    assert.match(prefix, /^[a-z][\w-]*$/, prefix);
    assert.ok(typeof why === 'string' && why.length > 10 && !why.includes('\n'), `${prefix}: a one-line reason`);
  }
});

/**
 * A throwaway checkout with what scripts/check.js reads, web/styles.css holding `css`, more sheets under web/css, and one
 * page that draws some of its classes. `edit` rewrites the copy of scripts/css-use.js.
 */
function miniCheckout(css, { sheets = {}, edit = (src) => src } = {}) {
  const root = tmpDir();
  for (const f of ['check.js', 'anchors.js', 'string-use.js', 'css-use.js', 'hook-closure.js', 'project-rules.js', 'started.js']) write(root, `scripts/${f}`, fs.readFileSync(path.join(repo, 'scripts', f), 'utf8'));
  write(root, 'scripts/hook-closure.json', '{"version":"released","sha256":""}');   // a release other than 0.0.0: the hook closure step passes
  write(root, 'scripts/css-use.js', edit(fs.readFileSync(path.join(repo, 'scripts', 'css-use.js'), 'utf8')));
  for (const [name, text] of Object.entries(sheets)) write(root, `web/css/${name}`, text);
  write(root, 'package.json', '{"type":"module","version":"0.0.0"}');
  write(root, '.claude-plugin/plugin.json', '{"name":"mini","version":"0.0.0"}');
  write(root, '.claude-plugin/marketplace.json', '{"plugins":[{"name":"mini"}]}');
  write(root, 'hooks/hooks.json', '{"hooks":{}}');
  write(root, 'src/hooks/hook.js', '');
  write(root, 'bin/centaur.js', '');
  write(root, 'web/js/i18n.js', "const KO = {\n};\nconst EN = {\n};\nexport const langKeys = () => ({ ko: [], en: [] });\n");
  // One class under every listed prefix, so that none of them is idle.
  write(root, 'web/js/page.js', `export const page = ${JSON.stringify(['used', ...CLASS_PREFIXES.map(([p]) => `${p}zz`)].join(' '))};\n`);
  write(root, 'web/styles.css', css);
  return root;
}
const check = (root) => spawnSync(process.execPath, [path.join(root, 'scripts', 'check.js'), '--no-tests'], { encoding: 'utf8', cwd: root });
const cssLines = (stdout) => stdout.split('\n').filter((l) => /^\s+- css:/.test(l));

test('check.js: the stylesheets step fails on a rule no page code draws, in web/styles.css or web/css, and passes on classes built from a listed prefix', () => {
  const prefixed = CLASS_PREFIXES.map(([p]) => `.${p}other`).join(', ');
  const failing = check(miniCheckout(`.used { margin: 0; }\n${prefixed} { color: red; }\n.pips i { width: 6px; }\n`, { sheets: { 'extra.css': '.used { padding: 0; }\n.gone { color: red; }\n' } }));
  assert.notEqual(failing.status, 0);
  assert.match(failing.stdout, /^ FAIL  stylesheets/m, failing.stdout);
  assert.deepEqual(cssLines(failing.stdout), [
    '  - css: web/styles.css:3 ".pips i" draws nothing: no page code names "pips", and no prefix in scripts/css-use.js builds it',
    '  - css: web/css/extra.css:2 ".gone" draws nothing: no page code names "gone", and no prefix in scripts/css-use.js builds it',
  ]);

  // A class only :not() names need not be drawn: the selector matches without it.
  const passing = check(miniCheckout(`.used { margin: 0; }\n${prefixed} { color: red; }\n.used:not(.never-drawn) { color: blue; }\n`, { sheets: { 'extra.css': '.used { padding: 0; }\n' } }));
  assert.match(passing.stdout, /^ {2}ok {3}stylesheets {2}4 rules in 2 file\(s\)/m, passing.stdout);
  assert.doesNotMatch(passing.stdout, /css:/);
});

test('check.js: the stylesheets step fails on a listed class prefix no rule needs, and on one inside another', () => {
  const [first, ...rest] = CLASS_PREFIXES.map(([p]) => p);
  const idle = check(miniCheckout(`.used { margin: 0; }\n${rest.map((p) => `.${p}other`).join(', ')} { color: red; }\n`));
  assert.match(idle.stdout, /^ FAIL  stylesheets/m, idle.stdout);
  assert.deepEqual(cssLines(idle.stdout), [`  - css: scripts/css-use.js lists the class prefix "${first}", but no rule needs it: take it off the list`]);

  const inner = `${first}x`;
  const nested = check(miniCheckout(`.used { margin: 0; }\n${[first, ...rest, inner].map((p) => `.${p}other`).join(', ')} { color: red; }\n`, {
    edit: (src) => src.replace('export const CLASS_PREFIXES = [', `export const CLASS_PREFIXES = [\n  ['${inner}', 'a test: inside ${first}'],`),
  }));
  assert.match(nested.stdout, /^ FAIL  stylesheets/m, nested.stdout);
  assert.deepEqual(cssLines(nested.stdout), [`  - css: scripts/css-use.js lists the class prefix "${inner}" inside "${first}", which covers it already`]);
});
