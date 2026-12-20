// doctor's status line lines beside "Status line path": an entry of centaur's that re-runs more often than the snippet's
// 10 s ("Status line refresh"), an entry that runs centaur from a folder of another version than doctor's own
// ("Status line version"), and one whose bin/centaur.js is not there outside the plugin cache ("Status line path"). Read from the settings doctor already reads (each root's settings.json, and with
// --integrations the other files); warnings only, never doctor's exit code. Centaur never edits settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { runDoctor, statusLineRefresh, statusLineVersion, packageVersion } from '../../src/cli/doctor.js';

const FILE = '/home/me/.claude/settings.json';
const entry = (command, refreshInterval = null, o = {}) => ({ file: FILE, scope: 'user', command, refreshInterval, ...o });

test('statusLineRefresh: a warning for an entry of centaur\'s that re-runs more often than every 10 s, naming its file', () => {
  const said = statusLineRefresh([entry('centaur statusline --rows 2', 5)]);
  assert.equal(said.length, 1);
  assert.equal(said[0].level, 'warn');
  assert.equal(said[0].name, 'Status line refresh');
  assert.ok(said[0].detail.includes(FILE), said[0].detail);
  assert.match(said[0].detail, /refreshInterval 5\b/);
  assert.match(said[0].detail, /\b10\b/);
  assert.equal(statusLineRefresh([entry("node '/opt/centaur/bin/centaur.js' statusline", 1)]).length, 1, 'node and a path to centaur.js');
  for (const quiet of [entry('centaur statusline', 10), entry('centaur statusline', 30), entry('centaur statusline', null), entry('~/my-line.sh', 1), entry(null, 1)]) {
    assert.deepEqual(statusLineRefresh([quiet]), [], JSON.stringify(quiet));
  }
});

/** A folder holding bin/centaur.js and a package.json of `version` (none when null). */
function folder(version, name = 'centaur') {
  const dir = path.join(tmpDir('centaur-sl-version-'), name);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'centaur.js'), '');
  if (version !== null) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'centaur-tower', version }));
  return dir;
}
const bin = (dir) => path.join(dir, 'bin', 'centaur.js').replace(/\\/g, '/');

test('statusLineVersion: a warning when the entry runs centaur from a folder whose package.json is another version than doctor\'s', () => {
  const old = folder('0.5.2', 'centaur tower');
  const said = statusLineVersion([entry(`node '${bin(old)}' statusline --rows 2`)], { mine: '0.5.3' });
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.equal(said[0].level, 'warn');
  assert.equal(said[0].name, 'Status line version');
  for (const part of [FILE, '0.5.2', '0.5.3', old.replace(/\\/g, '/')]) assert.ok(said[0].detail.replace(/\\/g, '/').includes(part), `${part}: ${said[0].detail}`);
  // The same version, a folder with no readable version, centaur from the PATH, or another program: nothing to say.
  assert.deepEqual(statusLineVersion([entry(`node '${bin(folder('0.5.3'))}' statusline`)], { mine: '0.5.3' }), []);
  assert.deepEqual(statusLineVersion([entry(`node '${bin(folder(null))}' statusline`)], { mine: '0.5.3' }), []);
  assert.deepEqual(statusLineVersion([entry('centaur statusline')], { mine: '0.5.3' }), []);
  assert.deepEqual(statusLineVersion([entry(`node '${bin(old)}' --version`)], { mine: '0.5.3' }), [], 'not its status line');
  assert.deepEqual(statusLineVersion([entry(`node '${bin(old)}' statusline`)], { mine: null }), [], 'doctor\'s own version unknown');
  // `~` and $HOME name the home given, as in "Status line path".
  const home = path.dirname(old);
  assert.equal(statusLineVersion([entry(`node ~/'centaur tower'/bin/centaur.js statusline`)], { mine: '0.5.3', home }).length, 1, '~');
  assert.equal(statusLineVersion([entry(`node "$HOME/centaur tower/bin/centaur.js" statusline`)], { mine: '0.5.3', home }).length, 1, '$HOME');
});

test('statusLineVersion: a warning when the entry runs centaur from a bin/centaur.js that is not there — a release folder deleted after the next one was unzipped — and none for a path in the plugin cache, which "Status line path" of staleStatusLines judges', () => {
  const gone = path.join(tmpDir('centaur-sl-gone-'), 'centaur-tower-0.5.2');   // never made
  const said = statusLineVersion([entry(`node '${bin(gone)}' statusline --rows 2`)], { mine: '0.5.3' });
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.equal(said[0].level, 'warn');
  assert.equal(said[0].name, 'Status line path');
  for (const part of [FILE, bin(gone)]) assert.ok(said[0].detail.replace(/\\/g, '/').includes(part), `${part}: ${said[0].detail}`);
  assert.match(said[0].detail, /not there/);
  assert.match(said[0].detail, /centaur statusline --setup/);
  assert.deepEqual(statusLineVersion([entry(`node '${bin(gone)}' statusline`)], { mine: null }).map((c) => c.name), ['Status line path'], 'whatever doctor\'s own version');
  // The folder is there and its bin/centaur.js is not.
  const half = folder('0.5.3');
  fs.rmSync(path.join(half, 'bin', 'centaur.js'));
  assert.deepEqual(statusLineVersion([entry(`node '${bin(half)}' statusline`)], { mine: '0.5.3' }).map((c) => c.name), ['Status line path']);
  // `~` and $HOME name the home given.
  const home = path.dirname(gone);
  assert.equal(statusLineVersion([entry('node ~/centaur-tower-0.5.2/bin/centaur.js statusline')], { mine: '0.5.3', home }).length, 1, '~');
  // A path in Claude Code's plugin cache, under the default root or the one CLAUDE_CODE_PLUGIN_CACHE_DIR names: said there, not twice.
  const cached = path.join(tmpDir('centaur-sl-cache-'), '.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', '0.5.2');
  assert.deepEqual(statusLineVersion([entry(`node '${bin(cached)}' statusline`)], { mine: '0.5.3' }), [], 'in the plugin cache');
  const root = tmpDir('centaur-sl-root-');
  const inRoot = path.join(root, 'cache', 'centaur-tower', 'centaur', '0.5.2');
  assert.deepEqual(statusLineVersion([entry(`node '${bin(inRoot)}' statusline`)], { mine: '0.5.3', cacheRoot: root }), [], 'in CLAUDE_CODE_PLUGIN_CACHE_DIR\'s cache');
  // A path the shell would find relative to where the line runs, or not as written: not judged here.
  assert.deepEqual(statusLineVersion([entry('node centaur-tower-0.5.2/bin/centaur.js statusline')], { mine: '0.5.3' }), [], 'relative');
  assert.deepEqual(statusLineVersion([entry('node "$CENTAUR_DIR/bin/centaur.js" statusline')], { mine: '0.5.3' }), [], 'a variable');
});

/** doctor --json over a root whose settings.json holds `settings`: its exit code and its checks. */
async function doctorWith(settings) {
  const root = tmpDir('centaur-claude-');
  fs.mkdirSync(path.join(root, 'projects'), { recursive: true });
  if (settings) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  let code;
  try { code = await runDoctor({ root: [root], home: tmpDir('centaur-home-'), json: true }, { userHome: tmpDir('centaur-userhome-') }); } finally { console.log = log; }
  return { code, root, checks: JSON.parse(lines.join('\n')).checks };
}

test('doctor warns in "Status line refresh" for the 0.5.2 snippet\'s refreshInterval 5, and in "Status line version" for a folder of another version — never in its exit code', async () => {
  const quiet = await doctorWith(null);
  const old = await doctorWith({ statusLine: { type: 'command', command: 'centaur statusline', refreshInterval: 5 } });
  const refresh = old.checks.filter((c) => c.name === 'Status line refresh');
  assert.equal(refresh.length, 1, JSON.stringify(old.checks));
  assert.equal(refresh[0].level, 'warn');
  assert.ok(refresh[0].detail.includes(path.join(old.root, 'settings.json')), refresh[0].detail);
  assert.equal(old.code, quiet.code, 'the exit code is the same as without it');
  for (const settings of [{ statusLine: { type: 'command', command: 'centaur statusline', refreshInterval: 10 } }, { statusLine: { type: 'command', command: 'centaur statusline' } },
    { statusLine: { type: 'command', command: 'my-line.sh', refreshInterval: 1 } }]) {
    assert.deepEqual((await doctorWith(settings)).checks.filter((c) => c.name.startsWith('Status line')), [], JSON.stringify(settings));
  }
  const other = folder('0.0.1');
  const version = await doctorWith({ statusLine: { type: 'command', command: `node '${bin(other)}' statusline`, refreshInterval: 10 } });
  const said = version.checks.filter((c) => c.name === 'Status line version');
  assert.equal(said.length, 1, JSON.stringify(version.checks));
  assert.ok(said[0].detail.includes('0.0.1') && said[0].detail.includes(packageVersion()), said[0].detail);
  assert.equal(version.code, quiet.code);
});

test('doctor warns in "Status line path" for an entry whose bin/centaur.js is gone with its release folder — not "ok", and never in its exit code', async () => {
  const quiet = await doctorWith(null);
  const gone = path.join(tmpDir('centaur-sl-gone-'), 'centaur-tower-0.5.2');
  const r = await doctorWith({ statusLine: { type: 'command', command: `node '${bin(gone)}' statusline`, refreshInterval: 10 } });
  const said = r.checks.filter((c) => c.name.startsWith('Status line'));
  assert.deepEqual(said.map((c) => [c.level, c.name]), [['warn', 'Status line path']], JSON.stringify(r.checks));
  assert.ok(said[0].detail.replace(/\\/g, '/').includes(bin(gone)), said[0].detail);
  assert.equal(r.code, quiet.code, 'the exit code is the same as without it');
});

/**
 * doctor --integrations --json over a root whose user settings hold `settings`, and a working folder whose project
 * settings hold `project`: its checks and the integrations' checks. Nothing of this machine's is read.
 */
async function doctorShowing(settings, { project = null } = {}) {
  const root = tmpDir('centaur-claude-');
  fs.mkdirSync(path.join(root, 'projects'), { recursive: true });
  if (settings) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
  const cwd = tmpDir('centaur-cwd-');
  const projectFile = path.join(cwd, '.claude', 'settings.json');
  const read = (file) => (file === projectFile ? project : file === path.join(root, 'settings.json') ? settings : null);
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  let code;
  try {
    code = await runDoctor({ root: [root], home: tmpDir('centaur-home-'), json: true, integrations: true },
      { userHome: tmpDir('centaur-userhome-'), integrations: { env: { CLAUDE_CONFIG_DIR: root, PATH: '' }, cwd, read } });
  } finally { console.log = log; }
  const out = JSON.parse(lines.join('\n'));
  return { code, file: path.join(root, 'settings.json'), projectFile, all: [...out.checks, ...out.integrations.checks], shown: out.integrations.checks };
}

test('doctor --integrations does not call the status line in effect fine when "Status line path" says it shows nothing: the row is a warning that says why (C7)', async () => {
  const gone = path.join(tmpDir('centaur-sl-gone-'), 'centaur-tower-0.5.2');   // never made
  const inCache = path.join(tmpDir('centaur-sl-cache-'), '.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', '0.0.9');   // never made
  for (const [what, dir] of [['a release folder deleted', gone], ['a plugin-cache version gone', inCache]]) {
    const r = await doctorShowing({ statusLine: { type: 'command', command: `node '${bin(dir)}' statusline` } });
    const path_ = r.all.filter((c) => c.name === 'Status line path');
    assert.equal(path_.length, 1, `${what}: ${JSON.stringify(r.all)}`);
    const [row] = r.shown.filter((c) => c.name === 'Status line');
    assert.equal(row.level, 'warn', `${what}: ${JSON.stringify(row)}`);
    assert.ok(row.detail.includes(r.file), row.detail);
    assert.match(row.detail, /not there/, what);
    assert.match(row.detail, /shows nothing/, what);
    assert.match(row.detail, /Status line path/, `${what}: points at the line that names the file`);
  }
  // The project's settings in effect, read only by --integrations: the same.
  const project = await doctorShowing({ statusLine: { command: 'centaur statusline' } }, { project: { statusLine: { command: `node '${bin(gone)}' statusline` } } });
  const [row] = project.shown.filter((c) => c.name === 'Status line');
  assert.equal(row.level, 'warn', JSON.stringify(project.shown));
  assert.ok(row.detail.includes(project.projectFile) && /not there/.test(row.detail), row.detail);
  // A file that is there, an old version's folder, or an orphaned cache copy: the line runs, and the row says so as before.
  const there = folder('0.0.1');
  const cached = path.join(tmpDir('centaur-sl-cache-'), '.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', '0.1.0');
  fs.mkdirSync(path.join(cached, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(cached, 'bin', 'centaur.js'), '');
  fs.writeFileSync(path.join(cached, '.orphaned_at'), '1796000000000');
  for (const dir of [there, cached]) {
    const r = await doctorShowing({ statusLine: { command: `node '${bin(dir)}' statusline` } });
    const [ok] = r.shown.filter((c) => c.name === 'Status line');
    assert.deepEqual([ok.level, ok.detail], ['ok', `user settings (${r.file}) run centaur statusline — the status line in effect`], dir);
  }
});

test('a file another program reads through centaur\'s --then being gone does not make the status line in effect dark: centaur\'s own line still prints (runThen gives nothing on a failure), so the row stays ok; Status line path still names the file (confirm2 N-new-1)', async () => {
  const there = folder('0.0.1');
  const other = path.join(tmpDir('centaur-sl-other-'), '.claude', 'plugins', 'cache', 'mkt', 'other', '1.0.0', 'line.sh');   // never made
  for (const then of [`'${other}'`, `'bash ${other}'`]) {
    const r = await doctorShowing({ statusLine: { command: `node '${bin(there)}' statusline --then ${then}` } });
    const [row] = r.shown.filter((c) => c.name === 'Status line');
    assert.deepEqual([row.level, row.detail], ['ok', `user settings (${r.file}) run centaur statusline — the status line in effect`], then);
    assert.equal(r.all.filter((c) => c.name === 'Status line path').length, 1, `${then}: the gone file is still named`);
  }
});

test('"Status line path" for a file centaur\'s own --then runs says only that part goes dark: centaur\'s line still shows, and the fix it names is the path --then points at (verify3 F1)', async () => {
  const { staleStatusLines } = await import('../../src/cli/doctor.js');
  const bin = '/home/me/centaur/bin/centaur.js';
  const old = '/home/me/.claude/plugins/cache/mkt/other/1.0.0/line.sh';
  const dir = '/home/me/.claude/plugins/cache/mkt/other/1.0.0';
  const o = (there, orphan) => ({ exists: (p) => p === bin || (there && p === old), orphaned: (d) => orphan && d === dir, home: '/home/me' });
  for (const then of [`--then '${old}'`, `--then 'bash ${old}'`, `--then='${old}'`, `--then='bash ${old}'`]) {
    const command = `node '${bin}' statusline ${then}`;
    const [gone, ...more] = staleStatusLines([entry(command)], o(false, false));
    assert.deepEqual(more, [], command);
    assert.ok(gone.detail.includes(`${old}, which is no longer there`), gone.detail);
    assert.doesNotMatch(gone.detail, /so this status line shows nothing/, `${command}: centaur's line still prints`);
    assert.match(gone.detail, /centaur's line still shows/, command);
    assert.match(gone.detail, /point --then at/, command);
    assert.doesNotMatch(gone.detail, /--setup/, `${command}: the fix it names is --then's path`);
    const [orphaned] = staleStatusLines([entry(command)], o(true, true));
    assert.match(orphaned.detail, /orphaned/, command);
    assert.match(orphaned.detail, /then only centaur's line shows/, command);
    assert.doesNotMatch(orphaned.detail, /then it shows nothing/, command);
  }
  // Another program's --then, or a path the entry runs outside any --then, keeps the words for a line that goes dark.
  const plain = staleStatusLines([entry(`bash '${old}'`)], o(false, false));
  assert.match(plain[0].detail, /so this status line shows nothing/);
  assert.match(plain[0].detail, /--setup/);
});
