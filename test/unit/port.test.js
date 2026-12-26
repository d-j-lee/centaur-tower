// The cockpit's port (src/cli/cockpit/port.js), one contract over its three modes: a cockpit that hosts the tower acts
// over loopback HTTP with the console credential, one attached by a ticket acts with a terminal credential, and a
// read-only one acts on nothing. Host and attach go through the same door: the same refusals, each act attributed to
// the actor the door knows, never to what a body says. Read-only refuses every act and says why.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTower } from '../../src/cli/tower.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { hostPort, attachPort, readOnlyPort, PortError } from '../../src/cli/cockpit/port.js';
import { claimTicket } from '../../src/cli/cockpit/attach.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { glanceEntries } from '../../src/core/glance.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { killAll } from '../../src/assist/run.js';
import { fake, tmpDir } from '../helpers.js';

const CONSOLE = '관제 터미널';
const TERMINAL = '노트북 터미널';

/** The fake `claude` the assisting session runs here (test/fixtures/fake-claude.mjs): the real one is never run. */
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs');

/** Sets environment variables until the test ends, then puts back what was there (absent stays absent). */
function withEnv(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

/** A tower over one fabricated session that is a few minutes old, under the policy given (none: the defaults). */
async function world({ config = null } = {}) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  if (config) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  const f = fake({ start: Date.now() - 10 * 60_000 }).prompt('결제 모듈을 리팩터링해줘').say('시작합니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  writeTree(root, [f]);
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  return { root, home, f, tower };
}

/** The two ports that act, on one tower. */
async function ports(w) {
  const host = hostPort({ tower: w.tower, label: CONSOLE });
  const { ticket } = w.tower.auth.mintTicket('terminal', { label: TERMINAL, by: 'test' });
  const claimed = await claimTicket(w.tower.base, ticket);
  const attach = attachPort({ base: w.tower.base, credential: claimed.credential, kind: claimed.kind, label: claimed.label, stream: false });
  return { host, attach, claimed };
}

const refusal = async (promise) => {
  try { await promise; } catch (err) { return err; }
  assert.fail('the port did not refuse');
};

test('host and attach: the same reads, the same refusals, each act attributed to the door\'s actor', { timeout: 30_000 }, async () => {
  const w = await world();
  const { host, attach } = await ports(w);
  try {
    for (const [port, by, mode] of [[host, CONSOLE, 'host'], [attach, TERMINAL, 'attach']]) {
      assert.equal(port.mode, mode);
      assert.deepEqual({ act: port.can.act, why: port.can.why }, { act: true, why: null });
      const { sessions, approvals } = await port.rows();
      assert.ok(sessions.some((r) => r.id === w.f.id), `${mode}: the session is listed`);
      assert.deepEqual(approvals, []);
      const d = await port.detail(w.f.id);
      assert.equal(d.id, w.f.id);
      assert.ok(Array.isArray(d.story.turns));

      // A directive: attributed to the actor, not to anything the body could say.
      const item = await port.act.directive(w.f.id, { text: `README도 갱신해줘 (${mode})`, when: 'turnEnd' });
      assert.equal(item.by, by, `${mode}: by`);
      assert.equal(item.when, 'turnEnd');
      // The same refusals, with the same codes.
      const empty = await refusal(port.act.directive(w.f.id, { text: '   ' }));
      assert.ok(empty instanceof PortError);
      assert.equal(empty.status, 400);
      const noRev = await refusal(port.act.editDirective(w.f.id, item.id, { text: '고침' }));
      assert.deepEqual([noRev.status, noRev.code], [400, 'no_rev']);
      const stale = await refusal(port.act.editDirective(w.f.id, item.id, { text: '고침', rev: item.rev + 5 }));
      assert.deepEqual([stale.status, stale.code], [409, 'stale']);
      const edited = await port.act.editDirective(w.f.id, item.id, { text: '고친 글', rev: item.rev });
      assert.equal(edited.text, '고친 글');
      assert.deepEqual(await port.act.cancelDirective(w.f.id, item.id, edited.rev), { ok: true });

      // An approval: decided only on what was shown, by whoever the door says.
      const a = w.tower.desk.requestApproval({ sessionId: w.f.id, tool: 'Bash', command: 'git push --force origin main', rule: 'force-push', timeoutSec: 60 });
      assert.equal((await port.rows()).approvals.length, 1);
      const whole = await port.approval(a.id);
      assert.equal(whole.command, 'git push --force origin main');
      const unshown = await refusal(port.act.decide(a.id, 'allow', { note: '', shownLength: 5 }));
      assert.deepEqual([unshown.status, unshown.code], [409, 'not_shown']);
      const unsaid = await refusal(port.act.decide(a.id, 'allow', { note: '' }));
      assert.deepEqual([unsaid.status, unsaid.code], [409, 'shown_unknown']);
      const denied = await port.act.decide(a.id, 'deny', { note: '아직', shownLength: 0 });
      assert.deepEqual([denied.decision, denied.decidedBy], ['deny', by]);
      const again = await refusal(port.act.decide(a.id, 'allow', { note: '', shownLength: a.command.length }));
      assert.deepEqual([again.status, again.code, again.extra.decision, again.extra.decidedBy], [409, 'not_pending', 'deny', by]);
      assert.equal(await port.approval(a.id), null, 'a decided request is no card');

      // Memos, presence, seen.
      const memo = await port.act.memo(w.f.id, `메모 ${mode}`);
      assert.equal(memo.by, by);
      const all = await port.act.memo('*', `오늘 메모 ${mode}`);
      assert.equal(all.by, by);
      await port.act.presence();
      assert.ok(w.tower.desk.watchers().some((x) => x.label === by), `${mode}: presence names the actor`);
      await port.act.seen(w.f.id);
      const health = await port.health();
      assert.equal(health.you.label, by);
      assert.equal(typeof health.console.presenceMinutes, 'number');
    }
    // Minting a ticket is for the console (and the page), not for a terminal: the door says so.
    const minted = await host.act.ticket('terminal');
    assert.match(minted.ticket, /^[A-Za-z0-9_-]{32}$/);
    const notYours = await refusal(attach.act.ticket('terminal'));
    assert.deepEqual([notYours.status, notYours.code], [403, 'not_allowed']);
  } finally {
    host.close(); attach.close();
    await w.tower.stop();
  }
});

test('host and attach: the directions over the door — none while the autopilot is off (403 pilot_off), every account\'s while it is on, and a save attributed to the door\'s actor', { timeout: 30_000 }, async () => {
  for (const config of [null, { pilot: { enabled: true } }]) {
    const w = await world({ config });
    const { host, attach } = await ports(w);
    try {
      for (const [port, by] of [[host, CONSOLE], [attach, TERMINAL]]) {
        const got = await port.directions();
        if (!config) {
          assert.equal(got, null, `${port.mode}, off: no directions`);
          const off = await refusal(port.act.direction({ partition: 'aaaaaaaa', scope: 'all', text: 'x', rev: 0 }));
          assert.deepEqual([off.status, off.code], [403, 'pilot_off']);
          continue;
        }
        const part = got.partitions[0];
        const rev = part.all?.rev ?? 0;
        const saved = await port.act.direction({ partition: part.id, scope: 'all', text: `문서 먼저 (${by})`, rev });
        assert.deepEqual([saved.text, saved.rev, saved.by], [`문서 먼저 (${by})`, rev + 1, by]);
        assert.equal((await port.directions()).partitions[0].all.text, `문서 먼저 (${by})`);
        const stale = await refusal(port.act.direction({ partition: part.id, scope: 'all', text: 'x', rev }));
        assert.deepEqual([stale.status, stale.code], [409, 'stale']);
      }
    } finally {
      host.close(); attach.close();
      await w.tower.stop();
    }
  }
});

test('attach: a 401 takes the act away and says why; the port says it is gone', { timeout: 30_000 }, async () => {
  const w = await world();
  const { attach, claimed } = await ports(w);
  const gone = [];
  attach.on('gone', (g) => gone.push(g));
  try {
    w.tower.auth.revoke(claimed.id, { kind: 'page', id: 'page', label: 'page' });
    const err = await refusal(attach.act.directive(w.f.id, { text: '이건 안 가야 해' }));
    assert.equal(err.status, 401);
    assert.deepEqual({ act: attach.can.act, why: attach.can.why }, { act: false, why: 'revoked' });
    assert.deepEqual(gone.map((g) => g.why), ['revoked']);
    // Once revoked it does not ask the tower again: every act is refused here, with why.
    const later = await refusal(attach.act.seen(w.f.id));
    assert.deepEqual([later.code, later.why], ['revoked', 'revoked']);
    assert.equal(w.tower.desk.listDirectives(w.f.id).length, 0);
    // A new credential gives the act back.
    const { ticket } = w.tower.auth.mintTicket('terminal', { label: TERMINAL, by: 'test' });
    const again = await claimTicket(w.tower.base, ticket);
    attach.reattach(again);
    assert.deepEqual({ act: attach.can.act, why: attach.can.why }, { act: true, why: null });
    assert.equal((await attach.act.directive(w.f.id, { text: '이제 가도 돼' })).by, TERMINAL);
  } finally {
    attach.close();
    await w.tower.stop();
  }
});

test('read-only: reads the journals, refuses every act with why, and never writes', { timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake({ start: Date.now() - 10 * 60_000 }).prompt('결제 모듈을 리팩터링해줘').say('시작합니다.');
  writeTree(root, [f]);
  // What a tower beside it holds: an item queued in its journal.
  const tower = new Desk({ state: new State(home) });
  tower.queueDirective(f.id, '테스트도 돌려줘', { when: 'turnEnd', by: CONSOLE });
  tower.memo(f.id, '결제 응답은 그대로', { by: CONSOLE });
  tower.memo('*', '오늘은 문서까지', { by: CONSOLE });
  const state = new State(home);
  const desk = new Desk({ state, readOnly: true });
  const index = new Index({ roots: [root], state, desk, recentDays: 30 });
  await index.scan();
  const port = readOnlyPort({ index, desk, state, home });
  try {
    assert.equal(port.mode, 'read-only');
    assert.deepEqual({ act: port.can.act, why: port.can.why }, { act: false, why: 'read_only' });
    const { sessions } = await port.rows();
    assert.ok(sessions.some((r) => r.id === f.id && r.directivesPending === 1));
    const d = await port.detail(f.id);
    assert.equal(d.directives.length, 1);
    assert.equal(await port.approval('anything'), null);
    for (const [name, call] of Object.entries({
      decide: () => port.act.decide('a', 'deny', { note: '', shownLength: 0 }), directive: () => port.act.directive(f.id, { text: 'x' }),
      editDirective: () => port.act.editDirective(f.id, 'd', { text: 'x', rev: 1 }), cancelDirective: () => port.act.cancelDirective(f.id, 'd', 1),
      release: () => port.act.release(f.id, 'd', 1), copied: () => port.act.copied(f.id, 'd', 1), memo: () => port.act.memo(f.id, 'x'),
      editMemo: () => port.act.editMemo(f.id, 'm', { text: 'x', rev: 1 }), dropMemo: () => port.act.dropMemo(f.id, 'm', 1), pin: () => port.act.pin(f.id, 'x'),
      confirmPin: () => port.act.confirmPin(f.id), seen: () => port.act.seen(f.id), presence: () => port.act.presence(), ackPolicy: () => port.act.ackPolicy(),
      ticket: () => port.act.ticket('terminal'), assist: () => port.act.assist(f.id, 'a'.repeat(64)),
      assistPreview: () => port.assistPreview(f.id, { kind: 'brief', lang: 'ko' }),
      direction: () => port.act.direction({ partition: 'p', scope: 'all', text: 'x', rev: 0 }),
    })) {
      const err = await refusal(call());
      assert.ok(err instanceof PortError, name);
      assert.deepEqual([err.code, err.why], ['read_only', 'read_only'], name);
    }
    assert.equal(await port.directions(), null);
    // The memos a tower beside it keeps are read from its journal; no assisting session answers here.
    assert.deepEqual((await port.memos(f.id)).map((m) => m.text), ['결제 응답은 그대로']);
    assert.deepEqual((await port.memos('*')).map((m) => m.text), ['오늘은 문서까지']);
    assert.deepEqual(await port.assistList(f.id), []);
    assert.equal(port.can.brief, false);
    assert.equal(new State(home).towerAlive(), null, 'nothing announced itself');
  } finally { port.close(); index.stop(); }
});

test('host, attach and read-only: the rows come with each account\'s band where there are several, and with none where there is one', { timeout: 30_000 }, async () => {
  const base = tmpDir('centaur-two-');
  const roots = ['.claude', '.claude-work'].map((folder) => path.join(base, folder));
  for (const root of roots) { fs.mkdirSync(root); writeTree(root, [fake({ start: Date.now() - 10 * 60_000 }).prompt('작업').say('시작합니다.')]); }
  for (const [root, folders] of [[roots, ['.claude', '.claude-work']], [[roots[0]], null]]) {
    const home = tmpDir('centaur-home-');
    const tower = await runTower({ root, home, port: 0, quiet: true, log: () => {} });
    const { host, attach } = await ports({ tower });
    const state = new State(home);
    const desk = new Desk({ state, readOnly: true });
    const index = new Index({ roots: root, state, desk, recentDays: 30 });
    await index.scan();
    const reader = readOnlyPort({ index, desk, state, home });
    try {
      for (const port of [host, attach, reader]) {
        const { accounts } = await port.rows();
        assert.deepEqual(accounts && accounts.map((a) => a.folder).sort(), folders, `${port.mode}, ${root.length} config folder(s)`);
      }
    } finally {
      for (const port of [host, attach, reader]) port.close();
      index.stop();
      await tower.stop();
    }
  }
});

test('read-only: a waiting request from the glance a tower beside it writes keeps what its allow does (`grants`), true or false; anything else is null', { timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake({ start: Date.now() - 10 * 60_000 }).prompt('결제 모듈을 리팩터링해줘').say('시작합니다.');
  writeTree(root, [f]);
  const at = Date.now();
  const asked = (rule, grants) => ({ rule, since: at - 1000, deadline: at + 100_000, ...(grants === undefined ? {} : { grants }) });
  const approvals = [asked('force-push', true), asked('rm-rf', false), asked('reset-hard', null), asked('clean', 'yes'), asked('push')];
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' }, fleet: {}, rate: null,
    sessions: [{ id: f.id, label: 'shop-api', state: 'needs_you', approvals }] }, { now: at });
  const state = new State(home);
  const desk = new Desk({ state, readOnly: true });
  const index = new Index({ roots: [root], state, desk, recentDays: 30 });
  await index.scan();
  const port = readOnlyPort({ index, desk, state, home });
  try {
    const rows = await port.rows();
    assert.deepEqual(rows.approvals.map((a) => [a.rule, a.grants]), [['force-push', true], ['rm-rf', false], ['reset-hard', null], ['clean', null], ['push', null]]);
    assert.ok(rows.approvals.every((a) => a.id === null && a.sessionId === f.id && a.glance === true), JSON.stringify(rows.approvals));
    // The cockpit's fleet is built from these as the glance's is (glanceEntries): it says what each allow does too.
    const entry = glanceEntries(rows.sessions, rows.approvals).find((e) => e.id === f.id);
    assert.deepEqual(entry?.approvals.map((a) => a.grants), [true, false, null, null, null], JSON.stringify(entry));
  } finally { port.close(); index.stop(); }
});

test('read-only: whether hooks find the tower beside it comes from a fresh glance, as the tower\'s own health says it; a stale one, none, or one that says nothing of a tower is not believed (state.found)', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const at = Date.now();
  const state = new State(home);
  const desk = new Desk({ state, readOnly: true });
  const index = new Index({ roots: [root], state, desk, recentDays: 30 });
  let now = at;
  const port = readOnlyPort({ index, desk, state, home, now: () => now });
  const said = async (tower, age = 0) => {
    if (tower !== undefined) writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, tower, fleet: {}, rate: null, sessions: [] }, { now: at });
    now = at + age;
    return (await port.health()).state;
  };
  try {
    assert.equal(await said(undefined), undefined, 'no glance');
    assert.deepEqual(await said({ watching: false, gate: 'off', found: false }), { found: false });
    assert.deepEqual(await said({ watching: false, gate: 'on' }), { found: true });
    assert.equal(await said({ watching: false, gate: 'off', found: false }, 16_000), undefined, 'stale: the tower may be gone, or may have been found since');
    for (const tower of [null, 'lost', ['lost']]) assert.equal(await said(tower), undefined, JSON.stringify(tower));
  } finally { port.close(); index.stop(); }
});

test('read-only: the stop a tower beside it holds comes from its glance — row C and the strip from the row, the decisions overlay from the detail (D85, D46)', { timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const at = Date.now();
  const mk = (n) => fake({ start: at - (10 + n) * 60_000 }).prompt(`작업 ${n}`).say('시작합니다.');
  const [unreached, agent, ended, planted, none] = [1, 2, 3, 4, 5].map(mk);
  writeTree(root, [unreached, agent, ended, planted, none]);
  const stop = (o) => ({ id: `st-${o.status}-${o.agentHits ?? 0}`, requestedAt: at - 30_000, by: 'console', agentHits: 0, unreached: false, awaiting: false, ...o });
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' }, fleet: {}, rate: null,
    sessions: [
      { id: unreached.id, label: 'a', state: 'working', approvals: [], stop: stop({ status: 'armed', outcome: 'requested', unreached: true }) },
      { id: agent.id, label: 'b', state: 'working', approvals: [], stop: stop({ status: 'armed', outcome: 'agent', agentHits: 2 }) },
      { id: ended.id, label: 'c', state: 'your_turn', approvals: [], stop: stop({ status: 'ended', outcome: 'stopped', appliedAt: at - 20_000, endedAt: at - 10_000, endedBy: 'stop', seenAt: at - 9_000 }) },
      // A planted stop the glance writer's rule would not write (glanceStopOf): none.
      { id: planted.id, label: 'd', state: 'working', approvals: [], stop: { id: 'x', status: 'running', unreached: true } },
      { id: none.id, label: 'e', state: 'working', approvals: [] },
    ] }, { now: at });
  const state = new State(home);
  const desk = new Desk({ state, readOnly: true });
  const index = new Index({ roots: [root], state, desk, recentDays: 30 });
  await index.scan();
  const port = readOnlyPort({ index, desk, state, home });
  try {
    const { sessions } = await port.rows();
    const row = (f) => sessions.find((r) => r.id === f.id);
    assert.deepEqual([unreached, agent, ended, planted, none].map((f) => [row(f).stop, row(f).stopNote]),
      [['armed', 'unreached'], ['armed', 'agent'], [null, null], [null, null], [null, null]]);
    const d = await port.detail(unreached.id);
    assert.deepEqual([d.stop?.status, d.stop?.outcome, d.stop?.unreached], ['armed', 'requested', true]);
    assert.equal((await port.detail(ended.id)).stop?.outcome, 'stopped');
    assert.equal((await port.detail(planted.id)).stop, null);
    assert.equal((await port.detail(none.id)).stop, null);
  } finally { port.close(); index.stop(); }
});

/** A request as the hook makes it: no Origin, the hook's header. */
function hookCall(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'x-centaur-hook': '1', ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (b) => { text += b; });
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(text || 'null') }); } catch (err) { reject(err); } });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
/** Waits until `ok()` holds, for at most `ms`. */
async function until(ok, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  return true;
}
/** A door in front of the tower at an address of its own, which the test closes and opens again. */
async function relay(target) {
  const sockets = new Set();
  let server = null;
  let port = 0;
  const open = () => new Promise((resolve) => {
    server = net.createServer((c) => {
      const s = net.connect(target, '127.0.0.1');
      for (const x of [c, s]) { sockets.add(x); x.on('close', () => sockets.delete(x)); x.on('error', () => { c.destroy(); s.destroy(); }); }
      c.pipe(s); s.pipe(c);
    });
    server.listen(port, '127.0.0.1', () => { port = server.address().port; resolve(); });
  });
  await open();
  return {
    get base() { return `http://127.0.0.1:${port}`; },
    open,
    close: () => new Promise((resolve) => { for (const x of sockets) x.destroy(); server.close(() => resolve()); }),
  };
}

test('host and attach hear a new approval request on their stream; who can mint links and tickets is said by can.tickets', { timeout: 30_000 }, async () => {
  const w = await world();
  const host = hostPort({ tower: w.tower, label: CONSOLE, stream: true });
  const { ticket } = w.tower.auth.mintTicket('terminal', { label: TERMINAL, by: 'test' });
  const claimed = await claimTicket(w.tower.base, ticket);
  const attach = attachPort({ base: w.tower.base, credential: claimed.credential, kind: claimed.kind, label: claimed.label, stream: true });
  const page = attachPort({ base: w.tower.base, token: (await claimTicket(w.tower.base, w.tower.auth.mintTicket('page', { by: 'test' }).ticket)).token, kind: 'page', stream: false });
  const heard = { host: [], attach: [] };
  host.on('approval', (a) => heard.host.push(a));
  attach.on('approval', (a) => heard.attach.push(a));
  try {
    assert.deepEqual([host.can.tickets, attach.can.tickets, page.can.tickets], [true, false, true]);
    await host.act.presence();
    assert.ok(await until(() => w.tower.tower.clients() >= 2), 'both streams are open');
    const filed = await hookCall(w.tower.port, 'POST', '/hook/approval', { sessionId: w.f.id, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', timeoutSec: 60, grants: true });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.ok(await until(() => heard.host.length && heard.attach.length), JSON.stringify(heard));
    // The event carries what allow does for this request, as the hook filed it.
    for (const list of [heard.host, heard.attach]) assert.deepEqual(list, [{ id: filed.body.id, sessionId: w.f.id, grants: true }]);
  } finally {
    host.close(); attach.close(); page.close();
    await w.tower.stop();
  }
});

test('the assisting session through the door: can.brief from health, a preview, a run, its kept answer and its events; a refusal keeps its numbers', { timeout: 60_000 }, async (t) => {
  t.after(() => killAll());
  withEnv(t, { CENTAUR_CLAUDE: FAKE, FAKE_CLAUDE_MODE: 'ok' });
  // Off (the default policy): the health says so, and the door refuses a preview with its code.
  const off = await world();
  const offPorts = await ports(off);
  try {
    for (const port of [offPorts.host, offPorts.attach]) {
      assert.equal(port.can.brief, false, `${port.mode}: nothing is known before the health`);
      const h = await port.health();
      assert.equal(h.assist.enabled, false);
      assert.equal(port.can.brief, false, `${port.mode}: off`);
      const err = await refusal(port.assistPreview(off.f.id, { kind: 'brief', lang: 'ko' }));
      assert.deepEqual([err.status, err.code], [403, 'assist_off'], port.mode);
    }
  } finally {
    offPorts.host.close(); offPorts.attach.close();
    await off.tower.stop();
  }

  // On, one run an hour.
  const w = await world({ config: { assist: { enabled: true, maxRunsPerHour: 1 } } });
  const host = hostPort({ tower: w.tower, label: CONSOLE, stream: true });
  const { ticket } = w.tower.auth.mintTicket('terminal', { label: TERMINAL, by: 'test' });
  const claimed = await claimTicket(w.tower.base, ticket);
  const attach = attachPort({ base: w.tower.base, credential: claimed.credential, kind: claimed.kind, label: claimed.label, stream: true });
  const heard = { host: [], attach: [] };
  host.on('assist', (a) => heard.host.push(a));
  attach.on('assist', (a) => heard.attach.push(a));
  try {
    for (const port of [host, attach]) {
      await port.health();
      assert.equal(port.can.brief, true, `${port.mode}: on, and run on this machine`);
    }
    await host.act.presence();
    assert.ok(await until(() => w.tower.tower.clients() >= 2), 'both streams are open');
    // The preview is flat: what it says is what runs.
    const p = await host.assistPreview(w.f.id, { kind: 'brief', lang: 'ko' });
    assert.match(p.sha, /^[0-9a-f]{64}$/);
    assert.equal(p.kind, 'brief');
    assert.equal(typeof p.stdin, 'string');
    assert.equal(typeof p.chars, 'number');
    assert.equal(p.maxRunsPerHour, 1);
    const { runId } = await host.act.assist(w.f.id, p.sha);
    assert.equal(typeof runId, 'string');
    // The answer is kept; either port reads it.
    let kept = null;
    assert.ok(await until(() => { void attach.assistList(w.f.id).then((rows) => { kept = rows.find((r) => r.runId === runId && (r.text || r.error)) ?? kept; }); return kept; }, 20_000), 'the answer is kept');
    assert.equal(kept.error ?? null, null, JSON.stringify(kept));
    assert.equal(kept.by, CONSOLE, 'the run is the console\'s');
    assert.ok((await host.assistList(w.f.id)).some((r) => r.runId === runId));
    // Both streams heard it start and end.
    for (const [who, list] of Object.entries(heard)) {
      assert.ok(await until(() => list.some((a) => a.runId === runId && a.state === 'done')), `${who}: ${JSON.stringify(list)}`);
      assert.ok(list.some((a) => a.runId === runId && a.state === 'running' && a.sessionId === w.f.id), `${who}: running`);
    }
    // A preview is sent once; the hourly cap is spent, and the refusal keeps its number for the words (err.code.assist_rate).
    const again = await refusal(attach.act.assist(w.f.id, p.sha));
    assert.deepEqual([again.status, again.code], [409, 'preview_unknown']);
    const capped = await refusal(attach.assistPreview(w.f.id, { kind: 'brief', lang: 'ko' }));
    assert.deepEqual([capped.status, capped.code, capped.extra.limit], [429, 'assist_rate', 1]);
  } finally {
    host.close(); attach.close();
    await w.tower.stop();
  }
});

test('attach: cut off from its tower the port says why — unreachable while nobody answers, restarted once another tower runs — and the same tower answering again gives the act back', { timeout: 30_000 }, async () => {
  const w = await world();
  const door = await relay(w.tower.port);
  const { ticket } = w.tower.auth.mintTicket('terminal', { label: TERMINAL, by: 'test' });
  const claimed = await claimTicket(w.tower.base, ticket);
  let running = { pid: process.pid, port: w.tower.port };
  const attach = attachPort({ base: door.base, credential: claimed.credential, kind: claimed.kind, label: claimed.label, stream: false, tower: { pid: process.pid, port: w.tower.port }, find: () => running });
  const gone = [];
  attach.on('gone', (g) => gone.push(g.why));
  try {
    assert.ok((await attach.rows()).sessions.length);
    await door.close();
    const down = await refusal(attach.rows());
    assert.equal(down.why, 'unreachable');
    assert.deepEqual({ act: attach.can.act, why: attach.can.why }, { act: false, why: 'unreachable' });
    const act = await refusal(attach.act.seen(w.f.id));
    assert.deepEqual([act.code, act.why], ['unreachable', 'unreachable'], 'refused here while cut off');
    assert.equal(await attach.probe(), false, 'nobody answers yet');
    await door.open();
    assert.equal(await attach.probe(), true, 'the same tower answers with this credential');
    assert.deepEqual({ act: attach.can.act, why: attach.can.why }, { act: true, why: null });
    assert.equal((await attach.act.directive(w.f.id, { text: '다시 닿았어' })).by, TERMINAL);
    // Now another tower runs for the state directory: the credential is of no use there.
    await door.close();
    running = { pid: process.pid, port: w.tower.port + 1 };
    const other = await refusal(attach.rows());
    assert.equal(other.why, 'restarted');
    assert.deepEqual({ act: attach.can.act, why: attach.can.why }, { act: false, why: 'restarted' });
    assert.equal(await attach.probe(), false, 'a restarted tower is not asked again: it needs a new ticket');
    assert.deepEqual(gone, ['unreachable', 'restarted']);
  } finally {
    attach.close();
    await door.close().catch(() => {});
    await w.tower.stop();
  }
});

test('every request a cockpit makes goes to the tower itself, whatever proxy the machine names for Node: its ticket, its credential and what the person writes stay on this PC', async (t) => {
  // NODE_USE_ENV_PROXY turns Node's own global agent to HTTP_PROXY, at the start of the process: so a process of its own.
  const seen = { tower: [], proxy: [] };
  const listen = async (into, answer) => {
    const server = http.createServer((req, res) => { into.push(`${req.method} ${req.url}`); req.resume(); answer(res, req); });
    server.on('connect', (req, socket) => { into.push(`CONNECT ${req.url}`); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    t.after(() => { server.closeAllConnections(); server.close(); });
    return `http://127.0.0.1:${server.address().port}`;
  };
  // The act is answered once the stream has come too: the process ends with that answer.
  let streamed;
  const stream = new Promise((r) => { streamed = r; });
  const tower = await listen(seen.tower, async (res, req) => {
    if (req.url === '/api/stream') streamed(); else if (req.url.endsWith('/directives')) await stream;
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
  });
  const proxy = await listen(seen.proxy, (res) => { res.writeHead(502); res.end(); });
  const port = new URL('../../src/cli/cockpit/port.js', import.meta.url).href;
  const code = `import { attachPort, call } from ${JSON.stringify(port)};
    await call(${JSON.stringify(tower)}, 'POST', '/api/claim', { headers: { 'x-centaur-ticket': 'T' }, body: {} });
    const p = attachPort({ base: ${JSON.stringify(tower)}, credential: 'C', kind: 'terminal', label: 'x' });
    await p.act.directive('s-1', { text: '사람의 글' });
    p.close(); process.exit(0);`;
  const { NO_PROXY, no_proxy, ...env } = process.env;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, http_proxy: proxy }, stdio: ['ignore', 'inherit', 'inherit'] });
  t.after(() => child.kill());
  assert.equal(await new Promise((r) => { child.once('exit', r); }), 0);
  assert.deepEqual(seen.proxy, [], 'nothing of a cockpit reaches the proxy');
  assert.deepEqual(['POST /api/claim', 'GET /api/stream', 'POST /api/sessions/s-1/directives'].filter((x) => !seen.tower.includes(x)), []);
});
