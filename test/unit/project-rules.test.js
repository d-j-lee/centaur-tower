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

test('rule 1: a module asked for by require, and createRequire that makes one, in .cjs and .mjs files too, and in the page\'s character kit', () => {
  assert.deepEqual(breaksIn({
    'src/a.js': "import { createRequire } from 'node:module';\nexport const ws = createRequire(import.meta.url)('ws');\n",
    'src/b.js': "import * as mod from 'node:module';\nexport const load = mod.createRequire(import.meta.url);\n",
    'src/c.cjs': "const fs = require('node:fs');\nconst b = require('./b.js');\nconst ws = require('ws');\nconst of = (name) => require(name);\n// require('in-a-comment')\nconst said = \"require('in-a-string')\";\n",
    'bin/d.mjs': "import 'left-pad';\n",
    'web/js/e.mjs': "import { h } from 'preact';\n",
    'web/cast/f.js': "import { h } from 'preact';\n",
    'web/vendor/g.js': "import { h } from 'preact';\n",
  }).breaks, ["bin/d.mjs:1 import 'left-pad'", 'src/a.js:1 createRequire', 'src/a.js:2 createRequire', 'src/b.js:2 createRequire', "src/c.cjs:3 require 'ws'", 'src/c.cjs:4 require(…)',
    "web/js/e.mjs:1 import 'preact'", "web/cast/f.js:1 import 'preact'"]);
  assert.deepEqual(breaksIn({ 'src/core/a.cjs': "const fs = require('node:fs');\n", 'src/core/b.mjs': 'export const now = () => Date.now();\n' }).breaks, ["src/core/a.cjs:1 require 'node:fs'", 'src/core/b.mjs:1 Date.now']);
  // A method or a function defined under that name loads nothing; a call of it with no name of a module still counts.
  assert.deepEqual(breaksIn({ 'src/a.js': 'export class Kit { require(name) { return name; } }\nexport const kit = { require(name) { return name; } };\nexport function require(name) {\n  return name;\n}\nif (require(kit)) { kit.require(1); }\n' }).breaks, ['src/a.js:6 require(…)']);
  // Asked for with `?.`; and a method of that name, its dot on the line before.
  assert.deepEqual(breaksIn({ 'src/a.js': "export const ws = globalThis.name && require?.('ws');\nexport const at = (kit) => kit.\n  require('ws');\n" }).breaks, ["src/a.js:1 require 'ws'"]);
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
    // … as a value: a default, a name of its own, an argument, a property's value, a short property, and in a ternary.
    ['export const ask = (url, get = fetch) => get(url);', 'fetch'],
    ['export const get = fetch;', 'fetch'],
    ['export const get = globalThis.fetch;', 'fetch'],
    ['export const io = { get: fetch };', 'fetch'],
    ['export const io = { fetch };', 'fetch'],
    ['export const getOf = (own) => (own ? fetch : null);', 'fetch'],
    ['export const askIf = (url) => { if (fetch(url)) { return 1; } return 0; };', 'fetch'],
    ['export const pid = (p = process) => p.pid;', 'process'],
    ['export const own = process;', 'process'],
    ['export const pidOf = (of) => of(process);', 'process'],
    ['export const open = (url) => new WebSocket(url);', 'WebSocket'],
    ['export const Socket = globalThis.WebSocket;', 'WebSocket'],
    // … asked for with `?.` in the place of a dot, and Date called without `new`: it gives the time now, whatever it is given.
    ['export const ageOf = (ts) => Date?.now() - ts;', 'Date.now'],
    ['export const ageOf = (ts) => globalThis?.Date?.now() - ts;', 'Date.now'],
    ['export const took = (from) => performance?.now?.() - from;', 'performance.now'],
    ['export const ask = (url) => globalThis?.fetch(url);', 'fetch'],
    ['export const pid = () => globalThis?.process?.pid;', 'process'],
    ['export const soon = (fn) => globalThis ?. setTimeout(fn, 1);', 'setTimeout'],
    ['export const today = (ts) => Date(ts);', 'new Date()'],
    ['export const today = (ts) => globalThis.Date(ts);', 'new Date()'],
    ['export const today = () => Date?.();', 'new Date()'],
    ['export const today = () => new globalThis.Date();', 'new Date()'],
    ['export const today = () => new globalThis.Date;', 'new Date()'],
    // … made with no parentheses of its own, and the line goes on: in brackets, or before an operator.
    ['export const today = () => (new Date).getTime();', 'new Date()'],
    ['export const ageOf = (ts) => new Date - ts;', 'new Date()'],
    ['export const same = (ts) => new Date in ts;', 'new Date()'],
    // … after a dot that names no property of anything: a spread's, however it is spaced, and one in a template's text.
    ['export const env = () => ({ ... process.env });', 'process'],
    ['export const said = (row) => `${row.id}. ${process.pid}`;', 'process'],
  ]) {
    const text = `/** One line above. */\n${code}\n`;
    assert.deepEqual(breaksIn({ 'src/core/pilot/a.js': text }).breaks, [`src/core/pilot/a.js:2 ${what}`], code);
    assert.deepEqual(breaksIn({ 'src/store/a.js': text }).breaks, [], `${code} — outside src/core`);
  }
  // A name that ends in `new`, on the line before, makes nothing of the Date called there.
  assert.deepEqual(breaksIn({ 'src/core/a.js': 'export let last = own.renew\nDate(1);\n' }).breaks, ['src/core/a.js:2 new Date()']);
  // A time given is no clock, a comment and a string run nothing, and a property of another object is not the global.
  assert.deepEqual(breaksIn({ 'src/core/a.js': [
    '// Date.now() and new Date() belong to the caller, as process.platform does; import "node:fs" too',
    'export const day = (ts) => new Date(ts).toISOString();',
    "export const said = 'the hook calls setTimeout() and process.exit()';",
    'export const pid = (row) => row.process.pid + row.Date.now() + row.fetch(row.performance);',
    "import { sha256 } from './redact.js';",
    "import { standing } from './pilot/status.js';",
    'export const re = /process\\.env|Date\\.now\\(\\)/;',
    // A property, a key and a method of that name are the caller's own, not the global.
    'export const of = (io, row) => [io.fetch, row?.process, { ...io.process }, io.WebSocket, io.setTimeout];',
    'export const words = { fetch: 1, process: 2, setTimeout: 3, WebSocket: 4 };',
    'export const io = { fetch(url) { return url; }, async process(row, of = (x) => x) { return of(row); }, get WebSocket() { return null; } };',
    'export class Port {',
    '  #process = null;',
    '  fetch(url) { return this.#process ?? url; }',
    '  static setTimeout(fn) { return fn; }',
    '}',
    '',
  ].join('\n') }).breaks, []);
  // A property whose dot ends its line, or has a comment after it; a longer name that holds one of these; a time given to
  // `new Date` however it is written, a method of that name, and Date asked for what is no clock.
  for (const code of [
    'export const pid = (row) => row.\n  process.pid;', 'export const pid = (row) => row?.\n  process;', 'export const pid = (row) => row. /* its own */ process.pid;',
    'export const get = (io) => io. // the caller\'s\n  fetch;', 'export const at = (row) => row.\n  Date.now();', 'export const at = (row) => row.\n  Date(1);',
    'export const process$ = 1;', 'export const process값 = 1;', 'export const pid = (값process) => 값process.pid;', 'export const pid = ($process) => $process.pid;', 'export const of = (fetch값) => fetch값(1);', 'export const now$ = (Date$) => Date$.now() + Date.now$;',
    'export const day = (ts) => new\n  Date(ts);', 'export const day = (ts) => new globalThis.Date(ts);', 'export class Kit { Date(ts) { return ts; } }',
    'export const at = (text) => Date.parse(text) + Date?.UTC(2026, 0);', 'export const isDay = (x) => x instanceof Date || x?.constructor === Date;',
  ]) assert.deepEqual(breaksIn({ 'src/core/a.js': `${code}\n` }).breaks, [], code);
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
    ["export const parsed = (text) => new DOMParser().parseFromString(text, 'text/html');", 'DOMParser'],
    ['export const parsed = (range, text) => range.createContextualFragment(text);', 'createContextualFragment'],
    ['export const put = (el, text) => el.setHTMLUnsafe(text);', 'setHTMLUnsafe'],
    ['export const put = (text) => document.write(text);', 'document.write'],
    ['export const put = (text) => globalThis.document.writeln(text);', 'document.write'],
    ['export const Raw = ({ text }) => html`<iframe srcdoc=${text}></iframe>`;', 'srcdoc'],
    ['export const Raw = ({ text }) => html`<iframe srcDoc=${text}></iframe>`;', 'srcdoc'],
    ["export const put = (el, text) => el.setAttribute('srcdoc', text);", 'srcdoc'],
  ]) for (const file of ['web/js/a.js', 'web/js/a.mjs', 'web/cast/a.js']) assert.deepEqual(breaksIn({ [file]: `\n${code}\n` }).breaks, [`${file}:2 ${what}`], code);
  assert.deepEqual(breaksIn({
    'web/js/a.js': "// never innerHTML or dangerouslySetInnerHTML\nexport const said = 'a page that sets innerHTML runs what it is given';\nexport const copy = (text) => navigator.clipboard.writeText(text) ?? log.write(text);\n",
    'web/vendor/preact.js': 'el.innerHTML = x;\n',
    'web/js/vendor.txt': 'el.innerHTML = x;\n',
  }).breaks, []);
});
