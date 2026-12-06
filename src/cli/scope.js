// What a terminal reads before it shows anything, decided from the file names alone (nothing is parsed here). Claude
// Code keeps a session's transcript at `projects/<encoded cwd>/<session id>.jsonl` (docs/GROUND-TRUTH.md §1): a watch
// pane reads the projects of the folder it stands in (SCALE-7), `--session` the projects that hold that id (ENV-11), and
// a terminal says how much it is about to read while it reads (SCALE-3).
import fs from 'node:fs';
import path from 'node:path';

const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
/** Claude Code cuts a project folder's name at this many characters and adds a hash of the whole path (GROUND-TRUTH §1). */
const NAME_MAX = 200;
const isWindowsPath = (p) => /^[A-Za-z]:[\\/]?/.test(p) || /^[\\/]{2}/.test(p);

/** A folder as Claude Code names its project folder: every character that is not an ASCII letter or digit becomes "-". */
export const encodeCwd = (cwd) => String(cwd ?? '').replace(/[^a-zA-Z0-9]/g, '-');

/**
 * The project folders a session in `cwd` or under it is kept in: the folder's own and every folder below it (a
 * worktree at `<repository>/.claude/worktrees/<name>` among them), as a filter on a project folder's name. A name that
 * starts the same way (`shop-api-v2` for `shop-api`) passes too, and so does any folder whose name encodes alike (every
 * character not an ASCII letter or digit is "-": `/work/결제` and `/work/中文` share one): the caller still follows only the
 * sessions in the folder. A folder that has none takes the nearest folder above it that has some (a session started
 * there can have moved in, cwdNow) — short of a root, whose own folder is named alone ("C--" for C:\). Null — every
 * project — when no root holds one of them: a folder no session ran in, nor any above it below the root, reads as before.
 * @param {string[]} roots Claude Code's directories @param {string} cwd
 * @returns {((name:string)=>boolean)|null}
 */
export function projectsOf(roots, cwd) {
  const names = roots.flatMap((root) => listDir(path.join(root, 'projects')).filter((d) => d.isDirectory()).map((d) => d.name));
  const win = isWindowsPath(String(cwd));
  const up = win ? path.win32.dirname : path.posix.dirname;
  // The walk ends before a root (a drive's C:\, a share's \\server\share\, POSIX "/"): a root's filter takes its own
  // folder's name alone ("C--"), never the folders below it, so a session started in the watch's folder later would be in
  // a project it does not read.
  for (let dir = String(cwd ?? ''); up(dir) !== dir; dir = up(dir)) {
    const take = folderTake(dir, win);
    if (!take) return null;
    if (names.some(take)) return take;
  }
  return null;
}

/** The filter of one folder's project names (projectsOf), or null for a folder whose name encodes to nothing ("/"). */
function folderTake(dir, win) {
  const enc = encodeCwd(dir);
  if (!enc.replace(/-/g, '')) return null;
  const fold = win ? (x) => x.toLowerCase() : (x) => x;
  const head = fold(enc.length >= NAME_MAX ? enc.slice(0, NAME_MAX) : enc);
  return (name) => {
    const n = fold(String(name));
    return enc.length >= NAME_MAX ? n.startsWith(head) : n === head || n.startsWith(`${head}-`);
  };
}

/** Every main transcript under the roots, by its file name: its id, its project folder, its size and time. */
function transcripts(roots, projects = null) {
  const out = [];
  for (const root of roots) {
    for (const proj of listDir(path.join(root, 'projects'))) {
      if (!proj.isDirectory() || (projects && !projects(proj.name))) continue;
      const dir = path.join(root, 'projects', proj.name);
      for (const f of listDir(dir)) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        out.push({ id: f.name.slice(0, -6), project: proj.name, dir, file: path.join(dir, f.name) });
      }
    }
  }
  return out;
}

/** A refusal of an id that names no session, or more than one: `code` says which, `matches` how many. */
class SessionIdError extends Error {
  constructor(code, message, matches = 0) { super(message); this.code = code; this.matches = matches; }
}

/**
 * The session an id names — the whole id, or a start of it that only one session's has, as `watch --session` and the
 * cockpit take it — and the project folders that hold it (one id in two folders: a session restarted elsewhere).
 * From the file names alone, so a refusal comes before any transcript is read.
 * @param {string[]} roots @param {string} given
 * @returns {{id:string, projects:string[]}}
 * @throws {SessionIdError} unknown: no session's id starts so · ambiguous: more than one does
 */
export function resolveSession(roots, given) {
  const want = String(given ?? '');
  const all = want ? transcripts(roots) : [];
  const exact = all.filter((x) => x.id === want);
  const hits = exact.length ? exact : all.filter((x) => x.id.startsWith(want));
  const ids = [...new Set(hits.map((x) => x.id))];
  if (!ids.length) throw new SessionIdError('unknown', `no session ${want}`);
  if (ids.length > 1) throw new SessionIdError('ambiguous', `${want} is the start of ${ids.length} sessions' ids: give more of it`, ids.length);
  return { id: ids[0], projects: [...new Set(hits.map((x) => x.project))].sort() };
}

/**
 * The project folders that hold a session whose id is `given` or starts with it (`watch --session`, which follows every
 * such session), as a filter on a project folder's name; null — every project — when none does yet.
 * @param {string[]} roots @param {string} given
 * @returns {((name:string)=>boolean)|null}
 */
export function projectsHolding(roots, given) {
  const want = String(given ?? '');
  const names = new Set(transcripts(roots).filter((x) => want && x.id.startsWith(want)).map((x) => x.project));
  return names.size ? (name) => names.has(name) : null;
}

/** "412.5": bytes in megabytes, one decimal, as a terminal says what it reads. */
export const megabytes = (bytes) => (Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1);

/** The bytes of a directory's .jsonl files, at any depth (a session's subagents and its workflow runs' agents). */
function bytesUnder(dir) {
  let n = 0;
  for (const e of listDir(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += bytesUnder(p);
    else if (e.isFile() && e.name.endsWith('.jsonl')) { try { n += fs.statSync(p).size; } catch { /* gone meanwhile */ } }
  }
  return n;
}

/**
 * What a scan will read: the sessions whose transcript moved within `days` (the older ones the index only archives, as it
 * does a session no live process holds), and their bytes with their subagents' files. A terminal says it before it reads.
 * @param {string[]} roots @param {{now:number, days?:number, projects?:((name:string)=>boolean)|null}} o
 * @returns {{sessions:number, bytes:number}}
 */
export function readingOf(roots, { now, days = 30, projects = null }) {
  const cutoff = now - Number(days) * 86_400_000;
  let sessions = 0;
  let bytes = 0;
  for (const x of transcripts(roots, projects)) {
    let st;
    try { st = fs.statSync(x.file); } catch { continue; }
    if (st.mtimeMs < cutoff) continue;
    sessions += 1;
    bytes += st.size + bytesUnder(path.join(x.dir, x.id));
  }
  return { sessions, bytes };
}
