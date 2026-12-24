// The decision journal: one hash-chained file per account, written by the tower alone and never read by a hook (D113).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { T0, tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { PilotJournal, JOURNAL_MAX_BYTES, LINE_MAX, utf16Hash } from '../../src/store/pilotjournal.js';
import { GENESIS, LINE_OPENING, lineBody, sealLine, verifyChain } from '../../src/core/pilot/record.js';
import { sha256 } from '../../src/core/redact.js';

const P = '0a1b2c3d';
const body = (action = 'deny') => lineBody({ kind: 'human', partition: P, actor: { kind: 'human', label: '페이지', runtime: null }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a-1' },
  situation: { refs: ['a-1'], facts: {}, gauge: { level: 0, cls: 'irreversible' } }, choice: { action, params: {} }, impact: { reversible: false, sessions: ['s1'], spend: null } });
const setup = () => { const state = new State(tmpDir('centaur-home-')); const clock = { t: T0 }; return { state, clock, file: path.join(state.pilotDir(P), 'journal.jsonl'), open: (o = {}) => new PilotJournal({ state, partition: P, clock: () => clock.t, ...o }) }; };
/** The files moved aside, by their first seq as a number. */
const movedFiles = (dir) => fs.readdirSync(dir).filter((n) => /^journal-\d+\.jsonl$/.test(n)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
/** The seqs a file holds, in file order. */
const seqsOf = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((x) => JSON.parse(x).seq);
/**
 * A journal of `n` lines moved aside every two (journal-1, journal-3, … journal-11 and the current file from 13 on, for
 * 14): `action` gives each seq's action, a minute apart from T0 unless `at` says otherwise.
 */
function rolled({ n = 14, action = () => 'deny', at = (seq) => T0 + seq * 60_000, make = (seq) => body(action(seq)) } = {}) {
  const s = setup();
  const j = s.open({ maxBytes: 1500 });
  const lines = Array.from({ length: n }, (_, i) => { s.clock.t = at(i + 1); return j.append(make(i + 1)); });
  return { ...s, j, lines, dir: s.state.pilotDir(P) };
}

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

test('journal: a line from before references had kinds and the lines after it are one chain, and the old line is left as it was written (D116)', () => {
  const { open, file } = setup();
  open().append(body());                                                  // refs ['a-1'], as 0.6.0 wrote them
  const old = fs.readFileSync(file, 'utf8');
  const j = open();
  const typed = body('allow');
  typed.situation.refs = ['approval:a-1'];
  j.append(typed);
  const again = open();
  assert.deepEqual([again.verify().ok, again.head().seq], [true, 2]);
  assert.deepEqual(again.page().lines.map((l) => l.situation.refs), [['approval:a-1'], ['a-1']], 'the newest first, each as written');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(old), 'not a byte of the old line changed');
  assert.equal(verifyChain(text.trim().split('\n')).ok, true);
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

test('journal: a last line cut short that does not read (a write that stopped part-way: a full disk, a crash) is cut off at the start — no break, no record; told with the file, its length and its hash — and the next line follows the last whole one', () => {
  const { open, file, state } = setup();
  const j = open();
  const two = [j.append(body()), j.append(body())];
  const whole = fs.readFileSync(file);
  const torn = Buffer.concat([Buffer.from('{"v":1,"seq":3,"why":"한'), Buffer.from('글').subarray(0, 2)]);      // ends inside a character
  fs.appendFileSync(file, torn);
  const [cuts, breaks] = [[], []];
  const k = open({ onCut: (c) => cuts.push(c), onBreak: (b) => breaks.push(b) });
  assert.deepEqual([k.verify().ok, k.brokenAt(), k.lines().map((l) => l.seq), breaks], [true, null, [1, 2], []]);
  assert.deepEqual(fs.readFileSync(file), whole, 'cut back to the end of the last whole line');
  const told = { file: 'pilot/0a1b2c3d/journal.jsonl', bytes: torn.length, sha256: crypto.createHash('sha256').update(torn).digest('hex') };
  assert.deepEqual([cuts, k.cutTail()], [[told], told], 'told once, and held for health');
  const next = k.append(body());
  assert.deepEqual([next.seq, next.prev], [3, two[1].h]);
  assert.deepEqual([open().verify().ok, open().cutTail(), state.writeHealth().writable], [true, null, true]);
});

test('journal: a last line with no line break after it that reads (only the break was lost) is a line — kept, not cut; the next goes on a line of its own', () => {
  const { open, file } = setup();
  const j = open();
  j.append(body());
  const third = sealLine(body(), { seq: 2, prev: j.head().h, at: T0, hash: utf16Hash });
  fs.appendFileSync(file, JSON.stringify(third));
  const k = open();
  assert.deepEqual([k.verify().ok, k.cutTail(), k.head()], [true, null, { seq: 2, h: third.h }]);
  assert.equal(k.append(body()).seq, 3);
  assert.deepEqual(seqsOf(file), [1, 2, 3]);
});

test('journal: a line that does not read in the middle of the file is still a break — nothing cut, nothing passed over', () => {
  const { open, file } = setup();
  const j = open();
  j.append(body());
  j.append(body());
  const [a, b] = fs.readFileSync(file, 'utf8').trim().split('\n');
  fs.writeFileSync(file, `${a}\n{"v":1,"seq":2\n${b}\n`);
  const cuts = [];
  const k = open({ onCut: (c) => cuts.push(c) });
  assert.deepEqual([k.verify().ok, k.verify().why, k.brokenAt(), cuts, k.cutTail()], [false, 'parse', 2, [], null]);
  assert.equal(fs.readFileSync(file, 'utf8'), `${a}\n{"v":1,"seq":2\n${b}\n`, 'left as it is');
});

test('journal: only a piece shaped like one line the tower began writing is cut off at the start — its opening at its start, no NUL, no more than LINE_MAX, its object not closed — anything else after the last line break is a break where it stands, nothing cut', () => {
  /** A journal of five lines, then its file as `spoil` makes it; how the next start finds it. */
  const after = (spoil, { n = 5 } = {}) => {
    const { open, file } = setup();
    const j = open();
    const own = Array.from({ length: n }, () => j.append(body()));
    const texts = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.ok(texts.every((x) => x.startsWith(LINE_OPENING)) && LINE_OPENING === '{"v":1,"seq":', 'the opening each line the tower writes begins with');
    fs.writeFileSync(file, spoil(texts, fs.readFileSync(file)));
    const spoilt = fs.readFileSync(file);
    const [cuts, breaks] = [[], []];
    const k = open({ onCut: (c) => cuts.push(c), onBreak: (b) => breaks.push(b) });
    const v = k.verify();
    return { found: [v.ok, v.brokeAt, v.why, cuts.length, k.cutTail()], left: fs.readFileSync(file).equals(spoilt), own, k };
  };
  const zeroed = after((t, bytes) => { const from = Buffer.byteLength(`${t[0]}\n${t[1]}\n`); return Buffer.concat([bytes.subarray(0, from), Buffer.alloc(bytes.length - from)]); });
  assert.deepEqual([zeroed.found, zeroed.left], [[false, 3, 'parse', 0, null], true], 'lines 3 to 5 zeroed, their line breaks too');
  const glued = after((t) => `${t[0]}\n${t[1]}\n${t[2]}${t[3]}${t[4]}`);
  assert.deepEqual([glued.found, glued.left], [[false, 3, 'parse', 0, null], true], 'whole lines with their line breaks lost');
  const none = after((t) => t.join(''));
  assert.deepEqual([none.found, none.left], [[false, 1, 'parse', 0, null], true], 'a file with no line break at all, every line of it glued');
  const blank = after((t) => `x${' '.repeat(t.join('\n').length)}`);
  assert.deepEqual([blank.found, blank.left], [[false, 1, 'parse', 0, null], true], 'a file of no line break that is no line of the tower\'s');
  const more = after((t) => `${t.slice(0, 4).join('\n')}\n${t[4]} x`);
  assert.deepEqual([more.found, more.left], [[false, 5, 'parse', 0, null], true], 'a whole line with more after it, its line break lost: its object closes');
  const long = after((t) => `${t.join('\n')}\n{"v":1,"seq":6,"why":"${'가'.repeat(LINE_MAX / 3)}`);
  assert.deepEqual([long.found, long.left], [[false, 6, 'parse', 0, null], true], 'longer than LINE_MAX');
  const nul = after((t) => `${t.join('\n')}\n{"v":1,"seq":6,"at":\u0000`);
  assert.deepEqual([nul.found, nul.left], [[false, 6, 'parse', 0, null], true], 'a NUL in it');
  const other = after((t) => `${t.join('\n')}\n{"seq":6,"v":1,"at":`);
  assert.deepEqual([other.found, other.left], [[false, 6, 'parse', 0, null], true], 'not the opening the tower writes');
  // A line the tower began writing: cut, however far the write got — inside its opening, inside a string with braces in
  // it, or past an object of its own whose keys are v and seq, which reads as the opening again (a gauge line's sessions).
  const gauge = JSON.stringify(sealLine(lineBody({ kind: 'gauge', partition: P, actor: { kind: 'human', label: 'page', runtime: null }, trigger: { kind: 'gauge' },
    situation: { refs: [], facts: {}, gauge: { level: 2, cls: 'scope' } }, choice: { action: 'set', params: { level: 2, lower: {}, sessions: { v: 1, seq: 0 } } },
    impact: { reversible: true, sessions: [], spend: null } }), { seq: 6, prev: GENESIS, at: T0, hash: utf16Hash }));
  const nested = gauge.indexOf(LINE_OPENING, 1);
  assert.ok(nested > 0, 'the opening again inside the line');
  for (const piece of ['{', '{"v":1,"s', `{"v":1,"seq":6,"at":${T0},"why":{"text":"a } { \\" ] [`, gauge.slice(0, nested + LINE_OPENING.length + 1), gauge.slice(0, -2)]) {
    const torn = after((t) => `${t.join('\n')}\n${piece}`);
    assert.deepEqual(torn.found.slice(0, 4), [true, null, null, 1], piece);
    assert.equal(torn.found[4].bytes, Buffer.byteLength(piece), piece);
  }
  // The first line of a file, torn: nothing is left before it, and the journal goes on empty.
  const first = after((t) => t[0].slice(0, 200), { n: 1 });
  assert.deepEqual([first.found.slice(0, 4), first.k.lines(), first.k.append(body()).seq], [[true, null, null, 1], [], 1]);
});

test('journal: a torn last line is cut at the first check where that comes later (the autopilot off at the start) — the file as the opening marked it is no change; one changed since the opening is not cut, and breaks from its first line', () => {
  const { open, file } = setup();
  const j = open();
  j.append(body());
  fs.appendFileSync(file, '{"v":1,"se');
  const k = open();
  k.markOpening();
  assert.deepEqual([k.verify().ok, k.cutTail()?.bytes, seqsOf(file)], [true, 10, [1]]);
  const m = open();
  m.markOpening();
  fs.appendFileSync(file, '{"v":1,"se');
  assert.deepEqual([m.verify().ok, m.verify().why, m.brokenAt(), m.cutTail()], [false, 'outside', 1, null]);
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('{"v":1,"se'), 'what changed outside the tower is left as it is');
});

test('journal: a line the tower failed to write part-way (a full disk) is cut back off its file — the file is as it was, health says the write failed, the next line goes on in the run, and the next start finds no break', (t) => {
  const { open, state, file } = setup();
  const breaks = [];
  const j = open({ onBreak: (b) => breaks.push(b) });
  const two = [j.append(body()), j.append(body())];
  const before = fs.readFileSync(file);
  const real = fs.appendFileSync;
  const full = t.mock.method(fs, 'appendFileSync', (f, text, o) => { real(f, text.slice(0, 10), o); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); });
  const lost = j.append(body());
  full.mock.restore();
  assert.equal(lost, null);
  assert.deepEqual(fs.readFileSync(file), before, 'the piece it wrote is cut back off');
  assert.match(state.writeHealth().lastError, /^pilot\/0a1b2c3d\/journal\.jsonl: ENOSPC/);
  const next = j.append(body());
  assert.deepEqual([next.seq, next.prev, state.writeHealth().writable], [3, two[1].h, true]);
  const cuts = [];
  const k = open({ onBreak: (b) => breaks.push(b), onCut: (c) => cuts.push(c) });
  assert.deepEqual([k.verify().ok, breaks, cuts], [true, [], []]);
  assert.deepEqual([k.append(body()).seq, seqsOf(file)], [4, [1, 2, 3, 4]]);
});

test('journal: where the piece a failed line left cannot be cut back off, it stays as before — the tower takes it as its own and the next line goes on a line of its own — and health says it could not be cut', (t) => {
  const { open, state, file } = setup();
  const j = open();
  j.append(body());
  const real = fs.appendFileSync;
  const full = t.mock.method(fs, 'appendFileSync', (f, text, o) => { real(f, text.slice(0, 10), o); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); });
  const stuck = t.mock.method(fs, 'ftruncateSync', () => { throw Object.assign(new Error('EIO: i/o error, ftruncate'), { code: 'EIO' }); });
  assert.equal(j.append(body()), null);
  const health = state.writeHealth().lastError;
  full.mock.restore();
  stuck.mock.restore();
  assert.match(health, /ENOSPC/);
  assert.match(health, /could not be cut off.*EIO/);
  const piece = fs.readFileSync(file, 'utf8').split('\n').at(-1);
  assert.equal(piece.length, 10, 'the piece is there');
  const next = j.append(body());
  assert.deepEqual([next.seq, fs.readFileSync(file, 'utf8').includes(`${piece}\n{`)], [2, true]);
});

test('journal: a failed line is cut back only where the file ends in what it wrote — a whole line another writer put in between the look and the failed write stays, and health says the piece could not be cut', (t) => {
  const real = fs.appendFileSync;
  /** Two lines, then a third whose write `fails` (given the real append and the text); the file before and after it. */
  const failed = (fails) => {
    const { open, state, file } = setup();
    const j = open();
    j.append(body());
    j.append(body('allow'));
    const before = fs.readFileSync(file, 'utf8');
    const mocked = t.mock.method(fs, 'appendFileSync', (f, text, o) => { fails((x) => real(f, x, o), String(text)); });
    const line = j.append(body());
    mocked.mock.restore();
    return { line, before, now: fs.readFileSync(file, 'utf8'), health: state.writeHealth().lastError };
  };
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  const other = '{"v":1,"seq":3,"by":"another writer","whole":true}\n';
  const between = failed((write, text) => { write(other); write(text.slice(0, 40)); throw full(); });
  assert.equal(between.line, null);
  assert.ok(between.now.startsWith(`${between.before}${other}`), 'the other writer\'s line stays');
  assert.equal(between.now.length, between.before.length + other.length + 40, 'nothing of the file is cut: the piece stays too');
  assert.match(between.health, /ENOSPC.*could not be cut off \(.*not the line.*\): it stays in the file/);
  const past = failed((write, text) => { write(`${text}{"more":1}`); throw full(); });
  assert.ok(past.now.startsWith(past.before) && past.now.endsWith('}\n{"more":1}'), 'the file grown past where the line ends is not cut');
  assert.match(past.health, /ENOSPC.*could not be cut off \(.*longer than.*\): it stays in the file/);
  const own = failed((write, text) => { write(text.slice(0, 40)); throw full(); });
  assert.equal(own.now, own.before, 'its own piece alone is cut, as before');
  assert.match(own.health, /ENOSPC/);
  assert.doesNotMatch(own.health, /could not be cut off/);
});

test('journal: a failed line whose cut back finds another writer\'s line in the file is a change outside the tower, as a look finds one — broken at the first line the tower did not write, why outside, told once; that line is marked on its page; no line is written in the run, so no seq is written twice — after a move aside too', (t) => {
  const real = fs.appendFileSync;
  /**
   * `n` lines (moved aside at maxBytes), then one whose write lands after another writer's whole line — sealed and
   * chained after the tower's head, as anything of the same user can (D6) — and stops part-way.
   */
  const foreign = ({ n = 2, maxBytes } = {}) => {
    const { open, state, file } = setup();
    const breaks = [];
    const j = open({ onBreak: (b) => breaks.push(b), ...(maxBytes ? { maxBytes } : {}) });
    const own = Array.from({ length: n }, () => j.append(body()));
    const other = sealLine(body('allow'), { seq: own.at(-1).seq + 1, prev: own.at(-1).h, at: T0 + 1, hash: sha256 });
    const mocked = t.mock.method(fs, 'appendFileSync', (f, text, o) => {
      real(f, `${JSON.stringify(other)}\n`, o);
      real(f, String(text).slice(0, 40), o);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    const line = j.append(body());
    mocked.mock.restore();
    return { j, own, other, line, breaks, state, file, health: state.writeHealth().lastError };
  };
  const a = foreign();
  assert.equal(a.line, null);
  assert.deepEqual([a.j.verify().ok, a.j.brokenAt(), a.j.verify().why, a.breaks], [false, 3, 'outside', [{ brokeAt: 3, why: 'outside' }]]);
  assert.match(a.health, /ENOSPC.*could not be cut off \(.*something else wrote to it\): it stays in the file.*changed by something other than the tower/);
  assert.doesNotMatch(a.health, /taken as the tower's own/);
  const page = a.j.page();
  assert.deepEqual(page.lines.map((l) => [l.seq, l.choice.action, l.after === true]), [[3, 'allow', true], [2, 'deny', false], [1, 'deny', false]], 'the other writer\'s line is shown, not vouched for');
  assert.equal(a.j.look(), false);
  assert.equal(a.j.append(body()), null, 'no line after one the tower did not write');
  assert.match(a.state.writeHealth().lastError, /something other than the tower/);
  const seqs = fs.readFileSync(a.file, 'utf8').split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x).seq; } catch { return 'piece'; } });
  assert.deepEqual(seqs, [1, 2, 3, 'piece'], 'seq 3 once: the other writer\'s');
  assert.equal(a.breaks.length, 1, 'told once');
  // The line failed in the new file the tower had just moved the full one aside for: broken at the other writer's
  // line, not at the first line of the file moved aside — those lines are the tower's own, and stay vouched for.
  const b = foreign({ n: 2, maxBytes: 1500 });
  assert.ok(fs.existsSync(path.join(b.state.pilotDir(P), 'journal-1.jsonl')), 'moved aside before the line');
  assert.deepEqual([b.j.brokenAt(), b.j.verify().why, b.breaks], [3, 'outside', [{ brokeAt: 3, why: 'outside' }]]);
  assert.equal(b.j.append(body()), null);
});

/** Counts the reads of the current file's bytes from now on: readFileSync of it, and readSync on a descriptor opened on it. */
function currentReads(t) {
  const opened = new Map();
  const [realOpen, realWhole, realPiece] = [fs.openSync, fs.readFileSync, fs.readSync];
  let count = 0;
  const current = (x) => path.basename((typeof x === 'number' ? opened.get(x) : String(x)) ?? '') === 'journal.jsonl';
  const mocks = [
    t.mock.method(fs, 'openSync', (...a) => { const fd = realOpen(...a); opened.set(fd, String(a[0])); return fd; }),
    t.mock.method(fs, 'readFileSync', (...a) => { if (current(a[0])) count += 1; return realWhole(...a); }),
    t.mock.method(fs, 'readSync', (...a) => { if (current(a[0])) count += 1; return realPiece(...a); }),
  ];
  return { count: () => count, done: () => mocks.forEach((m) => m.mock.restore()) };
}

test('journal: a current file larger than the most the tower can have written — its rollover size and one line of LINE_MAX — is not the tower\'s: never read, a break before its first line (unreadable), no line written in the run, nothing thrown', (t) => {
  const { open, state, file } = setup();
  open({ maxBytes: 1500 }).append(body());
  fs.truncateSync(file, 1500 + LINE_MAX + 1);              // sparse where the system makes it so
  const seen = currentReads(t);
  const k = open({ maxBytes: 1500 });
  const v = k.verify();
  const after = [k.look(), k.lines(), k.page(), k.head(), k.append(body()), k.look(), k.recent()];
  const reads = seen.count();
  seen.done();
  assert.deepEqual([v.ok, v.brokeAt, v.why, v.file], [false, 0, 'unreadable', null]);
  assert.deepEqual(after, [true, [], { lines: [], more: false, next: null }, null, null, true, []]);
  assert.equal(reads, 0, 'nothing of it is read');
  assert.match(state.writeHealth().lastError, /not written: the journal could not be read/);
  assert.equal(fs.statSync(file).size, 1500 + LINE_MAX + 1, 'and it is left as it is');
  const roomier = open({ maxBytes: 4000, readOnly: true });
  const r = roomier.verify();
  assert.deepEqual([r.ok, r.brokeAt, r.why, roomier.lines().length], [false, 2, 'parse', 1], 'the most is the journal\'s own: under a larger rollover size the same file is read — its zeros after the line are a break where they stand');
});

test('journal: a current file grown past the most the tower can have written while it runs is caught at the next look without being read — why outside, from its first line, told once; then nothing of it is read again, no line written, nothing thrown', (t) => {
  const { open, file } = setup();
  const breaks = [];
  const j = open({ maxBytes: 1500, onBreak: (b) => breaks.push(b) });
  j.append(body());
  j.append(body());
  fs.truncateSync(file, 1500 + LINE_MAX + 1);
  const seen = currentReads(t);
  const looks = [j.look(), j.look(), j.lines().length, j.page().lines.length, j.append(body()), j.look()];
  const reads = seen.count();
  seen.done();
  assert.deepEqual(looks, [false, false, 0, 0, null, false]);
  assert.equal(reads, 0, 'nothing of it is read');
  assert.deepEqual([j.brokenAt(), j.verify().why, breaks], [1, 'outside', [{ brokeAt: 1, why: 'outside' }]]);
});

/** A line of about `n` bytes: a body whose params carry that much. */
const bulky = (n) => lineBody({ kind: 'human', partition: P, actor: { kind: 'human', label: '페이지', runtime: null }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a-1' },
  situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'irreversible' } }, choice: { action: 'deny', params: { pad: 'x'.repeat(n) } }, impact: { reversible: false, sessions: ['s1'], spend: null } });

test('journal: no line takes the current file past the most a start reads — where the move aside is refused, a line that would is not written and health says why; once the move goes, lines go on', (t) => {
  const { open, state, file } = setup();
  const j = open({ maxBytes: 1500 });
  const busy = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' }); });
  const written = Array.from({ length: 5 }, () => j.append(bulky(300_000)));
  const health = state.writeHealth().lastError;
  busy.mock.restore();
  assert.deepEqual(written.map((l) => l?.seq ?? null), [1, 2, 3, null, null]);
  assert.ok(fs.statSync(file).size <= 1500 + LINE_MAX, String(fs.statSync(file).size));
  assert.match(health, /^pilot\/0a1b2c3d\/journal\.jsonl: not written: .*more than the \d+ bytes a start reads — it could not be moved aside first: EBUSY: resource busy or locked, rename$/, 'with why the move aside was refused, for what to clear');
  assert.equal(open({ maxBytes: 1500 }).verify().ok, true, 'the next start reads it');
  assert.equal(j.append(body()).seq, 4);
  assert.ok(fs.existsSync(path.join(state.pilotDir(P), 'journal-1.jsonl')));
});

test('journal: a check that throws is a journal that could not be read — a break before its first line, no line written, nothing thrown to health, a page or a line; a look or a read that throws later in the run is the same, told once', () => {
  const { open } = setup();
  const j = open();
  j.append(body());
  j.append(body());
  const k = open();
  k.remember = () => { throw new Error('the lines could not be kept'); };
  assert.deepEqual([k.verify().ok, k.brokenAt(), k.verify().why, k.brokenPlace()], [false, 0, 'unreadable', '*']);
  assert.deepEqual([k.head(), k.look(), k.append(body())], [null, true, null]);
  assert.doesNotThrow(() => [k.lines(), k.page(), k.recent()]);
  const breaks = [];
  const m = open({ onBreak: (b) => breaks.push(b) });
  assert.equal(m.verify().ok, true);
  m.asLeft = () => { throw new Error('the look failed'); };
  assert.equal(m.look(), false);
  assert.deepEqual([m.brokenAt(), m.verify().why, m.brokenPlace(), breaks], [0, 'unreadable', '*', [{ brokeAt: 0, why: 'unreadable', cause: 'fault' }]]);
  assert.deepEqual([m.look(), m.append(body())], [true, null]);
  const n = open({ onBreak: (b) => breaks.push(b) });
  n.verify();
  n.known = () => { throw new Error('the read failed'); };
  fs.appendFileSync(path.join(n.dir, 'journal.jsonl'), '\n');
  assert.doesNotThrow(() => n.lines());
  assert.deepEqual([n.brokenAt(), breaks.length], [0, 2]);
});

test('journal: a journal that could not be read says why (cause) — its account folder could not be listed, its current file is not one the tower reads, or a fault inside the tower — and no other break carries one', () => {
  const { open, state, file } = setup();
  const why = (k) => { const v = k.verify(); return [v.brokeAt, v.why, v.cause]; };
  assert.deepEqual(why(open()), [null, null, null]);
  fs.mkdirSync(path.dirname(state.pilotDir(P)), { recursive: true });
  fs.writeFileSync(state.pilotDir(P), 'no folder');
  assert.deepEqual(why(open()), [0, 'unreadable', 'folder'], 'the folder could not be listed');
  fs.rmSync(state.pilotDir(P));
  fs.mkdirSync(file, { recursive: true });
  assert.deepEqual(why(open()), [0, 'unreadable', 'file'], 'a folder where the current file should be');
  fs.rmSync(file, { recursive: true });
  open({ maxBytes: 1500 }).append(body());
  fs.truncateSync(file, 1500 + LINE_MAX + 1);
  assert.deepEqual(why(open({ maxBytes: 1500 })), [0, 'unreadable', 'file'], 'larger than the tower writes');
  fs.rmSync(file);
  const j = open();
  j.append(body());
  j.append(body());
  const thrown = open();
  thrown.remember = () => { throw new Error('the lines could not be kept'); };
  assert.deepEqual(why(thrown), [0, 'unreadable', 'fault'], 'a check that throws');
  const breaks = [];
  const looked = open({ onBreak: (b) => breaks.push(b) });
  looked.verify();
  looked.asLeft = () => { throw new Error('the look failed'); };
  looked.look();
  assert.deepEqual([why(looked), breaks], [[0, 'unreadable', 'fault'], [{ brokeAt: 0, why: 'unreadable', cause: 'fault' }]], 'a look that throws while the tower runs');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"action":"deny"', '"action":"allow"'));
  assert.deepEqual(why(open()), [1, 'hash', null], 'a break that is no unreadable journal carries no cause');
  const later = open();
  fs.renameSync(file, `${file}.kept`);
  fs.mkdirSync(file);
  later.markOpening();
  fs.rmSync(file, { recursive: true });
  fs.renameSync(`${file}.kept`, file);
  assert.deepEqual(why(later), [0, 'unreadable', 'file'], 'a current file that could not be read when the tower opened it, checked later');
});

test('journal: opened with the autopilot off (markOpening) and checked later, a journal that could not be read says its real cause — its account folder, where that is what could not be looked at (its name a file, or a folder the tower may not list), else its current file — and the break is told once, at the check, with that cause', (t) => {
  const { state, file } = setup();
  /** A journal marked at the opening, then checked: what the check found, and what was told after it. */
  const later = (spoil, undo = () => {}) => {
    spoil();
    const [checks, breaks] = [[], []];
    const j = new PilotJournal({ state, partition: P, onCheck: (c) => checks.push(c), onBreak: (b) => breaks.push(b) });
    j.markOpening();
    const v = j.verify();
    undo();
    return [[v.brokeAt, v.why, v.cause], checks.map((c) => [c.brokeAt, c.why, c.cause]), breaks];
  };
  const dir = state.pilotDir(P);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const asFile = later(() => fs.writeFileSync(dir, 'no folder'), () => fs.rmSync(dir));
  assert.deepEqual(asFile, [[0, 'unreadable', 'folder'], [[0, 'unreadable', 'folder']], []], 'the folder\'s name holds a file');
  // A folder the tower may not list or look into (chmod 000; the tests may run as a user the system lets through).
  fs.mkdirSync(dir, { recursive: true });
  const denied = (p) => { throw Object.assign(new Error(`EACCES: permission denied, '${p}'`), { code: 'EACCES' }); };
  const [realList, realLook] = [fs.readdirSync, fs.lstatSync];
  const shut = later(() => {
    t.mock.method(fs, 'readdirSync', (p, ...a) => (String(p) === dir ? denied(p) : realList(p, ...a)));
    t.mock.method(fs, 'lstatSync', (p, ...a) => (String(p).startsWith(`${dir}${path.sep}`) ? denied(p) : realLook(p, ...a)));
  }, () => t.mock.restoreAll());
  assert.deepEqual(shut, [[0, 'unreadable', 'folder'], [[0, 'unreadable', 'folder']], []], 'a folder that cannot be listed');
  const asFolder = later(() => fs.mkdirSync(file, { recursive: true }), () => fs.rmSync(file, { recursive: true }));
  assert.deepEqual(asFolder, [[0, 'unreadable', 'file'], [[0, 'unreadable', 'file']], []], 'a folder where the current file should be');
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

test('journal: a page goes from the newest back, by before and limit — before a place in the journal, the one a page names its lines by and goes on from (next), never a seq; who keeps people\'s lines; recent keeps those since a time, oldest first', () => {
  const { open, clock } = setup();
  const j = open();
  for (let i = 0; i < 5; i += 1) { clock.t = T0 + i * 1000; j.append(body()); }
  const top = j.page({ limit: 2 });
  assert.deepEqual([top.lines.map((l) => l.seq), top.more, top.lines.map((l) => l.place), top.next], [[5, 4], true, ['c1:4', 'c1:3'], 'c1:3'], 'the current file, whose first seq is 1: its lines from 0');
  assert.deepEqual([j.page({ before: 'c1:3', limit: 2 }).lines.map((l) => l.seq), j.page({ before: 'c1:1' }).lines.map((l) => l.seq), j.page({ before: 'c1:1' }).more], [[3, 2], [1], false]);
  assert.deepEqual([4, '4', 'x', 'c1:'].map((before) => j.page({ before }).lines.length), [5, 5, 5, 5], 'a seq, or anything else, is no place: the newest page');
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
  assert.deepEqual(j.verify(), { ok: true, head: null, brokeAt: null, why: null, lines: 0, file: null, cause: null });
  assert.deepEqual([j.head(), j.brokenAt(), j.page(), j.recent()], [null, null, { lines: [], more: false, next: null }, []]);
  assert.equal(fs.existsSync(path.join(state.home, 'pilot')), false, 'no folder until a line is written');
  fs.mkdirSync(file, { recursive: true });
  const k = open();
  assert.deepEqual([k.verify().ok, k.verify().brokeAt, k.verify().why, k.brokenAt()], [false, 0, 'unreadable', 0]);
});

test('journal: a file moved aside whose lines no longer read is a break at its first line, why parse, that file named; the head is still the current file\'s last line', () => {
  const { open, state } = setup();
  const j = open({ maxBytes: 1500 });
  const lines = Array.from({ length: 6 }, () => j.append(body()));
  const dir = state.pilotDir(P);
  const moved = movedFiles(dir).at(-1);
  const at = Number(moved.match(/\d+/)[0]);
  fs.writeFileSync(path.join(dir, moved), 'not a line\n');
  const k = open({ maxBytes: 1500 });
  assert.deepEqual([k.verify().ok, k.verify().why, k.brokenAt(), k.verify().file, k.head()], [false, 'parse', at, moved, { seq: 6, h: lines[5].h }]);
});

/**
 * Which file each read is of, from now on — told at the read: a number a file was opened under is given again once it
 * is closed. `whole`: what readFileSync read; `pieces`: what readSync read.
 */
function reads(t) {
  const opened = new Map();
  const [realOpen, realWhole, realPiece] = [fs.openSync, fs.readFileSync, fs.readSync];
  const of = (x) => path.basename((typeof x === 'number' ? opened.get(x) : String(x)) ?? '');
  const read = { whole: [], pieces: [] };
  const mocks = [
    t.mock.method(fs, 'openSync', (...a) => { const fd = realOpen(...a); opened.set(fd, String(a[0])); return fd; }),
    t.mock.method(fs, 'readFileSync', (...a) => { read.whole.push(of(a[0])); return realWhole(...a); }),
    t.mock.method(fs, 'readSync', (...a) => { read.pieces.push(of(a[0])); return realPiece(...a); }),
  ];
  const moved = (list) => list.filter((p) => /^journal-\d+\.jsonl$/.test(p));
  return {
    whole: () => moved(read.whole), pieces: () => moved(read.pieces),
    clear: () => { read.whole.length = 0; read.pieces.length = 0; },
    done: () => mocks.forEach((m) => m.mock.restore()),
  };
}

test('journal: the start check reads the current file and only the end of the newest file moved aside; the others are checked after (checkMoved) — each a piece at a time, oldest first, after a turn of the event loop, none held', async (t) => {
  const r = rolled();
  const seen = reads(t);
  const k = r.open({ maxBytes: 1500 });
  const ok = k.verify().ok;
  const atStart = [...new Set(seen.pieces())];
  seen.clear();
  const checking = k.checkMoved();
  const beforeTurn = seen.pieces().length;
  await checking;
  const after = [...new Set(seen.pieces())];
  const whole = seen.whole();
  seen.done();
  assert.equal(ok, true);
  assert.deepEqual(atStart, ['journal-11.jsonl'], 'at the start: the newest file\'s end, to go on from');
  assert.equal(beforeTurn, 0, 'nothing of them is read before the caller gets on');
  assert.deepEqual(after, movedFiles(r.dir), 'then each, oldest first');
  assert.deepEqual(whole, [], 'none is read whole');
  assert.deepEqual([k.verify().ok, k.lines().map((l) => l.seq)], [true, [13, 14]], 'what it holds is the current file');
});

test('journal: a line changed in a file moved aside is found by checkMoved — the break named by its seq, why hash, and that file, told once — and the next line still follows the last line as written', async () => {
  const r = rolled({ action: (seq) => (seq === 5 ? 'deny' : 'allow') });
  const f = path.join(r.dir, 'journal-5.jsonl');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"deny"', '"action":"allow"'));
  const breaks = [];
  const k = r.open({ maxBytes: 1500, onBreak: (b) => breaks.push(b) });
  assert.equal(k.verify().ok, true, 'not yet: the start check does not read it');
  await k.checkMoved();
  const v = k.verify();
  assert.deepEqual([v.ok, v.brokeAt, v.why, v.file], [false, 5, 'hash', 'journal-5.jsonl']);
  assert.deepEqual(breaks, [{ brokeAt: 5, why: 'hash', file: 'journal-5.jsonl' }]);
  await k.checkMoved();
  assert.equal(breaks.length, 1, 'checked once');
  assert.deepEqual(k.head(), { seq: 14, h: r.lines[13].h });
  const next = k.append(body());
  assert.deepEqual([next.seq, next.prev], [15, r.lines[13].h]);
});

test('journal: a file moved aside that is gone is a break where its lines should start, why missing, naming the file the chain picks up in (none for the current file) — the newest or all of them at the start, the oldest or one in the middle by checkMoved', async () => {
  for (const [gone, at, file, now] of [[['journal-11.jsonl'], 11, null, true], [null, 1, null, true], [['journal-1.jsonl'], 1, 'journal-3.jsonl', false], [['journal-7.jsonl'], 7, 'journal-9.jsonl', false]]) {
    const r = rolled();
    for (const g of gone ?? movedFiles(r.dir)) fs.rmSync(path.join(r.dir, g));
    const k = r.open({ maxBytes: 1500 });
    assert.equal(k.verify().ok, !now, `${(gone ?? ['all']).join(' ')}: at the start`);
    await k.checkMoved();
    const v = k.verify();
    assert.deepEqual([v.ok, v.brokeAt, v.why, v.file], [false, at, 'missing', file], (gone ?? ['all']).join(' '));
  }
});

test('journal: the link between the files is checked — a file whose first line follows another chain is a break there, why prev; one that starts again at a seq already used, why seq', async () => {
  const r = rolled();
  const f = path.join(r.dir, 'journal-7.jsonl');
  const [first, ...rest] = fs.readFileSync(f, 'utf8').trim().split('\n');
  const { h, prev, v, seq, at, ...fields } = JSON.parse(first);
  fs.writeFileSync(f, `${JSON.stringify(sealLine(fields, { seq, at, prev: 'f'.repeat(64), hash: utf16Hash }))}\n${rest.join('\n')}\n`);
  const k = r.open({ maxBytes: 1500 });
  await k.checkMoved();
  assert.deepEqual([k.verify().ok, k.brokenAt(), k.verify().why, k.verify().file], [false, 7, 'prev', 'journal-7.jsonl'], 'sealed well, chained elsewhere');
  const again = rolled();
  fs.copyFileSync(path.join(again.dir, 'journal-5.jsonl'), path.join(again.dir, 'journal-7.jsonl'));
  const w = again.open({ maxBytes: 1500 });
  await w.checkMoved();
  assert.deepEqual([w.verify().ok, w.brokenAt(), w.verify().why, w.verify().file], [false, 7, 'seq', 'journal-7.jsonl']);
  const whole = rolled().open({ maxBytes: 1500 });
  await whole.checkMoved();
  assert.deepEqual([whole.verify().ok, whole.brokenAt(), whole.verify().file, whole.head().seq], [true, null, null, 14], 'left as written, the whole chain holds');
});

test('journal: a file moved aside that cannot be read is a break where its lines should start, why unreadable, that file named — lines still follow the current file\'s last one; with no current file to go on from, no line is written in this run', async () => {
  const r = rolled();
  const f = path.join(r.dir, 'journal-7.jsonl');
  fs.rmSync(f);
  fs.mkdirSync(f);
  const k = r.open({ maxBytes: 1500 });
  await k.checkMoved();
  assert.deepEqual([k.verify().ok, k.brokenAt(), k.verify().why, k.verify().file], [false, 7, 'unreadable', 'journal-7.jsonl']);
  assert.equal(k.append(body())?.seq, 15, 'the head is the current file\'s');
  const lost = rolled();
  fs.rmSync(lost.file);
  fs.rmSync(path.join(lost.dir, 'journal-11.jsonl'));
  fs.mkdirSync(path.join(lost.dir, 'journal-11.jsonl'));
  const j = lost.open({ maxBytes: 1500 });
  assert.deepEqual([j.verify().ok, j.brokenAt(), j.verify().why, j.verify().file], [false, 11, 'unreadable', 'journal-11.jsonl'], 'the newest one: found at the start');
  assert.equal(j.append(body()), null, 'nothing to go on from: no line');
  assert.equal(fs.existsSync(lost.file), false);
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

test('journal: a line appended from outside while the tower runs is caught — still shown, the account broken at it, why outside, said once — and the tower writes no line after it, so no seq is written twice', () => {
  const { open, state, file } = setup();
  const breaks = [];
  const j = open({ onBreak: (b) => breaks.push(b) });
  j.append(body('deny'));
  const last = j.append(body('deny'));
  // Sealed and chained as the tower would: anything of the same user can (D6).
  const forged = sealLine(body('allow'), { seq: last.seq + 1, prev: last.h, at: T0 + 1, hash: sha256 });
  fs.appendFileSync(file, `${JSON.stringify(forged)}\n`);
  assert.deepEqual(j.lines().map((l) => [l.seq, l.choice.action]), [[1, 'deny'], [2, 'deny'], [3, 'allow']], 'still shown');
  assert.deepEqual([j.verify().ok, j.brokenAt(), j.verify().why], [false, 3, 'outside']);
  assert.deepEqual(breaks, [{ brokeAt: 3, why: 'outside' }]);
  assert.equal(j.append(body('deny')), null, 'no line after one the tower did not write');
  assert.match(state.writeHealth().lastError, /pilot\/0a1b2c3d\/journal\.jsonl: .*something other than the tower/);
  assert.deepEqual(seqsOf(file), [1, 2, 3]);
  fs.appendFileSync(file, `${JSON.stringify(sealLine(body('allow'), { seq: 4, prev: forged.h, at: T0 + 2, hash: sha256 }))}\n`);
  j.lines();
  j.look();
  assert.equal(breaks.length, 1, 'said once');
  assert.deepEqual(j.head(), { seq: 2, h: last.h }, 'the head is the tower\'s own last line');
});

test('journal: look catches a line appended from outside with no page read and no line written; a file as the tower left it, or only touched, is no break', () => {
  const { open, file } = setup();
  const breaks = [];
  const j = open({ onBreak: (b) => breaks.push(b) });
  j.append(body());
  assert.equal(j.look(), true);
  const later = new Date(T0 + 86_400_000);
  fs.utimesSync(file, later, later);
  assert.equal(j.look(), true, 'touched: the same lines');
  const two = j.append(body());
  assert.ok(two, 'and the next line is written');
  fs.appendFileSync(file, `${JSON.stringify(sealLine(body('allow'), { seq: 3, prev: two.h, at: T0, hash: sha256 }))}\n`);
  assert.equal(j.look(), false);
  assert.deepEqual([j.brokenAt(), j.verify().why, breaks], [3, 'outside', [{ brokeAt: 3, why: 'outside' }]]);
  assert.equal(open({ readOnly: true }).look(), true, 'a read-only journal writes nothing, so nothing is outside it');
});

test('journal: a line taken away while the tower runs is caught — broken at the first line gone, why outside — and no line is written after it', () => {
  const { open, file } = setup();
  const j = open();
  [j.append(body()), j.append(body()), j.append(body())];
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').trim().split('\n').slice(0, 2).join('\n')}\n`);
  assert.equal(j.append(body()), null);
  assert.deepEqual([j.brokenAt(), j.verify().why, seqsOf(file), j.lines().map((l) => l.seq)], [3, 'outside', [1, 2], [1, 2]]);
  const gone = setup();
  const k = gone.open();
  k.append(body());
  fs.rmSync(gone.file);
  assert.deepEqual([k.look(), k.brokenAt(), k.verify().why, k.append(body()), fs.existsSync(gone.file)], [false, 1, 'outside', null, false], 'the file taken away whole');
});

test('journal: a line changed in place while the tower runs is caught where it changed; a change further up later moves the break up, never down', () => {
  const { open, file } = setup();
  const breaks = [];
  const j = open({ onBreak: (b) => breaks.push(b) });
  for (let i = 0; i < 3; i += 1) j.append(body('deny'));
  const edit = (seq) => {
    const texts = fs.readFileSync(file, 'utf8').split('\n');
    const i = texts.findIndex((x) => x.includes(`"seq":${seq},`));
    texts[i] = texts[i].replace('"action":"deny"', '"action":"wait"');      // the same size, its h left as it was
    fs.writeFileSync(file, texts.join('\n'));
    const later = new Date(T0 + seq * 86_400_000);
    fs.utimesSync(file, later, later);
  };
  edit(2);
  assert.deepEqual([j.look(), j.brokenAt(), j.verify().why], [false, 2, 'outside']);
  edit(3);
  j.lines();
  assert.equal(j.brokenAt(), 2, 'not down');
  edit(1);
  j.lines();
  assert.deepEqual([j.brokenAt(), breaks.length], [1, 1], 'up, and not said again');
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

test('journal: a journal that could not be read at the start gets no line for the rest of the run, even once it reads — the decision stands, the break stays, its lines are shown, and the next start checks it again', (t) => {
  const { open, state, file } = setup();
  const j = open();
  const two = [j.append(body()), j.append(body())];
  const eio = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }); });
  const k = open();
  const [why, refused] = [k.verify().why, k.append(body())];
  eio.mock.restore();
  assert.deepEqual([why, refused, seqsOf(file)], ['unreadable', null, [1, 2]]);
  assert.equal(k.append(body()), null, 'it reads now, and still no line follows a chain the start did not check');
  assert.deepEqual([seqsOf(file), k.brokenAt(), k.verify().why], [[1, 2], 0, 'unreadable']);
  assert.match(state.writeHealth().lastError, /pilot\/0a1b2c3d\/journal\.jsonl: .*could not be read when the tower started/);
  assert.deepEqual(k.lines().map((l) => l.seq), [1, 2], 'shown, every one at or after the break');
  const next = open().append(body());
  assert.deepEqual([next.seq, next.prev], [3, two[1].h], 'the next start checks it and goes on');
});

test('journal: a journal that could not be read at the start and is swapped while the tower runs for a chain made up from 64 zeros is not taken up — no line follows it', () => {
  const { open, file } = setup();
  const first = open();
  first.append(body('deny'));
  first.append(body('deny'));
  fs.renameSync(file, `${file}.real`);
  fs.mkdirSync(file);
  const k = open();
  assert.deepEqual([k.verify().brokeAt, k.verify().why], [0, 'unreadable']);
  fs.rmdirSync(file);
  const a = sealLine(body('allow'), { seq: 1, prev: GENESIS, at: T0 });
  const b = sealLine(body('allow'), { seq: 2, prev: a.h, at: T0 + 1 });
  fs.writeFileSync(file, `${JSON.stringify(a)}\n${JSON.stringify(b)}\n`);
  assert.equal(k.append(body('deny')), null);
  assert.deepEqual([seqsOf(file), k.brokenAt(), k.verify().why], [[1, 2], 0, 'unreadable']);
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

test('journal: a line nested deeper than a line may be is no line — its page leaves it out and can still be written out; the chain names the break', () => {
  const { open, file } = setup();
  open().append(body());
  const depth = 200_000;
  fs.appendFileSync(file, `{"v":1,"seq":2,"at":${T0},"prev":"x","h":"y","kind":"human","actor":{"kind":"human","label":"page"},"choice":{"action":"allow","params":{}},"situation":{"facts":{"rule":"rm-rf","x":${'['.repeat(depth)}${']'.repeat(depth)}}}}\n`);
  const k = open();
  assert.deepEqual([k.verify().brokeAt, k.verify().why], [2, 'prev']);
  assert.deepEqual(k.page().lines.map((l) => l.seq), [1]);
  assert.doesNotThrow(() => JSON.stringify(k.page()));
});

const HOUR = 3_600_000;
/** Which file each open is of, from now on, by its name. */
function opens(t) {
  const names = [];
  const real = fs.openSync;
  const m = t.mock.method(fs, 'openSync', (...a) => { names.push(path.basename(String(a[0]))); return real(...a); });
  return { names, done: () => m.mock.restore() };
}

test('journal: a page reads on into the files moved aside, newest first, as far as it needs — [더 보기] reaches the first line — and says whether more is there', (t) => {
  const r = rolled();
  const k = r.open({ maxBytes: 1500 });
  k.verify();
  assert.deepEqual([k.page({ limit: 3 }).lines.map((l) => l.seq), k.page({ limit: 3 }).more], [[14, 13, 12], true]);
  const seen = [];
  for (let before = null; ;) {
    const p = k.page({ before, limit: 4 });
    seen.push(...p.lines.map((l) => l.seq));
    if (!p.more) break;
    before = p.next;
  }
  assert.deepEqual(seen, Array.from({ length: 14 }, (_, i) => 14 - i));
  assert.deepEqual([k.page({ before: '3:0' }).lines.map((l) => l.seq), k.page({ before: '3:0' }).more], [[2, 1], false], 'before the first line of journal-3: journal-1');
  const places = k.page({ limit: 14 });
  assert.deepEqual([places.lines.map((l) => l.place), places.next], [['c13:1', 'c13:0', '11:1', '11:0', '9:1', '9:0', '7:1', '7:0'], '7:0'], 'each line\'s place: the current file (first seq 13) and the three files moved aside a page reads at most');
  const o = opens(t);
  const back = k.page({ before: 'c13:0', limit: 2 });
  o.done();
  assert.deepEqual([back.lines.map((l) => l.seq), back.more], [[12, 11], true]);
  assert.deepEqual(o.names, ['journal-11.jsonl', 'journal-9.jsonl'], 'the files it needs and no other: the one the page ends in, and the one that says there is more');
  assert.deepEqual(k.lines().map((l) => l.seq), [13, 14], 'what it holds is still the current file alone');
});

test('journal: a page reads at most three files moved aside — where they hold too few of its lines it says there is more, with the seq to go on from (next), and paging on from there reaches the first line; a full page\'s next is its last line', (t) => {
  const towerLine = () => lineBody({ kind: 'gauge', partition: P, actor: { kind: 'tower' }, choice: { action: 'lower', params: {} } });
  const r = rolled({ n: 40, make: (seq) => (seq <= 2 ? body('deny') : towerLine()) });
  const k = r.open({ maxBytes: 1500 });
  k.verify();
  const moved = movedFiles(r.dir);
  assert.ok(moved.length >= 6, moved.join(' '));
  const first = Number(moved.at(-3).match(/\d+/)[0]);
  const o = opens(t);
  const page = k.page({ who: 'human', limit: 5 });
  o.done();
  assert.deepEqual(o.names.filter((n) => /^journal-\d+\.jsonl$/.test(n)), moved.slice(-3).reverse(), 'the three newest, newest first, and no more');
  assert.deepEqual([page.lines, page.more, page.next], [[], true, `${first}:0`], 'none of people\'s yet: more, from the first line of the oldest file it read');
  const seen = [];
  let requests = 1;
  for (let before = page.next; ;) {
    const o2 = opens(t);
    const p = k.page({ who: 'human', limit: 5, before });
    o2.done();
    assert.ok(o2.names.filter((n) => /^journal-\d+\.jsonl$/.test(n)).length <= 3, o2.names.join(' '));
    if (before.endsWith(':0')) assert.ok(!o2.names.includes(`journal-${before.slice(0, -2)}.jsonl`), `below journal-${before}: that file is not read again`);
    requests += 1;
    seen.push(...p.lines.map((l) => l.seq));
    if (!p.more) break;
    before = p.next;
  }
  assert.deepEqual(seen, [2, 1]);
  assert.ok(requests >= Math.ceil(moved.length / 3), String(requests));
  const all = k.page({ limit: 3 });
  assert.deepEqual([all.more, all.next], [true, all.lines.at(-1).place]);
  assert.deepEqual([k.page({ before: '1:1' }).more, k.page({ before: '1:1' }).next], [false, null]);
});

test('journal: the tally counts the lines of every file whose time falls in the window — and opens a file whose lines all fall outside it only to read its first and last line', (t) => {
  const r = rolled({ at: (seq) => T0 + seq * HOUR });
  const k = r.open({ maxBytes: 1500 });
  const all = k.lines();
  const o = opens(t);
  const tally = k.tallyOver(all, { since: T0 + 6.5 * HOUR, until: T0 + 20 * HOUR });
  o.done();
  assert.deepEqual([tally.lines, tally.human, tally.byAction], [8, 8, { deny: 8 }], 'seqs 7 to 14');
  const count = (name) => o.names.filter((n) => n === name).length;
  assert.deepEqual(['journal-1.jsonl', 'journal-3.jsonl', 'journal-5.jsonl'].map(count), [1, 1, 1], 'before the window: its ends only');
  assert.deepEqual(['journal-7.jsonl', 'journal-9.jsonl', 'journal-11.jsonl'].map(count), [2, 2, 2], 'in the window: its ends, then its lines');
  assert.deepEqual(k.tallyOver(all, { since: T0 }), k.tallyOver(all, { since: T0, until: Infinity }));
  assert.equal(k.tallyOver(all, { since: T0 }).lines, 14);
});

// ── what the tower moves aside itself, and what it reads of the files moved aside while it runs ──────────────────

/** Lines appended until the journal moves its current file aside once more; the lines appended. */
function rollOnce(j, dir, make = () => body()) {
  const before = movedFiles(dir).length;
  const out = [];
  for (let i = 0; i < 40 && movedFiles(dir).length === before; i += 1) out.push(j.append(make()));
  assert.equal(movedFiles(dir).length, before + 1, 'it moved a file aside');
  return out;
}

test('journal: what the tower moves aside itself in this run is no break — checkMoved begun after it (the policy turned on later) walks only the files that were there at the start', async () => {
  for (const n of [5, 14]) {
    const r = rolled({ n });
    const breaks = [];
    const k = r.open({ maxBytes: 1500, onBreak: (b) => breaks.push(b) });
    assert.equal(k.verify().ok, true);
    rollOnce(k, r.dir);
    rollOnce(k, r.dir);
    await k.checkMoved();
    assert.deepEqual([k.verify().ok, k.brokenAt(), breaks], [true, null, []], `${n} lines from the earlier run`);
  }
});

test('journal: a file moved aside planted while the tower runs is caught before it is read — its lines are still read, the account broken where they start (why outside, that file named), told once', async () => {
  const r = rolled();
  const breaks = [];
  const k = r.open({ maxBytes: 1500, onBreak: (b) => breaks.push(b) });
  await k.checkMoved();
  let prev = GENESIS;
  const planted = [1, 2, 3].map((seq) => { const l = sealLine(body('allow'), { seq, prev, at: T0, hash: utf16Hash }); prev = l.h; return JSON.stringify(l); });
  fs.writeFileSync(path.join(r.dir, 'journal-999999.jsonl'), `${planted.join('\n')}\n`);
  const page = k.page({ limit: 200 });
  assert.ok(page.lines.some((l) => l.choice.action === 'allow'), 'still shown');
  assert.deepEqual([k.verify().ok, k.brokenAt(), k.verify().why, k.verify().file], [false, 1, 'outside', 'journal-999999.jsonl'], 'broken where its lines start: every one of them is at or after the break');
  assert.deepEqual(breaks, [{ brokeAt: 1, why: 'outside', file: 'journal-999999.jsonl' }]);
  k.page({ limit: 200 });
  k.tallyOver(k.lines(), {});
  assert.equal(breaks.length, 1, 'told once');
});

test('journal: a file moved aside changed or taken away while the tower runs is caught before the tally or the search reads it — why outside, that file named; one only touched, or one the tower moved aside itself, is not', async () => {
  const r = rolled({ action: (seq) => (seq === 2 ? 'deny' : 'allow') });
  const breaks = [];
  const k = r.open({ maxBytes: 1500, onBreak: (b) => breaks.push(b) });
  await k.checkMoved();
  const touched = path.join(r.dir, 'journal-9.jsonl');
  const later = new Date(T0 + 86_400_000);
  fs.utimesSync(touched, later, later);
  rollOnce(k, r.dir);
  k.tallyOver(k.lines(), {});
  k.page({ limit: 200 });
  assert.deepEqual([k.brokenAt(), breaks], [null, []], 'a touch, and the tower\'s own move aside, are no change');
  const f = path.join(r.dir, 'journal-1.jsonl');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"deny"', '"action":"wait"'));
  fs.utimesSync(f, later, later);
  k.tallyOver(k.lines(), {});
  assert.deepEqual([k.brokenAt(), k.verify().why, k.verify().file, breaks], [1, 'outside', 'journal-1.jsonl', [{ brokeAt: 1, why: 'outside', file: 'journal-1.jsonl' }]], 'edited in place, the same size');
  const gone = rolled();
  const told = [];
  const g = gone.open({ maxBytes: 1500, onBreak: (b) => told.push(b) });
  await g.checkMoved();
  fs.rmSync(path.join(gone.dir, 'journal-5.jsonl'));
  g.lastWhere(() => false);
  assert.deepEqual([g.brokenAt(), g.verify().why, g.verify().file, told], [5, 'outside', 'journal-5.jsonl', [{ brokeAt: 5, why: 'outside', file: 'journal-5.jsonl' }]], 'taken away');
});

test('journal: checkMoved reads a file moved aside in bounded pieces — a line longer than LINE_MAX is never held whole, it is no line (parse) — and gives the event loop a turn inside a large file too', async (t) => {
  const r = rolled();
  const f = path.join(r.dir, 'journal-5.jsonl');
  fs.writeFileSync(f, 'x'.repeat(LINE_MAX + 3 * 64 * 1024));
  const k = r.open({ maxBytes: 1500 });
  k.verify();
  let biggest = 0;
  const real = Buffer.concat;
  const spy = t.mock.method(Buffer, 'concat', (list, ...rest) => { const out = real.call(Buffer, list, ...rest); biggest = Math.max(biggest, out.length); return out; });
  let turns = 0;
  let ticking = true;
  const tick = () => { if (!ticking) return; turns += 1; setImmediate(tick); };
  setImmediate(tick);
  await k.checkMoved();
  ticking = false;
  spy.mock.restore();
  assert.deepEqual([k.brokenAt(), k.verify().why, k.verify().file], [5, 'parse', 'journal-5.jsonl']);
  assert.ok(biggest <= LINE_MAX + 64 * 1024, `held at most ${biggest} bytes`);
  assert.ok(turns >= 8, `the event loop turned ${turns} times while it read ${movedFiles(r.dir).length} files`);
});

test('journal: a touch of the current file after a write that failed part-way is no break — the same size and the same tail are the same file', (t) => {
  const { open, file } = setup();
  const breaks = [];
  const j = open({ onBreak: (b) => breaks.push(b) });
  j.append(body());
  const real = fs.appendFileSync;
  const full = t.mock.method(fs, 'appendFileSync', (f, text, o) => { real(f, text.slice(0, 10), o); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); });
  assert.equal(j.append(body()), null);
  full.mock.restore();
  const later = new Date(T0 + 86_400_000);
  fs.utimesSync(file, later, later);
  assert.deepEqual([j.look(), j.brokenAt(), breaks], [true, null, []]);
  assert.ok(j.append(body()), 'and the next line is written');
});

/**
 * Three sealed "allow" lines from 64 zeros, then — where `link` — a copy of the real line the current file goes on from,
 * so that the start's link from the newest file's end holds: a file moved aside made to pass the start.
 */
function crafted(r, { link = true } = {}) {
  let prev = GENESIS;
  const out = [1, 2, 3].map((seq) => { const l = sealLine(body('allow'), { seq, prev, at: T0, hash: utf16Hash }); prev = l.h; return JSON.stringify(l); });
  const newest = movedFiles(r.dir).at(-1);
  if (link) out.push(fs.readFileSync(path.join(r.dir, newest), 'utf8').trim().split('\n').at(-1));
  return `${out.join('\n')}\n`;
}

test('journal: a file moved aside planted while no tower ran, numbered at or above the current file\'s first seq, is walked by checkMoved and found — the break where the chain should have gone on, that file named', async () => {
  for (const name of ['journal-999999.jsonl', 'journal-13.jsonl']) {
    const r = rolled();
    fs.writeFileSync(path.join(r.dir, name), crafted(r));
    const breaks = [];
    const k = r.open({ maxBytes: 1500, onBreak: (b) => breaks.push(b) });
    assert.equal(k.verify().ok, true, `${name}: it passes the start`);
    await k.checkMoved();
    assert.deepEqual([k.verify().ok, k.brokenAt(), k.verify().why, k.verify().file], [false, 13, 'seq', name], name);
    assert.deepEqual(breaks, [{ brokeAt: 13, why: 'seq', file: name }], name);
  }
});

test('journal: a file moved aside planted while the tower runs, at the current file\'s first seq, is caught before it is read — why outside, that file named', async () => {
  const r = rolled();
  const k = r.open({ maxBytes: 1500 });
  await k.checkMoved();
  fs.writeFileSync(path.join(r.dir, 'journal-13.jsonl'), crafted(r));
  k.page({ limit: 200 });
  assert.deepEqual([k.brokenAt(), k.verify().why, k.verify().file], [1, 'outside', 'journal-13.jsonl']);
});

test('journal: a file moved aside planted with lines numbered 0 or below breaks the journal at line 1 — never before the first line', async () => {
  const r = rolled();
  const k = r.open({ maxBytes: 1500 });
  await k.checkMoved();
  fs.writeFileSync(path.join(r.dir, 'journal-999999.jsonl'), `${JSON.stringify(sealLine(body('allow'), { seq: -5, prev: GENESIS, at: T0, hash: utf16Hash }))}\n`);
  k.page({ limit: 200 });
  assert.deepEqual([k.brokenAt(), k.verify().why], [1, 'outside']);
});

test('journal: a file moved aside numbered 0, planted while no tower ran and taken away while the tower runs, breaks the journal at line 1 both times — never before the first line', async () => {
  const r = rolled();
  fs.writeFileSync(path.join(r.dir, 'journal-0.jsonl'), `${JSON.stringify(sealLine(body('allow'), { seq: 0, prev: GENESIS, at: T0, hash: utf16Hash }))}\n`);
  const told = [];
  const k = r.open({ maxBytes: 1500, onBreak: (b) => told.push(b) });
  k.verify();
  await k.checkMoved();
  assert.equal(k.brokenAt(), 1);
  fs.rmSync(path.join(r.dir, 'journal-0.jsonl'));
  k.page({ limit: 5 });
  assert.equal(k.brokenAt(), 1);
  assert.deepEqual(told.at(-1), { brokeAt: 1, why: 'outside', file: 'journal-0.jsonl' });
  assert.ok(told.every((b) => b.brokeAt >= 1), JSON.stringify(told));
});

/** The page's timeline module (web/js/timeline.js), its browser globals stubbed as the page binds them. */
async function timelineJs() {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return import('../../web/js/timeline.js');
}
/** The page's rule for a line the chain does not vouch for (timeline.js). */
async function pageRule() {
  return (await timelineJs()).unvouched;
}
/** Every line of a journal, page after page as [더 보기] reads them, that the page shows as vouched for: seq:action. */
function vouchedOf(j, unvouched) {
  const part = { brokenAt: j.brokenAt() };
  const out = [];
  for (let before = null; ;) {
    const p = j.page({ limit: 200, before });
    out.push(...p.lines);
    if (!p.more) break;
    before = p.next;
  }
  return out.filter((l) => !unvouched(l, part)).map((l) => `${l.seq}:${l.choice.action}`);
}

test('journal: a line put in from outside while the tower runs carrying a seq lower than where it would go is not vouched for — the break is at the lowest seq of the lines the tower did not write, never below 1 — and the tower\'s lines before it, in their place, still are', async () => {
  const unvouched = await pageRule();
  for (const [seq, at, left] of [[2, 2, ['3:deny', '2:deny', '1:deny']], [0, 1, ['3:deny', '2:deny', '1:deny']]]) {
    const { open, file } = setup();
    const breaks = [];
    const j = open({ onBreak: (b) => breaks.push(b) });
    let last = null;
    for (let i = 0; i < 3; i += 1) last = j.append(body('deny'));
    fs.appendFileSync(file, `${JSON.stringify(sealLine(body('allow'), { seq, prev: last.h, at: T0, hash: utf16Hash }))}\n`);
    j.look();
    assert.deepEqual([j.brokenAt(), j.verify().why, breaks], [at, 'outside', [{ brokeAt: at, why: 'outside' }]], `seq ${seq}`);
    assert.deepEqual(vouchedOf(j, unvouched), left, `seq ${seq}: what the page shows vouched for`);
  }
});

test('journal: a line whose seq is below where its file starts is marked so on its page, whatever found the break — the chain does not vouch for it even where the break is after it', async () => {
  const unvouched = await pageRule();
  // Appended while no tower ran to a rolled journal's current file (from 13), chained to its last line: the chain breaks
  // where the next line should have been, after it.
  const r = rolled();
  fs.appendFileSync(r.file, `${JSON.stringify(sealLine(body('allow'), { seq: 2, prev: r.lines.at(-1).h, at: T0, hash: utf16Hash }))}\n`);
  const k = r.open({ maxBytes: 1500 });
  await k.checkMoved();
  assert.deepEqual([k.brokenAt(), k.verify().why], [15, 'seq']);
  const shown = k.page({ limit: 200 }).lines;
  assert.deepEqual(shown.filter((l) => l.below === true).map((l) => `${l.seq}:${l.choice.action}`), ['2:allow'], 'marked by the store, the only one');
  assert.ok(!vouchedOf(k, unvouched).includes('2:allow'), 'and the page does not show it vouched for');
  // A file moved aside planted while no tower ran holding a line of seq 0: below where any file starts.
  const z = rolled();
  fs.writeFileSync(path.join(z.dir, 'journal-0.jsonl'), `${JSON.stringify(sealLine(body('allow'), { seq: 0, prev: GENESIS, at: T0, hash: utf16Hash }))}\n`);
  const m = z.open({ maxBytes: 1500 });
  await m.checkMoved();
  assert.equal(m.brokenAt(), 1);
  assert.ok(!vouchedOf(m, unvouched).includes('0:allow'), 'seq 0');
});

/** Every line of a journal as [더 보기] reads them: the newest page, then each page on from where the last goes on (nextBefore, olderOnto). */
function walked(tl, j, limit = 100) {
  let shown = { partition: P, ...j.page({ limit }) };
  for (let k = 0; shown.more && k < 10_000; k += 1) {
    const after = tl.nextBefore(shown);
    shown = tl.olderOnto(shown, { partition: P, ...j.page({ limit, before: after }) }, after);
  }
  return shown.lines;
}
/** Each line walked as seq:action, with '!' where the page says the chain does not vouch for it. */
const marks = (tl, lines) => lines.map((l) => `${l.seq}:${l.choice.action}${tl.unvouched(l) ? '!' : ''}`);
/**
 * Ten lines of the tower's (journal-1, 3, 5, 7 and the current file from 9 when `rolledAt`), changed while no tower ran
 * by `change`, then opened as the tower opens a journal with the autopilot on, the files moved aside checked.
 */
async function changedOff(change, { rolledAt = false } = {}) {
  const s = setup();
  const o = rolledAt ? { maxBytes: 1500 } : {};
  const pre = s.open(o);
  const own = Array.from({ length: 10 }, () => pre.append(body('deny')));
  const dir = s.state.pilotDir(P);
  const sealed = (seq, prev) => JSON.stringify(sealLine(body('allow'), { seq, prev, at: T0, hash: utf16Hash }));
  const putAfter = (f, k, text) => { const texts = fs.readFileSync(f, 'utf8').trim().split('\n'); texts.splice(k, 0, text); fs.writeFileSync(f, `${texts.join('\n')}\n`); };
  change({ ...s, dir, own, sealed, putAfter });
  const j = s.open(o);
  j.verify();
  await j.checkMoved();
  return { ...s, j, dir, own };
}
const honest = (from, to, mark = '') => Array.from({ length: from - to + 1 }, (_, i) => `${from - i}:deny${mark}`);

test('journal: a break in the current file stays where it is when the tower moves that file aside — its place then names the file moved aside, its lines keep their marks, and the lines after it in the new file are marked too', async () => {
  const tl = await timelineJs();
  const s = setup();
  const w = s.open();
  for (let i = 0; i < 4; i += 1) w.append(body());
  fs.writeFileSync(s.file, fs.readFileSync(s.file, 'utf8').replace(/("seq":3,[^\n]*?)"action":"deny"/, '$1"action":"wait"'));
  const k = s.open({ maxBytes: 1500 });
  assert.deepEqual([k.brokenAt(), k.verify().why, k.brokenPlace()], [3, 'hash', 'c1:2']);
  const before = walked(tl, k, 2);
  k.append(body('allow'));                                      // past the limit: the file is moved aside first
  assert.deepEqual(movedFiles(s.state.pilotDir(P)), ['journal-1.jsonl']);
  assert.deepEqual([k.brokenAt(), k.brokenPlace()], [3, '1:2']);
  assert.deepEqual([marks(tl, before), marks(tl, walked(tl, k, 2))], [['4:deny!', '3:wait!', '2:deny', '1:deny'], ['5:allow!', '4:deny!', '3:wait!', '2:deny', '1:deny']]);
  assert.deepEqual(walked(tl, k, 2).map((l) => l.place), ['c5:0', '1:3', '1:2', '1:1', '1:0']);
});

test('journal: a line the chain does not vouch for is marked by where it is in the journal — at or after the place the chain walk broke — whatever seq it carries: a line put in while no tower ran is marked even where its seq is below the break', async () => {
  const tl = await timelineJs();
  // A line of seq 5 appended, chained to line 10 — the walk breaks at it (seq 11 expected), its seq below that.
  const a = await changedOff(({ file, own, sealed }) => fs.appendFileSync(file, `${sealed(5, own[9].h)}\n`));
  assert.deepEqual([a.j.brokenAt(), a.j.verify().why], [11, 'seq']);
  assert.deepEqual(marks(tl, walked(tl, a.j)), ['5:allow!', ...honest(10, 1)], 'appended: the line put in, and none of the tower\'s before it');
  // The tower's own lines after it follow it (seq 6 on): they are after the break, and marked too.
  for (let i = 0; i < 3; i += 1) a.j.append(body('wait'));
  assert.deepEqual(marks(tl, walked(tl, a.j)), ['8:wait!', '7:wait!', '6:wait!', '5:allow!', ...honest(10, 1)], 'appended: the tower\'s lines after it');
  // A line of seq 5 put in after line 5, chained to it: the walk breaks there, and the lines after it are after the break.
  const b = await changedOff(({ file, own, sealed, putAfter }) => putAfter(file, 5, sealed(5, own[4].h)));
  assert.deepEqual(marks(tl, walked(tl, b.j)), [...honest(10, 6, '!'), '5:allow!', ...honest(5, 1)], 'put in after line 5');
  // Rolled, a line of seq 10 appended to the current file.
  const c = await changedOff(({ file, own, sealed }) => fs.appendFileSync(file, `${sealed(10, own[9].h)}\n`), { rolledAt: true });
  assert.deepEqual(marks(tl, walked(tl, c.j)), ['10:allow!', ...honest(10, 1)], 'rolled, appended');
  // Rolled, a line of seq 3 appended to journal-3.jsonl (lines 3 and 4): found by checkMoved, at its place there.
  const d = await changedOff(({ dir, own, sealed }) => fs.appendFileSync(path.join(dir, 'journal-3.jsonl'), `${sealed(3, own[3].h)}\n`), { rolledAt: true });
  assert.deepEqual([d.j.brokenAt(), d.j.verify().why, d.j.verify().file], [5, 'seq', 'journal-3.jsonl']);
  assert.deepEqual(marks(tl, walked(tl, d.j)), [...honest(10, 5, '!'), '3:allow!', ...honest(4, 1)], 'in a file moved aside');
  // As before: a line of seq 11 with a prev that is not line 10's.
  const e = await changedOff(({ file, sealed }) => fs.appendFileSync(file, `${sealed(11, '0'.repeat(64))}\n`));
  assert.deepEqual(marks(tl, walked(tl, e.j)), ['11:allow!', ...honest(10, 1)], 'a prev not line 10\'s');
  // Two lines put in, one after line 5 and one of seq 2 at the end; the tower's next line follows the last (seq 3).
  const f = await changedOff(({ file, own, sealed, putAfter }) => { putAfter(file, 5, sealed(5, own[4].h)); fs.appendFileSync(file, `${sealed(2, own[9].h)}\n`); });
  assert.deepEqual(marks(tl, walked(tl, f.j)), ['2:allow!', ...honest(10, 6, '!'), '5:allow!', ...honest(5, 1)], 'two put in');
  assert.equal(f.j.append(body('wait')).seq, 3);
  assert.deepEqual(marks(tl, walked(tl, f.j)).slice(0, 2), ['3:wait!', '2:allow!'], 'two put in: the tower\'s line after them');
  // The last line changed and sealed again as seq 3, in its place.
  const g = await changedOff(({ file, own, sealed }) => { const texts = fs.readFileSync(file, 'utf8').trim().split('\n'); texts[9] = sealed(3, own[8].h); fs.writeFileSync(file, `${texts.join('\n')}\n`); });
  assert.deepEqual(marks(tl, walked(tl, g.j)), ['3:allow!', ...honest(9, 1)], 'sealed again in its place');
  // A line of seq 5 chained to line 4, put in before the tower's line 5: it chains, and the tower's line 5 is where the
  // walk breaks — pushed aside, the chain does not vouch for it; the line put in reads as the tower's would (no key).
  const h = await changedOff(({ file, own, sealed, putAfter }) => putAfter(file, 4, sealed(5, own[3].h)));
  assert.deepEqual(marks(tl, walked(tl, h.j)), [...honest(10, 5, '!'), '5:allow', ...honest(4, 1)], 'it chains: the tower\'s line pushed aside');
  // Rolled, journal-1 and journal-3 each given a line of their own first seq at their end: the walk breaks in journal-1.
  const i = await changedOff(({ dir, own, sealed }) => { for (const k of [1, 3]) fs.appendFileSync(path.join(dir, `journal-${k}.jsonl`), `${sealed(k, own[k].h)}\n`); }, { rolledAt: true });
  assert.deepEqual([i.j.brokenAt(), i.j.verify().file], [3, 'journal-1.jsonl']);
  assert.deepEqual(marks(tl, walked(tl, i.j)), [...honest(10, 5, '!'), '3:allow!', '4:deny!', '3:deny!', '1:allow!', '2:deny', '1:deny'], 'two files moved aside');
});

test('journal: a chain that holds marks no line — the tower\'s own lines, its own moves aside and a start again, paged in any size', async () => {
  const tl = await timelineJs();
  const s = setup();
  const j = s.open({ maxBytes: 1500 });
  for (let i = 0; i < 20; i += 1) j.append(body(i % 3 ? 'deny' : 'allow'));
  await j.checkMoved();
  const k = s.open({ maxBytes: 1500 });
  await k.checkMoved();
  for (let i = 0; i < 20; i += 1) k.append(body('wait'));
  assert.ok(movedFiles(s.state.pilotDir(P)).length >= 15, 'moved aside many times');
  assert.equal(k.brokenAt(), null);
  for (const limit of [1, 7, 100]) {
    const lines = walked(tl, k, limit);
    assert.deepEqual(lines.map((l) => l.seq), Array.from({ length: 40 }, (_, n) => 40 - n), `limit ${limit}: every line once`);
    assert.deepEqual(lines.filter((l) => tl.unvouched(l)), [], `limit ${limit}: none marked`);
  }
});

test('journal: a page goes on from the place its last line is in the journal — the file and the line there, not its seq — so a line out of seq order skips no line and shows none twice, across the files moved aside', async () => {
  const tl = await timelineJs();
  const once = (lines, total) => {
    const hs = lines.map((l) => l.h);
    return [lines.length, new Set(hs).size, total];
  };
  // 300 lines; one of seq 5 appended while no tower ran; then 150 of the tower's own, which follow it (seq 6 to 155).
  const { open, file } = setup();
  const pre = open();
  let last = null;
  for (let i = 0; i < 300; i += 1) last = pre.append(body('deny'));
  fs.appendFileSync(file, `${JSON.stringify(sealLine(body('allow'), { seq: 5, prev: last.h, at: T0, hash: utf16Hash }))}\n`);
  const j = open();
  await j.checkMoved();
  for (let i = 0; i < 150; i += 1) j.append(body('wait'));
  const lines = walked(tl, j);
  assert.deepEqual(once(lines, 451), [451, 451, 451], 'every line once, at the page\'s own size');
  assert.deepEqual(lines.filter((l) => !tl.unvouched(l)).map((l) => l.choice.action), Array(300).fill('deny'), 'the 300 before it vouched for, and nothing after it');
  // The newest page read again after a new line keeps the pages read below it, each line once.
  j.append(body('wait'));
  const kept = tl.newestOnto({ partition: P, lines, more: false, next: null }, { partition: P, ...j.page({ limit: 100 }) });
  assert.deepEqual(once(kept.lines, 452), [452, 452, 452], 'the newest page onto the pages read');
  // Rolled or not, a line of seq 2 appended while no tower ran (and, unrolled, a line of seq 5 then three of the
  // tower's): every page size reaches every line once.
  const cases = {
    unrolled: await changedOff(({ file, own, sealed }) => fs.appendFileSync(file, `${sealed(2, own[9].h)}\n`)),
    rolled: await changedOff(({ file, own, sealed }) => fs.appendFileSync(file, `${sealed(2, own[9].h)}\n`), { rolledAt: true }),
    after: await changedOff(({ file, own, sealed }) => fs.appendFileSync(file, `${sealed(5, own[9].h)}\n`)),
  };
  for (let n = 0; n < 3; n += 1) cases.after.j.append(body('wait'));
  for (const [name, c] of Object.entries(cases)) {
    const total = name === 'after' ? 14 : 11;
    for (let limit = 1; limit <= 12; limit += 1) assert.deepEqual(once(walked(tl, c.j, limit), total), [total, total, total], `${name}, ${limit} a page`);
  }
});

/** A journal whose journal-1.jsonl is about `bytes` long, written whole as the tower would have: its chain whole. */
function bigFirst(bytes) {
  const s = setup();
  const dir = s.state.pilotDir(P);
  fs.mkdirSync(dir, { recursive: true });
  let prev = GENESIS;
  const first = [];
  let size = 0;
  let seq = 1;
  for (; size < bytes; seq += 1) {
    const text = `${JSON.stringify(sealLine(body('deny'), { seq, prev, at: T0 + seq, hash: utf16Hash }))}\n`;
    prev = JSON.parse(text).h;
    first.push(text);
    size += Buffer.byteLength(text);
  }
  fs.writeFileSync(path.join(dir, 'journal-1.jsonl'), first.join(''));
  const current = sealLine(body('deny'), { seq, prev, at: T0 + seq, hash: utf16Hash });
  fs.writeFileSync(s.file, `${JSON.stringify(current)}\n`);
  return { ...s, dir, f1: path.join(dir, 'journal-1.jsonl') };
}
/** Line `seq`'s action changed in place, the file's size and inode kept. */
function editInPlace(file, seq, to = 'pass') {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  const i = lines.findIndex((x) => x.includes(`"seq":${seq},`));
  lines[i] = lines[i].replace('"action":"deny"', `"action":"${to}"`);
  const fd = fs.openSync(file, 'r+');
  try { fs.writeSync(fd, Buffer.from(lines.join('\n')), 0, Buffer.byteLength(text), 0); } finally { fs.closeSync(fd); }
}

test('journal: a file moved aside changed while checkMoved is reading it is caught — how the file was is taken before the read and set beside how it is after', async (t) => {
  const b = bigFirst(600 * 1024);
  const breaks = [];
  const k = b.open({ maxBytes: JOURNAL_MAX_BYTES, onBreak: (x) => breaks.push(x) });
  k.verify();
  const { ino, size } = fs.statSync(b.f1);
  const real = fs.readSync;
  let armed = true;
  // Once the reader is past line 2 — a piece of the file's body, not the read of its last 64 KiB.
  t.mock.method(fs, 'readSync', function readSync(fd, buf, off, len, pos, ...rest) {
    if (armed && typeof pos === 'number' && pos >= 256 * 1024 && pos < size - 64 * 1024) {
      try { if (fs.fstatSync(fd).ino === ino) { armed = false; editInPlace(b.f1, 2); } } catch { /* another file */ }
    }
    return real.call(this, fd, buf, off, len, pos, ...rest);
  });
  await k.checkMoved();
  assert.equal(armed, false, 'the file was changed while it was read');
  assert.deepEqual([k.brokenAt(), k.verify().why, k.verify().file, breaks], [1, 'outside', 'journal-1.jsonl', [{ brokeAt: 1, why: 'outside', file: 'journal-1.jsonl' }]]);
});

test('journal: a file moved aside changed with its time put back is caught before it is read — its change time cannot be put back', async () => {
  const b = bigFirst(200 * 1024);
  const whole = T0 / 1000;                                     // a time in whole seconds: put back exactly
  fs.utimesSync(b.f1, whole, whole);
  const k = b.open({ maxBytes: JOURNAL_MAX_BYTES });
  await k.checkMoved();
  await new Promise((resolve) => setTimeout(resolve, 20));     // a change time the edit cannot share
  editInPlace(b.f1, 2);                                        // far from its end: its last 64 KiB as they were
  fs.utimesSync(b.f1, whole, whole);
  assert.equal(fs.statSync(b.f1).mtimeMs, T0, 'its time put back');
  k.page({ limit: 200 });
  assert.deepEqual([k.brokenAt(), k.verify().why, k.verify().file], [1, 'outside', 'journal-1.jsonl'], 'its time put back');
});

test('journal: a file the tower moved aside itself, its chain already broken, only touched, is no change — its bytes are the ones it moved aside', async () => {
  const { open, file } = setup();
  const w = open();
  for (let i = 0; i < 3; i += 1) w.append(body());
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/("seq":2,[^\n]*?)"action":"deny"/, '$1"action":"wait"'));
  const breaks = [];
  const own = open({ maxBytes: 1500, onBreak: (x) => breaks.push(x) });
  assert.deepEqual([own.brokenAt(), own.verify().why], [2, 'hash']);
  await own.checkMoved();
  const dir = path.dirname(file);
  while (!fs.existsSync(path.join(dir, 'journal-1.jsonl'))) own.append(body());
  const later = new Date(T0 + 86_400_000);
  fs.utimesSync(path.join(dir, 'journal-1.jsonl'), later, later);
  own.page({ limit: 200 });
  assert.deepEqual([own.brokenAt(), own.verify().why, breaks], [2, 'hash', []], 'touched, its own file: no change');
});

test('journal: what a page reads of the files moved aside is what it set beside how they were — a file planted between the two is not read until the next page, which catches it', async () => {
  const r = rolled();
  const k = r.open({ maxBytes: 1500 });
  await k.checkMoved();
  const real = k.watchMoved.bind(k);
  let planted = false;
  k.watchMoved = (...a) => {
    const out = real(...a);
    if (!planted) { planted = true; fs.writeFileSync(path.join(r.dir, 'journal-999999.jsonl'), crafted(r, { link: false })); }
    return out;
  };
  const first = k.page({ limit: 200 });
  assert.ok(!first.lines.some((l) => l.choice.action === 'allow'), 'not read by the page it was planted under');
  assert.equal(k.brokenAt(), null);
  const second = k.page({ limit: 200 });
  assert.ok(second.lines.some((l) => l.choice.action === 'allow'));
  assert.deepEqual([k.brokenAt(), k.verify().why, k.verify().file], [1, 'outside', 'journal-999999.jsonl']);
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
