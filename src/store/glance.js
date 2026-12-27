// glance.json: the fleet's glance (src/core/glance.js, src/core/fleet.js) leaving the process that computed it, for the readers that cannot
// ask it — the status line, `centaur glance`, `centaur watch`. It is for display only (D44): no hook, gate or delivery
// path reads it, so a file planted here can at most show something wrong; it can never decide or deliver anything.
// Written whole (a new file renamed over the old), 0600, at most 256 KB — the least urgent sessions are left out until
// it fits — and only when what it says changed; while nothing changes the writer only touches it, so a reader can tell
// a quiet fleet from a writer that is gone.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { clip } from '../core/text.js';
import { ACCOUNT_ID } from './state.js';

export const GLANCE_SCHEMA = 'centaur.glance/1';
const GLANCE_MAX_BYTES = 256 * 1024;
/** Older than this the glance is shown dimmed, with its age. */
const GLANCE_STALE_MS = 15_000;
/** Older than this — or once its writer is gone — there is no glance. */
const GLANCE_GONE_MS = 60_000;
/** While nothing changes, the file's time is moved this often, so readers see the writer is still there. */
const TOUCH_MS = 5_000;
/** How many sessions the glance carries, at most: the tower reads faces for these only (src/cli/tower.js glanceFileWithFaces). */
export const MAX_SESSIONS = 200;
/** How many accounts the glance carries, at most: the first of Index#accounts, whose order puts the stopped ones first. */
export const ACCOUNTS_MAX = 16;
/** A folder's name and an account's are cut here by a reader. */
const ACCOUNT_NAME_MAX = 80;
/** How many config folders the glance names, at most, and how long a path of one a reader keeps. */
export const FOLDERS_MAX = 64;
const FOLDER_PATH_MAX = 4096;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/** What this process last wrote at each path: the text without its time, and when the file was last made fresh. */
const written = new Map();

export const glancePath = (home) => path.join(home, 'glance.json');
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try { fs.writeFileSync(tmp, text, { mode: FILE_MODE }); } catch (err) { try { fs.unlinkSync(tmp); } catch { /* never made */ } throw err; }
  // On Windows a rename can fail for a moment while a reader holds the target.
  for (let attempt = 0; ; attempt += 1) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) { try { fs.unlinkSync(tmp); } catch { /* leave it */ } throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

/**
 * How many of the sessions, in their order, fit in the byte cap beside the rest of the file. Each session is measured
 * once: JSON writes an array as "[" + its items joined by "," + "]", so the whole is the frame plus the items and commas.
 * @returns {number} -1 when the frame alone is over the cap
 */
function sessionsThatFit(file, sessions) {
  let used = Buffer.byteLength(JSON.stringify({ ...file, sessions: [] }));
  if (used > GLANCE_MAX_BYTES) return -1;
  let n = 0;
  for (const s of sessions) {
    const item = Buffer.byteLength(JSON.stringify(s) ?? 'null') + (n ? 1 : 0);
    if (used + item > GLANCE_MAX_BYTES) break;
    used += item; n += 1;
  }
  return n;
}

/**
 * Writes the glance when what it says changed; otherwise only keeps the file fresh. Over 256 KB the last sessions are
 * left out until it fits (the fleet comes ordered, the ones that wait for the human first; `fleet` still counts them all).
 * @param {string} home the state directory
 * @param {object} file the glance file: { schema, at, writer, tower, fleet, rate, account, folders, sessions } — account: { stopped }, the
 *   account band's usage-limit stop (type, resetsAt, sessionId, observedAt; codes and numbers only, D44) · folders: the paths of
 *   the config folders the writer reads, to compare and never to print. With two accounts or more also `accounts`
 *   (Index#accounts, at most ACCOUNTS_MAX), and each session its account's key (`account`)
 * @param {{now?:number}} [opts] the writer's clock
 * @returns {'written'|'touched'|'same'|'too_large'} too_large: even with no session the file is over 256 KB
 */
export function writeGlance(home, file, { now = Date.now() } = {}) {
  const target = glancePath(home);
  const all = Array.isArray(file?.sessions) ? file.sessions.slice(0, MAX_SESSIONS) : [];
  const fit = sessionsThatFit(file, all);
  if (fit < 0) return 'too_large';
  const { at: _at, ...said } = { ...file, sessions: all.slice(0, fit) };
  const body = JSON.stringify(said);
  const last = written.get(target);
  if (last && last.body === body && fs.existsSync(target)) {
    if (now - last.touched < TOUCH_MS) return 'same';
    try { fs.utimesSync(target, new Date(now), new Date(now)); last.touched = now; return 'touched'; } catch { /* gone meanwhile: written again below */ }
  }
  const text = JSON.stringify({ ...file, sessions: said.sessions });
  if (Buffer.byteLength(text) > GLANCE_MAX_BYTES) return 'too_large';
  writeAtomic(target, text);
  try { fs.utimesSync(target, new Date(now), new Date(now)); } catch { /* the file's own time stands */ }
  written.set(target, { body, touched: now });
  return 'written';
}

/** The writer stops: no glance is left behind to be read as its. */
export function removeGlance(home) {
  const target = glancePath(home);
  written.delete(target);
  try { fs.unlinkSync(target); } catch { /* already gone */ }
}

/** A session entry a reader can draw: an object with an id, a label and a state, each a string. Anything else is left out. */
const isEntry = (e) => e !== null && typeof e === 'object' && !Array.isArray(e)
  && typeof e.id === 'string' && e.id !== '' && typeof e.label === 'string' && typeof e.state === 'string';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/**
 * The accounts a reader can draw, of what the file says they are (it can be planted): those with an account's key and a
 * folder's name, ACCOUNTS_MAX at most, their two names cut. A kind that is not one, a stop with no time to lift and a
 * report of the limits that is no object are none.
 */
const accountsIn = (list) => (Array.isArray(list) ? list : [])
  .filter((a) => isObject(a) && typeof a.id === 'string' && ACCOUNT_ID.test(a.id) && typeof a.folder === 'string' && a.folder !== '')
  .slice(0, ACCOUNTS_MAX)
  .map((a) => ({
    id: a.id, folder: clip(a.folder, ACCOUNT_NAME_MAX), name: (typeof a.name === 'string' && clip(a.name, ACCOUNT_NAME_MAX)) || null,
    kind: a.kind === 'personal' || a.kind === 'work' ? a.kind : null,
    stopped: isObject(a.stopped) && finite(a.stopped.resetsAt) ? a.stopped : null, intake: isObject(a.intake) ? a.intake : null,
  }));

/** The config folders the file says its writer reads, of what it names (it can be planted): FOLDERS_MAX paths at most, each as written. */
const foldersIn = (list) => list.filter((f) => typeof f === 'string' && f !== '' && f.length <= FOLDER_PATH_MAX).slice(0, FOLDERS_MAX);

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/**
 * The glance, if there is a fresh one. Its age runs from the later of its `at` and the file's own time, of those that are
 * not in the future: a time from the future (a planted file, a writer whose clock was ahead) proves nothing about
 * freshness. A future `at` makes the glance stale at once, and its age is the file's time alone; a file with no time
 * at or before now is no glance.
 * @param {string} home
 * @param {{now?:number, isAlive?:(pid:number)=>boolean}} [opts]
 * @returns {{file:object, age:number, stale:boolean}|null} null when there is none, it is malformed, over 256 KB,
 *   older than 60 s, has no time that is not in the future, or its writer is gone. Of its sessions only those a reader
 *   can draw are kept (an object with a string id, label and state), and of its accounts likewise (accountsIn); with no
 *   account left there is no `accounts`. Of its folders those it can compare (foldersIn): none left is an empty list, and
 *   only a file that names no list (0.6.0's) has no `folders`.
 */
export function readGlance(home, { now = Date.now(), isAlive = processAlive } = {}) {
  let fd;
  let text;
  let mtime;
  try {
    // Opened without waiting (a FIFO in its place answers nothing and is refused below), then judged by what was opened.
    fd = fs.openSync(glancePath(home), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > GLANCE_MAX_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) { const n = fs.readSync(fd, buf, got, st.size - got, got); if (n <= 0) break; got += n; }
    text = buf.subarray(0, got).toString('utf8');
    mtime = st.mtimeMs;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
  let file;
  try { file = JSON.parse(text); } catch { return null; }
  if (file === null || typeof file !== 'object' || Array.isArray(file) || file.schema !== GLANCE_SCHEMA || !finite(file.at)
    || file.writer === null || typeof file.writer !== 'object' || !Number.isInteger(file.writer.pid) || !Array.isArray(file.sessions)) return null;
  const ahead = file.at > now;
  const times = [file.at, mtime].filter((v) => finite(v) && v <= now);
  if (!times.length) return null;
  const age = now - Math.max(...times);
  if (age > GLANCE_GONE_MS) return null;
  if (!isAlive(file.writer.pid)) return null;
  const kept = { ...file, sessions: file.sessions.filter(isEntry).slice(0, MAX_SESSIONS), accounts: accountsIn(file.accounts) };
  if (!kept.accounts.length) delete kept.accounts;
  if (Array.isArray(file.folders)) kept.folders = foldersIn(file.folders); else delete kept.folders;
  return { file: kept, age, stale: ahead || age > GLANCE_STALE_MS };
}
