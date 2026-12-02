#!/usr/bin/env node
// One command that says whether the workspace is healthy: syntax, manifests, and the consistency
// checks that keep code, interface strings and documents from drifting apart — then the unit tests.
// Usage: node scripts/check.js [--no-tests]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(root, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir, keep) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  if (d.name === 'node_modules' || d.name === '.git' || d.name === 'worktrees') return [];   // .claude/worktrees: other checkouts of this repository
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p, keep) : keep(p) ? [p] : [];
}) : []);

const failures = [];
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

step('interface strings', () => {
  const src = read('web/js/i18n.js');
  const table = (name) => new Set([...src.slice(src.indexOf(`const ${name} = {`), src.indexOf('};', src.indexOf(`const ${name} = {`))).matchAll(/'([\w.-]+)':\s/g)].map((m) => m[1]));
  const ko = table('KO');
  const en = table('EN');
  for (const k of ko) if (!en.has(k)) fail(`i18n: "${k}" has no English string`);
  for (const k of en) if (!ko.has(k)) fail(`i18n: "${k}" has no Korean string`);
  const used = new Set();
  // The terminal (src/cli) speaks with the same strings as the page.
  for (const f of [...walk(path.join(root, 'web/js'), (p) => p.endsWith('.js')), ...walk(path.join(root, 'src/cli'), (p) => p.endsWith('.js'))]) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bt\('([\w.-]+)'/g)) used.add(m[1]);
  }
  for (const k of used) if (!ko.has(k)) fail(`i18n: t('${k}') is used but not defined`);
  return `${ko.size} keys, ${used.size} used literally`;
});

step('documents', () => {
  const docs = [...walk(root, (p) => p.endsWith('.md') && !p.includes(`${path.sep}web${path.sep}vendor`))];
  let links = 0;
  for (const f of docs) {
    const text = fs.readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const m of text.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(m[1])) continue;
      links += 1;
      if (!fs.existsSync(path.resolve(path.dirname(f), m[1]))) fail(`${rel(f)}: broken link → ${m[1]}`);
    }
  }
  const help = read('bin/centaur.js');
  const commands = new Set([...help.matchAll(/^\s{2}centaur (\w+)/gm)].map((m) => m[1]));
  for (const f of docs) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:^|\s)centaur\.js (\w+)|(?:^|[`\s])centaur (tower|demo|snapshot|hook|doctor|\w+)(?=[\s`])/gm)) {
      const cmd = m[1] ?? m[2];
      if (/^[a-z]+$/.test(cmd) && !commands.has(cmd) && ['tower', 'demo', 'snapshot', 'hook', 'doctor'].includes(cmd) === false && m[1]) fail(`${rel(f)}: mentions "centaur ${cmd}", which the CLI does not have`);
    }
  }
  return `${docs.length} files, ${links} relative links`;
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
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'test.js'), 'unit'], { encoding: 'utf8', cwd: root });
  const summary = Object.fromEntries([...r.stdout.matchAll(/^# (tests|pass|fail|skipped) (\d+)/gm)].map((m) => [m[1], Number(m[2])]));
  const ran = summary.tests > 0;   // a run that executed nothing proves nothing
  if (r.status !== 0 || summary.fail) {
    fail(`unit tests: ${summary.fail ?? '?'} failing`);
    // Name, place and reason: on a machine nobody can log in to (CI), this output is all there is to go on.
    for (const f of failureDetails(r.stdout)) fail(`  ${f.name}${f.location ? `\n        at ${f.location}` : ''}${f.error ? `\n        ${f.error}` : ''}`);
    if (!summary.tests) fail(`  the runner printed no summary (exit ${r.status}): ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-6).join(' ⏎ ').slice(0, 800)}`);
  } else if (!ran) fail('unit tests: no test ran');
  console.log(`${r.status === 0 && ran ? '  ok  ' : ' FAIL '} unit tests  ${summary.pass ?? 0}/${summary.tests ?? 0} passing${summary.skipped ? `, ${summary.skipped} skipped` : ""}`);
}

if (failures.length) {
  console.log(`\n${failures.length} problem(s):`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('\nall checks passed');
