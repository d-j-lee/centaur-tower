// Round 4, server side: what the audit and the last round's skeptics still broke by running the
// tower — the HTTP surface, the desk, the state directory, the CLI, the hook runtime and redaction
// (defects V1–V11).
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, growth, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State, decodeText } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { runTower } from '../../src/cli/tower.js';
import { parseArgs, UsageError, OPTIONS } from '../../src/cli/args.js';
import { handleHook, towerOrigin } from '../../src/hooks/hook.js';
import { redact } from '../../src/core/redact.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const BIN = path.join(ROOT, 'bin', 'centaur.js');
const TOKEN = 'test-token-0123456789';
const MASK = '‹redacted›';
const SID = '44444444-aaaa-4bbb-8ccc-000000000004';
const FIRST = '결제 모듈을 리팩터링해줘. /charge 응답 형식은 유지.';
const push = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't9', tool_input: { command: 'git push --force origin main' } };
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? null;
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? '';

const one = () => [fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다')];

/** A tower over fabricated sessions, on a clock the test moves. `seed` runs on the state directory before the desk reads it. */
async function boot(t, build = one, { seed } = {}) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  const now = () => T0 + 10 * 60_000;
  const clock = { t: 5_000_000 };
  const state = new State(tmpDir('centaur-home-'), now);
  seed?.(state, sessions);
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const tower = createTower({ index, state, desk, webDir: WEB, token: TOKEN, clock: () => clock.t });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const port = tower.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const api = (p, init = {}) => fetch(base + p, { ...init, headers: { 'x-centaur-token': TOKEN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });
  const hook = (p, body, headers = {}) => fetch(base + p, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { 'x-centaur-hook': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...headers } });
  const watch = () => api('/api/presence', { method: 'POST', body: '{}' });
  const health = async () => (await api('/api/health')).json();
  return { root, base, port, api, hook, watch, health, clock, state, desk, index, sessions, tower };
}
/** One GET with the Host header the test chooses. */
const rawGet = (port, pathname, headers, host = '127.0.0.1') => new Promise((resolve, reject) => {
  const req = http.request({ host, port, path: pathname, headers }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject); req.end();
});
const gateRequest = (sessionId, extra = {}) => ({ sessionId, tool: 'Bash', command: 'git push -f origin main', rule: 'force-push', why: 'x', timeoutSec: 60, ...extra });

/** A Claude config directory holding one session, SID, with its transcript path. */
function project() {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app' }).prompt(FIRST).tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  return { root, transcript: path.join(root, 'projects', encodeCwd('/work/app'), `${SID}.jsonl`) };
}
/** A hook environment with no tower behind it. */
function home(config = null) {
  const dir = tmpDir('centaur-home-');
  const state = new State(dir);
  if (config) fs.writeFileSync(state.configFile(), typeof config === 'string' || Buffer.isBuffer(config) ? config : JSON.stringify(config));
  return { dir, state, ...project(), run: (input, s = state) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state: s }) };
}
/** A stand-in tower: `answer(req)` gives `[status, body]` for each request a hook makes. Every request is recorded. */
async function standIn(t, state, answer, address = '127.0.0.1') {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const record = { method: req.method, url: req.url, host: req.headers.host, body: body ? JSON.parse(body) : null };
      seen.push(record);
      const [status, payload] = answer(record);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise((resolve) => server.listen(0, address, resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  state.writeTower({ pid: process.pid, port: server.address().port, watchingAt: 0 });
  return { seen, port: server.address().port };
}
/** Runs `fn` and returns what it printed through console[method] instead of printing it. */
async function captured(method, fn) {
  const lines = [];
  const original = console[method];
  console[method] = (...args) => lines.push(args.map(String).join(' '));
  try { await fn(); } finally { console[method] = original; }
  return lines;
}
/** Every file under `dir` with its content — to show that something left the disk alone. */
function files(dir) {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
}
/** Runs the command line and returns how it ended. A run that does not end by itself is killed and reported as such. */
function cli(args, { cwd = tmpDir('centaur-cwd-'), input = '', env = {} } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: 'utf8', timeout: 20_000, env: { ...process.env, CENTAUR_HOME: tmpDir('centaur-home-'), CLAUDE_CONFIG_DIR: tmpDir('centaur-claude-'), ...env } });
  return { status: r.status, signal: r.signal, out: r.stdout, err: r.stderr, cwd };
}
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 15)); }
}
/** Replaces `object[name]` while `fn` runs. */
async function patched(object, name, replacement, fn) {
  const original = object[name];
  object[name] = replacement;
  try { return await fn(); } finally { object[name] = original; }
}

// ── V1: hooks reach the tower where it listens ───────────────────────────────────────────────────
test('V1: --host localhost binds 127.0.0.1 whatever the resolver answers, and tower.json records where the tower is reached', async (t) => {
  const { root } = project();
  // Windows answers "localhost" with ::1 first; 127.0.0.2 stands in for "not 127.0.0.1" on machines without IPv6.
  const lookup = dns.lookup;
  const elsewhere = (name, opts, cb) => {
    if (name !== 'localhost') return lookup(name, opts, cb);
    const done = typeof opts === 'function' ? opts : cb;
    return process.nextTick(() => (opts?.all ? done(null, [{ address: '127.0.0.2', family: 4 }]) : done(null, '127.0.0.2', 4)));
  };
  const app = await patched(dns, 'lookup', elsewhere, () => runTower({ host: 'localhost', port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true }));
  t.after(() => app.stop());
  assert.equal(app.tower.server.address().address, '127.0.0.1');
  assert.deepEqual([app.state.towerAlive().host, app.state.towerAlive().port], ['127.0.0.1', app.port]);

  const wide = await runTower({ host: '0.0.0.0', port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true });
  t.after(() => wide.stop());
  assert.equal(wide.state.towerAlive().host, '127.0.0.1', 'a wildcard address is reached over loopback');
});

test('V1 hook: the address in tower.json is used only when it is an IP literal — never a name', () => {
  const origin = (host, port = 7373) => towerOrigin({ port, host });
  assert.equal(origin(undefined), 'http://127.0.0.1:7373', 'a record written by an older tower');
  assert.equal(origin('127.0.0.1'), 'http://127.0.0.1:7373');
  assert.equal(origin('192.0.2.2'), 'http://192.0.2.2:7373');
  assert.equal(origin('::1'), 'http://[::1]:7373');
  assert.equal(origin('2001:db8::7'), 'http://[2001:db8::7]:7373');
  for (const name of ['localhost', 'evil.example.com', '127.0.0.1.evil.example.com', '127.0.0.1@evil.example.com', '192.0.2.2/x', '[::1]', '::1%eth0', '', ' 192.0.2.2', 5, null, {}, ['192.0.2.2']]) {
    assert.equal(origin(name), 'http://127.0.0.1:7373', JSON.stringify(name));
  }
  for (const port of ['7373@evil.example.com', '7373/x', 0, -1, 70_000, 1.5, null, undefined, '7373']) assert.equal(towerOrigin({ host: '127.0.0.1', port }), null, `port ${JSON.stringify(port)}`);
  assert.equal(towerOrigin(null), null);
});

test('V1 hook: a tower.json that names a host is not followed there', async (t) => {
  const e = home();
  const tower = await standIn(t, e.state, () => [200, { id: null, watching: false }]);
  e.state.writeTower({ pid: process.pid, port: tower.port, host: 'evil.example.com', watchingAt: 0 });
  assert.equal(decision(await e.run(push)), 'ask');
  assert.deepEqual(tower.seen.map((r) => [r.url, r.host]), [['/hook/approval', `127.0.0.1:${tower.port}`]]);
});

test('V1: a tower started on another address is reached by its hooks there', async (t) => {
  const { root } = project();
  const dir = tmpDir('centaur-home-');
  let app;
  try { app = await runTower({ host: '127.0.0.2', port: 0, home: dir, root: [root], quiet: true }); } catch (err) {
    if (err.code === 'EADDRNOTAVAIL') { t.skip('127.0.0.2 is not an address of this machine'); return; }
    throw err;
  }
  t.after(() => app.stop());
  assert.equal(app.state.towerAlive().host, '127.0.0.2');
  await assert.rejects(fetch(`http://127.0.0.1:${app.port}/`), 'nothing listens on 127.0.0.1');
  const run = (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state: new State(dir) });
  const d = app.desk.queueDirective(SID, '테스트부터 돌려줘');
  const out = await run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } });
  assert.ok(out?.hookSpecificOutput.additionalContext.includes(`[centaur:directive:${d.id}]`), 'the directive was delivered');
  app.desk.markWatching();
  const pending = run(push);
  await waitFor(() => app.desk.pendingApprovals().length === 1);
  app.desk.decideApproval(app.desk.pendingApprovals()[0].id, 'deny', '메인 브랜치입니다');
  assert.equal(decision(await pending), 'deny');
  await app.stop();

  // Started by a name, the tower is still reached by the address the name turned out to be.
  const lookup = dns.lookup;
  const named = (name, opts, cb) => (name === 'tower.internal' ? process.nextTick(() => (typeof opts === 'function' ? opts : cb)(null, opts?.all ? [{ address: '127.0.0.2', family: 4 }] : '127.0.0.2', 4)) : lookup(name, opts, cb));
  const byName = await patched(dns, 'lookup', named, () => runTower({ host: 'tower.internal', port: 0, home: dir, root: [root], quiet: true }));
  t.after(() => byName.stop());
  assert.equal(byName.state.towerAlive().host, '127.0.0.2');
  const again = byName.desk.queueDirective(SID, '이름으로 띄운 관제탑');
  assert.ok((await run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'npm test' } }))?.hookSpecificOutput.additionalContext.includes(again.id), 'the hook was answered at the address it used');
});

// ── V2: --open does not put the token in a process's arguments ──────────────────────────────────
// Since D32 neither does the printed link: links carry one-time tickets, and /open/<nonce> is gone. With --open the
// launcher holds the only ticket: the terminal prints the address bare, so no live ticket waits in the scrollback.
test('V2: --open hands the browser launcher a one-time ticket link without the token; the terminal prints the address without a ticket', async (t) => {
  const { root } = project();
  const launched = [];
  const told = [];
  let app;
  const printed = (await captured('log', async () => { app = await runTower({ open: true, launch: (url) => launched.push(url), log: (line) => told.push(line), port: 0, home: tmpDir('centaur-home-'), root: [root] }); })).join('\n');
  t.after(() => app.stop());
  assert.equal(launched.length, 1);
  assert.ok(!launched[0].includes(app.token) && !launched[0].includes('token='), launched[0]);
  assert.match(launched[0], new RegExp(`^http://127\\.0\\.0\\.1:${app.port}/#ticket=[A-Za-z0-9_-]{32}$`));
  assert.ok(!printed.includes(app.token), 'the terminal never shows the token');
  assert.ok(!printed.includes('ticket='), 'the terminal shows no ticket: the launcher holds the only one');
  assert.ok(printed.includes(`open    ${app.base}/ `), 'the terminal shows the address');

  const ticket = launched[0].split('#ticket=')[1];
  const claim = () => fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } });
  const first = await claim();
  assert.deepEqual([first.status, (await first.json()).token, first.headers.get('cache-control')], [200, app.token, 'no-store']);
  const again = await claim();
  assert.deepEqual([again.status, (await again.json()).code], [410, 'ticket_used'], 'the ticket works once');
  assert.ok(told.some((line) => /link was opened again/.test(line)), 'and a second claim is an alarm on the tower console');
  assert.equal((await fetch(`${app.base}/open/${ticket}`, { redirect: 'manual' })).status, 404, 'the old hand-off address is gone');
  assert.equal((await fetch(`${app.base}/open/`, { redirect: 'manual' })).status, 404);

  const quiet = [];
  const closed = await runTower({ launch: (url) => quiet.push(url), port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true });
  t.after(() => closed.stop());
  assert.deepEqual(quiet, [], 'without --open nothing is launched');
});

test('V2: the launcher\'s ticket is forgotten after 30 seconds, is claimed only by POST, and the claim obeys the Host check', async (t) => {
  const { tower, base, port, clock } = await boot(t);
  const claim = (ticket) => fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } });
  const late = tower.auth.mintTicket('page', { ttlMs: 30_000, by: 'launcher' }).ticket;
  assert.match(late, /^[A-Za-z0-9_-]{32}$/);
  clock.t += 30_001;
  assert.equal((await claim(late)).status, 410);

  const fresh = tower.auth.mintTicket('page', { ttlMs: 30_000, by: 'launcher' }).ticket;
  assert.notEqual(fresh, late);
  const foreign = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/claim', method: 'POST', headers: { host: 'evil.example.com', 'x-centaur-ticket': fresh } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(foreign, 403);
  assert.equal((await fetch(`${base}/api/claim`, { headers: { 'x-centaur-ticket': fresh } })).status, 401, 'a GET is not a claim');
  clock.t += 29_000;
  const res = await claim(fresh);
  assert.deepEqual([res.status, (await res.json()).token], [200, TOKEN]);
  assert.equal(tower.auth.mintTicket('page').ticket === tower.auth.mintTicket('page').ticket, false, 'every launch gets its own');
});

// ── V3: the command line says what it does not understand ───────────────────────────────────────
test('V3 parseArgs: an option or a positional the command does not have is an error that names it', () => {
  const spec = { booleans: ['open', 'auth'], values: ['port', 'root', 'allow-host'], repeatable: ['root', 'allow-host'] };
  assert.deepEqual(parseArgs(['--port', '7400', '--open', '--no-auth', '--root=a', '--root', 'b', '--allow-host', 'x.example'], spec), { _: [], port: '7400', open: true, auth: false, root: ['a', 'b'], allowHost: ['x.example'] });
  const refused = (argv, named) => assert.throws(() => parseArgs(argv, spec), (err) => { assert.ok(err instanceof UsageError, String(err)); assert.ok(err.message.includes(named), err.message); return true; });
  refused(['--prot', '7415'], '--prot');
  refused(['--port', '7400', 'extra'], 'extra');
  refused(['-p', '7400'], '-p');
  refused(['--no-port'], '--no-port');
  refused(['--open=maybe', '--verbose'], '--verbose');
  refused(['--port'], '--port');
  assert.deepEqual(parseArgs(['--anything', 'goes', 'here'], { booleans: ['x'] }), { _: ['here'], anything: 'goes' }, 'without a list of values nothing is refused, as before');
});

test('V3 parseArgs: every command lists its options, and --allow-host may be repeated', () => {
  assert.deepEqual(Object.keys(OPTIONS).sort(), ['brief', 'cockpit', 'demo', 'doctor', 'glance', 'snapshot', 'statusline', 'tower', 'watch']);
  assert.deepEqual(parseArgs(['--host', '0.0.0.0', '--allow-host', 'a.example', '--allow-host', 'b.example', '--root', 'r', '--home', 'h', '--days', '7', '--port', '1', '--open', '--no-auth'], OPTIONS.tower),
    { _: [], host: '0.0.0.0', allowHost: ['a.example', 'b.example'], root: ['r'], home: 'h', days: '7', port: '1', open: true, auth: false });
  assert.deepEqual(parseArgs(['--out', 'x.html', '--session', 's', '--demo', '--no-redact', '--redact-emails', '--no-csp', '--fragment'], OPTIONS.snapshot),
    { _: [], out: 'x.html', session: 's', demo: true, redact: false, redactEmails: true, csp: false, fragment: true });
  assert.deepEqual(parseArgs(['--json', '--root', 'r', '--home', 'h'], OPTIONS.doctor), { _: [], json: true, root: ['r'], home: 'h' });
  assert.deepEqual(parseArgs(['--session', 'abc', '--all', '--once', '--lang', 'en', '--no-color', '--no-bell', '--root', 'r'], OPTIONS.watch),
    { _: [], session: 'abc', all: true, once: true, lang: 'en', color: false, bell: false, root: ['r'] });
  assert.throws(() => parseArgs(['--out', 'x.html'], OPTIONS.tower), UsageError);
  assert.throws(() => parseArgs(['--port', '1'], OPTIONS.snapshot), UsageError);
});

test('V3: -h or --help anywhere prints the help and does nothing else', () => {
  for (const args of [['snapshot', '-h'], ['snapshot', '--out', 'x.html', '--help'], ['tower', '-h'], ['tower', '--port', '0', '--help'], ['demo', '--help'], ['doctor', '--help'], ['doctor', '-h', '--json'], ['watch', '--help'], ['watch', '--demo', '-h']]) {
    const r = cli(args);
    assert.deepEqual([r.status, r.signal, r.err], [0, null, ''], args.join(' '));
    assert.match(r.out, /^centaur — /, args.join(' '));
    assert.match(r.out, /Usage\n {2}centaur tower/);
    assert.deepEqual(fs.readdirSync(r.cwd), [], `${args.join(' ')} wrote nothing`);
  }
});

test('V3: a mistyped option or a stray argument stops the command with one line and exit code 2', () => {
  for (const [args, named] of [[['demo', '--prot', '7415'], '--prot'], [['tower', '--bogus'], '--bogus'], [['snapshot', 'extra'], 'extra'], [['snapshot', '-o', 'x.html'], '-o'], [['doctor', '--jsno'], '--jsno'], [['demo', '--port'], '--port']]) {
    const r = cli(args);
    assert.deepEqual([r.status, r.out], [2, ''], `${args.join(' ')}: ${r.err}`);
    assert.ok(r.err.includes(named), r.err);
    assert.equal(r.err.trim().split('\n').length, 1, r.err);
    assert.deepEqual(fs.readdirSync(r.cwd), []);
  }
  // Asked for help in place of an event name, the hook entry point prints the help and reads nothing (Claude Code always names the event).
  for (const flag of ['-h', '--help']) {
    const home = tmpDir('centaur-home-');
    const help = cli(['hook', flag], { input: '{"session_id":', env: { CENTAUR_HOME: home } });
    assert.deepEqual([help.status, help.err], [0, ''], `hook ${flag}`);
    assert.match(help.out, /^centaur — /, `hook ${flag}`);
    assert.deepEqual(fs.readdirSync(home), [], `hook ${flag} read no event and logged no error`);
  }
  const hook = cli(['hook', 'Stop', '--help', '--bogus'], { input: JSON.stringify({ session_id: SID }) });
  assert.deepEqual([hook.status, hook.out, hook.err], [0, '', ''], 'the hook entry point is left alone: it never fails a session');
  const unknown = cli(['frobnicate', '--help']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.err, /unknown command: frobnicate/);
});

// ── V4: a tower that listens beyond loopback can be addressed ───────────────────────────────────
const twoInterfaces = () => ({
  lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }, { address: '::1', family: 'IPv6', internal: true }],
  eth0: [{ address: '192.0.2.7', family: 'IPv4', internal: false }, { address: '2001:db8::7', family: 'IPv6', internal: false }],
});

test('V4: on a wildcard address the tower answers to this machine\'s addresses and to names given with --allow-host, and a refusal says how to allow a name', async (t) => {
  const { root } = project();
  let app;
  const printed = (await captured('log', () => patched(os, 'networkInterfaces', twoInterfaces, async () => {
    app = await runTower({ host: '0.0.0.0', allowHost: ['Tower.Example-Proxy.dev'], port: 0, home: tmpDir('centaur-home-'), root: [root] });
  }))).join('\n');
  t.after(() => app.stop());
  const status = async (host) => (await rawGet(app.port, '/', { host })).status;
  assert.deepEqual([await status(`192.0.2.7:${app.port}`), await status(`[2001:db8::7]:${app.port}`), await status('tower.example-proxy.dev'), await status(`TOWER.example-proxy.dev:${app.port}`), await status(`127.0.0.1:${app.port}`), await status('localhost')],
    [200, 200, 200, 200, 200, 200]);
  const refused = await rawGet(app.port, '/api/overview', { host: `evil.example.com:${app.port}`, 'x-centaur-token': app.token });
  assert.equal(refused.status, 403);
  const { error } = JSON.parse(refused.text);
  assert.ok(error.includes('evil.example.com') && error.includes('--allow-host evil.example.com'), error);
  assert.equal(await status(`0.0.0.0:${app.port}`), 403, 'the wildcard itself is not a name anybody is addressed by');

  assert.match(printed, /! listening beyond loopback — anyone who can reach port \d+ and has the link can read your transcripts and steer your sessions\./);
  assert.ok(printed.includes(`http://192.0.2.7:${app.port}/`), 'an address the tower can be reached at from outside is shown');
});

test('V4: --allow-host adds a name to a loopback tower too, and a refusal never echoes more than a host name', async (t) => {
  const { root } = project();
  let app;
  const printed = (await captured('log', async () => { app = await runTower({ allowHost: ['tunnel.example.dev', 'Proxy.Example.dev:8443', '[2001:db8::9]:8443'], port: 0, home: tmpDir('centaur-home-'), root: [root] }); })).join('\n');
  t.after(() => app.stop());
  assert.ok(!printed.includes('beyond loopback'));
  for (const host of ['tunnel.example.dev', 'proxy.example.dev:8443', 'proxy.example.dev', '[2001:db8::9]:8443']) assert.equal((await rawGet(app.port, '/', { host })).status, 200, host);
  assert.equal((await rawGet(app.port, '/', { host: 'other.example.dev' })).status, 403);
  const weird = await rawGet(app.port, '/', { host: `${'a'.repeat(300)}.example.com` });
  assert.equal(weird.status, 403);
  assert.ok(JSON.parse(weird.text).error.length < 300, 'a long Host header is not echoed whole');
  const odd = JSON.parse((await rawGet(app.port, '/', { host: 'evil.example.com;rm -rf' })).text).error;
  assert.ok(!odd.includes('--allow-host evil'), `no command to paste is offered for a name that is not a host name: ${odd}`);
});

// ── V5: a policy file with a byte-order mark; an unusable policy is visible ─────────────────────
const POLICY = { gate: { timeoutSec: 30, extraRules: [{ id: 'prod-deploy', tool: 'Bash', pattern: 'deploy\\.sh\\s+prod' }] } };
const utf8Bom = (text) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
const utf16Bom = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

test('V5 state: text is decoded by its byte-order mark', () => {
  assert.equal(decodeText(Buffer.from('{"a":"가"}')), '{"a":"가"}');
  assert.equal(decodeText(utf8Bom('{"a":"가"}')), '{"a":"가"}');
  assert.equal(decodeText(utf16Bom('{"a":"가"}\r\n')), '{"a":"가"}\r\n');
  assert.equal(decodeText(Buffer.alloc(0)), '');
});

test('V5: a policy saved with a byte-order mark is the policy — for the tower, the hook and doctor alike', async (t) => {
  const text = JSON.stringify(POLICY, null, 2).replace(/\n/g, '\r\n');
  for (const [name, bytes] of [['UTF-8 with BOM', utf8Bom(text)], ['UTF-16LE with BOM', utf16Bom(text)]]) {
    const e = home(bytes);
    assert.deepEqual([e.state.config().gate.extraRules.length, e.state.config().gate.timeoutSec, e.state.configProblems()], [1, 30, []], name);
    const tower = await standIn(t, e.state, () => [200, { id: null, watching: false }]);
    const out = await e.run({ ...push, tool_input: { command: './deploy.sh prod' } });
    assert.equal(decision(out), 'ask', name);
    assert.equal(tower.seen[0].body.rule, 'prod-deploy', name);
    const doctor = cli(['doctor', '--json'], { env: { CENTAUR_HOME: e.dir } });
    const checks = JSON.parse(doctor.out).checks.filter((c) => c.name === 'Policy');
    assert.deepEqual(checks.map((c) => c.level), ['ok'], `${name}: ${JSON.stringify(checks)}`);
    assert.match(checks[0].detail, /1 of your own/, name);
  }
  // The other small state files are read the same way.
  const st = new State(tmpDir('centaur-home-'));
  fs.mkdirSync(st.sessionDir('s1'), { recursive: true });
  fs.writeFileSync(path.join(st.sessionDir('s1'), 'inbox.json'), utf8Bom('{"pending":2}'));
  assert.equal(st.inboxCount('s1'), 2);
});

test('V5: /api/health lists what is wrong with the policy file', async (t) => {
  const { health, state } = await boot(t);
  assert.deepEqual((await health()).policy, { problems: [] });
  fs.writeFileSync(state.configFile(), '{ "gate": { "enabled": false, }, }');
  const broken = (await health()).policy;
  assert.equal(broken.problems.length, 1);
  assert.match(broken.problems[0], /not valid JSON/);
  fs.writeFileSync(state.configFile(), JSON.stringify({ gate: { disable: 'publish', colour: 'red' } }));
  assert.equal((await health()).policy.problems.length, 2);
});

test('V5: the tower prints one warning per policy problem when it starts', async (t) => {
  const { root } = project();
  const start = async (config, opts = {}) => {
    const dir = tmpDir('centaur-home-');
    if (config !== null) fs.writeFileSync(path.join(dir, 'config.json'), config);
    let app;
    const printed = await captured('log', async () => { app = await runTower({ port: 0, home: dir, root: [root], ...opts }); });
    t.after(() => app.stop());
    return printed.join('\n').split('\n').filter((line) => /^\s*! policy/.test(line));
  };
  assert.deepEqual(await start(null), []);
  assert.deepEqual(await start(JSON.stringify(POLICY)), []);
  const broken = await start('{ "gate": ');
  assert.equal(broken.length, 1);
  assert.match(broken[0], /not valid JSON/);
  assert.equal((await start(JSON.stringify({ theme: 'dark', gate: { disable: 'publish' } }))).length, 2);
  assert.deepEqual(await start('{ "gate": ', { quiet: true }), []);
});

// ── V6: a full state volume ─────────────────────────────────────────────────────────────────────
/** While `fn` runs, no new file can be written under `dir` — existing files can still be overwritten, as on a full volume. */
function withFullVolume(dir, fn) {
  const real = fs.writeFileSync;
  const full = (file, ...rest) => {
    if (typeof file === 'string' && file.startsWith(dir) && !fs.existsSync(file)) {
      fs.closeSync(fs.openSync(file, 'w'));     // the name is created; the data does not fit
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    return real(file, ...rest);
  };
  return patched(fs, 'writeFileSync', full, fn);
}
const leftovers = (dir) => Object.keys(files(dir)).filter((f) => f.endsWith('.tmp'));

test('V6 state: when no new file can be written, the heartbeat overwrites tower.json in place, leaves no temporary file, and remembers why', async () => {
  const now = { t: 1_000_000 };
  const st = new State(tmpDir('centaur-home-'), () => now.t);
  assert.deepEqual(st.writeHealth(), { writable: true, lastError: null });
  st.writeTower({ pid: process.pid, port: 7399, host: '127.0.0.1', watchingAt: 0 });
  await withFullVolume(st.home, () => {
    for (let beat = 0; beat < 3; beat += 1) { now.t += 5000; st.writeTower({ pid: process.pid, port: 7399, host: '127.0.0.1', watchingAt: now.t }); }
    assert.deepEqual([st.towerAlive()?.heartbeatAt, st.towerAlive()?.watchingAt], [now.t, now.t], 'the tower still reads as running');
    assert.deepEqual(leftovers(st.home), []);
    const health = st.writeHealth();
    assert.equal(health.writable, false);
    assert.match(health.lastError, /tower\.json.*ENOSPC/);
    // Nothing else can be written either, and that leaves no litter behind.
    assert.throws(() => st.write('s1', 'meta', { prompts: 1 }), /ENOSPC/);
    assert.deepEqual(leftovers(st.home), []);
  });
  now.t += 5000;
  st.writeTower({ pid: process.pid, port: 7399, host: '127.0.0.1', watchingAt: 0 });
  assert.deepEqual([st.writeHealth(), st.towerAlive().heartbeatAt], [{ writable: true, lastError: null }, now.t], 'once a write works again the failure is over');
});

test('V6 state: a shorter record written in place leaves no tail of the longer one', async () => {
  const st = new State(tmpDir('centaur-home-'));
  st.writeTower({ pid: process.pid, port: 7399, host: '2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff', watchingAt: 1_700_000_000_000, demo: false });
  await withFullVolume(st.home, () => st.writeTower({ pid: process.pid, port: 7399, host: '::1', watchingAt: 0 }));
  assert.equal(st.towerAlive().host, '::1');
});

test('V6: /api/health says whether the state directory can be written', async (t) => {
  const { health, state } = await boot(t);
  assert.deepEqual((await health()).state, { writable: true, lastError: null });
  state.writeTower({ pid: process.pid, port: 1, watchingAt: 0 });
  await withFullVolume(state.home, async () => {
    state.writeTower({ pid: process.pid, port: 1, watchingAt: 0 });
    const reported = (await health()).state;
    assert.equal(reported.writable, false);
    assert.match(reported.lastError, /ENOSPC/);
  });
});

test('V6: with the volume full the running tower keeps its heartbeat fresh, so a matched command is still asked about', async (t) => {
  const { root } = project();
  const dir = tmpDir('centaur-home-');
  const app = await runTower({ port: 0, home: dir, root: [root], quiet: true, heartbeatMs: 40 });
  t.after(() => app.stop());
  const before = app.state.towerAlive().heartbeatAt;
  await withFullVolume(dir, async () => {
    await waitFor(() => app.state.towerAlive()?.heartbeatAt > before + 100);
    assert.deepEqual(leftovers(dir), []);
    const out = await handleHook({ session_id: SID, cwd: '/work/app', ...push }, { state: new State(dir) });
    assert.equal(decision(out), 'ask');
    assert.equal((await (await fetch(`${app.base}/api/health`, { headers: { 'x-centaur-token': app.token } })).json()).state.writable, false);
  });
});

// ── V7: redaction ───────────────────────────────────────────────────────────────────────────────
const masks = (cases) => {
  for (const [text, want] of cases) {
    assert.equal(redact(text), want);
    assert.equal(redact(want), want, `masking twice changes nothing: ${want}`);
  }
};
const keeps = (texts) => { for (const text of texts) assert.equal(redact(text), text); };

test('V7a: under a credential key only an exact placeholder is spared', () => {
  masks([
    ['password=$ecret!Pass#1', `password=${MASK}`],
    ['password=<Tr0ub4dor&3>', `password=${MASK}`],
    ['{"password": "<Tr0ub4dor&3>"}', `{"password": "${MASK}"}`],
    ['TOKEN=$1$salt$abcdefgh', `TOKEN=${MASK}`],
    ['password=${DB_PASS}x9!secret', `password=${MASK}`],
    ['api_key=%APPDATA%-real-key-123', `api_key=${MASK}`],
    ['secret={{vault}}-and-then-some', `secret=${MASK}`],
    ['token=xxxx-real-token-xxxx', `token=${MASK}`],
    ['password=***hunter2***', `password=${MASK}`],
    ['password=.....hunter2', `password=${MASK}`],
    ['curl -u admin:<S3cret&Pass> https://x', `curl -u admin:${MASK} https://x`],
    ['postgres://admin:$ecret!Pass@db.internal/prod', `postgres://admin:${MASK}@db.internal/prod`],
  ]);
  keeps([
    'password=$DB_PASSWORD', 'password=${DB_PASSWORD}', 'password=${DB_PASSWORD:-}', 'token: ${{ secrets.DEPLOY_TOKEN }}', 'token: ${{secrets.DEPLOY_TOKEN}}',
    'password=$(cat /run/secrets/db)', 'export API_TOKEN="$(pass show api/token)"', 'password=%DB_PASSWORD%', 'secret: {{vault_secret}}',
    '"token": "<token>"', 'api_key=<your-api-key>', '{"password": "<your password here>"}', 'password=<비밀번호>', 'api_key=<API.KEY_v2>',
    'password=xxxxxxxx', 'password=XXXXXXXX', 'password=********', '{"api_key": "..."}', '{"api_key": "…"}', 'password=<redacted>', `password=${MASK}`,
  ]);
});

test('V7b: counters, JSON literals, uid:gid pairs and the punctuation after a value are left alone', () => {
  keeps([
    '{"max_tokens": 200000, "model": "x"}', '"input_tokens": 12345', '{"usage": {"input_tokens": 1234567, "cache_read_input_tokens": 7654321, "output_tokens": 1000000}}',
    'max_tokens=200000', 'client.messages.create(max_tokens=1000000, model="x")', 'llm --max-tokens 200000 --model x', 'MAX_TOKENS: 1000000', '"maxTokens": "unlimited"',
    '{"password_min_length": 123456, "token_ttl_ms": 3600000, "store_password": false, "refresh_token": null, "use_secret": true}', 'token_count: 1234567',
    'docker run --user www-data:www-data img', 'docker run --user 1000:1000 img', 'docker run -u www-data:www-data img', 'chown user:group file', 'chown -R www-data:www-data /var/www',
    'sudo -u deploy:deploy ./run.sh', 'git push -u origin feature:main', 'rsync -uav build/ deploy:/srv/app',
    'login(password=get_password(vault))',     // a call is code, not a credential (round 5, S3b); this row used to expect the mask
  ]);
  masks([
    ['{"api_key": abcd1234efgh5678, "n": 1}', `{"api_key": ${MASK}, "n": 1}`],
    ['foo(password=abc123456)', `foo(password=${MASK})`],
    ['const password = req.body.password;', `const password = ${MASK};`],
    ['{token: abc123def456}', `{token: ${MASK}}`],
    ['[token=abc123def456]', `[token=${MASK}]`],
    ['set `API_KEY=abcd1234efgh` first', `set \`API_KEY=${MASK}\` first`],
    ['The token=abc123def456, then retry.', `The token=${MASK}, then retry.`],
    ['It failed with password=hunter2hunter2.', `It failed with password=${MASK}.`],
    ['PASSWORD=12345678', `PASSWORD=${MASK}`],
    ['{"password": "12345678"}', `{"password": "${MASK}"}`],
    ['docker run --user admin:hunter2 -e URL=https://x img', `docker run --user admin:${MASK} -e URL=https://x img`],
    ['I ran (curl -u admin:hunter2), then mysql -phunter2.', `I ran (curl -u admin:${MASK}), then mysql -p${MASK}.`],
    ['It sent "Authorization: Bearer abcdefghij0123456789.ABCDEFGHIJ".', `It sent "Authorization: ${MASK}".`],
    ['The header was Authorization: Bearer abcdefghij0123456789ABCDEFGHIJ.', `The header was Authorization: ${MASK}.`],
  ]);
});

test('V7c: credentials that were still in clear are masked', () => {
  masks([
    ['curl -u bob@example.com:TOKEN https://x', `curl -u bob@example.com:${MASK} https://x`],
    ['curl -uadmin:pw https://x', `curl -uadmin:${MASK} https://x`],
    ['curl -u "admin:Super Secret" https://x', `curl -u "admin:${MASK}" https://x`],
    ["curl -u 'admin:Super Secret' https://x", `curl -u 'admin:${MASK}' https://x`],
    ['curl --user "admin:Super Secret" https://x', `curl --user "admin:${MASK}" https://x`],
    ['curl \\\n  -u admin:SuperSecret123 \\\n  https://api.internal', `curl \\\n  -u admin:${MASK} \\\n  https://api.internal`],
    ['wget -q --user=ci:hunter2 files.internal/x.tgz', `wget -q --user=ci:${MASK} files.internal/x.tgz`],
    ['{"password": "correct horse battery"}', `{"password": "${MASK}"}`],
    ["{'password': 'correct horse battery', 'user': 'kim'}", `{'password': '${MASK}', 'user': 'kim'}`],
    ['password = "correct horse battery"  # prod', `password = "${MASK}"  # prod`],
    ['password := "correct horse battery"', `password := "${MASK}"`],
    ["'password' => 'correct horse battery',", `'password' => '${MASK}',`],
    ['body: "{\\"password\\": \\"correct horse battery\\"}"', `body: "{\\"password\\": \\"${MASK}\\"}"`],
    ['{"password": "pa\\"ss word 1", "user": "kim"}', `{"password": "${MASK}", "user": "kim"}`],
    ['{"password": "correct horse batt', `{"password": "${MASK}`],
    ['tool --password hunter2hunter2 --verbose', `tool --password ${MASK} --verbose`],
    ['vault login --token s.abcdef123456', `vault login --token ${MASK}`],
    ['cli --api-key abcd1234efgh run', `cli --api-key ${MASK} run`],
    ['cli --secret abcd1234efgh', `cli --secret ${MASK}`],
    ['cli --client-secret "two words here" run', `cli --client-secret "${MASK}" run`],
    ['java -jar app.jar -password hunter2hunter2', `java -jar app.jar -password ${MASK}`],
    ['mysql -pSECRET db', `mysql -p${MASK} db`],
    ['mysqldump -pSECRET db > out.sql', `mysqldump -p${MASK} db > out.sql`],
    ['mariadb -pSECRET', `mariadb -p${MASK}`],
    ["mysql -u root -p'two words' db", `mysql -u root -p'${MASK}' db`],
    ['docker exec db \\\n  mysql -uroot -pSECRET app', `docker exec db \\\n  mysql -uroot -p${MASK} app`],
    ['secrets:\n  db_password: hunter2hunter2', `secrets:\n  db_password: ${MASK}`],
    ['credentials:\n  username: admin\n  password: hunter2hunter2', `credentials:\n  username: admin\n  password: ${MASK}`],
  ]);
  keeps([
    'cli --token $TOKEN', 'cli --token "$TOKEN"', 'cli --password --verbose', 'cli --token <token>', 'cli --password', '--api-key\n--verbose', 'docker login --password-stdin registry.internal',
    'aws secretsmanager get-secret-value --secret-id prod/database', 'ansible-vault encrypt --vault-password-file ~/.vault_pass vars.yml', 'cli --token-url https://auth.internal/oauth/token',
    'pass the --token flag to authenticate', 'the --password option is required', 'use the --api-key argument',
    'mysql -u root -p db', 'mysql -p$MYSQL_PWD db', 'mkdir -p /var/lib/mysql', 'docker run -p 3306:3306 mysql:8', 'mysql -P 3306 -h db.internal',
    'the password is required', 'token: see docs', 'max_tokens', 'Reset your password: it must be 12+ characters',
    'const ids = tokens.map((token) => token.id)', 'secrets.filter(secret => secret.expiresAt)', 'function f(token: string, secret: boolean) {}',
  ]);
});

test('V7d: a PGP private key block is a private key too', () => {
  const block = (end) => `-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBGV0abcBCADJ3m5x\n=Ab1C\n${end}`;
  assert.equal(redact(`before\n${block('-----END PGP PRIVATE KEY BLOCK-----')}\nafter`), `before\n${MASK}\nafter`);
  assert.equal(redact(`before\n${block('')}`), `before\n${MASK}`);
});

test('V7d: a private key that was cut off before its END line is masked from its BEGIN line to the end', () => {
  const body = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAABlwAAAAdzc2gtcn\nNhAAAAAwEAAQAAAYEAu5';
  assert.equal(redact(`ssh-add - <<'K'\n-----BEGIN OPENSSH PRIVATE KEY-----\n${body}…`), `ssh-add - <<'K'\n${MASK}`);
  const whole = `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`;
  assert.equal(redact(`${whole}\nand then\n-----BEGIN EC PRIVATE KEY-----\n${body}`), `${MASK}\nand then\n${MASK}`);
  assert.equal(redact(`${whole} done`), `${MASK} done`);
  assert.equal(redact(`ssh-add - <<'K'\n${MASK}`), `ssh-add - <<'K'\n${MASK}`);
  const publicKey = '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkq (cut off here)';
  assert.equal(redact(publicKey), publicKey);
});

test('V7: the new shapes stay linear on hostile input', () => {
  // Each shape at the size it always had and at a quarter of it: what is asserted is how the time
  // grows with the input, not how many milliseconds this machine takes.
  const shapes = [
    [(n) => '--password '.repeat(n), 20_000], [(n) => '--token x'.repeat(n), 20_000], [(n) => 'password="'.repeat(n), 15_000], [(n) => `password='${'a'.repeat(n)}`, 200_000],
    [(n) => `password='${'a '.repeat(n)}\n`.repeat(100), 2000], [(n) => 'curl -u "a:'.repeat(n), 15_000], [(n) => 'curl -ua:'.repeat(n), 20_000], [(n) => 'curl -u a:b \\\n'.repeat(n), 20_000],
    [(n) => 'mysql -p'.repeat(n), 20_000], [(n) => "mysql -p'".repeat(n), 20_000], [(n) => 'token=\\"'.repeat(n), 15_000], [(n) => `token=${'\\'.repeat(n)}"`, 100_000], [(n) => `token="${'\\"'.repeat(n)}`, 50_000],
    [(n) => 'password=$('.repeat(n), 20_000], [(n) => `password=$(${'('.repeat(n)}`, 100_000], [(n) => `password=<${'<'.repeat(n)}`, 100_000], [(n) => `password=\${${'{'.repeat(n)}`, 100_000],
    [(n) => `password=${'}'.repeat(n)}`, 100_000], [(n) => `password=${')'.repeat(n)}`, 100_000], [(n) => `password=${'('.repeat(n)}${')'.repeat(n)}`, 50_000], [(n) => `password=${'a,'.repeat(n)}`, 50_000],
    [(n) => '\n'.repeat(n), 200_000], [(n) => '\\\n'.repeat(n), 100_000], [(n) => `${'https://x '.repeat(n)}-u a:b`, 20_000], [(n) => `curl ${'-u '.repeat(n)}`, 50_000],
    [(n) => `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(n)}`, 200_000], [(n) => `mysql ${'-p '.repeat(n)}`, 50_000], [(n) => 'max_tokens='.repeat(n), 20_000], [(n) => `Bearer ${'.'.repeat(n)}`, 100_000],
    [(n) => 'Bearer .'.repeat(n), 20_000], [(n) => `-----BEGIN PRIVATE KEY-----${'-----END PRIVATE KEY-----'.repeat(n)}`, 10_000],
  ];
  for (const [make, n] of shapes) {
    const g = growth(make(n), make(n / 4), (text) => redact(text, { emails: true }));
    assert.ok(g.ok, `${JSON.stringify(make(2)).slice(0, 60)}: ${g.detail}`);
  }
});

// ── V8: what the last round left on the server side ─────────────────────────────────────────────
test('V8a: approval requests for sessions the tower does not know cost at most one rescan every two seconds', async (t) => {
  const { hook, watch, index, clock, root } = await boot(t);
  await watch();
  let scans = 0;
  const scan = index.scan.bind(index);
  index.scan = (...args) => { scans += 1; return scan(...args); };
  const statuses = await Promise.all(Array.from({ length: 25 }, (_, i) => hook('/hook/approval', gateRequest(`ghost-${i}`)).then((r) => r.status)));
  assert.deepEqual([[...new Set(statuses)], scans], [[404], 1]);
  clock.t += 1999;
  assert.deepEqual([(await hook('/hook/approval', gateRequest('ghost-x'))).status, scans], [404, 1]);
  clock.t += 2;
  // A session that really did start a moment ago is found as before, once the two seconds are over.
  const late = fake().prompt('방금 시작한 세션').pending('Bash', { command: 'git push -f origin main' });
  writeTree(root, [late]);
  assert.deepEqual([(await hook('/hook/approval', gateRequest(late.id))).status, scans], [201, 2]);
  assert.deepEqual([(await hook('/hook/approval', gateRequest(late.id))).status, scans], [201, 2], 'a session the tower knows never needs the rescan');
});

test('V8b: a body past the drain limit is answered 413 on a connection the server then closes, so a pooled client is not handed a dead socket', async (t) => {
  const { port, base } = await boot(t);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const post = (body) => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/presence', method: 'POST', agent, headers: { 'content-type': 'application/json', 'x-centaur-token': TOKEN } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, connection: res.headers.connection }));
      res.on('error', (err) => resolve({ error: err.code ?? err.message }));
    });
    req.on('error', (err) => resolve({ error: err.code ?? err.message }));
    req.end(body);
  });
  const pad = (kb) => JSON.stringify({ pad: 'y'.repeat(kb * 1024) });
  assert.deepEqual(await post(pad(100)), { status: 413, connection: 'keep-alive' }, 'a body that was read to its end leaves the connection usable');
  assert.deepEqual(await post('{}'), { status: 200, connection: 'keep-alive' });
  // Closing a connection with bytes still unread resets it, and the reset can reach the sender before it has read the
  // answer: often outside Linux, and on Linux too under load (seen once on GitHub's ubuntu runner, Node 22). That request
  // was never going to succeed; the next one must. On Linux the answer must still arrive in at least one of the rounds,
  // so a close path that never answers 413 fails here.
  const lostToReset = (outcome) => /ECONNRESET|EPIPE|ECONNABORTED|socket hang up|other side closed|fetch failed/.test(String(outcome.error ?? outcome));
  const answered = { post: 0, fetch: 0 };
  for (let round = 0; round < 5; round += 1) {
    const refused = await post(pad(3000));
    if (!lostToReset(refused)) { assert.deepEqual(refused, { status: 413, connection: 'close' }, `round ${round}`); answered.post += 1; }
    assert.deepEqual(await post('{}'), { status: 200, connection: 'keep-alive' }, `the request after round ${round}`);
  }
  // The same through fetch's connection pool, which is what a hook uses.
  const viaFetch = (body) => fetch(`${base}/hook/context`, { method: 'POST', body, headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' } }).then((r) => r.status, (err) => `failed: ${err.cause?.code ?? err.message}`);
  for (let round = 0; round < 5; round += 1) {
    const refused = await viaFetch(pad(3000));
    if (!lostToReset(refused)) { assert.equal(refused, 413, `round ${round}`); answered.fetch += 1; }
    assert.deepEqual([await viaFetch('{"sessionId":"s"}'), await viaFetch('{"sessionId":"s"}')], [200, 200], `the requests after round ${round}`);
  }
  if (process.platform === 'linux') assert.ok(answered.post >= 1 && answered.fetch >= 1, `the 413 was never read: ${JSON.stringify(answered)}`);
});

test('V8c: a signal that arrives while the demo is still starting leaves no scratch directory', { skip: process.platform === 'win32' }, async (t) => {
  for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) {
    const tmp = tmpDir('centaur-tmp-');
    const child = spawn(process.execPath, [BIN, 'demo', '--port', '0'], { env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }, stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    const exited = new Promise((resolve) => child.once('exit', (code, sig) => resolve({ code, signal: sig })));
    // The scratch directory is the first thing start-up creates: the signal is sent the moment it appears.
    const deadline = Date.now() + 15_000;
    while (!fs.readdirSync(tmp).length && child.exitCode === null && Date.now() < deadline) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fs.readdirSync(tmp).length, 1, 'the demo made its scratch directory');
    child.kill(signal);
    assert.deepEqual(await exited, { code: 0, signal: null }, signal);
    assert.deepEqual(fs.readdirSync(tmp), [], signal);
  }
});

test('V8c: a start that is stopped half-way undoes what it began and does not go on to listen', async () => {
  const tmp = tmpDir('centaur-tmp-');
  const saved = Object.fromEntries(['TMPDIR', 'TMP', 'TEMP'].map((k) => [k, process.env[k]]));
  for (const k of Object.keys(saved)) process.env[k] = tmp;
  let stop = null;
  let listened = 0;
  const original = http.Server.prototype.listen;
  http.Server.prototype.listen = function listen(...args) { listened += 1; return original.apply(this, args); };
  try {
    const starting = runTower({ demo: true, port: 0, quiet: true, onStop: (fn) => { stop = fn; } });
    starting.then((app) => app.stop(), () => {});
    assert.equal(typeof stop, 'function', 'the way to undo the start is handed over before anything is awaited');
    assert.equal(fs.readdirSync(tmp).length, 1);
    await stop();
    assert.deepEqual(fs.readdirSync(tmp), []);
    await assert.rejects(starting, /stopped/);
    assert.deepEqual([listened, fs.readdirSync(tmp)], [0, []]);
  } finally {
    delete http.Server.prototype.listen;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('V8d: a decision that cannot be journalled still stands, reaches the waiting hook, and shows in health', async (t) => {
  const { api, hook, watch, health, state, desk, sessions } = await boot(t);
  await watch();
  const ask = async () => (await (await hook('/hook/approval', gateRequest(sessions[0].id))).json()).id;
  const id = await ask();
  const journal = path.join(state.home, 'approvals.jsonl');
  fs.mkdirSync(journal);                                   // nothing can be appended to it now
  const waiting = hook(`/hook/approval/${id}?wait=5000`);
  await waitFor(() => desk.waiting === 1);
  const shown = desk.getApproval(id).command.length;       // the page says how much it showed: all of it
  const res = await api(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ decision: 'deny', note: '메인 브랜치입니다', shownLength: shown }) });
  assert.equal(res.status, 200);
  assert.deepEqual([(await res.json()).decision, (await (await waiting).json()).decision, desk.getApproval(id).decision], ['deny', 'deny', 'deny']);
  const reported = (await health()).state;
  assert.equal(reported.writable, false);
  assert.match(reported.lastError, /approvals\.jsonl/);
  assert.equal((await api(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ decision: 'allow', shownLength: shown }) })).status, 409, 'deciding twice is still refused');

  fs.rmdirSync(journal);
  const next = await ask();
  assert.equal((await api(`/api/approvals/${next}`, { method: 'POST', body: JSON.stringify({ decision: 'allow', shownLength: desk.getApproval(next).command.length }) })).status, 200);
  assert.deepEqual((await health()).state, { writable: true, lastError: null }, 'the journal works again');
});

test('V8d desk: an expiry that cannot be journalled does not stop the sweep', () => {
  const now = { t: 1_000_000 };
  const state = new State(tmpDir('centaur-home-'), () => now.t);
  const desk = new Desk({ state, clock: () => now.t });
  const a = desk.requestApproval(gateRequest('sess-1', { timeoutSec: 10 }));
  fs.mkdirSync(path.join(state.home, 'approvals.jsonl'));
  now.t += 60_000;
  assert.deepEqual(desk.sweep(), ['sess-1']);
  assert.equal(desk.getApproval(a.id).decision, 'expired');
  assert.equal(state.writeHealth().writable, false);
});

test('V8e desk: a read-only desk refuses to pin, confirm or queue, and writes nothing', () => {
  const state = new State(tmpDir('centaur-home-'));
  new Desk({ state }).queueDirective('sess-1', 'x');
  state.write('sess-2', 'northstar', { text: '디스크에 있던 고정', source: 'human', updatedAt: 5 });
  const before = files(state.home);
  const viewer = new Desk({ state, readOnly: true });
  for (const attempt of [() => viewer.setNorthStar('sess-1', '바꾼 것'), () => viewer.setNorthStar('sess-3', '새 고정'), () => viewer.confirmNorthStar('sess-2'), () => viewer.confirmNorthStar('nobody'), () => viewer.queueDirective('sess-1', 'y'), () => viewer.queueDirective('sess-3', 'z')]) {
    assert.throws(attempt, /^Error: this desk is read-only$/);
  }
  assert.deepEqual(files(state.home), before);
  assert.deepEqual([viewer.northStar('sess-1'), viewer.northStar('sess-2').confirmed, viewer.northStar('sess-3'), viewer.listDirectives('sess-1').length, viewer.listDirectives('sess-3')], [null, false, null, 1, []]);
});

test('V8f: garbage in the journals is dropped when the desk loads them, and the board keeps working', async (t) => {
  const garbage = (state, [s]) => {
    state.write(s.id, 'directives', [null, 5, 'x', [], { id: 'no-status', text: 'x' }, { id: 'no-text', status: 'pending' }, { id: 7, text: 'x', status: 'pending' }, { id: 'bad-status', text: 'x', status: { length: 1 } }, { id: 'empty-status', text: 'x', status: '' },
      { id: 'kept', text: '남긴 말', status: 'delivered', queuedAt: 'yesterday', attempts: '2', via: { evil: true }, deliveredAt: 77, extra: 'dropped', sessionId: 'someone-else' }]);
    state.appendLog('approvals', { id: { $: 1 }, decision: 'allow' });
    state.appendLog('approvals', { id: 'decision-is-not-a-word', decision: 5 });
    state.appendLog('approvals', { id: 'ok', sessionId: s.id, tool: 'Bash', command: ['not', 'a', 'string'], rule: 'publish', decision: 'deny', note: 9, decidedAt: 'x', surprise: true });
    fs.appendFileSync(path.join(state.home, 'approvals.jsonl'), '{"id":"torn","decision":"al');     // a line cut off by a crash
  };
  const { api, desk, index, sessions } = await boot(t, one, { seed: garbage });
  const id = sessions[0].id;
  assert.deepEqual(desk.listDirectives(id), [{ id: 'kept', sessionId: id, text: '남긴 말', when: 'now', origin: 'typed', by: null, rev: 1, queuedAt: 0, status: 'delivered', attempts: 0, via: null, deliveredAt: 77, fromDisk: true }]);
  assert.deepEqual(desk.recentApprovals(), [{ id: 'ok', sessionId: id, tool: 'Bash', command: '', segment: '', rule: 'publish', why: '', cwd: null, agentId: null, requestedAt: 0, expiresAt: 0, deadline: 0, timeoutSec: 0, grants: null, decision: 'deny', note: '', decidedAt: null, decidedBy: null }]);
  assert.deepEqual([await index.scan(), index.health().errors], [[], []]);
  const overview = await (await api('/api/overview')).json();
  assert.deepEqual([overview.sessions.length, (await api(`/api/sessions/${id}`)).status], [1, 200]);
});

// ── V9: the hook runtime ────────────────────────────────────────────────────────────────────────
const asked = (decided) => (req) => (req.method === 'POST' && req.url === '/hook/approval' ? [201, { id: 'a1', watching: true }] : req.method === 'GET' ? [200, { id: 'a1', ...decided }] : [200, { ok: true }]);

test('V9a hook: when the tower answers a poll at once with no decision, the hook waits before it asks again', async (t) => {
  const e = home({ gate: { timeoutSec: 1 } });
  const tower = await standIn(t, e.state, asked({ decision: null, note: '' }));
  const out = await e.run(push);
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /no decision in the tower within 1s/);
  const polls = tower.seen.filter((r) => r.method === 'GET').length;
  assert.ok(polls >= 1 && polls <= 4, `${polls} polls in one second`);
  assert.equal(tower.seen.at(-1).url, '/hook/approval/a1/withdraw');
});

test('V9b hook: when the tower refuses the request, the terminal question says what happened', async (t) => {
  for (const [status, said] of [[404, /the tower does not know this session, so confirm here\./], [413, /the command is too long to review in the tower, so confirm here\./], [429, /too many requests are already waiting in the tower, so confirm here\./]]) {
    for (const policy of [null, { gate: { whenUnwatched: 'pass' } }]) {
      const e = home(policy);
      await standIn(t, e.state, () => [status, { error: 'x' }]);
      const out = await e.run(push);
      assert.equal(decision(out), 'ask', `${status}`);
      assert.match(reason(out), said);
      assert.match(reason(out), /^Centaur Tower gate \(force-push — /);
      assert.doesNotMatch(reason(out), /could not be reached/);
    }
  }
  const failing = home();
  await standIn(t, failing.state, () => [500, { error: 'x' }]);
  assert.match(reason(await failing.run(push)), /the tower answered with an error \(500\), so confirm here\./);
  const restarted = home();
  const forgetful = await standIn(t, restarted.state, (req) => (req.method === 'GET' ? [404, { error: 'unknown approval' }] : [201, { id: 'a1', watching: true }]));
  assert.match(reason(await restarted.run(push)), /the tower no longer has this request, so confirm here\./);
  assert.equal(forgetful.seen.at(-1).url, '/hook/approval/a1/withdraw');
  const gone = home();
  gone.state.writeTower({ pid: process.pid, port: 1, watchingAt: 0 });
  assert.match(reason(await gone.run(push)), /the tower could not be reached \(.+\), so confirm here\./);
  const garbled = home();
  fs.writeFileSync(path.join(garbled.dir, 'tower.json'), JSON.stringify({ pid: 1, port: '80@evil.example.com', heartbeatAt: Date.now() }));
  assert.match(reason(await garbled.run(push)), /the tower could not be reached \(its record names no usable port\)/);
});

test('V9c hook: a decision is reported as made in Centaur Tower — the channel cannot say by whom', async (t) => {
  const denied = home();
  await standIn(t, denied.state, asked({ decision: 'deny', note: '메인 브랜치입니다' }));
  const no = await denied.run(push);
  assert.equal(decision(no), 'deny');
  assert.match(reason(no), /^Denied in Centaur Tower \(force-push — .+\)\. Reason: 메인 브랜치입니다$/);

  const granted = home({ gate: { approveGrants: true } });
  await standIn(t, granted.state, asked({ decision: 'allow', note: '' }));
  const yes = await granted.run(push);
  assert.equal(decision(yes), 'allow');
  assert.match(reason(yes), /^Approved in Centaur Tower \(force-push — .+\)\.$/);
  assert.doesNotMatch(reason(no) + reason(yes), /human|operator/i);
});

// ── V10: what the hooks do with no tower running, and what is said about it ─────────────────────
test('V10: with no tower running the hooks record telemetry only: no north star, even switched on, and directives and the gate do nothing', async () => {
  const e = home({ northStar: { everyPrompts: 3, onCompact: true, onResume: true } });
  new Desk({ state: e.state }).queueDirective(SID, '테스트부터 돌려줘');     // left by a tower that has since stopped
  assert.deepEqual([e.state.inboxCount(SID), e.state.towerAlive()], [1, null]);
  const prompt = () => e.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: e.transcript });
  assert.deepEqual([await prompt(), await prompt(), await prompt()], [null, null, null], 'the session\'s own first request is never put back (D105)');
  assert.equal(await e.run({ hook_event_name: 'SessionStart', source: 'resume', transcript_path: e.transcript }), null);
  assert.equal(await e.run({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: e.transcript }), null);
  assert.equal(await e.run({ hook_event_name: 'SessionStart', source: 'startup', transcript_path: e.transcript }), null);
  assert.equal(await e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }), null);
  assert.equal(await e.run({ hook_event_name: 'Stop' }), null);
  assert.equal(await e.run(push), null, 'a force-push is not gated');
  assert.equal(e.state.read(SID, 'directives')[0].status, 'pending', 'the directive was never handed out');
  const log = fs.readFileSync(e.state.eventsFile(SID), 'utf8').trim().split('\n').map((line) => JSON.parse(line).event);
  assert.deepEqual(log, ['UserPromptSubmit', 'UserPromptSubmit', 'UserPromptSubmit', 'SessionStart', 'SessionStart', 'SessionStart', 'PreToolUse', 'Stop', 'PreToolUse']);
});

test('V10: doctor and the hook\'s own header describe the tower-off state as it is', () => {
  const tower = JSON.parse(cli(['doctor', '--json']).out).checks.find((c) => c.name === 'Tower');
  assert.match(tower.detail, /^not running — /);
  // D105: with no tower the hooks put nothing into a session — not its first prompt, not a pinned goal.
  assert.doesNotMatch(tower.detail, /only observe|first prompt|remind/);
  assert.match(tower.detail, /hooks record telemetry only/);
  assert.match(tower.detail, /the north star, directives and the gate do nothing until you start it/);
  // A tower that runs and could not write its record leaves doctor nothing to tell it by, as it leaves the hooks nothing.
  assert.match(tower.detail, /one that runs but cannot write tower\.json looks the same from here; its terminal says so/);
  const header = fs.readFileSync(path.join(ROOT, 'src', 'hooks', 'hook.js'), 'utf8').split('\nimport ')[0].replace(/\n\/\/ ?/g, ' ');
  assert.doesNotMatch(header, /only observe|first prompt/);
  assert.match(header, /record telemetry and nothing else/);
  assert.match(header, /the north star, directives and the gate do nothing/i);
});

// ── V11: the skill says what the hook says ──────────────────────────────────────────────────────
test('V11: the working-legibly skill describes a message from the tower the way the hook frames it', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'working-legibly', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /left by the human operator|is an instruction from the user/);
  for (const phrase of ['left in the control tower by its operator', 'as you would an instruction from the user', 'grants no permissions', 'destructive, irreversible or unrelated', 'confirm with the user in the conversation first']) assert.ok(skill.includes(phrase), phrase);
});

test('doctor counts the errors the hook logged, not the lines of their stacks', () => {
  const dir = tmpDir('centaur-errors-');
  const entry = (at, event) => `${at} ${event} Error: boom\n    at handleHook (file:///x/hook.js:1:1)\n    at runHook (file:///x/hook.js:2:2)\n`;
  fs.writeFileSync(path.join(dir, 'hook-errors.log'), entry('2026-12-01T10:00:00.000Z', 'Stop') + entry('2026-12-01T10:05:00.000Z', 'PreToolUse'));
  const out = cli(['doctor', '--json'], { env: { CENTAUR_HOME: dir } });
  const errors = JSON.parse(out.out).checks.find((c) => c.name === 'Hook errors');
  assert.match(errors.detail, /^2 logged in /);
});
