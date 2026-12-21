// The decision journal (D113): one file per account, <state>/pilot/<account>/journal.jsonl, the owner's alone, its lines
// chained by hash (src/core/pilot/record.js). The tower is its one writer. The hook never reads it, and nobody reads it
// as an order or a grant (D6).
//
// Not the state directory's appendLog: past 4 MiB that keeps only the newer half of a journal, and a chain cut at the
// front no longer verifies. Past JOURNAL_MAX_BYTES this file is moved aside whole, as journal-<its first seq>.jsonl, and
// the chain goes on in a new file whose first line points at the last line of the old one. No file moved aside is
// deleted or written over (how long they are kept is S75's question).
//
// The check runs once, before anything else is read or written: the whole current file, going on from the last line
// that reads in the file moved aside most recently. A break stands for as long as this store does (brokenAt); the next
// line follows the last line as written, broken or not, on a line of its own. While the file cannot be read no line is
// written: there is no head to follow, and a guessed one would start a second chain. The head is held in memory, so a
// line taken away while the tower runs is found at the next start once a line follows it. A last line taken away with
// nothing after it is not: the file alone cannot tell (D92's kind of limit, as record.js says of a file written over).
//
// A move aside the system refuses (on Windows, a file another program holds open) loses no line: the line goes into the
// current file, which grows past the limit, the refusal stands in the state's write health under its own name, and the
// next line tries again. No retry waits.
//
// The lines that pages read are kept with the size and time of the file they came from, read again when either
// differs, and go on with each line this store appends: the tower is the one writer. Each kept line is built from the
// text in the file and frozen whole, so nothing a caller does to a line it was given makes a page disagree with the file.
//
// Nothing is made on disk until a line is written, and a read-only journal writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendOwnFile, readOwnFile, readOwnTail } from './state.js';
import { GENESIS, sealLine, verifyChain, readLine } from '../core/pilot/record.js';

/** Past this size the current file is moved aside before the next line. */
export const JOURNAL_MAX_BYTES = 8 * 1024 * 1024;
/** How much of the end of the file moved aside is read to find its last line. */
const TAIL_BYTES = 64 * 1024;
const DIR_MODE = 0o700;
/** A file moved aside: journal-<its first seq>.jsonl. */
const MOVED = /^journal-(\d+)\.jsonl$/;
/** Where a journal with nothing moved aside starts. */
const FRESH = Object.freeze({ prev: GENESIS, seq: 1, head: null });
const PAGE_MAX = 200;
const PAGE_DEFAULT = 100;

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
 * A page of a journal's lines from the newest back: those before seq `before`, people's alone when `who` is 'human',
 * `limit` of them (1–200, 100 unless it is a number), and whether there are more. Pure: a reader that holds the lines
 * already (the journal route, which counts its tally from the same read) pages them as PilotJournal#page does.
 * @param {object[]} lines the journal's lines, in file order (PilotJournal#lines)
 * @param {{before?:number|null, limit?:number, who?:string|null}} [o] before counts only when it is a number
 * @returns {{lines:object[], more:boolean}}
 */
export function pageOf(lines, { before = null, limit = PAGE_DEFAULT, who = null } = {}) {
  const n = Number.isFinite(limit) ? Math.min(PAGE_MAX, Math.max(1, Math.trunc(limit))) : PAGE_DEFAULT;
  const out = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (Number.isFinite(before) && !(line.seq < before)) continue;
    if (who === 'human' && line.actor.kind !== 'human') continue;
    if (out.length === n) return { lines: out, more: true };
    out.push(line);
  }
  return { lines: out, more: false };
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

export class PilotJournal {
  /**
   * @param {{state:import('./state.js').State, partition:string, clock?:() => number, readOnly?:boolean, maxBytes?:number,
   *   hash?:(text:string) => string}} o partition: an account id (State#pilotDir refuses any other name)
   */
  constructor({ state, partition, clock = Date.now, readOnly = false, maxBytes = JOURNAL_MAX_BYTES, hash = utf16Hash }) {
    this.state = state;
    this.partition = partition;
    this.dir = state.pilotDir(partition);
    this.file = path.join(this.dir, 'journal.jsonl');
    this.what = `pilot/${partition}/journal.jsonl`;
    this.clock = clock;
    this.readOnly = readOnly;
    this.maxBytes = maxBytes;
    this.hash = hash;
    this.checked = null;     // what the check found, held
    this.unread = false;     // the file could not be read at the last check: no line follows a head not seen
    this.from = FRESH;       // where the next line goes when the chain has no head
    this.top = null;         // the head: {seq, h} of the last line written or read
    this.first = null;       // the seq of the current file's first line: the name it is moved aside under
    this.cache = null;       // {size, mtimeMs, lines}: the current file's lines (readLine's) and the file they came from
  }

  /**
   * Where the current file goes on from: after the last line that reads in the file moved aside most recently (the
   * largest first seq), or from the start when nothing was moved aside. null when that file's end cannot be read.
   * @returns {{prev:string, seq:number, head:{seq:number, h:string}|null}|null}
   */
  goesOnFrom() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch (err) { return err.code === 'ENOENT' ? FRESH : null; }
    let latest = null;
    for (const name of names) {
      const m = MOVED.exec(name);
      const n = m ? Number(m[1]) : NaN;
      if (Number.isSafeInteger(n) && (latest === null || n > latest.n)) latest = { n, name };
    }
    if (latest === null) return FRESH;
    let tail;
    try { tail = readOwnTail(path.join(this.dir, latest.name), TAIL_BYTES); } catch { return null; }
    if (tail === null) return null;
    const pieces = linesOf(tail.bytes.toString('utf8'));
    if (tail.cut) pieces.shift();          // the read began inside a line
    for (let i = pieces.length - 1; i >= 0; i -= 1) {
      const head = headOf(pieces[i]);
      if (head) return { prev: head.h, seq: head.seq + 1, head };
    }
    return null;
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
   * Checks the chain over the file as it now is: what it found, where the next line goes, and the read error if any.
   * A file not there is an empty journal; one that cannot be read is broken before its first line (seq 0,
   * 'unreadable'). When the end of the file moved aside cannot be read, the current file's first line has nothing to
   * point at: the break is there, 'prev', at the seq that line carries.
   */
  check() {
    const start = this.goesOnFrom();
    const { texts, st, err } = this.readCurrent();
    if (err) {
      const from = start ?? FRESH;
      return { result: { ok: false, head: from.head, brokeAt: 0, why: 'unreadable', lines: 0 }, from, top: from.head, first: null, err };
    }
    this.remember(st, texts);
    const firstHead = texts.length ? headOf(texts[0]) : null;
    if (start) {
      const r = verifyChain(texts, { prev: start.prev, seq: start.seq, hash: this.hash });
      const top = r.head ?? start.head;
      return { result: { ok: r.ok, head: top, brokeAt: r.brokeAt, why: r.why, lines: texts.length }, from: start, top, first: texts.length ? (firstHead?.seq ?? start.seq) : null };
    }
    // Nothing says where this file should start: a journal with no lines starts afresh, and the break stays named.
    const first = parsed(texts[0] ?? '');
    const seq = Number.isSafeInteger(first?.seq) ? first.seq : 0;
    const r = verifyChain(texts, { prev: typeof first?.prev === 'string' ? first.prev : GENESIS, seq, hash: this.hash });
    return { result: { ok: false, head: r.head, brokeAt: seq, why: 'prev', lines: texts.length }, from: FRESH, top: r.head, first: firstHead?.seq ?? null };
  }

  /** Takes where the next line goes from a check. */
  adopt({ from, top, first, err }) {
    this.from = from;
    this.top = top;
    this.first = first;
    this.unread = Boolean(err);
  }

  /**
   * Checks the chain once (check) and holds what it found.
   * @returns {{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, why:string|null, lines:number}}
   */
  verify() {
    if (this.checked) return this.checked;
    const found = this.check();
    this.adopt(found);
    return this.hold(found.result);
  }

  /** Holds what the check found, frozen. */
  hold({ ok, head, brokeAt, why, lines }) {
    this.checked = Object.freeze({ ok, head: head ? Object.freeze({ seq: head.seq, h: head.h }) : null, brokeAt, why, lines });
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
   * Seals a line after the head and appends it. While the file could not be read the check runs again first, and no
   * line is written until it reads; the break the first check found stands. Past maxBytes the current file is first
   * moved aside (moveAside). A file that ends inside a line gets a line break first. Never throws: a failure stands in
   * the state's write health. Read-only, nothing is written.
   * @param {object} body record.js's lineBody, or what it takes
   * @returns {object|null} the line as written, or null when nothing was
   */
  append(body) {
    if (this.readOnly) return null;
    this.verify();
    if (this.unread) {
      const again = this.check();
      if (again.err) {
        this.state.noteWrite(this.what, again.err);
        return null;
      }
      this.adopt(again);
    }
    try {
      const [seq, prev] = this.top ? [this.top.seq + 1, this.top.h] : [this.from.seq, this.from.prev];
      const line = sealLine(body, { seq, prev, at: this.clock(), hash: this.hash });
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
      this.extend(size === 0 ? null : st, text);
      this.state.noteWrite(this.what);
      return line;
    } catch (err) {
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
   * before (`before`: its lstat, or null when the line began the file), and are let go otherwise.
   */
  extend(before, text) {
    let st = null;
    try { st = fs.lstatSync(this.file); } catch { /* read again next time */ }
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
    let st;
    try { st = fs.lstatSync(this.file); } catch {
      this.cache = null;
      return [];
    }
    if (this.cache && st.isFile() && this.cache.size === st.size && this.cache.mtimeMs === st.mtimeMs) return this.cache.lines;
    const read = this.readCurrent();
    if (read.err) {
      this.cache = null;
      return [];
    }
    return this.remember(read.st, read.texts);
  }

  /**
   * The current file's lines from the newest back, a page of them (pageOf).
   * @param {{before?:number|null, limit?:number, who?:string|null}} [o] as pageOf takes them
   * @returns {{lines:object[], more:boolean}}
   */
  page(o = {}) {
    this.verify();
    return pageOf(this.lines(), o);
  }

  /**
   * The current file's lines at or after `since`, oldest first: what tallyOf counts.
   * @param {{since?:number}} [o] @returns {object[]}
   */
  recent({ since = -Infinity } = {}) {
    this.verify();
    return this.lines().filter((line) => line.at !== null && line.at >= since);
  }
}
