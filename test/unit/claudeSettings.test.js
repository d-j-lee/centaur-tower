// src/store/claudeSettings.js: Claude Code's settings files, read as files. Where a status line is set (moved here from
// src/cli/integrations.js, which hands it on), and whether the settings let Claude Code wait for a usage limit and
// continue on its own (`autoContinueAtUsageLimit`, D87; docs, not measured: settings-reference.md). Fake files only:
// nothing here reads this machine's settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { autoContinueSetting, autoContinueReader, statusLineSettings, managedSettingsDir, readSettings, settingsFiles } from '../../src/store/claudeSettings.js';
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
