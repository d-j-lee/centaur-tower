// The workspace reader (D40): the files of a session's project, read only, for the human at the tower. The rules that
// need no disk are in src/core/pathpolicy.js; this module asks the disk where a path really leads, opens the file and
// judges what it opened.
//
// - A path is resolved as text first (resolveIn), then by the disk: the real path of the root and of the target, the
//   target inside the root. A link inside the workspace is followed; one that leads out is refused. The target's real
//   path is judged whole as a root is (placeRefusal): a browser profile under a root one folder above it stays shut.
// - A file is opened with O_RDONLY | O_NONBLOCK | O_NOFOLLOW (each where the platform defines it) and judged by fstat on
//   that descriptor: only a regular file is read. A FIFO opens without waiting for a writer and is refused; a socket
//   does not open; a file swapped for something else after the listing is judged as what it is now.
// - What was opened is the file that was checked (pinned): its (dev, ino) by fstat equals the lstat of the checked real
//   path taken before the open; on Linux, /proc/self/fd names the checked path; after the open the real path is still
//   itself. A folder on the way swapped for a link between the check and the open is refused ('changed'). A listing
//   reads the directory it opened (through /proc/self/fd on Linux) and checks the same after listing.
// - Every text goes through redact() first, then a secrets file's value masker (maskValues). A head is cut on the raw
//   text at a line break and masked; it is kept only as far as it reads the same as the masked read with 8 KiB more,
//   so no piece of a secret across the cut shows. A tail drops its first, partial line before it is masked.
// - A file is an image only when its first bytes say so, never under a masked name, never when its bytes carry a
//   credential; anything else named like an image is read as text.
// - A directory listing reads at most 2,000 entries; nothing is walked recursively.
// - Every read is asynchronous: a slow disk holds up the request that asked, never the tower.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact, MASK } from '../core/redact.js';
import { isScratchPath, isWithin, relPath } from '../core/text.js';
import { fileKeyOf, spelledPath, wholePath } from '../core/evidence.js';
import { LIMITS, canonicalPath, cleanOutput, fileKindOf, imageTypeOf, inClaudeDir, isHeavy, isNetworkPath, maskKeyTail, maskKindOf, maskValues, mayAskDisk, placeRefusal, policyWhy, resolveIn, rootKind, windowsRefusal } from '../core/pathpolicy.js';
import { centaurHome, claudeRoot } from './paths.js';

const WIN = process.platform === 'win32';
const FOLDS = WIN || process.platform === 'darwin';            // a file system that folds case, as the platform's default does
const { O_RDONLY = 0, O_NONBLOCK = 0, O_NOFOLLOW = 0, O_DIRECTORY = 0 } = fs.constants;
const OPEN_FLAGS = O_RDONLY | O_NONBLOCK | O_NOFOLLOW;
const DIR_FLAGS = O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_DIRECTORY;
const TASK_ID = /^[A-Za-z0-9]{1,64}$/;

// Claude Code's directories as the disk spells them, each asked once: a directory the human configured, not a path a
// transcript chose. Only an answer is kept; one not there yet is asked again the next time.
const REAL_DIRS = new Map();
function realDirOf(dir) {
  if (REAL_DIRS.has(dir)) return REAL_DIRS.get(dir);
  if (!path.isAbsolute(dir) || isNetworkPath(dir)) return null;
  try {
    const real = fs.realpathSync(dir);
    REAL_DIRS.set(dir, real);
    return real;
  } catch { return null; }
}

/**
 * The directories rootKind() measures against, and whether paths are read by Windows' rules (`win`, see canonicalPath()):
 * from this machine unless given.
 */
export function envOf(env = {}) {
  const home = env.home ?? os.homedir();
  // Claude Code's directories: the one this machine's Claude Code uses (or the one given), every one the tower reads with
  // --root (`roots`), and ~/.claude, each refused as ~/.claude is (inClaudeDir()). Each is there as it is written and as
  // its real path: a dotfiles link (~/.claude or a --root that leads to another folder) is refused under both spellings.
  const given = [...[env.claude ?? claudeRoot()].flat(), ...(Array.isArray(env.roots) ? env.roots : [])].filter((x) => typeof x === 'string' && x);
  const claude = [...given, ...[...given, typeof home === 'string' && home ? path.join(home, '.claude') : null].filter(Boolean).map(realDirOf).filter(Boolean)];
  return { home, tmp: env.tmp ?? os.tmpdir(), state: env.state ?? centaurHome(), claude: [...new Set(claude)], win: env.win ?? WIN };
}

/** Is `p` the directory `dir` or inside it? Both real paths; case folded on Windows. */
function inside(p, dir) {
  const r = WIN ? path.relative(dir.toLowerCase(), p.toLowerCase()) : path.relative(dir, p);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));     // "..notes" is a name inside
}
const slash = (p) => p.split(path.sep).join('/');

/**
 * Why a file-system error refuses a path, as a word the page can say. ELOOP from realpath is a loop of links; from an
 * open with O_NOFOLLOW (`opening`), it is a link where a file was a moment ago.
 */
function whyOf(err, opening = false) {
  switch (err?.code) {
    case 'ENOENT': case 'ENOTDIR': return 'missing';
    case 'ELOOP': return opening ? 'link' : 'loop';
    case 'ENXIO': case 'EOPNOTSUPP': case 'ENODEV': case 'EISDIR': return 'not_file';      // a socket, a device, a directory
    default: return 'unreadable';
  }
}

/**
 * Is any directory on the way to `abs`, or the file itself, a link (a junction on Windows)? Each is asked with lstat,
 * from the top: an 8.3 short name is not a link and passes.
 * @returns {Promise<boolean|string>} true, false, or why it could not be asked
 */
async function linkOnTheWay(abs) {
  const resolved = path.resolve(abs);
  const { root } = path.parse(resolved);
  let at = root;
  for (const seg of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    at = path.join(at, seg);
    try { if ((await fs.promises.lstat(at)).isSymbolicLink()) return true; } catch (err) { return whyOf(err); }
  }
  return false;
}

const samePath = (a, b) => (FOLDS ? a.toLowerCase() === b.toLowerCase() : a === b);
const sameSegs = (a, b) => a.length === b.length && a.every((seg, i) => seg.toLowerCase() === b[i].toLowerCase() || /~\d/.test(b[i]));
/**
 * Is `real` (a real path) the path `full` names, link-free as it was checked? The same text, or, on Windows (`win`), the
 * same folders where each 8.3 short name of `full` ("RUNNER~1") stands for whatever long name the disk has for it.
 * On a mapped network drive or a SUBST drive the real path starts with the drive's target ("H:\\" is "\\\\srv\\share\\"),
 * so given `rootReal`, the real path of `full`'s drive root, that part is taken as the root and the rest must match.
 */
export function samePlace(real, full, win = WIN, rootReal = null) {
  if (win ? real.toLowerCase() === full.toLowerCase() : samePath(real, full)) return true;
  if (!win) return false;
  const a = real.split(/[\\/]/);
  if (sameSegs(a, full.split(/[\\/]/))) return true;
  const { root } = path.win32.parse(full);
  const base = typeof rootReal === 'string' ? rootReal.replace(/[\\/]+$/, '') : '';
  if (!root || !base) return false;
  const head = base.split(/[\\/]/);
  return a.length > head.length && head.every((seg, i) => seg.toLowerCase() === a[i].toLowerCase())
    && sameSegs(a.slice(head.length), full.slice(root.length).split(/[\\/]/));
}

/** samePlace() as the disk answers it: on Windows the drive root's own real path is asked for only when it is needed. */
async function samePlaceOnDisk(real, full) {
  if (samePlace(real, full)) return true;
  if (!WIN) return false;
  const rootReal = await fs.promises.realpath(path.parse(full).root).catch(() => null);
  return samePlace(real, full, WIN, rootReal);
}

/** The path the kernel has for an open descriptor (Linux, /proc/self/fd), or null where it cannot say. */
async function fdPath(fh) {
  if (process.platform !== 'linux') return null;
  try { return await fs.promises.readlink(`/proc/self/fd/${fh.fd}`); } catch { return null; }
}

// Which file a stat names, by device and file id, asked for whole ({ bigint: true }): as a number, a file id past 2^53
// (NTFS keeps a record's sequence number in its top 16 bits) may read as another file's.
const WHOLE = { bigint: true };
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

/**
 * Is the open descriptor the file that was checked at `real`? Its (dev, ino) equals the lstat taken before the open
 * (`before`, whole); where the kernel names it, it is named `real`; and `real` is still its own real path, still that file.
 */
async function pinned(fh, real, before) {
  const st = await fh.stat(WHOLE);
  if (!sameFile(st, before)) return false;
  const named = await fdPath(fh);
  if (named !== null && named !== real) return false;
  try {
    if (!samePath(await fs.promises.realpath(real), real)) return false;
    return sameFile(await fs.promises.lstat(real, WHOLE), st);
  } catch { return false; }
}

/**
 * Opens a checked real path and makes sure what opened is what was checked.
 * @returns {Promise<{fh:import('node:fs/promises').FileHandle, st:import('node:fs').Stats}|{why:string, err?:Error}>}
 */
async function openPinned(real, flags = OPEN_FLAGS) {
  let before;
  try { before = await fs.promises.lstat(real, WHOLE); } catch (err) { return { why: whyOf(err), err }; }
  let fh;
  // What lstat saw a moment ago is gone or is something else now: a folder that is a link (ENOTDIR), a file that is one (ELOOP).
  try { fh = await fs.promises.open(real, flags); } catch (err) { return { why: err.code === 'ENOTDIR' ? 'changed' : whyOf(err, true), err }; }
  try {
    const st = await fh.stat();
    if (await pinned(fh, real, before)) return { fh, st };
    await fh.close().catch(() => {});
    return { why: 'changed' };
  } catch (err) {
    await fh.close().catch(() => {});
    return { why: whyOf(err), err };
  }
}

/**
 * Where a path asked inside a root really is: the real root, the real target, and the target's path inside the root.
 * @returns {Promise<{ok:true, realRoot:string, real:string, rel:string}|{ok:false, why:string}>}
 */
async function locate(root, rel, env) {
  const at = resolveIn(root, rel, { win: env.win });
  if (!at.ok) return at;
  // The asked path's own policy: a link named like a key folder is not followed into anything.
  const asked = policyWhy(at.rel);
  if (asked.act === 'refuse') return { ok: false, why: asked.why };
  let realRoot;
  try { realRoot = await fs.promises.realpath(root); } catch (err) { return { ok: false, why: whyOf(err) }; }
  // A directory that is a link to the home directory is the home directory.
  const kind = rootKind(realRoot, env);
  if (kind !== 'project') return { ok: false, why: kind === 'broad' ? 'broad_root' : 'refused_root' };
  let real;
  try { real = await fs.promises.realpath(at.abs); } catch (err) { return { ok: false, why: whyOf(err) }; }
  if (!inside(real, realRoot)) return { ok: false, why: 'link_outside' };
  const relReal = slash(path.relative(realRoot, real));
  const policy = policyWhy(relReal);
  if (policy.act === 'refuse') return { ok: false, why: policy.why };
  // Judged whole, as a root is: a browser's profile folder under a root one folder above it ("…/Google", "Chrome/…").
  const place = relReal ? placeRefusal(real, env) : null;
  if (place) return { ok: false, why: place };
  return { ok: true, realRoot, real, rel: relReal, env };
}

// ── listing ─────────────────────────────────────────────────────────────────────────────────────
/**
 * One directory of a root: at most `max` entries, directories first. Each says what it is and, for what would not
 * open, why: a key, a key folder, a link out of the workspace, something that is not a regular file.
 * @returns {Promise<{path:string, entries:{name:string, kind:'dir'|'file'|'link'|'other', size?:number, mtime?:number, why?:string,
 *   heavy?:true, mask?:true, target?:string}[], truncated:boolean}|{why:string}>}
 */
export async function list(root, rel = '', { max = LIMITS.listEntries, env } = {}) {
  const at = await locate(root, rel, envOf(env));
  if (!at.ok) return { why: at.why };
  // The directory checked is the one listed: opened and pinned where the platform opens a directory, read through its
  // descriptor where the kernel names one, and checked again after the listing everywhere.
  let before;
  try { before = await fs.promises.lstat(at.real, WHOLE); } catch (err) { return { why: whyOf(err) }; }
  if (!before.isDirectory()) return { why: 'not_dir' };
  let pin = null;
  if (O_DIRECTORY) {
    pin = await openPinned(at.real, DIR_FLAGS);
    if (pin.why) return { why: pin.why };
  }
  const dirents = [];
  let truncated = false;
  try {
    const through = pin && (await fdPath(pin.fh)) !== null ? `/proc/self/fd/${pin.fh.fd}` : at.real;
    const dir = await fs.promises.opendir(through);
    for await (const d of dir) {
      if (dirents.length >= max) { truncated = true; break; }      // leaving the loop closes the directory
      dirents.push(d);
    }
    const now = await fs.promises.lstat(at.real, WHOLE);
    if (!samePath(await fs.promises.realpath(at.real), at.real) || !sameFile(now, before)) return { why: 'changed' };
  } catch (err) {
    return { why: err.code === 'ENOTDIR' ? 'not_dir' : whyOf(err) };
  } finally { await pin?.fh?.close().catch(() => {}); }
  const entries = await Promise.all(dirents.map((d) => entryOf(at, d)));
  entries.sort((a, b) => (a.kind === 'dir') !== (b.kind === 'dir') ? (a.kind === 'dir' ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { path: at.rel, entries, truncated };
}

async function entryOf(at, d) {
  const name = d.name;
  const child = at.rel ? `${at.rel}/${name}` : name;
  const full = path.join(at.real, name);
  // What the entry is, as lstat says it, not as the listing types it: on Node 20 on Windows (CI) a link out of the
  // workspace was listed without link_outside. Gone since the listing, the listing's word stands.
  let st = null;
  try { st = await fs.promises.lstat(full); } catch { /* gone since the listing */ }
  const is = st ?? d;
  const e = { name, kind: is.isSymbolicLink() ? 'link' : is.isDirectory() ? 'dir' : is.isFile() ? 'file' : 'other' };
  if (e.kind === 'dir' && isHeavy(name)) e.heavy = true;
  const policy = policyWhy(child);
  if (policy.act === 'refuse') e.why = policy.why;
  else if (policy.act === 'mask') e.mask = true;
  const win = at.env.win || /^[A-Za-z]:[\\/]|^[\\/]{2}/.test(at.realRoot) ? windowsRefusal(name) : null;
  if (win && !e.why) e.why = win;                      // listed, but a request for it would be refused: say so here
  const place = placeRefusal(full, at.env);            // a browser profile folder whose trail starts above the root
  if (place && !e.why) e.why = place;
  if (e.kind === 'other') e.why = 'not_file';
  if (e.kind === 'link') {
    try {
      const real = await fs.promises.realpath(full);
      if (!inside(real, at.realRoot)) e.why = 'link_outside';
      else {
        e.target = slash(path.relative(at.realRoot, real));
        const target = policyWhy(e.target);
        if (target.act === 'refuse' && !e.why) e.why = target.why;
        const there = placeRefusal(real, at.env);
        if (there && !e.why) e.why = there;
      }
    } catch (err) { if (!e.why) e.why = whyOf(err); }
  }
  if (st && (e.kind === 'file' || e.kind === 'dir')) {
    if (e.kind === 'file') e.size = st.size;
    e.mtime = Math.round(st.mtimeMs);
  }
  return e;
}

// ── reading ─────────────────────────────────────────────────────────────────────────────────────
/** A NUL in the first bytes, or more than one in a hundred characters undecodable: not text. UTF-16 with a BOM is text. */
function looksBinary(buf) {
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) return false;
  const head = buf.subarray(0, LIMITS.sniffBytes);
  if (head.includes(0)) return true;
  const text = head.toString('utf8');
  let bad = 0;
  for (const c of text) if (c === '�') bad += 1;
  return bad > 8 && bad / Math.max(1, text.length) > 0.01;
}
function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  return buf.toString('utf8').replace(/^﻿/, '');
}
const masks = (text) => { let n = 0; for (let i = text.indexOf(MASK); i !== -1; i = text.indexOf(MASK, i + MASK.length)) n += 1; return n; };

/**
 * Masks a text: every credential shape redact() knows, on the text as it is written (a private key needs its BEGIN line,
 * which masking a value first would take away), then every value of a secrets file.
 */
function maskText(text, kind) {
  const before = masks(text);
  let out = redact(text);
  const patterns = Math.max(0, masks(out) - before);
  let values = 0;
  if (kind) ({ text: out, count: values } = maskValues(out, kind));
  return { text: out, masked: { values, patterns } };
}

/** The raw head of a read: up to `limit` bytes, ending after a line break, or at a character's end in a text without one. */
function rawHead(bytes, limit) {
  const le = bytes[0] === 0xff && bytes[1] === 0xfe;
  if (le || (bytes[0] === 0xfe && bytes[1] === 0xff)) {                       // UTF-16 with its BOM: two bytes a unit
    let end = Math.min(limit, bytes.length) & ~1;
    for (let i = end - 2; i >= 2; i -= 2) if (bytes[i + (le ? 0 : 1)] === 0x0a && bytes[i + (le ? 1 : 0)] === 0) return bytes.subarray(0, i + 2);
    const high = le ? bytes[end - 1] : bytes[end - 2];
    if (end >= 4 && high >= 0xd8 && high <= 0xdb) end -= 2;                    // not half a surrogate pair
    return bytes.subarray(0, end);
  }
  const at = bytes.lastIndexOf(0x0a, limit - 1);
  if (at !== -1) return bytes.subarray(0, at + 1);
  let end = Math.min(limit, bytes.length);
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;                   // not inside a UTF-8 sequence
  return bytes.subarray(0, end);
}

/**
 * The head of a read too long to show whole. The raw text is cut first, at a line break within `limit` bytes, and the
 * cut is masked. A secret across the cut is not known to the masks once cut; so the masked cut is kept only as far as
 * it reads the same as the whole read (the head plus 8 KiB) masked, and where the two part, back to a line break.
 */
function headOf(bytes, limit, kind) {
  const cut = maskText(decode(rawHead(bytes, limit)), kind);
  const whole = maskText(decode(bytes), kind).text;
  const a = cut.text;
  let n = 0;
  while (n < a.length && a.charCodeAt(n) === whole.charCodeAt(n)) n += 1;
  let text = a.slice(0, n);
  if (n < a.length) {
    const m = text.lastIndexOf(MASK[0]);
    if (m !== -1 && m + MASK.length > text.length && (a.startsWith(MASK, m) || whole.startsWith(MASK, m))) text = text.slice(0, m);   // not half a mask
    const nl = text.lastIndexOf('\n');
    if (nl !== -1) text = text.slice(0, nl + 1);
    else if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1);
  }
  // What was hidden, of what is shown.
  const left = masks(text);
  const patterns = Math.min(cut.masked.patterns, left);
  return { text, masked: { values: Math.min(cut.masked.values, left - patterns), patterns } };
}

/** The image a file's bytes are, or null: never under a masked name, never one whose bytes hold a credential. */
async function imageOf(fh, st, name) {
  if (maskKindOf(name)) return null;
  const sniff = Buffer.alloc(16);
  const { bytesRead: n } = await fh.read(sniff, 0, sniff.length, 0);
  const type = imageTypeOf(sniff.subarray(0, n));
  if (!type) return null;
  if (st.size > LIMITS.imageBytes) return { tooLarge: true };
  const buf = Buffer.alloc(st.size);
  let got = 0;
  while (got < st.size) {
    const { bytesRead } = await fh.read(buf, got, st.size - got, got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  const bytes = buf.subarray(0, got);
  const asText = bytes.toString('latin1');
  if (redact(asText) !== asText) return null;                                 // a key appended to a PNG is not a picture
  return { dataUrl: `data:${type};base64,${bytes.toString('base64')}` };
}

/**
 * Opens a real path and reads it as the viewer shows it.
 * @param {string} real the file's real path @param {string} shown the path the answer names
 */
async function readAt(real, shown, { maxKiB = LIMITS.wholeKiB } = {}) {
  const opened = await openPinned(real);
  if (opened.why) return { path: shown, kind: 'refused', why: opened.why };
  const { fh, st } = opened;
  try {
    if (!st.isFile()) return { path: shown, kind: 'refused', why: 'not_file' };
    const base = { path: shown, size: st.size, mtime: Math.round(st.mtimeMs), nlink: st.nlink };
    const name = path.basename(real);
    let kind = fileKindOf(name);
    if (kind === 'image') {
      const image = await imageOf(fh, st, name);
      if (image?.tooLarge) return { ...base, kind: 'refused', why: 'too_large' };
      if (image) return { ...base, kind: 'image', truncated: false, masked: { values: 0, patterns: 0 }, dataUrl: image.dataUrl };
      kind = 'text';                                                           // named like an image, read like any text
    }
    if (st.size > LIMITS.neverBytes) return { ...base, kind: 'refused', why: 'too_large' };
    const whole = Math.min(LIMITS.neverBytes, Math.max(1, Math.trunc(Number(maxKiB) || LIMITS.wholeKiB)) * 1024);
    const limit = st.size <= whole ? st.size : Math.min(LIMITS.headKiB * 1024, whole);
    const truncated = st.size > limit;
    const want = truncated ? Math.min(st.size, limit + LIMITS.slackBytes) : st.size;
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await fh.read(buf, got, want - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    const bytes = buf.subarray(0, got);
    if (looksBinary(bytes)) return { ...base, kind: 'binary', why: 'not_text' };
    const masked = truncated ? headOf(bytes, limit, maskKindOf(name)) : maskText(decode(bytes), maskKindOf(name));
    return { ...base, kind, truncated, masked: masked.masked, text: masked.text };
  } catch (err) {
    return { path: shown, kind: 'refused', why: whyOf(err) };
  } finally { await fh.close().catch(() => {}); }
}

/**
 * One file of a root.
 * @param {{maxKiB?:number, env?:object}} [opts] maxKiB: read whole up to this (policy workspace.maxFileKiB), else a 256 KiB head
 * @returns {Promise<{path:string, kind:'text'|'markdown'|'image'|'binary'|'refused', size?:number, mtime?:number, nlink?:number,
 *   truncated?:boolean, masked?:{values:number, patterns:number}, text?:string, dataUrl?:string, why?:string}>}
 */
export async function read(root, rel, { maxKiB, env } = {}) {
  const at = await locate(root, rel, envOf(env));
  if (!at.ok) return { path: typeof rel === 'string' ? rel.slice(0, LIMITS.pathChars) : '', kind: 'refused', why: at.why };
  return readAt(at.real, at.rel, { maxKiB });
}

// ── roots and the files a session wrote ─────────────────────────────────────────────────────────
const isAbsolute = (p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}/.test(p);
/**
 * Is it written as a path in the writer's home directory, which the text does not place (`~/notes.md`)? "~name/notes.md" is
 * not taken for one here: the session's own list cuts a path of its directory short, so it can be the folder "~name" in
 * it. So can "~/notes.md" be the folder "~" in it: touched() asks the count.
 */
const underHome = (p) => /^~[\\/]/.test(p);

/**
 * The directories of a session the viewer may start from: where it is now, and where it started.
 * @returns {{path:string, kind:'project'|'broad'|'refused', why:null|'broad_root'|'refused_root'}[]}
 */
export function rootsOf(detail, env) {
  const e = envOf(env);
  const out = [];
  for (const dir of [detail?.resume?.cwd, detail?.cwd]) {
    if (typeof dir !== 'string' || !dir || out.some((r) => r.path === dir)) continue;
    const kind = rootKind(dir, e);
    out.push({ path: dir, kind, why: kind === 'project' ? null : kind === 'broad' ? 'broad_root' : 'refused_root' });
  }
  return out;
}

/** A file's path as the session model keeps it (relative to the directory the session was in when it wrote it), made absolute. */
function absoluteOf(p, cwd) {
  if (isAbsolute(p) || !cwd) return p;
  const sep = /^[A-Za-z]:|^[\\/]{2}/.test(cwd) ? '\\' : '/';
  return `${cwd.replace(/[\\/]+$/, '')}${sep}${sep === '\\' ? p.replace(/\//g, '\\') : p}`;
}

/** The files the session changed (Edit, Write), as its model keeps them, most changed first. */
function changedFiles(detail) {
  return (Array.isArray(detail?.files) ? detail.files : [])
    .filter((f) => f && typeof f.path === 'string' && f.path && (Number(f.edits) || 0) + (Number(f.writes) || 0) > 0)
    .sort((a, b) => ((b.edits ?? 0) + (b.writes ?? 0)) - ((a.edits ?? 0) + (a.writes ?? 0)) || (b.last ?? 0) - (a.last ?? 0));
}

/**
 * The session's detail with each file it changed placed where it was written: the session model keeps a path relative
 * to the directory the session was in then, which is not always where it is now (a move into a worktree). `cwdAt(line)`
 * says the directory of the record at that line — the file's last touch, which kept the same relative path.
 * @param {(line:number) => Promise<string|null>} cwdAt
 */
export async function placeFiles(detail, cwdAt) {
  // A file the session changed is placed where its last edit was written from (editCwd, src/core/session.js): a read of
  // the same relative path from another directory since moves its last touch (lastLine), not the file it changed (E14).
  const own = (f) => typeof f?.cwd !== 'string' && typeof f?.editCwd === 'string' && f.editCwd !== '';
  if (Array.isArray(detail?.files) && detail.files.some(own)) detail = { ...detail, files: detail.files.map((f) => (own(f) ? { ...f, cwd: f.editCwd } : f)) };
  const need = changedFiles(detail).filter((f) => !isAbsolute(f.path) && typeof f.cwd !== 'string' && Number.isInteger(f.lastLine)).slice(0, LIMITS.touched);
  const lines = [...new Set(need.map((f) => f.lastLine))];
  const cwd = new Map();
  for (let i = 0; i < lines.length; i += 16) {
    await Promise.all(lines.slice(i, i + 16).map(async (l) => { cwd.set(l, await Promise.resolve().then(() => cwdAt(l)).catch(() => null)); }));
  }
  if (!cwd.size) return detail;
  return { ...detail, files: detail.files.map((f) => (need.includes(f) && typeof cwd.get(f.lastLine) === 'string' ? { ...f, cwd: cwd.get(f.lastLine) } : f)) };
}

/**
 * The files the session and its subagents changed (Edit, Write), most changed first: what the viewer opens first. Each
 * path is spelled as canonicalPath() spells it, one under "~" as it was written, and a file is listed once however it was
 * spelled (fileKeyOf; the directory the session started in says whether case tells two files under "~" apart).
 *
 * First the files the session's count counts (counts.files), none of them scratch: its own (`filesOwn`), then those its
 * subagents changed (`filesByAgents`), whose counts go to the session's row where it changed the file too, and else to a
 * row marked `byAgents`. What is left of the session's own list (`files`) is what the count leaves out: its scratch files.
 * A path that list keeps relative is taken against the directory it was written from (`cwd`, from placeFiles()); one
 * whose directory is not known is not listed. "~/notes.md" there is a path under the home directory, or one of a folder
 * "~" in that directory cut short: it is left out when the count holds either, and else it is listed as written. A
 * detail that carries no `filesOwn` has that list alone, each file judged here.
 * @param {number} [limit] rows at most
 * @returns {{path:string, edits:number, writes:number, scratch:boolean, outside:boolean, byAgents?:true}[]}
 */
export function touched(detail, env, limit = LIMITS.touched) {
  const projects = rootsOf(detail, env).filter((r) => r.kind === 'project').map((r) => wholePath(r.path));
  const keyOf = (abs) => fileKeyOf(abs, detail?.cwd);
  const rows = new Map();
  const add = (written, f, { scratch = null, byAgents = false } = {}) => {
    const c = canonicalPath(written, { win: env?.win ?? WIN });
    const abs = c.ok ? c.abs : written;
    const key = keyOf(abs);
    const same = rows.get(key);                                    // kept twice: relative from its folder, absolute from elsewhere
    if (same) { same.edits += f.edits ?? 0; same.writes += f.writes ?? 0; return; }
    const home = projects.find((dir) => isWithin(abs, dir));
    // Scratch is judged inside the project, as the session model judges it: a project that lives in /tmp is a project.
    rows.set(key, { path: abs, edits: f.edits ?? 0, writes: f.writes ?? 0, scratch: scratch ?? isScratchPath(home ? relPath(abs, home) : abs), outside: !home, ...(byAgents ? { byAgents } : {}) });
  };
  const own = Array.isArray(detail?.filesOwn) ? detail.filesOwn : null;
  const theirs = Array.isArray(detail?.filesByAgents) ? detail.filesByAgents : [];
  for (const f of own ?? []) add(f.abs, f, { scratch: false });
  for (const f of theirs) add(f.abs, f, { scratch: false, byAgents: true });
  // The counted files under both their keys: as they were counted, and as they are listed.
  const counted = own ? new Set([...rows.keys(), ...[...own, ...theirs].map((f) => keyOf(f.abs))]) : null;
  for (const f of changedFiles(detail)) {
    const home = underHome(f.path);
    const at = isAbsolute(f.path) ? f.path : typeof f.cwd === 'string' && f.cwd ? absoluteOf(f.path, f.cwd) : null;
    // The model keeps a share's path with "/", which canonicalPath() reads as a POSIX one.
    const placed = at?.startsWith('//') ? spelledPath(at, f.cwd ?? detail?.cwd) : at;
    const written = home ? f.path : placed;
    if (!written || counted?.has(keyOf(written)) || counted?.has(fileKeyOf(f.path, f.cwd)) || (home && counted?.has(keyOf(placed)))) continue;
    add(written, f, own ? { scratch: true } : {});
  }
  const out = [...rows.values()];
  if (own) out.sort((a, b) => (b.edits + b.writes) - (a.edits + a.writes));
  return out.slice(0, limit);
}

/** The folder a canonical absolute path is in: "/a" for "/a/b", "/" for "/a", "C:\" for "C:\a". */
function parentOf(abs) {
  const at = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
  return at <= 0 || abs[at - 1] === ':' ? abs.slice(0, at + 1) : abs.slice(0, at);
}

/**
 * A file the session or a subagent of it wrote, by its absolute path, wherever it is (a plan in the scratch folder): only
 * a path touched() lists, only when no link lies on the way, never in a key folder, Claude Code's or Centaur's own
 * directory. The path is judged as canonicalPath() spells it — "//root/.claude/x" is "/root/.claude/x"; a stream or a
 * trailing dot or space is refused — and again as its real path spells it (an 8.3 name in long names); what opens is
 * pinned to what was checked. (The path comes from a transcript: being listed there says it was written there, not that
 * it is still that file.) One on a network share is opened only where the session stands on that share (mayAskDisk()):
 * elsewhere it is refused before the disk is asked anything, whoever asks for it.
 * @param {{maxKiB?:number, env?:object, stood?:string[]}} [opts] stood: the directories the session and its subagents stood
 *   in (Index#stoodIn); unsaid, the two the detail carries
 */
export async function readTouched(detail, abs, { maxKiB, env, stood = [detail?.cwd, detail?.resume?.cwd] } = {}) {
  const e = envOf(env);
  const shown = typeof abs === 'string' ? abs.slice(0, LIMITS.pathChars) : '';
  const c = canonicalPath(abs, { win: e.win });
  if (!c.ok) return { path: shown, kind: 'refused', why: typeof abs === 'string' && abs ? c.why : 'not_touched' };
  if (!touched(detail, e).some((f) => f.path === c.abs)) return { path: shown, kind: 'refused', why: 'not_touched' };
  const policy = policyWhy(c.abs);
  if (policy.act === 'refuse') return { path: shown, kind: 'refused', why: policy.why };
  if (inClaudeDir(c.abs, e)) return { path: shown, kind: 'refused', why: 'secret_dir' };
  if (rootKind(parentOf(c.abs), e) === 'refused') return { path: shown, kind: 'refused', why: 'refused_root' };
  if (!mayAskDisk(c.abs, stood)) return { path: shown, kind: 'refused', why: 'unc' };
  const full = path.resolve(c.abs);
  const linked = await linkOnTheWay(full);
  if (linked !== false) return { path: shown, kind: 'refused', why: linked === true ? 'link' : linked };
  let real;
  try { real = await fs.promises.realpath(full); } catch (err) { return { path: shown, kind: 'refused', why: whyOf(err) }; }
  if (!(await samePlaceOnDisk(real, full))) return { path: shown, kind: 'refused', why: 'changed' };
  // Judged again as the disk spells it: "CLAUDE~1" is ".claude".
  const named = policyWhy(real);
  if (named.act === 'refuse') return { path: shown, kind: 'refused', why: named.why };
  if (inClaudeDir(real, e)) return { path: shown, kind: 'refused', why: 'secret_dir' };
  if (rootKind(parentOf(real), e) === 'refused') return { path: shown, kind: 'refused', why: 'refused_root' };
  return readAt(real, shown, { maxKiB });
}

// ── a background job's output ───────────────────────────────────────────────────────────────────
/**
 * Where a job's output may be read from: Claude Code writes `<tmp>/…/<session>/tasks/<taskId>.output` (GROUND-TRUTH §2).
 * The path comes from the transcript, so it is taken only in exactly that shape, for this session's id, and never when
 * it is spelled as a network or device path (isNetworkPath()).
 * @returns {{tasksDir:string}|{why:'no_output'|'bad_output'}}
 */
export function outputOf(detail, taskId) {
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) return { why: 'no_output' };
  const shells = Array.isArray(detail?.jobs?.shells) ? detail.jobs.shells : [];
  const job = shells.find((s) => s?.taskId === taskId);
  if (!job || typeof job.outputPath !== 'string' || !job.outputPath) return { why: 'no_output' };
  const file = job.outputPath;
  if (isNetworkPath(file)) return { why: 'bad_output' };
  const tasksDir = path.dirname(file);
  if (!isAbsolute(file) || path.basename(file) !== `${taskId}.output` || path.basename(tasksDir) !== 'tasks'
    || path.basename(path.dirname(tasksDir)) !== detail.id || policyWhy(file).act === 'refuse') return { why: 'bad_output' };
  return { tasksDir };
}

/**
 * How many bytes a job's output holds now, as the disk says without reading it: the file outputOf() allows, reached
 * without a link and still where it was checked, a regular file. Null where that cannot be told.
 * @returns {Promise<number|null>}
 */
export async function outputBytes(tasksDir, taskId) {
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId) || isNetworkPath(tasksDir)) return null;
  const file = path.resolve(tasksDir, `${taskId}.output`);
  if ((await linkOnTheWay(file)) !== false) return null;
  try {
    const real = await fs.promises.realpath(file);
    if (!(await samePlaceOnDisk(real, file))) return null;
    const st = await fs.promises.lstat(real);
    return st.isFile() ? st.size : null;
  } catch { return null; }
}

/**
 * The last 64 KiB of a job's output, reached without a link, masked, colours dropped and every other control marked.
 * @returns {Promise<{text:string, truncated:boolean, size:number, mtime:number}|{why:string}>}
 */
export async function tail(tasksDir, taskId) {
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) return { why: 'bad_output' };
  const file = path.resolve(tasksDir, `${taskId}.output`);
  const linked = await linkOnTheWay(file);
  if (linked !== false) return { why: linked === true ? 'link' : linked };
  let real;
  try { real = await fs.promises.realpath(file); } catch (err) { return { why: whyOf(err) }; }
  if (!(await samePlaceOnDisk(real, file))) return { why: 'changed' };
  const opened = await openPinned(real);
  if (opened.why) return { why: opened.why };
  const { fh, st } = opened;
  try {
    if (!st.isFile()) return { why: 'not_file' };
    const truncated = st.size > LIMITS.tailBytes;
    const want = Math.min(st.size, LIMITS.tailBytes + (truncated ? LIMITS.slackBytes : 0));
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await fh.read(buf, got, want - got, st.size - want + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    let raw = buf.subarray(0, got);
    if (truncated) {
      // The window starts at a byte, not a line: its first line is a piece of something, and a piece of a secret is not
      // one redact() knows. It is dropped before anything else; a window with no line break shows nothing.
      const nl = raw.indexOf(0x0a);
      raw = nl === -1 ? raw.subarray(raw.length) : raw.subarray(nl + 1);
    }
    // A window can also start inside a private key: from its start through the key's END line is hidden.
    let text = redact(maskKeyTail(cleanOutput(raw.toString('utf8'))).text);
    if (truncated) {
      // Masked whole, then cut from the front at a line break so that at most 64 KiB is left.
      const bytes = Buffer.from(text, 'utf8');
      const from = bytes.length - LIMITS.tailBytes;
      if (from > 0) { const nl = bytes.indexOf(0x0a, from); text = nl === -1 ? '' : bytes.subarray(nl + 1).toString('utf8'); }
    }
    return { text, truncated, size: st.size, mtime: Math.round(st.mtimeMs) };
  } catch (err) {
    return { why: whyOf(err) };
  } finally { await fh.close().catch(() => {}); }
}
