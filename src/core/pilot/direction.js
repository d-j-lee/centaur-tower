// A person's direction for an account, beside the session's own north star: the whole account's, and one per project,
// a project being the folder its sessions started in. The authority is the desk's memory (D6, D112): what is on disk
// comes back shown, and leads again only once a person confirms it. This module sets only the rules around it — how a
// direction read from disk is taken, field by field; what a direction line of the journal carries; which project a
// session is in; and what a restart can say of the directions on disk against the last direction line of the journal
// a person left.
// A direction's text is never put into a session: D105 records what putting a goal back in did.
//
// A journal line holds no more of a direction than its masked head, its length and the start of its hash (textParam),
// and the start of each line's hash, so that a restart can say how many lines changed without the text (rule 7).
//
// Pure: no input or output, no clock. Times are the caller's.
import { pathKey } from '../partition.js';
import { textParam } from './record.js';
import { sha256 } from '../redact.js';
import { baseName } from '../text.js';

/** What a direction is for: the whole account, or one project in it. The session's is the north star's. */
export const DIRECTION_SCOPES = Object.freeze(['all', 'project']);
/** Where a direction's text came from: a person typed it, or a person applied what was put to them. */
export const DIRECTION_SOURCES = Object.freeze(['typed', 'applied']);
/** How long a direction may be, in characters. */
export const MAX_DIRECTION = 4000;
/**
 * The highest revision a direction may have, far below where a number stops being exact: a revision a file gives above
 * it is none, and a route refuses one above it. A person's saves count up by one from what was read, and the one after
 * it is 1 (src/store/pilotdesk.js).
 */
export const DIRECTION_REV_MAX = 2 ** 31 - 1;

/** How much of a direction's `by` a file may give. */
const BY_MAX = 80;
/** How long a project's name may be, in characters: as long as an account's (src/store/pilotdesk.js). */
const NAME_MAX = 40;
// Characters that would steer a terminal or reorder a line: C0, DEL, C1, zero-width and direction controls, line and
// paragraph separators, the byte-order mark. The same set as src/server/auth.js's (a test holds them the same): the core
// does not load the server.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
/** How long a project's key may be. */
const KEY_MAX = 1024;
/** How much of a line's hash a direction line keeps, and of the text's hash textParam keeps. */
const LINE_SHA = 8;
const TEXT_SHA = 16;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isHigh = (unit) => unit >= 0xd800 && unit <= 0xdbff;
/** The first `max` characters of a text, never ending on half a surrogate pair. */
function cut(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, isHigh(text.charCodeAt(max - 1)) ? max - 1 : max);
}
/** Sets `key` on `map` as its own key, even where it is "__proto__". */
const own = (map, key, value) => Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true });

/**
 * @typedef {{text:string, rev:number, source:'typed'|'applied', at:number, by:string|null, appliedAt:number|null}} DiskDir
 * @typedef {DiskDir & {name:string|null}} DiskProjectDir
 */

/**
 * The start of the hash of each line of a text, the lines split at `\n` or `\r\n`.
 * @param {string} text @returns {string[]}
 */
export function lineHashes(text) {
  const t = typeof text === 'string' ? text : String(text ?? '');
  return t.split(/\r?\n/).map((line) => sha256(line).slice(0, LINE_SHA));
}

/**
 * How many lines a text differs by from the lines whose hashes are given, each set taken as a multiset: of the lines
 * added and the lines taken away, the more. The same lines in another order are no line changed.
 * @param {string[]} hashes @param {string} text @returns {number}
 */
export function lineChanges(hashes, text) {
  const count = new Map();
  for (const h of Array.isArray(hashes) ? hashes : []) count.set(h, (count.get(h) ?? 0) + 1);
  let added = 0;
  for (const h of lineHashes(text)) {
    const n = count.get(h) ?? 0;
    if (n > 0) count.set(h, n - 1);
    else added += 1;
  }
  let removed = 0;
  for (const n of count.values()) removed += n;
  return Math.max(added, removed);
}

/**
 * A project's name as a file gives it, read by the rule an account's name is declared by (src/store/pilotdesk.js): a
 * text that, trimmed, is 1 to NAME_MAX characters with none UNSAFE holds. Any other is none, and the screens name the
 * project by its key.
 * @param {unknown} value @returns {string|null}
 */
function nameFrom(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name !== '' && [...name].length <= NAME_MAX && !UNSAFE.test(name) ? name : null;
}

/** One direction as a file gives it, its own fields alone; null where it has no text or no revision. */
function diskDir(value, { project = false } = {}) {
  if (!isObject(value)) return null;
  const { text, rev } = value;
  if (typeof text !== 'string' || text === '' || !Number.isSafeInteger(rev) || rev < 1 || rev > DIRECTION_REV_MAX) return null;
  const dir = {
    text: cut(text, MAX_DIRECTION),
    rev,
    source: DIRECTION_SOURCES.includes(value.source) ? value.source : 'typed',
    at: Number.isFinite(value.at) ? value.at : 0,
    by: typeof value.by === 'string' ? cut(value.by, BY_MAX) : null,
    appliedAt: Number.isFinite(value.appliedAt) ? value.appliedAt : null,
  };
  if (project) dir.name = nameFrom(value.name);
  return dir;
}

/**
 * The directions a file gives, each by its own fields alone: an entry whose text is no text or an empty one, or whose
 * revision is no whole number from 1 to DIRECTION_REV_MAX, is not there. A text is cut at MAX_DIRECTION; a source not
 * of DIRECTION_SOURCES is `typed`; a time that is no finite number is 0 (`at`) or null (`appliedAt`); a `by` that is no
 * text is null, and is cut at 80 characters; a project's name is read as an account's is (nameFrom), and is null where
 * it is not one. A project's key is a text of 1 to 1024 characters. A field it does not know is dropped.
 * @param {unknown} value @returns {{all:DiskDir|null, projects:Record<string, DiskProjectDir>}}
 */
export function directionsFrom(value) {
  const v = isObject(value) ? value : {};
  const projects = {};
  if (isObject(v.projects)) {
    for (const key of Object.keys(v.projects)) {
      if (key.length < 1 || key.length > KEY_MAX || !Object.hasOwn(v.projects, key)) continue;
      const dir = diskDir(v.projects[key], { project: true });
      if (dir) own(projects, key, dir);
    }
  }
  return { all: diskDir(v.all), projects };
}

/**
 * What a direction line of the journal carries as its `choice.params`: the scope, the project's key (null for the
 * whole account), the revision, the text as textParam keeps it (its masked head, length and hash), and the start of
 * each line's hash (lineHashes). Never the text past its masked head.
 * @param {{scope:string, key?:string|null, rev:number, text:string}} o
 * @returns {{scope:string, key:string|null, rev:number, text:{head:string, len:number, sha:string}, lines:string[]}}
 */
export function directionParams({ scope, key = null, rev, text }) {
  return { scope, key, rev, text: textParam(text), lines: lineHashes(text) };
}

/**
 * The projects of the rows: one per start folder, its key the folder's pathKey (on Windows one key however the folder
 * is cased); a row with no such key is in none. A project's name is its first row's `project`. In the rows' order,
 * then the keys of `directions` no row is in, in that map's order, with no session and the direction's name.
 * @param {{id:string, cwd:string|null, project?:string|null}[]} rows
 * @param {{win?:boolean, directions?:Record<string, DiskProjectDir>}} [o]
 * @returns {{key:string, name:string|null, sessions:string[], direction:object|null}[]}
 */
export function projectsOf(rows, { win = true, directions = {} } = {}) {
  const dirs = isObject(directions) ? directions : {};
  const dirOf = (key) => (Object.hasOwn(dirs, key) && isObject(dirs[key]) ? dirs[key] : null);
  const byKey = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = pathKey(row?.cwd, { win });
    if (key === null) continue;
    const project = byKey.get(key);
    if (project) { project.sessions.push(row.id); continue; }
    byKey.set(key, { key, name: typeof row.project === 'string' ? row.project : null, sessions: [row.id], direction: dirOf(key) });
  }
  const out = [...byKey.values()];
  for (const key of Object.keys(dirs)) {
    const direction = dirOf(key);
    if (byKey.has(key) || direction === null) continue;
    out.push({ key, name: typeof direction.name === 'string' ? direction.name : null, sessions: [], direction });
  }
  return out;
}

/**
 * A direction line's params, where it is a person's line (its actor `human`, as a person's line names its actor:
 * src/server/routes/pilot.js noteHuman) and they are of directionParams' shape: scope, key, revision, text hash, line
 * hashes; null for any other line — a session's, the pilot's or the tower's is no record of a person's direction. What
 * restartFacts takes as a record, and what the search for the records reads a line by.
 * @param {object|null} line @returns {object|null}
 */
export function directionRecord(line) {
  if (line?.kind !== 'direction' || line.actor?.kind !== 'human') return null;
  const p = line.choice?.params;
  if (!isObject(p) || !DIRECTION_SCOPES.includes(p.scope)) return null;
  if (p.scope === 'all' ? p.key !== null : typeof p.key !== 'string') return null;
  if (!Number.isSafeInteger(p.rev) || p.rev < 1) return null;
  if (!isObject(p.text) || typeof p.text.sha !== 'string') return null;
  if (!Array.isArray(p.lines) || !p.lines.every((h) => typeof h === 'string')) return null;
  return p;
}

/**
 * The directions read from disk set beside the journal's records of them, for the banner a restart raises. A record is
 * the last person's direction line of a scope (and a project's key) among `lines`, oldest first (directionRecord). Each
 * direction on disk — the whole account's first, then the projects' in the order of their keys — matches its record
 * where the record's text hash is that of the text on disk; otherwise it is in `changed`, with how many lines changed
 * (at least 1: the text is what is compared, not the revision), or none where no line recorded it. A record with no
 * direction on disk is in `gone`, in the same order, with the revision it recorded and a project's name from its folder:
 * no person can take a direction away, so it was changed outside the tower or a write of it was lost. With the chain
 * broken no line is a record: every direction is in `changed` with none, and nothing is in `gone`. Nothing on disk and
 * nothing gone is no banner: null.
 * @param {{disk:{all:DiskDir|null, projects:Record<string, DiskProjectDir>}|null, lines:object[], broken?:boolean}} o
 *   broken counts only when `true`
 * @returns {null|{all:{rev:number}|null, projects:number, matches:boolean, chain:boolean,
 *   changed:{scope:string, key:string|null, name:string|null, lines:number|null}[],
 *   gone:{scope:string, key:string|null, name:string|null, rev:number}[]}} matches: nothing changed and nothing gone
 */
export function restartFacts({ disk, lines, broken = false }) {
  const all = isObject(disk?.all) && typeof disk.all.text === 'string' ? disk.all : null;
  const projects = isObject(disk?.projects) ? disk.projects : {};
  const keys = Object.keys(projects).filter((k) => Object.hasOwn(projects, k) && isObject(projects[k]) && typeof projects[k].text === 'string').sort();
  const chain = broken === true;
  const records = new Map();                                     // `${scope}\n${key}` → the last params of that scope
  if (!chain) {
    for (const line of Array.isArray(lines) ? lines : []) {
      const p = directionRecord(line);
      if (p) records.set(`${p.scope}\n${p.key ?? ''}`, p);
    }
  }
  const changed = [];
  const compare = (scope, key, dir, name) => {
    const id = `${scope}\n${key ?? ''}`;
    const rec = records.get(id);
    records.delete(id);
    if (rec === undefined) { changed.push({ scope, key, name, lines: null }); return; }
    if (rec.text.sha === sha256(dir.text).slice(0, TEXT_SHA)) return;
    changed.push({ scope, key, name, lines: Math.max(1, lineChanges(rec.lines, dir.text)) });
  };
  if (all !== null) compare('all', null, all, null);
  for (const key of keys) compare('project', key, projects[key], typeof projects[key].name === 'string' ? projects[key].name : null);
  // The records no direction on disk took: by scope and key, the whole account's first.
  const gone = [...records.keys()].sort().map((id) => records.get(id))
    .map(({ scope, key, rev }) => ({ scope, key, name: scope === 'project' ? baseName(key) || null : null, rev }));
  if (all === null && keys.length === 0 && gone.length === 0) return null;
  return { all: all === null ? null : { rev: all.rev }, projects: keys.length, matches: !chain && changed.length === 0 && gone.length === 0, chain, changed, gone };
}
