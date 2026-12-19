// doctor's status line lines beside "Status line path": an entry of centaur's that re-runs more often than the snippet's
// 10 s ("Status line refresh"), and an entry that runs centaur from a folder of another version than doctor's own
// ("Status line version"). Read from the settings doctor already reads (each root's settings.json, and with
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
