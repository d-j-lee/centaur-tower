// The decision journal (D113): one file per account, <state>/pilot/<account>/journal.jsonl, the owner's alone, its lines
// chained by hash (src/core/pilot/record.js). The tower is its one writer. The hook never reads it, and nobody reads it
// as an order or a grant (D6).
//
// Not the state directory's appendLog: past 4 MiB that keeps only the newer half of a journal, and a chain cut at the
// front no longer verifies. Past JOURNAL_MAX_BYTES this file is moved aside whole, as journal-<its first seq>.jsonl, and
// the chain goes on in a new file whose first line points at the last line of the old one. No file moved aside is
// deleted or written over (how long they are kept is S75's question).
//
// The check runs once, before anything else is read or written, and reads no more than the start must: the whole
// current file, going on from the last line that reads at the end of the newest file moved aside. The files moved aside
// are checked after the tower listens (checkMoved): oldest first, one at a time with a turn of the event loop between
// them, a piece at a time with no line of theirs held, one chain from seq 1 and 64 zeros on into the current file's
// first line; a break found there is told then, so the start never waits on how many files are kept. A file gone shows
// as the next skipping ahead (`missing`). A break stands for as long as this store does (brokenAt); the next line follows
// the last line as written, broken or not, on a line of its own. When the current file could not be read at the check,
// or nothing is left to go on from, no line is written in this run, even once it reads: its chain was not checked, and
// a line after it would vouch for it. The next start checks it again. Where the check comes later than the tower's
// opening (the autopilot off at the start), the opening marks the files as they are, reading nothing of them
// (markOpening), and the first check sets them beside the mark (sinceOpening): the tower writes nothing before it, so a
// current file changed in any way (grown too) and a file moved aside planted, gone or changed were changed outside the
// tower, from their first line, and a current file that could not be read then stays unread for the run.
//
// The most the tower can have written to the current file is its rollover size and one line of LINE_MAX (`most`): no
// line is written that would take the file past it. A larger file is not the tower's, and nothing of it is read — its
// size is looked at first; one grown past it between that look and the read is read whole, then let go — so it is a
// current file that could not be read; found so while the tower runs, it is one changed outside it. A last line with no
// line break after it that does not read, shaped like one line the tower began writing (its opening at its start, no
// NUL, no more than LINE_MAX, its object not closed), is a write that stopped part-way (a full disk, a crash): it holds
// no decision, and the check cuts it off before it walks the chain, told with its length and hash (cutTorn). Any other
// last line that does not read, and a line that does not read with lines after it, is a break. A line of the tower's
// that fails part-way is cut back off the file there and then, where the file still ends in what it wrote; where it
// ends in what another writer put there, the file was changed outside the tower (below). A check, a look or a read that
// throws is a journal that could not be read (fault): nothing is thrown to health, a page or a person's decision.
//
// The tower is the one writer, so the current file should be as this store left it, and the store holds how it left it:
// its size, time and inode, the hash of its end, and its last line. A file only touched (its size, inode and end the
// same) is as it was. When the file is not — found by a look at each beat, by a page's read, before a line is written
// (the file's last line must be the store's own), or by a line that failed part-way whose cut back finds bytes after
// where the file ended that are not that line's — it is set beside the lines the store knows,
// and where they first differ (lines appended after the store's last, lines taken away or changed) the journal breaks,
// why 'outside': no line is written in this run, so none follows a line the tower did not write and no seq is written
// twice. Whoever opened the journal is told once (onBreak). What the chain cannot keep is a file written over or cut
// short while no tower runs, its chain computed again or a last line taken away: the files alone cannot tell (D92's
// kind of limit, as record.js says).
//
// A move aside the system refuses (on Windows, a file another program holds open) loses no line: the line goes into the
// current file, which grows past the limit, the refusal stands in the state's write health under its own name, and the
// next line tries again. No retry waits.
//
// The current file's lines that pages read are kept with the size and time of the file they came from, read again when
// either differs, and go on with each line this store appends. Each kept line is built from the text in the file and
// frozen whole, so nothing a caller does to a line it was given makes a page disagree with the file. A page, the tally
// and the search for a line read on into the files moved aside where they need to, one file at a time, and keep none of
// it; a page reads PAGE_FILES of them at most and says where the next goes on from. A page goes by where each line is in
// the journal — its file, and its place among that file's lines — never by the seq a line carries, which whoever wrote
// the line chose; so does what the chain vouches for: every line at or after the earliest place a break was found at
// (brokenPlace) is marked, whatever its seq, and none before it is (pageOver). Before any of them is read while
// the tower runs, each is set beside how the journal last saw it — at the check, when checkMoved read it, or as it moved
// it aside — and a file planted, taken away or changed (its size, inode or end; its times with its bytes no longer the
// ones it read) breaks the journal where its lines start, why 'outside', that file named (watchMoved).
//
// Nothing is made on disk until a line is written, and a read-only journal writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendOwnFile, readOwnFile, readOwnTail } from './state.js';
import { GENESIS, LINE_OPENING, sealLine, chainWalk, readLine, canonicalJson, tallier } from '../core/pilot/record.js';

/** Past this size the current file is moved aside before the next line. */
export const JOURNAL_MAX_BYTES = 8 * 1024 * 1024;
/** How much of a file is read at a time when it is read a piece at a time. */
const PIECE = 64 * 1024;
/** The longest line a file is read with a piece at a time: a longer one is let go as it is read, and is no line. */
export const LINE_MAX = 1024 * 1024;
/** How many pieces checkMoved reads before it gives the event loop a turn. */
const PIECES_PER_TURN = 4;
const DIR_MODE = 0o700;
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
/** A file moved aside: journal-<its first seq>.jsonl. */
const MOVED = /^journal-(\d+)\.jsonl$/;
/** Why no line is written in this run, as the state's write health says it. */
const HALTED = Object.freeze({
  unreadable: 'not written: the journal could not be read when the tower started, or by a look while it ran (or held nothing to go on from), so its chain was not checked; the next start checks it again',
  outside: 'not written: the file was changed by something other than the tower while it ran, and a line after that would vouch for what the tower did not write; the next start checks it again',
});
const PAGE_MAX = 200;
const PAGE_DEFAULT = 100;
/** How many files moved aside one page reads at most: past them it says there is more, and from where (next). */
export const PAGE_FILES = 3;

/**
 * SHA-256 of a text's UTF-16 code units, little-endian: the digest redact.js's sha256 gives, at node:crypto's speed.
 * @param {string} text @returns {string} 64 hex digits
 */
export function utf16Hash(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf16le')).digest('hex');
}

/** A file's text as its lines: the empty piece after its last line break is no line; a piece with none after it is one. */
function linesOf(text) {
  if (text === '') return [];
  const pieces = text.split('\n');
  if (pieces.at(-1) === '') pieces.pop();
  return pieces;
}
/** A line's text as JSON gives it back, or null where that is no object. */
function parsed(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
/** The {seq, h} a line carries, or null where it does not read. */
function headOf(text) {
  const line = parsed(text);
  return line && Number.isSafeInteger(line.seq) && typeof line.h === 'string' ? { seq: line.seq, h: line.h } : null;
}
// Where a line is in the journal: {n, index} — its file, a file moved aside by the first seq in its name (n) and the
// current file after them all (CURRENT), and its place among that file's lines that read (readLine's, as pages give
// them), from 0. The chain walks the files in that order, so a line is after a break when its place is.
/** The current file's n: after every file moved aside. */
const CURRENT = Infinity;
/** Before every line: a journal that could not be read, none of whose lines the chain vouches for. */
const EVERY = Object.freeze({ n: -Infinity, index: 0 });
/** The earlier of two places in the journal; null is none. */
const earliest = (a, b) => (a === null ? b : b === null ? a : b.n < a.n || (b.n === a.n && b.index < a.index) ? b : a);
/** Whether the line at (n, index) is at or after the place `p` (null: none is). */
const atOrAfter = (p, n, index) => p !== null && (n > p.n || (n === p.n && index >= p.index));
/**
 * A line's place as a page names it, and as `before`/`next` give it: 'c<key>:<index>' in the current file, whose first
 * seq is `key` (the name it is moved aside under, so a place in it still names its lines once it is), '<n>:<index>' in
 * journal-<n>.jsonl.
 */
const placeText = (current, n, index) => `${current ? 'c' : ''}${n}:${index}`;
const PLACE = /^(c?)(-?\d{1,16}):(\d{1,9})$/;
/** A place as placeText names it, read back: {current, n, index}; null where it is none. */
function placeOf(text) {
  const m = typeof text === 'string' ? PLACE.exec(text) : null;
  if (!m) return null;
  const [n, index] = [Number(m[2]), Number(m[3])];
  if (!Number.isSafeInteger(n) || (m[1] === '' && n < 0)) return null;
  return { current: m[1] === 'c', n, index };
}
/** How many of the first `count` texts are lines (readLine's): the place, among the lines pages give, of the text at `count`. */
function linesIn(texts, count) {
  let k = 0;
  for (let i = 0; i < count && i < texts.length; i += 1) if (readLine(parsed(texts[i]))) k += 1;
  return k;
}
/**
 * A page being filled from the newest line back: take each line in turn with where it is in the journal (its n, index,
 * place as the page names it, and `floor`, the seq its file starts at), and it says when the page is full and one more
 * line it would hold is there. Done, each line is a copy (frozen) carrying its `place`, marked `below: true` where its
 * seq is below its floor and `after: true` where it is at or after the place `broken`, where the chain broke: the chain
 * vouches for neither (the page's unvouched). The marks are set once the page is done, after whatever it read found.
 * @param {{limit?:number, who?:string|null}} [o]
 * @returns {{take:(line:object, at:{n:number, index:number, place:string, floor:number}) => boolean, next:string|null,
 *   done:(broken:{n:number, index:number}|null) => object[]}}
 */
function pager({ limit = PAGE_DEFAULT, who = null } = {}) {
  const n = Number.isFinite(limit) ? Math.min(PAGE_MAX, Math.max(1, Math.trunc(limit))) : PAGE_DEFAULT;
  const held = [];
  return {
    take(line, at) {
      if (who === 'human' && line.actor.kind !== 'human') return false;
      if (held.length === n) return true;
      held.push({ line, at });
      return false;
    },
    /** The place of the last line taken: where the next page goes on from. */
    get next() { return held.at(-1)?.at.place ?? null; },
    done: (broken) => held.map(({ line, at }) => frozen({
      ...line, place: at.place, ...(line.seq < Math.max(1, at.floor) ? { below: true } : {}), ...(atOrAfter(broken, at.n, at.index) ? { after: true } : {}),
    })),
  };
}
/**
 * A page of one file's lines from the newest back: those before the place `before` (one placeText names: a place in
 * this file, whose first seq is `key`; any other means none of them, being newer), people's alone when `who` is
 * 'human', `limit` of them (1–200, 100 unless it is a number), whether there are more, and the `before` to ask the next
 * page with (next: the last line's place; null where there is no more). Each line carries its place; one below `floor`,
 * the seq the file starts at (1 unless given), is marked `below`, and one at or after the place `broken` among them (none
 * unless given) `after`. Pure: lines a reader holds already are paged as PilotJournal#pageOver pages the current file's
 * before it reads on into the files moved aside.
 * @param {object[]} lines the file's lines, in file order (PilotJournal#lines)
 * @param {{before?:string|null, limit?:number, who?:string|null, key?:number, floor?:number, broken?:number|null}} [o]
 * @returns {{lines:object[], more:boolean, next:string|null}}
 */
export function pageOf(lines, o = {}) {
  const page = pager(o);
  const key = Number.isSafeInteger(o.key) ? o.key : 0;
  const floor = Number.isSafeInteger(o.floor) ? o.floor : 1;
  const broken = Number.isSafeInteger(o.broken) ? { n: CURRENT, index: o.broken } : null;
  const at = placeOf(o.before);
  const top = at === null ? lines.length : at.current && at.n === key ? Math.min(at.index, lines.length) : 0;
  for (let i = top - 1; i >= 0; i -= 1) {
    if (page.take(lines[i], { n: CURRENT, index: i, place: placeText(true, key, i), floor })) return { lines: page.done(broken), more: true, next: page.next };
  }
  return { lines: page.done(broken), more: false, next: null };
}
/**
 * A value frozen at every depth, without recursion: a line read from the file may be nested deeper than the stack goes.
 * @template T @param {T} value @returns {T}
 */
function frozen(value) {
  const stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) continue;
    Object.freeze(v);
    for (const item of Object.values(v)) stack.push(item);
  }
  return value;
}
/** Whether anything is at that name, a link included. */
function taken(file) {
  try { fs.lstatSync(file); return true; } catch (err) { if (err.code === 'ENOENT') return false; throw err; }
}
/** The lstat of what is at that name, null when nothing is, undefined when it cannot be looked at. */
function statOf(file) {
  try { return fs.lstatSync(file); } catch (err) { return err.code === 'ENOENT' ? null : undefined; }
}
/**
 * How a file is, with nothing of it read: there or not, its size, times (modified and changed) and inode — or that it
 * cannot be read (not a regular file, or no reading allowed), and why, as a journal that could not be read says it
 * (`cause`): 'folder' where what could not be looked at is the folder it is in (a name on its path holds a file:
 * ENOTDIR), else 'file'. What the opening marks a journal's files by.
 */
function openingMark(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) {
    if (err.code === 'ENOENT') return { there: false };
    return { unreadable: true, cause: err.code === 'ENOTDIR' ? 'folder' : 'file' };
  }
  if (!st.isFile()) return { unreadable: true, cause: 'file' };
  try { fs.accessSync(file, fs.constants.R_OK); } catch { return { unreadable: true, cause: 'file' }; }
  return { there: true, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
}
/** Whether a file's lstat is the one an opening mark took. */
const asOpened = (st, m) => !!st && st.isFile() && st.size === m.size && st.mtimeMs === m.mtimeMs && st.ctimeMs === m.ctimeMs && st.ino === m.ino;
/** The {seq, h} of the last line of these that reads, or null. */
function lastHead(texts) {
  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const head = headOf(texts[i]);
    if (head) return head;
  }
  return null;
}
/** The hash of a file's last PIECE bytes, or null where they cannot be read: what tells a touch from a change. */
function tailHashOf(file) {
  try {
    const tail = readOwnTail(file, PIECE);
    return tail === null ? null : crypto.createHash('sha256').update(tail.bytes).digest('hex');
  } catch { return null; }
}
/**
 * The current file as the journal left it: whether it was there, its size, times (modified, and changed: the one a user
 * cannot put back on POSIX systems) and inode, the hash of its end, and the {seq, h} of its last line that reads.
 */
function markOf(st, last, file) {
  return st ? { there: true, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, tail: file ? tailHashOf(file) : null, last }
    : { there: false, size: 0, mtimeMs: null, ctimeMs: null, ino: null, tail: null, last: null };
}
/** Whether a file's lstat (null: nothing there) is the one the journal left: its size, both times and inode. */
function asMarked(st, mark) {
  if (!st) return st === null && !mark.there;
  return mark.there && st.isFile() && st.size === mark.size && st.mtimeMs === mark.mtimeMs && st.ctimeMs === mark.ctimeMs && st.ino === mark.ino;
}
/** Whether two lines read (readLine's) say the same, field for field. */
const sameLine = (a, b) => a.seq === b.seq && a.h === b.h && canonicalJson(a) === canonicalJson(b);
/** Whether two heads are the same line, or both none. */
const sameHead = (a, b) => (a === null || b === null ? a === b : a.seq === b.seq && a.h === b.h);
/** The `at` of a line's text, or null. */
const atOf = (text) => { const at = parsed(text)?.at; return Number.isFinite(at) ? at : null; };
/**
 * The times of a file's first and last lines — one open, its first piece and its last — each null where it does not
 * read there. Throws as eachLine does.
 * @param {string} file @returns {{first:number|null, last:number|null}}
 */
function endsOf(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} is not a regular file`);
    const head = Buffer.alloc(Math.min(PIECE, st.size));
    const h = fs.readSync(fd, head, 0, head.length, 0);
    const cut = head.subarray(0, h).indexOf(0x0a);
    const first = cut === -1 && h < st.size ? null : atOf(head.subarray(0, cut === -1 ? h : cut).toString('utf8'));
    const start = Math.max(0, st.size - PIECE);
    const tail = Buffer.alloc(st.size - start);
    const pieces = linesOf(tail.subarray(0, fs.readSync(fd, tail, 0, tail.length, start)).toString('utf8'));
    if (start > 0) pieces.shift();          // the read began inside a line
    let last = null;
    for (let i = pieces.length - 1; i >= 0 && last === null; i -= 1) last = atOf(pieces[i]);
    return { first, last };
  } finally { fs.closeSync(fd); }
}
/**
 * A regular file read a piece at a time, each line handed to `fn` in order (step: one piece; false at the end): no more of
 * it is held than the line being read, and a line longer than LINE_MAX is let go as it is read and handed over empty —
 * no line. Opened as state.js opens its own files, so nothing else at that name is waited on or followed. The lines are
 * linesOf's: a line break never falls inside a character in UTF-8, so a line decoded alone reads as it does in the whole
 * text. Throws when the file is not a regular file or cannot be read.
 */
class PieceLines {
  /** @param {string} file @param {(text:string) => void} fn @param {crypto.Hash|null} [hash] fed every byte read */
  constructor(file, fn, hash = null) {
    this.fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
    try {
      if (!fs.fstatSync(this.fd).isFile()) throw new Error(`${file} is not a regular file`);
    } catch (err) { fs.closeSync(this.fd); throw err; }
    this.fn = fn;
    this.hash = hash;
    this.piece = Buffer.alloc(PIECE);
    this.at = 0;
    this.held = [];                      // the start of the line being read, copied out of earlier pieces
    this.size = 0;
    this.over = false;                   // the line being read is past LINE_MAX: what is read of it is let go
  }

  hold(bytes) {
    if (this.over) return;
    if (this.size + bytes.length > LINE_MAX) {
      this.held = [];
      this.size = 0;
      this.over = true;
      return;
    }
    this.held.push(bytes);
    this.size += bytes.length;
  }

  hand() {
    const text = this.over ? '' : Buffer.concat(this.held).toString('utf8');
    this.held = [];
    this.size = 0;
    this.over = false;
    this.fn(text);
  }

  step() {
    const n = fs.readSync(this.fd, this.piece, 0, PIECE, this.at);
    if (n === 0) {
      if (this.held.length > 0 || this.over) this.hand();
      return false;
    }
    this.at += n;
    this.hash?.update(this.piece.subarray(0, n));
    let from = 0;
    for (let i = this.piece.indexOf(0x0a); i !== -1 && i < n; i = this.piece.indexOf(0x0a, i + 1)) {
      this.hold(this.piece.subarray(from, i));
      this.hand();
      from = i + 1;
    }
    if (from < n) this.hold(Buffer.from(this.piece.subarray(from, n)));
    return true;
  }

  close() { fs.closeSync(this.fd); }
}
/** Hands each line of a regular file to `fn`, in order, a piece at a time (PieceLines). @param {string} file @param {(text:string) => void} fn */
function eachLine(file, fn) {
  const reader = new PieceLines(file, fn);
  try { while (reader.step()); } finally { reader.close(); }
}
/** linesIn of a file read a piece at a time, read no further than it must; 0 where it cannot be read (none of it then vouched for). */
function linesBefore(file, count) {
  let k = 0;
  let i = 0;
  try {
    const reader = new PieceLines(file, (text) => { if (i < count && readLine(parsed(text))) k += 1; i += 1; });
    try { while (i < count && reader.step()); } finally { reader.close(); }
  } catch { return 0; }
  return k;
}
/** A turn of the event loop. */
const turn = () => new Promise((resolve) => setImmediate(resolve));
const OPENING = Buffer.from(LINE_OPENING);
/**
 * Whether the bytes after a file's last line break are shaped like one line the tower began writing and stopped in: no
 * more than LINE_MAX of them, no NUL, beginning with the opening each of its lines begins with (or, fewer, with the start
 * of it), and the object it opens never closed — a whole line with more after it is not one, nor whole lines glued
 * together, the first of which closes. The opening further in is no sign of a second line: an object of the line's own
 * may be written so (a gauge line's sessions keyed v and seq). Read once, byte by byte. @param {Buffer} piece
 */
function begunLine(piece) {
  if (piece.length === 0 || piece.length > LINE_MAX || piece.includes(0)) return false;
  const head = piece.subarray(0, OPENING.length);
  if (!head.equals(OPENING.subarray(0, head.length))) return false;
  let depth = 0;
  let inString = false;
  for (let i = 0; i < piece.length; i++) {
    const b = piece[i];
    if (inString) {
      if (b === 0x5c) i++;                                   // \ : the next byte is escaped
      else if (b === 0x22) inString = false;
    } else if (b === 0x22) inString = true;
    else if (b === 0x7b || b === 0x5b) depth++;              // { [
    else if ((b === 0x7d || b === 0x5d) && --depth <= 0) return false;   // } ] : the line's own object closed
  }
  return true;
}
/**
 * Cuts a regular file back to `to` bytes: opened as state.js opens its own files (no link followed, nothing waited on)
 * and checked on the open descriptor — the same file (`ino`, where given), of `size` bytes (where given), and, where
 * `written` is given, ending in no more than the beginning of those bytes from `to` on: what one write that stopped
 * part-way leaves, and nothing another writer put there — and cut only where it is longer than `to`: a file found shorter
 * is not lengthened. Nothing there is nothing to cut. Throws where it cannot; where the file ends in other bytes than
 * those (another writer's), what it throws says so (`foreign`).
 * @param {string} file @param {number} to @param {{size?:number|null, ino?:number|null, written?:Buffer|null}} [o]
 */
function cutTo(file, to, { size = null, ino = null, written = null } = {}) {
  let fd;
  try { fd = fs.openSync(file, (written ? fs.constants.O_RDWR : fs.constants.O_WRONLY) | NONBLOCK | NOFOLLOW); } catch (err) { if (err.code === 'ENOENT') return; throw err; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} is not a regular file`);
    if (ino !== null && st.ino !== ino) throw new Error(`${file} is another file than the one written to`);
    if (size !== null && st.size !== size) throw new Error(`${file} changed since it was read`);
    if (written && st.size > to) {
      const foreign = (why) => Object.assign(new Error(why), { foreign: true });
      if (st.size - to > written.length) throw foreign(`${file} is ${st.size} bytes, longer than where the line would end (${to + written.length}): something else wrote to it`);
      const end = Buffer.alloc(st.size - to);
      if (fs.readSync(fd, end, 0, end.length, to) !== end.length || !end.equals(written.subarray(0, end.length))) {
        throw foreign(`${file} ends in other bytes than the line from ${to} on, not the line written alone: something else wrote to it`);
      }
    }
    if (st.size > to) fs.ftruncateSync(fd, to);
  } finally { fs.closeSync(fd); }
}
/**
 * How a file moved aside is, to set beside how it is later: its first seq (from its name), size, times (modified and
 * changed), inode; the hash of its end where `tail` or a digest is given; and the hash of all its bytes once they were
 * read (`digest`: then `read`).
 */
function movedMark(file, n, { tail = false, digest = null } = {}) {
  const st = statOf(file);
  return {
    n, size: st ? st.size : -1, mtimeMs: st ? st.mtimeMs : null, ctimeMs: st ? st.ctimeMs : null, ino: st ? st.ino : null,
    tail: tail || digest !== null ? tailHashOf(file) : null, read: digest !== null, digest,
  };
}
/** Whether two marks of a file are of the same bytes as far as a look and its end tell: size, times, inode, end. */
const sameMark = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.tail === b.tail;
/** The hash of all of a file's bytes, read a piece at a time; null where it cannot be read. */
function digestOf(file) {
  const hash = crypto.createHash('sha256');
  try {
    const reader = new PieceLines(file, () => {}, hash);
    try { while (reader.step()); } finally { reader.close(); }
  } catch { return null; }
  return hash.digest('hex');
}
/** The lowest of these seqs that is one (a safe integer), or null where none is. @param {Iterable<unknown>} seqs */
function lowestOf(seqs) {
  let low = null;
  for (const seq of seqs) if (Number.isSafeInteger(seq) && (low === null || seq < low)) low = seq;
  return low;
}
/** The lowest seq a line of a file carries, or null where none reads. */
function lowestSeq(file) {
  let low = null;
  try { eachLine(file, (text) => { low = lowestOf([low, parsed(text)?.seq]); }); } catch { /* none */ }
  return low;
}
/**
 * Where lines that are not the tower's break the journal: at `at`, where they start as it knew them, or at the lowest
 * seq any of them carries (`low`) where that is lower — the chain vouches for none of them, whatever seq they carry —
 * and never below 1: a break is at a line (0 is a journal that could not be read).
 */
const outsideFrom = (at, low) => Math.max(1, low === null || low === undefined ? at : Math.min(at, low));

export class PilotJournal {
  /**
   * @param {{state:import('./state.js').State, partition:string, clock?:() => number, readOnly?:boolean, maxBytes?:number,
   *   hash?:(text:string) => string, onBreak?:((b:{brokeAt:number, why:string, file?:string|null, cause?:string}) => void)|null,
   *   onCheck?:((found:{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, why:string|null, lines:number, file:string|null, cause:string|null}) => void)|null,
   *   onCut?:((cut:{file:string, bytes:number, sha256:string}) => void)|null}} o
   *   partition: an account id (State#pilotDir refuses any other name) · onBreak: told when a break is found after the
   *   start — once when the current file is found changed by something other than this journal while it runs (where the
   *   change starts, why 'outside'), once when checkMoved finds an earlier break in the files moved aside (and its file),
   *   once when a look or a read throws while it runs (0, 'unreadable', cause 'fault': fault) · onCheck: told once what
   *   the check found (verify), whenever it runs — whatever first reads the journal runs it · onCut: told once when the
   *   check cut off a last line cut short (cutTorn)
   */
  constructor({ state, partition, clock = Date.now, readOnly = false, maxBytes = JOURNAL_MAX_BYTES, hash = utf16Hash, onBreak = null, onCheck = null, onCut = null }) {
    this.state = state;
    this.partition = partition;
    this.dir = state.pilotDir(partition);
    this.file = path.join(this.dir, 'journal.jsonl');
    this.what = `pilot/${partition}/journal.jsonl`;
    this.clock = clock;
    this.readOnly = readOnly;
    this.maxBytes = maxBytes;
    // The most this journal can have written to its current file: past maxBytes the file is moved aside before the next
    // line, and append writes no line that would take it past this. A larger file is not the tower's, and is not read.
    this.most = maxBytes + LINE_MAX;
    this.hash = hash;
    this.onBreak = typeof onBreak === 'function' ? onBreak : null;
    this.onCheck = typeof onCheck === 'function' ? onCheck : null;
    this.onCut = typeof onCut === 'function' ? onCut : null;
    this.cut = null;         // the last line cut short that the check cut off: {file, bytes, sha256}
    this.faulted = false;    // a look or a read threw while the tower ran, and was told (fault)
    this.checked = null;     // what the check found, held
    this.broken = null;      // where in the journal ({n, index}) the lines the chain does not vouch for begin: the
                             // earliest place any break was found at, whatever seq the lines there carry
    this.halted = null;      // why no line is written in this run: 'unreadable' (a file could not be read at the check),
                             // 'outside' (the current file changed under it)
    this.top = null;         // the head: {seq, h} of the last line written or read
    this.first = null;       // the seq of the current file's first line: the name it is moved aside under
    this.base = 1;           // the seq the current file starts at by the chain: a line of it below is not where it goes
    this.cache = null;       // {size, mtimeMs, lines}: the current file's lines (readLine's) and the file they came from
    this.mark = markOf(null, null);   // the current file as this journal left it: at the check, then after each line
    this.vouched = null;     // once the file changed under it: the lines before the change, as they were
    this.firstText = null;   // the current file's first line as the check read it: where the files moved aside lead
    this.movedCheck = null;  // checkMoved's, once begun
    this.atStart = [];       // the files moved aside the check saw: the ones checkMoved walks
    this.movedSeen = new Map();  // name → how each file moved aside was when last seen (movedMark): at the check, by checkMoved, as moved aside here
    this.outsideFiles = new Set();   // the files moved aside found changed while the tower runs, each told once
    this.opening = null;     // how the files were at the opening, where the check comes later (markOpening)
    this.asideRefused = null;    // why the last move aside was refused, until one goes
  }

  /**
   * The files moved aside, oldest first: by the first seq in their names, as numbers. None when the folder is not
   * there; null when it cannot be listed.
   * @returns {{n:number, name:string}[]|null}
   */
  moved() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch (err) { return err.code === 'ENOENT' ? [] : null; }
    const out = [];
    for (const name of names) {
      const m = MOVED.exec(name);
      const n = m ? Number(m[1]) : NaN;
      if (Number.isSafeInteger(n)) out.push({ n, name });
    }
    return out.sort((a, b) => a.n - b.n);
  }

  /**
   * The current file's line texts, the lstat taken before they were read and the bytes read; `err` when the file cannot
   * be read, and when it is larger than the most this journal can have written (`most`) — that file is not the tower's:
   * the lstat says so before any of it is read, and a file grown past it between the lstat and the read is read whole,
   * then let go. Never throws.
   * @returns {{texts:string[], st:fs.Stats|null, bytes?:Buffer, err?:Error}}
   */
  readCurrent() {
    try {
      let st = null;
      try { st = fs.lstatSync(this.file); } catch (err) { if (err.code !== 'ENOENT') return { texts: [], st: null, err }; }
      if (st && st.isFile() && st.size > this.most) return { texts: [], st: null, err: this.tooLarge(st.size) };
      const bytes = readOwnFile(this.file);
      if (bytes === null) return { texts: [], st: null };
      if (bytes.length > this.most) return { texts: [], st: null, err: this.tooLarge(bytes.length) };
      return { texts: linesOf(bytes.toString('utf8')), st, bytes };
    } catch (err) { return { texts: [], st: null, err }; }
  }

  /** Why a current file of `size` bytes is not read. */
  tooLarge(size) {
    return new Error(`${this.file} is ${size} bytes, more than the ${this.most} the tower can have written (its rollover size of ${this.maxBytes} and one line of ${LINE_MAX}): it is not the tower's file, and is not read`);
  }

  /**
   * A read of the current file whose last line has no line break after it, does not read as JSON and is shaped like one
   * line the tower began writing (begunLine): a write that stopped part-way (a full disk, a crash). It never becomes
   * a line: before the check walks the chain, the file is cut back to the end of its last whole line, once, and the cut
   * is told to onCut and held for health (cutTail) — the file, how many bytes, their SHA-256: the only trace of a whole
   * line put behind a torn one from outside, with no line break after it, for it is cut with the piece. Anything
   * else there (zeros, whole lines glued, a line with more after it, a piece past LINE_MAX) is not cut: a break where it
   * stands, as any line that does not read. A read-only journal passes over a torn line and writes nothing.
   * It is not cut where the file changed since the opening marked it (that change is outside the tower's from the
   * file's first line, sinceOpening, and nothing is written to it in this run), nor where it changed since it was read
   * or cannot be cut — that failure in the state's write health: the piece is then what it always was, a break where it
   * stands. A line that does not read with lines after it is a break, and is never cut.
   * @param {{texts:string[], st:fs.Stats|null, bytes?:Buffer, err?:Error}} read
   * @returns the read as the check takes it: without the piece, `st` the file after the cut and `uncut` before it
   */
  cutTorn(read) {
    const bytes = read.bytes;
    if (read.err || !bytes || bytes.length === 0 || bytes[bytes.length - 1] === 0x0a) return read;
    try { JSON.parse(read.texts.at(-1)); return read; } catch { /* not a line: a write that stopped part-way, or a break */ }
    const whole = bytes.lastIndexOf(0x0a) + 1;
    if (!begunLine(bytes.subarray(whole))) return read;
    const kept = { ...read, texts: read.texts.slice(0, -1) };
    if (this.readOnly) return kept;
    const c = this.opening?.current;
    if (c && !(c.there && asOpened(read.st, c))) return read;
    try {
      cutTo(this.file, whole, { size: bytes.length, ino: read.st ? read.st.ino : null });
    } catch (err) {
      this.state.noteWrite(`${this.what} (cutting off a line cut short)`, err);
      return read;
    }
    const piece = bytes.subarray(whole);
    this.cut = Object.freeze({ file: this.what, bytes: piece.length, sha256: crypto.createHash('sha256').update(piece).digest('hex') });
    try { this.onCut?.({ ...this.cut }); } catch { /* the cut stands whoever was told */ }
    return { ...kept, st: statOf(this.file) ?? null, uncut: read.st };
  }

  /** The last line cut short that the check cut off (cutTorn), a copy — the file, its bytes, their SHA-256 — or null. */
  cutTail() {
    this.verify();
    return this.cut ? { ...this.cut } : null;
  }

  /** Keeps the lines of the texts read, frozen, with the size and time of the file they came from. @returns {object[]} */
  remember(st, texts) {
    const lines = texts.map((text) => readLine(parsed(text))).filter(Boolean).map(frozen);
    this.cache = st ? { size: st.size, mtimeMs: st.mtimeMs, lines } : null;
    return lines;
  }

  /**
   * The {seq, h} of the last line that reads at the end of a file moved aside (its last PIECE bytes): null where none
   * does there. Throws where the file cannot be read.
   */
  endOf(name) {
    const tail = readOwnTail(path.join(this.dir, name), PIECE);
    if (tail === null) throw new Error(`${path.join(this.dir, name)} is gone`);
    const pieces = linesOf(tail.bytes.toString('utf8'));
    if (tail.cut) pieces.shift();          // the read began inside a line
    return lastHead(pieces);
  }

  /**
   * Checks the chain as the tower starts, reading no more than it must before it listens: the whole current file, whose
   * lines are kept, going on from the last line that reads at the end of the newest file moved aside (from seq 1 and 64
   * zeros when nothing was moved aside). The files moved aside are checked after, a piece at a time (checkMoved). Says
   * what it found, the head, the current file's first seq, how it found the file, and the read error that leaves no
   * line to write after. A journal with no file is empty. A current file that cannot be read, or a folder that cannot be
   * listed, is a break before the first line (seq 0, 'unreadable'). Where the newest file moved aside cannot be read, or
   * no line reads at its end, the break is there, named ('unreadable', 'parse'); its lines are not this check's to read,
   * so the current file is read from its own first line — and with no line there, nothing is left to go on from.
   */
  check() {
    const moved = this.moved();
    const read = moved === null ? { texts: [], st: null, err: new Error(`${this.dir} cannot be listed`), cause: 'folder' } : this.cutTorn(this.readCurrent());
    // The current file goes on from the newest file moved aside — of those there at the opening, where the opening marked
    // them: one planted since is outside (sinceOpening), not a file to go on from.
    const known = this.opening?.moved;
    const newest = (known ? moved?.filter((f) => known.has(f.name)) : moved)?.at(-1) ?? null;
    let start = { prev: GENESIS, seq: 1, head: null };
    let lost = null;                        // the newest file moved aside: why it cannot be gone on from
    if (newest) {
      try {
        const head = this.endOf(newest.name);
        if (head) start = { prev: head.h, seq: head.seq + 1, head };
        else lost = { why: 'parse', err: null };
      } catch (err) { lost = { why: 'unreadable', err }; }
    }
    // The seq the current file starts at by the chain: the one after the newest file moved aside — where that file's end
    // does not read, at least its first seq. A line of the current file below it is not where it goes (pager).
    const base = Math.max(1, lost ? newest.n : start.seq);
    // The files moved aside as they are now: the ones checkMoved walks later, whatever this journal moves aside meanwhile,
    // and how each is (an lstat, no read) for what reads them while the tower runs (watchMoved).
    const atStart = moved ?? [];
    const seen = new Map(atStart.map(({ n, name }) => [name, movedMark(path.join(this.dir, name), n)]));
    if (read.err) {
      return { result: { ok: false, head: start.head, brokeAt: 0, why: 'unreadable', lines: 0, file: null, cause: read.cause ?? 'file' }, place: EVERY, top: start.head, first: null, base, err: read.err, mark: markOf(null, null), firstText: null, atStart, known: seen, texts: [], st: null, start };
    }
    const { texts, st } = read;
    this.remember(st, texts);
    const own = parsed(texts[0] ?? '');
    const from = lost ? { prev: typeof own?.prev === 'string' ? own.prev : GENESIS, seq: Number.isSafeInteger(own?.seq) ? own.seq : 1 } : { prev: start.prev, seq: start.seq };
    const walk = chainWalk({ ...from, hash: this.hash });
    walk.file(null);
    for (const text of texts) walk.take(text);
    const r = walk.result();
    const top = r.head ?? (lost ? null : start.head);
    const first = texts.length ? (headOf(texts[0])?.seq ?? start.seq) : null;
    const mark = markOf(st, lastHead(texts), st ? this.file : null);
    const firstText = texts[0] ?? null;
    // `st` for sinceOpening: the file as it was before a cut (cutTorn), which is the one the opening marked.
    const kept = { base, mark, firstText, atStart, known: seen, texts, st: read.uncut ?? st, start: from };
    if (lost) {
      // Nothing to go on from when the current file holds no line that reads: a guessed head would start a second chain.
      const stuck = top === null ? (lost.err ?? new Error(`no line reads at the end of ${newest.name}`)) : null;
      return { result: { ok: false, head: top, brokeAt: newest.n, why: lost.why, lines: texts.length, file: newest.name }, place: { n: newest.n, index: 0 }, top, first, err: stuck, ...kept };
    }
    // Where the walk broke, by place: the line at its index, among the current file's lines that read.
    const place = r.brokeAt === null ? null : { n: CURRENT, index: linesIn(texts, r.index ?? 0) };
    return { result: { ok: r.ok, head: top, brokeAt: r.brokeAt, why: r.why, lines: texts.length, file: r.file }, place, top, first, err: null, ...kept };
  }

  /**
   * Checks the files moved aside, once, after the tower listens: those the check saw — whatever this journal has moved
   * aside since is its own, and no break — oldest first, a turn of the event loop before each and every few pieces
   * inside one, each read a piece at a time with no more held than a line (LINE_MAX), one chain from seq 1 and 64 zeros
   * and on into the first line the current file had at the start. How each file was when it was read is kept (watchMoved
   * sets it beside what is there later). A break found that is earlier than the one already held is held from then on
   * (the account's journal breaks there, its file named) and told to onBreak; lines still follow the head as written. A
   * journal broken before its first line has nothing earlier to find.
   * @returns {Promise<void>}
   */
  checkMoved() {
    this.verify();
    this.movedCheck ??= (async () => {
      if (this.checked.brokeAt === 0) return;
      const walk = chainWalk({ hash: this.hash });
      const starts = new Map();      // name → {n, from}: how many lines the walk had taken before the file's first
      for (const { n, name } of this.atStart) {
        await turn();
        const file = path.join(this.dir, name);
        // How the file is before it is read, and after: a change while it is read (it gives the event loop turns) is a
        // change outside the tower, not a new way the file is.
        const before = movedMark(file, n, { tail: true });
        const hash = crypto.createHash('sha256');
        walk.file(name);
        starts.set(name, { n, from: walk.result().count });
        try {
          const reader = new PieceLines(file, walk.take, hash);
          try { for (let k = 1; reader.step(); k += 1) if (k % PIECES_PER_TURN === 0) await turn(); } finally { reader.close(); }
        } catch { walk.lost(name); }
        const after = movedMark(file, n, { digest: hash.digest('hex') });
        if (this.outsideFiles.has(name) || !this.movedSeen.has(name)) continue;
        this.movedSeen.set(name, after);
        if (!sameMark(before, after)) this.movedOutside(name, outsideFrom(n, lowestSeq(file)));
      }
      if (this.atStart.length > 0 && this.firstText !== null) {
        walk.file(null);
        walk.take(this.firstText);
      }
      const r = walk.result();
      // Where the walk broke, by place — held where it is earlier, whatever seq it is at: in a file moved aside the line
      // at the walk's index there, counted among that file's lines that read (one that could not be read, from its
      // first line); in the current file its first line, where the link to it breaks.
      if (r.brokeAt !== null) {
        const s = r.file === null ? null : starts.get(r.file);
        this.breakAt(!s ? { n: CURRENT, index: 0 }
          : { n: s.n, index: r.index === null ? 0 : linesBefore(path.join(this.dir, r.file), r.index - s.from) });
      }
      const was = this.checked;
      if (r.brokeAt === null || (was.brokeAt !== null && r.brokeAt >= was.brokeAt)) return;
      this.hold({ ...was, ok: false, brokeAt: r.brokeAt, why: r.why, file: r.file });
      try { this.onBreak?.({ brokeAt: r.brokeAt, why: r.why, file: r.file }); } catch { /* the break stands whoever was told */ }
    })();
    return this.movedCheck;
  }

  /**
   * Before a file moved aside is read while the tower runs (a page, the tally, the search for a line): each file there is
   * set beside how the journal last saw it (movedMark) — at the check, when checkMoved read it, or as this journal moved
   * it aside. A file gone, a file the journal never saw, or one whose size, inode or end changed — or whose times changed
   * and whose bytes are no longer the ones it read (digest) — was changed outside the tower: the journal breaks where its
   * lines start (why 'outside', that file named; an earlier break stands; never before line 1), told once a file. A file
   * only touched is no change; one checkMoved has not read yet is read by it. The files are read as they are: what the
   * break says is that the chain does not vouch for them. A read-only journal writes nothing, so nothing is outside it.
   * Returns the files it set beside, for the caller to read those and no other.
   * @returns {{n:number, name:string}[]}
   */
  watchMoved() {
    if (this.readOnly) return this.moved() ?? [];
    this.verify();
    const list = this.moved();
    if (list === null) return [];
    const there = new Set(list.map((f) => f.name));
    const changed = [];
    for (const [name, k] of this.movedSeen) {
      const file = path.join(this.dir, name);
      if (!there.has(name)) {
        this.movedSeen.delete(name);
        changed.push({ name, at: outsideFrom(k.n, null) });
        continue;
      }
      const st = statOf(file);
      if (st && st.isFile() && st.size === k.size && st.ino === k.ino) {
        if (st.mtimeMs === k.mtimeMs && st.ctimeMs === k.ctimeMs) continue;
        if (!k.read || (tailHashOf(file) === k.tail && digestOf(file) === k.digest)) { k.mtimeMs = st.mtimeMs; k.ctimeMs = st.ctimeMs; continue; }
      }
      changed.push({ name, at: outsideFrom(k.n, lowestSeq(file)) });
      this.movedSeen.set(name, movedMark(file, k.n, { digest: digestOf(file) }));
    }
    for (const { n, name } of list) {
      if (this.movedSeen.has(name)) continue;
      const file = path.join(this.dir, name);
      changed.push({ name, at: outsideFrom(n, lowestSeq(file)) });
      this.movedSeen.set(name, movedMark(file, n, { digest: digestOf(file) }));
    }
    for (const { name, at } of changed) this.movedOutside(name, at);
    return list;
  }

  /**
   * A file moved aside found changed outside the tower: the journal breaks at `at` (why 'outside', that file named)
   * unless an earlier break stands, and onBreak is told once a file.
   */
  movedOutside(name, at, why = 'outside') {
    const named = MOVED.exec(name);
    if (named) this.breakAt({ n: Number(named[1]), index: 0 });     // none of its lines, nor any after them
    const was = this.checked;
    if (was.brokeAt === null || at < was.brokeAt) this.hold({ ...was, ok: false, brokeAt: at, why, file: name });
    if (this.outsideFiles.has(name)) return;
    this.outsideFiles.add(name);
    try { this.onBreak?.({ brokeAt: at, why, file: name }); } catch { /* the break stands whoever was told */ }
  }

  /**
   * Takes where the next line goes from a check, and the current file as it found it: no line at all in this run when a
   * file of the journal could not be read.
   */
  adopt({ top, first, base = 1, err, mark, firstText, atStart = [], known = new Map(), place = null }) {
    this.broken = place;
    this.top = top;
    this.first = first;
    this.base = base;
    this.mark = mark;
    this.firstText = firstText;
    this.atStart = atStart;
    this.movedSeen = known;
    this.halted = err ? 'unreadable' : null;
  }

  /**
   * Checks the chain once (check), holds what it found and tells onCheck. file: the file moved aside the break is in, or
   * null for the current file. cause: for a journal that could not be read (0, 'unreadable'), why — 'folder' (the
   * account's folder could not be listed), 'file' (its current file is not one the tower can read, or is larger than any
   * it writes, now or when the tower opened it) or 'fault' (a check, a look or a read that threw: a fault inside the
   * tower) —, else null. head, lines, page, recent, look, append and checkMoved each begin with it.
   * @returns {{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, why:string|null, lines:number, file:string|null, cause:string|null}}
   */
  verify() {
    if (this.checked) return this.checked;
    let found;
    let since;
    try {
      found = this.check();
      since = this.sinceOpening(found);
    } catch (err) {
      // A check that throws is a journal that could not be read: health, a page or a line asking never gets the throw.
      this.opening = null;
      this.cache = null;
      found = this.unchecked(err);
      since = { halt: null, rest: [] };
    }
    this.adopt(found);
    if (since.halt) this.halted = since.halt;
    if (since.halt === 'outside') this.vouched = [];         // changed since the opening: none of its lines is the tower's
    const held = this.hold(found.result);
    try { this.onCheck?.(held); } catch { /* what the check found stands whoever was told */ }
    for (const b of since.rest) {
      if (b.file) this.movedOutside(b.file, b.at, b.why);
      else try { this.onBreak?.({ brokeAt: b.at, why: b.why, file: null, ...(b.cause ? { cause: b.cause } : {}) }); } catch { /* the break stands whoever was told */ }
    }
    return held;
  }

  /**
   * What a check that threw leaves: the journal as one that could not be read — broken before its first line (0,
   * 'unreadable'), none of its lines vouched for, no line written in this run — and the files moved aside as they are
   * (an lstat each), so that what reads them later sets them beside that and not beside nothing.
   * @param {Error} err
   */
  unchecked(err) {
    let list = [];
    try { list = this.moved() ?? []; } catch { /* none taken */ }
    const known = new Map(list.map(({ n, name }) => [name, movedMark(path.join(this.dir, name), n)]));
    return {
      result: { ok: false, head: null, brokeAt: 0, why: 'unreadable', lines: 0, file: null, cause: 'fault' }, place: EVERY, top: null, first: null, base: 1, err,
      mark: markOf(null, null), firstText: null, atStart: list, known, texts: [], st: null, start: { prev: GENESIS, seq: 1 },
    };
  }

  /**
   * A look, a read or the look before a line that threw while the tower runs: the journal cannot say now whether its
   * file is as it left it, so it is as one that could not be read — broken before its first line (0, 'unreadable'),
   * none of its lines vouched for, no line written for the rest of the run — and onBreak is told, once. Nothing is
   * thrown to the caller: health, a page and a person's decision go on. The next start checks it again.
   */
  fault() {
    this.cache = null;
    this.halted = 'unreadable';
    this.breakAt(EVERY);
    if (this.faulted) return;
    this.faulted = true;
    this.hold({ ...this.checked, ok: false, brokeAt: 0, why: 'unreadable', file: null, cause: 'fault' });
    try { this.onBreak?.({ brokeAt: 0, why: 'unreadable', cause: 'fault' }); } catch { /* the break stands whoever was told */ }
  }

  /**
   * Marks the journal's files as they are at the opening, with nothing of them read (openingMark: an lstat, and whether
   * the current file may be read — where it may not, why: the account's folder where its name holds a file or it cannot
   * be listed, as the check says it, else the file), for a journal whose check comes later — the autopilot off at the
   * start. The tower writes nothing to a journal before its first check, so what differs then was changed outside it.
   */
  markOpening() {
    if (this.checked || this.readOnly) return;
    const list = this.moved();
    const current = openingMark(this.file);
    this.opening = {
      // A current file that could not be looked at in a folder that could not be listed: the folder's, as the check says it.
      current: list === null && current.unreadable ? { ...current, cause: 'folder' } : current,
      moved: list === null ? null : new Map(list.map(({ n, name }) => [name, { n, ...openingMark(path.join(this.dir, name)) }])),
    };
  }

  /**
   * A first check set beside how the files were at the opening (markOpening), where there was one: what changed between
   * was changed outside the tower. The current file:
   * - one that could not be read at the opening stays unread: broken at 0, 'unreadable' for the cause the opening found
   *   (its folder's, or its own), no line written until the next start, whatever it holds now, and nothing of it taken up
   *   (no head);
   * - any change (there where it was not, gone, another size, time or inode — a file grown in place too: a rewrite keeps
   *   its inode as an append does): outside from its first line, for nothing of it was read at the opening or written
   *   since — or from the lowest seq a line of it carries, where that is lower (outsideFrom) —; then no line is written
   *   in this run, and none of its lines is vouched for.
   * Each file moved aside planted, gone or changed since (lstat) is outside from where its lines start, or from the
   * lowest seq a line of it carries; one that could not be read stays 'unreadable', from there too. Every break the
   * check finds, the chain's own among them, is its own: the earliest is the check's (an outside one before a chain
   * break at the same line), and each other is told after it, once, with its cause — one that is the earliest again (its
   * line, why and file) is not told a second time. Alters `found` in place.
   * @returns {{halt:'outside'|'unreadable'|null, rest:{at:number, why:string, file:string|null, cause:string|null}[]}}
   */
  sinceOpening(found) {
    const opening = this.opening;
    this.opening = null;
    if (!opening) return { halt: null, rest: [] };
    const breaks = [];
    let halt = null;
    const c = opening.current;
    const { texts = [], st = null } = found;
    const firstSeq = found.first ?? found.start?.seq ?? 1;
    // Each break also says from where in the journal no line is vouched for: a current file that could not be read, none
    // of the journal; one changed, none of its lines; a file moved aside, none of its lines and none after them.
    if (c.unreadable) {
      breaks.push({ at: 0, why: 'unreadable', file: null, place: EVERY, cause: c.cause ?? 'file' });
      halt = 'unreadable';
    } else if (found.result.why !== 'unreadable' || found.result.brokeAt !== 0) {
      // Changed: from its first line, or from the lowest seq a line of it carries where that is lower (outsideFrom).
      if (!c.there ? texts.length > 0 || st : !asOpened(st, c)) {
        breaks.push({ at: outsideFrom(firstSeq, lowestOf(texts.map((text) => parsed(text)?.seq))), why: 'outside', file: null, place: { n: CURRENT, index: 0 } });
        halt = 'outside';
      }
    }
    if (opening.moved) {
      const now = new Map((found.atStart ?? []).map((f) => [f.name, f]));
      for (const [name, m] of opening.moved) {
        const file = path.join(this.dir, name);
        const place = { n: m.n, index: 0 };
        if (!now.has(name)) breaks.push({ at: outsideFrom(m.n, null), why: 'outside', file: name, place });
        else if (m.unreadable) breaks.push({ at: outsideFrom(m.n, lowestSeq(file)), why: 'unreadable', file: name, place });
        else if (!asOpened(statOf(file), m)) breaks.push({ at: outsideFrom(m.n, lowestSeq(file)), why: 'outside', file: name, place });
      }
      for (const { n, name } of now.values()) if (!opening.moved.has(name)) breaks.push({ at: outsideFrom(n, lowestSeq(path.join(this.dir, name))), why: 'outside', file: name, place: { n, index: 0 } });
    }
    for (const b of breaks) found.place = earliest(found.place ?? null, b.place);
    if (halt === 'unreadable') {
      found.err ??= new Error(`${this.file} could not be read when the tower opened it`);
      found.top = null;                                     // nothing of what is there now is taken up
      found.result = { ...found.result, head: null };
    }
    if (breaks.length === 0) return { halt, rest: [] };
    const r = found.result;
    // The chain's own break is one of them; at the same line, what changed since the opening comes first.
    const all = [...breaks, ...(r.brokeAt === null ? [] : [{ at: r.brokeAt, why: r.why, file: r.file, chain: true }])]
      .sort((a, b) => a.at - b.at || (a.chain ? 1 : 0) - (b.chain ? 1 : 0));
    const [first, ...rest] = all;
    found.result = { ...r, ok: false, brokeAt: first.at, why: first.why, file: first.file, cause: first.chain ? r.cause : first.cause };
    if (first.file) this.outsideFiles.add(first.file);      // told with the check (onCheck)
    // One that is the first again — at its line, why and file: the chain finding the current file unread, as the opening
    // did — is told with it, and not a second time; each told carries its cause.
    const again = (b) => b.at === first.at && b.why === first.why && b.file === first.file;
    return { halt, rest: rest.filter((b) => !again(b)).map((b) => ({ at: b.at, why: b.why, file: b.file, cause: (b.chain ? r.cause : b.cause) ?? null })) };
  }

  /** Holds where in the journal a break was found, where it is earlier than the place held: no line from there on is vouched for. */
  breakAt(place) { this.broken = earliest(this.broken, place); }

  /**
   * Where the lines the chain does not vouch for begin, as a page names a line's place (placeText; '*' for every line of
   * a journal that could not be read): the earliest place a break was found at, whatever seq is there. Null while the
   * chain vouches for every line. It moves when a break is found earlier in the journal, and when the current file it is
   * in is moved aside (its lines then named by that file).
   * @returns {string|null}
   */
  brokenPlace() {
    this.verify();
    const p = this.broken;
    if (p === null) return null;
    if (p.n === EVERY.n) return '*';
    return p.n === CURRENT ? placeText(true, this.first ?? 0, p.index) : placeText(false, p.n, p.index);
  }

  /** Holds what the check found, frozen: why a journal that could not be read could not be (`cause`) only for that break. */
  hold({ ok, head, brokeAt, why, lines, file = null, cause = null }) {
    const unread = brokeAt === 0 && why === 'unreadable' ? cause ?? null : null;
    this.checked = Object.freeze({ ok, head: head ? Object.freeze({ seq: head.seq, h: head.h }) : null, brokeAt, why, lines, file, cause: unread });
    return this.checked;
  }

  /** The chain's head: the last line written, or the last that read at the check. @returns {{seq:number, h:string}|null} */
  head() {
    this.verify();
    return this.top ? { seq: this.top.seq, h: this.top.h } : null;
  }

  /** Where the check found the chain broken: the seq the broken line should have had. @returns {number|null} */
  brokenAt() { return this.verify().brokeAt; }

  /**
   * Whether the current file is as this journal left it — by its size, time and inode, a look and no read. One that is
   * not is read and set beside what the journal knows of it (outside). A journal that writes nothing in this run
   * (read-only, or one whose check could not read it) has nothing to set it beside: true. The tower looks at each beat.
   * A look that throws is a fault: false, and nothing thrown.
   * @returns {boolean}
   */
  look() {
    if (this.readOnly) return true;
    this.verify();
    if (this.halted === 'unreadable') return true;
    try {
      if (this.halted === 'outside') {
        this.lines();
        return false;
      }
      return this.asLeft(statOf(this.file)) || !this.outside(this.readCurrent());
    } catch {
      this.fault();
      return false;
    }
  }

  /**
   * Whether the current file, by its lstat, is as this journal left it: its size, both times and inode — or only touched,
   * its size, inode and end (the hash of its last PIECE bytes) the same, its times not: the mark, and the kept lines'
   * time, then move with it. Anything else is for outside to set beside what the journal knows.
   */
  asLeft(st) {
    if (asMarked(st, this.mark)) return true;
    const m = this.mark;
    if (!st || !m.there || !st.isFile() || st.size !== m.size || st.ino !== m.ino || m.tail === null || tailHashOf(this.file) !== m.tail) return false;
    if (this.cache && this.cache.size === m.size && this.cache.mtimeMs === m.mtimeMs) this.cache.mtimeMs = st.mtimeMs;
    this.mark = { ...m, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs };
    return true;
  }

  /**
   * The lines of the current file as this journal left it: none when it left no file, the kept ones while they are of
   * that file, and null when it does not know them.
   */
  known() {
    if (!this.mark.there) return [];
    const c = this.cache;
    return c && c.size === this.mark.size && c.mtimeMs === this.mark.mtimeMs ? c.lines : null;
  }

  /**
   * A read of a current file that is not as this journal left it, set beside the lines it knows: where they first
   * differ is where lines it did not write begin — lines appended after its own last one, lines taken away or changed.
   * Found there, the journal is broken from that seq on — or from the lowest seq a line from there on carries, where
   * that is lower (outsideFrom) —, why 'outside' (where an earlier break stands, that one stays named), writes no more
   * line in this run (a line after them would vouch for them, and could write a seq twice), and tells onBreak once.
   * Once broken so, a later change further up moves the break up, never down. The lines read are kept and shown; the
   * break says from where they are not the tower's. The same lines with only the file's time or
   * inode changed are no break.
   * @param {{texts:string[], st:fs.Stats|null, err?:Error}} read @returns {boolean} whether it found lines it did not write
   */
  outside(read) {
    const before = this.halted === 'outside' ? this.vouched : this.known();
    const now = read.err ? [] : this.remember(read.st, read.texts);
    if (read.err) this.cache = null;
    let at = null;                   // {index, seq}: the first line that differs, as the journal knew it
    if (before === null) at = { index: 0, seq: this.first ?? (this.top ? this.top.seq + 1 : 1) };
    else {
      for (let i = 0; i < before.length && at === null; i += 1) if (i >= now.length || !sameLine(before[i], now[i])) at = { index: i, seq: before[i].seq };
    }
    // The lines from there on are not the tower's: the break is at the lowest seq any of them carries where that is lower.
    const lowered = (x) => ({ index: x.index, seq: outsideFrom(x.seq, lowestOf(now.slice(x.index).map((l) => l.seq))) });
    if (this.halted === 'outside') {
      if (at !== null) {
        this.vouched = before.slice(0, at.index);
        this.breakAt({ n: CURRENT, index: at.index });
        at = lowered(at);
        const up = at.seq < this.checked.brokeAt;
        this.hold({ ...this.checked, brokeAt: up ? at.seq : this.checked.brokeAt, why: up ? 'outside' : this.checked.why, file: up ? null : this.checked.file });
      }
      return true;
    }
    if (at === null) {
      const grew = now.length > before.length;
      if (!grew && !read.err && read.st && read.st.size === this.mark.size) {
        this.mark = markOf(read.st, lastHead(read.texts), this.file);   // put back as it was: the same lines
        return false;
      }
      at = { index: before.length, seq: (this.top ? this.top.seq : 0) + 1 };
    }
    at = lowered(at);
    this.halted = 'outside';
    this.vouched = now.slice(0, at.index);
    this.breakAt({ n: CURRENT, index: at.index });       // none of the lines from the first that differs on
    const was = this.checked;
    const earlier = was.brokeAt === null || at.seq < was.brokeAt;
    this.hold({ ...was, ok: false, brokeAt: earlier ? at.seq : was.brokeAt, why: earlier ? 'outside' : was.why, file: earlier ? null : was.file });
    try { this.onBreak?.({ brokeAt: at.seq, why: 'outside' }); } catch { /* the break stands whoever was told */ }
    return true;
  }

  /** Whether the last line that reads at the end of the current file is the last this journal knows there. */
  ownTail() {
    if (!this.mark.there) return true;
    try {
      const tail = readOwnTail(this.file, PIECE);
      if (tail === null) return false;
      const pieces = linesOf(tail.bytes.toString('utf8'));
      if (tail.cut) pieces.shift();          // the read began inside a line
      return sameHead(lastHead(pieces), this.mark.last);
    } catch { return false; }
  }

  /**
   * After a line that failed part-way: the file as it now is, read again and taken as this journal's own — a piece of
   * its line may be there. Where the whole line got there, it is the head.
   */
  remark(line) {
    const read = this.readCurrent();
    if (read.err) {
      this.mark = markOf(statOf(this.file), this.mark.last, this.file);
      this.cache = null;
      return;
    }
    this.remember(read.st, read.texts);
    const last = lastHead(read.texts);
    if (line && last && last.seq === line.seq && last.h === line.h) this.top = { seq: line.seq, h: line.h };
    this.mark = markOf(read.st, last, read.st ? this.file : null);
  }

  /**
   * Seals a line after the head and appends it. No line is written in a run whose check could not read a file of the
   * journal (a chain that reads later in the run was not checked, and a line after it would vouch for it), nor once the
   * current file is found changed by something other than this journal (outside): first it looks, and the last line
   * that reads at the file's end must be its own. Past maxBytes the current file is first moved aside (moveAside). A
   * file that ends inside a line gets a line break first. No line takes the file past the most a start reads (`most`):
   * where the move aside was refused, such a line is not written. A line that fails part-way is cut back off the file,
   * which is then as it was — where the file ends in no more than the beginning of that line from where it ended before.
   * Where it ends otherwise, something else wrote to it: nothing is cut, and the file is set beside the lines this
   * journal knows as a look sets a file changed outside it (outside) — broken at the first line it did not write, and no
   * line written in this run, so it never vouches for that line nor writes its seq again. Where the cut fails, nothing is
   * cut and what is there is taken as it stands (remark). The health says why either way. Where the move aside was
   * refused, the line not written says why it was.
   * Never throws: a failure, and a line not written, stand in the state's write health. Read-only, nothing is written.
   * @param {object} body record.js's lineBody, or what it takes
   * @returns {object|null} the line as written, or null when nothing was
   */
  append(body) {
    if (this.readOnly) return null;
    this.verify();
    try {
      if (!this.halted && this.look() && !this.ownTail()) this.outside(this.readCurrent());
    } catch {
      this.fault();
    }
    if (this.halted) {
      this.state.noteWrite(this.what, new Error(HALTED[this.halted]));
      return null;
    }
    let line = null;
    let writing = null;     // {to, ino}: where the file ended before the write, while the write may have left a piece
    try {
      const [seq, prev] = this.top ? [this.top.seq + 1, this.top.h] : [1, GENESIS];
      line = sealLine(body, { seq, prev, at: this.clock(), hash: this.hash });
      const text = `${JSON.stringify(line)}\n`;
      fs.mkdirSync(this.dir, { recursive: true, mode: DIR_MODE });
      let st = null;
      try { st = fs.lstatSync(this.file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      if (st && !st.isFile()) throw new Error(`${this.file} is not a regular file`);
      let size = st ? st.size : 0;
      if (size > 0 && size + Buffer.byteLength(text) > this.maxBytes && this.moveAside()) size = 0;
      const tail = size > 0 ? readOwnTail(this.file, 1) : null;
      const cutShort = tail !== null && tail.bytes.length === 1 && tail.bytes[0] !== 0x0a;
      const written = `${cutShort ? '\n' : ''}${text}`;
      const grown = size + Buffer.byteLength(written);
      if (grown > this.most) {
        const refused = size > 0 ? ` — it could not be moved aside first${this.asideRefused ? `: ${this.asideRefused.message ?? this.asideRefused}` : ''}` : '';
        throw new Error(`not written: with this line the file would be ${grown} bytes, more than the ${this.most} bytes a start reads${refused}`);
      }
      writing = { to: size, ino: size > 0 ? st.ino : null, written: Buffer.from(written) };
      appendOwnFile(this.file, written);
      writing = null;
      if (size === 0 || this.first === null) this.first = line.seq;
      if (size === 0) this.base = line.seq;
      this.top = { seq: line.seq, h: line.h };
      const after = statOf(this.file);
      this.mark = markOf(after, this.top, this.file);
      this.extend(size === 0 ? null : st, text, after);
      this.state.noteWrite(this.what);
      return line;
    } catch (err) {
      // A write that may have left a piece of the line: cut back to where the file ended before it — only where what is
      // after that is the beginning of this line, and no more: a line another writer put there is not cut with it.
      let left = null;
      const now = writing ? statOf(this.file) : null;
      if (now && now.isFile() && now.size > writing.to) {
        try { cutTo(this.file, writing.to, { ino: writing.ino, written: writing.written }); } catch (cutErr) { left = cutErr; }
      }
      if (left?.foreign) {
        // Another writer's bytes after where the file ended: what is there is not this journal's own. It is set beside
        // the lines this journal knows, as a look sets a file changed outside it — broken where they first differ.
        try { this.outside(this.readCurrent()); } catch { this.fault(); }
        this.state.noteWrite(this.what, new Error(`${err.message ?? err}; the part of the line written could not be cut off (${left.message ?? left}): it stays in the file, which was changed by something other than the tower — no line is written to it in this run, and the next start checks it again`));
        return null;
      }
      this.remark(line);
      this.state.noteWrite(this.what, left === null ? err
        : new Error(`${err.message ?? err}; the part of the line written could not be cut off (${left.message ?? left}): it stays in the file, taken as the tower's own, and the next line goes on a line of its own`));
      return null;
    }
  }

  /**
   * Moves the current file aside as journal-<its first seq>.jsonl. Not when its first seq is unknown, nor over anything
   * already at that name, nor when the system refuses: the file then grows on rather than a file moved aside or a line
   * being lost, and why stands in the state's write health as "<file> (moving aside)" until a move works, and is held
   * (asideRefused) for a line that is then not written at all to say.
   * @returns {boolean} whether it moved
   */
  moveAside() {
    const name = `journal-${this.first}.jsonl`;
    const what = `${this.what} (moving aside)`;
    try {
      if (!Number.isSafeInteger(this.first) || !MOVED.test(name)) throw new Error(`the first line of ${this.file} carries no seq to name it by: it grows past its limit`);
      const aside = path.join(this.dir, name);
      if (taken(aside)) throw new Error(`${aside} is already there: ${this.file} grows past its limit rather than write over it`);
      fs.renameSync(this.file, aside);
      // The file this journal moved aside is its own: how it is, and the chain it holds, for what reads it later.
      this.movedSeen.set(name, movedMark(aside, this.first, { digest: digestOf(aside) }));
      // And the current file it left is gone: none at that name, no line of it known, until a line is written there.
      this.mark = markOf(null, null);
      this.cache = null;
      // A break in it is now in the file moved aside: its lines keep their place there, and the new file's are after it.
      if (this.broken?.n === CURRENT) this.broken = { n: this.first, index: this.broken.index };
    } catch (err) {
      this.asideRefused = err;
      this.state.noteWrite(what, err);
      return false;
    }
    this.asideRefused = null;
    this.state.noteWrite(what);
    this.first = null;
    return true;
  }

  /**
   * After a line is appended: the kept lines go on with it, read from the text written, when they were the whole file
   * before (`before`: its lstat, or null when the line began the file), and are let go otherwise. `st`: the file's
   * lstat after the line.
   */
  extend(before, text, st) {
    const held = before === null || (this.cache !== null && this.cache.size === before.size && this.cache.mtimeMs === before.mtimeMs);
    if (!st || !held) {
      // Read again, so that the lines the journal knows stay at hand to set beside the file (known).
      const read = this.readCurrent();
      if (read.err) this.cache = null;
      else this.remember(read.st, read.texts);
      return;
    }
    const line = frozen(readLine(JSON.parse(text)));
    if (before === null) this.cache = { size: st.size, mtimeMs: st.mtimeMs, lines: [line] };
    else Object.assign(this.cache, { size: st.size, mtimeMs: st.mtimeMs }).lines.push(line);
  }

  /**
   * The current file's lines that read, in file order (readLine's): the kept ones while the file is as it was. They are
   * the store's own and frozen, here and in what page and recent give: a change throws. A read that throws is a fault:
   * none, and nothing thrown.
   */
  lines() {
    this.verify();
    try {
      const st = statOf(this.file);
      if (this.cache && st && st.isFile() && this.cache.size === st.size && this.cache.mtimeMs === st.mtimeMs) return this.cache.lines;
      if (!this.readOnly && this.halted !== 'unreadable' && (this.halted === 'outside' || !this.asLeft(st))) {
        this.outside(this.readCurrent());
        return this.cache?.lines ?? [];
      }
      if (!st) {
        this.cache = null;
        return [];
      }
      const read = this.readCurrent();
      if (read.err) {
        this.cache = null;
        return [];
      }
      return this.remember(read.st, read.texts);
    } catch {
      if (!this.readOnly) this.fault();
      this.cache = null;
      return [];
    }
  }

  /**
   * The lines of a file moved aside that read (readLine's), in file order; none where it cannot be read. Held only by
   * the caller, for as long as it reads them: nothing of a file moved aside is kept here.
   * @param {string} name @returns {object[]}
   */
  movedLines(name) {
    const lines = [];
    try { eachLine(path.join(this.dir, name), (text) => { const line = readLine(parsed(text)); if (line) lines.push(line); }); } catch { /* none of it */ }
    return lines;
  }

  /**
   * A page of the whole journal from the newest back (as pageOf takes `o`), by where each line is in the journal and not
   * by its seq, so a line out of seq order skips no line and shows none twice: the current file's lines given (lines'),
   * then, while the page is not full, the files moved aside, newest first and one at a time, read when the page needs
   * them and let go when it has. `before` is the place a page goes on from (its `next`): a place in the current file
   * begins there; one in a file moved aside — or in a current file moved aside since, named by its first seq — begins
   * in that file and reads only the files before it. A page reads PAGE_FILES files moved aside at most: past them it
   * says there is more, and `next` is the first place of the oldest it read, so the next page goes on below them — a
   * page of people's lines in a journal where they are few may so be short, or empty, and still go on. Each line
   * carries its place; one whose seq is below where its file starts — the current file's by the chain (base), a file
   * moved aside's by its name — is marked `below`, and one at or after the place the chain broke (brokenPlace) `after`
   * (pager): the chain vouches for neither.
   * @param {object[]} current the current file's lines (PilotJournal#lines)
   * @param {{before?:string|null, limit?:number, who?:string|null}} [o]
   * @returns {{lines:object[], more:boolean, next:string|null}}
   */
  pageOver(current, o = {}) {
    const page = pager(o);
    const key = this.first ?? 0;
    const at = placeOf(o.before);
    const here = at === null || (at.current && at.n === key);       // the page begins in the current file
    const end = (more, next) => ({ lines: page.done(this.broken), more, next });
    if (here) {
      for (let i = (at === null ? current.length : Math.min(at.index, current.length)) - 1; i >= 0; i -= 1) {
        if (page.take(current[i], { n: CURRENT, index: i, place: placeText(true, key, i), floor: this.base })) return end(true, page.next);
      }
    }
    const files = [...this.watchMoved()].reverse().filter(({ n }) => here || n < at.n || (n === at.n && at.index > 0));
    for (let f = 0; f < files.length; f += 1) {
      if (f === PAGE_FILES) return end(true, placeText(false, files[f - 1].n, 0));
      const { n, name } = files[f];
      const lines = this.movedLines(name);
      for (let i = (!here && n === at.n ? Math.min(at.index, lines.length) : lines.length) - 1; i >= 0; i -= 1) {
        if (page.take(lines[i], { n, index: i, place: placeText(false, n, i), floor: n })) return end(true, page.next);
      }
    }
    return end(false, null);
  }

  /**
   * The tally of the whole journal's lines whose `at` falls in [since, until) (record.js tallyOf): the current file's
   * lines given, and the lines of each file moved aside whose time — from its first line to its last — meets the window,
   * read a piece at a time. Of a file whose time does not, its first and last line alone are read; one whose ends do
   * not read is read through.
   * @param {object[]} current the current file's lines (PilotJournal#lines) @param {{since?:number, until?:number}} [o]
   */
  tallyOver(current, { since = -Infinity, until = Infinity } = {}) {
    const tally = tallier({ since, until });
    for (const line of current) tally.add(line);
    for (const { name } of this.watchMoved()) {
      const file = path.join(this.dir, name);
      try {
        const { first, last } = endsOf(file);
        if (first !== null && last !== null && !(Math.min(first, last) < until && Math.max(first, last) >= since)) continue;
        eachLine(file, (text) => tally.add(readLine(parsed(text))));
      } catch { /* a file that cannot be read counts nothing; the check named it */ }
    }
    return tally.result();
  }

  /**
   * The last line of the whole journal that `pred` holds for: the current file's from its end, then — unless `moved` is
   * false — each file moved aside, newest first and one at a time, stopping at the first found. Null where none is.
   * @param {(line:object) => boolean} pred @param {{moved?:boolean}} [o] @returns {object|null}
   */
  lastWhere(pred, { moved = true } = {}) {
    const current = this.lines();
    for (let i = current.length - 1; i >= 0; i -= 1) if (pred(current[i])) return current[i];
    if (!moved) return null;
    for (const { name } of [...this.watchMoved()].reverse()) {
      const lines = this.movedLines(name);
      for (let i = lines.length - 1; i >= 0; i -= 1) if (pred(lines[i])) return lines[i];
    }
    return null;
  }

  /**
   * The whole journal's lines from the newest back, a page of them (pageOver over the current file's lines).
   * @param {{before?:number|null, limit?:number, who?:string|null}} [o] as pageOf takes them
   * @returns {{lines:object[], more:boolean, next:number|null}}
   */
  page(o = {}) {
    this.verify();
    return this.pageOver(this.lines(), o);
  }

  /**
   * The current file's lines at or after `since`, oldest first. The files moved aside are not read: the whole
   * journal's tally is tallyOver's.
   * @param {{since?:number}} [o] @returns {object[]}
   */
  recent({ since = -Infinity } = {}) {
    this.verify();
    return this.lines().filter((line) => line.at !== null && line.at >= since);
  }
}
