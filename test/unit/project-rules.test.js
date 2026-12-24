// What `npm run check` holds the repository to of its own rules (scripts/project-rules.js, CLAUDE.md rules 1, 3 and 8).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { BY_DESIGN, projectRules } from '../../scripts/project-rules.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** What breaks a rule in a repository of these files, as `file:line what`. */
function breaksIn(files, byDesign = []) {
  const root = tmpDir('centaur-rules-');
  for (const [file, text] of Object.entries({ 'package.json': '{ "devDependencies": { "playwright": "1.0.0" } }', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  const { breaks, idle } = projectRules(root, { byDesign });
  return { breaks: breaks.map((b) => `${b.file}:${b.line} ${b.what}`), idle };
}

test('the repository keeps the rules the check reads, and every exception it lists is one the code needs', () => {
  const r = projectRules(repo);
  assert.deepEqual(r.breaks, []);
  assert.deepEqual(r.idle, []);
  assert.ok(r.files > 150, `${r.files} files read`);
  for (const [file, what, why] of BY_DESIGN) assert.ok(fs.existsSync(path.join(repo, file)) && what && why, `${file}: ${what} is there and has its reason`);
});

test('rule 1: a runtime dependency, and an import that is neither node: nor relative, in bin, src and web/js', () => {
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(breaksIn({ 'package.json': JSON.stringify({ [key]: { 'left-pad': '1.3.0' } }) }).breaks, [`package.json:1 ${key}`]);
  }
  assert.deepEqual(breaksIn({
    'bin/a.js': "import fs from 'node:fs';\nimport { x } from '../src/b.js';\nimport 'left-pad';\n",
    'src/b.js': "export { chromium } from 'playwright';\nexport const later = () => import('ws');\n// import 'in-a-comment';\nexport const text = \"import 'in-a-string'\";\n",
    'web/js/c.js': "import { html } from './lib.js';\nimport { signal } from 'https://esm.sh/@preact/signals';\nimport {\n  h,\n} from \"preact\";\n",
    'scripts/d.js': "import { chromium } from 'playwright';\n",
  }).breaks, ["bin/a.js:3 import 'left-pad'", "src/b.js:1 import 'playwright'", "src/b.js:2 import 'ws'", "web/js/c.js:2 import 'https://esm.sh/@preact/signals'", "web/js/c.js:5 import 'preact'"]);
  // An import() of what is made at run time names no module here: it is let through by name, or not at all.
  const loader = { 'src/server/http.js': 'export const load = (url) => import(url);\n' };
  assert.deepEqual(breaksIn(loader).breaks, ['src/server/http.js:1 import(…)']);
  assert.deepEqual(breaksIn(loader, [['src/server/http.js', 'import(…)', 'its routes']]), { breaks: [], idle: [] });
});

test('rule 3: src/core loads no module of Node\'s and none outside src/core, reads no clock, sets no timer, asks no network, and touches no process', () => {
  for (const [code, what] of [
    ["import fs from 'node:fs';", "import 'node:fs'"],
    ["export const hash = () => import('node:crypto');", "import 'node:crypto'"],
    ["import { State } from '../../store/state.js';", "import '../../store/state.js'"],
    ["export { handleHook } from '../../../src/hooks/hook.js';", "import '../../../src/hooks/hook.js'"],
    ['export const ageOf = (ts) => Date.now() - ts;', 'Date.now'],
    ['export const ageOf = (ts, now = Date.now) => now() - ts;', 'Date.now'],
    ['export const took = (from) => performance.now() - from;', 'performance.now'],
    ['export const today = () => new Date();', 'new Date()'],
    ['export const today = () => new Date;', 'new Date()'],
    ['export const today = () => Date();', 'new Date()'],
    ['export const soon = (fn) => setTimeout(fn, 10);', 'setTimeout'],
    ['export const often = (fn) => globalThis.setInterval(fn, 10);', 'setInterval'],
    ['export const next = setImmediate;', 'setImmediate'],
    ['export const ask = (url) => fetch(url);', 'fetch'],
    ["export const win = process.platform === 'win32';", 'process'],
    ["export const home = process?.env['HOME'];", 'process'],
  ]) {
    const text = `/** One line above. */\n${code}\n`;
    assert.deepEqual(breaksIn({ 'src/core/pilot/a.js': text }).breaks, [`src/core/pilot/a.js:2 ${what}`], code);
    assert.deepEqual(breaksIn({ 'src/store/a.js': text }).breaks, [], `${code} — outside src/core`);
  }
  // A time given is no clock, a comment and a string run nothing, and a property of another object is not the global.
  assert.deepEqual(breaksIn({ 'src/core/a.js': [
    '// Date.now() and new Date() belong to the caller, as process.platform does; import "node:fs" too',
    'export const day = (ts) => new Date(ts).toISOString();',
    "export const said = 'the hook calls setTimeout() and process.exit()';",
    'export const pid = (row) => row.process.pid + row.Date.now() + row.fetch(row.performance);',
    "import { sha256 } from './redact.js';",
    "import { standing } from './pilot/status.js';",
    'export const re = /process\\.env|Date\\.now\\(\\)/;',
    '',
  ].join('\n') }).breaks, []);
  // One let through by name, in its own file only; an exception nothing needs is reported.
  const files = { 'src/core/a.js': 'export const open = (process) => process.agentOpen;\n', 'src/core/b.js': 'export const one = 1;\n' };
  assert.deepEqual(breaksIn(files, [['src/core/a.js', 'process', 'a parameter of that name']]), { breaks: [], idle: [] });
  assert.deepEqual(breaksIn(files, [['src/core/b.js', 'process', 'another file']]), { breaks: ['src/core/a.js:1 process'], idle: ['src/core/b.js: process'] });
});

test('rule 8: the page never puts text in as HTML, in its code, in an htm template, or by a property\'s name', () => {
  for (const [code, what] of [
    ['export const put = (el, text) => { el.innerHTML = text; };', 'innerHTML'],
    ['export const put = (el, text) => { el.outerHTML = text; };', 'outerHTML'],
    ["export const put = (el, text) => el.insertAdjacentHTML('beforeend', text);", 'insertAdjacentHTML'],
    ['export const Raw = ({ text }) => html`<div dangerouslySetInnerHTML=${{ __html: text }}></div>`;', 'dangerouslySetInnerHTML'],
    ['export const Raw = ({ text }) => html`<ul>${text.map((x) => html`<li dangerouslySetInnerHTML=${x}></li>`)}</ul>`;', 'dangerouslySetInnerHTML'],
    ["export const Raw = (text) => h('div', { 'dangerouslySetInnerHTML': { __html: text } });", 'dangerouslySetInnerHTML'],
    ["export const put = (el, text) => { el['innerHTML'] = text; };", 'innerHTML'],
  ]) assert.deepEqual(breaksIn({ 'web/js/a.js': `\n${code}\n` }).breaks, [`web/js/a.js:2 ${what}`], code);
  assert.deepEqual(breaksIn({
    'web/js/a.js': "// never innerHTML or dangerouslySetInnerHTML\nexport const said = 'a page that sets innerHTML runs what it is given';\n",
    'web/vendor/preact.js': 'el.innerHTML = x;\n',
    'web/js/vendor.txt': 'el.innerHTML = x;\n',
  }).breaks, []);
});
