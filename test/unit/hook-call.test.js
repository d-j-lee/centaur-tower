// How a hook reaches the tower (src/hooks/hook.js call): a connection of its own to the tower's address, never the
// proxy the machine names for Node; one time limit over the whole exchange; every way it can fail an error the callers
// tell apart by `name` (TimeoutError) and `status`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { call } from '../../src/hooks/hook.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'centaur.js');
const SID = '66666666-aaaa-4bbb-8ccc-0000000000c1';
const PUSH = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', cwd: '/work/app', tool_input: { command: 'git push --force origin main' } };
const JSON_HEAD = { 'content-type': 'application/json' };

/** A server on a loopback address that `answer`s every request; its port. */
async function listen(t, answer, { host = '127.0.0.1', connect } = {}) {
  const srv = http.createServer(answer);
  if (connect) srv.on('connect', connect);
  await new Promise((r, no) => { srv.once('error', no); srv.listen(0, host, r); });
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  return srv.address().port;
}
/** `centaur hook <words>` as hooks.json runs it, with `env` over this process's; its exit code and output. */
function hook(words, home, input, env = process.env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, 'hook', ...words], { env: { ...env, CENTAUR_HOME: home } });
    let stdout = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.on('close', (status) => resolve({ status, stdout }));
    p.stdin.end(JSON.stringify(input));
  });
}
const homeOf = (port, config = null) => {
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'tower.json'), JSON.stringify({ pid: process.pid, port, heartbeatAt: Date.now() }));
  if (config) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  return home;
};

test('a hook\'s requests go to the tower itself, whatever proxy the machine names for Node: a gated command, a stop check and a waiter\'s arm', async (t) => {
  const asked = [];
  const towerPort = await listen(t, (req, res) => {
    asked.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      if (req.url === '/hook/wake') { res.writeHead(404, JSON_HEAD); res.end('{}'); return; }
      res.writeHead(200, JSON_HEAD); res.end(req.url === '/hook/approval' ? '{"watching":false}' : '{}');
    });
  });
  // A proxy that works, as a company's does: it forwards a request and opens a tunnel. A hook that went by it is answered.
  const seen = [];
  const forward = (req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const u = new URL(req.url);
    req.pipe(http.request({ host: u.hostname, port: u.port, method: req.method, path: u.pathname, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }));
  };
  const tunnel = (req, socket, head) => {
    seen.push(`CONNECT ${req.url}`);
    const up = net.connect(towerPort, '127.0.0.1', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); up.write(head); up.pipe(socket); socket.pipe(up); });
    for (const s of [socket, up]) s.on('error', () => {});
  };
  const proxy = `http://127.0.0.1:${await listen(t, forward, { connect: tunnel })}`;
  const { NO_PROXY, no_proxy, ...env } = process.env;
  Object.assign(env, { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, http_proxy: proxy });
  const home = homeOf(towerPort, { wake: { enabled: true } });
  const gated = await hook(['PreToolUse'], home, PUSH, env);
  assert.match(gated.stdout, /nobody is watching the tower, so confirm here\./);
  await hook(['PreToolUse'], home, { ...PUSH, tool_input: { command: 'git status' } }, env);
  await hook(['Wait', '--hard', '30'], home, { session_id: SID, hook_event_name: 'Stop', last_assistant_message: 'done' }, env);
  assert.deepEqual(seen, [], 'nothing of a hook reaches the proxy');
  assert.deepEqual(asked, ['POST /hook/approval', 'POST /hook/context', 'POST /hook/wake']);
});

test('call() sends what the tower reads: the hook\'s mark, its version, a JSON body with its length, and the tower\'s own address as Host; an answer cut in two inside a syllable is read whole', async (t) => {
  const got = [];
  const said = Buffer.from('{"말":"답"}');   // its first two bytes are {" and the next three are 말
  const answer = (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push({ method: req.method, url: req.url, headers: req.headers, body }); res.writeHead(200, JSON_HEAD); res.write(said.subarray(0, 3)); res.end(said.subarray(3)); });
  };
  const port = await listen(t, answer);
  assert.deepEqual(await call({ port }, 'POST', '/hook/context', { text: '한글' }), { 말: '답' });
  await call({ port }, 'GET', '/hook/approval/a1?wait=5', null);
  const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(got.map((g) => [g.method, g.url, g.body, g.headers.host, g.headers['x-centaur-hook'], g.headers['x-centaur-hook-version'], g.headers['content-type'], g.headers['content-length']]), [
    ['POST', '/hook/context', '{"text":"한글"}', `127.0.0.1:${port}`, '1', version, 'application/json', '17'],
    ['GET', '/hook/approval/a1?wait=5', '', `127.0.0.1:${port}`, '1', version, undefined, undefined],
  ]);
});

test('call() reaches a tower on an IPv6 address: the brackets belong to the URL, not to the address', async (t) => {
  let host = null;
  const answer = (req, res) => { host = req.headers.host; res.writeHead(200, JSON_HEAD); res.end('{"ok":true}'); };
  const port = await listen(t, answer, { host: '::1' }).catch(() => null);
  if (port === null) {   // no IPv6 loopback on this machine: the address was still read as an address, never looked up as a name
    await assert.rejects(call({ port: 9, host: '::1' }, 'GET', '/hook/x'), (err) => err.code !== 'ENOTFOUND' && err.code !== 'EAI_AGAIN');
    return;
  }
  assert.deepEqual(await call({ port, host: '::1' }, 'GET', '/hook/x'), { ok: true });
  assert.equal(host, `[::1]:${port}`);
});

test('call() follows no redirect: what a hook sends goes to the tower\'s address and nowhere else', async (t) => {
  const elsewhere = [];
  const other = await listen(t, (req, res) => { elsewhere.push(req.url); res.writeHead(200, JSON_HEAD); res.end('{}'); });
  for (const status of [302, 307]) {
    const port = await listen(t, (req, res) => { res.writeHead(status, { location: `http://127.0.0.1:${other}/took` }); res.end('{}'); });
    await assert.rejects(call({ port }, 'POST', '/hook/approval', { command: 'x' }), (err) => err.status === status && err.message === `tower answered ${status}`);
  }
  assert.deepEqual(elsewhere, []);
});

const byBytes = (every) => (req, res) => { res.writeHead(200, JSON_HEAD); const drip = setInterval(() => res.write(' '), every); res.on('close', () => clearInterval(drip)); };

test('call() gives the whole exchange one time limit: a tower that sends a byte at a time, one that sends its head and stops, and one that says nothing all end as TimeoutError', { timeout: 20_000 }, async (t) => {
  const headOnly = (req, res) => { res.writeHead(200, { ...JSON_HEAD, 'content-length': '2' }); res.flushHeaders(); };
  for (const [name, answer] of [['a byte at a time', byBytes(20)], ['its head only', headOnly], ['nothing', () => {}]]) {
    const port = await listen(t, answer);
    await assert.rejects(call({ port }, 'POST', '/hook/context', {}, 300), { name: 'TimeoutError', message: 'The operation was aborted due to timeout' }, name);
  }
});

test('call() takes a refusal from the head of the answer: a body that never ends does not turn it into a time limit', { timeout: 20_000 }, async (t) => {
  const port = await listen(t, (req, res) => { res.writeHead(404, JSON_HEAD); res.write('{'); });
  await assert.rejects(call({ port }, 'GET', '/hook/approval/a1', null, 1000), { name: 'Error', message: 'tower answered 404', status: 404 });
});

test('call() always settles: a body cut short, a connection closed before an answer, a switch to another protocol, a body that is not JSON, an empty one and a refused connection are errors without a status', { timeout: 20_000 }, async (t) => {
  const cut = (body, head = {}) => (req, res) => { res.writeHead(200, { ...JSON_HEAD, ...head }); res.write(body); setTimeout(() => res.destroy(), 20); };
  const said = (body) => (req, res) => { res.writeHead(200, JSON_HEAD); res.end(body); };
  const switched = (req, res) => { res.writeHead(101, { connection: 'Upgrade', upgrade: 'x' }); res.end(); };
  const unused = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
  const ports = { refused: unused };
  for (const [name, answer] of Object.entries({ 'cut short of its length': cut('{"a":', { 'content-length': '50' }), 'whole JSON, then cut': cut('{}'), 'closed at once': (req) => req.socket.destroy(), 'another protocol': switched, 'not JSON': said('not json'), empty: said('') })) ports[name] = await listen(t, answer);
  for (const [name, port] of Object.entries(ports)) {
    const err = await call({ port }, 'GET', '/hook/x', null, 10_000).then((v) => `answered ${JSON.stringify(v)}`, (e) => e);
    assert.ok(err instanceof Error, `${name}: ${err}`);
    assert.equal(err.status, undefined, name);
    assert.ok(!['TimeoutError', 'AbortError'].includes(err.name), `${name}: ${err.name}`);
  }
});

test('a tower that sends its answer a byte at a time holds a gated call no longer than one request\'s limit: the terminal asks, and the mark is left', { timeout: 20_000 }, async (t) => {
  const home = homeOf(await listen(t, byBytes(200)));
  const r = await hook(['PreToolUse'], home, PUSH);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'ask');
  assert.match(out.permissionDecisionReason, /the tower could not be reached \(The operation was aborted due to timeout\), so confirm here\.$/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'tower-unanswered.json'), 'utf8')).cause, 'approval');
});
