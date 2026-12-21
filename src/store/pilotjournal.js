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
// a line after it would vouch for it. The next start checks it again.
//
// The tower is the one writer, so the current file should be as this store left it, and the store holds how it left it:
// its size, time and inode, and its last line. When the file is not — found by a look at each beat, by a page's read, or
// before a line is written (the file's last line must be the store's own) — it is set beside the lines the store knows,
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
// it; a page reads PAGE_FILES of them at most and says where the next goes on from.
//
// Nothing is made on disk until a line is written, and a read-only journal writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendOwnFile, readOwnFile, readOwnTail } from './state.js';
import { GENESIS, sealLine, chainWalk, readLine, canonicalJson, tallier } from '../core/pilot/record.js';

/** Past this size the current file is moved aside before the next line. */
export const JOURNAL_MAX_BYTES = 8 * 1024 * 1024;
/** How much of a file is read at a time when it is read a piece at a time. */
const PIECE = 64 * 1024;
const DIR_MODE = 0o700;
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
/** A file moved aside: journal-<its first seq>.jsonl. */
const MOVED = /^journal-(\d+)\.jsonl$/;
/** Why no line is written in this run, as the state's write health says it. */
const HALTED = Object.freeze({
  unreadable: 'not written: the journal could not be read when the tower started (or held nothing to go on from), so its chain was not checked; the next start checks it again',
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
/**
 * A page being filled from the newest line back: take each line in turn, and it says when the page is full and one more
 * line it would hold is there.
 * @param {{before?:number|null, limit?:number, who?:string|null}} [o] @returns {{lines:object[], take:(line:object) => boolean}}
 */
function pager({ before = null, limit = PAGE_DEFAULT, who = null } = {}) {
  const n = Number.isFinite(limit) ? Math.min(PAGE_MAX, Math.max(1, Math.trunc(limit))) : PAGE_DEFAULT;
  const lines = [];
  return {
    lines,
    take(line) {
      if (Number.isFinite(before) && !(line.seq < before)) return false;
      if (who === 'human' && line.actor.kind !== 'human') return false;
      if (lines.length === n) return true;
      lines.push(line);
      return false;
    },
  };
}
/**
 * A page of a journal's lines from the newest back: those before seq `before`, people's alone when `who` is 'human',
 * `limit` of them (1–200, 100 unless it is a number), whether there are more, and the `before` to ask the next page
 * with (next: the last line's seq; null where there is no more). Pure: lines a reader holds already are paged as
 * PilotJournal#pageOver pages the current file's before it reads on into the files moved aside.
 * @param {object[]} lines the journal's lines, in file order (PilotJournal#lines)
 * @param {{before?:number|null, limit?:number, who?:string|null}} [o] before counts only when it is a number
 * @returns {{lines:object[], more:boolean, next:number|null}}
 */
export function pageOf(lines, o = {}) {
  const page = pager(o);
  for (let i = lines.length - 1; i >= 0; i -= 1) if (page.take(lines[i])) return { lines: page.lines, more: true, next: page.lines.at(-1).seq };
  return { lines: page.lines, more: false, next: null };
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
/** The {seq, h} of the last line of these that reads, or null. */
function lastHead(texts) {
  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const head = headOf(texts[i]);
    if (head) return head;
  }
  return null;
}
/**
 * The current file as the journal left it: whether it was there, its size, time and inode, and the {seq, h} of its last
 * line that reads.
 */
function markOf(st, last) {
  return st ? { there: true, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, last } : { there: false, size: 0, mtimeMs: null, ino: null, last: null };
}
/** Whether a file's lstat (null: nothing there) is the one the journal left. */
function asMarked(st, mark) {
  if (!st) return st === null && !mark.there;
  return mark.there && st.isFile() && st.size === mark.size && st.mtimeMs === mark.mtimeMs && st.ino === mark.ino;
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
 * Hands each line of a regular file to `fn`, in order, reading the file a piece at a time: no more of it is held than
 * the line being read. Opened as state.js opens its own files, so nothing else at that name is waited on or followed.
 * The lines are linesOf's: a line break never falls inside a character in UTF-8, so a line decoded alone reads as it
 * does in the whole text.
 * @param {string} file @param {(text:string) => void} fn
 * @throws when the file is not a regular file or cannot be read
 */
function eachLine(file, fn) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`${file} is not a regular file`);
    const piece = Buffer.alloc(PIECE);
    let held = [];                       // the start of the line being read, copied out of earlier pieces
    for (let at = 0; ;) {
      const n = fs.readSync(fd, piece, 0, PIECE, at);
      if (n === 0) break;
      at += n;
      let from = 0;
      for (let i = piece.indexOf(0x0a); i !== -1 && i < n; i = piece.indexOf(0x0a, i + 1)) {
        fn(Buffer.concat([...held, piece.subarray(from, i)]).toString('utf8'));
        held = [];
        from = i + 1;
      }
      if (from < n) held.push(Buffer.from(piece.subarray(from, n)));
    }
    if (held.length) fn(Buffer.concat(held).toString('utf8'));
  } finally { fs.closeSync(fd); }
}

export class PilotJournal {
  /**
   * @param {{state:import('./state.js').State, partition:string, clock?:() => number, readOnly?:boolean, maxBytes?:number,
   *   hash?:(text:string) => string, onBreak?:((b:{brokeAt:number, why:string, file?:string|null}) => void)|null,
   *   onCheck?:((found:{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, why:string|null, lines:number, file:string|null}) => void)|null}} o
   *   partition: an account id (State#pilotDir refuses any other name) · onBreak: told when a break is found after the
   *   start — once when the current file is found changed by something other than this journal while it runs (where the
   *   change starts, why 'outside'), once when checkMoved finds an earlier break in the files moved aside (and its file)
   *   · onCheck: told once what the check found (verify), whenever it runs — whatever first reads the journal runs it
   */
  constructor({ state, partition, clock = Date.now, readOnly = false, maxBytes = JOURNAL_MAX_BYTES, hash = utf16Hash, onBreak = null, onCheck = null }) {
    this.state = state;
    this.partition = partition;
    this.dir = state.pilotDir(partition);
    this.file = path.join(this.dir, 'journal.jsonl');
    this.what = `pilot/${partition}/journal.jsonl`;
    this.clock = clock;
    this.readOnly = readOnly;
    this.maxBytes = maxBytes;
    this.hash = hash;
    this.onBreak = typeof onBreak === 'function' ? onBreak : null;
    this.onCheck = typeof onCheck === 'function' ? onCheck : null;
    this.checked = null;     // what the check found, held
    this.halted = null;      // why no line is written in this run: 'unreadable' (a file could not be read at the check),
                             // 'outside' (the current file changed under it)
    this.top = null;         // the head: {seq, h} of the last line written or read
    this.first = null;       // the seq of the current file's first line: the name it is moved aside under
    this.cache = null;       // {size, mtimeMs, lines}: the current file's lines (readLine's) and the file they came from
    this.mark = markOf(null, null);   // the current file as this journal left it: at the check, then after each line
    this.vouched = null;     // once the file changed under it: the lines before the change, as they were
    this.firstText = null;   // the current file's first line as the check read it: where the files moved aside lead
    this.movedCheck = null;  // checkMoved's, once begun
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
   * The current file's line texts and the lstat taken before they were read; `err` when the file cannot be read.
   * @returns {{texts:string[], st:fs.Stats|null, err?:Error}}
   */
  readCurrent() {
    let st = null;
    try { st = fs.lstatSync(this.file); } catch (err) { if (err.code !== 'ENOENT') return { texts: [], st: null, err }; }
    let bytes;
    try { bytes = readOwnFile(this.file); } catch (err) { return { texts: [], st: null, err }; }
    return bytes === null ? { texts: [], st: null } : { texts: linesOf(bytes.toString('utf8')), st };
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
    const read = moved === null ? { texts: [], st: null, err: new Error(`${this.dir} cannot be listed`) } : this.readCurrent();
    const newest = moved?.at(-1) ?? null;
    let start = { prev: GENESIS, seq: 1, head: null };
    let lost = null;                        // the newest file moved aside: why it cannot be gone on from
    if (newest) {
      try {
        const head = this.endOf(newest.name);
        if (head) start = { prev: head.h, seq: head.seq + 1, head };
        else lost = { why: 'parse', err: null };
      } catch (err) { lost = { why: 'unreadable', err }; }
    }
    if (read.err) {
      return { result: { ok: false, head: start.head, brokeAt: 0, why: 'unreadable', lines: 0, file: null }, top: start.head, first: null, err: read.err, mark: markOf(null, null), firstText: null };
    }
    const { texts, st } = read;
    this.remember(st, texts);
    const own = parsed(texts[0] ?? '');
    const walk = lost
      ? chainWalk({ prev: typeof own?.prev === 'string' ? own.prev : GENESIS, seq: Number.isSafeInteger(own?.seq) ? own.seq : 1, hash: this.hash })
      : chainWalk({ prev: start.prev, seq: start.seq, hash: this.hash });
    walk.file(null);
    for (const text of texts) walk.take(text);
    const r = walk.result();
    const top = r.head ?? (lost ? null : start.head);
    const first = texts.length ? (headOf(texts[0])?.seq ?? start.seq) : null;
    const mark = markOf(st, lastHead(texts));
    const firstText = texts[0] ?? null;
    if (lost) {
      // Nothing to go on from when the current file holds no line that reads: a guessed head would start a second chain.
      const stuck = top === null ? (lost.err ?? new Error(`no line reads at the end of ${newest.name}`)) : null;
      return { result: { ok: false, head: top, brokeAt: newest.n, why: lost.why, lines: texts.length, file: newest.name }, top, first, err: stuck, mark, firstText };
    }
    return { result: { ok: r.ok, head: top, brokeAt: r.brokeAt, why: r.why, lines: texts.length, file: r.file }, top, first, err: null, mark, firstText };
  }

  /**
   * Checks the files moved aside, once, after the tower listens: oldest first, one at a time with a turn of the event
   * loop before each, each read a piece at a time and none of it held — one chain from seq 1 and 64 zeros, and on into
   * the first line the current file had at the start. A break found there that is earlier than the one already held is
   * held from then on (the account's journal breaks there, its file named) and told to onBreak; lines still follow the
   * head as written. A journal broken before its first line has nothing earlier to find.
   * @returns {Promise<void>}
   */
  checkMoved() {
    this.verify();
    this.movedCheck ??= (async () => {
      if (this.checked.brokeAt === 0) return;
      const walk = chainWalk({ hash: this.hash });
      const moved = this.moved() ?? [];
      for (const { name } of moved) {
        await new Promise((resolve) => setImmediate(resolve));
        walk.file(name);
        try { eachLine(path.join(this.dir, name), walk.take); } catch { walk.lost(name); }
      }
      if (moved.length > 0 && this.firstText !== null) {
        walk.file(null);
        walk.take(this.firstText);
      }
      const r = walk.result();
      const was = this.checked;
      if (r.brokeAt === null || (was.brokeAt !== null && r.brokeAt >= was.brokeAt)) return;
      this.hold({ ...was, ok: false, brokeAt: r.brokeAt, why: r.why, file: r.file });
      try { this.onBreak?.({ brokeAt: r.brokeAt, why: r.why, file: r.file }); } catch { /* the break stands whoever was told */ }
    })();
    return this.movedCheck;
  }

  /**
   * Takes where the next line goes from a check, and the current file as it found it: no line at all in this run when a
   * file of the journal could not be read.
   */
  adopt({ top, first, err, mark, firstText }) {
    this.top = top;
    this.first = first;
    this.mark = mark;
    this.firstText = firstText;
    this.halted = err ? 'unreadable' : null;
  }

  /**
   * Checks the chain once (check), holds what it found and tells onCheck. file: the file moved aside the break is in, or
   * null for the current file. head, lines, page, recent, look, append and checkMoved each begin with it.
   * @returns {{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, why:string|null, lines:number, file:string|null}}
   */
  verify() {
    if (this.checked) return this.checked;
    const found = this.check();
    this.adopt(found);
    const held = this.hold(found.result);
    try { this.onCheck?.(held); } catch { /* what the check found stands whoever was told */ }
    return held;
  }

  /** Holds what the check found, frozen. */
  hold({ ok, head, brokeAt, why, lines, file = null }) {
    this.checked = Object.freeze({ ok, head: head ? Object.freeze({ seq: head.seq, h: head.h }) : null, brokeAt, why, lines, file });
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
   * @returns {boolean}
   */
  look() {
    if (this.readOnly) return true;
    this.verify();
    if (this.halted === 'unreadable') return true;
    if (this.halted === 'outside') {
      this.lines();
      return false;
    }
    return asMarked(statOf(this.file), this.mark) || !this.outside(this.readCurrent());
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
   * Found there, the journal is broken from that seq on, why 'outside' (where an earlier break stands, that one stays
   * named), writes no more line in this run (a line after them would vouch for them, and could write a seq twice), and
   * tells onBreak once. Once broken so, a later change further up moves the break up, never down. The lines read are
   * kept and shown; the break says from where they are not the tower's. The same lines with only the file's time or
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
    if (this.halted === 'outside') {
      if (at !== null) {
        this.vouched = before.slice(0, at.index);
        const up = at.seq < this.checked.brokeAt;
        this.hold({ ...this.checked, brokeAt: up ? at.seq : this.checked.brokeAt, why: up ? 'outside' : this.checked.why, file: up ? null : this.checked.file });
      }
      return true;
    }
    if (at === null) {
      const grew = now.length > before.length;
      if (!grew && !read.err && read.st && read.st.size === this.mark.size) {
        this.mark = markOf(read.st, lastHead(read.texts));       // touched, or put back as it was: the same lines
        return false;
      }
      at = { index: before.length, seq: (this.top ? this.top.seq : 0) + 1 };
    }
    this.halted = 'outside';
    this.vouched = now.slice(0, at.index);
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
   * After a line that failed part-way: the file as it now is, taken as this journal's own — a piece of its line may be
   * there. Where the whole line got there, it is the head.
   */
  remark(line) {
    const st = statOf(this.file);
    if (!st) { this.mark = markOf(st, null); return; }
    if (!this.mark.there) this.mark = markOf(st, null);
    let last = this.mark.last;
    try {
      const tail = readOwnTail(this.file, PIECE);
      const pieces = tail ? linesOf(tail.bytes.toString('utf8')) : [];
      if (tail?.cut) pieces.shift();
      last = lastHead(pieces);
    } catch { /* as it was */ }
    if (line && last && last.seq === line.seq && last.h === line.h) this.top = { seq: line.seq, h: line.h };
    this.mark = markOf(st, last);
    this.cache = null;
  }

  /**
   * Seals a line after the head and appends it. No line is written in a run whose check could not read a file of the
   * journal (a chain that reads later in the run was not checked, and a line after it would vouch for it), nor once the
   * current file is found changed by something other than this journal (outside): first it looks, and the last line
   * that reads at the file's end must be its own. Past maxBytes the current file is first moved aside (moveAside). A
   * file that ends inside a line gets a line break first. Never throws: a failure, and a line not written, stand in the
   * state's write health. Read-only, nothing is written.
   * @param {object} body record.js's lineBody, or what it takes
   * @returns {object|null} the line as written, or null when nothing was
   */
  append(body) {
    if (this.readOnly) return null;
    this.verify();
    if (!this.halted && this.look() && !this.ownTail()) this.outside(this.readCurrent());
    if (this.halted) {
      this.state.noteWrite(this.what, new Error(HALTED[this.halted]));
      return null;
    }
    let line = null;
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
      appendOwnFile(this.file, `${cutShort ? '\n' : ''}${text}`);
      if (size === 0 || this.first === null) this.first = line.seq;
      this.top = { seq: line.seq, h: line.h };
      const after = statOf(this.file);
      this.mark = markOf(after, this.top);
      this.extend(size === 0 ? null : st, text, after);
      this.state.noteWrite(this.what);
      return line;
    } catch (err) {
      this.remark(line);
      this.state.noteWrite(this.what, err);
      return null;
    }
  }

  /**
   * Moves the current file aside as journal-<its first seq>.jsonl. Not when its first seq is unknown, nor over anything
   * already at that name, nor when the system refuses: the file then grows on rather than a file moved aside or a line
   * being lost, and why stands in the state's write health as "<file> (moving aside)" until a move works.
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
    } catch (err) {
      this.state.noteWrite(what, err);
      return false;
    }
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
      this.cache = null;
      return;
    }
    const line = frozen(readLine(JSON.parse(text)));
    if (before === null) this.cache = { size: st.size, mtimeMs: st.mtimeMs, lines: [line] };
    else Object.assign(this.cache, { size: st.size, mtimeMs: st.mtimeMs }).lines.push(line);
  }

  /**
   * The current file's lines that read, in file order (readLine's): the kept ones while the file is as it was. They are
   * the store's own and frozen, here and in what page and recent give: a change throws.
   */
  lines() {
    this.verify();
    const st = statOf(this.file);
    if (this.cache && st && st.isFile() && this.cache.size === st.size && this.cache.mtimeMs === st.mtimeMs) return this.cache.lines;
    if (!this.readOnly && this.halted !== 'unreadable' && (this.halted === 'outside' || !asMarked(st, this.mark))) {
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
   * A page of the whole journal from the newest back (as pageOf takes `o`): the current file's lines given (lines'),
   * then, while the page is not full, the files moved aside, newest first and one at a time — only those that may hold a
   * line before `before`, read when the page needs them, and let go when it has. A page reads PAGE_FILES of them at
   * most: past them it says there is more, and `next` is the first seq of the oldest it read, so the next page goes on
   * below them — a page of people's lines in a journal where they are few may so be short, or empty, and still go on.
   * @param {object[]} current the current file's lines (PilotJournal#lines)
   * @param {{before?:number|null, limit?:number, who?:string|null}} [o]
   * @returns {{lines:object[], more:boolean, next:number|null}}
   */
  pageOver(current, o = {}) {
    const page = pager(o);
    const full = () => ({ lines: page.lines, more: true, next: page.lines.at(-1).seq });
    for (let i = current.length - 1; i >= 0; i -= 1) if (page.take(current[i])) return full();
    const before = Number.isFinite(o.before) ? o.before : Infinity;
    const files = [...(this.moved() ?? [])].reverse().filter(({ n }) => n < before);
    for (let f = 0; f < files.length; f += 1) {
      if (f === PAGE_FILES) return { lines: page.lines, more: true, next: files[f - 1].n };
      const lines = this.movedLines(files[f].name);
      for (let i = lines.length - 1; i >= 0; i -= 1) if (page.take(lines[i])) return full();
    }
    return { lines: page.lines, more: false, next: null };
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
    for (const { name } of this.moved() ?? []) {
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
   * The last line of the whole journal that `pred` holds for: the current file's from its end, then each file moved
   * aside, newest first and one at a time, stopping at the first found. Null where none is.
   * @param {(line:object) => boolean} pred @returns {object|null}
   */
  lastWhere(pred) {
    const current = this.lines();
    for (let i = current.length - 1; i >= 0; i -= 1) if (pred(current[i])) return current[i];
    for (const { name } of [...(this.moved() ?? [])].reverse()) {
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
