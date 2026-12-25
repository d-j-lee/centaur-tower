// A marketplace install takes a new copy of the plugin only when its version changes (GROUND-TRUTH §3, 플러그인 갱신).
// So the code a hook runs must not change under a version people already have: `npm run check` hashes the hook's
// closure (scripts/hook-closure.js says what it holds) and fails when the hash differs from the one recorded for the last
// release while the version is still that release's.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpDir } from '../helpers.js';
import { hookClosure, closureGaps, closureHash, closureVerdict, RECORD } from '../../scripts/hook-closure.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A tree of files under a fresh directory: { 'rel/path': 'text' }. */
function tree(files) {
  const dir = tmpDir('centaur-closure-');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const BASE = {
  'bin/centaur.js': "import fs from 'node:fs';\nconst { run } = await import('../src/cli/tower.js');\n",
  'src/hooks/hook.js': "import fs from 'node:fs';\nimport { a } from '../core/a.js';\nimport { s } from './signals.js';\nexport function runHook() {}\n",
  'src/hooks/signals.js': "export const s = 1;\n",
  'src/core/a.js': "import { b } from './b.js';\nexport const a = 1;\nexport async function late() { return import('./late.js'); }\n",
  'src/core/b.js': "export const b = 1;\n",
  'src/core/late.js': "export const late = 1;\n",
  'src/core/unused.js': "export const u = 1;\n",
  'src/cli/tower.js': "export const run = 1;\n",
  'hooks/hooks.json': '{"hooks":{}}\n',
};

test('the closure is the entry, the hook, every module the hook imports or loads, and hooks.json — not the rest of the command line', () => {
  const files = hookClosure(tree(BASE));
  assert.deepEqual(files.map((f) => f.path), [
    'bin/centaur.js', 'hooks/hooks.json', 'src/core/a.js', 'src/core/b.js', 'src/core/late.js', 'src/hooks/hook.js', 'src/hooks/signals.js',
  ]);
});

test('the wake waiter is a root of its own (D93, D62): it and what it loads join the closure, and a change to it changes the hash', () => {
  const withWaiter = {
    ...BASE,
    'src/hooks/waiter.js': "import { a } from '../core/a.js';\nimport { w } from '../core/w.js';\nexport function runWaiter() {}\n",
    'src/core/w.js': "import { v } from './v.js';\nexport const w = 1;\n",
    'src/core/v.js': "export const v = 1;\n",
  };
  assert.deepEqual(hookClosure(tree(withWaiter)).map((f) => f.path), [
    'bin/centaur.js', 'hooks/hooks.json', 'src/core/a.js', 'src/core/b.js', 'src/core/late.js', 'src/core/v.js', 'src/core/w.js', 'src/hooks/hook.js', 'src/hooks/signals.js', 'src/hooks/waiter.js',
  ]);
  const at = (over) => closureHash(hookClosure(tree({ ...withWaiter, ...over })));
  const base = at({});
  assert.notEqual(at({ 'src/hooks/waiter.js': `${withWaiter['src/hooks/waiter.js']}// one more line\n` }), base, 'the waiter itself');
  assert.notEqual(at({ 'src/core/v.js': 'export const v = 2;\n' }), base, 'a module only the waiter loads');
  // A waiter the closure cannot follow fails the verdict as the hook's modules do.
  const gaps = closureGaps(hookClosure(tree({ ...withWaiter, 'src/hooks/waiter.js': "const m = await import(`../core/${'w'}.js`);\n" })));
  assert.deepEqual(gaps.map((g) => g.path), ['src/hooks/waiter.js']);
});

test('a quoted relative path that names a folder, in a comment or a string, is not read: only a regular file joins the closure', () => {
  const files = hookClosure(tree({
    ...BASE,
    'src/core/b.js': "// these helpers were once imported from '../store/' before the split\nexport const b = 1;\nexport const said = \"import '../hooks/'\";\n",
    'src/store/x.js': 'export const x = 1;\n',
  }));
  assert.deepEqual(files.map((f) => f.path), [
    'bin/centaur.js', 'hooks/hooks.json', 'src/core/a.js', 'src/core/b.js', 'src/core/late.js', 'src/hooks/hook.js', 'src/hooks/signals.js',
  ]);
});

test('the hash follows every byte of the closure but not line endings, and nothing outside it', () => {
  const at = (over) => closureHash(hookClosure(tree({ ...BASE, ...over })));
  const base = at({});
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(at({ 'src/core/unused.js': 'export const u = 2;\n', 'src/cli/tower.js': 'export const run = 2;\n' }), base, 'outside the closure');
  assert.equal(at({ 'src/core/b.js': 'export const b = 1;\r\n' }), base, 'CRLF reads as LF');
  for (const rel of ['bin/centaur.js', 'hooks/hooks.json', 'src/core/b.js', 'src/core/late.js', 'src/hooks/signals.js']) {
    assert.notEqual(at({ [rel]: `${BASE[rel]}// changed\n` }), base, rel);
  }
});

test('the verdict: the same code passes; changed code fails until the version moves on from the recorded release', () => {
  const record = { version: '0.3.0', sha256: 'a'.repeat(64) };
  assert.equal(closureVerdict({ record, version: '0.3.0', sha256: 'a'.repeat(64) }).ok, true);
  const stale = closureVerdict({ record, version: '0.3.0', sha256: 'b'.repeat(64) });
  assert.equal(stale.ok, false);
  assert.match(stale.why, /0\.3\.0/);
  assert.match(stale.why, /plugin\.json/);
  // Raised since the release (a branch may change the hook after that, D62), and not yet recorded: it passes, and says
  // that the new version's record is still to be written, in the commit that releases it.
  for (const sha256 of ['b'.repeat(64), 'a'.repeat(64)]) {
    const raised = closureVerdict({ record, version: '0.3.1', sha256 });
    assert.equal(raised.ok, true, 'raised since the release');
    assert.match(raised.why, sha256 === record.sha256 ? /^the hook's code is the one released as 0\.3\.0; / : /^the hook's code changed since 0\.3\.0; /);
    assert.match(raised.why, /0\.3\.1 is not recorded yet: record it in the release commit \(node scripts\/hook-closure\.js --record\)$/);
  }
  // A load the closure cannot follow fails whatever the record says, by file and line.
  const gaps = [{ path: 'src/core/a.js', line: 7, what: 'require(' }];
  for (const version of ['0.3.0', '0.3.1']) {
    const blind = closureVerdict({ record, version, sha256: 'a'.repeat(64), gaps });
    assert.equal(blind.ok, false, version);
    assert.match(blind.why, /^the closure cannot follow src\/core\/a\.js:7 \(require\(\)/);
  }
  assert.equal(closureVerdict({ record: null, version: '0.3.0', sha256: 'b'.repeat(64) }).ok, false, 'no record');
  assert.equal(closureVerdict({ record: { version: 1 }, version: '0.3.0', sha256: 'b'.repeat(64) }).ok, false, 'a record of the wrong shape');
});

test('this repository: the closure holds the hook and what it reads, and the recorded release matches the code or the version moved on', () => {
  const files = hookClosure(ROOT).map((f) => f.path);
  // The gate's rules are loaded by import() where they are used (D104): the closure follows those too.
  for (const rel of ['bin/centaur.js', 'hooks/hooks.json', 'src/hooks/hook.js', 'src/core/gate.js', 'src/core/shell.js', 'src/store/state.js', 'src/store/paths.js']) assert.ok(files.includes(rel), rel);
  // The hook reads no transcript (D105): the record reader is not the hook's.
  assert.ok(!files.includes('src/core/normalize.js'));
  // The wake waiter's root (D93): it, the pure wake module and the version comparison it reads through it.
  for (const rel of ['src/hooks/waiter.js', 'src/core/wake.js', 'src/core/version.js']) assert.ok(files.includes(rel), rel);
  for (const rel of ['src/cli/tower.js', 'src/server/http.js', 'web/js/main.js']) assert.ok(!files.includes(rel), rel);
  const record = JSON.parse(fs.readFileSync(path.join(ROOT, RECORD), 'utf8'));
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(closureGaps(hookClosure(ROOT)), [], 'every module of the hook is loaded by a quoted relative specifier');
  const verdict = closureVerdict({ record, version, sha256: closureHash(hookClosure(ROOT)), gaps: closureGaps(hookClosure(ROOT)) });
  assert.ok(verdict.ok, verdict.why);
});

/** A checkout of BASE (and `over`) at `version`, with the scripts that check it copied from this repository. */
function checkout(over = {}, version = '0.3.0') {
  const root = tree({
    ...BASE, ...over, 'package.json': `{"type":"module","version":"${version}"}`, '.claude-plugin/plugin.json': `{"name":"mini","version":"${version}"}`, '.claude-plugin/marketplace.json': '{"plugins":[{"name":"mini"}]}',
    'web/js/i18n.js': 'export const langKeys = () => ({ ko: [], en: [] });\n',
  });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const f of ['check.js', 'anchors.js', 'string-use.js', 'css-use.js', 'hook-closure.js', 'project-rules.js', 'started.js']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  return root;
}
/** `node <script> ...args` as a person runs it: its output, its exit code. */
const script = (file, ...args) => {
  const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' });
  return { out: `${r.stdout}${r.stderr}`.trim(), status: r.status };
};
const readRecord = (root) => JSON.parse(fs.readFileSync(path.join(root, RECORD), 'utf8'));

test('hook-closure.js run through a link to the checkout still says its verdict and writes its record (it compares real paths)', (t) => {
  const root = checkout();
  const link = path.join(tmpDir('centaur-closure-link-'), 'checkout');
  try { fs.symlinkSync(root, link, 'junction'); } catch (err) { t.skip(`no link can be made here (${err.code})`); return; }
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
  const said = script(path.join(link, 'scripts', 'hook-closure.js'));
  assert.equal(said.status, 0, said.out);
  assert.match(said.out, /^ok: the hook's code is the one released as 0\.3\.0 \(\d+ files\)$/);
  fs.rmSync(path.join(root, RECORD));
  const recorded = script(path.join(link, 'scripts', 'hook-closure.js'), '--record');
  assert.equal(recorded.status, 0, recorded.out);
  assert.match(recorded.out, /^recorded 0\.3\.0 [0-9a-f]{64} \(\d+ files\)$/);
  assert.equal(readRecord(root).sha256, closureHash(hookClosure(root)));
});

test('hook-closure.js named without its extension, as Node lets it be run, still says its verdict and writes its record', () => {
  const root = checkout();
  const bare = path.join(root, 'scripts', 'hook-closure');
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
  const said = script(bare);
  assert.equal(said.status, 0, said.out);
  assert.match(said.out, /^ok: the hook's code is the one released as 0\.3\.0 \(\d+ files\)$/);
  fs.rmSync(path.join(root, RECORD));
  const recorded = script(bare, '--record');
  assert.equal(recorded.status, 0, recorded.out);
  assert.match(recorded.out, /^recorded 0\.3\.0 [0-9a-f]{64} \(\d+ files\)$/);
  assert.equal(readRecord(root).sha256, closureHash(hookClosure(root)));
});

test('a load the closure cannot follow fails the verdict, by file and line: import( of anything but a quoted string, require, createRequire, node:module and getBuiltinModule, a "#" specifier, a specifier that is not a quoted relative path to a file of the closure, and any module that is not an ES module', () => {
  // [the code in src/hooks/signals.js after its first line, the line of the load the verdict names, other files]
  const forms = {
    'a template': ['const m = await import(`../core/extra.js`);', 2],
    'a URL': ["const m = await import(new URL('../core/extra.js', import.meta.url));", 2],
    'a name': ["const at = '../core/extra.js';\nconst m = await import(at);", 3],
    'joined strings': ["const m = await import('../core/' + 'extra.js');", 2],
    'a "#" specifier': ["import * as m from '#extra';", 2],
    'a "#" specifier loaded later': ["const m = await import('#extra');", 2],
    'createRequire': ["import { createRequire } from 'node:module';\nconst m = createRequire(import.meta.url)('../core/extra.cjs');", 2],
    'require': ["const m = require('../core/extra.cjs');", 2],
    // Node reaches createRequire as a property too, and the function it makes loads what the closure never reads.
    'createRequire as a property': ["import * as nm from 'node:module';\nconst m = nm.createRequire(import.meta.url)('../core/extra.cjs');", 3],
    'createRequire from getBuiltinModule': ["const m = process.getBuiltinModule('node:module').createRequire(import.meta.url)('../core/extra.cjs');", 2],
    // Node loads ../core/extra.js for each of these; the closure would look for a file of that very name and find none.
    'a query after the path': ["import { x } from '../core/extra.js?v=1';", 2],
    'a fragment after the path': ["import { x } from '../core/extra.js#h';", 2],
    'a percent-encoded path': ["import { x } from '../core/e%78tra.js';", 2],
    'a query, loaded later': ["const m = await import('../core/extra.js?v=1');", 2],
    'a path out of the checkout': ["import { x } from '../../../extra.js';", 2],
    // A CommonJS module the closure follows into loads by require(): what it loads is no more followed than in an ES module.
    'require in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "module.exports = require('./more.cjs');\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    // node:module holds every other loader (createRequire by any key, Module._load, Module.prototype.require), and
    // getBuiltinModule reaches it without an import.
    'createRequire by a computed key': ["import * as nm from 'node:module';\nconst m = nm['create' + 'Require'](import.meta.url)('../core/extra.cjs');", 2],
    'Module._load': ["import Module from 'node:module';\nModule._load('./src/core/extra.cjs', null, false);", 2],
    'getBuiltinModule with a computed key': ["const m = process.getBuiltinModule('node:module')['create' + 'Require'](import.meta.url)('../core/extra.cjs');", 2],
    // A specifier that is not a quoted relative path: Node loads it from somewhere the closure does not look.
    'an absolute path': ["import { x } from '/nowhere/extra.js';", 2],
    'a file: URL': ["import { x } from 'file:///nowhere/extra.js';", 2],
    'a package name': ["import { x } from 'mini/extra';", 2],
    // A file whose name holds the "#h" is hashed, while Node loads ../core/extra.js.
    'a file named with the fragment': ["import { x } from '../core/extra.js#h';", 2, { 'src/core/extra.js#h': 'export const x = 2;\n' }],
    // A CommonJS module reaches require however it likes.
    'require aliased in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "const r = require; module.exports = r('./more.cjs');\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    'module.require in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "module.exports = module.require('./more.cjs');\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    // A call whose argument is more than one literal is a name built at run time.
    'getBuiltinModule of a built name': ["const m = process.getBuiltinModule('node:' + 'module');", 2],
    'require of a built name in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "module.exports = require('node:fs' + '/../../core/extra.cjs');\n" }],
    // node:module by require, a loader named by a string, CommonJS's other ways to its loader, an escaped name.
    'require of node:module in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "const { createRequire } = require('node:module');\nmodule.exports = createRequire;\n" }],
    'a loader named by a string': ["const m = process['getBuiltinModule']('node:fs');", 2],
    'a loader reached by Reflect': ["const g = Reflect.get(process, 'getBuiltinModule');", 2],
    'module[\'require\'] in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "module.exports = module['require']('./more.cjs');\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    'arguments in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "module.exports = arguments[1]('./more.cjs');\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    'module.constructor in a .cjs module': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "module.exports = module.constructor._load('./more.cjs', module);\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    'an escaped name': ["const m = process.getBuiltin\\u004dodule('node:fs');", 2],
    // A package.json in the closure's folders can make Node run its .js modules as CommonJS.
    'a package.json in the closure\'s folders': ["import { x } from '../core/extra.js';", 'src/core/package.json:1', { 'src/core/package.json': '{"type":"commonjs"}\n' }],
    // A specifier inside a template's substitution is code.
    'a specifier inside a substitution': ["export const m = `${(await import('/nowhere/outside.js')).o} and words`;", 2],
    // A loader's name written with an escape inside the string that names it.
    'a loader named by a string with an escape': ["const m = process['getBuiltin\\x4dodule']('node:module');", 2],
    // A loader named by a template, as by a string.
    'a loader named by a template': ["const M = process[`getBuiltinModule`]('node:module');", 2],
    'a loader named by a string continued on the next line': ["const M = process['getBuiltin\\\nModule']('node:module');", 2],
    'a loader named by String.raw': ["const M = process[String.raw`getBuiltinModule`]('node:module');", 2],
    // A division jsPieces reads as a regular expression (after "}") hides nothing: import( is read where it stands.
    'import( inside what reads as a regular expression': ["export const s = {} / (await import('/nowhere/outside.js')).o / 1;", 2],
    // The closure holds ES modules only: a CommonJS module, whatever it does, fails as such.
    'a .cjs module that only destructures require': ["import w from '../core/wrap.cjs';", 'src/core/wrap.cjs:1', { 'src/core/wrap.cjs': "const { require: r } = module;\nmodule.exports = r.call(module, './more.cjs');\n", 'src/core/more.cjs': 'exports.y = 1;\n' }],
    // Node runs a .ts module (type stripping), but the closure takes ES modules only.
    'a load in a .ts module': ["import { t } from '../core/t.ts';", 'src/core/t.ts:1', { 'src/core/t.ts': "export const t = await import('./' + 'extra.js');\n" }],
  };
  for (const [name, [code, line, more = {}]] of Object.entries(forms)) {
    const where = typeof line === 'number' ? `src/hooks/signals.js:${line}` : line;
    const root = checkout({ 'src/hooks/signals.js': `export const s = 1;\n${code}\n`, 'src/core/extra.js': 'export const x = 1;\n', 'src/core/extra.cjs': 'exports.x = 1;\n', ...more });
    // Recorded as it is: only the load it cannot follow can fail the verdict.
    fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
    const said = script(path.join(root, 'scripts', 'hook-closure.js'));
    assert.equal(said.status, 1, `${name}: ${said.out}`);
    assert.match(said.out, new RegExp(`^FAIL: .*\\b${where.replace(/\./g, '\\.')}\\b`), `${name}: ${said.out}`);
    if (name === 'a template') {
      const check = spawnSync(process.execPath, [path.join(root, 'scripts', 'check.js'), '--no-tests'], { encoding: 'utf8', cwd: root }).stdout;
      assert.match(check, /^ FAIL  hook closure/m, check);
      assert.match(check, /src\/hooks\/signals\.js:2\b/, check);
    }
  }
});

test('what the entry imports before it loads the hook runs with every hook: a relative module joins the closure, anything else but Node\'s own fails', () => {
  const entry = (line) => ({ 'bin/centaur.js': `import fs from 'node:fs';\n${line}\nconst { run } = await import('../src/cli/tower.js');\n`, 'src/core/pre.js': 'export const pre = 1;\n' });
  const root = checkout(entry("import { pre } from '../src/core/pre.js';"));
  assert.ok(hookClosure(root).some((f) => f.path === 'src/core/pre.js'), 'pre.js is in the closure');
  assert.ok(!hookClosure(root).some((f) => f.path === 'src/cli/tower.js'), 'what the entry loads later is not');
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
  assert.equal(script(path.join(root, 'scripts', 'hook-closure.js')).status, 0);
  const commented = checkout(entry("import {\n  pre, // don't drop this\n} from '../src/core/pre.js';"));
  assert.ok(hookClosure(commented).some((f) => f.path === 'src/core/pre.js'), 'a comment with a quote in the import');
  fs.writeFileSync(path.join(commented, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(commented)) }));
  assert.equal(script(path.join(commented, 'scripts', 'hook-closure.js')).status, 0);
  const out = checkout(entry("import { pre } from '../../outside.js';"));
  assert.ok(!hookClosure(out).some((f) => f.path.startsWith('..')), 'nothing out of the checkout joins the closure');
  fs.writeFileSync(path.join(out, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(out)) }));
  assert.match(script(path.join(out, 'scripts', 'hook-closure.js')).out, /bin\/centaur\.js:2 \('\.\.\/\.\.\/outside\.js', which the closure did not follow/);
  // A static import anywhere a statement can stand, as in any module.
  const braced = checkout(entry("if (true) {} import { pre } from '../src/core/pre.js';"));
  assert.ok(hookClosure(braced).some((f) => f.path === 'src/core/pre.js'), 'an import after a block');
  // Two imports on one line: the second is a statement too.
  const twice = checkout(entry("import os2 from 'node:os'; import { pre } from '../src/core/pre.js';"));
  assert.ok(hookClosure(twice).some((f) => f.path === 'src/core/pre.js'), 'an import after a semicolon');
  // A JSON module is data: it joins the closure and loads nothing.
  const data = checkout({ ...entry("import meta from './meta.json' with { type: 'json' };"), 'bin/meta.json': '{"a":1}\n' });
  assert.ok(hookClosure(data).some((f) => f.path === 'bin/meta.json'), 'the JSON module is in the closure');
  fs.writeFileSync(path.join(data, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(data)) }));
  assert.equal(script(path.join(data, 'scripts', 'hook-closure.js')).status, 0, 'a JSON import passes');
  // The entry's code is read as any module's, but for its dynamic imports, which are the command line's.
  const builtin = checkout(entry("const nm = process.getBuiltinModule('node:module');"));
  fs.writeFileSync(path.join(builtin, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(builtin)) }));
  assert.match(script(path.join(builtin, 'scripts', 'hook-closure.js')).out, /bin\/centaur\.js:2 \(getBuiltinModule/);
  const other = checkout(entry("import { pre } from 'mini/pre';"));
  fs.writeFileSync(path.join(other, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(other)) }));
  const said = script(path.join(other, 'scripts', 'hook-closure.js'));
  assert.equal(said.status, 1, said.out);
  assert.match(said.out, /bin\/centaur\.js:2 \('mini\/pre'/);
});

test('a load with a comment before its specifier is followed like any other; one the closure cannot follow (a folder) is said so', () => {
  const root = checkout({ 'src/hooks/signals.js': "export const s = 1;\nimport { x } from /* c */ '../core/extra.js';\nexport const m = () => import(/* lazy */ '../core/late2.js');\n", 'src/core/extra.js': 'export const x = 1;\n', 'src/core/late2.js': 'export const l = 1;\n' });
  const files = hookClosure(root).map((f) => f.path);
  for (const rel of ['src/core/extra.js', 'src/core/late2.js']) assert.ok(files.includes(rel), rel);
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
  assert.equal(script(path.join(root, 'scripts', 'hook-closure.js')).status, 0);
  const folder = checkout({ 'src/hooks/signals.js': "export const s = 1;\nimport { x } from '../core/';\n" });
  fs.writeFileSync(path.join(folder, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(folder)) }));
  const said = script(path.join(folder, 'scripts', 'hook-closure.js'));
  assert.equal(said.status, 1, said.out);
  assert.match(said.out, /src\/hooks\/signals\.js:2 \('\.\.\/core\/', which the closure did not follow\)/);
});

test('hook-closure.js named without its extension still runs when a folder has that name', () => {
  const root = checkout();
  fs.mkdirSync(path.join(root, 'scripts', 'hook-closure'));
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
  const said = script(path.join(root, 'scripts', 'hook-closure'));
  assert.equal(said.status, 0, said.out);
  assert.match(said.out, /^ok: the hook's code is the one released as 0\.3\.0 \(\d+ files\)$/);
});

test('what the closure follows or does not need passes (a document a comment names is not followed): quoted relative and node: specifiers, import.meta, and load words in comments, strings and the entry', () => {
  const root = checkout({
    // The entry's own loads are the rest of the command line: the closure does not follow them, and need not.
    'bin/centaur.js': "import fs from 'node:fs';\nconst name = process.argv[2];\nawait import(`../src/cli/${name}.js`);\nconst { runHook } = await import('../src/hooks/hook.js');\n",
    'src/hooks/signals.js': [
      "import { readFileSync } from 'node:fs';",
      'export const s = 1;',
      "export const late = () => import('../core/late.js');",
      "export const json = () => import('../core/late.js', { with: { type: 'json' } });",
      "export const os = () => import('node:os');",
      "export const here = new URL('../../package.json', import.meta.url);",
      "// not require('x'), nor import(`x`), nor createRequire, nor import '#x'",
      '/* import(name) */',
      "export const said = \"require('x') and import(name) and from '#x'\";",
      'export const rule = { require: true };',
      "export const call = (o) => o.require('x');",
      // A template's text that mentions a load is words, not a load.
      "export const msg = (x) => `restore it from './backup/' with ${x}`;",
      "export const hint = `use import('./x.js') instead`;",
      "export const fsAgain = () => process.getBuiltinModule('node:fs');",
      // A template whose substitution comes first; a regular expression's text; a string that names no loader ESM has.
      "export const first = (f) => `${f.name} is missing: copy it from './backup/'`;",
      "export const used = (e) => `${e.name} in hook: use import('./x.js')`;",
      "export const re = /from 'x'|require\\(|import\\('\\.\\/y'\\)/;",
      "export const LOADERS = ['require', 'import', '_load'];",
      // Regular expressions that mention the load words; a comment that names a document as a module would.
      "export const isImport = (line) => /^import(\\s|$)/.test(line);",
      "export const words = [/getBuiltinModule/, /(^|\\s)createRequire/, / require(\\s*)\\(/];",
      "// the notes come from '../../docs/notes.md'",
    ].join('\n'),
    'docs/notes.md': '# notes\n',
  });
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: closureHash(hookClosure(root)) }));
  const said = script(path.join(root, 'scripts', 'hook-closure.js'));
  assert.equal(said.status, 0, said.out);
  assert.match(said.out, /^ok: the hook's code is the one released as 0\.3\.0 /);
});

test('--record will not write other code under a version already recorded, unless --force says so', () => {
  const root = checkout();
  const file = path.join(root, 'scripts', 'hook-closure.js');
  const released = closureHash(hookClosure(root));
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: released }));
  // The same code again: nothing changes, and nothing is refused.
  assert.equal(script(file, '--record').status, 0);
  assert.deepEqual(readRecord(root), { version: '0.3.0', sha256: released });
  // Other code under the recorded version: a released version's record stays what was released.
  fs.appendFileSync(path.join(root, 'src', 'core', 'b.js'), '// changed\n');
  const refused = script(file, '--record');
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, /^not recorded: scripts\/hook-closure\.json holds 0\.3\.0 for other code/);
  assert.match(refused.out, /Raise "version" in \.claude-plugin\/plugin\.json and package\.json/);
  assert.match(refused.out, /--force/);
  assert.deepEqual(readRecord(root), { version: '0.3.0', sha256: released }, 'the record is as it was');
  // --force: the person says 0.3.0 was never released.
  const forced = script(file, '--record', '--force');
  assert.equal(forced.status, 0, forced.out);
  assert.deepEqual(readRecord(root), { version: '0.3.0', sha256: closureHash(hookClosure(root)) });
  // A version the record does not hold yet is the release commit's to record: no --force.
  fs.appendFileSync(path.join(root, 'src', 'core', 'b.js'), '// changed again\n');
  for (const f of ['package.json', '.claude-plugin/plugin.json']) fs.writeFileSync(path.join(root, f), fs.readFileSync(path.join(root, f), 'utf8').replace('0.3.0', '0.3.1'));
  const raised = script(file, '--record');
  assert.equal(raised.status, 0, raised.out);
  assert.deepEqual(readRecord(root), { version: '0.3.1', sha256: closureHash(hookClosure(root)) });
});

test('check.js: the hook closure step fails while the code changed under the released version, and passes once the version moves on', () => {
  const root = checkout();
  const released = closureHash(hookClosure(root));
  fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ version: '0.3.0', sha256: released }));
  const run = () => spawnSync(process.execPath, [path.join(root, 'scripts', 'check.js'), '--no-tests'], { encoding: 'utf8', cwd: root }).stdout;
  assert.match(run(), /^ {2}ok {3}hook closure {2}\d+ files, the hook's code is the one released as 0\.3\.0$/m);
  fs.appendFileSync(path.join(root, 'src', 'core', 'b.js'), '// changed\n');
  const stale = run();
  assert.match(stale, /^ FAIL  hook closure/m);
  assert.match(stale, /changed since 0\.3\.0 was released, and the version is still 0\.3\.0/);
  for (const f of ['package.json', '.claude-plugin/plugin.json']) fs.writeFileSync(path.join(root, f), fs.readFileSync(path.join(root, f), 'utf8').replace('0.3.0', '0.3.1'));
  assert.match(run(), /^ {2}ok {3}hook closure {2}\d+ files, the hook's code changed since 0\.3\.0; 0\.3\.1 is not recorded yet: record it in the release commit \(node scripts\/hook-closure\.js --record\)$/m);
});
