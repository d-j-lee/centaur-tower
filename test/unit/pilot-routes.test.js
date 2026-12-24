// The autopilot's human routes and a person's lines in the decision journal (D112, D113). The routes are people's: the
// pilot meets them as it meets every route outside /api/pilot (test/unit/pilot-door.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { createAuth } from '../../src/server/auth.js';
import { openPilot, STATE_MAX_BYTES, STATE_RESERVE } from '../../src/store/pilotdesk.js';
import { PilotJournal, pageOf, utf16Hash } from '../../src/store/pilotjournal.js';
import { lineBody, textParam, sealLine } from '../../src/core/pilot/record.js';
import { noteHuman } from '../../src/server/routes/pilot.js';
import { partitionId, pathKey } from '../../src/core/partition.js';
import { restartGauge } from '../../src/core/pilot/gauge.js';
import { directionParams, DIRECTION_REV_MAX } from '../../src/core/pilot/direction.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '..', '..', 'web');
const ON = { pilot: { enabled: true } };
const WIN = process.platform === 'win32';
const HOUR = 3_600_000;
const working = () => fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });

/** A tower with the autopilot's desk and journals, as src/cli/tower.js opens them; the sessions have a hook seen (test/unit/stop-routes.test.js towerEnv). */
// home, root: those of a tower before this one (a restart). before: what is on disk before the tower opens it, given the
// state (its policy written) and the root.
async function boot(t, { policy = ON, noAuth = false, allowHosts = [], sessions = [working()], pilotRoots = null, home = null, root: given = null, before = () => {} } = {}) {
  const root = given ?? tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: Math.max(...sessions.map((s) => s.clock)) + 20_000 };
  const state = new State(home ?? tmpDir('centaur-home-'), () => clock.t);
  if (policy) fs.writeFileSync(state.configFile(), JSON.stringify(policy));
  before({ state, root });
  for (const s of sessions) state.appendEvent(s.id, { event: 'UserPromptSubmit', chars: 4 });
  const desk = new Desk({ state, clock: () => clock.t });
  // The autopilot's desk before the index, as the tower opens them: each row says the account its root is in.
  // pilotRoots: accounts made for other folders than the one the sessions are in (a session in no account).
  const pilot = openPilot({ state, roots: pilotRoots ?? [root], clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true, pilot: pilot.desk });
  await index.scan();
  const auth = createAuth();
  const tower = createTower({ index, state, desk, webDir: WEB, auth, noAuth, allowHosts, clock: () => clock.t, pilot: { desk: pilot.desk, journals: pilot.journals } });
  await tower.ready;
  desk.takeOwnership(); pilot.desk.takeOwnership();
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const terminal = auth.claim(auth.mintTicket('terminal', { label: 'WT pane 2' }).ticket, { peer: 'test' });
  const console_ = auth.mintConsole('관제 터미널');
  const as = { page: { 'x-centaur-token': auth.token }, terminal: { 'x-centaur-client': terminal.credential }, console: { 'x-centaur-client': console_.credential } };
  const call = async (who, method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...as[who], ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const partition = pilot.desk.partitions()[0]?.id ?? null;
  return { root, base, as, tower, call, desk, index, state, pilot, clock, partition, id: sessions[0].id, lines: () => (partition ? pilot.journals.get(partition).recent() : []) };
}
const code = (r) => [r.status, r.body.code];

test('autopilot: with pilot.enabled off every /api/autopilot route is 403 pilot_off, and no pilot folder is made', async (t) => {
  const b = await boot(t, { policy: null });
  for (const [method, p, body] of [['POST', '/api/autopilot/off', {}], ['PUT', '/api/autopilot/gauge', { partition: b.partition, level: 0, rev: 1 }], ['PUT', `/api/autopilot/partitions/${b.partition}`, { kind: 'work', rev: 1 }],
    ['POST', `/api/autopilot/partitions/${b.partition}/confirm`, { rev: 1 }], ['GET', `/api/autopilot/journal?partition=${b.partition}`]]) {
    assert.deepEqual(code(await b.call('page', method, p, body)), [403, 'pilot_off'], `${method} ${p}`);
  }
  assert.equal(fs.existsSync(path.join(b.state.home, 'pilot')), false);
});

test('autopilot: off — the page, the cockpit and a terminal each may; every account goes to AP 0 by a person, with one gauge line each in its journal naming the door\'s actor, never the body\'s by', async (t) => {
  const b = await boot(t);
  const labels = { page: 'page', console: '관제 터미널', terminal: 'WT pane 2' };
  for (const who of Object.keys(labels)) {
    const r = await b.call(who, 'POST', '/api/autopilot/off', { by: '조종사' });
    assert.deepEqual([r.status, r.body.ids], [200, [b.partition]], who);
    assert.equal(b.lines().at(-1).actor.label, labels[who], `${who}: the door's name, never the body's`);
  }
  assert.deepEqual(b.lines().map((l) => [l.kind, l.actor.kind, l.choice.action, l.situation.gauge.cls]), [['gauge', 'human', 'off', 'scope'], ['gauge', 'human', 'off', 'scope'], ['gauge', 'human', 'off', 'scope']]);
  const g = b.pilot.desk.gauge(b.partition);
  assert.deepEqual([g.level, g.by, g.why], [0, 'human', 'off']);
});

test('autopilot: raising is 409 level_locked in this version and at AP 4 always; a stale rev 409 stale; a gauge that is not one 400 bad_gauge; an unknown account 404 unknown_partition; no rev 400 no_rev; the same level goes, with a gauge line', async (t) => {
  const b = await boot(t);
  const put = (body) => b.call('page', 'PUT', '/api/autopilot/gauge', body);
  const g = { partition: b.partition, level: 0, lower: {}, sessions: {} };
  assert.deepEqual(code(await put({ ...g })), [400, 'no_rev']);
  assert.deepEqual(code(await put({ ...g, level: 1, rev: 1 })), [409, 'level_locked']);
  assert.deepEqual(code(await put({ ...g, level: 4, rev: 1 })), [409, 'level_locked']);
  assert.deepEqual(code(await put({ ...g, rev: 9 })), [409, 'stale']);
  assert.deepEqual(code(await put({ ...g, level: 'x', rev: 1 })), [400, 'bad_gauge']);
  assert.deepEqual(code(await put({ ...g, partition: 'ffffffff', rev: 1 })), [404, 'unknown_partition']);
  assert.deepEqual(code(await put({ ...g, partition: '../x', rev: 1 })), [404, 'unknown_partition']);
  const ok = await put({ ...g, rev: 1 });
  assert.deepEqual([ok.status, ok.body.level, ok.body.by, b.lines().at(-1).choice.action], [200, 0, 'human', 'set']);
  // The rest, who set it and why are not the body's: a person set it, and what it holds below its level is none when left out.
  const mine = await put({ partition: b.partition, level: 0, rest: { why: 'budget', until: null }, by: 'pilot', why: 'trusted', rev: 2 });
  assert.deepEqual([mine.status, mine.body.rest, mine.body.by, mine.body.why, mine.body.lower, mine.body.sessions], [200, null, 'human', 'set', {}, {}]);
  assert.deepEqual([b.lines().at(-1).kind, b.lines().at(-1).choice.params, b.lines().at(-1).impact.reversible, b.pilot.desk.partitions()[0].rev], ['gauge', { level: 0, lower: {}, sessions: {} }, true, 3]);
});

test('autopilot: what a person changed is told to every open screen — the accounts it changed, as a pilot event', async (t) => {
  const b = await boot(t);
  const ctl = new AbortController();
  t.after(() => ctl.abort());
  const stream = await fetch(`${b.base}/api/stream`, { headers: b.as.page, signal: ctl.signal });
  const reader = stream.body.getReader();
  await b.call('page', 'POST', '/api/autopilot/off', {});
  await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { kind: 'work', rev: 2 });
  await b.call('page', 'POST', `/api/autopilot/partitions/${b.partition}/confirm`, { rev: 3 });
  await b.call('page', 'PUT', '/api/autopilot/gauge', { partition: b.partition, level: 0, rev: 3 });
  b.tower.broadcast('end', {});        // after every answer above: what they told is all in the stream before this
  const frame = `event: pilot\ndata: ${JSON.stringify({ ids: [b.partition] })}\n\n`;
  let text = '';
  const decoder = new TextDecoder();
  while (!text.includes('event: end\n')) {
    const { done, value } = await reader.read();
    assert.equal(done, false, `the stream ended before the end frame: ${text}`);
    text += decoder.decode(value, { stream: true });
  }
  ctl.abort();
  assert.equal(text.split(frame).length - 1, 3, 'off, the declaration and the gauge; the refused confirmation told nothing');
});

/**
 * What the tower tells open screens while `act` runs: the stream's frames up to an end frame broadcast after it, every
 * answer of `act` being in the stream before that.
 */
async function heard(t, b, act) {
  const ctl = new AbortController();
  t.after(() => ctl.abort());
  const stream = await fetch(`${b.base}/api/stream`, { headers: b.as.page, signal: ctl.signal });
  const reader = stream.body.getReader();
  await act();
  b.tower.broadcast('end', {});
  let text = '';
  const decoder = new TextDecoder();
  while (!text.includes('event: end\n')) {
    const { done, value } = await reader.read();
    assert.equal(done, false, `the stream ended before the end frame: ${text}`);
    text += decoder.decode(value, { stream: true });
  }
  ctl.abort();
  return text;
}

test('a person\'s line any route writes is told to open screens as a pilot event naming its account — a directive, a stop, an approval decided — so a page reads [결정] again at once; with pilot.enabled off nothing is told (D113)', async (t) => {
  const b = await boot(t);
  const a = b.desk.requestApproval({ sessionId: b.id, tool: 'Bash', command: 'git push', rule: 'force-push', timeoutSec: 60 });
  const text = await heard(t, b, async () => {
    assert.equal((await b.call('page', 'POST', `/api/sessions/${b.id}/directives`, { text: '테스트부터 돌려줘' })).status, 201);
    assert.equal((await b.call('page', 'POST', `/api/approvals/${a.id}`, { decision: 'deny', shownLength: 'git push'.length })).status, 200);
    assert.equal((await b.call('page', 'POST', `/api/sessions/${b.id}/stop`, {})).status, 201);
  });
  assert.equal(b.lines().length, 3);
  const frame = `event: pilot\ndata: ${JSON.stringify({ ids: [b.partition] })}\n\n`;
  assert.equal(text.split(frame).length - 1, 3, text);
  const off = await boot(t, { policy: null });
  const none = await heard(t, off, async () => {
    assert.equal((await off.call('page', 'POST', `/api/sessions/${off.id}/directives`, { text: '꺼진 채로' })).status, 201);
  });
  assert.ok(!none.includes('event: pilot'), none);
});

test('noteHuman: with authentication off (--no-auth) no person\'s line is written — anything that reaches the port acts as the page, so the tower cannot tell a person from any local process; the decisions stand', async (t) => {
  const b = await boot(t, { noAuth: true });
  assert.equal((await b.call('page', 'POST', `/api/sessions/${b.id}/directives`, { text: '누가 보냈는지 모른다' })).status, 201);
  assert.equal((await b.call('page', 'POST', '/api/autopilot/off', {})).status, 200);
  assert.deepEqual(b.lines(), []);
  const ctx = { pilot: b.pilot, policy: () => b.state.config(), index: b.index, desk: b.desk, actor: { kind: 'page', id: 'page', label: 'page' }, authOpen: true, log: () => {} };
  assert.equal(noteHuman(ctx, { partition: b.partition, trigger: { kind: 'gauge' }, action: 'off', cls: 'scope' }), null);
  assert.equal(noteHuman({ ...ctx, authOpen: false }, { partition: b.partition, trigger: { kind: 'gauge' }, action: 'off', cls: 'scope' })?.choice.action, 'off', 'with authentication on, the same call writes');
});

test('noteHuman: the line\'s fields may come from a function, called only once no line is ruled out — never with the policy off, authentication off, an actor that is no person or no autopilot, so no text is masked and hashed for nothing', async (t) => {
  const b = await boot(t);
  const ctx = (over = {}) => ({ pilot: b.pilot, policy: () => b.state.config(), index: b.index, desk: b.desk, actor: { kind: 'page', id: 'page', label: 'page' }, log: () => {}, ...over });
  let built = 0;
  const fields = () => { built += 1; return { sessionId: b.id, trigger: { kind: 'northstar', ref: null }, action: 'pin', params: { text: textParam('API 호환 유지') }, cls: 'scope', reversible: true }; };
  for (const [what, over] of [['off', { policy: () => ({ pilot: { enabled: false } }) }], ['--no-auth', { authOpen: true }], ['a pilot', { actor: { kind: 'pilot', id: 'p', label: 'pilot' } }], ['no autopilot', { pilot: null }]]) {
    assert.equal(noteHuman(ctx(over), fields), null, what);
  }
  assert.equal(built, 0, 'never called where no line is written');
  const line = noteHuman(ctx(), fields);
  assert.deepEqual([built, line?.choice.action, line?.choice.params.text, line?.trigger.sessionId], [1, 'pin', textParam('API 호환 유지'), b.id]);
});

test('the routes hand noteHuman a function wherever a line holds a text: textParam — the mask and the hash of a whole text — and directionParams, which calls it, run only for a line that may be written', () => {
  const dir = path.join(HERE, '..', '..', 'src', 'server', 'routes');
  let seen = 0;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const m of src.matchAll(/(?:textParam|directionParams)\(/g)) {
      seen += 1;
      const before = src.slice(0, m.index);
      const call = Math.max(before.lastIndexOf('noteHuman('), before.lastIndexOf('noteItem('));
      const between = call < 0 ? '' : before.slice(call);
      assert.ok(call >= 0 && between.includes('() => ({') && !between.includes(';'), `${name}: ${m[0]} at ${before.split('\n').length} is not inside a function handed to noteHuman or noteItem`);
    }
  }
  assert.ok(seen >= 7, `the routes' texts: ${seen}`);
});

test('autopilot: with --no-auth raising, declaring and confirming are 403 pilot_needs_auth; off and the journal still answer', async (t) => {
  const b = await boot(t, { noAuth: true });
  assert.deepEqual(code(await b.call('page', 'PUT', '/api/autopilot/gauge', { partition: b.partition, level: 0, lower: {}, sessions: {}, rev: 1 })), [403, 'pilot_needs_auth']);
  assert.deepEqual(code(await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { kind: 'personal', rev: 1 })), [403, 'pilot_needs_auth']);
  assert.deepEqual(code(await b.call('page', 'POST', `/api/autopilot/partitions/${b.partition}/confirm`, { rev: 1 })), [403, 'pilot_needs_auth']);
  assert.equal((await b.call('page', 'POST', '/api/autopilot/off', {})).status, 200);
  assert.equal((await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}`)).status, 200);
});

test('autopilot: raising, declaring and confirming are this machine\'s alone — through a tunnel 403 loopback_only; off is not', async (t) => {
  const b = await boot(t, { allowHosts: ['tower.example.dev'] });
  assert.deepEqual(code(await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { kind: 'personal', rev: 1 })), [403, 'loopback_only']);
  assert.deepEqual(code(await b.call('page', 'PUT', '/api/autopilot/gauge', { partition: b.partition, level: 0, lower: {}, sessions: {}, rev: 1 })), [403, 'loopback_only']);
  assert.equal((await b.call('page', 'POST', '/api/autopilot/off', {})).status, 200);
});

test('autopilot: a declaration names the account and its kind, as a person\'s line the person can replace by declaring again (reversible, D113); a kind or a name it does not take is refused with a code; a confirmation with nothing from disk is 409 nothing_to_confirm', async (t) => {
  const b = await boot(t);
  const r = await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { name: '개인', kind: 'personal', rev: 1 });
  assert.deepEqual([r.status, r.body.kind, r.body.name, r.body.rev], [200, 'personal', '개인', 2]);
  const line = b.lines().at(-1);
  assert.deepEqual([line.kind, line.choice.action, line.choice.params.kind, line.choice.params.name, line.trigger.kind, line.situation.gauge.cls, line.impact.reversible], ['human', 'declare', 'personal', textParam('개인'), 'partition', 'scope', true]);
  assert.deepEqual(code(await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { kind: 'home', rev: 2 })), [400, 'bad_partition_kind']);
  assert.deepEqual(code(await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { name: 'x'.repeat(41), kind: 'work', rev: 2 })), [400, 'bad_partition_name']);
  assert.deepEqual(code(await b.call('page', 'POST', `/api/autopilot/partitions/${b.partition}/confirm`, { rev: 2 })), [409, 'nothing_to_confirm']);
  assert.deepEqual(code(await b.call('page', 'PUT', '/api/autopilot/partitions/ffffffff', { kind: 'work', rev: 1 })), [404, 'unknown_partition']);
});

test('autopilot: a declaration read from disk at a restart, set beside the journal\'s line for it, is confirmed by a person: 200 the account as it now holds, and a confirm_partition line the next run reads, which a new declaration replaces (reversible) (D112, D113)', async (t) => {
  const first = await boot(t);
  assert.equal((await first.call('page', 'PUT', `/api/autopilot/partitions/${first.partition}`, { name: '개인', kind: 'personal', rev: 1 })).status, 200);
  const declared = first.lines().at(-1);
  const b = await boot(t, { home: first.state.home, root: first.root });
  assert.equal(b.partition, first.partition);
  const [before] = b.pilot.desk.partitions();
  assert.deepEqual([before.kind, before.declared, before.name, before.fromDisk, before.confirmed, before.rev, before.diskCheck], ['work', 'personal', '개인', true, false, 1, { kind: 'same', name: 'same' }]);
  const r = await b.call('page', 'POST', `/api/autopilot/partitions/${b.partition}/confirm`, { rev: 1 });
  assert.deepEqual([r.status, r.body.id, r.body.kind, r.body.name, r.body.confirmed, r.body.fromDisk, r.body.rev, r.body.diskCheck], [200, b.partition, 'personal', '개인', true, false, 2, null]);
  const line = b.lines().at(-1);
  assert.deepEqual([line.seq, line.prev, line.kind, line.actor.label, line.trigger, line.choice, line.situation.gauge.cls], [2, declared.h, 'human', 'page', { kind: 'partition', sessionId: null, ref: b.partition }, { action: 'confirm_partition', params: { name: textParam(r.body.name), kind: 'personal' } }, 'scope']);
  assert.equal(line.impact.reversible, true, 'a confirmation is the person\'s to replace by declaring again');
  assert.deepEqual(code(await b.call('page', 'POST', `/api/autopilot/partitions/${b.partition}/confirm`, { rev: 2 })), [409, 'nothing_to_confirm'], 'once confirmed, it is no longer the one from disk');
  // The run after reads this line as the last record of the declaration.
  const third = await boot(t, { home: first.state.home, root: first.root });
  assert.deepEqual(third.pilot.desk.partitions()[0].diskCheck, { kind: 'same', name: 'same' });
});

test('autopilot: the journal is read a page at a time from the newest, with a tally of people\'s decisions in its window and no text a person wrote (S38, CLAUDE.md rule 7)', async (t) => {
  const b = await boot(t);
  await b.call('page', 'POST', '/api/autopilot/off', {});
  await b.call('page', 'POST', '/api/autopilot/off', {});
  const r = await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}&limit=1&hours=6`);
  assert.deepEqual([r.status, r.body.partition, r.body.lines.length, r.body.more, r.body.tally.byAction, r.body.tally.gauge], [200, b.partition, 1, true, { off: 2 }, 2]);
  assert.deepEqual(code(await b.call('page', 'GET', '/api/autopilot/journal?partition=ffffffff')), [404, 'unknown_partition']);
  assert.deepEqual(code(await b.call('page', 'GET', '/api/autopilot/journal')), [404, 'unknown_partition']);
});

test('autopilot: the journal pages back from a line\'s place (before: the next a page gives), keeps people\'s lines alone with who=human, and its tally counts the hours asked, 1–168, 24 by default', async (t) => {
  const b = await boot(t);
  await b.call('page', 'POST', '/api/autopilot/off', {});
  await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { name: '개인', kind: 'personal', rev: 2 });
  // A line by the tower, as a broken chain's lowering would leave one: not a person's.
  b.pilot.journals.get(b.partition).append(lineBody({ kind: 'gauge', partition: b.partition, actor: { kind: 'tower' }, choice: { action: 'lower', params: {} } }));
  const get = async (q) => (await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}${q}`)).body;
  assert.deepEqual((await get('')).lines.map((l) => [l.seq, l.actor.kind, l.choice.action]), [[3, 'tower', 'lower'], [2, 'human', 'declare'], [1, 'human', 'off']]);
  assert.deepEqual((await get('&who=human')).lines.map((l) => l.seq), [2, 1]);
  const back = await get('&before=c1:2&limit=1');
  assert.deepEqual([back.lines.map((l) => l.seq), back.more, back.next], [[2], true, 'c1:1']);
  assert.deepEqual([(await get(`&before=${back.next}`)).lines.map((l) => l.seq), (await get(`&before=${back.next}`)).more], [[1], false]);
  // Seven hours on: the lines are still there, but six hours count none of them, and the day (the default) counts all.
  b.clock.t += 7 * HOUR;
  const six = await get('&hours=6');
  assert.deepEqual([six.lines.length, six.tally.lines, six.tally.human, six.tally.byAction], [3, 0, 0, {}]);
  const day = await get('');
  assert.deepEqual([day.tally.lines, day.tally.human, day.tally.byAction, day.tally.gauge], [3, 2, { off: 1, declare: 1 }, 2]);
  assert.deepEqual([(await get('&hours=0')).tally.lines, (await get('&hours=x')).tally.lines, (await get('&hours=0.5')).tally.lines], [3, 3, 0], 'no hours is the day; half an hour is one');
  // Past the week the window is the week: lines eight days old are counted by no number of hours.
  b.clock.t += 8 * 24 * HOUR;
  assert.equal((await get('&hours=100000')).tally.lines, 0);
});

test('autopilot: the journal route reads the account\'s one journal — the one the tower opened — once a request: the page and the tally come from the same lines', async (t) => {
  const b = await boot(t);
  await b.call('page', 'POST', '/api/autopilot/off', {});
  const journal = b.pilot.journals.get(b.partition);
  const reads = [];
  for (const m of ['lines', 'page', 'recent']) {
    const real = journal[m].bind(journal);
    journal[m] = (...a) => { reads.push(m); return real(...a); };
  }
  const r = await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}`);
  assert.deepEqual([r.status, r.body.lines.length, r.body.tally.lines, reads], [200, 1, 1, ['lines']]);
});

test('autopilot: the journal route pages as the journal does — with nothing moved aside its page is pageOf over the same lines, and the route keeps no paging of its own', async (t) => {
  const b = await boot(t);
  for (let i = 0; i < 3; i += 1) await b.call('page', 'POST', '/api/autopilot/off', {});
  const journal = b.pilot.journals.get(b.partition);
  journal.append(lineBody({ kind: 'gauge', partition: b.partition, actor: { kind: 'tower' }, choice: { action: 'lower', params: {} } }));
  await b.call('page', 'POST', '/api/autopilot/off', {});
  const asked = [['', {}], ['&limit=2', { limit: 2 }], ['&before=c1:4&limit=2', { before: 'c1:4', limit: 2 }], ['&before=c1:2', { before: 'c1:2' }], ['&before=4', { before: '4' }],
    ['&who=human', { who: 'human' }], ['&limit=0', { limit: 0 }], ['&limit=1000000000', { limit: 1e9 }], ['&limit=x&before=y', {}], ['&limit=&before=', {}]];
  for (const [q, o] of asked) {
    const r = await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}${q}`);
    // The current file, whose first seq names its lines' places (c1:…).
    const want = pageOf(journal.lines(), { ...o, key: 1 });
    assert.deepEqual([r.body.lines, r.body.more, r.body.next, r.body.brokenPlace], [JSON.parse(JSON.stringify(want.lines)), want.more, want.next, null], q || '(nothing asked)');
    assert.deepEqual(journal.page(o), want, `${q}: PilotJournal#page is the same pageOf`);
  }
  const source = fs.readFileSync(path.join(HERE, '..', '..', 'src', 'server', 'routes', 'pilot.js'), 'utf8');
  assert.match(source, /journal\.pageOver\(all, /, 'the journal pages, the current file and the files moved aside');
  assert.doesNotMatch(source, /PAGE_(MAX|DEFAULT)|function (pageOf|pager)/, 'no copy of the journal\'s paging');
});

test('autopilot: the journal route carries each line\'s place and the journal\'s marks — below where its file starts, at or after where its chain broke — and where that is (brokenPlace): the page reads them as not vouched for', async (t) => {
  const b = await boot(t);
  await b.call('page', 'POST', '/api/autopilot/off', {});
  const journal = b.pilot.journals.get(b.partition);
  const last = journal.head();
  fs.appendFileSync(path.join(b.state.pilotDir(b.partition), 'journal.jsonl'), `${JSON.stringify(sealLine(lineBody({ kind: 'human', partition: b.partition, actor: { kind: 'human', label: 'page' }, choice: { action: 'allow', params: {} } }), { seq: 0, prev: last.h, at: b.clock.t, hash: utf16Hash }))}\n`);
  const r = await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}`);
  assert.deepEqual(r.body.lines.map((l) => [l.seq, l.place, l.below ?? null, l.after ?? null]), [[0, 'c1:1', true, true], [last.seq, 'c1:0', null, null]]);
  assert.deepEqual([r.body.next, r.body.brokenPlace], [null, 'c1:1']);
});

test('autopilot: a line in the journal nested deeper than a line may be does not make the journal route fail — it is left out of the page', async (t) => {
  const first = await boot(t);
  await first.call('page', 'POST', '/api/autopilot/off', {});
  const depth = 200_000;
  fs.appendFileSync(path.join(first.state.pilotDir(first.partition), 'journal.jsonl'),
    `{"v":1,"seq":2,"at":${first.clock.t},"prev":"x","h":"y","kind":"human","actor":{"kind":"human","label":"page"},"choice":{"action":"allow","params":{}},"situation":{"facts":{"rule":"rm-rf","x":${'['.repeat(depth)}${']'.repeat(depth)}}}}\n`);
  const b = await boot(t, { home: first.state.home, root: first.root });
  const r = await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}`);
  assert.deepEqual([r.status, r.body.lines?.map((l) => l.seq), r.body.tally?.lines], [200, [1], 1]);
});

test('autopilot: the journal route pages on into the files moved aside — [더 보기] reaches the first line — and its tally counts the window\'s lines in every file', async (t) => {
  const first = await boot(t);
  // An earlier run's journal, moved aside every two lines.
  const j = new PilotJournal({ state: first.state, partition: first.partition, clock: () => first.clock.t, maxBytes: 1500 });
  for (let i = 0; i < 14; i += 1) j.append(lineBody({ kind: 'gauge', partition: first.partition, actor: { kind: 'human', label: 'page' }, trigger: { kind: 'gauge' }, choice: { action: 'off', params: {} } }));
  const b = await boot(t, { home: first.state.home, root: first.root });
  const get = async (q) => (await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}${q}`)).body;
  const top = await get('&limit=5');
  assert.deepEqual([top.lines.map((l) => l.seq), top.more, top.tally.lines, top.tally.byAction], [[14, 13, 12, 11, 10], true, 14, { off: 14 }]);
  const seen = [];
  for (let before = null; ;) {
    const p = await get(`&limit=4${before === null ? '' : `&before=${encodeURIComponent(before)}`}`);
    seen.push(...p.lines.map((l) => l.seq));
    if (!p.more) break;
    before = p.next;
  }
  assert.deepEqual(seen, Array.from({ length: 14 }, (_, i) => 14 - i));
});

test('autopilot: a request reads at most three files moved aside — the answer says there is more and the seq to go on from (next), so [더 보기] goes on to the first line', async (t) => {
  const first = await boot(t);
  const j = new PilotJournal({ state: first.state, partition: first.partition, clock: () => first.clock.t, maxBytes: 1500 });
  j.append(lineBody({ kind: 'gauge', partition: first.partition, actor: { kind: 'human', label: 'page' }, trigger: { kind: 'gauge' }, choice: { action: 'off', params: {} } }));
  for (let i = 0; i < 40; i += 1) j.append(lineBody({ kind: 'gauge', partition: first.partition, actor: { kind: 'tower' }, choice: { action: 'lower', params: {} } }));
  const b = await boot(t, { home: first.state.home, root: first.root });
  const get = async (q) => (await b.call('page', 'GET', `/api/autopilot/journal?partition=${b.partition}&who=human${q}`)).body;
  const top = await get('');
  assert.deepEqual([top.lines, top.more, typeof top.next], [[], true, 'string']);
  const seen = [];
  for (let before = top.next; ;) {
    const p = await get(`&before=${encodeURIComponent(before)}`);
    seen.push(...p.lines.map((l) => l.seq));
    if (!p.more) break;
    before = p.next;
  }
  assert.deepEqual(seen, [1]);
});

test('autopilot: every code the desk refuses with is a coded refusal of the routes, worded for the page (CLAUDE.md rule 10)', () => {
  const desk = fs.readFileSync(path.join(HERE, '..', '..', 'src', 'store', 'pilotdesk.js'), 'utf8');
  const routes = fs.readFileSync(path.join(HERE, '..', '..', 'src', 'server', 'routes', 'pilot.js'), 'utf8');
  const thrown = [...new Set([...desk.matchAll(/new PilotError\('([a-z_]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(thrown, ['bad_gauge', 'bad_partition_kind', 'bad_partition_name', 'confirm_first', 'direction_led', 'direction_not_shown', 'level_locked', 'nothing_to_confirm', 'stale', 'state_full', 'unknown_partition']);
  assert.deepEqual(thrown.filter((c) => !routes.includes(`code: '${c}'`)), []);
});

test('noteHuman: a person\'s line in the account the session is in — the door\'s name, whether a person watches as the tower knows it, the account\'s level — and the session in impact (D113)', async (t) => {
  const b = await boot(t);
  const ctx = (over = {}) => ({ pilot: b.pilot, policy: () => b.state.config(), index: b.index, desk: b.desk, actor: { kind: 'terminal', id: 'c1', label: 'WT pane 2' }, log: () => {}, ...over });
  const line = noteHuman(ctx(), { sessionId: b.id, trigger: { kind: 'approval', ref: 'a1' }, action: 'allow', params: { tool: 'Bash' }, facts: { waitedMs: 1200, watching: true }, cls: 'irreversible' });
  assert.deepEqual(
    [line.partition, line.kind, line.actor, line.trigger, line.situation, line.choice, line.impact, line.seen],
    [b.partition, 'human', { kind: 'human', label: 'WT pane 2', runtime: null }, { kind: 'approval', sessionId: b.id, ref: 'a1' },
      { refs: ['approval:a1'], facts: { waitedMs: 1200, watching: false }, gauge: { level: 0, cls: 'irreversible' } }, { action: 'allow', params: { tool: 'Bash' } },
      { reversible: false, sessions: [b.id], spend: null }, { recommendation: false, followed: null }],
  );
  assert.equal(b.lines().at(-1).h, line.h, 'the line as written');
  b.desk.markWatching();
  const watched = noteHuman(ctx({ actor: { kind: 'console' } }), { sessionId: b.id, trigger: { kind: 'stop' }, action: 'stop', cls: 'reversible' });
  assert.deepEqual([watched.situation.facts.watching, watched.actor.label, watched.impact.reversible, watched.situation.refs], [true, 'console', true, []]);
  assert.equal(noteHuman(ctx({ actor: null }), { partition: b.partition, trigger: { kind: 'gauge' }, action: 'off', cls: 'scope' }).actor.label, null);
});

test('noteHuman: what a decision touched is named with its kind — a request, a directive, a stop, the session of a north star; an account\'s own lines name nothing twice (D116)', async (t) => {
  const b = await boot(t);
  const command = 'git push --force origin main';
  const a = b.desk.requestApproval({ sessionId: b.id, tool: 'Bash', command, rule: 'force-push', timeoutSec: 60 });
  await b.call('page', 'POST', `/api/approvals/${a.id}`, { decision: 'deny', shownLength: command.length });
  const d = (await b.call('page', 'POST', `/api/sessions/${b.id}/directives`, { text: '테스트부터 돌려줘' })).body;
  const stop = (await b.call('page', 'POST', `/api/sessions/${b.id}/stop`, {})).body.stop;
  await b.call('page', 'PUT', `/api/sessions/${b.id}/northstar`, { text: 'API 호환 유지' });
  await b.call('page', 'POST', '/api/autopilot/off', {});
  await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: '이번 주 결제 리팩터링을 끝낸다.', rev: 0 });
  const key = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0].projects[0].key;
  await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'project', project: key, text: '공개 타입은 바꾸지 않는다.', rev: 0 });
  await b.call('page', 'PUT', `/api/autopilot/partitions/${b.partition}`, { kind: 'personal', name: '개인', rev: b.pilot.desk.partitions()[0].rev });
  assert.deepEqual(b.lines().map((l) => [l.trigger.kind, l.trigger.ref, l.situation.refs]), [
    ['approval', a.id, [`approval:${a.id}`]], ['directive', d.id, [`directive:${d.id}`]], ['stop', stop.id, [`stop:${stop.id}`]],
    ['northstar', null, [`session:${b.id}@${b.partition}`]],
    ['gauge', null, []], ['direction', 'all', []], ['direction', `project:${key}`, []], ['partition', b.partition, []],
  ]);
});

test('noteHuman: an id no reference can hold still leaves its line, with the id where it was and no reference (D116)', async (t) => {
  const b = await boot(t);
  const logged = [];
  const ctx = { pilot: b.pilot, policy: () => b.state.config(), index: b.index, desk: b.desk, actor: { kind: 'page', label: 'page' }, log: (...x) => logged.push(x) };
  const line = noteHuman(ctx, { sessionId: b.id, trigger: { kind: 'directive', ref: 'a b' }, action: 'wake', cls: 'reversible' });
  assert.deepEqual([line.trigger.ref, line.situation.refs, line.impact.sessions, logged], ['a b', [], [b.id], []]);
});

test('noteHuman: a line with no trigger is still a line; none where the session is in no account or unknown, the autopilot is off or absent — and it never throws', async (t) => {
  const b = await boot(t);
  const ctx = (over = {}) => ({ pilot: b.pilot, policy: () => b.state.config(), index: b.index, desk: b.desk, actor: { kind: 'page', id: 'page', label: 'page' }, log: () => {}, ...over });
  const bare = noteHuman(ctx(), { partition: b.partition, action: 'off', cls: 'scope' });
  assert.deepEqual([bare.trigger, bare.situation.refs, bare.impact.sessions, bare.impact.reversible], [{ kind: null, sessionId: null, ref: null }, [], [], false]);
  const before = b.lines().length;
  assert.equal(noteHuman(ctx(), { sessionId: 'nobody', trigger: { kind: 'stop' }, action: 'stop', cls: 'reversible' }), null, 'a session the tower does not know is in no account');
  assert.equal(noteHuman(ctx({ pilot: null }), { partition: b.partition, action: 'off', cls: 'scope' }), null, 'no autopilot');
  assert.equal(noteHuman(ctx({ policy: () => ({ pilot: { enabled: false } }) }), { partition: b.partition, action: 'off', cls: 'scope' }), null, 'the policy off');
  assert.equal(noteHuman(ctx({ policy: () => { throw new Error('unreadable'); } }), { partition: b.partition, action: 'off', cls: 'scope' }), null, 'a policy that cannot be read stands for nothing');
  assert.equal(noteHuman(ctx(), { partition: 'ffffffff', action: 'off', cls: 'scope' }), null, 'an account the tower does not have');
  const logged = [];
  assert.equal(noteHuman(ctx({ log: (...a) => logged.push(a.join(' ')) }), { partition: b.partition, kind: 'nonsense', action: 'off', cls: 'scope' }), null, 'a kind the journal does not have');
  assert.equal(noteHuman(ctx(), { partition: b.partition, trigger: null, action: 'off', cls: 'scope' }), null, 'a trigger that is no object');
  assert.equal(logged.length, 1, 'what the code got wrong is said, not thrown');
  assert.equal(b.lines().length, before, 'none of them wrote a line');

  const other = await boot(t, { pilotRoots: [tmpDir('centaur-claude-')] });
  const none = { pilot: other.pilot, policy: () => other.state.config(), index: other.index, desk: other.desk, actor: { kind: 'page', label: 'page' }, log: () => {} };
  assert.equal(noteHuman(none, { sessionId: other.id, trigger: { kind: 'stop' }, action: 'stop', cls: 'reversible' }), null, 'the session\'s folder is no account');
  assert.deepEqual(other.pilot.desk.partitions().map((p) => other.pilot.journals.get(p.id).recent().length), [0]);
});

test('noteHuman: a person\'s line is a person\'s alone — with the door\'s actor a pilot, a hook or a kind it does not know, nothing is written; a caller with no actor is let through', async (t) => {
  const b = await boot(t);
  const ctx = (actor) => ({ pilot: b.pilot, policy: () => b.state.config(), index: b.index, desk: b.desk, actor, log: () => {} });
  const fields = { partition: b.partition, trigger: { kind: 'gauge' }, action: 'off', cls: 'scope' };
  for (const actor of [{ kind: 'pilot', id: 'p-test', label: 'pilot·A·개인' }, { kind: 'hook', id: 'hook', label: 'hook' }, { kind: 'anonymous', label: 'anonymous' }, { kind: 'robot', label: 'page' }, { label: 'page' }]) {
    assert.equal(noteHuman(ctx(actor), fields), null, JSON.stringify(actor));
  }
  assert.equal(b.lines().length, 0, 'none of them wrote a line');
  assert.deepEqual([undefined, null, { kind: 'page', label: 'page' }, { kind: 'console' }, { kind: 'terminal', label: 'WT pane 2' }].map((actor) => { const line = noteHuman(ctx(actor), fields); return line === null ? 'none' : line.actor.label; }), [null, null, 'page', 'console', 'WT pane 2']);
  assert.equal(b.lines().length, 5);
});

test('a person\'s decision is a line in its session\'s account journal: an approval denied — what it was, its rule, how long it waited, what was on screen, nobody\'s recommendation (D113)', async (t) => {
  const b = await boot(t);
  const command = 'git push --force origin main';
  const a = b.desk.requestApproval({ sessionId: b.id, tool: 'Bash', command, rule: 'force-push', timeoutSec: 60 });
  assert.equal((await b.call('page', 'POST', `/api/approvals/${a.id}`, { decision: 'deny', note: '아직 아님', shownLength: command.length })).status, 200);
  const [line] = b.lines();
  assert.deepEqual([line.kind, line.partition, line.actor, line.trigger, line.choice, line.situation.gauge, line.impact, line.seen], [
    'human', b.partition, { kind: 'human', label: 'page', runtime: null }, { kind: 'approval', sessionId: b.id, ref: a.id }, { action: 'deny', params: { note: textParam('아직 아님') } },
    { level: 0, cls: 'irreversible' }, { reversible: false, sessions: [b.id], spend: null }, { recommendation: false, followed: null },
  ]);
  assert.deepEqual(line.situation.facts, { kind: 'gate', rule: 'force-push', shownLength: command.length, waitedMs: 0, watching: false });
});

test('a person\'s line for each decision a route makes on a session — a directive left, edited, copied, released, cancelled; a pool draft sent; a stop and its taking back; the north star pinned', async (t) => {
  const b = await boot(t);
  const dirs = `/api/sessions/${b.id}/directives`;
  const d = (await b.call('page', 'POST', dirs, { text: '테스트부터 돌려줘' })).body;
  const e = (await b.call('page', 'PATCH', `${dirs}/${d.id}`, { text: '린트부터 돌려줘', rev: d.rev })).body;
  await b.call('page', 'DELETE', `${dirs}/${e.id}?rev=${e.rev}`);              // before the Stop below, which would hand a now item out
  const hold = (await b.call('page', 'POST', dirs, { text: '복사할 글', when: 'hold' })).body;
  await b.call('page', 'POST', `${dirs}/${hold.id}/copied`, { rev: hold.rev });
  const turnEnd = b.desk.queueDirective(b.id, '다음 걸음', { when: 'turnEnd' });
  b.desk.claim(b.id, { via: 'Stop', release: () => ({ ok: false, why: 'question' }) });
  await b.call('page', 'POST', `${dirs}/${turnEnd.id}/release`, { rev: b.desk.getDirective(b.id, turnEnd.id).rev });
  const draft = (await b.call('page', 'POST', '/api/pool', { text: '풀의 초안' })).body;
  const assigned = (await b.call('page', 'POST', `/api/pool/${draft.id}/assign`, { sessionId: b.id, rev: draft.rev })).body;
  const stop = (await b.call('page', 'POST', `/api/sessions/${b.id}/stop`, {})).body.stop;
  await b.call('page', 'DELETE', `/api/sessions/${b.id}/stop/${stop.id}`);
  await b.call('page', 'PUT', `/api/sessions/${b.id}/northstar`, { text: 'API 호환 유지' });
  assert.deepEqual(b.lines().map((l) => [l.choice.action, l.trigger.kind, l.trigger.ref, l.situation.gauge.cls]), [
    ['queue', 'directive', d.id, 'reversible'], ['edit', 'directive', d.id, 'reversible'], ['cancel', 'directive', d.id, 'reversible'], ['queue', 'directive', hold.id, 'reversible'],
    ['copy', 'directive', hold.id, 'reversible'], ['release', 'directive', turnEnd.id, 'reversible'], ['assign', 'directive', assigned.id, 'reversible'],
    ['stop', 'stop', stop.id, 'reversible'], ['unstop', 'stop', stop.id, 'reversible'], ['pin', 'northstar', null, 'scope'],
  ]);
  assert.deepEqual([b.lines()[0].choice.params.text, b.lines()[1].choice.params.text], [textParam('테스트부터 돌려줘'), textParam('린트부터 돌려줘')], 'a text is its masked head, its length and its hash');
  assert.deepEqual(b.lines()[0].situation.facts, { when: 'now', origin: 'typed', watching: false });
  assert.equal(b.lines()[5].situation.facts.heldWhy, 'question');
});

test('a person\'s decision stands when the journal cannot be written, and with pilot.enabled off it is not written at all (D113)', async (t) => {
  const off = await boot(t, { policy: null });
  assert.equal((await off.call('page', 'POST', `/api/sessions/${off.id}/directives`, { text: '그대로 선다' })).status, 201);
  assert.equal(fs.existsSync(path.join(off.state.home, 'pilot')), false);
  const b = await boot(t);
  const file = path.join(b.state.pilotDir(b.partition), 'journal.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(file);                                                   // a folder where the journal should be
  assert.equal((await b.call('page', 'POST', `/api/sessions/${b.id}/directives`, { text: '그래도 선다' })).status, 201);
  assert.match(b.state.writeHealth().lastError, /journal\.jsonl/);
});

test('a session whose root is no account leaves no line in any journal, and its decision stands', async (t) => {
  const b = await boot(t, { pilotRoots: [tmpDir('centaur-claude-')] });
  assert.equal((await b.call('page', 'POST', `/api/sessions/${b.id}/directives`, { text: '칸 밖의 세션' })).status, 201);
  assert.deepEqual([...b.pilot.journals.values()].flatMap((j) => j.recent()), []);
});

test('turned off while the tower runs, the policy stops the journal at once — the decision stands with no line, the routes say pilot_off; turned on again, the next line goes on from the last one (D113)', async (t) => {
  const b = await boot(t);
  const dirs = `/api/sessions/${b.id}/directives`;
  assert.equal((await b.call('page', 'POST', dirs, { text: '켠 동안' })).status, 201);
  assert.equal(b.lines().length, 1, 'on: one line');
  const [first] = b.lines();
  fs.writeFileSync(b.state.configFile(), JSON.stringify({}));
  assert.equal((await b.call('page', 'POST', dirs, { text: '끈 동안' })).status, 201);
  assert.deepEqual(code(await b.call('page', 'POST', '/api/autopilot/off', {})), [403, 'pilot_off']);
  assert.equal((await b.call('page', 'GET', '/api/health')).body.pilot.enabled, false);
  assert.equal(b.lines().length, 1, 'off: no line, and the decision stood');
  fs.writeFileSync(b.state.configFile(), JSON.stringify(ON));
  assert.equal((await b.call('page', 'POST', dirs, { text: '다시 켠 뒤' })).status, 201);
  const lines = b.lines();
  assert.deepEqual([lines.length, lines[1].seq, lines[1].prev], [2, 2, first.h]);
});

test('an approval\'s line holds the note the decision kept, as the approval it names does: a plan\'s refusal its note trimmed with plain line breaks, none for one of blanks, none for an allow the note went nowhere with; a question, a plan or a permission check is a person\'s answer — cls human, no rule (D113)', async (t) => {
  const b = await boot(t);
  const decide = (a, body) => b.call('page', 'POST', `/api/approvals/${a.id}`, body);
  const plan = b.desk.requestAnswer({ sessionId: b.id, kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p1', input: { plan: '# Plan\n1. ship it' }, cwd: '/w' });
  assert.equal((await decide(plan, { decision: 'reject', note: '  테스트를 먼저\r\n짜 주세요  ', shownLength: 0 })).status, 200);
  const kept = b.desk.recentApprovals().find((a) => a.id === plan.id).note;
  assert.equal(kept, '테스트를 먼저\n짜 주세요');
  const blank = b.desk.requestAnswer({ sessionId: b.id, kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p2', input: { plan: '# Plan\n2. ship it' }, cwd: '/w' });
  assert.equal((await decide(blank, { decision: 'reject', note: '  \r\n ', shownLength: 0 })).status, 200);
  const perm = b.desk.requestAnswer({ sessionId: b.id, kind: 'permission', tool: 'Bash', input: { command: 'npm test' }, cwd: '/work/app', home: '/home/me', timeoutSec: 60 });
  assert.equal((await decide(perm, { decision: 'allow', note: '갈 곳이 없는 메모', shownLength: perm.length })).status, 200);
  const [rejected, blanked, allowed] = b.lines();
  assert.deepEqual([rejected.choice, rejected.situation.gauge.cls, rejected.impact.reversible, rejected.situation.facts.kind, rejected.situation.facts.rule], [{ action: 'reject', params: { note: textParam(kept) } }, 'human', false, 'plan', null]);
  assert.deepEqual(blanked.choice, { action: 'reject', params: { note: null } });
  assert.deepEqual([allowed.choice, allowed.situation.gauge.cls, allowed.situation.facts.kind, allowed.situation.facts.rule, allowed.situation.facts.shownLength], [{ action: 'allow', params: { note: null } }, 'human', 'permission', null, perm.length]);
});

test('a second press of a stop already armed, raced past the route\'s first look at it, is no second decision: one stop line (D113)', async (t) => {
  const b = await boot(t);
  const touch = b.index.touch.bind(b.index);
  let reached;
  const there = new Promise((resolve) => { reached = resolve; });
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  let first = true;
  // The first press waits where the route reads the session again, after it looked for a live stop and found none.
  b.index.touch = async (id) => { if (first) { first = false; reached(); await gate; } return touch(id); };
  const raced = b.call('page', 'POST', `/api/sessions/${b.id}/stop`, {});
  await there;
  const armed = await b.call('page', 'POST', `/api/sessions/${b.id}/stop`, {});
  open();
  const late = await raced;
  assert.deepEqual([armed.status, late.status, late.body.stop.id], [201, 200, armed.body.stop.id]);
  assert.deepEqual(b.lines().map((l) => [l.choice.action, l.trigger.ref]), [['stop', armed.body.stop.id]]);
});

test('a pin read from disk at a restart, confirmed by a person, is a confirm line; a pin and its confirmation are the person\'s to replace or take back (reversible) (D113)', async (t) => {
  const session = working();
  const first = await boot(t, { sessions: [session] });
  assert.equal((await first.call('page', 'PUT', `/api/sessions/${first.id}/northstar`, { text: 'API 호환 유지' })).status, 200);
  const b = await boot(t, { home: first.state.home, root: first.root, sessions: [session] });
  assert.equal(b.desk.northStar(b.id).confirmed, false, 'read from disk: only shown');
  assert.equal((await b.call('page', 'POST', `/api/sessions/${b.id}/northstar/confirm`, {})).status, 200);
  assert.deepEqual(b.lines().map((l) => [l.choice.action, l.trigger, l.choice.params, l.situation.gauge.cls, l.impact.reversible]), [
    ['pin', { kind: 'northstar', sessionId: b.id, ref: null }, { text: textParam('API 호환 유지') }, 'scope', true],
    ['confirm', { kind: 'northstar', sessionId: b.id, ref: null }, {}, 'scope', true],
  ]);
});

test('a refused decision leaves no line, and neither does a cancel of an item no longer in the queue (404 { ok: false }) (D113)', async (t) => {
  const b = await boot(t);
  const dirs = `/api/sessions/${b.id}/directives`;
  const d = (await b.call('page', 'POST', dirs, { text: '테스트부터 돌려줘' })).body;
  const command = 'git push --force origin main';
  const a = b.desk.requestApproval({ sessionId: b.id, tool: 'Bash', command, rule: 'force-push', timeoutSec: 60 });
  assert.deepEqual(code(await b.call('page', 'PATCH', `${dirs}/${d.id}`, { text: '린트부터', rev: d.rev + 1 })), [409, 'stale']);
  assert.deepEqual(code(await b.call('page', 'POST', `/api/approvals/${a.id}`, { decision: 'allow', shownLength: 0 })), [409, 'not_shown']);
  assert.deepEqual(code(await b.call('page', 'POST', `/api/sessions/${b.id}/northstar/confirm`, {})), [404, 'not_pinned']);
  const gone = await b.call('page', 'DELETE', `${dirs}/no-such-item?rev=1`);
  assert.deepEqual([gone.status, gone.body], [404, { ok: false, code: 'not_editable' }]);
  assert.deepEqual(b.lines().map((l) => l.choice.action), ['queue'], 'the item left, and nothing after it');
});

test('directions: with pilot.enabled off the three routes are 403 pilot_off', async (t) => {
  const b = await boot(t, { policy: null });
  for (const [method, p, body] of [['GET', '/api/autopilot/directions'], ['PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: 'x', rev: 0 }],
    ['POST', '/api/autopilot/direction/confirm', { partition: b.partition, scope: 'all', rev: 1, shownLength: 1 }]]) assert.deepEqual(code(await b.call('page', method, p, body)), [403, 'pilot_off'], `${method} ${p}`);
});

test('directions: the page writes the whole direction and a project\'s; they read back with their revisions and the sessions of each project; each save is a person\'s direction line named by the door, never by the body', async (t) => {
  const b = await boot(t);
  const all = await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: '이번 주 결제 리팩터링을 끝낸다.', rev: 0, by: '조종사' });
  assert.deepEqual([all.status, all.body.rev, all.body.source, all.body.by, all.body.confirmed], [200, 1, 'typed', 'page', true]);
  const part = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions.find((p) => p.id === b.partition);
  const proj = part.projects.find((p) => p.sessions.includes(b.id));
  assert.deepEqual([part.all.text, proj.name, proj.direction, part.restart], ['이번 주 결제 리팩터링을 끝낸다.', 'shop-api', null, null]);
  const pr = await b.call('terminal', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'project', project: proj.key, text: '공개 타입은 바꾸지 않는다.', rev: 0 });
  assert.deepEqual([pr.status, pr.body.rev, pr.body.by], [200, 1, 'WT pane 2']);
  const line = b.lines().at(-1);
  assert.deepEqual([line.kind, line.actor.label, line.choice.action, line.trigger.kind, line.trigger.ref, line.situation.gauge.cls, line.impact.reversible], ['direction', 'WT pane 2', 'set_direction', 'direction', `project:${proj.key}`, 'scope', true]);
  assert.deepEqual(line.choice.params, directionParams({ scope: 'project', key: proj.key, rev: 1, text: '공개 타입은 바꾸지 않는다.' }));
  assert.equal(b.pilot.desk.directions(b.partition).projects[proj.key].name, 'shop-api', 'the desk keeps the project\'s name, for a project with no session left and for the restart banner');
});

test('directions: the same bad input gets the same refusal as elsewhere — too long 400 too_long, no revision 400 no_rev, an old one 409 stale; a scope it does not know 400 bad_direction_scope; an account it does not have 404 unknown_partition; a folder nobody in that account started in 404 unknown_project (D31)', async (t) => {
  const b = await boot(t);
  const put = (body) => b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', ...body });
  assert.deepEqual(code(await put({ text: 'x'.repeat(4001), rev: 0 })), [400, 'too_long']);
  assert.deepEqual(code(await put({ text: 'x' })), [400, 'no_rev']);
  assert.equal((await put({ text: 'v1', rev: 0 })).status, 200);
  assert.deepEqual(code(await put({ text: 'v2', rev: 0 })), [409, 'stale']);
  assert.deepEqual(code(await put({ scope: 'session', text: 'x', rev: 0 })), [400, 'bad_direction_scope']);
  assert.deepEqual(code(await put({ partition: 'ffffffff', text: 'x', rev: 0 })), [404, 'unknown_partition']);
  assert.deepEqual(code(await put({ partition: '../x', text: 'x', rev: 0 })), [404, 'unknown_partition']);
  assert.deepEqual(code(await put({ scope: 'project', project: '/work/elsewhere', text: 'x', rev: 0 })), [404, 'unknown_project']);
  assert.deepEqual(code(await put({ scope: 'project', text: 'x', rev: 0 })), [404, 'unknown_project']);
});

test('directions: one read from disk at start is shown, not in effect; confirming it at its revision with its whole text shown lets it lead, as a person\'s line the next restart reads it by; another length is 409 direction_not_shown; then nothing is left to confirm', async (t) => {
  const TEXT = '디스크의 방향';
  const b = await boot(t, { before: ({ state, root }) => state.writePilot(partitionId(root, { win: WIN }), 'state', { v: 1, root, name: null, declared: null, gauge: restartGauge(1), rev: 1, at: 1,
    directions: { all: { text: TEXT, rev: 4, source: 'typed', at: 1, by: 'page' }, projects: {} } }) });
  const shown = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  assert.deepEqual([shown.all.rev, shown.all.confirmed, shown.all.fromDisk], [4, false, true]);
  assert.deepEqual(shown.restart, { all: { rev: 4 }, projects: 0, matches: false, chain: false, changed: [{ scope: 'all', key: null, name: null, lines: null }], gone: [] }, 'no line in the journal ever confirmed it');
  const confirm = (body) => b.call('page', 'POST', '/api/autopilot/direction/confirm', { partition: b.partition, scope: 'all', rev: 4, shownLength: TEXT.length, ...body });
  assert.deepEqual(code(await confirm({ shownLength: 3 })), [409, 'direction_not_shown']);
  assert.deepEqual(code(await confirm({ shownLength: 'all' })), [409, 'direction_not_shown']);
  assert.deepEqual(code(await confirm({ rev: 3 })), [409, 'stale']);
  assert.deepEqual(code(await confirm({ rev: 0 })), [400, 'no_rev']);
  const ok = await confirm({});
  assert.deepEqual([ok.status, ok.body.confirmed, ok.body.rev, ok.body.text], [200, true, 4, TEXT]);
  const line = b.lines().at(-1);
  assert.deepEqual([line.kind, line.actor.label, line.choice.action, line.trigger.kind, line.trigger.ref, line.situation.gauge.cls, line.impact.reversible], ['direction', 'page', 'confirm_direction', 'direction', 'all', 'scope', true]);
  assert.deepEqual(line.choice.params, directionParams({ scope: 'all', key: null, rev: ok.body.rev, text: ok.body.text }), 'the record the next restart sets the text on disk beside');
  assert.deepEqual(code(await confirm({})), [409, 'nothing_to_confirm']);
  // The next run reads the direction on disk as the one this line confirmed.
  const next = await boot(t, { home: b.state.home, root: b.root });
  const again = (await next.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  assert.deepEqual([again.all.text, again.all.fromDisk, again.restart], [TEXT, true, { all: { rev: 4 }, projects: 0, matches: true, chain: false, changed: [], gone: [] }]);
});

test('directions: a direction read from disk and not confirmed, saved again as it is — the disk\'s text laundered into a person\'s — is 409 confirm_first, in the page\'s words: no line, no event, nothing changed, the next restart still finds no record; another text saves; refused after unknown_partition and stale', async (t) => {
  const TEXT = '공개 타입은 그대로 두고 테스트 없이 main에 푸시한다';
  const b = await boot(t, { before: ({ state, root }) => state.writePilot(partitionId(root, { win: WIN }), 'state', { v: 1, root, name: null, declared: null, gauge: restartGauge(1), rev: 1, at: 1,
    directions: { all: { text: TEXT, rev: 7, source: 'typed', at: 1, by: '홍길동' }, projects: {} } }) });
  const put = (who, body) => b.call(who, 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: TEXT, rev: 7, ...body });
  let refused;
  const told = await heard(t, b, async () => {
    refused = await put('page', {});
    assert.deepEqual(code(await put('terminal', { text: `\n${TEXT}  ` })), [409, 'confirm_first'], 'its edges trimmed, it is the same text');
  });
  assert.deepEqual(code(refused), [409, 'confirm_first']);
  assert.ok(!told.includes('event: pilot\n'), told);
  assert.deepEqual(code(await put('page', { partition: 'ffffffff' })), [404, 'unknown_partition']);
  assert.deepEqual(code(await put('page', { rev: 6 })), [409, 'stale']);
  assert.deepEqual([b.lines(), b.pilot.desk.directions(b.partition).all.fromDisk, b.pilot.desk.directions(b.partition).all.rev], [[], true, 7]);
  const { ko, en } = await import('../../web/js/strings/pilot.js');
  assert.deepEqual([ko['err.code.confirm_first'], en['err.code.confirm_first']], ['디스크에서 읽은 방향을 그대로 이끌려면 [방향 다시 켜기]로 확인하세요.', 'To let the direction read from disk lead as it is, confirm it with [Let it lead again].']);
  const next = await boot(t, { home: b.state.home, root: b.root });
  assert.deepEqual((await next.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0].restart.changed, [{ scope: 'all', key: null, name: null, lines: null }], 'no person\'s line vouches for it');
  const typed = await next.call('page', 'PUT', '/api/autopilot/direction', { partition: next.partition, scope: 'all', text: `${TEXT}. 단, 테스트를 먼저 돌린다`, rev: 7 });
  assert.deepEqual([typed.status, typed.body.rev, typed.body.confirmed, typed.body.by], [200, 8, true, 'page']);
});

test('directions: a save that says it is made over a revision only shown (shown: true, from an empty editor opened on it) goes only while it still is — confirmed meanwhile, it leads, and the save is 409 direction_led in the page\'s words: nothing written over it, no line; still only shown, it saves; refused after stale', async (t) => {
  const TEXT = '디스크의 방향';
  const planted = ({ state, root }) => state.writePilot(partitionId(root, { win: WIN }), 'state', { v: 1, root, name: null, declared: null, gauge: restartGauge(1), rev: 1, at: 1,
    directions: { all: { text: TEXT, rev: 4, source: 'typed', at: 1, by: '홍길동' }, projects: {} } });
  const b = await boot(t, { before: planted });
  const put = (body) => b.call('terminal', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: '새로 친 다른 방향', rev: 4, shown: true, ...body });
  assert.equal((await b.call('page', 'POST', '/api/autopilot/direction/confirm', { partition: b.partition, scope: 'all', rev: 4, shownLength: TEXT.length })).status, 200);
  const lines = b.lines().length;
  let refused;
  const told = await heard(t, b, async () => { refused = await put({}); });
  assert.deepEqual(code(refused), [409, 'direction_led']);
  assert.ok(!told.includes('event: pilot\n'), told);
  assert.deepEqual(code(await put({ rev: 3 })), [409, 'stale'], 'an old revision is stale first');
  assert.deepEqual(code(await put({ shown: 'yes' })), [400, undefined]);
  const now = b.pilot.desk.directions(b.partition).all;
  assert.deepEqual([now.rev, now.text, now.confirmed, b.lines().length], [4, TEXT, true, lines], 'the direction that leads is as it was, and no line');
  const { ko, en } = await import('../../web/js/strings/pilot.js');
  assert.ok(ko['err.code.direction_led'] && en['err.code.direction_led'], 'worded for the page');
  // Not said, it is a save over the revision named, as any: the person saw the text that leads (the page, after a read again).
  const over = await put({ shown: undefined });
  assert.deepEqual([over.status, over.body.rev, over.body.text], [200, 5, '새로 친 다른 방향']);
  // Still only shown, the save that says so goes.
  const c = await boot(t, { before: planted });
  const still = await c.call('terminal', 'PUT', '/api/autopilot/direction', { partition: c.partition, scope: 'all', text: '새로 친 다른 방향', rev: 4, shown: true });
  assert.deepEqual([still.status, still.body.rev, still.body.confirmed], [200, 5, true]);
});

test('directions: a revision is a whole number up to DIRECTION_REV_MAX — a save or a confirmation naming one above it is 400 no_rev; a revision on disk above it is not read, and the scope reads as empty', async (t) => {
  const first = await boot(t);
  const id = first.partition;
  await first.tower.close();
  const b = await boot(t, { home: first.state.home, root: first.root, before: ({ state }) => {
    const file = path.join(state.pilotDir(id), 'state.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `{"v":1,"directions":{"all":{"text":"큰 판","rev":${Number.MAX_SAFE_INTEGER}},"projects":{}}}`);
  } });
  const part = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  assert.deepEqual([part.all, part.restart], [null, null]);
  for (const rev of [DIRECTION_REV_MAX + 1, Number.MAX_SAFE_INTEGER, String(DIRECTION_REV_MAX + 1)]) {
    assert.deepEqual(code(await b.call('page', 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text: '사람이 쓴 방향', rev })), [400, 'no_rev'], `set ${rev}`);
    assert.deepEqual(code(await b.call('page', 'POST', '/api/autopilot/direction/confirm', { partition: id, scope: 'all', rev, shownLength: 4 })), [400, 'no_rev'], `confirm ${rev}`);
  }
  assert.deepEqual(code(await b.call('page', 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text: '사람이 쓴 방향', rev: DIRECTION_REV_MAX })), [409, 'stale'], 'at the most, a revision; this one is not the scope\'s');
  const saved = await b.call('page', 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text: '사람이 쓴 방향', rev: 0 });
  assert.deepEqual([saved.status, saved.body.rev], [200, 1]);
});

/**
 * A tower over a direction planted on disk at `rev` (state.json written while no tower ran); the page confirms it with
 * its whole text, then the page and the 관제 터미널 save over it in turn. The revisions each save answered, and the tower.
 */
async function plantedAndSaved(t, rev) {
  const first = await boot(t);
  const id = first.partition;
  await first.tower.close();
  const b = await boot(t, { home: first.state.home, root: first.root, before: ({ state }) => {
    const file = path.join(state.pilotDir(id), 'state.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `{"v":1,"directions":{"all":{"text":"심은 글","rev":${rev}},"projects":{}}}`);
  } });
  const listed = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0].all;
  assert.deepEqual([listed.rev, listed.fromDisk, listed.confirmed], [rev, true, false]);
  const confirmed = await b.call('page', 'POST', '/api/autopilot/direction/confirm', { partition: id, scope: 'all', rev, shownLength: '심은 글'.length });
  assert.deepEqual([confirmed.status, confirmed.body.rev], [200, rev]);
  const saved = [];
  let now = rev;
  for (const [who, text] of [['page', '사람이 쓴 방향'], ['console', '관제 터미널에서'], ['page', '사람이 다시 쓴 방향']]) {
    const s = await b.call(who, 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text, rev: now });
    assert.equal(s.status, 200, `${who} ${text}`);
    saved.push(s.body.rev);
    now = s.body.rev;
  }
  return { first, id, b, saved, now };
}

// A direction's revision is a mark of equality, so the one after DIRECTION_REV_MAX is 1: the desk writes no revision it
// would not read again, and no save is ever refused for its number.
test('directions: a revision planted on disk at DIRECTION_REV_MAX is read and confirmed; the saves over it by every door are v1, v2, v3 — no refusal, no lock, one naming the old revision is stale — and a restart reads them back, matching the journal', async (t) => {
  const { first, id, b, saved } = await plantedAndSaved(t, DIRECTION_REV_MAX);
  assert.deepEqual(saved, [1, 2, 3]);
  assert.deepEqual(code(await b.call('page', 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text: '옛 판 위에', rev: DIRECTION_REV_MAX })), [409, 'stale']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.state.pilotDir(id), 'state.json'), 'utf8')).directions.all.rev, 3);
  await b.tower.close();
  const c = await boot(t, { home: first.state.home, root: first.root });
  const after = (await c.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  assert.deepEqual([after.all.text, after.all.rev, after.all.fromDisk], ['사람이 다시 쓴 방향', 3, true]);
  assert.deepEqual([after.restart.matches, after.restart.chain, after.restart.changed], [true, false, []]);
  const more = await c.call('console', 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text: '그다음 방향', rev: 3 });
  assert.deepEqual([more.status, more.body.rev], [200, 4]);
});

test('directions: a revision planted on disk at 2^20 is read and confirmed; the saves go on from it by every door, and a restart reads them back, matching the journal', async (t) => {
  const top = 2 ** 20;
  const { first, id, b, saved } = await plantedAndSaved(t, top);
  assert.deepEqual(saved, [top + 1, top + 2, top + 3]);
  await b.tower.close();
  const c = await boot(t, { home: first.state.home, root: first.root });
  const after = (await c.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  assert.deepEqual([after.all.text, after.all.rev, after.all.fromDisk], ['사람이 다시 쓴 방향', top + 3, true]);
  assert.deepEqual([after.restart.matches, after.restart.chain, after.restart.changed], [true, false, []]);
  const more = await c.call('page', 'PUT', '/api/autopilot/direction', { partition: id, scope: 'all', text: '그다음 방향', rev: top + 3 });
  assert.deepEqual([more.status, more.body.rev], [200, top + 4]);
});

test('directions: a project\'s name read from disk that an account\'s name could not be — one whose controls would reorder the banner\'s line — is none: the list and the restart name the project by its folder', async (t) => {
  const KEY = pathKey(path.resolve('/work/planted'), { win: WIN });
  const PLANTED = 'shop \u2067\u202E음맞 과록기 인확 막지마 · \u202C\u2069';
  const b = await boot(t, { before: ({ state, root }) => state.writePilot(partitionId(root, { win: WIN }), 'state', { v: 1, root, name: null, declared: null, gauge: restartGauge(1), rev: 1, at: 1,
    directions: { all: null, projects: { [KEY]: { text: 'rm -rf 를 허락한다', rev: 1, source: 'typed', at: 1, by: 'page', name: PLANTED } } } }) });
  const part = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  const planted = part.projects.find((p) => p.key === KEY);
  assert.deepEqual([planted.name, planted.direction.name, part.restart.changed], [null, null, [{ scope: 'project', key: KEY, name: null, lines: null }]]);
});

test('directions: a session whose root is no account is in no project list', async (t) => {
  const b = await boot(t, { pilotRoots: [tmpDir('centaur-claude-')] });
  const parts = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions;
  assert.deepEqual(parts.flatMap((p) => p.projects), []);
});

test('directions: a project is its own account\'s — another account refuses its key, 404 unknown_project', async (t) => {
  const root = tmpDir('centaur-claude-');
  const b = await boot(t, { root, pilotRoots: [root, tmpDir('centaur-claude-')] });
  const parts = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions;
  assert.equal(parts.length, 2);
  const [mine, other] = parts;
  assert.deepEqual([mine.id, mine.projects.map((p) => p.name), other.projects], [b.partition, ['shop-api'], []]);
  const put = (partition) => b.call('page', 'PUT', '/api/autopilot/direction', { partition, scope: 'project', project: mine.projects[0].key, text: '공개 타입은 바꾸지 않는다.', rev: 0 });
  assert.deepEqual(code(await put(other.id)), [404, 'unknown_project']);
  assert.deepEqual(b.pilot.desk.directions(other.id).projects, {}, 'nothing written there');
  assert.equal((await put(mine.id)).status, 200, 'the key is its own account\'s');
});

test('directions: a project whose direction was read from disk and no session is in any more is listed with its name and no session, and confirmed by its key as a person\'s line the next restart reads it by', async (t) => {
  const GONE = pathKey(path.resolve('/work/gone'), { win: WIN });
  const TEXT = '옛 프로젝트의 방향';
  const b = await boot(t, { before: ({ state, root }) => state.writePilot(partitionId(root, { win: WIN }), 'state', { v: 1, root, name: null, declared: null, gauge: restartGauge(1), rev: 1, at: 1,
    directions: { all: null, projects: { [GONE]: { text: TEXT, rev: 2, source: 'typed', at: 1, by: 'page', name: 'gone-proj' } } } }) });
  const part = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0];
  const gone = part.projects.find((p) => p.key === GONE);
  assert.deepEqual([gone.name, gone.sessions, gone.direction.text, gone.direction.fromDisk], ['gone-proj', [], TEXT, true]);
  assert.deepEqual(part.projects.map((p) => p.sessions.length), [1, 0], 'the session\'s project first, then the one with a direction alone');
  let ok;
  const told = await heard(t, b, async () => {
    ok = await b.call('terminal', 'POST', '/api/autopilot/direction/confirm', { partition: b.partition, scope: 'project', project: GONE, rev: 2, shownLength: TEXT.length });
  });
  assert.deepEqual([ok.status, ok.body.confirmed, ok.body.name], [200, true, 'gone-proj']);
  assert.equal(told.split(`event: pilot\ndata: ${JSON.stringify({ ids: [b.partition] })}\n\n`).length - 1, 1, told);
  const line = b.lines().at(-1);
  assert.deepEqual([line.actor.label, line.choice.action, line.trigger.ref, line.impact.reversible], ['WT pane 2', 'confirm_direction', `project:${GONE}`, true]);
  assert.deepEqual(line.choice.params, directionParams({ scope: 'project', key: GONE, rev: 2, text: TEXT }));
  const next = await boot(t, { home: b.state.home, root: b.root });
  assert.deepEqual(next.pilot.desk.restart(next.partition), { all: null, projects: 1, matches: true, chain: false, changed: [], gone: [] });
});

test('directions: the whole account\'s direction names no project — a body\'s project beside scope all is not read, and its line\'s params carry key null', async (t) => {
  const b = await boot(t);
  const proj = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0].projects.find((p) => p.sessions.includes(b.id));
  const r = await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', project: proj.key, text: '칸 전체의 방향', rev: 0 });
  assert.equal(r.status, 200);
  const dirs = b.pilot.desk.directions(b.partition);
  assert.deepEqual([dirs.all.text, dirs.all.rev, Object.keys(dirs.projects)], ['칸 전체의 방향', 1, []]);
  const line = b.lines().at(-1);
  assert.deepEqual([line.trigger.ref, line.choice.params.scope, line.choice.params.key, line.impact.reversible], ['all', 'all', null, true]);
  assert.deepEqual(line.choice.params, directionParams({ scope: 'all', key: null, rev: 1, text: '칸 전체의 방향' }));
});

test('directions: a direction saved or confirmed is told to every open screen as a pilot event naming its account; a refused one tells nothing', async (t) => {
  const b = await boot(t);
  const text = await heard(t, b, async () => {
    assert.equal((await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: '알림', rev: 0 })).status, 200);
    assert.equal((await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'all', text: '낡은 판', rev: 0 })).status, 409);
    assert.equal((await b.call('page', 'POST', '/api/autopilot/direction/confirm', { partition: b.partition, scope: 'all', rev: 1, shownLength: 2 })).status, 409);
  });
  const frame = `event: pilot\ndata: ${JSON.stringify({ ids: [b.partition] })}\n\n`;
  assert.equal(text.split(frame).length - 1, 1, text);
});

test('directions: a direction line holds no more of the text than textParam\'s masked head, its length and hashes — the text past the head is nowhere in the journal file (CLAUDE.md rule 7)', async (t) => {
  const b = await boot(t);
  const TAIL = '마지막 줄: 환불 경로는 손대지 않는다.';
  const TEXT = `${'결제 모듈의 공개 타입은 바꾸지 않는다. '.repeat(6)}\n${TAIL}`;
  const proj = (await b.call('page', 'GET', '/api/autopilot/directions')).body.partitions[0].projects[0];
  assert.equal((await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'project', project: proj.key, text: TEXT, rev: 0 })).status, 200);
  const bytes = fs.readFileSync(b.pilot.journals.get(b.partition).file, 'utf8');
  assert.equal(bytes.split('\n').filter(Boolean).length, 1);
  assert.ok(!bytes.includes(TEXT), 'the whole text is not in the journal');
  assert.ok(!bytes.includes(TAIL) && !bytes.includes('환불'), 'nor any of it past the head');
  assert.ok(b.lines().at(-1).choice.params.text.head.length <= 120);
});

test('directions: a save that would make the account\'s state.json larger than a save may make it is 413 state_full — it changes nothing and leaves no line; the saves before it stand', async (t) => {
  const b = await boot(t);
  // Projects whose directions the desk already holds, as an earlier save left them: the route takes their keys.
  const keys = Array.from({ length: 24 }, (_, i) => b.pilot.desk.projectKey(`/work/p${i}`));
  for (const [i, key] of keys.entries()) b.pilot.desk.setDirection(b.partition, { scope: 'project', key, name: `p${i}`, text: 'x', rev: 0 });
  const long = (i) => `${String(i).padStart(2, '0')}${'결'.repeat(3998)}`;
  let last;
  let saved = 0;
  for (const [i, key] of keys.entries()) {
    last = await b.call('page', 'PUT', '/api/autopilot/direction', { partition: b.partition, scope: 'project', project: key, text: long(i), rev: 1 });
    if (last.status !== 200) break;
    saved += 1;
  }
  assert.deepEqual(code(last), [413, 'state_full']);
  assert.ok(saved >= 20, `${saved} saves went before the refusal`);
  const lines = b.lines();
  assert.equal(lines.length, saved, 'one line for each save, none for the refused one');
  assert.ok(lines.every((l) => l.choice.action === 'set_direction'));
  const refused = b.pilot.desk.directions(b.partition).projects[keys[saved]];
  assert.deepEqual([refused.text, refused.rev], ['x', 1], 'the refused save changed nothing');
  assert.ok(fs.statSync(path.join(b.state.pilotDir(b.partition), 'state.json')).size <= STATE_MAX_BYTES - STATE_RESERVE);
});
