#!/usr/bin/env node
// The code a hook runs, and whether it changed under a released version. A marketplace install takes a new copy of
// the plugin only when `version` in .claude-plugin/plugin.json changes (GROUND-TRUTH §3, 플러그인 갱신), so hook code
// changed under the version people already have never reaches them. The closure is bin/centaur.js (the entry
// hooks.json calls) and what it imports statically before it loads a hook, the hooks — src/hooks/hook.js, and the wake
// waiter src/hooks/waiter.js (D93) — and every module they import or load by a quoted relative specifier, a package.json
// in their folders, and hooks/hooks.json. A module of
// the closure that loads another any other way, or that is not an ES module (closureGaps), fails the check, since a
// change to what it loads would go unseen. RECORD holds the version
// and hash of the last release; `npm run check` fails when the hash differs while the version is still that one.
// Usage: node scripts/hook-closure.js            say whether the closure matches the record
//        node scripts/hook-closure.js --record   write the record for the version in plugin.json (at a release); it
//                                                will not write other code under the version the record holds
//        ... --record --force                    write it all the same (that version was never released)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isBuiltin } from 'node:module';
import { jsPieces } from './string-use.js';

export const RECORD = 'scripts/hook-closure.json';
const ENTRY = 'bin/centaur.js';
/** The modules hooks.json runs through the entry: the hook, and the wake waiter on Stop (D93, D62). */
const HOOKS = ['src/hooks/hook.js', 'src/hooks/waiter.js'];
const MANIFEST = 'hooks/hooks.json';
// The loaders an ES module can reach by name, said as a string or a template: a property key
// (`process['getBuiltinModule']`, `Reflect.get(process, 'getBuiltinModule')`).
const LOADER_NAMES = new Set(['createRequire', 'getBuiltinModule']);
/** A string's text with its escapes read (`\x4d`, `\u004d`, `\u{4d}`, `\'`, a line continued with `\`). */
const unescape = (text) => text.replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|([^]))/g, (all, x, braced, u, c) => (x ?? u ? String.fromCharCode(parseInt(x ?? u, 16)) : braced ? String.fromCodePoint(parseInt(braced, 16)) : ['\n', '\r', '\u2028', '\u2029'].includes(c) ? '' : c));

const posix = (p) => p.split(path.sep).join('/');
/** One of Node's own modules, by a name Node knows (`node:fs`, `fs`, `node:test`). */
const builtin = (spec) => isBuiltin(spec);
const text = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n?/g, '\n');
// Only a regular file (a link to one too) is read: a specifier that names a folder, as a comment may ('../store/'), is not
// a module, and reading it would throw.
const isFile = (root, rel) => { try { return fs.statSync(path.join(root, rel)).isFile(); } catch { return false; } };

/**
 * A module read as the closure reads it: `code` is its text with comments, the text of strings and templates, and
 * regular expressions blanked, every offset in its place (a string keeps its quotes, a template its substitutions);
 * `loads` are the places it loads another module by a specifier: a static import or re-export (`from '…'`, `import '…'`),
 * and `import(` with the specifier it is given (null when that is not one quoted string). Inside what jsPieces reads as a
 * regular expression, which may be a division (`{} / import('x') / 1`), an `import(` with a quoted argument counts too.
 * @param {string} src
 * @returns {{code:string, strings:{at:number, text:string, spans:[number, number][]}[], loads:{at:number, spec:string|null, dynamic:boolean}[]}}
 */
function readModule(src) {
  const { comments, strings, regexes } = jsPieces(src);
  const out = src.split('');
  const blank = (from, to) => { for (let j = from; j < to; j++) if (out[j] !== '\n') out[j] = ' '; };
  for (const [from, to] of comments) blank(from, to);
  for (const p of strings) for (const [from, to] of p.spans) blank(from, to);
  for (const [from, to] of regexes) blank(from, to);
  const code = out.join('');
  /** The quoted literal whose opening quote is at `at` in `src`. */
  const literal = (at) => src.slice(at + 1, src.indexOf(src[at], at + 1));
  const loads = [];
  for (const m of code.matchAll(/(?<![\w$.])(?:from|import)\s*['"]/g)) loads.push({ at: m.index, spec: literal(m.index + m[0].length - 1), dynamic: false });
  for (const m of code.matchAll(/(?<![\w$.])import\s*\(/g)) {
    const open = /^\s*['"]/.exec(code.slice(m.index + m[0].length));
    const quote = open ? m.index + m[0].length + open[0].length - 1 : -1;
    const close = open ? src.indexOf(src[quote], quote + 1) : -1;
    const one = close > quote && /^\s*[,)]/.test(code.slice(close + 1));
    loads.push({ at: m.index, spec: one ? src.slice(quote + 1, close) : null, dynamic: true });
  }
  // From where such a stretch starts to its line's end: a division read as one ends at a slash inside the specifier.
  for (const [from] of regexes) {
    const end = src.indexOf('\n', from);
    for (const m of src.slice(from, end === -1 ? src.length : end).matchAll(/(?<![\w$.])import\s*\(\s*(['"])([^'"\n]*)\1/g)) {
      if (!loads.some((l) => l.at === from + m.index)) loads.push({ at: from + m.index, spec: m[2], dynamic: true });
    }
  }
  return { code, strings, loads };
}

/**
 * The files of the hook's closure under `root`, by repository path, with their text (line endings read as LF).
 * @param {string} root
 * @returns {{path:string, text:string}[]} sorted by path
 */
export function hookClosure(root) {
  const seen = new Map();
  const add = (rel) => { if (!seen.has(rel) && isFile(root, rel)) seen.set(rel, text(root, rel)); };
  add(ENTRY);
  add(MANIFEST);
  const todo = [...HOOKS];
  /** Where a quoted relative specifier of `rel` leads, or null (not relative, or out of the checkout). */
  const target = (rel, spec) => {
    if (!/^\.{1,2}\//.test(spec ?? '')) return null;
    const next = posix(path.normalize(path.join(path.dirname(rel), spec)));
    return next.startsWith('..') ? null : next;
  };
  // What the entry imports statically runs before it loads a hook, with every hook; what it loads dynamically is the rest
  // of the command line — the hooks among it are roots above.
  if (seen.has(ENTRY)) for (const l of readModule(seen.get(ENTRY)).loads) if (!l.dynamic) { const next = target(ENTRY, l.spec); if (next) todo.push(next); }
  while (todo.length) {
    const rel = todo.pop();
    if (seen.has(rel) && !HOOKS.includes(rel)) continue;
    if (!isFile(root, rel)) continue;
    add(rel);
    // A file of another kind (JSON, CommonJS) is hashed; only an ES module is read for what it loads.
    if (!/\.m?js$/.test(rel)) continue;
    for (const l of readModule(seen.get(rel)).loads) {
      const next = target(rel, l.spec);
      if (next && !seen.has(next)) todo.push(next);
    }
  }
  // A package.json between a module and the root ("type") decides whether Node runs a .js module as CommonJS: it joins
  // the closure, and closureGaps reports it.
  for (const rel of [...seen.keys()]) {
    for (let dir = path.posix.dirname(rel); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) add(`${dir}/package.json`);
  }
  return [...seen].map(([p, t]) => ({ path: p, text: t })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * What a module loads before any of its code runs: it and every module it, and they, import or re-export statically by a
 * quoted relative specifier, read as hookClosure reads them (readModule) — never what they load with import(). The hook's
 * fast path is pinned by this (D_NEW_lean): what every event pays for.
 * @param {string} root @param {string} entry a repository path ('src/hooks/hook.js')
 * @returns {string[]} repository paths, sorted
 */
export function staticImports(root, entry) {
  const seen = new Set();
  const todo = [entry];
  while (todo.length) {
    const rel = todo.pop();
    if (seen.has(rel) || !isFile(root, rel)) continue;
    seen.add(rel);
    if (!/\.m?js$/.test(rel)) continue;
    for (const l of readModule(text(root, rel)).loads) {
      if (l.dynamic || !/^\.{1,2}\//.test(l.spec ?? '')) continue;
      const next = posix(path.normalize(path.join(path.dirname(rel), l.spec)));
      if (!next.startsWith('..')) todo.push(next);
    }
  }
  return [...seen].sort();
}

/** One SHA-256 over the paths and texts of a closure, in order. */
export function closureHash(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(`${f.path}\0${f.text}\0`);
  return h.digest('hex');
}

/**
 * Where the closure holds what its hash cannot follow, so that a change there would not change the hash. The closure
 * takes ES modules only (.js, .mjs: what the hook is written in) and JSON, which is data: a CommonJS or TypeScript
 * module, or a package.json in the closure's folders (its "type" decides how Node runs a .js module), fails as such,
 * since the ways those load are many and reading them all is not worth what the hook gains. A module is read as
 * readModule reads it, the same reading hookClosure follows. The entry is read so too, but for its dynamic imports, which
 * are the rest of the command line; a dynamic import placed in it before the hook's runs with every hook unseen. What is
 * reported:
 * - `import(` of anything but one quoted string, and a specifier that is neither one of Node's own modules nor a quoted
 *   relative path to a file of the closure: a `#` specifier (package.json "imports"), a package name, an absolute path,
 *   a `file:` URL, a relative path with `?`, `#` or `%` (Node reads `'./x.js?v=1'` as ./x.js; the closure would look
 *   for a file of that very name), a path out of the checkout, one the closure did not follow (a comment before it);
 * - `node:module`, which holds every other loader, and `getBuiltinModule` other than for one of Node's own modules;
 * - `createRequire`, `require(`, a string or template naming `createRequire` or `getBuiltinModule` (its escapes read), and
 *   a name written with an escape.
 * Not seen: a load built at run time from parts these do not name (a key joined from pieces, eval, new Function, vm, a
 * Worker, a child process, a native addon), and the load words inside what jsPieces reads as a regular expression but
 * an `import(` with a quoted argument.
 * @param {{path:string, text:string}[]} files hookClosure()
 * @returns {{path:string, line:number, what:string}[]} in the order of the files, then of the text
 */
export function closureGaps(files) {
  const gaps = [];
  const have = new Set(files.map((f) => f.path));
  for (const { path: rel, text: src } of files) {
    if (rel === MANIFEST) continue;
    if (/\.json$/.test(rel) && !/(?:^|\/)package\.json$/.test(rel)) continue;   // data: it loads nothing
    if (!/\.m?js$/.test(rel)) {
      gaps.push({ path: rel, line: 1, what: /(?:^|\/)package\.json$/.test(rel) ? 'a package.json in the closure\'s folders, whose "type" decides how Node runs its modules' : 'a module that is not an ES module (.js, .mjs): the closure takes ES modules only' });
      continue;
    }
    const { code, strings, loads } = readModule(src);
    const found = [];
    const moduleOfLoaders = (spec) => /^(?:node:)?module$/.test(spec);
    /** The one literal a call that starts at `at` (its `(`) is given, or null when its argument is anything else. */
    const callArg = (at) => {
      const open = /^\s*\(\s*['"]/.exec(code.slice(at));
      if (!open) return null;
      const quote = at + open[0].length - 1;
      const close = src.indexOf(src[quote], quote + 1);
      return close > quote && /^\s*[,)]/.test(code.slice(close + 1)) ? src.slice(quote + 1, close) : null;
    };
    /** What is wrong with a specifier, or null. */
    const judge = (spec) => {
      if (builtin(spec)) return moduleOfLoaders(spec) ? `'${spec}', whose loaders the closure cannot follow` : null;
      if (spec.startsWith('#')) return `'${spec}', a '#' specifier`;
      if (!/^\.{1,2}\//.test(spec)) return `'${spec}', which is not a relative path`;
      if (/[?#%]/.test(spec)) return `'${spec}', which Node reads as another file than the closure does`;
      return have.has(posix(path.normalize(path.join(path.dirname(rel), spec)))) ? null : `'${spec}', which the closure did not follow`;
    };
    for (const l of loads) {
      if (l.dynamic && rel === ENTRY) continue;   // the command line's
      const what = l.spec === null ? 'import( of something other than one quoted string' : judge(l.spec);
      if (what) found.push([l.at, what]);
    }
    for (const m of code.matchAll(/(?<![\w$])getBuiltinModule\b/g)) {
      const spec = callArg(m.index + m[0].length);
      if (spec === null || !builtin(spec) || moduleOfLoaders(spec)) found.push([m.index, 'getBuiltinModule of node:module, or of something other than one quoted name']);
    }
    for (const m of code.matchAll(/(?<![\w$])createRequire\b/g)) found.push([m.index, 'createRequire']);
    for (const m of code.matchAll(/(?<![\w$.])require\s*\(/g)) found.push([m.index, 'require(']);
    for (const p of strings) if (LOADER_NAMES.has(unescape(p.text))) found.push([p.at, `'${p.text}', a loader named by a string`]);
    for (const m of code.matchAll(/\\/g)) found.push([m.index, 'a name written with an escape']);
    // One load is one gap: `import('../core/' + 'x.js')` is joined strings, not also a folder.
    const at = new Map();
    for (const [i, what] of found) if (!at.has(i)) at.set(i, what);
    for (const [i, what] of [...at].sort((a, b) => a[0] - b[0])) gaps.push({ path: rel, line: src.slice(0, i).split('\n').length, what });
  }
  return gaps;
}

/**
 * Whether the closure may stand under this version. A load the closure cannot follow (closureGaps): no, whatever the
 * record says. Same hash as the release: yes. Other hash: only when the version is no longer the release's (a
 * marketplace install will take the new copy). A version the record does not hold yet passes too — a branch may change
 * the hook after raising it (D62) — and is said to be still unrecorded: its record is written in the commit that
 * releases it, and until then this check guards nothing for it.
 * @param {{record:{version?:unknown, sha256?:unknown}|null, version:string, sha256:string, gaps?:{path:string, line:number, what:string}[]}} o
 * @returns {{ok:boolean, why:string}}
 */
export function closureVerdict({ record, version, sha256, gaps = [] }) {
  if (gaps.length) {
    return { ok: false, why: `the closure cannot follow ${gaps.map((g) => `${g.path}:${g.line} (${g.what})`).join(', ')}: a change to what that loads would go unseen. Load a module of the hook by a quoted relative specifier (import … from './x.js', or import('./x.js'))` };
  }
  if (!record || typeof record.version !== 'string' || typeof record.sha256 !== 'string') {
    return { ok: false, why: `${RECORD} is missing or has no version and sha256: at a release, run node scripts/hook-closure.js --record` };
  }
  const code = record.sha256 === sha256 ? `the hook's code is the one released as ${record.version}` : `the hook's code changed since ${record.version}`;
  if (record.version !== version) return { ok: true, why: `${code}; ${version} is not recorded yet: record it in the release commit (node scripts/hook-closure.js --record)` };
  if (record.sha256 === sha256) return { ok: true, why: code };
  return { ok: false, why: `the hook's code changed since ${record.version} was released, and the version is still ${version}: an installed plugin would never take it. Raise "version" in .claude-plugin/plugin.json and package.json` };
}

// Run as a script, by whatever path: one through a link to the checkout names this file too (Node loads the real path),
// and so does the path without its extension, which Node completes (`node scripts/hook-closure --record`) even when a
// folder has that name.
const realFile = (p) => { try { return fs.statSync(p).isFile() ? fs.realpathSync(p) : null; } catch { return null; } };
const ran = process.argv[1] && (realFile(process.argv[1]) ?? realFile(`${process.argv[1]}.js`));
if (ran && ran === realFile(fileURLToPath(import.meta.url))) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { version } = JSON.parse(text(root, '.claude-plugin/plugin.json'));
  const files = hookClosure(root);
  const sha256 = closureHash(files);
  let record = null;
  try { record = JSON.parse(text(root, RECORD)); } catch { /* reported as missing */ }
  if (process.argv.includes('--record')) {
    // A released version's record is what was released: other code under it is the misuse the check is there to stop.
    if (record?.version === version && record.sha256 !== sha256 && !process.argv.includes('--force')) {
      console.error(`not recorded: ${RECORD} holds ${version} for other code — the hook's code changed since ${version} was released, and an installed plugin would never take it. Raise "version" in .claude-plugin/plugin.json and package.json, then record. If ${version} was never released, run again with --force`);
      process.exitCode = 1;
    } else {
      fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify({ version, sha256 }, null, 2)}\n`);
      console.log(`recorded ${version} ${sha256} (${files.length} files)`);
    }
  } else {
    const v = closureVerdict({ record, version, sha256, gaps: closureGaps(files) });
    console.log(`${v.ok ? 'ok' : 'FAIL'}: ${v.why} (${files.length} files)`);
    process.exitCode = v.ok ? 0 : 1;
  }
}
