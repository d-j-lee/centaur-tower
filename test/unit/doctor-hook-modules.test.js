// doctor's Hook modules check (D104): a hook loads the gate, the answer cards, the release guard, the wake's words and
// the tower's unanswered mark only where it uses them, so one that does not load shows only when an event needs it — the
// gate's, once a tower runs. doctor loads them ahead, from the copy the hooks run: the installed plugin's version
// directory in Claude Code's plugin cache (GROUND-TRUTH §1: <plugins root>/cache/<marketplace>/<plugin>/<version>, the
// plugins root ~/.claude/plugins or CLAUDE_CODE_PLUGIN_CACHE_DIR), not doctor's own folder — unless none is installed,
// which it says.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runDoctor, HOOK_MODULES, LAZY_HOOKS } from '../../src/cli/doctor.js';
import { hookClosure, staticImports } from '../../scripts/hook-closure.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

/** A plugin copy as Claude Code caches one: src/ and package.json (its version), `broken` (a path under src/) unparseable. */
function pluginCopy(pluginsRoot, version, { broken = null, orphaned = false, missing = null } = {}) {
  const dir = path.join(pluginsRoot, 'cache', 'centaur-tower', 'centaur', version);
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'centaur-tower', version, type: 'module' }));
  if (broken) fs.appendFileSync(path.join(dir, broken), '\nexport const = ;\n');
  if (missing) fs.rmSync(path.join(dir, missing));
  if (orphaned) fs.writeFileSync(path.join(dir, '.orphaned_at'), '1765000000000');
  return dir;
}

/** doctor over a Claude Code root (its plugins under <root>/plugins) with the environment given: its exit code and Hook modules line. */
async function doctorOn(root, env = {}) {
  if (!fs.existsSync(path.join(root, 'projects'))) writeTree(root, []);
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  let code;
  try { code = await runDoctor({ root: [root], home: tmpDir('centaur-home-'), json: true }, { env }); } finally { console.log = log; }
  const { checks } = JSON.parse(lines.join('\n'));
  const found = checks.filter((c) => c.name === 'Hook modules');
  assert.equal(found.length, 1, JSON.stringify(checks));
  return { code, check: found[0], checks };
}

test('the modules doctor loads are every module a hook loads on demand: with what they import, all the closure holds beyond what loads up front', () => {
  const upFront = new Set(['bin/centaur.js', 'src/hooks/hook.js', 'src/hooks/waiter.js'].flatMap((entry) => staticImports(ROOT, entry)));
  const onDemand = hookClosure(ROOT).map((f) => f.path).filter((p) => p.endsWith('.js') && !upFront.has(p));
  const loaded = new Set(HOOK_MODULES.flatMap((rel) => staticImports(ROOT, rel)));
  for (const rel of onDemand) assert.ok(loaded.has(rel), `${rel}: loaded on demand, not by the Hook modules check`);
  for (const rel of ['src/core/gate.js', 'src/core/shell.js', 'src/core/answer.js', 'src/core/release.js', 'src/core/wake.js', 'src/store/unanswered.js', 'src/core/hooktools.js', 'src/core/ruleids.js']) {
    assert.ok(HOOK_MODULES.includes(rel), rel);
  }
});

test('doctor loads the hooks\' modules from the installed plugin copy and names it', async () => {
  const root = tmpDir('centaur-claude-');
  const dir = pluginCopy(path.join(root, 'plugins'), VERSION);
  const { code, check } = await doctorOn(root);
  assert.equal(check.level, 'ok', check.detail);
  assert.ok(check.detail.includes(dir), check.detail);
  assert.match(check.detail, new RegExp(`${HOOK_MODULES.length} modules the hooks load on demand load`));
  assert.equal(code, 0);
});

test('no hook signal seen: with a plugin copy there doctor says its files are there and what makes the first signal, without one it says to install the plugin', async () => {
  const hooks = ({ checks }) => checks.find((c) => c.name === 'Hooks');
  const without = hooks(await doctorOn(tmpDir('centaur-claude-')));
  assert.equal(without.level, 'warn');
  assert.equal(without.detail, 'no hook signal seen yet — install the plugin to steer sessions (see README)');
  const root = tmpDir('centaur-claude-');
  const dir = pluginCopy(path.join(root, 'plugins'), VERSION);
  const withCopy = hooks(await doctorOn(root));
  assert.equal(withCopy.level, 'warn', 'there, but nothing has shown that it runs');
  assert.equal(withCopy.detail, `no hook signal seen yet — the plugin's files are there (${dir}). A session opened before the install has no hooks: open a new one, or run /reload-plugins in it, and send one prompt. If none is seen after that, look in /plugin whether the plugin is switched off`);
});

test('a module of the installed copy that does not load fails doctor, by name — though doctor\'s own copy of it loads', async () => {
  const root = tmpDir('centaur-claude-');
  pluginCopy(path.join(root, 'plugins'), VERSION, { broken: 'src/core/gate.js' });
  const { code, check } = await doctorOn(root);
  assert.equal(check.level, 'fail', check.detail);
  assert.match(check.detail, /src\/core\/gate\.js/);
  assert.doesNotMatch(check.detail, /src\/core\/answer\.js/, 'only what failed is named');
  assert.equal(code, 1);
  const gone = tmpDir('centaur-claude-');
  pluginCopy(path.join(gone, 'plugins'), VERSION, { missing: 'src/store/unanswered.js' });
  const half = await doctorOn(gone);
  assert.equal(half.check.level, 'fail', half.check.detail);
  assert.match(half.check.detail, /src\/store\/unanswered\.js/);
});

test('a copy Claude Code marked orphaned is not the installed one: the newest version not marked is, and with none doctor says so and loads its own folder', async () => {
  const root = tmpDir('centaur-claude-');
  const plugins = path.join(root, 'plugins');
  pluginCopy(plugins, '99.0.0', { broken: 'src/core/gate.js', orphaned: true });
  pluginCopy(plugins, '0.5.10', { broken: 'src/core/gate.js' });
  const newest = pluginCopy(plugins, '0.5.11');   // newer as numbers, not as text
  const picked = await doctorOn(root);
  assert.ok(picked.check.detail.includes(newest), picked.check.detail);
  assert.equal(picked.check.level, 'ok', picked.check.detail);
  const only = tmpDir('centaur-claude-');
  pluginCopy(path.join(only, 'plugins'), VERSION, { broken: 'src/core/gate.js', orphaned: true });
  const fallback = await doctorOn(only);
  assert.equal(fallback.check.level, 'ok', fallback.check.detail);
  assert.match(fallback.check.detail, /^no installed plugin copy found/);
  assert.ok(fallback.check.detail.includes(path.join(only, 'plugins', 'cache', 'centaur-tower', 'centaur')), fallback.check.detail);
  assert.match(fallback.check.detail, /loaded from this doctor's own folder/);
});

test('with no installed copy doctor says so and loads the modules from its own folder', async () => {
  const { code, check } = await doctorOn(tmpDir('centaur-claude-'));
  assert.equal(check.level, 'ok', check.detail);
  assert.match(check.detail, /^no installed plugin copy found under .*cache[\\/]centaur-tower[\\/]centaur/);
  assert.ok(check.detail.includes(ROOT), check.detail);
  assert.equal(code, 0);
});

test('CLAUDE_CODE_PLUGIN_CACHE_DIR names the plugins root the installed copy is under', async () => {
  const moved = tmpDir('centaur-plugins-');
  const dir = pluginCopy(moved, VERSION, { broken: 'src/core/release.js' });
  const root = tmpDir('centaur-claude-');
  pluginCopy(path.join(root, 'plugins'), VERSION);   // not where Claude Code looks while the variable is set
  const { check } = await doctorOn(root, { CLAUDE_CODE_PLUGIN_CACHE_DIR: moved });
  assert.equal(check.level, 'fail', check.detail);
  assert.ok(check.detail.includes(dir), check.detail);
  assert.match(check.detail, /src\/core\/release\.js/);
});

test('an installed copy older than the hooks that load on demand is not loaded: its hooks load every module up front', async () => {
  const root = tmpDir('centaur-claude-');
  const dir = pluginCopy(path.join(root, 'plugins'), '0.5.2', { broken: 'src/core/gate.js' });
  const { code, check } = await doctorOn(root);
  assert.equal(check.level, 'info', check.detail);
  assert.ok(check.detail.includes(dir) && check.detail.includes('0.5.2') && check.detail.includes(LAZY_HOOKS), check.detail);
  assert.match(check.detail, /Hook errors/);
  assert.equal(code, 0);
});

test('a copy of another version that does not load is a warning: this doctor knows its own version\'s modules', async () => {
  const root = tmpDir('centaur-claude-');
  const [major] = VERSION.split('.');
  const newer = `${Number(major) + 1}.0.0`;
  pluginCopy(path.join(root, 'plugins'), newer, { missing: 'src/core/wake.js' });
  const { code, check } = await doctorOn(root);
  assert.equal(check.level, 'warn', check.detail);
  assert.match(check.detail, /src\/core\/wake\.js/);
  assert.ok(check.detail.includes(newer) && check.detail.includes(VERSION), check.detail);
  assert.equal(code, 0);
});
