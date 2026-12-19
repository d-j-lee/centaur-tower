// The hooks say which version they are (DOC-1 / ENV-1): a marketplace install keeps the copy it first cached while the
// tower runs from a checkout that moves on. The hook sends its package version on its /hook requests and in its
// SessionStart telemetry, never a body; doctor compares what the hooks reported with its own, and names a status line
// that runs a plugin-cache path no longer there. Display only: /hook carries no token, so anything local can claim any
// version (D16).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { handleHook, pluginVersion } from '../../src/hooks/hook.js';
import { runDoctor, packageVersion, hookVersionCheck } from '../../src/cli/doctor.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const SID = '66666666-aaaa-4bbb-8ccc-000000000006';

test('the hook\'s version is its package\'s, and doctor reads the same one without the hook\'s module', () => {
  assert.equal(pluginVersion(), VERSION);
  assert.equal(packageVersion(), VERSION);
});

test('every /hook request carries the hook\'s version in x-centaur-hook-version, and nothing else of it', async (t) => {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, version: req.headers['x-centaur-hook-version'], body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/hook/approval' ? { id: null, watching: false } : { directives: [], northStar: { text: '결제 모듈 리팩터링', source: 'human' }, watching: false, held: [] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => srv.close(r)));
  const state = new State(tmpDir('centaur-home-'));
  fs.writeFileSync(state.configFile(), JSON.stringify({ northStar: { onCompact: true } }));   // so that SessionStart(compact) asks
  state.writeTower({ pid: process.pid, port: srv.address().port });
  const run = (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state });
  await run({ hook_event_name: 'SessionStart', source: 'compact' });
  await run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git push --force origin main' } });
  assert.deepEqual(seen.map((s) => s.url), ['/hook/context', '/hook/approval']);
  for (const s of seen) {
    assert.equal(s.version, VERSION, s.url);
    assert.ok(!('version' in JSON.parse(s.body)) && !('v' in JSON.parse(s.body)), `${s.url}: the header, not the body`);
  }
});

test('SessionStart telemetry carries the version as v; other events do not', async () => {
  const state = new State(tmpDir('centaur-home-'));
  const run = (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state });
  await run({ hook_event_name: 'SessionStart', source: 'startup', model: 'claude-model-a' });
  await run({ hook_event_name: 'UserPromptSubmit', prompt: '비밀: sk-ant-xxxx' });
  await run({ hook_event_name: 'Stop' });
  const log = fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map((e) => [e.event, e.v]), [['SessionStart', VERSION], ['UserPromptSubmit', undefined], ['Stop', undefined]]);
  assert.ok(!JSON.stringify(log).includes('sk-ant'));
});

// ── doctor ───────────────────────────────────────────────────────────────────────────────────────
/** A state directory whose telemetry holds these session starts, oldest first: [session, version or null, ts]. */
function homeWith(starts) {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  for (const [id, v, ts] of starts) {
    const file = state.eventsFile(id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ ts, event: 'SessionStart', source: 'startup', model: null, ...(v === null ? {} : { v }) })}\n${JSON.stringify({ ts: ts + 1, event: 'Stop', again: false })}\n`);
    const when = new Date(Date.parse('2026-12-01T00:00:00Z') + ts);
    fs.utimesSync(file, when, when);
  }
  return home;
}

async function doctor(home, opts = {}, io = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('작업').end('끝')]);
  const lines = [];
  const log = console.log;
  console.log = (...args) => { lines.push(args.map(String).join(' ')); };
  let status;
  try { status = await runDoctor({ root: [root], home, json: true, ...opts }, io); } finally { console.log = log; }
  const out = JSON.parse(lines.join('\n'));
  return { status, out, check: (name) => out.checks.filter((c) => c.name === name) };
}
const id = (n) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`;

test('doctor: hooks of this version say so, and the check sits before the UI bundle', async () => {
  const d = await doctor(homeWith([[id(1), VERSION, 1000], [id(2), VERSION, 2000]]));
  const [c] = d.check('Hook version');
  assert.equal(c.level, 'ok');
  assert.ok(c.detail.includes(VERSION), c.detail);
  assert.equal(d.out.checks.at(-1).name, 'UI bundle');
  assert.equal(d.status, 0);
});

test('doctor: the newest session started under hooks older than this tower is a warning that names both and how to update the plugin', async () => {
  const d = await doctor(homeWith([[id(1), VERSION, 1000], [id(2), '0.0.9', 2000]]));
  const [c] = d.check('Hook version');
  assert.equal(c.level, 'warn');
  assert.ok(c.detail.includes('0.0.9') && c.detail.includes(VERSION), c.detail);
  assert.match(c.detail, /older than this tower/);
  assert.match(c.detail, /claude plugin update/);
  assert.match(c.detail, /\/reload-plugins/);
  assert.doesNotMatch(c.detail, /Release folder/, 'the folder doctor runs from is not the older side');
  assert.equal(d.status, 0, 'display only: it never fails doctor');
});

test('doctor: hooks newer than this tower name the downloaded folder as the older side — get the newer Release folder and restart the tower', async () => {
  const [major] = VERSION.split('.');
  const newer = `${Number(major) + 1}.0.0`;
  const d = await doctor(homeWith([[id(1), newer, 1000]]));
  const [c] = d.check('Hook version');
  assert.equal(c.level, 'warn');
  assert.ok(c.detail.includes(newer) && c.detail.includes(VERSION), c.detail);
  assert.match(c.detail, /newer than this tower/);
  assert.match(c.detail, /the tower, doctor and the status line/);
  assert.match(c.detail, /newer Release folder/);
  assert.match(c.detail, /restart the tower/);
  assert.doesNotMatch(c.detail, /claude plugin update|reload-plugins/, 'updating the plugin does not move the older side');
  assert.equal(d.status, 0, 'display only: it never fails doctor');
});

test('doctor: a hook version that cannot be compared says both remedies, since which side is older is not known', async () => {
  for (const odd of ['0.6.0-beta', 'v0.5.3', 'nightly']) {
    const [c] = (await doctor(homeWith([[id(1), odd, 1000]]))).check('Hook version');
    assert.equal(c.level, 'warn', odd);
    assert.match(c.detail, /cannot be compared/, odd);
    assert.match(c.detail, /claude plugin update/, odd);
    assert.match(c.detail, /newer Release folder/, odd);
  }
  // This checkout's own version unread (null): nothing can be compared either.
  const none = hookVersionCheck([{ ts: 1, v: '0.5.3' }], null);
  assert.equal(none.level, 'warn');
  assert.match(none.detail, /cannot be compared/);
  assert.match(none.detail, /claude plugin update/);
  assert.match(none.detail, /newer Release folder/);
});

test('doctor: a hook version planted with control characters is shown marked, never printed raw', () => {
  const c = hookVersionCheck([{ ts: 1, v: '9.9\u001b]0;pwned\u0007' }], VERSION);
  assert.equal(c.level, 'warn');
  assert.ok(!/[\u0000-\u001f\u007f]/.test(c.detail), JSON.stringify(c.detail));
});

test('doctor: hooks from before the version was reported are named as older', async () => {
  const [c] = (await doctor(homeWith([[id(1), null, 1000]]))).check('Hook version');
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /no version/);
  assert.ok(c.detail.includes(VERSION));
  assert.match(c.detail, /claude plugin update/);
  assert.doesNotMatch(c.detail, /Release folder/, 'hooks that report no version are older than reporting itself');
});

test('doctor: when the newest start is this version, earlier ones under another are told, not warned about', async () => {
  const [c] = (await doctor(homeWith([[id(1), '0.0.9', 1000], [id(2), null, 1500], [id(3), VERSION, 2000]]))).check('Hook version');
  assert.equal(c.level, 'ok');
  assert.match(c.detail, /0\.0\.9/);
  assert.match(c.detail, /\/reload-plugins/);
});

test('doctor: no session start seen, no line; only the sessions active last are read', async () => {
  assert.deepEqual((await doctor(homeWith([]))).check('Hook version'), []);
  // Twenty-five sessions: the five oldest, under an old version, are not among the twenty read.
  const starts = Array.from({ length: 25 }, (_, i) => [id(i + 1), i < 5 ? '0.0.1' : VERSION, (i + 1) * 1000]);
  const [c] = (await doctor(homeWith(starts))).check('Hook version');
  assert.equal(c.level, 'ok');
  assert.doesNotMatch(c.detail, /0\.0\.1/);
});

// ── doctor: a status line whose plugin-cache path is gone, or going (an orphaned version) ──────────────────
/**
 * doctor over a Claude Code root whose user settings are `settings`, with the home `~` names made here. With
 * --integrations, the project's settings in a working directory made here are `project`, and nothing else is read.
 */
async function statusLinesWith(settings, { integrations = false, project = null, user = tmpDir('centaur-user-'), env = {} } = {}) {
  const root = tmpDir('centaur-claude-');
  if (settings !== null) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
  const cwd = tmpDir('centaur-cwd-');
  const read = (file) => (file === path.join(cwd, '.claude', 'settings.json') ? project : file === path.join(root, 'settings.json') ? settings : null);
  // The environment doctor reads (CLAUDE_CODE_PLUGIN_CACHE_DIR): this test's, never this machine's.
  const io = { userHome: user, ...(integrations ? { integrations: { env: { CLAUDE_CONFIG_DIR: root, PATH: '', ...env }, cwd, read } } : { env }) };
  const d = await doctor(homeWith([]), { root: [root], integrations }, io);
  return { ...d, file: path.join(root, 'settings.json'), projectFile: path.join(cwd, '.claude', 'settings.json'), user, named: (name) => d.check(name) };
}
/** A plugin-cache path under `base`, made on disk when `made`. */
function cached(base, version, made) {
  const p = path.join(base, '.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', version, 'bin', 'centaur.js');
  if (made) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
  return p;
}

test('doctor: a status line that runs a plugin-cache path no longer on disk is named, with its file — without --integrations too', async () => {
  const gone = cached(tmpDir('centaur-cache-'), '0.0.9', false);
  for (const integrations of [false, true]) {
    const d = await statusLinesWith({ statusLine: { type: 'command', command: `node '${gone}' statusline --rows 2` } }, { integrations });
    const found = d.named('Status line path');
    assert.equal(found.length, 1, `once, among doctor's own checks (integrations: ${integrations})`);
    assert.equal(found[0].level, 'warn');
    assert.ok(found[0].detail.includes(gone) && found[0].detail.includes(d.file), found[0].detail);
    assert.match(found[0].detail, /centaur statusline --setup/);
    assert.equal(d.status, 0, 'display only');
    if (integrations) assert.ok(d.out.integrations.checks.every((x) => x.name !== 'Status line path'), 'not said twice');
  }
});

test('doctor: a path written from the home directory (~, $HOME, ${HOME}) is looked for there', async () => {
  const user = tmpDir('centaur-user-');
  cached(user, '0.1.0', true);
  const rel = (v) => ['.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', v, 'bin', 'centaur.js'].join('/');
  for (const lead of ['~', '$HOME', '${HOME}']) {
    const there = await statusLinesWith({ statusLine: { command: `node ${lead}/${rel('0.1.0')} statusline` } }, { user });
    assert.deepEqual(there.named('Status line path'), [], `${lead}: it is there`);
    const gone = await statusLinesWith({ statusLine: { command: `node ${lead}/${rel('0.0.9')} statusline` } }, { user });
    const [c] = gone.named('Status line path');
    assert.equal(c?.level, 'warn', `${lead}: ${JSON.stringify(gone.out.checks)}`);
    assert.ok(c.detail.includes(`${lead}/${rel('0.0.9')}`), `${lead}: named as written — ${c.detail}`);
  }
  // A variable it cannot know, or another user's home, is not guessed at.
  assert.deepEqual((await statusLinesWith({ statusLine: { command: `node $PLUGIN/${rel('0.0.9')} statusline` } }, { user })).named('Status line path'), []);
  assert.deepEqual((await statusLinesWith({ statusLine: { command: `node ~someone/${rel('0.0.9')} statusline` } }, { user })).named('Status line path'), []);
});

test('doctor --integrations: the other settings files are read too, each named once, in the integrations section', async () => {
  const cache = tmpDir('centaur-cache-');
  const [mine, theirs] = [cached(cache, '0.0.8', false), cached(cache, '0.0.9', false)];
  const d = await statusLinesWith({ statusLine: { command: `node ${mine} statusline` } }, { integrations: true, project: { statusLine: { command: `node ${theirs} statusline` } } });
  const own = d.named('Status line path');
  const shown = d.out.integrations.checks.filter((c) => c.name === 'Status line path');
  assert.deepEqual(own.map((c) => c.detail.includes(mine) && c.detail.includes(d.file)), [true], 'the user\'s settings, among doctor\'s own checks');
  assert.deepEqual(shown.map((c) => c.detail.includes(theirs) && c.detail.includes(d.projectFile)), [true], 'the project\'s, under Integrations, and the user\'s not again');
});

/** The marker Claude Code writes into a version directory an update or uninstall replaced (deleted 14 days later). */
const orphan = (bin) => { const dir = path.dirname(path.dirname(bin)); fs.writeFileSync(path.join(dir, '.orphaned_at'), '1796000000000'); return dir; };

test('doctor: a status line that runs a plugin version Claude Code marked orphaned is named — it runs the old code until the directory goes (C3)', async () => {
  for (const integrations of [false, true]) {
    const bin = cached(tmpDir('centaur-cache-'), '0.0.9', true);
    const dir = orphan(bin);
    const d = await statusLinesWith({ statusLine: { type: 'command', command: `node '${bin}' statusline --rows 2` } }, { integrations });
    const found = d.named('Status line path');
    assert.equal(found.length, 1, `once, among doctor's own checks (integrations: ${integrations}): ${JSON.stringify(d.out.checks)}`);
    assert.equal(found[0].level, 'warn');
    for (const said of [bin, d.file, dir, '.orphaned_at', '14 days', 'centaur statusline --setup']) assert.ok(found[0].detail.includes(said), `${said}: ${found[0].detail}`);
    assert.equal(d.status, 0, 'display only');
  }
  // A marker that is not a regular file is not one Claude Code wrote.
  const bin = cached(tmpDir('centaur-cache-'), '0.1.0', true);
  fs.mkdirSync(path.join(path.dirname(path.dirname(bin)), '.orphaned_at'));
  assert.deepEqual((await statusLinesWith({ statusLine: { command: `node "${bin}" statusline` } })).named('Status line path'), []);
});

test('doctor: CLAUDE_CODE_PLUGIN_CACHE_DIR names the plugins root — a status line under its cache is checked as one under ~/.claude/plugins/cache is (C3)', async () => {
  const pluginsRoot = path.join(tmpDir('centaur-elsewhere-'), 'cc-plugins');
  const under = (version, made) => {
    const p = path.join(pluginsRoot, 'cache', 'centaur-tower', 'centaur', version, 'bin', 'centaur.js');
    if (made) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
    return p;
  };
  const gone = under('0.0.9', false);
  const old = under('0.1.0', true);
  orphan(old);
  const fresh = under('0.2.0', true);
  for (const integrations of [false, true]) {
    for (const env of [{ CLAUDE_CODE_PLUGIN_CACHE_DIR: pluginsRoot }, { CLAUDE_CODE_PLUGIN_CACHE_DIR: `${pluginsRoot}${path.sep}` }]) {
      const at = async (bin) => (await statusLinesWith({ statusLine: { command: `node ${bin} statusline` } }, { integrations, env })).named('Status line path');
      const [g] = await at(gone);
      assert.ok(g?.detail.includes(gone) && /no longer there/.test(g.detail), `gone (integrations: ${integrations}): ${JSON.stringify(g)}`);
      const [o] = await at(old);
      assert.ok(o?.detail.includes('.orphaned_at'), `orphaned (integrations: ${integrations}): ${JSON.stringify(o)}`);
      assert.deepEqual(await at(fresh), [], 'the version in use');
    }
    // Without the variable, a path there is not one of Claude Code's caches: nothing is said of a cache. Its file is not
    // there, which statusLineVersion says (the status line shows nothing) — not that a plugin update moved it.
    const plain = (await statusLinesWith({ statusLine: { command: `node ${gone} statusline` } }, { integrations })).named('Status line path');
    assert.equal(plain.length, 1, JSON.stringify(plain));
    assert.match(plain[0].detail, /which is not there/);
    assert.doesNotMatch(plain[0].detail, /plugin updated|orphaned/);
    assert.deepEqual((await statusLinesWith({ statusLine: { command: `node ${fresh} statusline` } }, { integrations })).named('Status line path'), [], 'a file that is there');
  }
});

test('doctor: a plugin-cache path that is there, or a status line outside the cache whose file is there, or none, says nothing of the kind', async () => {
  const there = cached(tmpDir('centaur-cache-'), '0.1.0', true);
  assert.deepEqual((await statusLinesWith({ statusLine: { command: `node "${there}" statusline` } })).named('Status line path'), []);
  const outside = path.join(tmpDir('centaur-release-'), 'bin', 'centaur.js');
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, '');
  assert.deepEqual((await statusLinesWith({ statusLine: { command: `node "${outside}" statusline` } })).named('Status line path'), []);
  // Outside the cache and not there (a release folder deleted): test/unit/doctor-statusline.test.js.
  assert.equal((await statusLinesWith({ statusLine: { command: `node "${path.join(path.dirname(path.dirname(outside)), 'gone', 'bin', 'centaur.js')}" statusline` } })).named('Status line path').length, 1);
  assert.deepEqual((await statusLinesWith({ theme: 'dark' })).named('Status line path'), []);
  assert.deepEqual((await statusLinesWith(null)).named('Status line path'), []);
});

test('doctor: a Windows cache root names its path in any letter case, as Windows does (C3)', async () => {
  const { staleStatusLines } = await import('../../src/cli/doctor.js');
  const bin = 'D:\\CC\\Plugins\\cache\\centaur-tower\\centaur\\0.0.9\\bin\\centaur.js';
  const found = staleStatusLines([{ file: 'C:\\Users\\u\\.claude\\settings.json', scope: 'user', command: `node "${bin}" statusline` }],
    { exists: () => true, orphaned: (dir) => dir.toLowerCase() === 'd:\\cc\\plugins\\cache\\centaur-tower\\centaur\\0.0.9', home: 'C:\\Users\\u', cacheRoot: 'd:\\cc\\plugins' });
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.match(found[0].detail, /orphaned/);
  assert.match(found[0].detail, /while any plugin is still installed/, 'the cleanup runs only while a plugin is installed (Claude Code plugins/loading)');
});
