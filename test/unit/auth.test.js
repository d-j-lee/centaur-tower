// The door's memory (src/server/auth.js): the run token, one-time tickets and the credentials of terminals.
// Pure: the clock and the randomness are passed in, so every expiry and every collision is decided here.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAuth, pageLink, cleanLabel, ownOrigin, AuthError, PAGE, TICKET_MS, LAUNCHER_TICKET_MS, MAX_WAITING, MAX_CLIENTS, MAX_ALARMS, MAX_TICKETS, REMEMBER_MS, THROTTLE } from '../../src/server/auth.js';
import { growth } from '../helpers.js';

/** A clock the test moves. */
const clockAt = (t = 1_000_000) => { const c = () => c.t; c.t = t; return c; };
const peer = (who) => ({ peer: who, host: '127.0.0.1:7373' });
/** Expects an AuthError with this status and code. */
const refuses = (fn, status, code) => assert.throws(fn, (err) => {
  assert.ok(err instanceof AuthError, String(err));
  assert.deepEqual([err.status, err.code], [status, code], err.message);
  return true;
});

test('the run token is 24 random bytes; a ticket is another 24, never the token, and claiming a page ticket gives the token', () => {
  const auth = createAuth({ clock: clockAt() });
  assert.match(auth.token, /^[A-Za-z0-9_-]{32}$/);
  const { ticket, kind, expiresAt } = auth.mintTicket('page', { by: 'tower' });
  assert.match(ticket, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(ticket, auth.token);
  assert.equal(kind, 'page');
  assert.equal(expiresAt, 1_000_000 + TICKET_MS);
  assert.deepEqual(auth.claim(ticket, peer('browser A')), { kind: 'page', token: auth.token });
});

test('the token is in memory only: it is not an enumerable field, so serialising the authority leaks nothing', () => {
  const auth = createAuth({ clock: clockAt() });
  const tok = auth.token;
  assert.ok(!JSON.stringify(auth).includes(tok));
  assert.ok(!Object.keys(auth).includes('token'));
});

test('a ticket never equals the token or another live secret, even when the randomness repeats itself', () => {
  // The first three draws are the same bytes: the token takes them, the ticket must not.
  const same = Buffer.alloc(24, 7);
  let n = 0;
  const random = (size) => { n += 1; return n <= 3 ? same.subarray(0, size) : crypto.randomBytes(size); };
  const auth = createAuth({ clock: clockAt(), random });
  const { ticket } = auth.mintTicket('page');
  assert.notEqual(ticket, auth.token);
  // Randomness that never changes cannot make a secret at all: the authority refuses rather than repeat one.
  const stuck = createAuth({ clock: clockAt(), random: (size) => Buffer.alloc(size, 1) });
  assert.throws(() => stuck.mintTicket('page'), /random/);
});

test('reuse: a used ticket answers 410 ticket_used and raises an alarm that names both peers, once per ticket', () => {
  const clock = clockAt();
  const auth = createAuth({ clock });
  const heard = [];
  auth.on('alarm', (a) => heard.push(a));
  const { ticket } = auth.mintTicket('page', { by: 'tower' });
  auth.claim(ticket, peer('127.0.0.1 · Chrome'));
  clock.t += 5_000;
  refuses(() => auth.claim(ticket, peer('127.0.0.1 · curl/8')), 410, 'ticket_used');
  clock.t += 1_000;
  refuses(() => auth.claim(ticket, peer('127.0.0.1 · wget')), 410, 'ticket_used');
  const alarms = auth.alarms();
  assert.equal(alarms.length, 1, 'a ticket used again and again is one alarm');
  assert.deepEqual([alarms[0].what, alarms[0].kind, alarms[0].first.peer, alarms[0].again.peer, alarms[0].times], ['ticket_used', 'page', '127.0.0.1 · Chrome', '127.0.0.1 · wget', 2]);
  assert.equal(alarms[0].first.at, 1_000_000);
  assert.equal(heard.length, 2, 'every reuse is told to whoever listens');
  assert.ok(!JSON.stringify(alarms).includes(ticket) && !JSON.stringify(alarms).includes(auth.token), 'an alarm carries no secret');
});

test('expiry: ten minutes, thirty seconds for the browser launcher; an expired ticket answers 410 ticket_expired', () => {
  const clock = clockAt();
  const auth = createAuth({ clock });
  const page = auth.mintTicket('page');
  const launcher = auth.mintTicket('page', { ttlMs: LAUNCHER_TICKET_MS });
  const terminal = auth.mintTicket('terminal', { label: 'WT pane 2' });
  clock.t += LAUNCHER_TICKET_MS;
  refuses(() => auth.claim(launcher.ticket, peer('x')), 410, 'ticket_expired');
  clock.t = 1_000_000 + TICKET_MS - 1;
  assert.equal(auth.claim(page.ticket, peer('x')).kind, 'page');
  clock.t += 1;
  refuses(() => auth.claim(terminal.ticket, peer('x')), 410, 'ticket_expired');
  // No ticket lives longer than ten minutes, whatever the caller asks.
  assert.equal(auth.mintTicket('page', { ttlMs: 10 * TICKET_MS }).expiresAt, clock.t + TICKET_MS);
});

test('guessing: 20 wrong claims in a minute → 429 throttled for a minute; a live ticket still gets through; the throttle is an alarm', () => {
  const clock = clockAt();
  const auth = createAuth({ clock });
  const real = auth.mintTicket('page');
  const answers = [];
  for (let i = 0; i < 22; i += 1) {
    try { auth.claim(`guess${i}`.padEnd(32, 'x'), peer('scanner')); } catch (err) { answers.push(`${err.status} ${err.code}`); }
  }
  assert.deepEqual(answers.slice(0, THROTTLE.fails), Array(THROTTLE.fails).fill('401 ticket_unknown'));
  assert.deepEqual(answers.slice(THROTTLE.fails), ['429 throttled', '429 throttled']);
  assert.equal(auth.claim(real.ticket, peer('browser')).kind, 'page', 'the human\'s own link is not jammed by a guesser');
  assert.deepEqual(auth.alarms().map((a) => a.what), ['throttled']);
  clock.t += THROTTLE.blockMs;
  refuses(() => auth.claim('y'.repeat(32), peer('scanner')), 401, 'ticket_unknown');
  // Wrong shapes are wrong tickets too, and never touch the table.
  for (const odd of ['', 'short', 'x'.repeat(200), '../../etc', 42, null, undefined, { ticket: 1 }]) refuses(() => auth.claim(odd, peer('s')), 401, 'ticket_unknown');
});

test('a terminal ticket becomes a labelled credential; only its hash is kept; it identifies the terminal in constant time', () => {
  const clock = clockAt();
  const auth = createAuth({ clock });
  const { ticket } = auth.mintTicket('terminal', { label: 'WT pane 2', by: 'page' });
  const got = auth.claim(ticket, peer('127.0.0.1 · node'));
  assert.equal(got.kind, 'terminal');
  assert.match(got.credential, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(got.label, 'WT pane 2');
  assert.ok(![auth.token, ticket].includes(got.credential));
  clock.t += 3_000;
  assert.deepEqual(auth.who({ 'x-centaur-client': got.credential }), { kind: 'terminal', id: got.id, label: 'WT pane 2' });
  assert.deepEqual(auth.who({ 'x-centaur-token': auth.token }), PAGE);
  assert.equal(auth.who({ 'x-centaur-client': `${got.credential}x` }), null);
  assert.equal(auth.who({ 'x-centaur-token': got.credential }), null, 'a credential is not a token');
  assert.equal(auth.who({ 'x-centaur-client': auth.token }), null, 'the token is not a credential');
  assert.equal(auth.who({}), null);
  const [listed] = auth.clients();
  assert.deepEqual({ ...listed }, { id: got.id, kind: 'terminal', label: 'WT pane 2', by: 'page', at: 1_000_000, seen: 1_003_000, connected: false });
  assert.ok(!JSON.stringify(auth.clients()).includes(got.credential), 'the list holds no credential');
  const release = auth.stream({ kind: 'terminal', id: got.id });
  assert.equal(auth.clients()[0].connected, true);
  release();
  assert.equal(auth.clients()[0].connected, false);
});

test('comparison is constant-time: who() hashes what it is given and compares every stored hash, without an early exit', () => {
  const auth = createAuth({ clock: clockAt() });
  const creds = Array.from({ length: 6 }, (_, i) => auth.claim(auth.mintTicket('terminal', { label: `t${i}` }).ticket, peer('p')).credential);
  const calls = [];
  const real = crypto.timingSafeEqual;
  crypto.timingSafeEqual = (a, b) => { calls.push([a.length, b.length]); return real(a, b); };
  try {
    auth.who({ 'x-centaur-client': creds[0] });
    assert.equal(calls.length, 6, 'a match on the first entry still compares the other five');
    calls.length = 0;
    auth.who({ 'x-centaur-token': 'short' });
    assert.ok(calls.every(([a, b]) => a === 32 && b === 32), 'tokens of any length are compared as digests of one length');
  } finally { crypto.timingSafeEqual = real; }
});

test('caps: at most 8 tickets wait (the oldest gives way and says so: ticket_evicted, not expired), at most 16 credentials', () => {
  const auth = createAuth({ clock: clockAt() });
  const tickets = Array.from({ length: MAX_WAITING + 1 }, () => auth.mintTicket('page').ticket);
  assert.equal(auth.waiting(), MAX_WAITING);
  refuses(() => auth.claim(tickets[0], peer('x')), 410, 'ticket_evicted');
  assert.equal(auth.claim(tickets[1], peer('x')).kind, 'page');
  for (let i = 0; i < MAX_CLIENTS - 1; i += 1) auth.claim(auth.mintTicket('terminal').ticket, peer('x'));
  auth.mintConsole('관제 터미널');
  assert.equal(auth.clients().length, MAX_CLIENTS);
  refuses(() => auth.mintTicket('terminal'), 429, 'client_limit');
  refuses(() => auth.mintConsole('second'), 429, 'client_limit');
  // A terminal ticket minted before the list filled up is not spent by a refused claim.
  const auth2 = createAuth({ clock: clockAt() });
  const early = auth2.mintTicket('terminal').ticket;
  for (let i = 0; i < MAX_CLIENTS; i += 1) auth2.claim(auth2.mintTicket('terminal').ticket, peer('x'));
  refuses(() => auth2.claim(early, peer('x')), 429, 'client_limit');
  auth2.revoke(auth2.clients()[0].id, PAGE);
  assert.equal(auth2.claim(early, peer('x')).kind, 'terminal');
});

test('a used ticket is remembered for ten minutes, apart from the waiting cap: minting cannot push it out (security F2)', () => {
  // evict.sh: the interceptor claims the printed link first, then mints 75 tickets with the token it got.
  const clock = clockAt();
  const auth = createAuth({ clock });
  const printed = auth.mintTicket('page', { by: 'tower' }).ticket;
  const { token } = auth.claim(printed, peer('127.0.0.1 · Interceptor'));
  assert.equal(token, auth.token);
  for (let i = 0; i < 75; i += 1) auth.mintTicket('page', { by: 'page' });
  refuses(() => auth.claim(printed, peer('127.0.0.1 · HumanBrowser')), 410, 'ticket_used');
  const [alarm] = auth.alarms();
  assert.deepEqual([alarm.what, alarm.first.peer, alarm.again.peer], ['ticket_used', '127.0.0.1 · Interceptor', '127.0.0.1 · HumanBrowser']);
  // Minting and claiming as fast as it can: the tower stops minting before it forgets, and says so once.
  let stopped = null;
  for (let i = 0; i < 5 * MAX_TICKETS && !stopped; i += 1) {
    try { auth.claim(auth.mintTicket('page', { by: 'page' }).ticket, peer('127.0.0.1 · Interceptor')); } catch (err) { stopped = err; }
  }
  assert.ok(stopped instanceof AuthError, String(stopped));
  assert.deepEqual([stopped.status, stopped.code], [429, 'ticket_limit']);
  refuses(() => auth.mintTicket('terminal'), 429, 'ticket_limit');
  assert.ok(auth.size() <= MAX_TICKETS, `tickets held: ${auth.size()}`);
  assert.deepEqual(auth.alarms().map((a) => a.what), ['ticket_used', 'ticket_limit'], 'the limit is one alarm, not one per refusal');
  refuses(() => auth.claim(printed, peer('127.0.0.1 · HumanBrowser 2')), 410, 'ticket_used');
  // Ten minutes after it was spent, a ticket is forgotten and minting works again.
  clock.t += TICKET_MS + 1;
  refuses(() => auth.claim(printed, peer('a')), 401, 'ticket_unknown');
  assert.equal(auth.mintTicket('page').kind, 'page');
  // Held now: the new one, and the eight that waited unclaimed, which expired just now and are remembered from now.
  assert.ok(auth.size() <= MAX_WAITING + 1, `nothing spent ten minutes ago is held: ${auth.size()}`);
});

test('an evicted ticket keeps its own answer while it is remembered, however many are minted after it (verify F4)', () => {
  const clock = clockAt();
  const auth = createAuth({ clock });
  const first = auth.mintTicket('page', { by: 'tower' }).ticket;
  for (let i = 0; i < 100; i += 1) { auth.mintTicket('page'); clock.t += 1_000; }
  refuses(() => auth.claim(first, peer('x')), 410, 'ticket_evicted');
  assert.deepEqual(auth.alarms(), [], 'an evicted ticket was never used: no alarm');
});

test('alarms are capped: the newest are kept', () => {
  const clock = clockAt();
  const auth = createAuth({ clock });
  const used = Array.from({ length: MAX_ALARMS + 10 }, (_, i) => { const t = auth.mintTicket('page', { label: `n${i}` }).ticket; auth.claim(t, peer('a')); return t; });
  // A second apart: a minute of reuses, well inside the ten minutes a used ticket is remembered.
  for (const t of used) { refuses(() => auth.claim(t, peer('b')), 410, 'ticket_used'); clock.t += 1_000; }
  const kept = auth.alarms();
  assert.equal(kept.length, MAX_ALARMS);
  assert.equal(kept.at(-1).label, `n${MAX_ALARMS + 9}`, 'the newest alarm is kept');
  assert.ok(!kept.some((a) => a.label === 'n0'), 'the oldest gave way');
});

test('a console credential is minted in process, labelled, and acts like the page but is listed and revocable', () => {
  const auth = createAuth({ clock: clockAt() });
  const con = auth.mintConsole('관제 터미널');
  assert.deepEqual(auth.who({ 'x-centaur-client': con.credential }), { kind: 'console', id: con.id, label: '관제 터미널' });
  assert.deepEqual(auth.clients().map((c) => [c.kind, c.label]), [['console', '관제 터미널']]);
  auth.revoke(con.id, PAGE);
  assert.equal(auth.who({ 'x-centaur-client': con.credential }), null);
});

test('revoke: a terminal may revoke only itself; an unknown id is 404; revocation is told to listeners', () => {
  const auth = createAuth({ clock: clockAt() });
  const a = auth.claim(auth.mintTicket('terminal', { label: 'a' }).ticket, peer('x'));
  const b = auth.claim(auth.mintTicket('terminal', { label: 'b' }).ticket, peer('x'));
  const actorA = auth.who({ 'x-centaur-client': a.credential });
  const told = [];
  auth.on('revoke', (r) => told.push(r.id));
  refuses(() => auth.revoke(b.id, actorA), 403, 'not_allowed');
  assert.deepEqual(auth.revoke(a.id, actorA), { id: a.id, kind: 'terminal', label: 'a' });
  assert.equal(auth.who({ 'x-centaur-client': a.credential }), null);
  refuses(() => auth.revoke(a.id, PAGE), 404, 'client_unknown');
  assert.deepEqual(told, [a.id]);
});

test('rotate: a new token; every credential and waiting ticket stops working; an alarm names who rotated', () => {
  const auth = createAuth({ clock: clockAt() });
  const old = auth.token;
  const term = auth.claim(auth.mintTicket('terminal').ticket, peer('x'));
  const con = auth.mintConsole('관제 터미널');
  const waiting = auth.mintTicket('page').ticket;
  const told = [];
  auth.on('rotate', () => told.push('rotate'));
  const fresh = auth.rotate(PAGE);
  assert.notEqual(fresh, old);
  assert.equal(auth.token, fresh);
  assert.equal(auth.who({ 'x-centaur-token': old }), null);
  assert.deepEqual(auth.who({ 'x-centaur-token': fresh }), PAGE);
  assert.equal(auth.who({ 'x-centaur-client': term.credential }), null);
  assert.equal(auth.who({ 'x-centaur-client': con.credential }), null);
  assert.deepEqual(auth.clients(), []);
  refuses(() => auth.claim(waiting, peer('x')), 410, 'ticket_expired');
  assert.deepEqual(auth.alarms().map((a) => [a.what, a.by]), [['rotated', 'page']]);
  assert.deepEqual(told, ['rotate']);
});

test('restart: a new authority knows nothing of the last one', () => {
  const before = createAuth({ clock: clockAt() });
  const term = before.claim(before.mintTicket('terminal').ticket, peer('x'));
  const after = createAuth({ clock: clockAt() });
  assert.equal(after.who({ 'x-centaur-token': before.token }), null);
  assert.equal(after.who({ 'x-centaur-client': term.credential }), null);
});

test('claim checks the Origin: when a browser sends one it must be the tower\'s own address, over http or https (verify F3)', () => {
  const auth = createAuth({ clock: clockAt() });
  const { ticket } = auth.mintTicket('page');
  for (const origin of ['https://evil.example.com', 'null', 'http://127.0.0.1:7374', 'https://127.0.0.1', 'http://127.0.0.1:7373.evil.example.com']) {
    refuses(() => auth.claim(ticket, { peer: 'x', origin, host: '127.0.0.1:7373' }), 403, 'origin_refused');
  }
  assert.equal(auth.claim(ticket, { peer: 'x', origin: 'http://127.0.0.1:7373', host: '127.0.0.1:7373' }).kind, 'page', 'the refused claims did not spend it');
  // Behind a TLS proxy that keeps the Host, the page is https://<Host>: the same name and port, so the same site.
  const { ticket: second } = auth.mintTicket('page');
  assert.equal(auth.claim(second, { peer: 'x', origin: 'https://tower.example.net', host: 'tower.example.net' }).kind, 'page');
  assert.equal(ownOrigin('https://tower.example.net', 'tower.example.net'), true);
  assert.equal(ownOrigin('https://tower.example.net:443', 'tower.example.net'), false, 'the exact Host, as the request carried it');
  assert.equal(ownOrigin('http://tower.example.net', 'other.example.net'), false);
});

test('labels are text for a screen: control and direction characters are dropped, and they are short', () => {
  assert.equal(cleanLabel('WT\u001b]0;pwned\u0007 pane\u202e 2\u2028x'), 'WT]0;pwned pane 2 x');
  assert.equal(cleanLabel('  '), '');
  assert.equal(cleanLabel(42), '');
  assert.equal([...cleanLabel('가'.repeat(100))].length, 40);
  const auth = createAuth({ clock: clockAt() });
  const got = auth.claim(auth.mintTicket('terminal', { label: '\u001b[31mred' }).ticket, peer('x'));
  assert.equal(got.label, '[31mred');
  const plain = auth.claim(auth.mintTicket('terminal').ticket, peer('x'));
  assert.match(plain.label, /^terminal \d+$/);
});

test('pageLink carries the ticket after # and an in-app address only when it is one', () => {
  assert.equal(pageLink('http://127.0.0.1:7373', 'T'.repeat(32)), `http://127.0.0.1:7373/#ticket=${'T'.repeat(32)}`);
  // The address as the page writes it (the id escaped once); the link escapes it again, and the page reads it back once.
  assert.equal(pageLink('http://127.0.0.1:7373', 'T'.repeat(32), { next: `/s/${encodeURIComponent('abc def')}` }), `http://127.0.0.1:7373/#ticket=${'T'.repeat(32)}&next=%2Fs%2Fabc%2520def`);
  assert.equal(pageLink('http://127.0.0.1:7373', 'T'.repeat(32), { next: '/s/abc def' }), `http://127.0.0.1:7373/#ticket=${'T'.repeat(32)}`, 'an address the page would not write is left out');
  assert.equal(pageLink('http://127.0.0.1:7373', 'T'.repeat(32), { next: 'javascript:alert(1)' }), `http://127.0.0.1:7373/#ticket=${'T'.repeat(32)}`);
  assert.equal(pageLink('http://127.0.0.1:7373', 'T'.repeat(32), { next: '//evil.example.com' }), `http://127.0.0.1:7373/#ticket=${'T'.repeat(32)}`);
});

test('who() and claim() stay flat as the tables fill', () => {
  const fill = (n) => {
    const clock = clockAt();
    const auth = createAuth({ clock });
    for (let i = 0; i < Math.min(n, MAX_CLIENTS); i += 1) auth.claim(auth.mintTicket('terminal').ticket, peer('x'));
    // As fast as the ticket limit lets: one ticket each time ten minutes' worth of spent ones, the credentials' tickets
    // and the next one still fit under MAX_TICKETS, so the memory of spent tickets stays as full as it can be.
    const every = Math.ceil(REMEMBER_MS / (MAX_TICKETS - MAX_CLIENTS - 2));
    for (let i = 0; i < n; i += 1) { auth.claim(auth.mintTicket('page').ticket, peer('x')); clock.t += every; }
    return auth;
  };
  const big = fill(40_000);
  assert.ok(big.size() >= MAX_TICKETS - MAX_CLIENTS - 8, `the large table is full: ${big.size()} of ${MAX_TICKETS}`);
  // The same work against a table filled by 10 and by 40,000 claims: the caps keep the second as small as the first,
  // so the allowance is the ratio of the work (1), not of the fill.
  const probe = (auth) => ({ length: 1, run: () => { for (let i = 0; i < 2000; i += 1) { auth.who({ 'x-centaur-client': 'nope'.padEnd(32, 'z') }); try { auth.claim('q'.repeat(32), peer('x')); } catch { /* unknown */ } } } });
  const r = growth(probe(big), probe(fill(10)), (p) => p.run());
  assert.ok(r.ok, r.detail);
});
