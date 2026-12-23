// The autopilot's store: the account folders in the state directory, the desk that holds each account's level and
// declaration in memory (D112), and its journal (D113).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, T0 } from '../helpers.js';
import { State, DEFAULT_CONFIG, ACCOUNT_ID } from '../../src/store/state.js';
import { standing } from '../../src/core/pilot/status.js';
import { PilotDesk, PilotError, STATE_MAX_BYTES, openPilot } from '../../src/store/pilotdesk.js';
import { PilotJournal } from '../../src/store/pilotjournal.js';
import { PARTITION_ID, partitionId, declarationFacts } from '../../src/core/partition.js';
import { restartGauge, offGauge, selfLowering } from '../../src/core/pilot/gauge.js';
import { lineBody, textParam, sealLine } from '../../src/core/pilot/record.js';
import { sha256 } from '../../src/core/redact.js';

const P = '0a1b2c3d';

test('state: an account folder is <home>/pilot/<8 hex digits>, the owner\'s alone; any other name is refused', () => {
  const state = new State(tmpDir('centaur-home-'));
  assert.equal(state.pilotDir(P), path.join(state.home, 'pilot', P));
  for (const bad of ['0A1B2C3D', '0a1b2c3', '0a1b2c3d0', '../x', '', null, undefined]) assert.throws(() => state.pilotDir(bad), /invalid account id/, String(bad));
  assert.equal(state.readPilot(P, 'state'), null);
  assert.equal(fs.existsSync(path.join(state.home, 'pilot')), false, 'a read makes no folder');
  state.writePilot(P, 'state', { v: 1, name: '개인' });
  assert.deepEqual(state.readPilot(P, 'state'), { v: 1, name: '개인' });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(state.home, 'pilot')).mode & 0o777, 0o700);
    assert.equal(fs.statSync(state.pilotDir(P)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(state.pilotDir(P), 'state.json')).mode & 0o777, 0o600);
  }
});

test('state: an account folder holds state.json and points.json by name and nothing else — any other name is refused before anything is read or written', () => {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  for (const bad of ['../../escaped', '../escaped', 'journal', 'State', 'state.json', '', null, undefined]) {
    assert.throws(() => state.writePilot(P, bad, { v: 1 }), /invalid account file/, String(bad));
    assert.throws(() => state.readPilot(P, bad), /invalid account file/, String(bad));
  }
  assert.deepEqual(fs.readdirSync(home), [], 'nothing written, no folder made');
  state.writePilot(P, 'points', { v: 1, days: {} });
  assert.deepEqual(state.readPilot(P, 'points'), { v: 1, days: {} });
});

test('state: the account id state.js checks a folder by is the one partition.js makes — a hook loads state.js, so it keeps its own copy', () => {
  assert.deepEqual([ACCOUNT_ID.source, ACCOUNT_ID.flags], [PARTITION_ID.source, PARTITION_ID.flags]);
});

test('standing: the autopilot stands only where the policy says pilot.enabled true, and the default says false', () => {
  assert.equal(standing(DEFAULT_CONFIG), false);
  assert.equal(standing({ ...DEFAULT_CONFIG, pilot: { enabled: true } }), true);
  for (const odd of [null, undefined, {}, { pilot: null }, { pilot: { enabled: 'yes' } }, { pilot: { enabled: 1 } }]) assert.equal(standing(odd), false, JSON.stringify(odd));
});

// ── the desk ───────────────────────────────────────────────────────────────────────────────────

const WIN = process.platform === 'win32';
const ON = () => ({ ...DEFAULT_CONFIG, pilot: { enabled: true } });
const OFF = () => DEFAULT_CONFIG;
const refused = (code) => (err) => err instanceof PilotError && err.code === code;
const desk = (o = {}) => { const state = o.state ?? new State(tmpDir('centaur-home-')); const root = o.root ?? tmpDir('centaur-claude-'); return { state, root, id: partitionId(root, { win: WIN }), make: (more = {}) => new PilotDesk({ state, roots: [root], clock: () => T0, policy: ON, ...more }) }; };
const DISK = (root) => ({ v: 1, root, name: '개인', declared: 'personal', gauge: { level: 3, lower: {}, sessions: {}, rest: null, by: 'human', at: 1, why: 'set' }, rev: 9, later: { field: '뒤 조각의 필드' } });
/** A person's line on an approval, as the routes write one. */
const approvalLine = (partition, action) => lineBody({ kind: 'human', partition, actor: { kind: 'human', label: 'page', runtime: null }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a' },
  situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'irreversible' } }, choice: { action, params: {} }, impact: { reversible: false, sessions: ['s1'], spend: null } });
/** Two lines in an account's journal, the second changed afterwards in the file: the chain breaks at line 2. */
function breakJournal(state, id) {
  const j = new PilotJournal({ state, partition: id, clock: () => T0 });
  j.append(approvalLine(id, 'deny')); j.append(approvalLine(id, 'allow'));
  const file = path.join(state.pilotDir(id), 'journal.jsonl');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"action":"allow"', '"action":"deny"'));
}

test('pilotdesk: what state.json says of a level is not believed — a new desk has every account at AP 0 by the tower, and shows the declaration it read as from disk, not in effect (D6)', () => {
  const { state, root, id, make } = desk();
  state.writePilot(id, 'state', DISK(root));
  const d = make();
  assert.deepEqual(d.gauge(id), restartGauge(T0));
  assert.deepEqual(d.partitions(), [{ id, root, name: '개인', kind: 'work', declared: 'personal', confirmed: false, fromDisk: true, rev: 1, diskCheck: null }]);
});

test('pilotdesk: nothing is written before takeOwnership, nothing read-only, nothing with pilot.enabled off; once it owns the directory, state.json is written and keeps the fields it does not know', () => {
  const { state, root, id, make } = desk();
  state.writePilot(id, 'state', DISK(root));
  make().off();
  const ro = make({ readOnly: true }); ro.takeOwnership(); ro.off();
  const off = make({ policy: OFF }); off.takeOwnership(); off.off();
  assert.deepEqual(state.readPilot(id, 'state'), DISK(root), 'untouched');
  const fresh = desk(); const f = fresh.make({ policy: OFF }); f.takeOwnership(); f.off();
  assert.equal(fs.existsSync(path.join(fresh.state.home, 'pilot')), false, 'off: no new file');
  const d = make(); d.takeOwnership();
  const written = state.readPilot(id, 'state');
  assert.deepEqual([written.gauge.level, written.gauge.why, written.later, written.name, written.declared], [0, 'restart', { field: '뒤 조각의 필드' }, '개인', 'personal']);
});

test('pilotdesk: off puts every account at AP 0 by a person, at once, with no confirmation, and says which', () => {
  const state = new State(tmpDir('centaur-home-'));
  const roots = [tmpDir('centaur-claude-'), tmpDir('centaur-claude-')];
  const d = new PilotDesk({ state, roots, clock: () => T0, policy: ON });
  const ids = roots.map((r) => partitionId(r, { win: WIN }));
  assert.deepEqual(d.off(), ids);
  for (const id of ids) assert.deepEqual(d.gauge(id), offGauge(T0));
  assert.deepEqual(d.partitions().map((p) => p.rev), [2, 2]);
});

test('pilotdesk: raising is refused past this version\'s open level and AP 4 always; a stale revision, a gauge that is not one, an account it does not have are refused; the same level goes', () => {
  const { id, make } = desk();
  const d = make();
  assert.throws(() => d.setGauge('ffffffff', restartGauge(T0), { rev: 1 }), refused('unknown_partition'));
  assert.throws(() => d.setGauge(id, restartGauge(T0), { rev: 7 }), refused('stale'));
  assert.throws(() => d.setGauge(id, { level: 'x' }, { rev: 1 }), refused('bad_gauge'));
  assert.throws(() => d.setGauge(id, { ...restartGauge(T0), level: 1 }, { rev: 1 }), refused('level_locked'));
  assert.throws(() => d.setGauge(id, { ...restartGauge(T0), level: 4 }, { rev: 1 }), refused('level_locked'));
  const same = d.setGauge(id, { ...restartGauge(T0), why: 'set' }, { rev: 1 });
  assert.deepEqual([same.level, same.by, same.why, d.partitions()[0].rev], [0, 'human', 'set', 2]);
});

test('pilotdesk: an account nobody declared is work; one declared now is what it says; one read from disk is work until confirmed', () => {
  const { id, make } = desk();
  const d = make();
  assert.deepEqual([d.partitions()[0].kind, d.partitions()[0].declared], ['work', null]);
  assert.throws(() => d.declare(id, { kind: 'home', rev: 1 }), refused('bad_partition_kind'));
  assert.throws(() => d.declare(id, { name: 'x'.repeat(41), kind: 'work', rev: 1 }), refused('bad_partition_name'));
  assert.throws(() => d.declare(id, { name: 'a\u202eb', kind: 'work', rev: 1 }), refused('bad_partition_name'));
  assert.throws(() => d.declare(id, { kind: 'work', rev: 3 }), refused('stale'));
  assert.throws(() => d.confirm(id, { rev: 1 }), refused('nothing_to_confirm'));
  const p = d.declare(id, { name: ' 개인 ', kind: 'personal', rev: 1 });
  assert.deepEqual([p.name, p.kind, p.confirmed, p.fromDisk, p.rev], ['개인', 'personal', true, false, 2]);
  const disk = desk();
  disk.state.writePilot(disk.id, 'state', DISK(disk.root));
  const e = disk.make();
  const c = e.confirm(disk.id, { rev: 1 });
  assert.deepEqual([c.kind, c.confirmed, c.fromDisk], ['personal', true, false]);
  assert.throws(() => e.confirm(disk.id, { rev: 2 }), refused('nothing_to_confirm'));
});

test('pilotdesk: a session\'s account is its root\'s; a root it was not given is in none; two roots whose ids meet are no account', () => {
  const { root, id, make } = desk();
  const d = make();
  assert.deepEqual([d.partitionFor(root), d.partitionFor(tmpDir('centaur-claude-')), d.partitionFor(null)], [id, null, null]);
  const a = tmpDir('centaur-claude-'); const b = tmpDir('centaur-claude-');
  const meet = new PilotDesk({ state: new State(tmpDir('centaur-home-')), roots: [a, b], clock: () => T0, policy: ON, hash: () => 'e'.repeat(64) });
  assert.deepEqual([meet.partitions(), meet.collisions()], [[], [[a, b]]]);
});

test('pilotdesk: a root\'s account is worked out once — asked again, the root is not hashed again and the answer is the same; a root in no account is remembered as none', () => {
  const { state, root, id } = desk();
  let hashed = 0;
  const d = new PilotDesk({ state, roots: [root], clock: () => T0, policy: ON, hash: (text) => { hashed += 1; return sha256(text); } });
  let before = hashed;
  assert.deepEqual([d.partitionFor(root), d.partitionFor(root), d.partitionFor(root)], [id, id, id]);
  assert.equal(hashed - before, 1, 'one hash for the root, however often it is asked');
  const other = tmpDir('centaur-claude-');
  before = hashed;
  assert.deepEqual([d.partitionFor(other), d.partitionFor(other)], [null, null]);
  assert.equal(hashed - before, 1, 'a root in no account is hashed once and remembered as none');
});

test('pilotdesk: stands says whether the autopilot stands by the policy in force now, read each time; a policy that cannot be read stands for nothing', () => {
  const { make } = desk();
  let policy = OFF;
  const d = make({ policy: () => policy() });
  assert.equal(d.stands(), false);
  policy = ON;
  assert.equal(d.stands(), true);
  assert.equal(make({ policy: () => { throw new Error('unreadable'); } }).stands(), false);
  // Handed the policy its caller read, it goes by that one and reads none.
  const unread = make({ policy: () => { throw new Error('not to be read'); } });
  assert.deepEqual([unread.stands(ON()), unread.stands(OFF()), unread.stands(null)], [true, false, false]);
});

test('openPilot: a journal whose chain broke puts its account at AP 0 by the tower, why chain, and says the line; status carries it', () => {
  const { state, root, id } = desk();
  breakJournal(state, id);
  const { desk: d, journals, broken } = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
  assert.deepEqual(broken, [{ partition: id, line: 2, why: 'hash' }]);
  const g = d.gauge(id);
  assert.deepEqual([g.level, g.by, g.why], [0, 'tower', 'chain']);
  const part = d.status({ journals, now: T0 }).parts[0];
  assert.deepEqual([part.brokenAt, part.brokenWhy, journals.size], [2, 'hash', 1]);
});

test('pilotdesk: what no person could have declared is not read from disk — a kind outside personal and work, a name declare refuses — so nothing of it can be confirmed (D6)', () => {
  const seen = (over) => { const { state, root, id, make } = desk(); state.writePilot(id, 'state', { ...DISK(root), ...over }); const d = make(); return { d, id, p: d.partitions()[0] }; };
  const robot = seen({ declared: 'robot' });
  assert.deepEqual([robot.p.name, robot.p.declared, robot.p.kind], ['개인', null, 'work']);
  assert.throws(() => robot.d.confirm(robot.id, { rev: 1 }), refused('nothing_to_confirm'));
  for (const name of ['x'.repeat(41), 'a\u202eb']) assert.equal(seen({ name }).p.name, null, JSON.stringify(name));
  assert.equal(seen({ name: 'a\u202eb' }).p.declared, 'personal', 'a name refused leaves the kind as it was read');
});

test('openPilot: a declaration read from disk is set beside the last confirmed record in the journal — its kind and name the same, changed, or not recorded; a broken chain is not believed', () => {
  const declared = (action, kind, name, partition = P) => lineBody({ kind: 'human', partition, actor: { kind: 'human', label: 'page', runtime: null }, trigger: { kind: 'partition', sessionId: null, ref: partition },
    situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'scope' } }, choice: { action, params: { name: name == null ? null : textParam(name), kind } }, impact: { reversible: true, sessions: [], spend: null } });
  const numbered = (bodies) => bodies.map((b, i) => ({ ...b, seq: i + 1 }));
  assert.equal(declarationFacts({ disk: null, lines: [] }), null);
  assert.equal(declarationFacts({ disk: { name: '개인', declared: null }, lines: [] }), null, 'nothing declared, nothing to confirm');
  assert.deepEqual(declarationFacts({ disk: { name: '개인', declared: 'personal' }, lines: [] }), { kind: 'unrecorded', name: 'unrecorded' });
  const record = numbered([declared('declare', 'work', '회사'), declared('confirm_partition', 'personal', '개인')]);
  assert.deepEqual(declarationFacts({ disk: { name: '개인', declared: 'personal' }, lines: record }), { kind: 'same', name: 'same' });
  assert.deepEqual(declarationFacts({ disk: { name: '개인 2', declared: 'personal' }, lines: record.slice(0, 1) }), { kind: 'changed', name: 'changed' }, 'planted while no tower ran');
  assert.deepEqual(declarationFacts({ disk: { name: '개인', declared: 'personal' }, lines: record, broken: true }), { kind: 'unrecorded', name: 'unrecorded' });
  const { state, root, id } = desk();
  new PilotJournal({ state, partition: id, clock: () => T0 }).append(declared('declare', 'work', '개인', id));
  state.writePilot(id, 'state', DISK(root));
  const { desk: d } = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
  assert.deepEqual(d.partitions()[0].diskCheck, { kind: 'changed', name: 'same' }, 'disk says personal, the last record says work');
  d.confirm(id, { rev: 1 });
  assert.equal(d.partitions()[0].diskCheck, null, 'confirmed: nothing from disk is left to set beside the record');
});

test('openPilot: the last record of a declaration is found in a file moved aside too, newest first — after the start, by checkMoved, which says which accounts it changed; until then the current file alone is looked at', async (t) => {
  const declared = (action, kind, name, partition) => lineBody({ kind: 'human', partition, actor: { kind: 'human', label: 'page', runtime: null }, trigger: { kind: 'partition', sessionId: null, ref: partition },
    situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'scope' } }, choice: { action, params: { name: name == null ? null : textParam(name), kind } }, impact: { reversible: true, sessions: [], spend: null } });
  const { state, root, id } = desk();
  const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 });
  j.append(declared('declare', 'work', '회사', id));
  j.append(declared('confirm_partition', 'personal', '개인', id));
  for (let i = 0; i < 8; i += 1) j.append(approvalLine(id, 'deny'));
  const dir = state.pilotDir(id);
  assert.ok(fs.readdirSync(dir).some((n) => /^journal-\d+\.jsonl$/.test(n)), fs.readdirSync(dir).join(' '));
  assert.ok(!fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').includes('confirm_partition'), 'the record is no longer in the current file');
  state.writePilot(id, 'state', DISK(root));
  const opened = [];
  const realOpen = fs.openSync;
  const opens = t.mock.method(fs, 'openSync', (...a) => { opened.push(path.basename(String(a[0]))); return realOpen(...a); });
  const o = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
  opens.mock.restore();
  assert.equal(opened.filter((n) => /^journal-\d+\.jsonl$/.test(n)).length, 1, `at the start, only the newest file's end: ${opened.join(' ')}`);
  assert.deepEqual([o.broken, o.desk.partitions()[0].diskCheck], [[], { kind: 'unrecorded', name: 'unrecorded' }], 'until the files moved aside are read, the current file alone');
  assert.deepEqual(await o.checkMoved(), [id], 'the accounts whose check against the record it changed');
  assert.deepEqual(o.desk.partitions()[0].diskCheck, { kind: 'same', name: 'same' });
  state.writePilot(id, 'state', { ...DISK(root), declared: 'work' });
  const again = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
  await again.checkMoved();
  assert.deepEqual(again.desk.partitions()[0].diskCheck, { kind: 'changed', name: 'same' }, 'the newest record, not the older one');
});

/** A declaration line as the routes write a person's, `actor` another's in its place. */
const declarationLine = (action, kind, name, partition, actor = { kind: 'human', label: 'page', runtime: null }) => lineBody({ kind: 'human', partition, actor,
  trigger: { kind: 'partition', sessionId: null, ref: partition }, situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'scope' } },
  choice: { action, params: { name: name == null ? null : textParam(name), kind } }, impact: { reversible: true, sessions: [], spend: null } });

test('openPilot: a declaration line appended between the opening and checkMoved — a session\'s, or one forged in a person\'s name — is no record: the read that finds the file changed breaks the chain first, so the declaration from disk stays unrecorded', async () => {
  for (const actor of [{ kind: 'session', label: 'x', runtime: null }, { kind: 'human', label: 'page', runtime: null }]) {
    const { state, root, id } = desk();
    state.writePilot(id, 'state', DISK(root));
    const o = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
    o.desk.takeOwnership();
    assert.deepEqual(o.desk.partitions()[0].diskCheck, { kind: 'unrecorded', name: 'unrecorded' });
    const forged = { v: 1, seq: 9, at: T0, prev: 'nope', h: 'nope', partition: id, actor, kind: 'human', choice: { action: 'declare', params: { name: textParam('개인'), kind: 'personal' } } };
    fs.appendFileSync(path.join(state.pilotDir(id), 'journal.jsonl'), `${JSON.stringify(forged)}\n`);
    await o.checkMoved();
    assert.deepEqual(o.desk.partitions()[0].diskCheck, { kind: 'unrecorded', name: 'unrecorded' }, actor.kind);
    assert.notEqual(o.journals.get(id).brokenAt(), null);
  }
});

test('openPilot: a declaration line the journal chains but whose actor is no person — a session, the pilot, the tower — is no record of a declaration; a person\'s line is', () => {
  for (const kind of ['session', 'pilot', 'tower', 'human']) {
    const { state, root, id } = desk();
    new PilotJournal({ state, partition: id, clock: () => T0 }).append(declarationLine('declare', 'personal', '개인', id, { kind, label: null, runtime: null }));
    state.writePilot(id, 'state', DISK(root));
    const { desk: d } = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
    assert.deepEqual(d.partitions()[0].diskCheck, kind === 'human' ? { kind: 'same', name: 'same' } : { kind: 'unrecorded', name: 'unrecorded' }, kind);
  }
});

test('openPilot: a break found once the tower runs — its journal changed outside it — sets the declaration\'s check again, unrecorded, before onBroken is told', async () => {
  const { state, root, id } = desk();
  const last = new PilotJournal({ state, partition: id, clock: () => T0 }).append(declarationLine('confirm_partition', 'personal', '개인', id));
  state.writePilot(id, 'state', DISK(root));
  const heard = [];
  const o = openPilot({ state, roots: [root], clock: () => T0, policy: ON, onBroken: (b) => heard.push([b.why, o.desk.partitions()[0].diskCheck]) });
  o.desk.takeOwnership();
  await o.checkMoved();
  assert.deepEqual(o.desk.partitions()[0].diskCheck, { kind: 'same', name: 'same' });
  const j = o.journals.get(id);
  fs.appendFileSync(j.file, `${JSON.stringify(sealLine(approvalLine(id, 'allow'), { seq: last.seq + 1, prev: last.h, at: T0, hash: sha256 }))}\n`);
  assert.equal(j.look(), false);
  assert.deepEqual(heard, [['outside', { kind: 'unrecorded', name: 'unrecorded' }]]);
  assert.deepEqual(o.desk.partitions()[0].diskCheck, { kind: 'unrecorded', name: 'unrecorded' });
});

test('openPilot: an account that moves a file aside while another account\'s files moved aside are still being checked is no break — each walks only the files that were there at its start', async () => {
  const two = [desk(), desk()];
  const state = two[0].state;
  const roots = two.map((d) => d.root);
  const ids = roots.map((root) => partitionId(root, { win: WIN }));
  for (const id of ids) {
    const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 });
    for (let i = 0; i < 9; i += 1) j.append(approvalLine(id, 'deny'));
  }
  const told = [];
  const o = openPilot({ state, roots, clock: () => T0, policy: ON, onBroken: (b) => told.push(b) });
  o.desk.takeOwnership();
  const checking = o.checkMoved();
  const second = o.journals.get(ids[1]);
  second.maxBytes = 1500;                       // as small as the journal it opened was written with
  const dir = state.pilotDir(ids[1]);
  const count = () => fs.readdirSync(dir).filter((n) => /^journal-\d+\.jsonl$/.test(n)).length;
  const before = count();
  for (let i = 0; i < 40 && count() === before; i += 1) second.append(approvalLine(ids[1], 'deny'));
  assert.equal(count(), before + 1, 'the second account moved a file aside while the first was checked');
  await checking;
  assert.deepEqual([told, o.journals.get(ids[0]).brokenAt(), second.brokenAt()], [[], null, null]);
});

test('declarationFacts: of the record\'s names, none and none are the same, one and none are not; the newest record by seq is the one set beside the disk, whatever order the lines come in', () => {
  const rec = (seq, action, params) => ({ seq, kind: 'human', choice: { action, params } });
  assert.deepEqual(declarationFacts({ disk: { name: null, declared: 'work' }, lines: [rec(1, 'declare', { name: null, kind: 'work' })] }), { kind: 'same', name: 'same' });
  assert.deepEqual(declarationFacts({ disk: { name: null, declared: 'work' }, lines: [rec(1, 'declare', { name: textParam('회사'), kind: 'work' })] }), { kind: 'same', name: 'changed' });
  assert.deepEqual(declarationFacts({ disk: { name: '회사', declared: 'work' }, lines: [rec(1, 'declare', { name: null, kind: 'work' })] }), { kind: 'same', name: 'changed' });
  const lines = [rec(3, 'confirm_partition', { name: textParam('개인'), kind: 'personal' }), rec(1, 'declare', { name: textParam('회사'), kind: 'work' }), rec(4, 'deny', {}), { ...rec(5, 'declare', { kind: 'work' }), kind: 'gauge' }];
  assert.deepEqual(declarationFacts({ disk: { name: '개인', declared: 'personal' }, lines }), { kind: 'same', name: 'same' });
});

// ── what earlier reviews bound the desk to ─────────────────────────────────────────────────────

test('pilotdesk: what a person changes moves the account\'s revision by one — a level, a declaration, a confirmation, off; what the tower sets beside them does not — a lowering, the check against the journal', () => {
  const { state, root, id, make } = desk();
  state.writePilot(id, 'state', DISK(root));
  const d = make();
  const rev = () => d.partitions()[0].rev;
  d.applyLowering(id, selfLowering({ chainBroken: true }));
  d.setDiskCheck(id, { kind: 'same', name: 'same' });
  assert.equal(rev(), 1);
  d.confirm(id, { rev: 1 });
  assert.equal(rev(), 2);
  d.setGauge(id, { ...restartGauge(T0), why: 'set' }, { rev: 2 });
  assert.equal(rev(), 3);
  d.declare(id, { kind: 'work', rev: 3 });
  assert.equal(rev(), 4);
  d.off();
  assert.equal(rev(), 5);
});

test('pilotdesk: what it hands out is a copy — a screen that changes an account, a gauge or a pair it was given changes nothing in the desk', () => {
  const { state, root, id, make } = desk();
  state.writePilot(id, 'state', DISK(root));
  const d = make();
  d.setDiskCheck(id, { kind: 'changed', name: 'same' });
  const before = d.partitions();
  const [p] = d.partitions();
  Object.assign(p, { kind: 'personal', confirmed: true, rev: 9 });
  p.diskCheck.kind = 'same';
  const g = d.gauge(id);
  Object.assign(g, { level: 3 });
  g.lower.steer = 1;
  g.sessions.s1 = 1;
  d.status({ now: T0 }).parts[0].declared = 'work';
  assert.deepEqual(d.partitions(), before);
  assert.deepEqual(d.gauge(id), restartGauge(T0));
  const a = tmpDir('centaur-claude-'); const b = tmpDir('centaur-claude-');
  const meet = new PilotDesk({ state, roots: [a, b], clock: () => T0, policy: ON, hash: () => 'e'.repeat(64) });
  meet.collisions()[0][1] = 'elsewhere';
  assert.deepEqual(meet.collisions(), [[a, b]]);
});

test('pilotdesk: the policy is read at every write and every status, not once — off, nothing is written even after takeOwnership; turned on, the next change is written; off again, nothing more', () => {
  const { state, id, make } = desk();
  let on = false;
  const d = make({ policy: () => ({ ...DEFAULT_CONFIG, pilot: { enabled: on } }) });
  d.takeOwnership();
  assert.equal(fs.existsSync(path.join(state.home, 'pilot')), false, 'off at takeOwnership: no folder');
  on = true;
  d.setGauge(id, { ...restartGauge(T0), why: 'set' }, { rev: 1 });
  assert.deepEqual([state.readPilot(id, 'state').rev, d.status({ now: T0 }).enabled], [2, true]);
  on = false;
  d.declare(id, { kind: 'personal', rev: 2 });
  const disk = state.readPilot(id, 'state');
  assert.deepEqual([disk.rev, disk.declared, d.partitions()[0].rev, d.status({ now: T0 }).enabled], [2, null, 3, false]);
});

test('pilotdesk: a lowering that changes nothing writes nothing — no row, or the same row again — and one that changes the gauge is written', () => {
  const { state, id, make } = desk();
  const d = make();
  d.takeOwnership();
  const file = path.join(state.pilotDir(id), 'state.json');
  fs.rmSync(file);
  assert.deepEqual(d.applyLowering(id, []), restartGauge(T0));
  assert.equal(fs.existsSync(file), false, 'no row: nothing written');
  const chain = selfLowering({ chainBroken: true });
  d.applyLowering(id, chain);
  assert.deepEqual([state.readPilot(id, 'state').gauge.why, state.readPilot(id, 'state').rev], ['chain', 1]);
  fs.rmSync(file);
  d.applyLowering(id, chain);
  d.applyLowering(id, [{ scope: 'session', key: 's1', level: 0, why: 'unsafe' }]);
  assert.equal(fs.existsSync(file), false, 'the same row again, or a row of a scope this version does not lower: nothing written');
});

test('pilotdesk: AP 4 is refused by itself, not only as a raise — a gauge already at AP 4 asking to stay there, or to hold a kind below it, is refused', () => {
  const { id, make } = desk();
  const d = make();
  const at4 = { level: 4, lower: {}, sessions: {}, rest: null, by: 'human', at: T0, why: 'set' };
  d.parts.get(id).gauge = { ...at4 };
  assert.throws(() => d.setGauge(id, { ...at4 }, { rev: 1 }), refused('level_locked'));
  assert.throws(() => d.setGauge(id, { ...at4, lower: { steer: 1 } }, { rev: 1 }), refused('level_locked'));
  const down = d.setGauge(id, { ...at4, level: 0 }, { rev: 1 });
  assert.deepEqual([down.level, d.partitions()[0].rev], [0, 2], 'going down from it goes');
});

test('pilotdesk: a level written in the policy is read by nobody — every account starts at AP 0 whatever pilot.level says', () => {
  const { id, make } = desk();
  const d = make({ policy: () => ({ ...DEFAULT_CONFIG, pilot: { enabled: true, level: 3, runtime: 'b' } }) });
  assert.deepEqual(d.gauge(id), restartGauge(T0));
  assert.deepEqual(d.status({ now: T0 }).levels, [0]);
});

test('pilotdesk: an account\'s id is the one partition.js gives — hashed over UTF-16 code units, and folded to lower case only on Windows', () => {
  const parent = path.join(tmpDir('centaur-claude-'), '클로드');
  const state = new State(tmpDir('centaur-home-'));
  const d = new PilotDesk({ state, roots: [path.join(parent, 'Claude')], clock: () => T0, policy: ON });
  assert.deepEqual(d.partitions().map((p) => p.id), [partitionId(path.join(parent, 'Claude'), { win: WIN, hash: sha256 })]);
  const two = new PilotDesk({ state, roots: [path.join(parent, 'Claude'), path.join(parent, 'claude')], clock: () => T0, policy: ON });
  assert.equal(two.partitions().length, WIN ? 1 : 2, 'two folders that differ only in case are one account on Windows, two elsewhere');
});

test('pilotdesk: a folder given as a relative path or through .. is the folder it names; one that is no folder even so is dropped and said, not left out unsaid', () => {
  const state = new State(tmpDir('centaur-home-'));
  const base = tmpDir('centaur-claude-');
  const rel = path.relative(process.cwd(), path.join(base, 'a'));
  const through = [base, 'b', '..', 'c'].join(path.sep);
  const long = path.join(base, 'x'.repeat(1100));
  const d = new PilotDesk({ state, roots: [rel, through, long], clock: () => T0, policy: ON });
  assert.deepEqual(d.partitions().map((p) => p.root), [path.join(base, 'a'), path.join(base, 'c')]);
  assert.deepEqual(d.partitionFor(path.join(base, 'c')), partitionId(path.join(base, 'c'), { win: WIN }));
  assert.deepEqual(d.dropped(), [long]);
  assert.deepEqual(desk().make().dropped(), []);
});

test('pilotdesk: an account\'s name, and a project\'s name read from disk, refuse the characters a label drops in auth.js — the store and the core do not load the server, so each keeps its own copy of the set', () => {
  const set = (file) => {
    const m = /const UNSAFE = \/(\[[^\]]+\])\/g?;/.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
    assert.ok(m, file);
    return m[1];
  };
  assert.equal(set('../../src/store/pilotdesk.js'), set('../../src/server/auth.js'));
  assert.equal(set('../../src/core/pilot/direction.js'), set('../../src/server/auth.js'));
});

test('openPilot: one journal per account, built here and handed out, that the tower writes through; one broken before its first line (0) is broken too', () => {
  const { state, root, id } = desk();
  const first = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
  assert.deepEqual([[...first.journals.keys()], first.broken], [[id], []]);
  assert.ok(first.journals.get(id) instanceof PilotJournal);
  first.journals.get(id).append(approvalLine(id, 'deny'));
  assert.deepEqual(openPilot({ state, roots: [root], clock: () => T0, policy: ON }).broken, [], 'the line written through it chains');
  assert.equal(openPilot({ state, roots: [root], clock: () => T0, policy: ON, readOnly: true }).journals.get(id).readOnly, true);
  const lost = desk();
  fs.mkdirSync(lost.state.pilotDir(lost.id), { recursive: true });
  fs.writeFileSync(path.join(lost.state.pilotDir(lost.id), 'journal-1.jsonl'), 'not a line\n');
  const { desk: d, journals, broken } = openPilot({ state: lost.state, roots: [lost.root], clock: () => T0, policy: ON });
  assert.deepEqual(broken, [{ partition: lost.id, line: 1, why: 'parse', file: 'journal-1.jsonl' }], 'a file moved aside is read too, and named');
  assert.deepEqual([d.gauge(lost.id).why, d.status({ journals, now: T0 }).parts[0].brokenAt, d.status({ journals, now: T0 }).parts[0].brokenWhy], ['chain', 1, 'parse']);
  const unread = desk();
  fs.mkdirSync(path.join(unread.state.pilotDir(unread.id), 'journal.jsonl'), { recursive: true });
  const opened = openPilot({ state: unread.state, roots: [unread.root], clock: () => T0, policy: ON });
  assert.deepEqual(opened.broken, [{ partition: unread.id, line: 0, why: 'unreadable', cause: 'file' }], 'a journal that cannot be read is broken, and says why: its current file');
  const part = opened.desk.status({ journals: opened.journals, now: T0 }).parts[0];
  assert.deepEqual([opened.desk.gauge(unread.id).why, part.brokenWhy, part.brokenCause], ['chain', 'unreadable', 'file']);
  assert.deepEqual([d.status({ journals, now: T0 }).parts[0].brokenCause], [null], 'no cause for a break that is no unreadable journal');
  const unlisted = desk();
  fs.mkdirSync(path.dirname(unlisted.state.pilotDir(unlisted.id)), { recursive: true });
  fs.writeFileSync(unlisted.state.pilotDir(unlisted.id), 'no folder');
  assert.deepEqual(openPilot({ state: unlisted.state, roots: [unlisted.root], clock: () => T0, policy: ON }).broken, [{ partition: unlisted.id, line: 0, why: 'unreadable', cause: 'folder' }], 'its folder');
});

test('openPilot: a journal changed from outside while the tower runs puts its account at AP 0 by the tower, why chain, and tells onBroken the account, the line and why outside; status carries it', () => {
  const { state, root, id } = desk();
  const told = [];
  const { desk: d, journals } = openPilot({ state, roots: [root], clock: () => T0, policy: ON, onBroken: (b) => told.push(b) });
  d.takeOwnership();
  const j = journals.get(id);
  const last = j.append(approvalLine(id, 'deny'));
  fs.appendFileSync(path.join(state.pilotDir(id), 'journal.jsonl'), `${JSON.stringify(sealLine(approvalLine(id, 'allow'), { seq: 2, prev: last.h, at: T0, hash: sha256 }))}\n`);
  assert.equal(j.look(), false);
  assert.deepEqual(told, [{ partition: id, line: 2, why: 'outside' }]);
  const g = d.gauge(id);
  assert.deepEqual([g.level, g.by, g.why], [0, 'tower', 'chain']);
  const part = d.status({ journals, now: T0 }).parts[0];
  assert.deepEqual([part.brokenAt, part.brokenWhy], [2, 'outside']);
});

test('openPilot: opening reads no file moved aside but the end of the newest — the rest are checked by checkMoved, after, and a break found there lowers the account and is told with its file', async (t) => {
  const { state, root, id } = desk();
  const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 });
  for (let i = 0; i < 10; i += 1) j.append(approvalLine(id, i === 2 ? 'allow' : 'deny'));
  const dir = state.pilotDir(id);
  const f = path.join(dir, 'journal-3.jsonl');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"allow"', '"action":"deny"'));
  const newest = fs.readdirSync(dir).filter((n) => /^journal-\d+\.jsonl$/.test(n)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])).at(-1);
  const opened = new Map();
  const realOpen = fs.openSync;
  const opens = t.mock.method(fs, 'openSync', (...a) => { const fd = realOpen(...a); opened.set(fd, path.basename(String(a[0]))); return fd; });
  const told = [];
  const o = openPilot({ state, roots: [root], clock: () => T0, policy: ON, onBroken: (b) => told.push(b) });
  const touched = opens.mock.calls.map((c) => path.basename(String(c.arguments[0]))).filter((n) => /^journal-\d+\.jsonl$/.test(n));
  opens.mock.restore();
  assert.deepEqual([o.broken, touched], [[], [newest]], 'at opening: the newest file\'s end, and nothing else of them');
  assert.equal(o.desk.gauge(id).why, 'restart');
  await o.checkMoved();
  assert.deepEqual(told, [{ partition: id, line: 3, why: 'hash', file: 'journal-3.jsonl' }]);
  assert.deepEqual([o.desk.gauge(id).level, o.desk.gauge(id).why], [0, 'chain']);
  const part = o.desk.status({ journals: o.journals, now: T0 }).parts[0];
  assert.deepEqual([part.brokenAt, part.brokenWhy, part.brokenFile], [3, 'hash', 'journal-3.jsonl']);
});

test('openPilot: with the policy off at the start, the first check once it is on takes the files moved aside then — a move aside after it is the tower\'s own, and a break in a file that was there is found by checkMoved', async () => {
  for (const tampered of [false, true]) {
    const { state, root, id } = desk();
    const w = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 });
    for (let i = 0; i < 10; i += 1) w.append(approvalLine(id, i === 2 ? 'allow' : 'deny'));
    const dir = state.pilotDir(id);
    const f = path.join(dir, 'journal-3.jsonl');
    if (tampered) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"allow"', '"action":"deny"'));
    const moved = () => fs.readdirSync(dir).filter((n) => /^journal-\d+\.jsonl$/.test(n)).length;
    let on = false;
    const told = [];
    const o = openPilot({ state, roots: [root], clock: () => T0, policy: () => (on ? ON() : OFF()), onBroken: (b) => told.push(b) });
    o.desk.takeOwnership();
    assert.deepEqual([o.broken, o.journals.get(id).checked], [[], null], 'off: nothing read');
    on = true;
    const journal = o.journals.get(id);
    journal.maxBytes = 1500;                       // as small as the journal it opened was written with
    const before = moved();
    // A person's line before any beat: the journal is checked first (its files moved aside taken then), then moved aside.
    for (let i = 0; i < 40 && moved() === before; i += 1) journal.append(approvalLine(id, 'deny'));
    assert.equal(moved(), before + 1, 'it moved a file aside before the files moved aside were checked');
    await o.checkMoved();
    if (!tampered) assert.deepEqual([told, journal.brokenAt()], [[], null], 'the tower\'s own move aside is no break');
    else {
      assert.deepEqual(told, [{ partition: id, line: 3, why: 'hash', file: 'journal-3.jsonl' }], 'the file that was there');
      assert.deepEqual([o.desk.gauge(id).level, o.desk.gauge(id).why], [0, 'chain']);
    }
  }
});

test('openPilot: reading makes no pilot folder — the desk, its status and the journals read, and only a write makes one', () => {
  const { state, root } = desk();
  const { desk: d, journals } = openPilot({ state, roots: [root], clock: () => T0, policy: ON });
  d.partitions();
  d.status({ journals, now: T0 });
  for (const j of journals.values()) { j.head(); j.page(); j.recent(); }
  assert.equal(fs.existsSync(path.join(state.home, 'pilot')), false);
});

/** The names of the journal files opened while `run` runs. */
function journalsOpened(t, run) {
  const realOpen = fs.openSync;
  const opens = t.mock.method(fs, 'openSync', (...a) => realOpen(...a));
  try { run(); } finally { opens.mock.restore(); }
  return opens.mock.calls.map((c) => path.basename(String(c.arguments[0]))).filter((n) => /^journal(-\d+)?\.jsonl$/.test(n));
}

test('openPilot: with pilot.enabled off it reads no journal — no file of one is opened, nothing is lowered or set beside the disk; turned on, verify checks them then: a broken account goes to AP 0, its declaration is set beside the journal, and onBroken hears it once (D113)', (t) => {
  const { state, root, id } = desk();
  breakJournal(state, id);
  state.writePilot(id, 'state', DISK(root));
  let on = false;
  const told = [];
  let o = null;
  const opened = journalsOpened(t, () => { o = openPilot({ state, roots: [root], clock: () => T0, policy: () => (on ? ON() : OFF()), onBroken: (b) => told.push(b) }); });
  assert.deepEqual([opened, o.broken, told], [[], [], []]);
  assert.deepEqual([o.desk.gauge(id).why, o.desk.partitions()[0].diskCheck], ['restart', null]);
  assert.deepEqual(o.desk.status({ journals: o.journals, now: T0 }), { enabled: false, at: T0, parts: [], levels: [] });
  assert.deepEqual(journalsOpened(t, () => o.verify()), [], 'off, verify reads nothing either');
  on = true;
  o.verify();
  assert.deepEqual(told, [{ partition: id, line: 2, why: 'hash' }]);
  assert.deepEqual([o.desk.gauge(id).level, o.desk.gauge(id).why, o.desk.partitions()[0].diskCheck], [0, 'chain', { kind: 'unrecorded', name: 'unrecorded' }]);
  o.verify();
  assert.equal(told.length, 1, 'checked once');
  assert.deepEqual(o.broken, [], 'broken names what the opening found; a later check is onBroken\'s');
});

test('openPilot: a journal opened while the autopilot was off and first read by something else once it is on — health\'s status, a line written — is checked the same way, and status gives the gauge it lowered (D113)', () => {
  const { state, root, id } = desk();
  breakJournal(state, id);
  let on = false;
  const told = [];
  const o = openPilot({ state, roots: [root], clock: () => T0, policy: () => (on ? ON() : OFF()), onBroken: (b) => told.push(b) });
  on = true;
  const part = o.desk.status({ journals: o.journals, now: T0 }).parts[0];
  assert.deepEqual([part.level, part.why, part.by, part.brokenAt, part.brokenWhy], [0, 'chain', 'tower', 2, 'hash']);
  assert.deepEqual(told, [{ partition: id, line: 2, why: 'hash' }]);
  const fresh = desk();
  let up = false;
  const heard = [];
  const p = openPilot({ state: fresh.state, roots: [fresh.root], clock: () => T0, policy: () => (up ? ON() : OFF()), onBroken: (b) => heard.push(b) });
  up = true;
  p.desk.takeOwnership();
  assert.ok(p.journals.get(fresh.id).append(approvalLine(fresh.id, 'deny')), 'a journal that holds takes a line');
  assert.deepEqual([heard, p.desk.gauge(fresh.id).why], [[], 'restart']);
});

test('pilotdesk: status takes the policy its caller read — given one, it reads none (health reads the policy once a request)', () => {
  const { state, root } = desk();
  let reads = 0;
  const d = new PilotDesk({ state, roots: [root], clock: () => T0, policy: () => { reads += 1; return ON(); } });
  assert.equal(d.status({ now: T0, policy: ON() }).enabled, true);
  assert.deepEqual(d.status({ now: T0, policy: OFF() }), { enabled: false, at: T0, parts: [], levels: [] });
  assert.equal(reads, 0);
  assert.equal(d.status({ now: T0 }).enabled, true, 'given none, it reads the policy');
  assert.equal(reads, 1);
});

// ── what changes while the autopilot is off and the tower runs ─────────────────────────────────────────────────

/**
 * A tower's opening with the autopilot off — no journal read — then `change` made from outside while it is off, then the
 * policy turned on and the journals checked, as the tower's first beat that finds it on does (verify, look).
 */
function offThenOn(t, { prepare = () => {}, change }) {
  const { state, root, id } = desk();
  const dir = state.pilotDir(id);
  prepare({ state, id, dir });
  let on = false;
  const told = [];
  let o = null;
  const opened = journalsOpened(t, () => { o = openPilot({ state, roots: [root], clock: () => T0, policy: () => (on ? ON() : OFF()), onBroken: (b) => told.push(b) }); });
  o.desk.takeOwnership();
  change({ state, id, dir, file: path.join(dir, 'journal.jsonl') });
  on = true;
  o.verify();
  const journal = o.journals.get(id);
  journal.look();
  return { o, id, dir, journal, told, opened };
}
const sealedAfter = (id, last, action = 'allow') => sealLine(approvalLine(id, action), { seq: last.seq + 1, prev: last.h, at: T0, hash: sha256 });

test('openPilot: a line appended from outside while the autopilot is off is caught at the first check once it is on — the opening marks the file (no read), and the file changed since is outside from its first line: nothing of it was read or written then', (t) => {
  let last = null;
  const r = offThenOn(t, {
    prepare: ({ state, id }) => { last = new PilotJournal({ state, partition: id, clock: () => T0 }).append(approvalLine(id, 'deny')); },
    change: ({ id, file }) => fs.appendFileSync(file, `${JSON.stringify(sealedAfter(id, last))}\n`),
  });
  assert.deepEqual(r.opened, [], 'the opening opened no journal file');
  assert.deepEqual([r.journal.brokenAt(), r.journal.verify().why, r.told], [1, 'outside', [{ partition: r.id, line: 1, why: 'outside' }]]);
  assert.deepEqual([r.o.desk.gauge(r.id).level, r.o.desk.gauge(r.id).why], [0, 'chain']);
  assert.equal(r.journal.lines().length, 2, 'still shown');
  assert.equal(r.journal.append(approvalLine(r.id, 'deny')), null, 'and no line follows it');
});

test('openPilot: a journal that could not be read at the opening, swapped while the autopilot is off for a chain made up elsewhere, stays unreadable at the first check — not taken up, no line written until the next start', (t) => {
  const r = offThenOn(t, {
    prepare: ({ dir }) => fs.mkdirSync(path.join(dir, 'journal.jsonl'), { recursive: true }),
    change: ({ id, file }) => {
      const other = new State(tmpDir('centaur-forge-'));
      new PilotJournal({ state: other, partition: id, clock: () => T0 }).append(approvalLine(id, 'allow'));
      fs.rmSync(file, { recursive: true });
      fs.copyFileSync(path.join(other.pilotDir(id), 'journal.jsonl'), file);
    },
  });
  assert.deepEqual([r.journal.brokenAt(), r.journal.verify().why, r.told], [0, 'unreadable', [{ partition: r.id, line: 0, why: 'unreadable', cause: 'file' }]]);
  assert.deepEqual([r.o.desk.gauge(r.id).why, r.journal.append(approvalLine(r.id, 'deny'))], ['chain', null]);
  assert.equal(r.journal.head(), null, 'nothing of what is there now is taken up, its head neither');
});

test('openPilot: a journal changed in place while the autopilot is off — the same size, its times or inode not — is outside at the first check; one left alone is no break', (t) => {
  const edited = offThenOn(t, {
    prepare: ({ state, id }) => { const j = new PilotJournal({ state, partition: id, clock: () => T0 }); j.append(approvalLine(id, 'deny')); j.append(approvalLine(id, 'deny')); },
    change: ({ file }) => {
      const later = new Date(T0 + 86_400_000);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"action":"deny"', '"action":"wait"'));
      fs.utimesSync(file, later, later);
    },
  });
  assert.deepEqual([edited.journal.brokenAt(), edited.journal.verify().why], [1, 'outside']);
  const alone = offThenOn(t, {
    prepare: ({ state, id }) => { new PilotJournal({ state, partition: id, clock: () => T0 }).append(approvalLine(id, 'deny')); },
    change: () => {},
  });
  assert.deepEqual([alone.journal.brokenAt(), alone.told, !!alone.journal.append(approvalLine(alone.id, 'deny'))], [null, [], true]);
});

test('openPilot: a file moved aside planted, changed or taken away while the autopilot is off is outside at the first check once it is on, that file named', (t) => {
  const rolled = ({ state, id }) => { const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 }); for (let i = 0; i < 10; i += 1) j.append(approvalLine(id, 'deny')); };
  const later = new Date(T0 + 86_400_000);
  const cases = [
    ['planted', ({ id, dir }) => fs.writeFileSync(path.join(dir, 'journal-999999.jsonl'), `${JSON.stringify(sealLine(approvalLine(id, 'allow'), { seq: 1, prev: '0'.repeat(64), at: T0, hash: sha256 }))}\n`), 'journal-999999.jsonl', 1],
    ['changed', ({ dir }) => { const f = path.join(dir, 'journal-3.jsonl'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"deny"', '"action":"wait"')); fs.utimesSync(f, later, later); }, 'journal-3.jsonl', 3],
    ['taken away', ({ dir }) => fs.rmSync(path.join(dir, 'journal-5.jsonl')), 'journal-5.jsonl', 5],
    ['planted at 0', ({ id, dir }) => fs.writeFileSync(path.join(dir, 'journal-0.jsonl'), `${JSON.stringify(sealLine(approvalLine(id, 'allow'), { seq: 0, prev: '0'.repeat(64), at: T0, hash: sha256 }))}\n`), 'journal-0.jsonl', 1],
  ];
  for (const [what, change, file, line] of cases) {
    const r = offThenOn(t, { prepare: rolled, change });
    assert.deepEqual(r.told, [{ partition: r.id, line, why: 'outside', file }], what);
    assert.deepEqual([r.journal.brokenAt(), r.journal.verify().why, r.journal.verify().file], [line, 'outside', file], what);
  }
});

test('openPilot: a journal rewritten in place while the autopilot is off — the same inode, larger, a chain made up from 64 zeros — is outside from its first line: none of it is vouched for', (t) => {
  const r = offThenOn(t, {
    prepare: ({ state, id }) => { const j = new PilotJournal({ state, partition: id, clock: () => T0 }); for (let i = 0; i < 3; i += 1) j.append(approvalLine(id, 'deny')); },
    change: ({ id, file }) => {
      const ino = fs.statSync(file).ino;
      const size = fs.statSync(file).size;
      let prev = '0'.repeat(64);
      const forged = ['allow', 'allow', 'allow', 'deny', 'deny'].map((a, i) => { const l = sealLine(approvalLine(id, a), { seq: i + 1, prev, at: T0, hash: sha256 }); prev = l.h; return JSON.stringify(l); });
      fs.writeFileSync(file, `${forged.join('\n')}\n`);
      assert.deepEqual([fs.statSync(file).ino === ino, fs.statSync(file).size > size], [true, true], 'the same inode, larger');
    },
  });
  assert.deepEqual([r.journal.brokenAt(), r.journal.verify().why, r.told], [1, 'outside', [{ partition: r.id, line: 1, why: 'outside' }]]);
  assert.ok(r.journal.lines().every((l) => l.seq >= r.journal.brokenAt()), 'every line it shows is at or after the break');
});

test('openPilot: each break found at the first check after the autopilot was off is told — the current file changed outside the tower beside an earlier break, a chain break beside an outside change — each once', (t) => {
  // A file moved aside changed while off (an earlier break), and the current file appended to while off.
  const rolledPrep = ({ state, id }) => { const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 }); for (let i = 0; i < 10; i += 1) j.append(approvalLine(id, 'deny')); };
  const later = new Date(T0 + 86_400_000);
  let last = null;
  const both = offThenOn(t, {
    prepare: (x) => { rolledPrep(x); last = x.state && JSON.parse(fs.readFileSync(path.join(x.dir, 'journal.jsonl'), 'utf8').trim().split('\n').at(-1)); },
    change: ({ id, dir, file }) => {
      const f = path.join(dir, 'journal-3.jsonl');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"deny"', '"action":"wait"'));
      fs.utimesSync(f, later, later);
      fs.appendFileSync(file, `${JSON.stringify(sealedAfter(id, last))}\n`);
    },
  });
  const firstOfCurrent = JSON.parse(fs.readFileSync(path.join(both.dir, 'journal.jsonl'), 'utf8').split('\n')[0]).seq;
  assert.deepEqual(both.told, [{ partition: both.id, line: 3, why: 'outside', file: 'journal-3.jsonl' }, { partition: both.id, line: firstOfCurrent, why: 'outside' }]);
  assert.deepEqual([both.journal.brokenAt(), both.journal.verify().file, both.journal.append(approvalLine(both.id, 'deny'))], [3, 'journal-3.jsonl', null], 'the earliest held; no line written after the current file changed');
  // A chain break made while no tower ran, and a line appended from outside while off.
  let tail = null;
  const chain = offThenOn(t, {
    prepare: ({ state, id, dir }) => {
      const j = new PilotJournal({ state, partition: id, clock: () => T0 });
      for (let i = 0; i < 3; i += 1) tail = j.append(approvalLine(id, 'deny'));
      const file = path.join(dir, 'journal.jsonl');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/("seq":2,[^\n]*?)"action":"deny"/, '$1"action":"wait"'));
    },
    change: ({ id, file }) => fs.appendFileSync(file, `${JSON.stringify(sealedAfter(id, tail))}\n`),
  });
  assert.deepEqual(chain.told, [{ partition: chain.id, line: 1, why: 'outside' }, { partition: chain.id, line: 2, why: 'hash' }]);
});

test('pilotdesk: the fields of state.json this version does not know are carried over while together they come to 4 KiB of JSON at most — past it none of them is, the known fields are read as before, and diskProblems says it once', () => {
  const { state, root, id, make } = desk();
  // {"pad":"…"} is the pad's length and 10 bytes: 4086 of them make 4096, the most kept.
  const at = (n, more = {}) => { state.writePilot(id, 'state', { ...DISK(root), later: undefined, pad: 'a'.repeat(n), ...more }); const d = make(); d.takeOwnership(); return { d, written: state.readPilot(id, 'state') }; };
  const kept = at(4086);
  assert.deepEqual([kept.written.pad.length, kept.d.diskProblems()], [4086, []]);
  const over = at(4087, { later: { field: '뒤 조각의 필드' } });
  assert.deepEqual([Object.hasOwn(over.written, 'pad'), Object.hasOwn(over.written, 'later')], [false, false], 'past it, none of them');
  assert.deepEqual([over.written.name, over.written.declared, over.d.partitions()[0].fromDisk, over.d.partitions()[0].declared], ['개인', 'personal', true, 'personal'], 'the known fields as before');
  assert.deepEqual(over.d.diskProblems(), [{ partition: id, why: 'extra', keys: 2, bytes: Buffer.byteLength(JSON.stringify({ pad: 'a'.repeat(4087), later: { field: '뒤 조각의 필드' } })) }]);
});

test(`pilotdesk: a state.json larger than ${STATE_MAX_BYTES / 1024} KiB is not read — no more than ${STATE_MAX_BYTES / 1024} KiB of it comes into memory, the account keeps the restart rule and shows nothing of it, diskProblems says so, and the tower puts it aside, whole, before it writes its own small file`, (t) => {
  const { state, root, id, make } = desk();
  const file = path.join(state.pilotDir(id), 'state.json');
  // A file of exactly `bytes` bytes: the declaration from disk, and a pad that makes up the rest.
  const head = JSON.stringify({ ...DISK(root), later: undefined, pad: '' });
  const padOf = (bytes) => bytes - Buffer.byteLength(head);
  const sized = (bytes) => `${head.slice(0, -2)}${'a'.repeat(padOf(bytes))}"}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, sized(STATE_MAX_BYTES));
  assert.equal(fs.statSync(file).size, STATE_MAX_BYTES);
  assert.deepEqual([make().partitions()[0].declared, make().diskProblems()], ['personal', [{ partition: id, why: 'extra', keys: 1, bytes: padOf(STATE_MAX_BYTES) + 10 }]], 'at the limit it is read (its pad is past what is kept)');
  fs.writeFileSync(file, sized(1024 * 1024));
  let read = 0;
  const realSync = fs.readSync;
  const realFile = fs.readFileSync;
  t.mock.method(fs, 'readSync', (...a) => { const n = realSync(...a); read += n; return n; });
  t.mock.method(fs, 'readFileSync', (...a) => { const b = realFile(...a); if (typeof a[0] === 'number') read += b.length; return b; });
  const d = make();
  t.mock.restoreAll();
  assert.ok(read <= STATE_MAX_BYTES, `read ${read} bytes of a file of a megabyte`);
  assert.deepEqual(d.partitions(), [{ id, root, name: null, kind: 'work', declared: null, confirmed: false, fromDisk: false, rev: 1, diskCheck: null }]);
  assert.deepEqual([d.gauge(id), d.diskProblems()], [restartGauge(T0), [{ partition: id, why: 'too_big', bytes: STATE_MAX_BYTES }]]);
  d.takeOwnership();
  assert.ok(fs.statSync(file).size < 1024, `its own: ${fs.statSync(file).size} bytes`);
  assert.deepEqual(keptOf(file).map((f) => fs.statSync(f).size), [1024 * 1024], 'the file nobody read is kept beside it');
  assert.deepEqual(Object.keys(state.readPilot(id, 'state')).sort(), ['at', 'declared', 'directions', 'gauge', 'name', 'rev', 'root', 'v']);
});

/** The files a tower put aside beside `file`, whole paths, in order. */
function keptOf(file) {
  const dir = path.dirname(file);
  return fs.readdirSync(dir).filter((n) => n.startsWith(`${path.basename(file)}.kept-`)).sort().map((n) => path.join(dir, n));
}
/** Opening `file` to read fails with `code`, `times` times. */
function failReads(t, file, code, times) {
  const real = fs.openSync;
  let left = times;
  t.mock.method(fs, 'openSync', (f, ...rest) => {
    if (f === file && left > 0) { left -= 1; throw Object.assign(new Error(`${code}: ${file}`), { code }); }
    return real(f, ...rest);
  });
  return () => left;
}

test('pilotdesk: a state.json held for a moment as the tower starts (a scanner, another reader) is read once it is free — what a person wrote is there, nothing is put aside or said', (t) => {
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    const { state, root, id, make } = desk();
    state.writePilot(id, 'state', DISK(root));
    const file = path.join(state.pilotDir(id), 'state.json');
    const left = failReads(t, file, code, 2);
    const d = make();
    t.mock.restoreAll();
    assert.equal(left(), 0, code);
    assert.deepEqual([d.partitions()[0].declared, d.diskProblems()], ['personal', []], code);
    d.takeOwnership();
    assert.deepEqual([state.readPilot(id, 'state').declared, keptOf(file)], ['personal', []], code);
  }
});

test('pilotdesk: a state.json that cannot be read, or is no JSON object, is never written over — it is said, and put aside whole before the tower writes its own', (t) => {
  const WHOLE = (root) => JSON.stringify({ ...DISK(root), directions: { all: { text: '이번 주 결제 리팩터링을 끝낸다.', rev: 1, source: 'typed', at: T0, by: 'page' }, projects: {} } });
  const cases = [
    ['held for as long as the start looks', (s) => s, 'EBUSY'],
    ['an I/O error', (s) => s, 'EIO'],
    ['cut short', (s) => s.slice(0, -20), null],
    ['no object', () => '[1,2]', null],
  ];
  for (const [what, make1, code] of cases) {
    const { state, root, id, make } = desk();
    const file = path.join(state.pilotDir(id), 'state.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = make1(WHOLE(root));
    fs.writeFileSync(file, text);
    if (code) failReads(t, file, code, Infinity);
    const d = make();
    t.mock.restoreAll();
    assert.deepEqual([d.partitions()[0].declared, d.diskProblems()], [null, [{ partition: id, why: 'unreadable' }]], what);
    assert.deepEqual([fs.readFileSync(file, 'utf8'), keptOf(file)], [text, []], `${what}: a desk that only read moved nothing`);
    d.takeOwnership();
    assert.deepEqual(keptOf(file).map((f) => fs.readFileSync(f, 'utf8')), [text], `${what}: kept whole`);
    assert.equal(state.readPilot(id, 'state').rev, 1, `${what}: the tower's own is there`);
    d.setGauge(id, restartGauge(T0), { rev: d.partitions()[0].rev });
    assert.equal(keptOf(file).length, 1, `${what}: put aside once, not at every write`);
    assert.deepEqual(make().diskProblems(), [], `${what}: the next start reads the tower's own`);
  }
});

test('pilotdesk: a direction in state.json that cannot be taken, or not whole, beside what can: the rest is shown, it is said, and the whole file is put aside before the tower writes its own', () => {
  const dir = (text, more = {}) => ({ text, rev: 1, source: 'typed', at: T0, by: 'page', ...more });
  const good = dir('이번 주 결제 리팩터링을 끝낸다.');
  for (const [what, directions, shown] of [
    ['no revision', { all: dir('결제를 먼저.', { rev: undefined }), projects: { '/w/a': good } }, [null, ['/w/a']]],
    ['a project of no revision', { all: good, projects: { '/w/a': good, '/w/b': dir('빌드를 먼저.', { rev: 'x' }) } }, [good.text, ['/w/a']]],
    ['a bare text', { all: '결제를 먼저.', projects: { '/w/a': good } }, [null, ['/w/a']]],
    ['directions that are a bare text', '결제를 먼저.', [null, []]],
    ['projects that are no map', { all: good, projects: [good] }, [good.text, []]],
    ['a text longer than any', { all: good, projects: { '/w/a': dir('긴'.repeat(9000)) } }, [good.text, ['/w/a']]],
  ]) {
    const { state, root, id, make } = desk();
    const file = path.join(state.pilotDir(id), 'state.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify({ ...DISK(root), directions });
    fs.writeFileSync(file, text);
    const d = make();
    const parts = d.parts.get(id).diskDirs;
    assert.deepEqual([d.partitions()[0].declared, parts.all?.text ?? null, [...parts.projects.keys()], d.diskProblems()], ['personal', ...shown, [{ partition: id, why: 'partly' }]], what);
    d.takeOwnership();
    assert.deepEqual([keptOf(file).map((f) => fs.readFileSync(f, 'utf8')), make().diskProblems()], [[text], []], what);
  }
  const { state, root, id, make } = desk();
  state.writePilot(id, 'state', { ...DISK(root), directions: { all: null, projects: { '/w/a': good, '/w/b': { rev: 3 } } } });
  assert.deepEqual(make().diskProblems(), [], 'an entry with no words loses none');
});

test('pilotdesk: where the unread state.json cannot be put aside it stays as it is and nothing is written over it; the write health says so, and the next write tries again', (t) => {
  const { state, id, make } = desk();
  const file = path.join(state.pilotDir(id), 'state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"v":1,"cut');
  const d = make();
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => { if (from === file) throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' }); return real(from, to); });
  d.takeOwnership();
  assert.deepEqual([fs.readFileSync(file, 'utf8'), keptOf(file), state.writeHealth().writable], ['{"v":1,"cut', [], false]);
  t.mock.restoreAll();
  d.setGauge(id, restartGauge(T0), { rev: d.partitions()[0].rev });
  assert.deepEqual([keptOf(file).map((f) => fs.readFileSync(f, 'utf8')), state.writeHealth().writable], [['{"v":1,"cut'], true]);
});

test('pilotdesk: where its own state.json then cannot be written, the unread one is back in its place, so the next start says so again', (t) => {
  for (const how of ['room', 'rename']) {
    const { state, id, make } = desk();
    const file = path.join(state.pilotDir(id), 'state.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"v":1,"cut');
    const d = make();
    const real = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync };
    const isTmp = (f) => typeof f === 'string' && f.startsWith(`${file}.`) && f.endsWith('.tmp');
    if (how === 'room') t.mock.method(fs, 'writeFileSync', (f, ...rest) => { if (isTmp(f)) throw Object.assign(new Error('ENOSPC: no room'), { code: 'ENOSPC' }); return real.writeFileSync(f, ...rest); });
    else t.mock.method(fs, 'renameSync', (from, to) => { if (isTmp(from)) throw Object.assign(new Error('EPERM: refused'), { code: 'EPERM' }); return real.renameSync(from, to); });
    d.takeOwnership();
    t.mock.restoreAll();
    assert.deepEqual([fs.readFileSync(file, 'utf8'), keptOf(file)], ['{"v":1,"cut', []], how);
    assert.match(state.writeHealth().lastError, how === 'room' ? /ENOSPC/ : /EPERM/);
    assert.deepEqual(make().diskProblems(), [{ partition: id, why: 'unreadable' }], how);
    d.setGauge(id, restartGauge(T0), { rev: d.partitions()[0].rev });
    assert.deepEqual([keptOf(file).map((f) => fs.readFileSync(f, 'utf8')), state.writeHealth().writable], [['{"v":1,"cut'], true], how);
  }
});

test('pilotdesk: many accounts whose files nobody can read hold a start for a second at most together, and a desk that only shows for none of it', (t) => {
  const state = new State(tmpDir('centaur-home-'));
  const roots = Array.from({ length: 12 }, (_, i) => path.join(tmpDir('centaur-root-'), `${i}`));
  const make = (o = {}) => new PilotDesk({ state, roots, clock: () => T0, policy: ON, ...o });
  for (const p of make().partitions()) { state.writePilot(p.id, 'state', DISK(p.root)); state.writePilot(p.id, 'points', {}); }
  const real = fs.openSync;
  t.mock.method(fs, 'openSync', (f, ...rest) => { if (typeof f === 'string' && f.startsWith(path.join(state.home, 'pilot'))) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(f, ...rest); });
  let waited = 0;
  t.mock.method(Atomics, 'wait', (a, i, v, ms) => { waited += ms; return 'timed-out'; });
  assert.equal(make().diskProblems().length, 12);
  assert.ok(waited > 0 && waited <= 1000, `${waited} ms`);
  waited = 0;
  assert.deepEqual([make({ readOnly: true }).diskProblems().length, waited], [12, 0]);
});

test('pilotdesk: two files put aside at the same moment by the clock are both kept', () => {
  const { state, id, make } = desk();
  const file = path.join(state.pilotDir(id), 'state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const text of ['{one', '{two']) { fs.writeFileSync(file, text); make().takeOwnership(); }
  assert.deepEqual(keptOf(file).map((f) => fs.readFileSync(f, 'utf8')).sort(), ['{one', '{two']);
});

/** The page's rule for a line the chain does not vouch for (timeline.js), its modules loaded as the page binds them. */
async function pageRule() {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return (await import('../../web/js/timeline.js')).unvouched;
}

test('openPilot: a line carrying a seq lower than where its file starts, put in while the autopilot is off, is not vouched for — the break is at the lowest seq a line of the changed file carries (never below 1), and the page marks it', async (t) => {
  const unvouched = await pageRule();
  const rolledPrep = ({ state, id }) => { const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 }); for (let i = 0; i < 10; i += 1) j.append(approvalLine(id, 'deny')); };
  const lastOf = (file) => JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1));
  const forged = (id, seq, prev) => JSON.stringify(sealLine(approvalLine(id, 'allow'), { seq, prev, at: T0, hash: sha256 }));
  /** Every line of the journal, page after page as [더 보기] reads them, that the page shows as vouched for: seq:action. */
  const vouched = (r) => {
    const part = { brokenAt: r.journal.brokenAt() };
    const out = [];
    for (let before = null; ;) {
      const p = r.journal.page({ limit: 200, before });
      out.push(...p.lines);
      if (!p.more) break;
      before = p.next;
    }
    return out.filter((l) => !unvouched(l, part)).map((l) => `${l.seq}:${l.choice.action}`);
  };
  const breaks = (r) => [r.journal.brokenAt(), r.journal.verify().why, r.journal.verify().file];
  // A rolled journal (journal-1, 3, 5, 7 and the current file from 9): a line of seq 2 appended to the current file.
  const low = offThenOn(t, { prepare: rolledPrep, change: ({ id, file }) => fs.appendFileSync(file, `${forged(id, 2, lastOf(file).h)}\n`) });
  await low.o.checkMoved();
  assert.deepEqual(breaks(low), [2, 'outside', null], 'appended');
  assert.deepEqual(low.told, [{ partition: low.id, line: 2, why: 'outside' }, { partition: low.id, line: 11, why: 'seq' }]);
  // By place: the current file changed while off, none of its lines; the files moved aside, in their place, all of theirs.
  const moved = (from) => Array.from({ length: from }, (_, i) => `${from - i}:deny`);
  assert.deepEqual(vouched(low), moved(8), 'appended: none of the current file, the line put in among it');
  // Rewritten in place (the same inode, larger): its first line kept, then lines of seq 2 and 3, then the rest.
  const kept = offThenOn(t, {
    prepare: rolledPrep,
    change: ({ id, file }) => {
      const texts = fs.readFileSync(file, 'utf8').trim().split('\n');
      fs.writeFileSync(file, `${[texts[0], forged(id, 2, '0'.repeat(64)), forged(id, 3, '0'.repeat(64)), ...texts.slice(1)].join('\n')}\n`);
    },
  });
  await kept.o.checkMoved();
  assert.deepEqual([breaks(kept), vouched(kept)], [[2, 'outside', null], moved(8)], 'rewritten, its first line kept');
  // No file moved aside: a line of seq 0 appended — the break at 1, and the line below it is not vouched for either.
  let tail = null;
  const zero = offThenOn(t, {
    prepare: ({ state, id }) => { const j = new PilotJournal({ state, partition: id, clock: () => T0 }); for (let i = 0; i < 3; i += 1) tail = j.append(approvalLine(id, 'deny')); },
    change: ({ id, file }) => fs.appendFileSync(file, `${forged(id, 0, tail.h)}\n`),
  });
  assert.deepEqual([breaks(zero), vouched(zero)], [[1, 'outside', null], []], 'seq 0');
  // A file moved aside that could not be read at the opening (a folder), swapped while off for a file holding a line of seq 2.
  const unread = offThenOn(t, {
    prepare: (x) => { rolledPrep(x); fs.rmSync(path.join(x.dir, 'journal-5.jsonl')); fs.mkdirSync(path.join(x.dir, 'journal-5.jsonl')); },
    change: ({ id, dir }) => { fs.rmdirSync(path.join(dir, 'journal-5.jsonl')); fs.writeFileSync(path.join(dir, 'journal-5.jsonl'), `${forged(id, 2, '0'.repeat(64))}\n`); },
  });
  await unread.o.checkMoved();
  assert.deepEqual(breaks(unread), [2, 'unreadable', 'journal-5.jsonl'], 'unreadable at the opening');
  assert.deepEqual(unread.told, [{ partition: unread.id, line: 2, why: 'unreadable', file: 'journal-5.jsonl' }]);
  assert.deepEqual(vouched(unread), moved(4), 'from journal-5 on, none');
  // A file moved aside changed, and a line of seq 2 appended to the current file: three breaks, each told, the lowest held.
  const three = offThenOn(t, {
    prepare: rolledPrep,
    change: ({ id, dir, file }) => {
      const f = path.join(dir, 'journal-3.jsonl');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"deny"', '"action":"wait"'));
      fs.appendFileSync(file, `${forged(id, 2, lastOf(file).h)}\n`);
    },
  });
  await three.o.checkMoved();
  assert.deepEqual(breaks(three), [2, 'outside', null]);
  assert.deepEqual(three.told, [{ partition: three.id, line: 2, why: 'outside' }, { partition: three.id, line: 3, why: 'outside', file: 'journal-3.jsonl' }, { partition: three.id, line: 11, why: 'seq' }]);
  assert.deepEqual(vouched(three), moved(2), 'from journal-3 on, none');
});

test('openPilot: where the chain stops vouching is the earliest place in the journal a break is found, whatever seq it is at — the status carries it (brokenPlace), and a lower seq already held does not keep it later; the page\'s marks follow it', async () => {
  const unvouched = await pageRule();
  // A rolled journal (journal-1, 3, 5, 7 and the current file from 9) whose line 6, in journal-5, was changed while no
  // tower ran.
  const { state, root, id } = desk();
  const dir = state.pilotDir(id);
  const pre = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 });
  const own = Array.from({ length: 10 }, () => pre.append(approvalLine(id, 'deny')));
  const f5 = path.join(dir, 'journal-5.jsonl');
  fs.writeFileSync(f5, fs.readFileSync(f5, 'utf8').replace(/("seq":6,[^\n]*?)"action":"deny"/, '$1"action":"wait"'));
  const o = openPilot({ state, roots: [root], clock: () => T0, policy: ON, onBroken: () => {} });
  o.desk.takeOwnership();
  const journal = o.journals.get(id);
  const part = () => o.desk.status({ journals: o.journals, policy: ON() }).parts[0];
  assert.deepEqual([part().brokenAt, part().brokenPlace], [null, null], 'the start reads only the current file and the newest one\'s end');
  // While the tower runs, a line of seq 2 appended to the current file: outside, at seq 2, from that line on (c9:2).
  fs.appendFileSync(path.join(dir, 'journal.jsonl'), `${JSON.stringify(sealLine(approvalLine(id, 'allow'), { seq: 2, prev: own[9].h, at: T0, hash: sha256 }))}\n`);
  journal.look();
  assert.deepEqual([part().brokenAt, part().brokenWhy, part().brokenPlace], [2, 'outside', 'c9:2']);
  const shown = () => {
    const out = [];
    for (let before = null; ;) {
      const p = journal.page({ limit: 200, before });
      out.push(...p.lines);
      if (!p.more) break;
      before = p.next;
    }
    return out.filter((l) => !unvouched(l)).map((l) => `${l.seq}:${l.choice.action}`);
  };
  assert.deepEqual(shown(), ['10:deny', '9:deny', '8:deny', '7:deny', '6:wait', '5:deny', '4:deny', '3:deny', '2:deny', '1:deny'], 'only the line put in, so far');
  // Then the files moved aside are checked: line 6 is a break at seq 6 — not below the 2 held, but earlier in the journal.
  await o.checkMoved();
  assert.deepEqual([part().brokenAt, part().brokenWhy, part().brokenPlace], [2, 'outside', '5:1'], 'the seq held stays, the place moves to line 6 in journal-5');
  assert.deepEqual(shown(), ['5:deny', '4:deny', '3:deny', '2:deny', '1:deny'], 'from line 6 on, none');
});
