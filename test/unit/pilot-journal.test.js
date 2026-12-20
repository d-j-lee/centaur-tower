// The decision journal: one hash-chained file per account, written by the tower alone and never read by a hook (D113).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { T0, tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { PilotJournal, JOURNAL_MAX_BYTES, utf16Hash } from '../../src/store/pilotjournal.js';
import { GENESIS, lineBody, verifyChain } from '../../src/core/pilot/record.js';
import { sha256 } from '../../src/core/redact.js';

const P = '0a1b2c3d';
const body = (action = 'deny') => lineBody({ kind: 'human', partition: P, actor: { kind: 'human', label: '페이지', runtime: null }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a-1' },
  situation: { refs: ['a-1'], facts: {}, gauge: { level: 0, cls: 'irreversible' } }, choice: { action, params: {} }, impact: { reversible: false, sessions: ['s1'], spend: null } });
const setup = () => { const state = new State(tmpDir('centaur-home-')); const clock = { t: T0 }; return { state, clock, file: path.join(state.pilotDir(P), 'journal.jsonl'), open: (o = {}) => new PilotJournal({ state, partition: P, clock: () => clock.t, ...o }) }; };

test('journal: lines go one after another, each pointing at the one before from 64 zeros, in a file that is the owner\'s alone', () => {
  const { open, file } = setup();
  const j = open();
  const a = j.append(body());
  const b = j.append(body('allow'));
  assert.deepEqual([a.seq, a.prev, b.seq, b.prev], [1, GENESIS, 2, a.h]);
  assert.deepEqual(j.head(), { seq: 2, h: b.h });
  assert.equal(verifyChain(fs.readFileSync(file, 'utf8').trim().split('\n')).ok, true, 'sealed with the store\'s hash, it verifies with the core\'s');
  assert.equal(JOURNAL_MAX_BYTES, 8 * 1024 * 1024);
  for (const t of ['', 'abc', '한글 결정', '\ud800x']) assert.equal(utf16Hash(t), sha256(t), JSON.stringify(t));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('journal: past its size it moves to journal-<first seq>.jsonl and goes on in a new file whose first line points at the old one\'s last; a new journal reads on from there', () => {
  const { open, state } = setup();
  const j = open({ maxBytes: 1500 });
  const lines = Array.from({ length: 6 }, () => j.append(body()));
  const dir = state.pilotDir(P);
  assert.ok(fs.readdirSync(dir).some((n) => /^journal-1\.jsonl$/.test(n)), fs.readdirSync(dir).join(' '));
  const current = fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
  assert.equal(current[0].prev, lines[current[0].seq - 2].h);
  const again = open({ maxBytes: 1500 });
  assert.deepEqual([again.verify().ok, again.head()], [true, { seq: 6, h: lines[5].h }]);
});

test('journal: a line changed in the middle of the file is found at start — verify names its seq and why — and the next line follows the last line as written', () => {
  const { open, file } = setup();
  const j = open();
  const lines = [j.append(body()), j.append(body('allow')), j.append(body())];
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"action":"allow"', '"action":"deny"'));
  const k = open();
  const v = k.verify();
  assert.deepEqual([v.ok, v.brokeAt, v.why, k.brokenAt()], [false, 2, 'hash', 2]);
  const d = k.append(body());
  assert.deepEqual([d.seq, d.prev], [4, lines[2].h]);
});

test('journal: a last line cut short (a full disk, a crash) is a break, and the next line starts on a line of its own', () => {
  const { open, file } = setup();
  const j = open();
  const two = [j.append(body()), j.append(body())];
  fs.appendFileSync(file, '{"v":1,"seq":3');
  const k = open();
  assert.deepEqual([k.verify().why, k.brokenAt()], ['parse', 3]);
  const next = k.append(body());
  assert.deepEqual([next.seq, next.prev], [3, two[1].h]);
  assert.ok(fs.readFileSync(file, 'utf8').includes('{"v":1,"seq":3\n{'), 'the cut line is left as it was, the new one on its own line');
});

test('journal: a link or a FIFO where the file should be is not written to — the failure stands in the state\'s health, and nothing is thrown', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, () => {
  const { open, state, file } = setup();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(path.join(path.dirname(file), 'elsewhere.jsonl'), file);
  assert.equal(open().append(body()), null);
  assert.match(state.writeHealth().lastError, /pilot\/0a1b2c3d\/journal\.jsonl/);
});

test('journal: read-only, it reads and never writes', () => {
  const { open, file } = setup();
  assert.equal(open({ readOnly: true }).append(body()), null);
  assert.equal(fs.existsSync(file), false);
});

test('journal: a page goes from the newest back, by before and limit; who keeps people\'s lines; recent keeps those since a time, oldest first', () => {
  const { open, clock } = setup();
  const j = open();
  for (let i = 0; i < 5; i += 1) { clock.t = T0 + i * 1000; j.append(body()); }
  assert.deepEqual([j.page({ limit: 2 }).lines.map((l) => l.seq), j.page({ limit: 2 }).more], [[5, 4], true]);
  assert.deepEqual([j.page({ before: 4, limit: 2 }).lines.map((l) => l.seq), j.page({ before: 2 }).lines.map((l) => l.seq), j.page({ before: 2 }).more], [[3, 2], [1], false]);
  assert.equal(j.page({ who: 'human' }).lines.length, 5);
  assert.deepEqual(j.recent({ since: T0 + 3000 }).map((l) => l.seq), [4, 5]);
});

test('journal: who \'human\' leaves out the lines the tower wrote, and a page asks for 1 to 200 lines', () => {
  const { open } = setup();
  const j = open();
  j.append(body());
  j.append(lineBody({ kind: 'gauge', partition: P, actor: { kind: 'tower' }, choice: { action: 'lower', params: {} } }));
  assert.deepEqual([j.page().lines.map((l) => l.actor.kind), j.page({ who: 'human' }).lines.map((l) => l.seq)], [['tower', 'human'], [1]]);
  assert.deepEqual([j.page({ limit: 0 }).lines.length, j.page({ limit: 0 }).more, j.page({ limit: 1e9 }).lines.length], [1, true, 2]);
});

test('journal: reading makes nothing on disk — a journal not there is empty — and one that cannot be read is broken before its first line', () => {
  const { open, state, file } = setup();
  const j = open();
  assert.deepEqual(j.verify(), { ok: true, head: null, brokeAt: null, why: null, lines: 0 });
  assert.deepEqual([j.head(), j.brokenAt(), j.page(), j.recent()], [null, null, { lines: [], more: false }, []]);
  assert.equal(fs.existsSync(path.join(state.home, 'pilot')), false, 'no folder until a line is written');
  fs.mkdirSync(file, { recursive: true });
  const k = open();
  assert.deepEqual([k.verify().ok, k.verify().brokeAt, k.verify().why, k.brokenAt()], [false, 0, 'unreadable', 0]);
});

test('journal: when the last line of the file moved aside cannot be read, the new file\'s first line has nothing to point at — verify names it, why prev', () => {
  const { open, state } = setup();
  const j = open({ maxBytes: 1500 });
  const lines = Array.from({ length: 6 }, () => j.append(body()));
  const dir = state.pilotDir(P);
  const moved = fs.readdirSync(dir).filter((n) => /^journal-\d+\.jsonl$/.test(n)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])).at(-1);
  fs.writeFileSync(path.join(dir, moved), 'not a line\n');
  const first = JSON.parse(fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').split('\n')[0]);
  const k = open({ maxBytes: 1500 });
  assert.deepEqual([k.verify().ok, k.verify().why, k.brokenAt(), k.head()], [false, 'prev', first.seq, { seq: 6, h: lines[5].h }]);
});

test('journal: the file moved aside last is the one whose first seq is largest as a number, and a name already taken is never written over — the current file grows on', () => {
  const { open, state } = setup();
  const dir = state.pilotDir(P);
  const j = open({ maxBytes: 1500 });
  const lines = Array.from({ length: 14 }, () => j.append(body()));
  const moved = fs.readdirSync(dir).filter((n) => /^journal-\d+\.jsonl$/.test(n));
  const byNumber = [...moved].sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])).at(-1);
  assert.notEqual(byNumber, [...moved].sort().at(-1), `names that sort apart as text and as numbers: ${moved.join(' ')}`);
  assert.deepEqual([open({ maxBytes: 1500 }).verify().ok, open({ maxBytes: 1500 }).head()], [true, { seq: 14, h: lines[13].h }]);
  const current = path.join(dir, 'journal.jsonl');
  const first = JSON.parse(fs.readFileSync(current, 'utf8').split('\n')[0]).seq;
  fs.writeFileSync(path.join(dir, `journal-${first}.jsonl`), 'keep\n');
  for (let i = 0; i < 3; i += 1) assert.ok(j.append(body()));
  assert.equal(fs.readFileSync(path.join(dir, `journal-${first}.jsonl`), 'utf8'), 'keep\n');
  assert.equal(JSON.parse(fs.readFileSync(current, 'utf8').split('\n')[0]).seq, first);
  assert.ok(fs.statSync(current).size > 1500);
  assert.match(state.writeHealth().lastError, new RegExp(`journal\\.jsonl \\(moving aside\\): .*journal-${first}\\.jsonl is already there`), 'a file growing past the limit is seen');
});

test('journal: a last line taken away while the tower runs — the next line follows the head the store holds, so the next start finds the gap', () => {
  const { open, file } = setup();
  const j = open();
  const three = [j.append(body()), j.append(body()), j.append(body())];
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').trim().split('\n').slice(0, 2).join('\n')}\n`);
  const four = j.append(body());
  assert.deepEqual([four.seq, four.prev], [4, three[2].h]);
  assert.deepEqual([open().verify().why, open().brokenAt()], ['seq', 3]);
});

test('journal: a new journal on a file that has lines appends after its last line — the check runs before the first line is written', () => {
  const { open } = setup();
  const j = open();
  const two = [j.append(body()), j.append(body())];
  const next = open().append(body());
  assert.deepEqual([next.seq, next.prev], [3, two[1].h]);
});

test('journal: a move aside the system refuses (a file held open on Windows) loses no line — the line goes into the current file, the refusal stands in the health under its own name, and the next line tries again', (t) => {
  const { open, state, file } = setup();
  const j = open({ maxBytes: 1500 });
  const busy = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' }); });
  const four = Array.from({ length: 4 }, () => j.append(body()));
  const [tried, health] = [busy.mock.callCount(), state.writeHealth().lastError];
  busy.mock.restore();
  assert.deepEqual(four.map((l) => l?.seq), [1, 2, 3, 4]);
  assert.ok(tried >= 1, 'the move was tried');
  assert.deepEqual([verifyChain(fs.readFileSync(file, 'utf8').trim().split('\n')).ok, fs.readFileSync(file, 'utf8').trim().split('\n').length], [true, 4]);
  assert.match(health, /pilot\/0a1b2c3d\/journal\.jsonl \(moving aside\): EBUSY/);
  assert.ok(j.append(body()));
  assert.ok(fs.existsSync(path.join(state.pilotDir(P), 'journal-1.jsonl')), 'moved once the system lets it');
  assert.equal(state.writeHealth().writable, true);
});

test('journal: a line that fails after its file was moved aside, leaving a piece behind, does not leave the new file under the old file\'s first seq', (t) => {
  const { open, state } = setup();
  const dir = state.pilotDir(P);
  const j = open({ maxBytes: 1500 });
  j.append(body());
  j.append(body());
  const real = fs.appendFileSync;
  const full = t.mock.method(fs, 'appendFileSync', (f, text, o) => { real(f, text.slice(0, 10), o); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); });
  const [lost, health] = [j.append(body()), state.writeHealth().lastError];
  full.mock.restore();
  assert.deepEqual([lost, fs.existsSync(path.join(dir, 'journal-1.jsonl'))], [null, true]);
  assert.match(health, /pilot\/0a1b2c3d\/journal\.jsonl: ENOSPC/);
  const more = Array.from({ length: 4 }, () => j.append(body()));
  assert.deepEqual(more.map((l) => l?.seq), [3, 4, 5, 6]);
  assert.ok(fs.existsSync(path.join(dir, 'journal-3.jsonl')), fs.readdirSync(dir).join(' '));
});

test('journal: while the file cannot be read, no line is written from a guessed head — the check runs again, and once the file reads the line follows its last line; the break found first stands', (t) => {
  const { open, state, file } = setup();
  const j = open();
  const two = [j.append(body()), j.append(body())];
  const eio = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }); });
  const k = open();
  const [why, refused, health] = [k.verify().why, k.append(body()), state.writeHealth().lastError];
  eio.mock.restore();
  assert.deepEqual([why, refused, fs.readFileSync(file, 'utf8').trim().split('\n').length], ['unreadable', null, 2]);
  assert.match(health, /pilot\/0a1b2c3d\/journal\.jsonl: EIO/);
  const next = k.append(body());
  assert.deepEqual([next.seq, next.prev, k.brokenAt(), k.head()], [3, two[1].h, 0, { seq: 3, h: next.h }]);
});

test('journal: pages read the file once while it stays as it was; a line appended is in the next page without reading the file again; a file changed from outside is read again', (t) => {
  const { open, file } = setup();
  const j = open();
  for (let i = 0; i < 3; i += 1) j.append(body());
  const reads = t.mock.method(fs, 'readFileSync');
  const k = open();
  const first = k.page().lines.map((l) => l.seq);
  k.page();
  k.recent();
  const once = reads.mock.callCount();
  k.append(body());
  const appended = k.page().lines.map((l) => l.seq);
  const still = reads.mock.callCount();
  reads.mock.restore();
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').split('\n').slice(0, 2).join('\n')}\n`);
  assert.deepEqual([first, once, appended, still, k.page().lines.map((l) => l.seq)], [[3, 2, 1], 1, [4, 3, 2, 1], 1, [2, 1]]);
});

test('journal: a file whose first line carries no seq to name it by grows past the limit, and that is seen in the health', () => {
  const { open, state, file } = setup();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ seq: -3, h: 'x' })}\n`);
  const j = open({ maxBytes: 600 });
  const two = [j.append(body()), j.append(body())];
  assert.deepEqual(two.map((l) => l?.seq), [-2, -1]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['journal.jsonl']);
  assert.match(state.writeHealth().lastError, /journal\.jsonl \(moving aside\): .*no seq to name it by/);
});

test('journal: the lines a page gives cannot be changed, and changing the line append gave back changes no page', () => {
  const { open } = setup();
  const j = open();
  const line = j.append(body());
  line.situation.facts.rule = 'changed';
  line.choice.params.x = 1;
  const [entry] = j.page().lines;
  assert.deepEqual([entry.situation.facts, entry.choice.params], [{}, {}], 'kept apart from the line handed back');
  assert.throws(() => { entry.choice.action = 'allow'; }, TypeError);
  assert.throws(() => { entry.situation.refs.push('x'); }, TypeError);
  assert.throws(() => { entry.situation.facts.rule = 'x'; }, TypeError);
  assert.throws(() => { j.recent()[0].impact.sessions.push('x'); }, TypeError);
  assert.throws(() => { open().page().lines[0].situation.facts.rule = 'x'; }, TypeError, 'read from the file, too');
  assert.deepEqual([j.page().lines[0].choice.action, j.page().lines[0].situation.refs], ['deny', ['a-1']]);
});
