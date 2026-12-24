// The project's own rules (CLAUDE.md) that a reader of the code alone can hold it to, for scripts/check.js:
//   rule 1: no runtime dependency in package.json, and every module that bin, src and web/js load is one of Node's (`node:`)
//           or a relative path;
//   rule 3: src/core loads nothing but itself, reads no clock, sets no timer, asks no network and touches no process;
//   rule 8: web/js puts no text in as HTML.
// Comments and strings do not count (string-use.js jsPieces), but two strings of the page are code: the markup of an html``
// template, and a string that is one of the forbidden names as a whole (`el['innerHTML']`).
// Not seen: a name taken apart (`const { now } = Date`, `const { env } = process`), asked for by a key (`Date['now']`) or
// built at run time.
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

/** A global by its name: not a property of another object (`row.process`), but after a spread, or as globalThis's. */
const global = (rest) => new RegExp(String.raw`(?<![\w$])(?<!(?<!\.\.)\.)(?:globalThis\s*\.\s*)?${rest}`, 'g');
const CORE = [
  ['Date.now', global(String.raw`Date\s*\.\s*now\b`)],
  ['performance.now', global(String.raw`performance\s*\.\s*now\b`)],
  ['new Date()', global(String.raw`(?:Date\s*\(\s*\)|new\s+Date\b(?!\s*[(.[\w$]))`)],
  ...['setTimeout', 'setInterval', 'setImmediate'].map((name) => [name, global(String.raw`${name}\b`)]),
  ['fetch', global(String.raw`fetch\s*\(`)],
  ['process', global(String.raw`process\s*(?:\?\.|\.|\[)`)],
];
const AS_HTML = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dangerouslySetInnerHTML'];

const NO_DEPENDENCY = 'nothing is installed to run the tower (CLAUDE.md rule 1)';
const NO_PACKAGE = 'only Node\'s own modules (node:) and files of this repository are loaded (CLAUDE.md rule 1)';
const PURE_CORE = 'src/core does no input or output and has no clock: the caller gives it what it needs (CLAUDE.md rule 3)';
const NO_HTML = 'text is never put into the page as HTML (CLAUDE.md rule 8)';

/** What one module does against the rules: where, what, and why it may not. */
function breaksOf(file, src) {
  const { code, strings, loads } = readModule(src);
  const core = file.startsWith('src/core/');
  const out = [];
  for (const { at, spec } of loads) {
    if (spec === null) out.push({ at, what: 'import(…)', why: NO_PACKAGE });
    else if (!/^(?:node:|\.{1,2}\/)/.test(spec)) out.push({ at, what: `import '${spec}'`, why: NO_PACKAGE });
    else if (core && (spec.startsWith('node:') || !path.posix.join(path.posix.dirname(file), spec).startsWith('src/core/'))) out.push({ at, what: `import '${spec}'`, why: PURE_CORE });
  }
  if (core) for (const [what, re] of CORE) for (const m of code.matchAll(re)) out.push({ at: m.index, what, why: PURE_CORE });
  if (file.startsWith('web/js/')) {
    const drawn = code.split('');
    for (const { at, spans } of strings) if (/(?<![\w$.])html\s*$/.test(code.slice(0, at))) for (const [from, to] of spans) for (let i = from; i < to; i += 1) drawn[i] = src[i];
    for (const m of drawn.join('').matchAll(/(?<![\w$])\w+/g)) if (AS_HTML.includes(m[0])) out.push({ at: m.index, what: m[0], why: NO_HTML });
    for (const s of strings) if (AS_HTML.includes(s.text)) out.push({ at: s.at, what: s.text, why: NO_HTML });
  }
  return out.sort((a, b) => a.at - b.at).map(({ at, what, why }) => ({ file, line: src.slice(0, at).split('\n').length, what, why }));
}

const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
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
  const files = ['bin', 'src', 'web/js'].flatMap((d) => walk(path.join(root, d)));
  for (const f of files) all.push(...breaksOf(path.relative(root, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
  const lets = ([file, what]) => (b) => b.file === file && b.what === what;
  return {
    breaks: all.filter((b) => !byDesign.some((d) => lets(d)(b))),
    idle: byDesign.filter((d) => fs.existsSync(path.join(root, d[0])) && !all.some(lets(d))).map(([file, what]) => `${file}: ${what}`),
    files: files.length,
  };
}
