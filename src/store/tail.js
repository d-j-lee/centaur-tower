// Incremental reader for an append-only JSONL file that another process is still writing.
// Works on bytes so that a multi-byte character or a half-written line is never split.
import fs from 'node:fs';

const NEWLINE = 10;
const CHUNK = 1 << 20;
const EMPTY = Buffer.alloc(0);

// A file id at or past 2^53 does not survive as a number: NTFS keeps the record's sequence number (one more each time the record
// is freed) in the top 16 bits of its 64-bit ids, and once it reaches 32 two files a few records apart can read as one.
// Such an id is asked for again, whole.
const exact = (st) => Number.isSafeInteger(st.ino) && Number.isSafeInteger(st.dev);
async function wholeId(file) {
  try { const st = await fs.promises.stat(file, { bigint: true }); return st.ino ? `${st.dev}:${st.ino}` : null; } catch { return null; }
}

export class Tail {
  constructor(file) {
    this.file = file;
    this.offset = 0;      // bytes read so far
    this.carry = EMPTY;   // bytes after the last newline (an incomplete line)
    this.lineNo = 0;
    this.starts = [];     // byte offset where each complete line starts
    this.resets = 0;
    this.size = 0;
    this.mtime = 0;
    this.id = null;       // the file read last, by device and inode; null where the file system gives no inode
  }

  get consumed() { return this.offset - this.carry.length; }

  /**
   * Feeds every newly completed line to `onLine(text, lineNo)`. If the file shrank, or another file now stands at its
   * path (another device and inode: the old one was set aside or removed and a new one written), it is read again from
   * the start, after `onReset()` gave the caller a chance to drop what it had built. A file rewritten in place to a
   * larger size, or a new one that got the old one's inode, is not told apart.
   * A consumer that throws does not make the reader lose its place: the remaining lines are still
   * delivered, each exactly once, and the first failure is thrown when the read is complete.
   * @returns {Promise<number>} number of lines delivered (-1 when the file is missing)
   */
  async readNew(onLine, onReset) {
    let st;
    try { st = await fs.promises.stat(this.file); } catch { return -1; }
    // Not the birth time: where the platform cannot tell it, Node reports the change time, which moves on every append.
    const id = st.ino ? (exact(st) ? `${st.dev}:${st.ino}` : await wholeId(this.file)) : null;
    // Gone before its id could be asked for whole: missing for now, and the id known so far is kept for the next look.
    if (id === null && st.ino) return -1;
    this.mtime = st.mtimeMs;
    const replaced = id !== null && this.id !== null && id !== this.id;
    this.id = id;
    if (st.size < this.offset || replaced) { this.offset = 0; this.carry = EMPTY; this.lineNo = 0; this.starts = []; this.resets += 1; onReset?.(); }
    this.size = st.size;
    if (st.size === this.offset) return 0;
    let delivered = 0;
    let failure = null;
    const fh = await fs.promises.open(this.file, 'r');
    try {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, st.size - this.offset));
      while (this.offset < st.size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, st.size - this.offset), this.offset);
        if (!bytesRead) break;
        const chunk = buf.subarray(0, bytesRead);
        let start = 0;
        for (let nl = chunk.indexOf(NEWLINE, start); nl !== -1; nl = chunk.indexOf(NEWLINE, start)) {
          const piece = chunk.subarray(start, nl);
          const line = this.carry.length ? Buffer.concat([this.carry, piece]) : piece;
          const lineStart = this.offset + start - this.carry.length;
          this.starts.push(lineStart);
          this.carry = EMPTY;
          try { onLine(line.toString('utf8'), this.lineNo); } catch (err) { failure ??= err; }
          this.lineNo += 1; delivered += 1;
          start = nl + 1;
        }
        // The carry always ends exactly at `this.offset`, so a line's start is offset minus carry length.
        const rest = chunk.subarray(start);
        this.offset += bytesRead;
        if (rest.length) this.carry = Buffer.concat([this.carry, rest]);
      }
    } finally {
      await fh.close();
    }
    if (failure) throw failure;
    return delivered;
  }

  /**
   * Re-reads lines `from..to` (inclusive, zero-based) from disk. A bound that is not a number means
   * "from the first line" / "that one line"; lines the file no longer holds are left out.
   */
  async readRange(from, to) {
    const first = Number.isFinite(from) ? Math.max(0, Math.trunc(from)) : 0;
    const last = Math.min(Number.isFinite(to) ? Math.trunc(to) : first, this.starts.length - 1);
    if (last < first) return [];
    const begin = this.starts[first];
    const end = last + 1 < this.starts.length ? this.starts[last + 1] : this.consumed;
    const fh = await fs.promises.open(this.file, 'r');
    try {
      const buf = Buffer.allocUnsafe(end - begin);
      // The file may have been rewritten shorter since it was indexed; what was not read is not data.
      const { bytesRead } = await fh.read(buf, 0, buf.length, begin);
      const out = [];
      for (let i = first; i <= last; i += 1) {
        const a = this.starts[i] - begin;
        const b = (i + 1 < this.starts.length ? this.starts[i + 1] : this.consumed) - begin - 1;
        if (a >= bytesRead) break;
        out.push([i, buf.subarray(a, Math.min(b, bytesRead)).toString('utf8')]);
      }
      return out;
    } finally {
      await fh.close();
    }
  }
}
