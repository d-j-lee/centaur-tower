#!/usr/bin/env node
// One command that says whether the workspace is healthy: syntax, manifests, and the consistency
// checks that keep code, interface strings, stylesheets and documents from drifting apart — then the unit tests.
// Usage: node scripts/check.js [--no-tests]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { anchorsOf, unknownCommands, versionPins } from './anchors.js';
import { DYNAMIC_PREFIXES, keysOf, stringUse, tablesIn } from './string-use.js';
import { CLASS_PREFIXES, cssUse } from './css-use.js';
import { RECORD, closureGaps, closureHash, closureVerdict, hookClosure } from './hook-closure.js';
import { BY_DESIGN, projectRules } from './project-rules.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(root, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir, keep) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  if (d.name === 'node_modules' || d.name === '.git' || d.name === 'worktrees') return [];   // .claude/worktrees: other checkouts of this repository
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p, keep) : keep(p) ? [p] : [];
}) : []);

const failures = [];
// The keys web/js/i18n.js actually serves, spreads included (empty when the module does not load: the syntax step says why).
let i18nKeys = [];
try { i18nKeys = (await import(new URL('../web/js/i18n.js', import.meta.url).href)).langKeys().ko; } catch { /* reported by the syntax step */ }
function step(name, run) {
  const before = failures.length;
  const note = run() ?? '';
  const failed = failures.length - before;
  console.log(`${failed ? ' FAIL ' : '  ok  '} ${name}${note ? `  ${note}` : ''}`);
}
const fail = (message) => failures.push(message);

step('syntax', () => {
  const files = ['bin', 'src', 'web/js', 'scripts', 'test'].flatMap((d) => walk(path.join(root, d), (p) => p.endsWith('.js')));
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) fail(`${rel(f)}: ${r.stderr.trim().split('\n').slice(0, 3).join(' ')}`);
  }
  return `${files.length} files`;
});

step('manifests', () => {
  const json = (p) => { try { return JSON.parse(read(p)); } catch (e) { fail(`${p}: ${e.message}`); return null; } };
  const pkg = json('package.json');
  const plugin = json('.claude-plugin/plugin.json');
  const market = json('.claude-plugin/marketplace.json');
  const hooks = json('hooks/hooks.json');
  if (pkg && plugin && pkg.version !== plugin.version) fail(`version mismatch: package.json ${pkg.version} vs plugin.json ${plugin.version}`);
  if (plugin && market && !market.plugins.some((p) => p.name === plugin.name)) fail(`marketplace.json does not list the plugin "${plugin.name}"`);
  const runtime = read('src/hooks/hook.js');
  for (const event of Object.keys(hooks?.hooks ?? {})) {
    if (!runtime.includes(`'${event}'`)) fail(`hooks.json wires ${event}, which src/hooks/hook.js does not handle`);
    for (const group of hooks.hooks[event]) for (const h of group.hooks) if (h.args?.at(-1) !== event) fail(`hooks.json: the ${event} entry calls the hook as "${h.args?.at(-1)}"`);
  }
  for (const dir of walk(path.join(root, 'skills'), (p) => p.endsWith('SKILL.md'))) {
    const text = fs.readFileSync(dir, 'utf8');
    if (!/^---\n[\s\S]*?\bname:\s*\S+[\s\S]*?\bdescription:\s*\S+[\s\S]*?\n---\n/.test(text)) fail(`${rel(dir)}: missing name/description frontmatter`);
  }
  return `${Object.keys(hooks?.hooks ?? {}).length} hook events`;
});

// The hook's code may not change under a released version: a marketplace install would never take it (hook-closure.js).
step('hook closure', () => {
  let record = null;
  try { record = JSON.parse(read(RECORD)); } catch { /* the verdict says it is missing */ }
  let version = '';
  try { version = JSON.parse(read('.claude-plugin/plugin.json')).version; } catch { /* reported by the manifests step */ }
  const files = hookClosure(root);
  const v = closureVerdict({ record, version, sha256: closureHash(files), gaps: closureGaps(files) });
  if (!v.ok) fail(v.why);
  return `${files.length} files, ${v.ok ? v.why : 'see below'}`;
});

// The rules of CLAUDE.md that the code alone can show broken: dependencies, src/core's inputs, text put in as HTML.
step('project rules', () => {
  const r = projectRules(root);
  for (const b of r.breaks) fail(`rules: ${b.file}:${b.line} ${b.what}: ${b.why}`);
  for (const d of r.idle) fail(`rules: scripts/project-rules.js lets "${d}" through, but it is not there: take it off the list`);
  return `${r.files} files, ${BY_DESIGN.length} exceptions by name`;
});

step('interface strings', () => {
  // Strings live in web/js/i18n.js and in one file per feature under web/js/strings/ (export const ko / en),
  // which i18n.js imports and spreads into its tables. Every table is read as text, so a key written twice is seen
  // even where a spread would silently keep the last one.
  const tables = [];   // { file, lang, keys[] }
  const files = ['web/js/i18n.js', ...walk(path.join(root, 'web/js/strings'), (p) => p.endsWith('.js')).map(rel).sort()];
  for (const f of files) {
    const src = read(f);
    for (const { lang, head, start, end } of tablesIn(f, src)) {
      if (start === -1) { fail(`${f}: no "${head}" table`); continue; }
      tables.push({ file: f, lang, keys: keysOf(src.slice(start, end)) });
    }
  }
  const all = { ko: new Map(), en: new Map() };
  for (const { file, lang, keys } of tables) {
    for (const k of keys) {
      if (all[lang].has(k)) fail(`i18n: "${k}" is defined twice (${all[lang].get(k)} and ${file})`);
      else all[lang].set(k, file);
    }
  }
  for (const [k, f] of all.ko) if (!all.en.has(k)) fail(`i18n: "${k}" (${f}) has no English string`);
  for (const [k, f] of all.en) if (!all.ko.has(k)) fail(`i18n: "${k}" (${f}) has no Korean string`);
  // A strings file i18n.js does not import is never shown: its keys must reach the module's tables.
  const loaded = new Set(i18nKeys);
  for (const [k, f] of all.ko) if (f !== 'web/js/i18n.js' && !loaded.has(k)) fail(`i18n: ${f} is not imported by web/js/i18n.js ("${k}" is never shown)`);
  const used = new Set();
  // The terminal (src/cli) speaks with the same strings as the page.
  for (const f of [...walk(path.join(root, 'web/js'), (p) => p.endsWith('.js')), ...walk(path.join(root, 'src/cli'), (p) => p.endsWith('.js'))]) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bt\('([\w.-]+)'/g)) used.add(m[1]);
  }
  for (const k of used) if (!all.ko.has(k)) fail(`i18n: t('${k}') is used but not defined`);
  // And every key defined is used: named as a string somewhere in the code, or built from a prefix scripts/string-use.js lists.
  const use = stringUse(root, all.ko.keys());
  for (const k of use.unused) fail(`i18n: "${k}" (${all.ko.get(k)}) is used nowhere: no code names it, and no prefix in scripts/string-use.js covers it. Remove it from both languages, or list the prefix the code builds it from`);
  for (const p of use.idle) fail(`i18n: scripts/string-use.js lists the prefix "${p}", but no key needs it (each one it covers is named outright, or there is none): take it off the list`);
  for (const [p, outer] of use.nested) fail(`i18n: scripts/string-use.js lists the prefix "${p}" inside "${outer}", which covers it already`);
  return `${all.ko.size} keys in ${files.length} file(s), ${used.size} used literally, ${DYNAMIC_PREFIXES.length} prefixes built at run time`;
});

step('stylesheets', () => {
  // Every rule of web/styles.css and web/css/*.css can be drawn: the page's code names its classes and ids, or builds
  // them from a prefix scripts/css-use.js lists.
  const use = cssUse(root);
  for (const d of use.dead) fail(`css: ${d.file}:${d.line} "${d.selector}" draws nothing: no page code names ${d.missing.map((n) => `"${n}"`).join(', ')}, and no prefix in scripts/css-use.js builds it`);
  for (const p of use.idle) fail(`css: scripts/css-use.js lists the class prefix "${p}", but no rule needs it: take it off the list`);
  for (const [p, outer] of use.nested) fail(`css: scripts/css-use.js lists the class prefix "${p}" inside "${outer}", which covers it already`);
  return `${use.rules} rules in ${use.sheets} file(s), ${CLASS_PREFIXES.length} class prefixes built at run time`;
});

step('documents', () => {
  const docs = [...walk(root, (p) => p.endsWith('.md') && !p.includes(`${path.sep}web${path.sep}vendor`))];
  let links = 0;
  let anchored = 0;
  // A link to a section must land on a heading: the anchors are the ones GitHub gives (scripts/anchors.js).
  const anchors = new Map();
  const anchorsIn = (file) => {
    if (!anchors.has(file)) anchors.set(file, anchorsOf(fs.readFileSync(file, 'utf8')));
    return anchors.get(file);
  };
  for (const f of docs) {
    const text = fs.readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const m of text.matchAll(/\]\(([^)#\s]*)(#[^)\s]*)?\)/g)) {
      if (/^[a-z]+:/i.test(m[1]) || (!m[1] && !m[2])) continue;
      links += 1;
      const target = m[1] ? path.resolve(path.dirname(f), m[1]) : f;
      if (m[1] && !fs.existsSync(target)) { fail(`${rel(f)}: broken link → ${m[1]}`); continue; }
      if (!m[2] || !target.endsWith('.md')) continue;
      anchored += 1;
      let frag = m[2].slice(1);
      try { frag = decodeURIComponent(frag); } catch { /* the fragment as written */ }
      if (!anchorsIn(target).has(frag)) fail(`${rel(f)}: no heading for → ${m[1] || ''}#${frag}`);
    }
  }
  const help = read('bin/centaur.js');
  const commands = new Set([...help.matchAll(/^\s{2}centaur (\w+)/gm)].map((m) => m[1]));
  // A document that names a command the CLI does not have (scripts/anchors.js unknownCommands, its forms in its test).
  for (const f of docs) for (const { line, cmd } of unknownCommands(fs.readFileSync(f, 'utf8'), commands)) fail(`${rel(f)}:${line}: mentions "centaur ${cmd}", which the CLI does not have`);
  // README and GUIDE name the release a colleague downloads and the tag the plugin is pinned to as v<version>: each is
  // this version, so raising it fails here until they follow (scripts/anchors.js versionPins, its forms in its test).
  let version = '';
  try { version = JSON.parse(read('package.json')).version; } catch { /* reported by the manifests step */ }
  let pins = 0;
  for (const f of ['README.md', 'docs/GUIDE.md']) {
    if (!version || !fs.existsSync(path.join(root, f))) continue;
    for (const pin of versionPins(read(f))) {
      pins += 1;
      if (pin.version !== version) fail(`${f}:${pin.line}: names v${pin.version}, but package.json is ${version}: a v<version> in README and GUIDE is the release to download or the tag to pin, so it moves with the version (write another project's version without the v)`);
    }
  }
  return `${docs.length} files, ${links} relative links (${anchored} to a section), ${pins} version pins`;
});

/** Each failing test in a TAP stream: its name, where it is, and the first lines of its error. */
function failureDetails(tap) {
  const lines = tap.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^not ok \d+ - (.+)$/.exec(lines[i]);
    if (!m) continue;
    const block = [];
    for (let j = i + 1; j < lines.length && !/^\s*\.\.\.\s*$/.test(lines[j]) && !/^(not )?ok \d+ /.test(lines[j]); j++) block.push(lines[j]);
    const field = (name) => {
      const at = block.findIndex((l) => new RegExp(`^\\s*${name}:`).test(l));
      if (at < 0) return '';
      const value = block[at].replace(/^\s*\w+:\s*/, '');
      if (!/^[|>]-?$/.test(value)) return value.replace(/^'(.*)'$/, '$1');
      const indent = block[at].search(/\S/);
      const body = [];
      for (let k = at + 1; k < block.length && (!block[k].trim() || block[k].search(/\S/) > indent); k++) if (block[k].trim()) body.push(block[k].trim());
      return body.slice(0, 8).join(' ⏎ ');
    };
    // The reporter doubles backslashes, so a Windows path arrives as D:\\a\\repo\\test\\…
    out.push({ name: m[1], location: field('location').replace(/\\\\/g, '\\').split(root + path.sep).join(''), error: field('error').slice(0, 700) });
  }
  return out;
}

if (!process.argv.includes('--no-tests')) {
  // The runner's report outgrew spawnSync's default 1 MiB, which kills the child unreported: room for it to grow.
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'test.js'), 'unit'], { encoding: 'utf8', cwd: root, maxBuffer: 256 * 1024 * 1024 });
  const summary = Object.fromEntries([...r.stdout.matchAll(/^# (tests|pass|fail|skipped) (\d+)/gm)].map((m) => [m[1], Number(m[2])]));
  const ran = summary.tests > 0;   // a run that executed nothing proves nothing
  if (r.status !== 0 || summary.fail) {
    fail(`unit tests: ${summary.fail ?? '?'} failing`);
    // Name, place and reason: on a machine nobody can log in to (CI), this output is all there is to go on.
    for (const f of failureDetails(r.stdout)) fail(`  ${f.name}${f.location ? `\n        at ${f.location}` : ''}${f.error ? `\n        ${f.error}` : ''}`);
    if (!summary.tests) fail(`  the runner printed no summary (exit ${r.status}${r.error?.code ? `, ${r.error.code}` : ''}): ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-6).join(' ⏎ ').slice(0, 800)}`);
  } else if (!ran) fail('unit tests: no test ran');
  console.log(`${r.status === 0 && ran ? '  ok  ' : ' FAIL '} unit tests  ${summary.pass ?? 0}/${summary.tests ?? 0} passing${summary.skipped ? `, ${summary.skipped} skipped` : ""}`);
}

if (failures.length) {
  console.log(`\n${failures.length} problem(s):`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('\nall checks passed');
