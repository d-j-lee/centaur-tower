// The project's own rules (CLAUDE.md) that a reader of the code alone can hold it to, for scripts/check.js:
//   rule 1: no runtime dependency in package.json, and every module that bin, src, web/js and web/cast load is one of Node's
//           (`node:`) or a relative path;
//   rule 3: src/core loads nothing but itself, reads no clock, sets no timer, asks no network and touches no process;
//   rule 8: web/js and web/cast put no text in as HTML.
// Comments and strings do not count (string-use.js jsPieces), but two strings of the page are code: the markup of an html``
// template, and a string that is one of the forbidden names as a whole (`el['innerHTML']`). A name a file binds itself (a
// parameter `process`, a class field `fetch;`, `export { a as fetch }`) is taken for the global, and let through by name; a
// name of rule 8 counts as an object's key too, which is how a template takes it (`{ srcdoc: text }`).
// Not seen: a global or a sink not listed below (`new EventSource`, `Document.parseHTMLUnsafe`), one reached through another
// object (`window.fetch`, `module.require`, `frame.contentDocument.write`), a name taken apart (`const { now } = Date`,
// `const { fetch: get } = globalThis`), asked for by a key (`Date['now']`), `Date` handed on as a value (`(clock = Date) =>
// clock.now()`: a check of what a value is hands it on too), in brackets (`new (Date)()`), called through (`Date.call(null)`) or
// given a spread that is empty (`new Date(...[])`), built at run time, or written in an HTML file or in a script that a string
// holds.
import fs from 'node:fs';
import path from 'node:path';
import { readModule } from './hook-closure.js';

/**
 * What the code has today by design, by file and by what it is there, with the reason. One its file no longer needs is reported,
 * so that the list says only what is let through.
 */
export const BY_DESIGN = [
  ['src/server/http.js', 'import(…)', 'loadRoutes: the route modules of src/server/routes, by their file names'],
  ['src/cli/tower.js', 'import(…)', 'glanceFaces: the character kit of the page\'s own folder (web/cast)'],
  ['src/cli/doctor.js', 'import(…)', 'hookModulesCheck: the hooks\' modules of the installed plugin copy, by their paths'],
  ['src/core/digest.js', "import '../../web/js/strings/assist.js'", 'the names of the kinds of answer, which the digest\'s title and the screen say the same: two tables of words'],
  ['src/core/outcome.js', 'process', 'a parameter of that name: what is known of the session\'s process, given by the caller'],
];

/**
 * Where a name starts and ends: `process$` and `process값` are other names, and one after a dot is a property of what stands
 * before it, on the line before too (a comment is blank here), but not after a spread's three. A name is asked for first, so
 * that a long comment is not read back from each of its letters.
 */
const START = String.raw`(?<![\p{ID_Continue}$#])(?=\p{ID_Start})(?<!(?<!\.\.)\.\s*)`;
const END = String.raw`(?![\p{ID_Continue}$])`;
const DOT = String.raw`\s*\??\.\s*`;
const OF_GLOBAL = `(?:globalThis${DOT})?`;
/** A global by its name, called or as a value, or as globalThis's: not a property of another object (`row.process`). */
const global = (rest) => new RegExp(`${START}${OF_GLOBAL}(?:${rest})`, 'gu');
const CALL = String.raw`\s*(?:\?\.\s*)?\(`;
const REQUIRE = new RegExp(String.raw`${START}require${CALL}\s*(?:(['"])( *)\1\s*\))?`, 'gu');
/** Date asked for the time now: called without `new` whatever it is given, or made of nothing. A call's match ends at the name, as `defines` wants it. */
const DATE_NOW = [String.raw`Date(?=${CALL}\s*\))`, String.raw`(?<!${START}new\s+${OF_GLOBAL})Date(?=${CALL})`, String.raw`new\s+${OF_GLOBAL}Date${END}(?!\s*[(.[])`].join('|');
const CORE = [
  ['Date.now', global(`Date${DOT}now${END}`)],
  ['performance.now', global(`performance${DOT}now${END}`)],
  ['new Date()', global(DATE_NOW)],
  ...['setTimeout', 'setInterval', 'setImmediate', 'fetch', 'WebSocket', 'process'].map((name) => [name, global(`${name}${END}`)]),
];
/**
 * Whether the name at `from`–`to` is given there to something of the file's own, and no global is read: an object's key (not
 * the middle of `a ? fetch : b`), a field, or a function or method defined under it.
 */
function defines(code, from, to) {
  const after = code.slice(to);
  if (/^\s*:/.test(after)) return /[{,]$/.test(code.slice(0, from).trimEnd());
  if (/^\s*=(?![=>])/.test(after)) return true;
  if (!/^\s*\(/.test(after)) return false;
  let depth = 0;
  for (let i = code.indexOf('(', to); i < code.length; i += 1) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')' && (depth -= 1) === 0) return /^\s*\{/.test(code.slice(i + 1));
  }
  return false;
}

const AS_HTML = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dangerouslySetInnerHTML', 'setHTMLUnsafe', 'createContextualFragment', 'DOMParser', 'srcdoc'];
/** The name of AS_HTML a word is; an attribute is set by its name in any case (`srcDoc=`). */
const sinkOf = (word) => AS_HTML.find((name) => name === word || (name === 'srcdoc' && word.toLowerCase() === name));

const NO_DEPENDENCY = 'nothing is installed to run the tower (CLAUDE.md rule 1)';
const NO_PACKAGE = 'only Node\'s own modules (node:) and files of this repository are loaded (CLAUDE.md rule 1)';
const PURE_CORE = 'src/core does no input or output and has no clock: the caller gives it what it needs (CLAUDE.md rule 3)';
const NO_HTML = 'text is never put into the page as HTML (CLAUDE.md rule 8)';

/** What one module does against the rules: where, what, and why it may not. */
function breaksOf(file, src) {
  const { code, strings, loads } = readModule(src);
  const core = file.startsWith('src/core/');
  const out = [];
  const asked = loads.map(({ at, spec }) => ({ at, spec, by: 'import' }));
  // A string's text is blanked in `code`, letter for letter: the quotes say where it stands in `src`.
  for (const m of code.matchAll(REQUIRE)) {
    if (defines(code, m.index, m.index + 'require'.length)) continue;
    const from = m.index + m[0].indexOf(m[1] ?? '') + 1;
    asked.push({ at: m.index, spec: m[1] ? src.slice(from, from + m[2].length) : null, by: 'require' });
  }
  for (const { at, spec, by } of asked) {
    if (spec === null) out.push({ at, what: `${by}(…)`, why: NO_PACKAGE });
    else if (!/^(?:node:|\.{1,2}\/)/.test(spec)) out.push({ at, what: `${by} '${spec}'`, why: NO_PACKAGE });
    else if (core && (spec.startsWith('node:') || !path.posix.join(path.posix.dirname(file), spec).startsWith('src/core/'))) out.push({ at, what: `${by} '${spec}'`, why: PURE_CORE });
  }
  for (const m of code.matchAll(/(?<![\w$])createRequire\b/g)) out.push({ at: m.index, what: 'createRequire', why: NO_PACKAGE });
  if (core) for (const [what, re] of CORE) for (const m of code.matchAll(re)) if (!defines(code, m.index, m.index + m[0].length)) out.push({ at: m.index, what, why: PURE_CORE });
  if (/^web\/(?:js|cast)\//.test(file)) {
    const drawn = code.split('');
    for (const { at, spans } of strings) if (/(?<![\w$.])html\s*$/.test(code.slice(0, at))) for (const [from, to] of spans) for (let i = from; i < to; i += 1) drawn[i] = src[i];
    for (const m of drawn.join('').matchAll(/(?<![\w$])\w+/g)) if (sinkOf(m[0])) out.push({ at: m.index, what: sinkOf(m[0]), why: NO_HTML });
    for (const s of strings) if (sinkOf(s.text)) out.push({ at: s.at, what: sinkOf(s.text), why: NO_HTML });
    for (const m of code.matchAll(/(?<![\w$])document\s*\??\.\s*write(?:ln)?\b/g)) out.push({ at: m.index, what: 'document.write', why: NO_HTML });
  }
  // Said once a line, however often the line names it.
  return out.sort((a, b) => a.at - b.at).map(({ at, what, why }) => ({ file, line: src.slice(0, at).split('\n').length, what, why }))
    .filter((b, i, all) => all.findIndex((x) => x.line === b.line && x.what === b.what) === i);
}

const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p) : /\.[cm]?js$/.test(p) ? [p] : [];
}) : []);

/**
 * Where the repository at `root` breaks the rules above.
 * @param {string} root the checkout
 * @param {{byDesign?: [string, string, string][]}} [o] what is let through: [file, what, reason]
 * @returns {{breaks: {file: string, line: number, what: string, why: string}[], idle: string[], files: number}} idle: what
 *   `byDesign` lets through that its file does not have · files: how many modules were read
 */
export function projectRules(root, { byDesign = BY_DESIGN } = {}) {
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* reported by the manifests step */ }
  const all = Object.keys(pkg).filter((key) => /dependencies$/i.test(key) && key !== 'devDependencies').map((what) => ({ file: 'package.json', line: 1, what, why: NO_DEPENDENCY }));
  const files = ['bin', 'src', 'web/js', 'web/cast'].flatMap((d) => walk(path.join(root, d)));
  for (const f of files) all.push(...breaksOf(path.relative(root, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
  const lets = ([file, what]) => (b) => b.file === file && b.what === what;
  return {
    breaks: all.filter((b) => !byDesign.some((d) => lets(d)(b))),
    idle: byDesign.filter((d) => fs.existsSync(path.join(root, d[0])) && !all.some(lets(d))).map(([file, what]) => `${file}: ${what}`),
    files: files.length,
  };
}
