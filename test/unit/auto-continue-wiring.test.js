// Whether a session continues by itself after a usage limit is its Claude Code settings' to say (D87), and each live
// reader hands the index the settings reader: the tower (and the cockpit that hosts one), watch, snapshot, the cockpit's
// own reader. The demo does not: nobody knows its sessions' settings. These are the wiring sites no other test guards
// (W2 D11 seams F3). A session's user settings are those of the config root it was found under — the folder Claude Code
// ran it with — and each test here reads a root of its own (--root, D64) whose user settings turn the key on. This file
// also gives the process a HOME and a CLAUDE_CONFIG_DIR of its own, whose user settings turn it off: what the readers say
// comes from the session's root, not from this process's. It points the readers at a managed-settings folder of its own
// (useManagedSettingsDir): nothing here reads this machine's settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runTower } from '../../src/cli/tower.js';
import { runWatch } from '../../src/cli/watch.js';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import { useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import { setLang } from '../../web/js/i18n.js';

const MIN = 60_000;
const KEYS = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR'];
const was = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const home = tmpDir('centaur-userhome-');
const config = path.join(home, '.claude');
const managed = tmpDir('centaur-managed-');

test.before(() => {
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: false }));
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config });
  useManagedSettingsDir(managed);
});
test.after(() => {
  for (const k of KEYS) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
  useManagedSettingsDir(null);
  setLang('ko');
});

/**
 * An interactive session a five-hour limit stopped ten minutes ago, the reset two hours on, on the real clock (the live
 * readers read by it), with no registry entry: nothing says its process is gone. Two hours on is the next day late in
 * the evening, where the line gives the date too ("12/14 01:40", clockAt), so the tests accept both forms. It is found
 * under a config root of its own, whose user settings turn the key on.
 */
function limitedTree() {
  const f = fake({ start: Date.now() - 10 * MIN, cwd: path.join(home, 'shop-api') }).prompt('결제 고쳐줘').tool('Read', { file_path: path.join(home, 'shop-api', 'a.js') }, { text: 'x' });
  f.rateLimited('five_hour', f.clock + 2 * 60 * MIN);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: true }));
  return { f, root };
}

/** A stream that keeps what is written to it, as a terminal of `cols` would show it (no colour asked for). */
function sink(cols = 200) {
  let text = '';
  return { isTTY: false, columns: cols, rows: 40, write(s, cb) { text += s; cb?.(); return true; }, on() {}, off() {}, once() {}, get text() { return text; } };
}

test('the tower hands the index the settings reader: a limited interactive session says it continues by itself; the demo does not know (D87)', async () => {
  const { f, root } = limitedTree();
  const app = await runTower({ port: 0, root: [root], home: tmpDir('centaur-home-'), quiet: true, log: () => {} });
  try {
    assert.equal(typeof app.index.autoContinue, 'function');
    const row = app.index.overview().sessions.find((s) => s.id === f.id);
    assert.deepEqual([row.status.reason, row.status.auto], ['rate_limited', true]);
  } finally { await app.stop(); }
  const demo = await runTower({ port: 0, demo: true, home: tmpDir('centaur-home-'), quiet: true, log: () => {} });
  try {
    assert.equal(demo.index.autoContinue, null, 'the demo\'s sessions have no settings anyone knows');
  } finally { await demo.stop(); }
});

test('centaur watch hands its index the settings reader: the limited turn ends saying it continues on its own (D87)', async () => {
  const { f, root } = limitedTree();
  const out = sink();
  await runWatch({ root: [root], home: tmpDir('centaur-home-'), session: f.id, once: true, lang: 'en', color: false, out });
  assert.match(out.text, /continues on its own at (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d \(estimate\)/, out.text);
});

test('a snapshot\'s index is handed the settings reader: the limited session\'s row carries auto (D87)', async () => {
  const { f, root } = limitedTree();
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  const log = console.log; console.log = () => {};
  try { await runSnapshot({ root: [root], home: tmpDir('centaur-home-'), out, days: 100_000 }); } finally { console.log = log; }
  const data = JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(fs.readFileSync(out, 'utf8'))[1]);
  const row = data.overview.sessions.find((s) => s.id === f.id);
  assert.deepEqual([row.status.reason, row.status.auto], ['rate_limited', true]);
});

test('the live readers look for managed settings where the tests point them: a managed file there outranks the user\'s (D87)', async () => {
  // The root's user settings turn it on (limitedTree); a managed file in the folder this file gave turns it off, and
  // managed settings come first. The snapshot's reader reads it: the folder reached the reader no live code configures.
  const file = path.join(managed, 'managed-settings.json');
  fs.writeFileSync(file, JSON.stringify({ autoContinueAtUsageLimit: false }));
  try {
    const { f, root } = limitedTree();
    const out = path.join(tmpDir('centaur-out-'), 'snap.html');
    const log = console.log; console.log = () => {};
    try { await runSnapshot({ root: [root], home: tmpDir('centaur-home-'), out, days: 100_000 }); } finally { console.log = log; }
    const data = JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(fs.readFileSync(out, 'utf8'))[1]);
    const row = data.overview.sessions.find((s) => s.id === f.id);
    assert.deepEqual([row.status.reason, row.status.auto], ['rate_limited', undefined]);
  } finally { fs.rmSync(file, { force: true }); }
});

test('the cockpit\'s own reader hands its index the settings reader: the limited turn ends saying it continues on its own (D87)', async () => {
  const { f, root } = limitedTree();
  const out = sink();
  await runCockpit({ root: [root], home: tmpDir('centaur-home-'), out, inp: sink(), frame: true, color: false, lang: 'en', env: {}, session: f.id });
  assert.match(out.text, /continues on its own at (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d \(estimate\)/, out.text);
});
