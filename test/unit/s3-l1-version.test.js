// The hooks say which version they are (DOC-1 / ENV-1): a marketplace install keeps the copy it first cached while the
// tower runs from a checkout that moves on. The hook sends its package version on its /hook requests and in its
// SessionStart telemetry, never a body; doctor compares what the hooks reported with its own, and, where it reads the
// settings (--integrations), names a status line that runs a plugin-cache path no longer there. Display only: /hook
// carries no token, so anything local can claim any version (D16).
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
import { runDoctor, packageVersion } from '../../src/cli/doctor.js';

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

test('doctor: the newest session started under hooks of another version is a warning that names both and how to update', async () => {
  const d = await doctor(homeWith([[id(1), VERSION, 1000], [id(2), '0.0.9', 2000]]));
  const [c] = d.check('Hook version');
  assert.equal(c.level, 'warn');
  assert.ok(c.detail.includes('0.0.9') && c.detail.includes(VERSION), c.detail);
  assert.match(c.detail, /claude plugin update/);
  assert.match(c.detail, /\/reload-plugins/);
  assert.equal(d.status, 0, 'display only: it never fails doctor');
});

test('doctor: hooks from before the version was reported are named as older', async () => {
  const [c] = (await doctor(homeWith([[id(1), null, 1000]]))).check('Hook version');
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /no version/);
  assert.ok(c.detail.includes(VERSION));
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

// ── doctor --integrations: a status line whose plugin-cache path is gone ─────────────────────────────
async function integrationsWith(home, settings) {
  const claude = tmpDir('centaur-claude-');
  const user = path.join(claude, 'settings.json');
  const read = (file) => (file === user ? settings : null);
  const d = await doctor(home, { integrations: true }, { integrations: { env: { CLAUDE_CONFIG_DIR: claude, PATH: '' }, cwd: tmpDir('centaur-cwd-'), read } });
  return { ...d, user, named: (name) => d.out.integrations.checks.filter((c) => c.name === name) };
}

test('doctor --integrations: a status line that runs a plugin-cache path no longer on disk is named, with its file', async () => {
  const cache = tmpDir('centaur-cache-');
  const gone = path.join(cache, '.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', '0.0.9', 'bin', 'centaur.js');
  const d = await integrationsWith(homeWith([]), { statusLine: { type: 'command', command: `node '${gone}' statusline --rows 2` } });
  const [c] = d.named('Status line path');
  assert.equal(c.level, 'warn');
  assert.ok(c.detail.includes(gone) && c.detail.includes(d.user), c.detail);
  assert.match(c.detail, /centaur statusline --setup/);
  assert.equal(d.status, 0);
  assert.ok(d.out.checks.every((x) => x.name !== 'Status line path'), 'in the integrations section, never among doctor\'s own checks');
});

test('doctor --integrations: a plugin-cache path that is there, or a status line outside the cache, says nothing of the kind', async () => {
  const cache = tmpDir('centaur-cache-');
  const there = path.join(cache, '.claude', 'plugins', 'cache', 'centaur-tower', 'centaur', '0.1.0', 'bin', 'centaur.js');
  fs.mkdirSync(path.dirname(there), { recursive: true });
  fs.writeFileSync(there, '');
  assert.deepEqual((await integrationsWith(homeWith([]), { statusLine: { command: `node "${there}" statusline` } })).named('Status line path'), []);
  assert.deepEqual((await integrationsWith(homeWith([]), { statusLine: { command: 'node /opt/nowhere/bin/centaur.js statusline' } })).named('Status line path'), []);
  assert.deepEqual((await integrationsWith(homeWith([]), { theme: 'dark' })).named('Status line path'), []);
});
