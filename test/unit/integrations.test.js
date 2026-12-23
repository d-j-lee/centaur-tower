// `centaur doctor --integrations`: where Centaur can show itself on this machine, from the environment, the platform and
// the files it is given. It reports and changes nothing, and never changes doctor's exit code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { integrations, statusLineSettings, findClaude } from '../../src/cli/integrations.js';
import { OPTIONS } from '../../src/cli/args.js';
import { runDoctor } from '../../src/cli/doctor.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { State } from '../../src/store/state.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const CLAUDE = '/home/dev/.claude';
const CWD = '/work/shop-api';

/** Settings files by path; anything else is absent. */
const files = (map) => (file) => (Object.hasOwn(map, file) ? map[file] : null);
const base = (over = {}) => ({ env: { CLAUDE_CONFIG_DIR: CLAUDE, PATH: '/usr/bin' }, platform: 'linux', node: '22.12.0', cwd: CWD, home: tmpDir('centaur-home-'), now: NOW, read: files({}), isFile: () => false, ...over });
const check = (r, name) => r.checks.find((c) => c.name === name);

test('the tab ring: on in Windows Terminal while terminal.progress is auto; off by policy, elsewhere, and in a remote session', () => {
  const wt = integrations(base({ env: { CLAUDE_CONFIG_DIR: CLAUDE, WT_SESSION: '3f0c6a1e-0000-4000-8000-000000000000' }, platform: 'win32' }));
  assert.deepEqual([wt.facts.wtSession, wt.facts.progress, wt.facts.ring, check(wt, 'Tab ring').level], [true, 'auto', true, 'ok']);
  const bare = integrations(base());
  assert.deepEqual([bare.facts.wtSession, bare.facts.ring, check(bare, 'Tab ring').level], [false, false, 'info']);
  assert.match(check(bare, 'Tab ring').detail, /only Windows Terminal/);
  assert.equal(integrations(base({ env: { WT_SESSION: '' } })).facts.ring, false, 'an empty WT_SESSION is no Windows Terminal');
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ terminal: { progress: 'off' } }));
  const off = integrations(base({ env: { WT_SESSION: 'x' }, home }));
  assert.deepEqual([off.facts.progress, off.facts.ring], ['off', false]);
  assert.match(check(off, 'Tab ring').detail, /off by policy/);
  const remote = integrations(base({ env: { WT_SESSION: 'x', CLAUDE_CODE_REMOTE: 'true' } }));
  assert.deepEqual([remote.facts.remote, remote.facts.ring, check(remote, 'Remote session').level], [true, false, 'info']);
  // GUIDE §클라우드 컨테이너: the tower runs in the container the sessions run in; the skills are for where it cannot run.
  assert.doesNotMatch(check(remote, 'Remote session').detail, /runs on your machine/);
  assert.match(check(remote, 'Remote session').detail, /in this container/);
  assert.match(check(remote, 'Remote session').detail, /glance and snapshot skills/);
  assert.equal(integrations(base({ env: { CLAUDE_CODE_REMOTE: 'false' } })).facts.remote, false);
});

test('the status line: ours wherever a settings file runs centaur statusline; another one is named with the way to keep it', () => {
  const user = path.join(CLAUDE, 'settings.json');
  const project = path.join(CWD, '.claude', 'settings.json');
  const local = path.join(CWD, '.claude', 'settings.local.json');
  // In Claude Code's order of precedence, the one in effect first.
  assert.deepEqual(statusLineSettings({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, platform: 'linux', list: () => [], read: files({
    [user]: { statusLine: { type: 'command', command: 'node "/opt/centaur/bin/centaur.js" statusline --rows 2' } },
    [project]: { statusLine: { type: 'command', command: '~/.claude/my-line.sh' } },
    [local]: { theme: 'dark' },
  }) }), [
    { file: project, scope: 'project', command: '~/.claude/my-line.sh', ours: false, refreshInterval: null },
    { file: user, scope: 'user', command: 'node "/opt/centaur/bin/centaur.js" statusline --rows 2', ours: true, refreshInterval: null },
  ]);
  for (const command of ['centaur statusline', "centaur statusline --then 'my-line.sh'", 'npx centaur statusline']) {
    assert.equal(statusLineSettings({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, list: () => [], read: files({ [user]: { statusLine: { command } } }) })[0].ours, true, command);
  }
  for (const command of ['centaurus statusline', 'my-statusline.sh', 'echo centaur']) {
    assert.equal(statusLineSettings({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, list: () => [], read: files({ [user]: { statusLine: { command } } }) })[0].ours, false, command);
  }
  assert.deepEqual(statusLineSettings({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, list: () => [], read: files({ [user]: { statusLine: 'not an object' }, [project]: [1, 2] }) }), []);
  const theirs = integrations(base({ read: files({ [project]: { statusLine: { command: 'my-line.sh' } } }) }));
  assert.equal(check(theirs, 'Status line').level, 'warn');
  assert.match(check(theirs, 'Status line').detail, /without centaur — `centaur statusline --setup` shows how to add it and keep yours \(--then\)/);
  assert.equal(check(integrations(base({ read: files({ [user]: { statusLine: { command: 'centaur statusline' } } }) })), 'Status line').level, 'ok');
  assert.match(check(integrations(base()), 'Status line').detail, /not set — `centaur statusline --setup` prints the settings\.json entry \(nothing is written\)/);
});

test('the status line in effect follows Claude Code\'s precedence: managed settings, then local, project, user', () => {
  const user = path.join(CLAUDE, 'settings.json');
  const project = path.join(CWD, '.claude', 'settings.json');
  const local = path.join(CWD, '.claude', 'settings.local.json');
  const ours = { statusLine: { type: 'command', command: 'centaur statusline' } };
  const theirs = (command) => ({ statusLine: { type: 'command', command } });
  // centaur in the user's settings, another line in the project's local settings: Claude Code runs the local one.
  const shadowed = integrations(base({ read: files({ [user]: ours, [local]: theirs('my-line.sh') }) }));
  assert.equal(check(shadowed, 'Status line').level, 'warn');
  assert.ok(check(shadowed, 'Status line').detail.startsWith(`local settings (${local}) set the status line in effect, over centaur's in user settings (${user})`), check(shadowed, 'Status line').detail);
  assert.deepEqual(shadowed.facts.statusLine.map((s) => [s.scope, s.inEffect]), [['local', true], ['user', false]]);
  // The other way round: centaur's is the one in effect, and doctor names its file.
  const winning = integrations(base({ read: files({ [user]: theirs('my-line.sh'), [project]: ours }) }));
  assert.deepEqual([check(winning, 'Status line').level, check(winning, 'Status line').detail], ['ok', `project settings (${project}) run centaur statusline — the status line in effect`]);
  // Managed settings win over every file a user writes, on each platform in its own folder; drop-ins count too.
  const managed = {
    linux: ['/etc/claude-code/managed-settings.json', '/etc/claude-code/managed-settings.d'],
    darwin: ['/Library/Application Support/ClaudeCode/managed-settings.json', '/Library/Application Support/ClaudeCode/managed-settings.d'],
    win32: ['C:\\Program Files\\ClaudeCode\\managed-settings.json', 'C:\\Program Files\\ClaudeCode\\managed-settings.d'],
  };
  for (const [platform, [file, dropIns]] of Object.entries(managed)) {
    const got = statusLineSettings({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, platform, list: () => [], read: files({ [file]: theirs('/opt/org/line.sh'), [local]: ours }) });
    assert.deepEqual(got.map((s) => [s.scope, s.file, s.ours]), [['managed', file, false], ['local', local, true]], platform);
    const dropped = statusLineSettings({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, platform, list: (dir) => (dir === dropIns ? ['20-line.json', '10-other.json', 'notes.txt'] : []), read: (f) => (f.endsWith('20-line.json') ? theirs('/opt/org/line.sh') : f === user ? ours : null) });
    assert.deepEqual(dropped.map((s) => s.scope), ['managed', 'user'], `${platform}: a drop-in`);
    assert.ok(dropped[0].file.endsWith('20-line.json'), dropped[0].file);
  }
  const org = integrations(base({ read: files({ '/etc/claude-code/managed-settings.json': theirs('/opt/org/line.sh'), [user]: ours }) }));
  assert.equal(check(org, 'Status line').level, 'warn');
  assert.match(check(org, 'Status line').detail, /^managed settings \(\/etc\/claude-code\/managed-settings\.json\) set the status line in effect, over centaur's in user settings/);
});

test('the managed settings are read from the folder given; no test reads this machine\'s, or its working directory\'s settings: nothing in a test, in its process or in a child process, reaches statusLineSettings without the folder or the files given', () => {
  const managed = tmpDir('centaur-managed-');
  const line = (command) => JSON.stringify({ statusLine: { type: 'command', command } });
  fs.writeFileSync(path.join(managed, 'managed-settings.json'), line('/opt/org/line.sh'));
  fs.mkdirSync(path.join(managed, 'managed-settings.d'));
  fs.writeFileSync(path.join(managed, 'managed-settings.d', '10-line.json'), line('centaur statusline'));
  const got = statusLineSettings({ env: { CLAUDE_CONFIG_DIR: tmpDir('centaur-claude-') }, cwd: tmpDir('centaur-cwd-'), managedDir: managed });
  assert.deepEqual(got.map((s) => [s.scope, s.file, s.ours]), [
    ['managed', path.join(managed, 'managed-settings.json'), false],
    ['managed', path.join(managed, 'managed-settings.d', '10-line.json'), true],
  ]);
  // What reaches statusLineSettings in a test is given the managed folder, or reads and lists through what the test
  // gives it: a direct call; a call of integrations, through `read`; `statusline --setup` and `doctor --integrations`
  // run in the test's process with `read` (and `list`) given. As a command in a child process either would read this
  // machine's managed folder and the settings of the directory it runs in: the option may appear only where it is
  // parsed (parseArgs), given to a command that refuses it, or run by cli-start.test.js's own `run` with a folder of the
  // test's that stands for all of them (`settings: tmpDir(…)`).
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : /\.m?js$/.test(d.name) ? [path.join(dir, d.name)] : []));
  /** The text between the parentheses of the call that opens at `open` (the index of its "("). */
  const argsAt = (text, open) => {
    let depth = 0;
    for (let end = open; end < text.length; end += 1) { if (text[end] === '(') depth += 1; else if (text[end] === ')' && --depth === 0) return text.slice(open + 1, end); }
    return text.slice(open + 1);
  };
  /** The call a position is an argument of, innermost first: its name and its arguments. */
  const callsAround = (text, at) => {
    const out = [];
    let depth = 0;
    for (let i = at; i >= 0; i -= 1) {
      if (text[i] === ')') depth += 1;
      else if (text[i] === '(' && depth-- === 0) { depth = 0; out.push({ name: /([\w$.]*)\s*$/.exec(text.slice(Math.max(0, i - 80), i))[1], args: argsAt(text, i) }); }
    }
    return out;
  };
  const checked = {
    statusLineSettings: (a) => /\bmanagedDir\b/.test(a) || (/\bread\b/.test(a) && /\blist\b/.test(a)),
    integrations: (a) => /\bread\b/.test(a) || /\bbase\(/.test(a),
    runStatusline: (a) => !/\bsetup\b/.test(a) || (/\bread\b/.test(a) && /\blist\b/.test(a)),
    runDoctor: (a) => !/\bintegrations\b/.test(a) || /\bread\b/.test(a),
  };
  // The options that read the settings, and the commands that take them (src/cli/args.js).
  const reaching = ['setup', 'integrations'];
  const flag = new RegExp(`(['"\`])--(${reaching.join('|')})\\1`, 'g');
  const commands = Object.keys(OPTIONS);
  const loose = [];
  for (const file of walk(path.join(ROOT, 'test'))) {
    const text = fs.readFileSync(file, 'utf8');
    const standIn = path.relative(path.join(ROOT, 'test'), file) === path.join('unit', 'cli-start.test.js');      // whose run takes such a folder
    const where = (at, what) => `${path.relative(ROOT, file)}:${text.slice(0, at).split('\n').length}: ${what}`;
    for (const [name, ok] of Object.entries(checked)) {
      const call = new RegExp(`\\b${name}\\s*\\(`, 'g');
      for (const m of text.matchAll(call)) {
        const args = argsAt(text, m.index + m[0].length - 1);
        if (!ok(args)) loose.push(where(m.index, `${name}(${args.slice(0, 60)}`));
      }
    }
    for (const m of text.matchAll(flag)) {
      const [inner] = callsAround(text, m.index);
      if (callsAround(text, m.index).some((c) => c.name === 'parseArgs' || (standIn && c.name === 'run' && /\bsettings: tmpDir\(/.test(c.args)))) continue;
      // Given to a command that does not take it, the command refuses it before it reads anything.
      const named = inner ? commands.filter((c) => new RegExp(`(['"\`])${c}\\1`).test(inner.args)) : [];
      if (named.length && named.every((c) => !OPTIONS[c].booleans?.includes(m[2]))) continue;
      loose.push(where(m.index, `${inner?.name ?? ''}(…${m[0]}…)`));
    }
  }
  assert.deepEqual(loose, []);
});

test('a settings file is read as a regular file only: a FIFO planted there is refused, not waited on', { skip: process.platform === 'win32' }, () => {
  const dir = tmpDir('centaur-claude-');
  const fifo = path.join(dir, 'settings.json');
  const made = spawnSync('mkfifo', [fifo]);
  if (made.status !== 0) return;
  // In a process of its own: a read that waited on the FIFO would never end (the spawn's timeout only stops a hang).
  const script = `import { statusLineSettings } from ${JSON.stringify(new URL('../../src/cli/integrations.js', import.meta.url).href)};
    process.stdout.write(JSON.stringify(statusLineSettings({ env: { CLAUDE_CONFIG_DIR: ${JSON.stringify(dir)} }, cwd: ${JSON.stringify(tmpDir('centaur-cwd-'))}, managedDir: ${JSON.stringify(tmpDir('centaur-managed-'))} })));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 });
  assert.deepEqual([r.status, r.signal, r.stdout], [0, null, '[]'], r.stderr);
});

test('the claude command on the PATH, with Windows\' names and separators', () => {
  const on = (set) => (p) => set.has(p);
  assert.equal(findClaude({ env: { PATH: '/usr/local/bin:/home/dev/.local/bin' }, platform: 'linux', isFile: on(new Set(['/home/dev/.local/bin/claude'])) }), '/home/dev/.local/bin/claude');
  assert.equal(findClaude({ env: { Path: 'C:\\Tools;C:\\Users\\dev\\AppData\\Roaming\\npm\\' }, platform: 'win32', isFile: on(new Set(['C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd'])) }), 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd');
  assert.equal(findClaude({ env: { PATH: 'C:\\a;C:\\b' }, platform: 'win32', isFile: on(new Set(['C:\\b\\claude.exe', 'C:\\b\\claude.cmd'])) }), 'C:\\b\\claude.exe', 'claude.exe before claude.cmd');
  assert.equal(findClaude({ env: {}, platform: 'linux', isFile: () => true }), null);
  const none = integrations(base({ platform: 'win32' }));
  assert.deepEqual([check(none, 'claude command').level, check(none, 'claude command').detail], ['warn', 'not found on the PATH (claude.exe, claude.cmd, claude.ps1)']);
});

test('the glance: fresh, stale, absent — and absent although the tower runs points at glance.write', () => {
  const home = tmpDir('centaur-home-');
  writeGlance(home, { schema: GLANCE_SCHEMA, at: NOW, writer: { pid: process.pid, kind: 'tower' }, tower: null, fleet: {}, rate: null, sessions: [] }, { now: NOW });
  const fresh = integrations(base({ home, now: NOW + 3000 }));
  assert.deepEqual([fresh.facts.glance, fresh.facts.glanceAgeMs, check(fresh, 'Glance').level], ['fresh', 3000, 'ok']);
  const stale = integrations(base({ home, now: NOW + 20_000 }));
  assert.deepEqual([stale.facts.glance, check(stale, 'Glance').level], ['stale', 'warn']);
  assert.deepEqual([integrations(base({ home, now: NOW + 61_000 })).facts.glance], ['absent']);
  assert.equal(integrations(base({ home, now: NOW + 3000, isAlive: () => false })).facts.glance, 'absent', 'its writer is gone');
  const towerHome = tmpDir('centaur-home-');
  new State(towerHome, () => NOW).writeTower({ pid: process.pid, port: 7373, host: '127.0.0.1' }, NOW);
  const running = integrations(base({ home: towerHome }));
  assert.deepEqual([running.facts.tower, running.facts.glance, check(running, 'Glance').level], [true, 'absent', 'warn']);
  assert.match(check(running, 'Glance').detail, /glance\.write may be false/);
  assert.equal(check(integrations(base()), 'Glance').level, 'info');
});

test('the terminal\'s colours (D99): on Windows the dj fragment is installed (ok), or how to copy it is said (info, two PowerShell lines) and nothing is written; from WSL, no Windows path; elsewhere no such check', () => {
  const LOCAL = 'C:\\Users\\me\\AppData\\Local';
  const FRAGMENT = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows Terminal\\Fragments\\dj-assets\\dj-assets.json';
  const PKG = "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\centaur's tower";
  const SOURCE = `${PKG}\\web\\dj\\terminal\\dj-assets.json`;
  const on = (...paths) => (p) => paths.includes(p);
  const win = (isFile, env = { LOCALAPPDATA: LOCAL }) => integrations(base({ env: { CLAUDE_CONFIG_DIR: CLAUDE, ...env }, platform: 'win32', isFile, packageDir: PKG }));
  const home = tmpDir('centaur-home-');

  const installed = win(on(FRAGMENT, SOURCE));
  assert.deepEqual([check(installed, 'Terminal colours').level, installed.facts.wtSchemes], ['ok', true]);
  assert.match(check(installed, 'Terminal colours').detail, /Fragments\\dj-assets/);
  assert.match(check(installed, 'Terminal colours').detail, /dj 모시 어둠/);
  // Windows Terminal reads a fragment when it starts: a scheme copied while it ran is not listed until it is restarted.
  assert.match(check(installed, 'Terminal colours').detail, /not listed, restart Windows Terminal/);

  const missing = win(on(SOURCE));
  const said = check(missing, 'Terminal colours');
  assert.deepEqual([said.level, missing.facts.wtSchemes], ['info', false]);
  assert.ok(said.detail.includes(SOURCE), said.detail);
  assert.ok(said.detail.includes('%LOCALAPPDATA%\\Microsoft\\Windows Terminal\\Fragments\\dj-assets\\'), said.detail);
  assert.match(said.detail, /dj 모시 어둠/);
  // Copy (the two PowerShell lines), restart Windows Terminal, choose: in the order they are done.
  const [first, ...rest] = said.detail.split('\n').map((l) => l.trim());
  assert.match(first, /copy .* — in PowerShell:$/, first);
  assert.deepEqual(rest, [
    'New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\\Microsoft\\Windows Terminal\\Fragments\\dj-assets" | Out-Null',
    `Copy-Item -LiteralPath '${SOURCE.replace("'", "''")}' -Destination "$env:LOCALAPPDATA\\Microsoft\\Windows Terminal\\Fragments\\dj-assets"`,
    'then restart Windows Terminal (it reads fragments when it starts) and choose "dj 모시 어둠" (or another dj scheme) in a profile\'s Appearance → Color scheme',
  ]);
  // Copy-Item's -Path reads [ ] as wildcards: the source is given as -LiteralPath, so a bracketed install folder is copied.
  const BRACKETED = 'C:\\Users\\me\\[tools]\\centaur-tower';
  const inBrackets = integrations(base({ env: { CLAUDE_CONFIG_DIR: CLAUDE, LOCALAPPDATA: LOCAL }, platform: 'win32', isFile: on(`${BRACKETED}\\web\\dj\\terminal\\dj-assets.json`), packageDir: BRACKETED }));
  assert.ok(check(inBrackets, 'Terminal colours').detail.includes(`Copy-Item -LiteralPath '${BRACKETED}\\web\\dj\\terminal\\dj-assets.json' -Destination `), check(inBrackets, 'Terminal colours').detail);
  // In a Windows Terminal tab (WT_SESSION) the same, whatever the name's case in the environment.
  assert.equal(win(on(FRAGMENT, SOURCE), { WT_SESSION: 'x', LocalAppData: LOCAL }).facts.wtSchemes, true);
  // A package without dj's fragment: nothing to copy, so no command.
  const bare = win(() => false);
  assert.deepEqual([check(bare, 'Terminal colours').level, bare.facts.wtSchemes], ['info', false]);
  assert.doesNotMatch(check(bare, 'Terminal colours').detail, /Copy-Item/);
  // No LOCALAPPDATA: where Windows Terminal reads fragments is not known.
  const unknown = win(on(FRAGMENT, SOURCE), {});
  assert.deepEqual([check(unknown, 'Terminal colours').level, unknown.facts.wtSchemes], ['info', null]);
  assert.match(check(unknown, 'Terminal colours').detail, /LOCALAPPDATA/);

  // Windows Terminal from WSL (Linux with WT_SESSION): the fragments are Windows', so it says to look from Windows.
  const wsl = integrations(base({ env: { CLAUDE_CONFIG_DIR: CLAUDE, WT_SESSION: 'x', LOCALAPPDATA: LOCAL }, isFile: () => true }));
  const fromWsl = check(wsl, 'Terminal colours');
  assert.deepEqual([fromWsl.level, wsl.facts.wtSchemes], ['info', null]);
  assert.match(fromWsl.detail, /centaur doctor --integrations in Windows/);
  assert.doesNotMatch(fromWsl.detail, /LOCALAPPDATA|Copy-Item|New-Item|\\/);
  // Elsewhere there is no such check.
  for (const r of [integrations(base()), integrations(base({ platform: 'darwin' }))]) {
    assert.equal(check(r, 'Terminal colours'), undefined);
    assert.equal(r.facts.wtSchemes, null);
  }
  integrations(base({ env: { LOCALAPPDATA: home }, platform: 'win32', home }));
  assert.deepEqual(fs.readdirSync(home), [], 'nothing written');
});

test('what the environment holds is shown marked, and reading changes no file', () => {
  const home = tmpDir('centaur-home-');
  const r = integrations(base({ env: { TERM_PROGRAM: `vscode\u001b]2;owned\u0007${'x'.repeat(200)}` }, home }));
  assert.ok(!JSON.stringify(r).includes('\u001b') && !JSON.stringify(r).includes('\\u001b'), 'no control character');
  assert.ok(r.facts.termProgram.startsWith('vscode⟨U+001B⟩]2;owned⟨U+0007⟩') && r.facts.termProgram.length <= 80);
  assert.deepEqual(fs.readdirSync(home), [], 'nothing written');
});

/**
 * `centaur doctor` over its own Claude Code and Centaur directories, in this process: what it prints and its exit code.
 * The integrations read their environment and settings files from what the test gives them, never this machine's.
 */
async function doctor(opts, dir) {
  const lines = [];
  const log = console.log;
  console.log = (...args) => { lines.push(args.map(String).join(' ')); };
  let status;
  try {
    status = await runDoctor({ root: [path.join(dir, 'claude')], home: path.join(dir, 'home'), ...opts }, {
      integrations: { env: { CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), PATH: '' }, cwd: dir, read: files({}) },
    });
  } finally { console.log = log; }
  return { status, stdout: `${lines.join('\n')}\n` };
}

test('doctor --integrations adds its section and keeps the exit code of doctor without it', async () => {
  for (const healthy of [true, false]) {
    const dir = tmpDir('centaur-doctor-');
    if (healthy) writeTree(path.join(dir, 'claude'), [fake().prompt('작업').end('끝')]);
    else { fs.mkdirSync(path.join(dir, 'home'), { recursive: true }); fs.writeFileSync(path.join(dir, 'home', 'config.json'), '{ not json'); }
    const plain = await doctor({ json: true }, dir);
    const withIt = await doctor({ json: true, integrations: true }, dir);
    assert.deepEqual([plain.status, withIt.status], [healthy ? 0 : 1, healthy ? 0 : 1], healthy ? 'healthy' : 'broken policy');
    const got = JSON.parse(withIt.stdout);
    assert.deepEqual(got.checks, JSON.parse(plain.stdout).checks, 'doctor\'s own checks are the same');
    assert.equal(JSON.parse(plain.stdout).integrations, undefined);
    assert.deepEqual(Object.keys(got.integrations.facts).sort(), ['claude', 'glance', 'glanceAgeMs', 'node', 'platform', 'progress', 'remote', 'ring', 'ringWhy', 'statusLine', 'termProgram', 'tower', 'wtSchemes', 'wtSession']);
    assert.ok(got.integrations.checks.every((c) => ['ok', 'warn', 'info'].includes(c.level)), 'no FAIL: what it finds is not doctor\'s to fail on');
    assert.deepEqual([got.integrations.facts.statusLine, got.integrations.facts.claude, got.integrations.facts.wtSession], [[], null, false], 'what it was given, not this machine');
    const text = await doctor({ integrations: true }, dir);
    assert.equal(text.status, plain.status);
    assert.match(text.stdout, /\n {2}Integrations\n/);
    assert.match(text.stdout, / info {2}Tab ring/);
  }
});
