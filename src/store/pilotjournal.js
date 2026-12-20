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
// line follows the last line as written, broken or not, on a line of its own. The head is held in memory, so a line
// taken away while the tower runs is found at the next start once a line follows it. A last line taken away with
// nothing after it is not: the file alone cannot tell (D92's kind of limit, as record.js says of a file written over).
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
    this.from = FRESH;       // where the next line goes when the chain has no head
    this.top = null;         // the head: {seq, h} of the last line written or read
    this.first = null;       // the seq of the current file's first line: the name it is moved aside under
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
   * Checks the chain once and holds what it found. A file not there is an empty journal; one that cannot be read is
   * broken before its first line (seq 0, 'unreadable'). When the end of the file moved aside cannot be read, the current
   * file's first line has nothing to point at: the break is there, 'prev', at the seq that line carries.
   * @returns {{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, why:string|null, lines:number}}
   */
  verify() {
    if (this.checked) return this.checked;
    const start = this.goesOnFrom();
    let bytes;
    try { bytes = readOwnFile(this.file); } catch {
      this.from = start ?? FRESH;
      this.top = this.from.head;
      return this.hold({ ok: false, head: this.top, brokeAt: 0, why: 'unreadable', lines: 0 });
    }
    const texts = bytes === null ? [] : linesOf(bytes.toString('utf8'));
    const firstHead = texts.length ? headOf(texts[0]) : null;
    if (start) {
      const r = verifyChain(texts, { prev: start.prev, seq: start.seq, hash: this.hash });
      this.from = start;
      this.top = r.head ?? start.head;
      this.first = texts.length ? (firstHead?.seq ?? start.seq) : null;
      return this.hold({ ok: r.ok, head: this.top, brokeAt: r.brokeAt, why: r.why, lines: texts.length });
    }
    // Nothing says where this file should start: a journal with no lines starts afresh, and the break stays named.
    const first = parsed(texts[0] ?? '');
    const seq = Number.isSafeInteger(first?.seq) ? first.seq : 0;
    const r = verifyChain(texts, { prev: typeof first?.prev === 'string' ? first.prev : GENESIS, seq, hash: this.hash });
    this.from = FRESH;
    this.top = r.head;
    this.first = firstHead?.seq ?? null;
    return this.hold({ ok: false, head: this.top, brokeAt: seq, why: 'prev', lines: texts.length });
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
   * Seals a line after the head and appends it. Past maxBytes the current file is first moved aside, unless something
   * is already at that name. A file that ends inside a line gets a line break first. Never throws: a failure stands in
   * the state's write health. Read-only, nothing is written.
   * @param {object} body record.js's lineBody, or what it takes
   * @returns {object|null} the line as written, or null when nothing was
   */
  append(body) {
    if (this.readOnly) return null;
    this.verify();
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
      if (size === 0) this.first = line.seq;
      this.top = { seq: line.seq, h: line.h };
      this.state.noteWrite(this.what);
      return line;
    } catch (err) {
      this.state.noteWrite(this.what, err);
      return null;
    }
  }

  /**
   * Moves the current file aside as journal-<its first seq>.jsonl. Not when its first seq is unknown, nor over anything
   * already at that name: the file then grows on rather than a file moved aside being lost.
   * @returns {boolean} whether it moved
   */
  moveAside() {
    const name = `journal-${this.first}.jsonl`;
    if (!Number.isSafeInteger(this.first) || !MOVED.test(name)) return false;
    const aside = path.join(this.dir, name);
    if (taken(aside)) return false;
    fs.renameSync(this.file, aside);
    return true;
  }

  /** The current file's lines that read, in file order (readLine's). */
  lines() {
    let bytes;
    try { bytes = readOwnFile(this.file); } catch { return []; }
    if (bytes === null) return [];
    return linesOf(bytes.toString('utf8')).map((text) => readLine(parsed(text))).filter(Boolean);
  }

  /**
   * The current file's lines from the newest back: those before seq `before`, people's alone when `who` is 'human'.
   * @param {{before?:number|null, limit?:number, who?:string|null}} [o] limit: 1–200
   * @returns {{lines:object[], more:boolean}}
   */
  page({ before = null, limit = PAGE_DEFAULT, who = null } = {}) {
    this.verify();
    const n = Number.isFinite(limit) ? Math.min(PAGE_MAX, Math.max(1, Math.trunc(limit))) : PAGE_DEFAULT;
    const all = this.lines();
    const out = [];
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const line = all[i];
      if (Number.isFinite(before) && !(line.seq < before)) continue;
      if (who === 'human' && line.actor.kind !== 'human') continue;
      if (out.length === n) return { lines: out, more: true };
      out.push(line);
    }
    return { lines: out, more: false };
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
