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
import { jsPieces } from './string-use.js';

export const RECORD = 'scripts/hook-closure.json';
const ENTRY = 'bin/centaur.js';
const HOOK = 'src/hooks/hook.js';
const MANIFEST = 'hooks/hooks.json';
// `from './x.js'`, `import './x.js'`, `import('./x.js')`: a relative specifier in quotes. A match in a comment or a
// string only widens the closure, which can make the check stricter, never looser.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/g;

const posix = (p) => p.split(path.sep).join('/');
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
 * would not change the hash: `import(` of anything but a quoted string (a template, a URL, a name, a comment before the
 * string, strings joined), `require(`, `createRequire` however it is reached (`nm.createRequire`,
 * `process.getBuiltinModule('node:module').createRequire`), a `#` specifier (package.json "imports"), and a quoted
 * relative specifier that names no file of the closure: Node reads `'./x.js?v=1'`, `'./x.js#h'` and `'./e%78.js'` as
 * ./x.js, which the closure, looking for a file of that very name, never reads, and a path out of the checkout is not
 * the checkout's. A CommonJS module (.cjs) is read like an ES module, so its `require(` is reported. Comments and the
 * text of quoted strings are not read as code; a template's text is, so a load word written in one is reported too. The
 * entry is left out: what it loads past the hook is the rest of the command line, outside the closure by design.
 * @param {{path:string, text:string}[]} files hookClosure()
 * @returns {{path:string, line:number, what:string}[]} in the order of the files, then of the text
 */
export function closureGaps(files) {
  const gaps = [];
  const have = new Set(files.map((f) => f.path));
  for (const { path: rel, text: src } of files) {
    if (rel === ENTRY || !/\.[cm]?js$/.test(rel)) continue;
    const { comments, strings } = jsPieces(src);
    const code = src.split('');
    const blank = (from, to) => { for (let j = from; j < to; j++) if (code[j] !== '\n') code[j] = ' '; };
    for (const [from, to] of comments) blank(from, to);
    for (const s of strings) if (src[s.at] === '\'' || src[s.at] === '"') blank(s.at + 1, s.at + 1 + s.text.length);
    const bare = code.join('');   // the code alone, every offset in its place; a quoted string keeps its quotes
    const found = [];
    for (const m of bare.matchAll(/(?<![\w$.])import\s*\(/g)) {
      const after = m.index + m[0].length;
      const quote = /^\s*['"]/.exec(src.slice(after, after + 200));   // the string first, nothing (no comment) before it
      if (!quote || !/^\s*(['"])[^'"\n]*\1\s*[,)]/.test(bare.slice(after))) found.push([m.index, 'import( of something other than a quoted string']);
      else if (src[after + quote[0].length] === '#') found.push([m.index, 'import( of a \'#\' specifier']);
    }
    for (const m of bare.matchAll(/(?<![\w$.])(?:from|import)\s*['"]/g)) if (src[m.index + m[0].length] === '#') found.push([m.index, 'a \'#\' specifier']);
    for (const m of bare.matchAll(/(?<![\w$.])(?:from\s*|import\s*\(?\s*)(['"])/g)) {
      const at = m.index + m[0].length;
      const spec = src.slice(at, src.indexOf(m[1], at));
      if (!/^\.{1,2}\//.test(spec)) continue;
      if (!have.has(posix(path.normalize(path.join(path.dirname(rel), spec))))) found.push([m.index, `'${spec}', which names no file of the closure`]);
    }
    for (const m of bare.matchAll(/(?<![\w$.])require\s*\(/g)) found.push([m.index, 'require(']);
    for (const m of bare.matchAll(/(?<![\w$])createRequire\b/g)) found.push([m.index, 'createRequire']);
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
// and so does the path without its extension, which Node completes (`node scripts/hook-closure --record`).
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const ran = process.argv[1] && (real(process.argv[1]) ?? real(`${process.argv[1]}.js`));
if (ran && ran === real(fileURLToPath(import.meta.url))) {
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
