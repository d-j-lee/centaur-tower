#!/usr/bin/env node
// The code a hook runs, and whether it changed under a released version. A marketplace install takes a new copy of
// the plugin only when `version` in .claude-plugin/plugin.json changes (GROUND-TRUTH §3, 플러그인 갱신), so hook code
// changed under the version people already have never reaches them. The closure is bin/centaur.js (the entry
// hooks.json calls, which imports only Node's modules before it loads the hook), src/hooks/hook.js and every module it
// imports or loads by a quoted relative specifier, and hooks/hooks.json. A module of the closure that loads another any
// other way (closureGaps) fails the check, since a change to what it loads would go unseen. RECORD holds the version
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
const HOOK = 'src/hooks/hook.js';
const MANIFEST = 'hooks/hooks.json';
// `from './x.js'`, `import './x.js'`, `import('./x.js')`: a relative specifier in quotes. A match in a comment or a
// string only widens the closure, which can make the check stricter, never looser.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/g;
// A static import or re-export at the start of a line (`import x from '…'`, `import '…'`, `export … from '…'`): what a
// module loads before it runs, as the entry does before it loads the hook.
const STATIC = /^[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"\n]+)\1|^[ \t]*import\s*(['"])([^'"\n]+)\3/gmd;
// Names of loaders that, said as a string, are a property key (`process['getBuiltinModule']`, `Reflect.get(…, 'require')`).
const LOADER_NAMES = new Set(['require', 'createRequire', 'getBuiltinModule', '_load', '_resolveFilename']);

const posix = (p) => p.split(path.sep).join('/');
/** One of Node's own modules, by a name Node knows (`node:fs`, `fs`, `node:test`). */
const builtin = (spec) => isBuiltin(spec);
const text = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n?/g, '\n');
// Only a regular file (a link to one too) is read: a specifier that names a folder, as a comment may ('../store/'), is not
// a module, and reading it would throw.
const isFile = (root, rel) => { try { return fs.statSync(path.join(root, rel)).isFile(); } catch { return false; } };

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
  const todo = [HOOK];
  // What the entry imports statically runs before it loads the hook, with every hook; what it loads later does not.
  if (seen.has(ENTRY)) {
    for (const m of seen.get(ENTRY).matchAll(STATIC)) {
      const spec = m[2] ?? m[4];
      if (/^\.{1,2}\//.test(spec)) todo.push(posix(path.normalize(path.join(path.dirname(ENTRY), spec))));
    }
  }
  while (todo.length) {
    const rel = todo.pop();
    if (seen.has(rel) && rel !== HOOK) continue;
    if (!isFile(root, rel)) continue;
    add(rel);
    for (const m of seen.get(rel).matchAll(SPECIFIER)) {
      const next = posix(path.normalize(path.join(path.dirname(rel), m[2])));
      if (!next.startsWith('..') && !seen.has(next)) todo.push(next);
    }
  }
  // A package.json between a module and the root ("type") decides whether Node runs a .js module as CommonJS: it joins
  // the closure, and closureGaps reports it.
  for (const rel of [...seen.keys()]) {
    for (let dir = path.posix.dirname(rel); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) add(`${dir}/package.json`);
  }
  return [...seen].map(([p, t]) => ({ path: p, text: t })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** One SHA-256 over the paths and texts of a closure, in order. */
export function closureHash(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(`${f.path}\0${f.text}\0`);
  return h.digest('hex');
}

/**
 * Where a module of the closure loads another in a way SPECIFIER does not follow, so that a change to what it loads
 * would not change the hash. Every module of the closure whose extension Node runs (.js, .mjs, .cjs, and .ts, .mts,
 * .cts, which Node strips of types) is read; of the entry, only what it imports statically, before it loads the hook
 * (what it loads after is the rest of the command line, outside the closure by design). Comments, the text of strings and
 * of templates, and regular expressions are not read as code; a template's substitutions are, and so is a template's
 * text for the load words below (a template can be what import() is given). What is reported:
 * - `import(` of anything but a quoted string (a template, a URL, a name, a comment before the string, strings joined);
 * - a specifier (`from '…'`, `import '…'`, `import('…')`) that is neither one of Node's own modules nor a quoted
 *   relative path to a file of the closure: a `#` specifier (package.json "imports"), a package name, an absolute path,
 *   a `file:` URL, a relative path with `?`, `#` or `%` (Node reads `'./x.js?v=1'` as ./x.js; the closure would look
 *   for a file of that very name), a path out of the checkout, one the closure did not follow (a comment before it). In
 *   a TypeScript module, a type-only `import type`/`export type` is gone before Node runs it and is not read;
 * - `node:module` however it is loaded, and `getBuiltinModule` other than for one of Node's own modules: node:module
 *   holds every other loader (`createRequire`, `Module._load`, `Module.prototype.require`);
 * - `createRequire`; a string that names a loader (`'require'`, `'getBuiltinModule'`, `'createRequire'`, `'_load'`), as a
 *   computed key or `Reflect.get` gives one; a name written with an escape (`\u…`);
 * - in an ES module, `require(`; in a CommonJS module (.cjs, .cts), `require` in any form but a call with one quoted
 *   name of Node's own modules, `require.main`, `require.resolve`, `typeof require` and a key named require, and its
 *   `arguments` and `module.constructor`, which reach the loader;
 * - a package.json in the closure's folders: its "type" decides whether Node runs a .js module as CommonJS.
 * Not seen: a load built at run time from parts these do not name (a key joined from pieces, eval, new Function, vm, a
 * Worker, a child process).
 * @param {{path:string, text:string}[]} files hookClosure()
 * @returns {{path:string, line:number, what:string}[]} in the order of the files, then of the text
 */
export function closureGaps(files) {
  const gaps = [];
  const have = new Set(files.map((f) => f.path));
  const isModule = (rel) => module.test(rel);
  const module = /\.[cm]?[jt]s$/;
  for (const { path: rel, text: src } of files) {
    if (rel !== MANIFEST && /(?:^|\/)package\.json$/.test(rel)) {
      gaps.push({ path: rel, line: 1, what: 'a package.json in the closure\'s folders, whose "type" decides how Node runs its .js modules' });
      continue;
    }
    if (!isModule(rel)) continue;
    const entry = rel === ENTRY;
    const commonjs = /\.c[jt]s$/.test(rel);
    const typescript = /\.[cm]?ts$/.test(rel);
    const { comments, strings, regexes } = jsPieces(src);
    const code = src.split('');
    const blank = (from, to) => { for (let j = from; j < to; j++) if (code[j] !== '\n') code[j] = ' '; };
    const quoted = (p) => src[p.at] === '\'' || src[p.at] === '"';
    for (const [from, to] of comments) blank(from, to);
    for (const [from, to] of regexes) blank(from, to);
    for (const p of strings) if (quoted(p)) for (const [from, to] of p.spans) blank(from, to);
    const bare = code.join('');   // the code alone, every offset in its place; a quoted string keeps its quotes
    for (const p of strings) if (!quoted(p)) for (const [from, to] of p.spans) blank(from, to);
    const plain = code.join('');  // the same, a template's text blanked too: where a specifier can stand
    const found = [];
    /** The quoted literal whose opening quote is at `at` in `src`. */
    const literal = (at) => src.slice(at + 1, src.indexOf(src[at], at + 1));
    /** The one literal a call that starts at `at` (its `(`) is given, or null when its argument is anything else. */
    const callArg = (at) => {
      const open = /^\s*\(\s*['"]/.exec(bare.slice(at));
      if (!open) return null;
      const quote = at + open[0].length - 1;
      const close = src.indexOf(src[quote], quote + 1);
      return close > quote && /^\s*\)/.test(bare.slice(close + 1)) ? src.slice(quote + 1, close) : null;
    };
    const moduleOfLoaders = (spec) => /^(?:node:)?module$/.test(spec);
    /** What is wrong with a specifier, or null. */
    const judge = (spec) => {
      if (builtin(spec)) return moduleOfLoaders(spec) ? `'${spec}', whose loaders the closure cannot follow` : null;
      if (spec.startsWith('#')) return `'${spec}', a '#' specifier`;
      if (!/^\.{1,2}\//.test(spec)) return `'${spec}', which is not a relative path`;
      if (/[?#%]/.test(spec)) return `'${spec}', which Node reads as another file than the closure does`;
      return have.has(posix(path.normalize(path.join(path.dirname(rel), spec)))) ? null : `'${spec}', which the closure did not follow`;
    };
    if (entry) {
      for (const m of plain.matchAll(STATIC)) {
        const quote = (m.indices[1] ?? m.indices[3])[0];
        const what = judge(literal(quote));
        if (what) found.push([quote, what]);
      }
    } else {
      // A type-only import or export (TypeScript) is gone before Node runs the module.
      const typeOnly = new Set();
      if (typescript) for (const m of plain.matchAll(/\b(?:import|export)\s+type\b[^'"`;]*?\bfrom\s*['"]/g)) typeOnly.add(m.index + m[0].length - 1);
      for (const m of bare.matchAll(/(?<![\w$.])import\s*\(/g)) {
        const after = m.index + m[0].length;
        const quote = /^\s*['"]/.exec(src.slice(after, after + 200));   // the string first, nothing (no comment) before it
        if (!quote || !/^\s*(['"])[^'"\n]*\1\s*[,)]/.test(bare.slice(after))) found.push([m.index, 'import( of something other than a quoted string']);
      }
      for (const m of plain.matchAll(/(?<![\w$.])(?:from\s*|import\s*\(?\s*)['"]/g)) {
        const quote = m.index + m[0].length - 1;
        if (typeOnly.has(quote)) continue;
        const what = judge(literal(quote));
        if (what) found.push([m.index, what]);
      }
      for (const m of bare.matchAll(/(?<![\w$])getBuiltinModule\b/g)) {
        const spec = callArg(m.index + m[0].length);
        if (spec === null || !builtin(spec) || moduleOfLoaders(spec)) found.push([m.index, 'getBuiltinModule of node:module, or of something other than one quoted name']);
      }
      for (const m of bare.matchAll(/(?<![\w$])createRequire\b/g)) found.push([m.index, 'createRequire']);
      for (const p of strings) if (quoted(p) && LOADER_NAMES.has(p.text)) found.push([p.at, `'${p.text}', a loader named by a string`]);
      for (const m of plain.matchAll(/\\/g)) found.push([m.index, 'a name written with an escape']);
      if (!commonjs) for (const m of bare.matchAll(/(?<![\w$.])require\s*\(/g)) found.push([m.index, 'require(']);
      else {
        for (const m of bare.matchAll(/(?<![\w$])require\b/g)) {
          const before = bare.slice(0, m.index);
          const after = bare.slice(m.index + m[0].length);
          if (/\.\s*$/.test(before)) { found.push([m.index, 'require reached as a property']); continue; }
          if (/^\s*\.\s*(?:main|resolve)\b/.test(after) || /\btypeof\s+$/.test(before) || (/[{,]\s*$/.test(before) && /^\s*:/.test(after))) continue;
          const spec = callArg(m.index + m[0].length);
          if (spec === null) found.push([m.index, 'require other than a call with one quoted name of Node\'s own modules']);
          else if (!builtin(spec) || moduleOfLoaders(spec)) found.push([m.index, `require of '${spec}'`]);
        }
        for (const m of bare.matchAll(/(?<![\w$.])arguments\b/g)) found.push([m.index, 'arguments, which in a CommonJS module holds require']);
        for (const m of bare.matchAll(/(?<![\w$.])module\s*\.\s*constructor\b/g)) found.push([m.index, 'module.constructor, the loader']);
      }
    }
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
