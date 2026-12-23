// The door, end to end over HTTP: one-time tickets in the printed links, the run token never printed, terminals with
// their own revocable credential, the actor written into what it does. Each scenario a judge ran in front of the
// unmodified tower (judge/authrun) is here against the real one, with a clock the test moves where time matters.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { createAuth, TICKET_MS, LAUNCHER_TICKET_MS } from '../../src/server/auth.js';
import { runTower } from '../../src/cli/tower.js';
import { handleHook } from '../../src/hooks/hook.js';
import { buildSnapshot } from '../../src/snapshot/snapshot.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const BIN = path.join(ROOT, 'bin', 'centaur.js');
const SID = 'bbbbbbbb-0000-4000-8000-000000000001';
const one = () => [fake({ id: SID, cwd: '/work/app' }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' }).end('끝났습니다')];
const TICKET_LINK = /#ticket=([A-Za-z0-9_-]{32})/;

/** A tower on fabricated sessions whose authority runs on a clock the test moves. */
async function boot(t, { desk: wrap } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const now = () => T0 + 10 * 60_000;
  const clock = { t: 5_000_000 };
  const state = new State(tmpDir('centaur-home-'), now);
  const desk = wrap ? wrap(new Desk({ state, clock: now })) : new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const auth = createAuth({ clock: () => clock.t });
  const logged = [];
  const tower = createTower({ index, state, desk, webDir: WEB, auth, log: (...a) => logged.push(a.join(' ')) });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const req = (method, p, headers = {}, body) => fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const claim = (ticket, headers = {}) => req('POST', '/api/claim', { 'x-centaur-ticket': ticket, ...headers });
  return { base, req, claim, auth, clock, desk, index, state, tower, logged };
}
const page = (auth) => ({ 'x-centaur-token': auth.token });
const cred = (credential) => ({ 'x-centaur-client': credential });

test('1 the printed link holds a ticket, not the token; claiming it gives the page the token once', async (t) => {
  const { claim, auth } = await boot(t);
  const { ticket } = auth.mintTicket('page', { by: 'tower' });
  const first = await claim(ticket, { 'user-agent': 'Chrome' });
  assert.deepEqual([first.status, first.body], [200, { kind: 'page', token: auth.token }]);
  assert.notEqual(ticket, auth.token);
});

test('2 the same ticket again → 410 ticket_used, an alarm naming both peers in /api/clients and on the stream', async (t) => {
  const { claim, auth, req, base, logged } = await boot(t);
  const stream = await fetch(`${base}/api/stream`, { headers: page(auth) });
  const reader = stream.body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await read(), /event: hello/);
  const { ticket } = auth.mintTicket('page', { by: 'tower' });
  await claim(ticket, { 'user-agent': 'Mozilla/5.0 Chrome/140' });
  const again = await claim(ticket, { 'user-agent': 'curl/8.5' });
  assert.deepEqual([again.status, again.body.code], [410, 'ticket_used']);
  const frame = await read();
  assert.match(frame, /^event: alarm\n/);
  const alarm = JSON.parse(/^data: (.+)$/m.exec(frame)[1]);
  assert.equal(alarm.what, 'ticket_used');
  assert.match(alarm.first.peer, /127\.0\.0\.1.*Chrome/);
  assert.match(alarm.again.peer, /127\.0\.0\.1.*curl/);
  const listed = await req('GET', '/api/clients', page(auth));
  assert.deepEqual(listed.body.alarms.map((a) => a.what), ['ticket_used']);
  assert.ok(logged.some((l) => /link was opened again/.test(l)), `the tower console says so: ${logged.join(' | ')}`);
  assert.ok(!frame.includes(ticket) && !JSON.stringify(listed.body).includes(ticket), 'no ticket in what is shown');
  await reader.cancel();
});

test('3 a terminal ticket is minted by the page, claimed for a credential that reads and acts, but cannot mint, list or rotate', async (t) => {
  const { claim, auth, req } = await boot(t);
  const minted = await req('POST', '/api/tickets', page(auth), { kind: 'terminal', label: 'WT pane 2' });
  assert.equal(minted.status, 201);
  assert.deepEqual([minted.body.kind, minted.body.label, typeof minted.body.expiresAt, minted.body.link], ['terminal', 'WT pane 2', 'number', undefined]);
  const term = await claim(minted.body.ticket);
  assert.deepEqual([term.status, term.body.kind, term.body.label], [200, 'terminal', 'WT pane 2']);
  const T = cred(term.body.credential);
  assert.equal((await req('GET', '/api/overview', T)).status, 200);
  assert.equal((await req('POST', '/api/presence', T, {})).status, 200);
  for (const [method, p, body] of [['POST', '/api/tickets', { kind: 'terminal' }], ['POST', '/api/tickets', { kind: 'page' }], ['GET', '/api/clients'], ['POST', '/api/rotate', {}]]) {
    const r = await req(method, p, T, body);
    assert.deepEqual([r.status, r.body.code], [403, 'not_allowed'], `${method} ${p}`);
  }
  const health = await req('GET', '/api/health', T);
  assert.deepEqual(health.body.you, { kind: 'terminal', id: term.body.id, label: 'WT pane 2' });
});

test('4 the page lists terminals and revokes one: its next request is 401 and its stream is closed', async (t) => {
  const { claim, auth, req, base } = await boot(t);
  const term = (await claim((await req('POST', '/api/tickets', page(auth), { kind: 'terminal', label: 'WT pane 2' })).body.ticket)).body;
  const stream = await fetch(`${base}/api/stream`, { headers: cred(term.credential) });
  const reader = stream.body.getReader();
  await reader.read();
  const listed = await req('GET', '/api/clients', page(auth));
  assert.deepEqual(listed.body.clients.map((c) => [c.label, c.kind, c.connected]), [['WT pane 2', 'terminal', true]]);
  const revoked = await req('DELETE', `/api/clients/${term.id}`, page(auth));
  assert.deepEqual([revoked.status, revoked.body.label], [200, 'WT pane 2']);
  assert.equal((await req('GET', '/api/overview', cred(term.credential))).status, 401);
  assert.equal((await reader.read()).done, true, 'the revoked terminal\'s stream ends');
  const gone = await req('DELETE', `/api/clients/${term.id}`, page(auth));
  assert.deepEqual([gone.status, gone.body.code], [404, 'client_unknown']);
});

test('4b a terminal may revoke itself and no other', async (t) => {
  const { claim, auth, req } = await boot(t);
  const mint = async (label) => (await claim((await req('POST', '/api/tickets', page(auth), { kind: 'terminal', label })).body.ticket)).body;
  const a = await mint('a');
  const b = await mint('b');
  const other = await req('DELETE', `/api/clients/${b.id}`, cred(a.credential));
  assert.deepEqual([other.status, other.body.code], [403, 'not_allowed']);
  assert.equal((await req('DELETE', `/api/clients/${a.id}`, cred(a.credential))).status, 200);
  assert.equal((await req('GET', '/api/overview', cred(a.credential))).status, 401);
  assert.equal((await req('GET', '/api/overview', cred(b.credential))).status, 200);
});

test('5 a ticket claimed after its time → 410 ticket_expired: ten minutes for a ticket, 30 seconds for the launcher', async (t) => {
  const { claim, auth, req, clock } = await boot(t);
  const term = await req('POST', '/api/tickets', page(auth), { kind: 'terminal' });
  const launcher = auth.mintTicket('page', { ttlMs: LAUNCHER_TICKET_MS, by: 'launcher' });
  clock.t += LAUNCHER_TICKET_MS;
  assert.deepEqual([(await claim(launcher.ticket)).status, (await claim(launcher.ticket)).body.code], [410, 'ticket_expired']);
  clock.t += TICKET_MS;
  const late = await claim(term.body.ticket);
  assert.deepEqual([late.status, late.body.code], [410, 'ticket_expired']);
});

test('5b a page ticket asked for a browser launcher (launcher: true) lives 30 seconds; only a page ticket may ask', async (t) => {
  const { claim, auth, req, clock } = await boot(t);
  const plain = await req('POST', '/api/tickets', page(auth), { kind: 'page', next: '/s/x' });
  const quick = await req('POST', '/api/tickets', page(auth), { kind: 'page', next: '/s/x', launcher: true });
  assert.deepEqual([plain.status, quick.status], [201, 201]);
  assert.equal(plain.body.expiresAt - clock.t, TICKET_MS);
  assert.equal(quick.body.expiresAt - clock.t, LAUNCHER_TICKET_MS);
  assert.match(quick.body.link, /#ticket=[A-Za-z0-9_-]{32}/);
  const listed = await req('GET', '/api/clients', page(auth));
  assert.deepEqual(listed.body.tickets.map((w) => w.expiresAt - w.at).sort((a, b) => a - b), [LAUNCHER_TICKET_MS, TICKET_MS]);
  clock.t += LAUNCHER_TICKET_MS;
  assert.deepEqual([(await claim(TICKET_LINK.exec(quick.body.link)[1])).status], [410]);
  assert.equal((await claim(TICKET_LINK.exec(plain.body.link)[1])).status, 200);
  const terminal = await req('POST', '/api/tickets', page(auth), { kind: 'terminal', launcher: true });
  assert.equal(terminal.status, 400, 'a terminal ticket is never handed to a launcher');
  const odd = await req('POST', '/api/tickets', page(auth), { kind: 'page', launcher: 'yes' });
  assert.equal(odd.status, 400, 'launcher is true or absent');
});

test('6 22 guessed tickets: the last answers 429 throttled', async (t) => {
  const { claim } = await boot(t);
  let last;
  const statuses = [];
  for (let i = 0; i < 22; i += 1) { last = await claim(`guess${i}`.padEnd(32, 'q')); statuses.push(last.status); }
  assert.deepEqual([last.status, last.body.code], [429, 'throttled']);
  assert.deepEqual(statuses.slice(0, 20), Array(20).fill(401));
  assert.equal((await claim('')).status, 429, 'an empty ticket is a wrong one');
});

test('7 rotate: the old token, every credential and every waiting ticket stop working; the caller gets the new token; streams end', async (t) => {
  const { claim, auth, req, base } = await boot(t);
  const old = page(auth);
  const term = (await claim((await req('POST', '/api/tickets', old, { kind: 'terminal' })).body.ticket)).body;
  const waiting = (await req('POST', '/api/tickets', old, { kind: 'page' })).body.ticket;
  const stream = await fetch(`${base}/api/stream`, { headers: old });
  const reader = stream.body.getReader();
  await reader.read();
  const rotated = await req('POST', '/api/rotate', old, {});
  assert.equal(rotated.status, 200);
  assert.match(rotated.body.token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal((await req('GET', '/api/overview', old)).status, 401);
  assert.equal((await req('GET', '/api/overview', cred(term.credential))).status, 401);
  assert.equal((await req('GET', '/api/overview', { 'x-centaur-token': rotated.body.token })).status, 200);
  assert.equal((await claim(waiting)).status, 410);
  let done = false;
  for (let i = 0; i < 5 && !done; i += 1) done = (await reader.read()).done;
  assert.ok(done, 'the stream opened with the old token ends');
  const alarms = (await req('GET', '/api/clients', { 'x-centaur-token': rotated.body.token })).body.alarms;
  assert.deepEqual(alarms.map((a) => [a.what, a.by]), [['rotated', 'page']]);
});

test('8 a restarted tower: the old token and the old credential are 401', async (t) => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const A = await runTower({ port: 0, home, root: [root], quiet: true });
  const term = A.auth.claim(A.auth.mintTicket('terminal').ticket, { peer: 'test' });
  const oldToken = A.token;
  await A.stop();
  const B = await runTower({ port: 0, home, root: [root], quiet: true });
  t.after(() => B.stop());
  assert.equal((await fetch(`${B.base}/api/overview`, { headers: { 'x-centaur-token': oldToken } })).status, 401);
  assert.equal((await fetch(`${B.base}/api/overview`, { headers: cred(term.credential) })).status, 401);
  assert.equal((await fetch(`${B.base}/api/overview`, { headers: { 'x-centaur-token': B.token } })).status, 200);
});

test('a terminal credential decides a real gate request: the hook hears the terminal\'s deny', async (t) => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const app = await runTower({ port: 0, home, root: [root], quiet: true });
  t.after(() => app.stop());
  const H = { 'content-type': 'application/json' };
  const ticket = await (await fetch(`${app.base}/api/tickets`, { method: 'POST', headers: { ...H, 'x-centaur-token': app.token }, body: JSON.stringify({ kind: 'terminal', label: 'WT pane 2' }) })).json();
  const term = await (await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket.ticket } })).json();
  const T = { ...H, ...cred(term.credential) };
  assert.equal((await fetch(`${app.base}/api/presence`, { method: 'POST', headers: T, body: '{}' })).status, 200);
  const waiting = handleHook({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force origin main' } }, { state: new State(home) });
  let pending;
  for (let i = 0; i < 200 && !pending; i += 1) {
    pending = (await (await fetch(`${app.base}/api/approvals`, { headers: T })).json()).pending?.[0];
    if (!pending) await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(pending, 'the request reached the desk');
  const decided = await fetch(`${app.base}/api/approvals/${pending.id}`, { method: 'POST', headers: T, body: JSON.stringify({ decision: 'deny', note: 'from the terminal', shownLength: 'git push --force origin main'.length }) });
  assert.equal(decided.status, 200);
  const out = await waiting;
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /from the terminal/);
});

test('the actor is written into what the legacy handlers do; a `by` in the body is ignored; presence is per actor', async (t) => {
  const calls = [];
  const spy = (desk) => new Proxy(desk, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function' || !['queueDirective', 'setNorthStar', 'markWatching', 'decideApproval', 'cancelDirective', 'confirmNorthStar'].includes(prop)) return typeof value === 'function' ? value.bind(target) : value;
      return (...args) => { calls.push([prop, args.at(-1)]); return value.apply(target, args); };
    },
  });
  const { auth, req, claim, desk, index } = await boot(t, { desk: spy });
  const seen = [];
  const markSeen = index.markSeen.bind(index);
  index.markSeen = (...args) => { seen.push(args.at(-1)); return markSeen(...args); };
  const term = (await claim(auth.mintTicket('terminal', { label: 'WT pane 2' }).ticket)).body;
  const con = auth.mintConsole('관제 터미널');
  const P = page(auth);
  assert.equal((await req('POST', `/api/sessions/${SID}/directives`, P, { text: '테스트부터', by: 'mallory' })).status, 201);
  assert.equal((await req('PUT', `/api/sessions/${SID}/northstar`, cred(con.credential), { text: 'API 호환 유지', by: 'mallory' })).status, 200);
  assert.equal((await req('POST', `/api/sessions/${SID}/seen`, cred(term.credential), { by: 'mallory' })).status, 200);
  assert.equal((await req('POST', '/api/presence', cred(term.credential), { by: 'mallory' })).status, 200);
  const a = desk.requestApproval({ sessionId: SID, tool: 'Bash', command: 'git push -f', rule: 'force-push' });
  assert.equal((await req('POST', `/api/approvals/${a.id}`, cred(con.credential), { decision: 'deny', by: 'mallory', shownLength: 'git push -f'.length })).status, 200);
  assert.deepEqual(calls, [
    ['queueDirective', { by: 'page' }],
    ['setNorthStar', { by: '관제 터미널' }],
    ['markWatching', { kind: 'terminal', id: term.id, label: 'WT pane 2' }],
    ['decideApproval', { by: '관제 터미널', shownLength: 'git push -f'.length }],
  ]);
  assert.deepEqual(seen, [{ by: 'WT pane 2' }]);
});

test('/api/health tells an attached terminal who it is, who watches and how long presence lasts', async (t) => {
  const { auth, req, desk } = await boot(t, { desk: (d) => Object.assign(d, { watchers: () => [{ kind: 'page', label: 'page', at: 1 }] }) });
  const h = (await req('GET', '/api/health', page(auth))).body;
  assert.deepEqual(h.you, { kind: 'page', id: 'page', label: 'page' });
  assert.deepEqual(h.watchers, [{ kind: 'page', label: 'page', at: 1 }]);
  assert.deepEqual(h.console, { presenceMinutes: 2 });
  assert.equal(h.auth, true);
  assert.ok(!JSON.stringify(h).includes(auth.token), 'health carries no secret');
  delete desk.watchers;
  assert.deepEqual((await req('GET', '/api/health', page(auth))).body.watchers, [], 'a desk without per-actor presence lists nobody');
});

test('/api/health says whether turn-end directives go (directives.onStop) and how far they chain (directives.chain), as the policy in force reads it', async (t) => {
  const { auth, req, state } = await boot(t);
  const said = async () => (await req('GET', '/api/health', page(auth))).body.directives;
  assert.deepEqual(await said(), { chain: 1, onStop: true }, 'the defaults');
  fs.writeFileSync(state.configFile(), JSON.stringify({ directives: { chain: 3 } }));
  assert.deepEqual(await said(), { chain: 3, onStop: true }, 'read again as the file changes');
  fs.writeFileSync(state.configFile(), JSON.stringify({ directives: { chain: 0 } }));
  assert.deepEqual(await said(), { chain: 0, onStop: true }, 'chain off');
  fs.writeFileSync(state.configFile(), JSON.stringify({ directives: { onStop: false } }));
  assert.deepEqual(await said(), { chain: 1, onStop: false }, 'turn-end delivery off: the hook asks for nothing at a turn end, whatever the chain');
  fs.writeFileSync(state.configFile(), JSON.stringify({ directives: { chain: 99, onStop: 'no' } }));
  assert.deepEqual(await said(), { chain: 1, onStop: true }, 'out of range or of the wrong type: the defaults, which the hooks read too (readPolicy)');
});

test('POST /api/tickets: a page ticket comes with a link that opens the page, at an in-app address when asked; labels are cleaned', async (t) => {
  const { auth, req, claim, base } = await boot(t);
  const p = await req('POST', '/api/tickets', page(auth), { kind: 'page', next: `/s/${SID}` });
  assert.equal(p.status, 201);
  assert.equal(p.body.link, `${base}/#ticket=${p.body.ticket}&next=${encodeURIComponent(`/s/${SID}`)}`);
  const evil = await req('POST', '/api/tickets', page(auth), { kind: 'page', next: 'javascript:alert(1)' });
  assert.equal(evil.body.link, `${base}/#ticket=${evil.body.ticket}`);
  const odd = await req('POST', '/api/tickets', page(auth), { kind: 'terminal', label: '\u001b]0;x\u0007WT\u202e', by: 'mallory' });
  assert.equal(odd.body.label, ']0;xWT');
  const bad = await req('POST', '/api/tickets', page(auth), { kind: 'root' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'bad_kind', 'a kind of ticket the tower does not make is refused with a code the page words');
  const con = auth.mintConsole('관제 터미널');
  assert.equal((await req('POST', '/api/tickets', cred(con.credential), { kind: 'terminal' })).status, 201, 'the console may mint');
  const term = (await claim(odd.body.ticket)).body;
  const listed = (await req('GET', '/api/clients', page(auth))).body.clients.find((c) => c.id === term.id);
  assert.equal(listed.by, 'page', 'who minted the ticket is recorded, not who the body says');
});

test('every authority route but the claim is 401 without credentials, and 403 origin_refused for a write from another origin', async (t) => {
  const { auth, req, claim } = await boot(t);
  const term = (await claim(auth.mintTicket('terminal').ticket)).body;
  const writes = [['POST', '/api/tickets', { kind: 'terminal' }], ['DELETE', `/api/clients/${term.id}`], ['POST', '/api/rotate', {}]];
  for (const [method, p, body] of [...writes, ['GET', '/api/clients']]) {
    assert.equal((await req(method, p, {}, body)).status, 401, `${method} ${p} without credentials`);
    assert.equal((await req(method, p, { 'x-centaur-token': 'not-the-token' }, body)).status, 401, `${method} ${p} with a wrong token`);
  }
  for (const [method, p, body] of writes) {
    const r = await req(method, p, { ...page(auth), origin: 'https://evil.example.com' }, body);
    assert.deepEqual([r.status, r.body.code], [403, 'origin_refused'], `${method} ${p} from another origin`);
  }
  assert.equal((await req('GET', '/api/overview', cred(term.credential))).status, 200, 'none of the refused writes revoked or rotated anything');
});

test('claim answers only to the tower\'s own origin and host, over http or https; a GET is not a claim (verify F3)', async (t) => {
  const { auth, claim, base } = await boot(t);
  const { ticket } = auth.mintTicket('page');
  const host = new URL(base).host;
  for (const origin of ['https://evil.example.com', 'null', `http://${host}.evil.example.com`]) {
    const refused = await claim(ticket, { origin });
    assert.deepEqual([refused.status, refused.body.code], [403, 'origin_refused'], origin);
  }
  assert.equal((await fetch(`${base}/api/claim`, { headers: { 'x-centaur-ticket': ticket } })).status, 401, 'GET /api/claim is no route: without a token it is 401');
  const ok = await claim(ticket, { origin: base });
  assert.equal(ok.status, 200, 'the refused claims did not spend it');
  // A TLS proxy in front that keeps the Host: the page is https://<Host>, and it gets in.
  const tls = await claim(auth.mintTicket('page').ticket, { origin: `https://${host}` });
  assert.deepEqual([tls.status, tls.body.token], [200, auth.token]);
});

test('every write takes https://<Host> as the tower\'s own origin, and refuses any other with origin_refused (verify F3)', async (t) => {
  const { auth, req, base } = await boot(t);
  const host = new URL(base).host;
  assert.equal((await req('POST', '/api/presence', { ...page(auth), origin: `https://${host}` }, {})).status, 200);
  assert.equal((await req('POST', `/api/sessions/${SID}/directives`, { ...page(auth), origin: `https://${host}` }, { text: '테스트부터' })).status, 201);
  const refused = await req('POST', '/api/presence', { ...page(auth), origin: 'https://127.0.0.2:1' }, {});
  assert.deepEqual([refused.status, refused.body.code], [403, 'origin_refused']);
});

test('--no-auth: every /api request is the page; the claim route still answers', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const app = await runTower({ port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true, auth: false });
  t.after(() => app.stop());
  assert.equal(app.url, `${app.base}/`);
  assert.equal((await fetch(`${app.base}/api/overview`)).status, 200);
  assert.deepEqual((await (await fetch(`${app.base}/api/health`)).json()).you, { kind: 'page', id: 'page', label: 'page' });
});

// ── the tower console ───────────────────────────────────────────────────────────────────────────

/** Runs `fn` with the console writing into `lines` (which `fn` may read as it goes). */
async function captured(lines, fn) {
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const m of Object.keys(original)) console[m] = (...a) => lines.push(a.map(String).join(' '));
  try { await fn(); } finally { Object.assign(console, original); }
  return lines;
}

test('runTower: the url getter mints a fresh one-time link on every read; the token is in memory only', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const app = await runTower({ port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true });
  t.after(() => app.stop());
  const [a, b] = [app.url, app.url];
  assert.notEqual(a, b);
  assert.match(a, new RegExp(`^${app.base.replace(/\./g, '\\.')}/#ticket=[A-Za-z0-9_-]{32}$`));
  assert.ok(!a.includes(app.token));
  const claimed = await (await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': TICKET_LINK.exec(b)[1] } })).json();
  assert.equal(claimed.token, app.token);
  assert.ok(!JSON.stringify(Object.fromEntries(Object.entries(app).filter(([, v]) => typeof v !== 'object'))).includes(app.token));
  assert.ok(!Object.keys(app).includes('token') && !Object.keys(app).includes('url'), 'neither is an enumerable field that a log of the object would print');
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  assert.ok(files(app.state.home).length > 0, 'the tower wrote its state');
  assert.deepEqual(files(app.state.home).filter((f) => fs.readFileSync(f, 'utf8').includes(app.token)), [], 'no file in the state directory holds the token');
});

const UNTIL = /one use · until \d\d:\d\d:\d\d/;

test('runTower prints one ticket link at start, never the token; one key mints nothing: t shows two digits and only the right one, within five seconds, makes a link or a ticket (security F4)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const input = new PassThrough();
  const clock = { t: Date.parse('2026-12-03T14:00:00Z') };
  let app;
  const lines = [];
  t.after(() => app?.stop());
  // Every line the tower reads is answered with a line at once: wait for that answer, not for a fixed time.
  const ANSWER = /^\s*(keys|confirm|cancelled|too late|open|ticket|!)\s/;
  const send = async (line) => {
    const before = lines.length;
    input.write(`${line}\n`);
    for (const end = Date.now() + 5_000; !lines.slice(before).some((l) => ANSWER.test(l));) {
      assert.ok(Date.now() < end, `the tower answers ${JSON.stringify(line)}:\n${lines.join('\n')}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const shown = () => {
    const m = /type (\d) for a page link, or (\d) for a terminal ticket/.exec(lines.findLast((l) => /^\s*confirm\s/.test(l)) ?? '');
    assert.ok(m, `a confirm line names the digits:\n${lines.join('\n')}`);
    return { page: m[1], terminal: m[2] };
  };
  const count = (kind) => app.auth.waitingTickets().filter((w) => w.kind === kind).length;
  const keysShown = () => lines.filter((l) => /^\s*keys\s+t\b/.test(l)).length;
  await captured(lines, async () => {
    app = await runTower({ port: 0, home: tmpDir('centaur-home-'), root: [root], input, clock: () => clock.t });
    assert.deepEqual([count('page'), count('terminal')], [1, 0], 'the start link');
    assert.equal(keysShown(), 1, 'the keys are named at start');
    const strays = ['', '', 'x', 'help me', '5', '7'];
    for (const [i, stray] of strays.entries()) {
      await send(stray);
      assert.equal(keysShown(), 2 + i, `a line that is none of the keys names them again: ${JSON.stringify(stray)}`);
    }
    assert.deepEqual([count('page'), count('terminal')], [1, 0], 'Enter, a stray line or a digit with nothing asked mints nothing');
    await send('t');
    let d = shown();
    assert.notEqual(d.page, d.terminal);
    assert.match(`${d.page}${d.terminal}`, /^[2-9]{2}$/);
    await send(['2', '3', '4', '5', '6', '7', '8', '9'].find((x) => x !== d.page && x !== d.terminal));
    await send(d.page);
    assert.deepEqual([count('page'), count('terminal')], [1, 0], 'a wrong digit cancels, and the right one after it is too late');
    await send('ㅅ');
    d = shown();
    clock.t += 5_001;
    await send(d.page);
    assert.deepEqual([count('page'), count('terminal')], [1, 0], 'the right digit after five seconds makes nothing');
    await send('T');
    d = shown();
    clock.t += 4_000;
    await send(d.page);
    await send(d.page);
    assert.deepEqual([count('page'), count('terminal')], [2, 0], 't, then the page digit: one link, and the digit again makes no second');
    await send('t');
    await send(shown().terminal);
    assert.deepEqual([count('page'), count('terminal')], [2, 1], 't, then the terminal digit: one ticket');
    // a used link opened again: the console hears the alarm
    const first = TICKET_LINK.exec(lines.find((l) => /^\s*open\s/.test(l)))[1];
    await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': first, 'user-agent': 'Interceptor' } });
    await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': first, 'user-agent': 'HumanBrowser' } });
    await app.stop();
  });
  const text = lines.join('\n');
  assert.ok(!text.includes(app.token), 'the run token is never printed');
  const opens = lines.filter((l) => /^\s*open\s+http/.test(l));
  assert.equal(opens.length, 2, `the start link and the one asked for:\n${text}`);
  for (const l of opens) assert.match(l, UNTIL, 'a link is printed with the time it stops working');
  assert.notEqual(TICKET_LINK.exec(opens[0])[1], TICKET_LINK.exec(opens[1])[1]);
  // Not \b after the ticket: one that ends in '-' has no word boundary before the space (it failed 1 run in 64).
  const tickets = lines.filter((l) => /^\s*ticket\s+[A-Za-z0-9_-]{32}(?=\s)/.test(l));
  assert.equal(tickets.length, 1);
  assert.match(tickets[0], UNTIL);
  assert.ok(!text.includes('help me'), 'what was typed is not echoed');
  assert.equal(input.listenerCount('data'), 0, 'stop() lets go of the input');
  // The alarm does not accuse the second opener: whoever opened the link first holds the token (security F5).
  const alarm = lines.find((l) => /!.*link was opened again/.test(l));
  assert.ok(alarm, text);
  assert.match(alarm, /first: 127\.0\.0\.1 · Interceptor; now: 127\.0\.0\.1 · HumanBrowser/);
  assert.match(alarm, /whoever opened it first holds the access token/);
  assert.match(alarm, /twice yourself/);
  assert.doesNotMatch(alarm, /If the second was not you/);
});

test('--open: only the browser launcher gets a ticket; the terminal prints the address without one (security F1)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const launched = [];
  const lines = [];
  let app;
  t.after(() => app?.stop());
  await captured(lines, async () => { app = await runTower({ open: true, launch: (url) => launched.push(url), port: 0, home: tmpDir('centaur-home-'), root: [root], input: null }); });
  assert.equal(launched.length, 1);
  assert.match(launched[0], TICKET_LINK);
  const text = lines.join('\n');
  assert.doesNotMatch(text, /ticket=/, text);
  assert.ok(lines.some((l) => l.trim().startsWith(`open    ${app.base}/ `)), text);
  assert.deepEqual(app.auth.waitingTickets().map((w) => w.by), ['launcher'], 'no ticket waits but the one the launcher holds');
});

test('listening on every address: the other addresses are printed without a ticket; one ticket waits (security F1)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const lines = [];
  let app;
  t.after(() => app?.stop());
  await captured(lines, async () => { app = await runTower({ host: '0.0.0.0', port: 0, home: tmpDir('centaur-home-'), root: [root], input: null }); });
  const also = lines.filter((l) => /^\s*also\s/.test(l));
  for (const l of also) assert.match(l, /^\s*also\s+http:\/\/\S+:\d+\/$/, l);
  assert.equal(lines.filter((l) => /ticket=/.test(l)).length, 1, lines.join('\n'));
  assert.equal(app.auth.waiting(), 1);
});

test('--no-auth says so when the tower starts; with authentication on it does not (verify F2, security F3)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  for (const [auth, warned] of [[false, true], [true, false]]) {
    const lines = [];
    let app;
    await captured(lines, async () => { app = await runTower({ auth, port: 0, home: tmpDir('centaur-home-'), root: [root], input: null }); });
    await app.stop();
    assert.equal(lines.some((l) => /! authentication is off \(--no-auth\)/.test(l)), warned, lines.join('\n'));
  }
});

test('--open hands the browser launcher a 30-second one-time link; /open/<nonce> is gone', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const launched = [];
  const app = await runTower({ open: true, launch: (url) => launched.push(url), port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true });
  t.after(() => app.stop());
  assert.equal(launched.length, 1);
  assert.ok(!launched[0].includes(app.token) && !launched[0].includes('token='), launched[0]);
  const ticket = TICKET_LINK.exec(launched[0])[1];
  assert.equal(app.auth.clients().length, 0);
  const listed = app.auth.waitingTickets().find((w) => w.by === 'launcher');
  assert.equal(listed.expiresAt - listed.at, LAUNCHER_TICKET_MS);
  assert.equal((await fetch(`${app.base}/open/${ticket}`, { redirect: 'manual' })).status, 404);
  assert.equal((await (await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token, app.token);
});

/** Runs the CLI until it printed its link, claims the link for the token, then stops it; returns all it printed and the token. */
function cliTower(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let token = null;
    let asked = false;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`no link in time: ${out}`)); }, 20_000);
    const look = async () => {
      const m = /open\s+(http:\/\/\S+)#ticket=([A-Za-z0-9_-]{32})/.exec(out);
      if (!m || asked) return;
      asked = true;
      const res = await fetch(`${m[1]}api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': m[2] } });
      token = (await res.json()).token;
      // a second claim of the same link: the console prints an alarm, which must not carry the token either
      await fetch(`${m[1]}api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': m[2] } });
      setTimeout(() => child.kill('SIGTERM'), 300);
    };
    child.stdout.on('data', (d) => { out += d; look().catch(reject); });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', () => { clearTimeout(timer); resolve({ out, token }); });
  });
}

test('centaur demo and centaur tower: everything they print, stdout and stderr, holds no run token', async () => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  for (const args of [['demo', '--port', '0'], ['tower', '--port', '0', '--home', home, '--root', root]]) {
    const { out, token } = await cliTower(args);
    assert.match(token ?? '', /^[A-Za-z0-9_-]{32}$/, `the printed link was claimed for a token (${args[0]})`);
    assert.ok(!out.includes(token), `${args[0]} printed its token:\n${out}`);
    assert.match(out, /open\s+http:\/\/127\.0\.0\.1:\d+\/#ticket=/);
  }
});

test('centaur tower --ticket x is a usage error: no option, variable or file carries a ticket', () => {
  const r = spawnSync(process.execPath, [BIN, 'tower', '--ticket', 'x'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown option --ticket/);
});

test('the snapshot holds no clients, no alarms and no secret of the door', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const state = new State(tmpDir('centaur-home-'));
  const desk = new Desk({ state, readOnly: true });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const data = await buildSnapshot(index, {});
  const keys = new Set();
  const walk = (v) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } };
  walk(data);
  for (const k of ['clients', 'alarms', 'credential', 'ticket', 'token']) assert.ok(!keys.has(k), `snapshot has a "${k}" key`);
});

// ── the tower in a job-control shell ────────────────────────────────────────────────────────────

/**
 * Drives `bash -i` in a pseudo-terminal, as a person at a Linux or macOS terminal does: starts the tower as a background
 * job, types into the shell, brings the tower to the foreground and asks it for a link, puts it back with Ctrl-Z and
 * `bg`, types again. A background job that reads its terminal is stopped by SIGTTIN, and a stopped tower answers nobody.
 */
const JOBS = String.raw`
import os, pty, sys, time, select, json, re, signal, urllib.request, urllib.error
root, home, claude = sys.argv[1], sys.argv[2], sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(root)
    os.environ['PS1'] = '$ '
    os.environ['TERM'] = 'dumb'
    os.execvp('bash', ['bash', '--norc', '--noprofile', '-i'])
out = b''
def pump(t):
    global out
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try: out += os.read(fd, 65536)
            except OSError: return
def until(pattern, t, since):
    end = time.time() + t
    while time.time() < end:
        m = re.search(pattern, out[since:].decode('utf8', 'replace'))
        if m: return m
        pump(0.1)
    return None
def say(text): os.write(fd, text.encode('utf8'))
def answers(port):
    try:
        with urllib.request.urlopen('http://127.0.0.1:%d/api/health' % port, timeout=3) as r: return r.status
    except urllib.error.HTTPError as e: return e.code
    except Exception: return 0
facts = {}
tower = None
try:
    pump(0.5)
    say('node bin/centaur.js tower --port 0 --home %s --root %s &\n' % (home, claude))
    m = until(r'open\s+http://127\.0\.0\.1:(\d+)/', 20, 0)
    port = int(m.group(1))
    m = until(r'\[1\]\s+(\d+)', 2, 0)
    tower = int(m.group(1)) if m else None
    for i in range(3):
        say('echo typed-%d\n' % i); pump(0.3)
    mark = len(out)
    say('jobs -l\n'); pump(0.5)
    facts['jobsBackground'] = out[mark:].decode('utf8', 'replace')
    facts['background'] = answers(port)
    mark = len(out)
    say('fg\n'); pump(1)
    say('t\n')
    m = until(r'type (\d) for a page link', 5, mark)
    facts['confirm'] = bool(m)
    if m:
        mark = len(out)
        say(m.group(1) + '\n')
        facts['minted'] = bool(until(r'open\s+http://127\.0\.0\.1:\d+/#ticket=', 5, mark))
    say('\x1a'); pump(1)
    say('bg\n'); pump(0.5)
    for i in range(3):
        say('echo typed-again-%d\n' % i); pump(0.3)
    mark = len(out)
    say('jobs -l\n'); pump(0.5)
    facts['jobsAfterBg'] = out[mark:].decode('utf8', 'replace')
    facts['afterBg'] = answers(port)
    say('kill %1\n'); pump(1)
finally:
    facts['out'] = out.decode('utf8', 'replace')[-4000:]
    for p in [tower, pid]:
        try:
            if p: os.kill(p, signal.SIGKILL)
        except OSError: pass
    print(json.dumps(facts))
`;
const canDrive = process.platform !== 'win32'
  && spawnSync('python3', ['-I', '-c', 'import pty'], { stdio: 'ignore' }).status === 0
  && spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0;

test('a tower in the background keeps answering, started with & or put there with Ctrl-Z and bg; brought to the foreground it reads keys again (verify F1)', { skip: !canDrive && 'needs python3 and bash on a POSIX system' }, () => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, one());
  const r = spawnSync('python3', ['-I', '-c', JOBS, ROOT, home, root], { encoding: 'utf8', timeout: 90_000 });
  const facts = JSON.parse(r.stdout.trim().split('\n').at(-1) || '{}');
  const why = `\n${facts.out ?? r.stderr}`;
  assert.equal(facts.background, 401, `started with &, the tower answers (401: no token was sent)${why}`);
  assert.match(facts.jobsBackground, /Running/, why);
  assert.equal(facts.confirm, true, `in the foreground, t asks for a digit${why}`);
  assert.equal(facts.minted, true, `and the digit makes a link${why}`);
  assert.equal(facts.afterBg, 401, `after Ctrl-Z and bg, the tower answers${why}`);
  assert.match(facts.jobsAfterBg, /Running/, why);
  assert.doesNotMatch(facts.jobsAfterBg, /Stopped/, why);
});

// ── boot.js: what a link does before first paint ───────────────────────────────────────────────

/** Runs web/js/boot.js against a stand-in page: a hash, what the browser stores, and how the tower answers a claim. */
function boot0({ hash, stored = {}, answer = { status: 200, body: {} } }) {
  const local = new Map(Object.entries(stored));
  const storage = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } });
  const attrs = {};
  const claims = [];
  let address = null;
  class XMLHttpRequest {
    open(method, url) { this.req = { method, url, headers: {} }; }
    setRequestHeader(k, v) { this.req.headers[k] = v; }
    send() { claims.push(this.req); this.status = answer.status; this.responseText = JSON.stringify(answer.body); }
  }
  const window = { addEventListener: () => {} };
  vm.runInNewContext(fs.readFileSync(path.join(WEB, 'js', 'boot.js'), 'utf8'), {
    window, XMLHttpRequest, navigator: { language: 'ko' },
    document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } },
    location: { hash, pathname: '/', search: '', reload: () => {} },
    history: { replaceState: (a, b, url) => { address = url; } },
    localStorage: storage(local), sessionStorage: storage(new Map()),
  });
  return { claim: attrs['data-claim'] ?? null, token: local.get('centaur.token') ?? null, claims, address };
}

test('boot.js takes no #token= link: what the browser holds stays, nothing is asked, and the address bar is cleared (security F6)', () => {
  const held = 'H'.repeat(32);
  const r = boot0({ hash: `#token=${'A'.repeat(32)}`, stored: { 'centaur.token': held } });
  assert.deepEqual([r.token, r.claims.length, r.address, r.claim], [held, 0, '/#/', 'unknown']);
  const fresh = boot0({ hash: `#token=${'A'.repeat(32)}&next=%2Ftimeline` });
  assert.deepEqual([fresh.token, fresh.address], [null, '/#/timeline']);
});

test('boot.js gives each refusal of a claim its own reason: used, expired, evicted, origin (verify F3, F4)', () => {
  const ticket = 'T'.repeat(32);
  const reasons = Object.fromEntries([
    ['ticket_used', 410], ['ticket_expired', 410], ['ticket_evicted', 410], ['origin_refused', 403], ['ticket_unknown', 401], ['throttled', 429],
  ].map(([code, status]) => [code, boot0({ hash: `#ticket=${ticket}`, answer: { status, body: { error: 'x', code } } }).claim]));
  assert.deepEqual(reasons, { ticket_used: 'used', ticket_expired: 'expired', ticket_evicted: 'evicted', origin_refused: 'origin', ticket_unknown: 'unknown', throttled: 'unknown' });
  const ok = boot0({ hash: `#ticket=${ticket}`, answer: { status: 200, body: { kind: 'page', token: 'K'.repeat(32) } } });
  assert.deepEqual([ok.token, ok.claim, ok.claims[0].headers['x-centaur-ticket']], ['K'.repeat(32), null, ticket]);
});

test('a client that hangs up in the middle of its body is no failure of the tower: nothing is logged, and the next request is answered', async (t) => {
  const { tower, base, auth, req, logged } = await boot(t);
  const { port } = tower.server.address();
  const closed = new Promise((resolve) => { tower.server.once('request', (_, res) => res.once('close', resolve)); });
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(`POST /hook/context HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nx-centaur-hook: 1\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"sessionId":`, () => socket.destroy());
  await closed;
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(logged.filter((l) => /abort|Error|ECONNRESET/i.test(l)), []);
  assert.equal((await req('GET', '/api/overview', page(auth))).status, 200, base);
});
