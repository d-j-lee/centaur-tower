// The tower's journals of what a person wrote — memos, the prompt pool, directives, pinned north stars, an account's
// directions — are read once, when the tower starts, and written whole from memory after that. A file that is there but
// was not read (a virus scanner or a backup held it, the disk failed, the text is cut) looks like no file at all to
// such a desk, and its next write would replace what the person wrote with what little it holds. So every read and
// every write of one goes through here: a file held for a moment is read again, one that still gives nothing is
// remembered, and a write puts it aside first, whole, under a name of its own. So does a write to one that was taken only
// in part. Nothing here deletes a file or reads one put aside.
import fs from 'node:fs';
import path from 'node:path';
import { isSafeId, readOwnFile, readOwnTail, decodeText } from './state.js';

/** What the system says of a file another program holds for a moment. Windows says it often. */
const HELD = ['EPERM', 'EBUSY', 'EACCES'];
/** What it says where nothing stands: no such name, or a path through what is no folder. */
const NOT_THERE = ['ENOENT', 'ENOTDIR'];
/** How long one file is waited for: these many milliseconds before each further try. */
const WAITS = [20, 40, 60, 80];
/** How long all the files of one desk are waited for together: a state directory nobody can read must not hold its start. */
const WAIT_ALL_MS = 1000;
/** How long a write waits for the file it puts aside: a person waits for that one, whatever the start spent. */
const WAIT_MOVE_MS = 200;
/** Where a journal's entry holds its words: its text, or itself where it is no record; null where there are none. */
const wordsOf = (x) => { const words = x !== null && typeof x === 'object' && !Array.isArray(x) ? x.text : x; return words === '' ? null : words ?? null; };
/** Whether `taken`, what a desk made of a journal's entry `x` (null: nothing), holds all of its words. */
export const keepsWords = (x, taken) => wordsOf(x) === wordsOf(taken);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export class Kept {
  /** @param {{waitMs?:number}} [o] waitMs: the whole wait this reader may spend; 0 for one that only shows */
  constructor({ waitMs = WAIT_ALL_MS } = {}) {
    this.waitMs = waitMs;
    this.found = new Map();              // file (or the folder of sessions) → why nothing of it, or not all of it, was taken
    this.own = new Set();                // the files whose content this desk knows: read, looked for and not there, or written
  }

  /** `fn()`, asked again while the file is held and there is wait left; the last failure is thrown. */
  whileHeld(fn) {
    for (let i = 0; ; i += 1) {
      try { return fn(); } catch (err) {
        if (i >= WAITS.length || WAITS[i] > this.waitMs || !HELD.includes(err.code)) throw err;
        this.waitMs -= WAITS[i];
        sleep(WAITS[i]);
      }
    }
  }

  /**
   * A regular file's JSON, or null: nothing is there, or nothing of it is taken — then it is unread, and why:
   * `too_big`, larger than `max` bytes (no more than that comes into memory), or `unreadable`, the system does not give
   * it, it is no JSON, or its value is not of the `shape` asked for. A value of that shape that is not `whole`, one the
   * caller takes only a part of, is given, and unread in part (`partly`).
   * @param {string} file @param {{max?:number, shape?:(value:unknown)=>boolean, whole?:(value:any)=>boolean}} [o]
   */
  read(file, { max = null, shape = () => true, whole = () => true } = {}) {
    this.found.delete(file);
    this.own.add(file);
    try {
      const got = this.whileHeld(() => (max === null ? { bytes: readOwnFile(file), cut: false } : readOwnTail(file, max)));
      if (got === null || got.bytes === null) return null;
      if (got.cut) { this.found.set(file, 'too_big'); return null; }
      const value = JSON.parse(decodeText(got.bytes));
      if (shape(value)) {
        if (!whole(value)) this.found.set(file, 'partly');
        return value;
      }
    } catch (err) { if (NOT_THERE.includes(err.code)) return null; /* any other is said below */ }
    this.found.set(file, 'unreadable');
    return null;
  }

  /**
   * The sessions that have a folder in the state directory: none where there is no such folder yet. One that is there and
   * cannot be listed hides every session's files: it is unread as a whole (`unlisted`), and none of those files is known.
   * @param {import('./state.js').State} state @returns {string[]}
   */
  sessionIds(state) {
    const dir = path.join(state.home, 'sessions');
    this.found.delete(dir);
    try { return this.whileHeld(() => fs.readdirSync(dir)).filter(isSafeId); } catch (err) {
      if (err.code !== 'ENOENT') this.found.set(dir, 'unlisted');
      return [];
    }
  }

  /**
   * What is there and was not read, or not all of it, in the order it was met: files, and the folder of sessions where it
   * was not listed.
   * @returns {{file:string, why:'too_big'|'unreadable'|'partly'|'unlisted'}[]}
   */
  unread() { return [...this.found].map(([file, why]) => ({ file, why })); }
  isUnread(file) { return this.found.has(file); }
  /** Whether this desk knows what stands at `file`, so that writing there replaces nothing it never saw. */
  knows(file) { return this.own.has(file) && !this.found.has(file); }

  /**
   * Writes a file whole, by `put`. What stands there and this desk does not know (knows()) is first put aside; where `put`
   * then fails it is put back, unread as it was, so that the next start says so again, and `put`'s failure is thrown.
   * @param {string} file @param {number} at the time, for the name of what is put aside @param {() => void} put
   */
  write(file, at, put) {
    const why = this.found.get(file);
    const aside = this.putAside(file, at);
    try { put(); } catch (err) {
      if (aside !== null) this.putBack(aside, file, why);
      throw err;
    }
    this.own.add(file);
  }

  /**
   * A file this desk does not know is renamed beside itself, `<file>.kept-<the time, 14 digits>`, with `-2`, `-3` … where
   * that name is taken; any other is left alone. Not there, there is nothing to keep. A failure is thrown and the file
   * stays as unknown as it was: the caller writes nothing, and its next write comes here again.
   * @returns {string|null} where it is now, or null: nothing was moved
   */
  putAside(file, at) {
    if (this.knows(file)) return null;
    const base = `${file}.kept-${new Date(at).toISOString().replace(/\D/g, '').slice(0, 14)}`;
    let to = base;
    for (let n = 2; fs.lstatSync(to, { throwIfNoEntry: false }); n += 1) to = `${base}-${n}`;
    try { Kept.move(file, to); } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      to = null;
    }
    this.found.delete(file);
    return to;
  }

  /** Puts a file put aside back at its name. Something there by now, or a move that fails: it stays aside, whole. */
  putBack(aside, file, why) {
    try {
      if (fs.lstatSync(file, { throwIfNoEntry: false })) return;
      Kept.move(aside, file);
      if (why) this.found.set(file, why);
    } catch { /* it stays where it is */ }
  }

  static move(from, to) { new Kept({ waitMs: WAIT_MOVE_MS }).whileHeld(() => fs.renameSync(from, to)); }
}
