// src/store/claudeSettings.js: Claude Code's settings files, read as files. Where a status line is set (moved here from
// src/cli/integrations.js, which hands it on), and whether the settings let Claude Code wait for a usage limit and
// continue on its own (`autoContinueAtUsageLimit`, D87; docs, not measured: settings-reference.md). Fake files only:
// nothing here reads this machine's settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { autoContinueSetting, autoContinueReader, deepLinkHandler, runQuiet, statusLineSettings, managedSettingsDir, readSettings, settingsFiles } from '../../src/store/claudeSettings.js';
import * as integrations from '../../src/cli/integrations.js';

const CLAUDE = '/home/dev/.claude';
const CWD = '/work/shop-api';
const MANAGED = '/etc/claude-code';
const files = (map) => (file) => (Object.hasOwn(map, file) ? map[file] : null);
const user = path.join(CLAUDE, 'settings.json');
const project = path.join(CWD, '.claude', 'settings.json');
const local = path.join(CWD, '.claude', 'settings.local.json');
const managed = path.posix.join(MANAGED, 'managed-settings.json');
const dropIn = (name) => path.posix.join(MANAGED, 'managed-settings.d', name);
const base = (map, o = {}) => ({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, platform: 'linux', read: files(map), list: () => [], ...o });

test('integrations.js hands on the settings readers it no longer holds: one reading for both', () => {
  assert.equal(integrations.statusLineSettings, statusLineSettings);
});

test('settingsFiles: Claude Code\'s files in its order of precedence — managed, its drop-ins by name, local, project, user', () => {
  assert.deepEqual(settingsFiles({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: CWD, platform: 'linux', list: () => ['20-b.json', '10-a.json', 'notes.txt'] }), [
    ['managed', managed], ['managed', dropIn('10-a.json')], ['managed', dropIn('20-b.json')], ['local', local], ['project', project], ['user', user],
  ]);
  assert.equal(managedSettingsDir('darwin'), '/Library/Application Support/ClaudeCode');
  assert.equal(managedSettingsDir('win32'), 'C:\\Program Files\\ClaudeCode');
  assert.equal(managedSettingsDir('linux'), MANAGED);
  // No working folder: no project or local file to name.
  assert.deepEqual(settingsFiles({ env: { CLAUDE_CONFIG_DIR: CLAUDE }, cwd: null, platform: 'linux', list: () => [] }).map(([scope]) => scope), ['managed', 'user']);
});

test('autoContinueSetting: on by default; the user\'s or a managed file decides, managed first (D87)', () => {
  assert.equal(autoContinueSetting(base({})), true, 'nobody set it: the default');
  assert.equal(autoContinueSetting(base({ [user]: { autoContinueAtUsageLimit: false } })), false);
  assert.equal(autoContinueSetting(base({ [user]: { autoContinueAtUsageLimit: true } })), true);
  assert.equal(autoContinueSetting(base({ [managed]: { autoContinueAtUsageLimit: false }, [user]: { autoContinueAtUsageLimit: true } })), false, 'managed wins');
  assert.equal(autoContinueSetting(base({ [managed]: { autoContinueAtUsageLimit: true }, [user]: { autoContinueAtUsageLimit: false } })), true, 'managed wins either way');
  assert.equal(autoContinueSetting(base({ [dropIn('10-a.json')]: { autoContinueAtUsageLimit: false } }, { list: () => ['10-a.json'] })), false, 'a managed drop-in');
});

test('autoContinueSetting: a project or local file that sets it turns it off when neither the user nor a managed file did — never on', () => {
  assert.equal(autoContinueSetting(base({ [project]: { autoContinueAtUsageLimit: true } })), false);
  assert.equal(autoContinueSetting(base({ [local]: { autoContinueAtUsageLimit: false } })), false);
  assert.equal(autoContinueSetting(base({ [project]: { autoContinueAtUsageLimit: false }, [user]: { autoContinueAtUsageLimit: true } })), true, 'the user\'s decides');
  assert.equal(autoContinueSetting(base({ [project]: { theme: 'dark' } })), true, 'a project file that does not name it');
});

test('autoContinueSetting: what is not plainly on reads as off — a value that is not true or false, a session with no folder', () => {
  assert.equal(autoContinueSetting(base({ [user]: { autoContinueAtUsageLimit: 'yes' } })), false);
  assert.equal(autoContinueSetting(base({ [managed]: { autoContinueAtUsageLimit: 1 } })), false);
  assert.equal(autoContinueSetting(base({}, { cwd: null })), false, 'its project files cannot be read');
  // A file that is not an object, or not there, says nothing.
  assert.equal(autoContinueSetting(base({ [user]: [false], [managed]: 'false' })), true);
});

test('autoContinueReader: per working folder, read again after 30 s and not before', () => {
  let reads = 0;
  let now = 1_000_000;
  const map = { [user]: { autoContinueAtUsageLimit: false } };
  const read = (file) => { reads += 1; return files(map)(file); };
  const of = autoContinueReader({ ...base(map), read, now: () => now });
  assert.equal(of(CWD), false);
  const first = reads;
  assert.equal(of(CWD), false);
  assert.equal(reads, first, 'the same folder within 30 s is not read again');
  of('/work/other');
  assert.ok(reads > first, 'another folder is its own');
  map[user] = { autoContinueAtUsageLimit: true };
  now += 29_999;
  assert.equal(of(CWD), false);
  now += 1;
  assert.equal(of(CWD), true, 'thirty seconds on, the files are read again');
  // It keeps a bounded number of folders.
  for (let i = 0; i < 2000; i += 1) of(`/work/p${i}`);
  assert.ok(of.size() <= 512, String(of.size()));
});

test('autoContinueReader keeps a few hundred folders: 300 sessions asked in turn are read once each, not on every look', () => {
  let reads = 0;
  const read = (file) => { reads += 1; return files({})(file); };
  const of = autoContinueReader({ ...base({}), read, now: () => 1_000_000 });
  const folders = Array.from({ length: 300 }, (_, i) => `/work/p${i}`);
  for (const cwd of folders) of(cwd);
  const once = reads;
  for (const cwd of folders) of(cwd);
  assert.equal(reads, once, 'the second look at the same 300 folders reads nothing');
  assert.equal(of.size(), 300);
});

test('readSettings: a regular file\'s JSON, or null — a directory, a missing file, broken JSON', () => {
  const dir = tmpDir('centaur-claude-settings-');
  const good = path.join(dir, 'settings.json');
  fs.writeFileSync(good, '\ufeff{"autoContinueAtUsageLimit": false}');
  assert.deepEqual(readSettings(good), { autoContinueAtUsageLimit: false });
  fs.writeFileSync(path.join(dir, 'bad.json'), '{');
  assert.equal(readSettings(path.join(dir, 'bad.json')), null);
  assert.equal(readSettings(path.join(dir, 'none.json')), null);
  assert.equal(readSettings(dir), null);
  // And the whole reading over real files.
  const root = path.join(dir, 'claude');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: false }));
  assert.equal(autoContinueSetting({ env: { CLAUDE_CONFIG_DIR: root }, cwd: dir, platform: 'linux', managedDir: path.join(dir, 'no-managed') }), false);
});

test('autoContinueReader: a session found under another config root (--root, D64) reads that root\'s user settings — the folder Claude Code ran it with — and the answer is kept per root and folder (D87)', () => {
  // Temporary roots only: this process's own config folder, two other accounts' with opposite answers, one with none.
  const dir = tmpDir('centaur-claude-roots-');
  const made = (name, value) => {
    const root = path.join(dir, name);
    fs.mkdirSync(root);
    if (value !== undefined) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: value }));
    return root;
  };
  const own = made('own', false);
  const on = made('on', true);
  const off = made('off', false);
  const bare = made('bare');
  const cwd = path.join(dir, 'shop-api');                 // no project settings
  const strict = path.join(dir, 'strict-api');            // a project file that names the key
  fs.mkdirSync(path.join(strict, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(strict, '.claude', 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: true }));
  const managedDir = path.join(dir, 'managed');
  fs.mkdirSync(managedDir);
  const reader = () => autoContinueReader({ env: { CLAUDE_CONFIG_DIR: own, HOME: dir }, platform: 'linux', managedDir, now: () => 1_000_000 });
  // The same folder under two roots: each root's answer, in either order — one root's is not kept for the other.
  const of = reader();
  assert.equal(of(cwd, on), true, 'the on root\'s user settings');
  assert.equal(of(cwd, off), false, 'the off root\'s, not the answer just kept for the on root');
  assert.equal(of(cwd, on), true, 'and back: the off root\'s answer is not kept for the on root either');
  const other = reader();
  assert.equal(other(cwd, off), false);
  assert.equal(other(cwd, on), true);
  assert.equal(other.size(), 2, 'one answer per root and folder');
  // No root named, or this process's own: its config folder, as before.
  assert.equal(of(cwd), false, 'no root: this process\'s own config folder');
  assert.equal(of(cwd, own), false);
  // The project's and the managed settings are read as before, whichever root.
  assert.equal(of(cwd, bare), true, 'no file names it: on, as Claude Code\'s default');
  assert.equal(of(strict, bare), false, 'a project file that names it turns it off when the root\'s user settings do not');
  assert.equal(of(strict, on), true, 'the root\'s user settings decide over the project\'s');
  fs.writeFileSync(path.join(managedDir, 'managed-settings.json'), JSON.stringify({ autoContinueAtUsageLimit: false }));
  assert.equal(reader()(cwd, on), false, 'a managed file outranks any root\'s user settings');
});

// ── Claude Code's deep-link handler (D89, design-truth §8.3) ─────────────────────────────────────────────────────────
// Whether the `claude-cli://` handler is registered on the tower's computer (not the browser's: review-truth 6), as its
// documents place it (deep-links.md, not measured): a settings file that turns registration off says `disabled`; Linux and
// macOS keep a handler file; Windows a registry key, asked of reg.exe in the Windows directory (D53) within 2 seconds —
// anything that fails there is `unknown`, never `missing`. Fake files, a fake `exists` and a fake `run`: nothing here
// reads this machine's settings or runs a program.
const HOME = '/home/dev';
const WIN = { SystemRoot: 'C:\\Windows', CLAUDE_CONFIG_DIR: 'C:\\Users\\dev\\.claude', USERPROFILE: 'C:\\Users\\dev' };
const linkBase = (map = {}, o = {}) => ({ env: { CLAUDE_CONFIG_DIR: CLAUDE, HOME }, platform: 'linux', read: files(map), list: () => [], exists: () => false, run: async () => { throw new Error('nothing runs here'); }, ...o });

test('deepLinkHandler on Linux: the handler file under $XDG_DATA_HOME/applications, else ~/.local/share/applications', async () => {
  const asked = [];
  const exists = (p) => { asked.push(p); return p === path.posix.join(HOME, '.local', 'share', 'applications', 'claude-code-url-handler.desktop'); };
  assert.equal(await deepLinkHandler(linkBase({}, { exists })), 'registered');
  assert.deepEqual(asked, ['/home/dev/.local/share/applications/claude-code-url-handler.desktop']);
  assert.equal(await deepLinkHandler(linkBase({}, { exists: () => false })), 'missing');
  const xdg = [];
  assert.equal(await deepLinkHandler(linkBase({}, { env: { CLAUDE_CONFIG_DIR: CLAUDE, HOME, XDG_DATA_HOME: '/data/me' }, exists: (p) => { xdg.push(p); return true; } })), 'registered');
  assert.deepEqual(xdg, ['/data/me/applications/claude-code-url-handler.desktop']);
  // A relative XDG_DATA_HOME is not one (the XDG spec ignores it): the default folder is asked instead.
  const rel = [];
  await deepLinkHandler(linkBase({}, { env: { CLAUDE_CONFIG_DIR: CLAUDE, HOME, XDG_DATA_HOME: 'data' }, exists: (p) => { rel.push(p); return false; } }));
  assert.deepEqual(rel, ['/home/dev/.local/share/applications/claude-code-url-handler.desktop']);
});

test('deepLinkHandler on macOS: the handler app in ~/Applications', async () => {
  const asked = [];
  const exists = (p) => { asked.push(p); return true; };
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'darwin', exists })), 'registered');
  assert.deepEqual(asked, ['/home/dev/Applications/Claude Code URL Handler.app']);
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'darwin', exists: () => false })), 'missing');
});

test('deepLinkHandler on Windows: reg.exe from %SystemRoot%\\System32 queries HKCU\\Software\\Classes\\claude-cli within 2 s; a failure there is unknown', async () => {
  const calls = [];
  const run = (status) => async (cmd, args, o) => { calls.push([cmd, args, o]); return { status }; };
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env: WIN, run: run(0) })), 'registered');
  assert.deepEqual(calls, [['C:\\Windows\\System32\\reg.exe', ['query', 'HKCU\\Software\\Classes\\claude-cli'], { timeoutMs: 2000 }]]);
  // reg.exe ends with 1 on any error, a key that is not there among them (reg /?): the status alone cannot tell that the
  // handler is missing, so it is not said — unknown, as any other failure (design-truth §8.3).
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env: WIN, run: run(1) })), 'unknown', 'exit 1 is any failure of reg query, not only a missing key');
  // Anything else is not an answer: another exit, none (a signal), a refusal to run or the time running out.
  for (const status of [2, null, undefined, 'x']) assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env: WIN, run: run(status) })), 'unknown', String(status));
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env: WIN, run: async () => { throw Object.assign(new Error('timed out'), { killed: true }); } })), 'unknown');
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env: WIN, run: () => { throw new Error('spawn EPERM'); } })), 'unknown', 'a run that throws before it starts');
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env: WIN, run: async () => null })), 'unknown');
  // No SystemRoot, or one that is no absolute Windows path: reg.exe is not looked for anywhere else (D53).
  const none = [];
  for (const env of [{ CLAUDE_CONFIG_DIR: WIN.CLAUDE_CONFIG_DIR }, { ...WIN, SystemRoot: 'Windows' }, { ...WIN, SystemRoot: '%SystemRoot%' }, { ...WIN, SystemRoot: '\\\\srv\\share' }, { ...WIN, SystemRoot: 'C:\\Win"dows' }]) {
    assert.equal(await deepLinkHandler(linkBase({}, { platform: 'win32', env, run: async (cmd) => { none.push(cmd); return { status: 0 }; } })), 'unknown', JSON.stringify(env));
  }
  assert.deepEqual(none, [], 'nothing ran');
  // Windows does not care about a variable's case; a plain object does.
  const lower = [];
  await deepLinkHandler(linkBase({}, { platform: 'win32', env: { SYSTEMROOT: 'D:\\WINDOWS' }, run: async (cmd) => { lower.push(cmd); return { status: 0 }; } }));
  assert.deepEqual(lower, ['D:\\WINDOWS\\System32\\reg.exe']);
});

test('deepLinkHandler: disableDeepLinkRegistration "disable" in a managed or the user\'s settings says disabled, the first that names it decides, and nothing is asked then', async () => {
  const never = { exists: () => { throw new Error('not asked'); }, run: async () => { throw new Error('not run'); } };
  assert.equal(await deepLinkHandler(linkBase({ [user]: { disableDeepLinkRegistration: 'disable' } }, never)), 'disabled');
  assert.equal(await deepLinkHandler(linkBase({ [managed]: { disableDeepLinkRegistration: 'disable' } }, never)), 'disabled');
  assert.equal(await deepLinkHandler(linkBase({ [dropIn('10-a.json')]: { disableDeepLinkRegistration: 'disable' } }, { ...never, list: () => ['10-a.json'] })), 'disabled', 'a managed drop-in');
  assert.equal(await deepLinkHandler(linkBase({ [user]: { disableDeepLinkRegistration: 'disable' } }, { ...never, platform: 'darwin' })), 'disabled');
  const winUser = path.join(WIN.CLAUDE_CONFIG_DIR, 'settings.json');
  assert.equal(await deepLinkHandler(linkBase({ [winUser]: { disableDeepLinkRegistration: 'disable' } }, { ...never, platform: 'win32', env: WIN, managedDir: '/no/managed' })), 'disabled');
  // Managed outranks the user's; a value that is not "disable" turns nothing off.
  assert.equal(await deepLinkHandler(linkBase({ [managed]: { disableDeepLinkRegistration: 'enable' }, [user]: { disableDeepLinkRegistration: 'disable' } }, { exists: () => true })), 'registered');
  assert.equal(await deepLinkHandler(linkBase({ [user]: { disableDeepLinkRegistration: true } }, { exists: () => true })), 'registered');
  // The key is the machine's: a project's settings are not read for it (no working folder is asked).
  const read = [];
  await deepLinkHandler(linkBase({}, { read: (file) => { read.push(file); return null; }, exists: () => true }));
  assert.deepEqual(read, [managed, user]);
});

test('deepLinkHandler never throws: a settings reader or an exists that fails says unknown', async () => {
  assert.equal(await deepLinkHandler(linkBase({}, { exists: () => { throw new Error('EACCES'); } })), 'unknown');
  assert.equal(await deepLinkHandler(linkBase({}, { read: () => { throw new Error('EIO'); } })), 'unknown');
  assert.equal(await deepLinkHandler(linkBase({}, { platform: 'freebsd', exists: () => true })), 'unknown', 'a platform Claude Code\'s documents do not place a handler on');
});

test('runQuiet, the run deepLinkHandler uses by default: a program\'s exit status, and a refusal when it cannot start or runs out of time', async () => {
  // Node itself stands in for reg.exe: the same on every platform CI runs.
  assert.deepEqual(await runQuiet(process.execPath, ['-e', 'process.exit(0)']), { status: 0 });
  assert.deepEqual(await runQuiet(process.execPath, ['-e', 'process.exit(1)']), { status: 1 });
  await assert.rejects(runQuiet(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 200 }), 'ended when its time ran out');
  await assert.rejects(runQuiet(path.join(tmpDir('centaur-no-reg-'), 'reg.exe'), ['query']), 'a program that is not there');
});

test('statusLineSettings: the refreshInterval each entry sets, a number, or null when it sets none (or not a number)', () => {
  const files = { '/c/settings.json': null };
  const read = (file) => files[file] ?? null;
  const env = { CLAUDE_CONFIG_DIR: '/c' };
  const got = (line) => { files[path.join('/c', 'settings.json')] = { statusLine: { type: 'command', command: 'centaur statusline', ...line } }; return statusLineSettings({ env, cwd: null, platform: 'linux', read, list: () => [] }).map((s) => s.refreshInterval); };
  assert.deepEqual(got({ refreshInterval: 5 }), [5]);
  assert.deepEqual(got({ refreshInterval: 10 }), [10]);
  assert.deepEqual(got({}), [null]);
  assert.deepEqual(got({ refreshInterval: '5' }), [null]);
  assert.deepEqual(got({ refreshInterval: Infinity }), [null]);
});
