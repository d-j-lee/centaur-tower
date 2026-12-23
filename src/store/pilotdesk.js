// The autopilot's desk (D112): each account's authority — its level, the kinds and sessions held below it, its rest,
// and the person's declaration of it (its name, and whether it is personal or work) — lives in the tower's memory and
// nowhere else. <state>/pilot/<account>/state.json is a journal for the screens and for a restart, never authority: a
// file cannot vouch for itself, so when the tower starts every account is at AP 0 set by the tower, whatever the file
// says, and a declaration read from it is only shown until a person confirms it (D6). What no person could have
// declared — a kind outside personal and work, a name declare refuses — is not read at all.
//
// Each account's directions are authority of the same kind, held here alone: the whole account's, and one per project,
// a project being the folder its sessions started in (src/core/pilot/direction.js). Each scope's revision goes on across
// runs; a direction read from state.json is only shown until a person confirms it, having seen the whole of it (D6).
// The desk also holds how many directions each account saved in this run, what a restart can say of the directions on
// disk against the journal's last record of each (openPilot's), and how many decision points each account met per day
// and kind — <state>/pilot/<account>/points.json, read back at a start, for it is a count and no authority.
//
// With pilot.enabled off nothing is written: no file, no folder (src/core/pilot/status.js standing decides, read again
// at every write). A desk that does not own the state directory yet, or only shows it, writes nothing either. A level is
// read from this desk alone: the policy holds none, and a `pilot.level` someone writes there is read by nobody.
//
// Later parts of the autopilot add the runtime, the limits and Codex's declaration to this class.
import path from 'node:path';
import { Kept, keepsWords } from './kept.js';
import { PilotJournal, utf16Hash } from './pilotjournal.js';
import { PARTITION_KINDS, DEFAULT_KIND, pathKey, partitionsOf, partitionOfRoot, declarationFacts, declaring } from '../core/partition.js';
import { LEVELS, OPEN_LEVEL, LOCKED_LEVEL, restartGauge, offGauge, checkGauge, widens, selfLowering } from '../core/pilot/gauge.js';
import { standing, pilotStatus } from '../core/pilot/status.js';
import { DIRECTION_REV_MAX, directionsFrom, restartFacts, directionRecord } from '../core/pilot/direction.js';
import { POINT_KINDS } from '../core/pilot/triggers.js';
import { HELD_WHY } from '../core/release.js';

/** The version of state.json's shape. */
const STATE_V = 1;
/** The fields of state.json this version knows. Any other is carried over as it was read, so a later version's field
 * is not lost to an earlier one — while together they come to EXTRA_MAX_BYTES at most. */
const KNOWN = Object.freeze(['v', 'root', 'name', 'declared', 'gauge', 'rev', 'at', 'directions']);
/**
 * The fields of state.json this version does not know are carried over while, together, they come to this much JSON
 * (UTF-8) at most; past it none of them is. A field one later version adds is a few small values; what is past this is
 * no such field, and the tower would hold it from the start and write it whole, synchronously, at every write of the
 * account (taking the folder, off, a level, a declaration, a confirmation). All of them go, not some: a later version
 * reads its fields together, and a part of them could say what the whole did not.
 */
const EXTRA_MAX_BYTES = 4 * 1024;
/**
 * A state.json larger than this is not read at all: no more than this much of it comes into memory, the account keeps
 * the rule of every start and shows nothing from disk. The desk never writes a file it would not read: a write that
 * would make it larger is not made (persist). What this version writes there is some hundreds of bytes and the
 * directions' texts: some twenty directions at their longest (MAX_DIRECTION characters of three bytes each).
 * points.json is read by the same limit: what this version writes there is POINT_DAYS days of a few counts.
 */
export const STATE_MAX_BYTES = 256 * 1024;
/**
 * The room a direction's save leaves below STATE_MAX_BYTES (state_full past it), for what grows without a save: the next
 * start writes the gauge it starts with and the revision again, and a person may declare a name of 40 characters. A
 * save that does not grow the file is taken even past it — never past STATE_MAX_BYTES itself, where no person's save
 * is taken (room).
 */
export const STATE_RESERVE = 1024;
/** An account's name: at most this many characters. */
const NAME_MAX = 40;
/** The version of points.json's shape. */
const POINTS_V = 1;
/** How many days of decision points an account keeps: the latest day it counted and the days before it, back this far. */
export const POINT_DAYS = 14;
const DAY_MS = 86_400_000;
/** A day as points.json keys it: its UTC date. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Characters that would steer a terminal or reorder a line: C0, DEL, C1, zero-width and direction controls, line and
// paragraph separators, the byte-order mark. The same set as src/server/auth.js's (a test holds them the same): the
// store does not load the server.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/** What the desk refuses, by a code the routes turn into an answer. */
export class PilotError extends Error {
  /**
   * @param {'unknown_partition'|'stale'|'bad_gauge'|'level_locked'|'bad_partition_kind'|'bad_partition_name'|'nothing_to_confirm'|'confirm_first'|'direction_led'|'direction_not_shown'|'state_full'} code
   * @param {string} [message]
   */
  constructor(code, message = code) {
    super(message);
    this.name = 'PilotError';
    this.code = code;
  }
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A name as a person may declare it: none (null, or a text that is empty once trimmed), or a trimmed text of 1–40
 * characters with no character UNSAFE holds. A declaration read from disk is read by the same rule.
 * @param {unknown} value @returns {{ok:true, name:string|null}|{ok:false}}
 */
function nameOf(value) {
  if (value === null) return { ok: true, name: null };
  if (typeof value !== 'string') return { ok: false };
  const name = value.trim();
  if (name === '') return { ok: true, name: null };
  if ([...name].length > NAME_MAX || UNSAFE.test(name)) return { ok: false };
  return { ok: true, name };
}

/**
 * What state.json says of an account that this desk takes: the name and the kind a person could have declared — what
 * else is there is none — the directions, each by its own fields (directionsFrom), and the fields this version does not
 * know, as they were read, while together they come to EXTRA_MAX_BYTES at most. Past it `extra` is empty and `over`
 * says how many fields went, and how many bytes of JSON.
 * @param {unknown} raw
 * @returns {{name:string|null, declared:'personal'|'work'|null, directions:ReturnType<typeof directionsFrom>, extra:object,
 *   over:{keys:number, bytes:number}|null}}
 */
function fromDisk(raw) {
  if (!isMap(raw)) return { name: null, declared: null, directions: directionsFrom(null), extra: {}, over: null };
  const read = nameOf(raw.name);
  const extra = Object.fromEntries(Object.entries(raw).filter(([key]) => !KNOWN.includes(key)));
  const bytes = Buffer.byteLength(JSON.stringify(extra));
  return {
    name: read.ok ? read.name : null,
    declared: PARTITION_KINDS.includes(raw.declared) ? raw.declared : null,
    directions: directionsFrom(raw.directions),
    extra: bytes <= EXTRA_MAX_BYTES ? extra : {},
    over: bytes <= EXTRA_MAX_BYTES ? null : { keys: Object.keys(extra).length, bytes },
  };
}

/** Whether a state.json's directions are all taken, each with all of its words (directionsFrom). */
function takenWhole(raw) {
  const given = isMap(raw.directions) ? raw.directions : {};
  const taken = directionsFrom(given);
  const projects = isMap(given.projects) ? given.projects : {};
  return keepsWords(given.all, taken.all) && Object.keys(projects).every((key) => keepsWords(projects[key], Object.hasOwn(taken.projects, key) ? taken.projects[key] : null));
}

/** A gauge as the desk hands it out: a copy at every depth. */
function copyGauge(g) {
  return { ...g, lower: { ...g.lower }, sessions: { ...g.sessions }, rest: g.rest === null ? null : { ...g.rest } };
}

/** The entries of a level map held below `level`: what a gauge may still hold once its level is `level`. */
const below = (map, level) => Object.fromEntries(Object.entries(map).filter(([, v]) => v < level));

/** An account as the desk hands it out: a new object, its kind work until a person has declared or confirmed it. */
function view(p) {
  return {
    id: p.id,
    root: p.root,
    name: p.name,
    kind: p.confirmed && p.declared !== null ? p.declared : DEFAULT_KIND,
    declared: p.declared,
    confirmed: p.confirmed,
    fromDisk: p.fromDisk,
    rev: p.rev,
    diskCheck: p.fromDisk && p.diskCheck !== null ? { kind: p.diskCheck.kind, name: p.diskCheck.name } : null,
  };
}

/**
 * The directions read from disk (directionsFrom's) as the desk holds them: each shown and not in effect until a person
 * confirms it (D6), the projects in a map by their keys.
 * @returns {{all:object|null, projects:Map<string, object>}}
 */
function shownDirs(disk) {
  const shown = (d) => ({ ...d, confirmed: false, fromDisk: true });
  return { all: disk.all === null ? null : shown(disk.all), projects: new Map(Object.entries(disk.projects).map(([key, d]) => [key, shown(d)])) };
}

/**
 * An account's directions as plain objects, each direction made by `each(direction, project)`. The projects' object is
 * made by Object.fromEntries, so each key is its own data property — a key "__proto__" as much as any — and no key from
 * disk or from a caller is ever assigned to an object.
 * @param {{all:object|null, projects:Map<string, object>}} dirs
 */
function dirsOut(dirs, each) {
  return { all: dirs.all === null ? null : each(dirs.all, false), projects: Object.fromEntries([...dirs.projects].map(([key, d]) => [key, each(d, true)])) };
}

/** A direction as state.json keeps it: its own fields, and a project's name, without this run's flags. */
function keptDir(d, project) {
  const kept = { text: d.text, rev: d.rev, source: d.source, at: d.at, by: d.by, appliedAt: d.appliedAt };
  return project ? { ...kept, name: d.name } : kept;
}

/**
 * What persist writes for an account as JSON: what the desk holds, its directions (`dirs`, the account's own unless
 * given) as a file keeps them, and the fields this version does not know as they were read.
 */
function stateOf(p, at, dirs = p.dirs) {
  return { v: STATE_V, root: p.root, name: p.name, declared: p.declared, gauge: p.gauge, rev: p.rev, at, directions: dirsOut(dirs, keptDir), ...p.extra };
}

/**
 * A direction's text as a screen sends it to be saved: its line breaks as `\n` (a page's text field gives them so), its
 * ends trimmed (src/server/validate.js directionText).
 */
const asSent = (text) => String(text).replace(/\r\n?/g, '\n').trim();

/** How many bytes a value takes in a file as JSON: State#writePilot writes JSON.stringify's text as UTF-8. */
const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));

/** Restart facts (restartFacts's) as the desk hands them out: a copy at every depth. */
function copyFacts(f) {
  return { ...f, all: f.all === null ? null : { ...f.all }, changed: f.changed.map((c) => ({ ...c })), gone: f.gone.map((g) => ({ ...g })) };
}

/** The UTC day of a time as points.json keys it; null for a time that is no finite number or that no such day holds. */
function dayOf(at) {
  if (!Number.isFinite(at)) return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const day = date.toISOString().slice(0, 10);
  return DAY.test(day) ? day : null;
}

/** A key that is a day of the calendar as points.json keys one: read as a date, it is the same day again. */
const isDay = (key) => DAY.test(key) && dayOf(Date.parse(key)) === key;
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

/** The latest day a count may be for, as a time: the day after the clock's (UTC); none where the clock gives no day. */
function lastDay(now) {
  const today = dayOf(now);
  return today === null ? -Infinity : Date.parse(today) + DAY_MS;
}

/** Drops the days of a count POINT_DAYS days or more before its latest. @param {Map<string, object>} days */
function prune(days) {
  let latest = null;
  for (const day of days.keys()) if (latest === null || day > latest) latest = day;
  if (latest === null) return;
  const floor = Date.parse(latest) - POINT_DAYS * DAY_MS;
  for (const day of [...days.keys()]) if (Date.parse(day) <= floor) days.delete(day);
}

/**
 * points.json's days as the desk keeps them, read by the rule a count is written by: a day of the calendar no later than
 * the day after the clock's (`now`), a kind of POINT_KINDS, and in `heldWhy` a reason of HELD_WHY, each a whole number
 * from 0. Anything else is not taken: a day far ahead would hold the latest day, and every real count would fall before
 * it and go.
 * @param {unknown} raw @param {number} now @returns {Map<string, {kinds:Map<string, number>, why:Map<string, number>}>}
 */
function pointsFrom(raw, now) {
  const days = new Map();
  const given = isMap(raw) && isMap(raw.days) ? raw.days : {};
  const last = lastDay(now);
  for (const [day, value] of Object.entries(given)) {
    if (!isDay(day) || Date.parse(day) > last || !isMap(value)) continue;
    const whys = Object.hasOwn(value, 'heldWhy') && isMap(value.heldWhy) ? value.heldWhy : {};
    const kinds = new Map(POINT_KINDS.filter((k) => Object.hasOwn(value, k) && isCount(value[k])).map((k) => [k, value[k]]));
    const why = new Map(HELD_WHY.filter((w) => Object.hasOwn(whys, w) && isCount(whys[w])).map((w) => [w, whys[w]]));
    if (kinds.size > 0 || why.size > 0) days.set(day, { kinds, why });
  }
  prune(days);
  return days;
}

/** A count's days as plain objects, the days in their order, each its kinds' counts and, where any, `heldWhy`. */
function daysOut(days) {
  return Object.fromEntries([...days.keys()].sort().map((day) => {
    const { kinds, why } = days.get(day);
    const counts = Object.fromEntries(POINT_KINDS.filter((k) => kinds.has(k)).map((k) => [k, kinds.get(k)]));
    return [day, why.size === 0 ? counts : { ...counts, heldWhy: Object.fromEntries(HELD_WHY.filter((w) => why.has(w)).map((w) => [w, why.get(w)])) }];
  }));
}

/** Whether the autopilot stands by the policy in force now; a policy that cannot be read stands for nothing. */
function standsNow(desk) {
  try { return standing(desk.policy()); } catch { return false; }
}

/**
 * Whether the desk may write now: it is not read-only, it owns the state directory, and the autopilot stands. Every
 * write of the desk asks this and nothing else.
 * @param {PilotDesk} desk @returns {boolean}
 */
function writable(desk) {
  return !desk.readOnly && desk.owned && standsNow(desk);
}

/** What the desk holds of the account `id`, or a refusal. @param {PilotDesk} desk */
function known(desk, id) {
  const p = typeof id === 'string' ? desk.parts.get(id) : undefined;
  if (!p) throw new PilotError('unknown_partition', `no account ${typeof id === 'string' ? JSON.stringify(id) : typeof id}`);
  return p;
}

/** A revision that is not the account's now comes from a page that has not seen what changed since: a refusal. */
function fresh(p, rev) {
  if (rev !== p.rev) throw new PilotError('stale', `account ${p.id} is at revision ${p.rev}, not ${typeof rev === 'number' ? rev : typeof rev}`);
}

/**
 * A person's save whose state.json — `file`, what persist would write with it — is larger than a start reads is refused
 * (`state_full`), whatever it was before: persist would not write it, and a restart would show what the file held, so
 * the person would be told a save stands that the next start does not have. A file pushed past the limit by what the
 * desk adds of its own (the gauge a start writes, a field a hand-written file left out) so takes no save at all, of
 * whatever size, until one makes it smaller. Called before anything changes.
 */
function room(p, file) {
  const bytes = bytesOf(file);
  if (bytes > STATE_MAX_BYTES) {
    throw new PilotError('state_full', `account ${p.id}'s state.json would be ${bytes} bytes with this save, more than the ${STATE_MAX_BYTES} a start reads, so it would not be written: shorten some directions`);
  }
}

export class PilotDesk {
  /**
   * Reads each account's state.json and writes nothing: a desk writes only after takeOwnership().
   * @param {{state:import('./state.js').State, roots:string[], clock?:() => number, policy?:(() => object)|null,
   *   readOnly?:boolean, win?:boolean, hash?:(text:string) => string}} o
   *   roots: the config folders (`--root`), each resolved to its absolute path here; one that is no folder even so is
   *     dropped and said (dropped())
   *   policy: the policy in force, read when it matters; the state directory's policy file when left out
   *   win: whether a folder's name has no case of its own (Windows); hash: the hash of an account id, node:crypto's
   *     SHA-256 over UTF-16LE when left out, which gives what src/core/partition.js gives
   * A state.json not read, or whose fields this version does not know were dropped, is said (diskProblems()).
   * Each account's directions in state.json are held shown, not in effect (D6); its points.json's counts are taken.
   */
  constructor({ state, roots, clock = Date.now, policy = null, readOnly = false, win = process.platform === 'win32', hash = utf16Hash }) {
    this.state = state;
    this.policy = typeof policy === 'function' ? policy : () => state.config();
    this.clock = clock;
    this.win = win;
    this.hash = hash;
    this.readOnly = readOnly;
    this.owned = false;
    this.parts = new Map();         // account id → what the desk holds of it
    this.unplaced = [];             // the roots given that are no folder
    this.unread = [];               // what was not taken from a state.json, and why (diskProblems())
    // The state.json that are there and were not read: put aside before they are written. A desk that only shows waits for none.
    this.kept = new Kept(readOnly ? { waitMs: 0 } : {});
    const counts = new Kept({ waitMs: 0 });        // points.json: a count held for a moment is not worth a wait
    const folders = [];
    for (const root of Array.isArray(roots) ? roots : []) {
      const abs = typeof root === 'string' ? path.resolve(root) : null;
      if (abs === null || pathKey(abs, { win }) === null) this.unplaced.push(String(root));
      else folders.push(abs);
    }
    const { list, collisions } = partitionsOf(folders, { win, hash });
    this.list = list;
    this.pairs = collisions;
    this.rootIds = new Map();       // a session's root → its account id, or null (partitionFor): the index's roots, a few
    const at = clock();
    for (const { id, root } of list) {
      // Not State#readPilot, which has no limit and says null for a file it could not read: state.js is in the hook's
      // closure, and the hook never reads an account folder.
      const file = path.join(state.pilotDir(id), 'state.json');
      const raw = this.kept.read(file, { max: STATE_MAX_BYTES, shape: isMap, whole: takenWhole });
      const why = this.kept.unread().find((u) => u.file === file)?.why ?? null;
      const { name, declared, directions, extra, over } = fromDisk(raw);
      if (why) this.unread.push({ partition: id, why, ...(why === 'too_big' ? { bytes: STATE_MAX_BYTES } : {}) });
      if (over) this.unread.push({ partition: id, why: 'extra', ...over });
      this.parts.set(id, {
        id, root, name, declared,
        confirmed: false,
        fromDisk: name !== null || declared !== null,
        rev: 1,
        gauge: restartGauge(at),
        diskCheck: null,
        extra,
        dirs: shownDirs(directions),                  // its directions: the authority, once each is typed or confirmed
        // the directions as state.json gave them: what the restart facts set beside the journal
        diskDirs: { all: directions.all, projects: new Map(Object.entries(directions.projects)) },
        saves: 0,                                     // how many directions were saved in this run
        restart: null,                                // the restart facts, once the journal was checked (openPilot)
        // counts, no word of a person's: a points.json that could not be read is started anew, and not kept
        points: pointsFrom(counts.read(path.join(state.pilotDir(id), 'points.json'), { max: STATE_MAX_BYTES }), at),
      });
    }
  }

  /** Makes this desk the one that writes the account folders, and writes each once where it may. */
  takeOwnership() {
    if (this.readOnly) return;
    this.owned = true;
    for (const id of this.parts.keys()) this.persist(id);
  }

  /**
   * Writes an account's state.json where the desk may (writable): what it holds — its directions as a file keeps them,
   * without this run's flags, read back shown and not in effect — and the fields it does not know as they were read. A
   * file larger than a start reads (STATE_MAX_BYTES) is not written: the one there stays, and the next write that fits
   * carries what changed. A file the start found and did not read may hold what a person wrote: it is never written
   * over, but put aside whole first (kept.js), and where that fails nothing is written and the next write tries again.
   * A failure, those too, stands in the state's write health; nothing is thrown.
   * @param {string} id
   */
  persist(id) {
    const p = this.parts.get(id);
    if (!p || !writable(this)) return;
    const what = `pilot/${id}/state.json`;
    try {
      const file = stateOf(p, this.clock());
      const bytes = bytesOf(file);
      if (bytes > STATE_MAX_BYTES) throw new Error(`it would be ${bytes} bytes, more than the ${STATE_MAX_BYTES} a start reads: the file there is left as it was`);
      this.kept.write(path.join(this.state.pilotDir(id), 'state.json'), this.clock(), () => this.state.writePilot(id, 'state', file));
      this.state.noteWrite(what);
    } catch (err) {
      this.state.noteWrite(what, err);
    }
  }

  /**
   * The accounts, in the order their roots were given, each a new object. An account nobody declared, or whose
   * declaration was read from disk and not yet confirmed, is work. diskCheck: how a declaration read from disk stands
   * beside the journal's last record of one (declarationFacts), while it is still the one from disk.
   * @returns {{id:string, root:string, name:string|null, kind:'personal'|'work', declared:'personal'|'work'|null,
   *   confirmed:boolean, fromDisk:boolean, rev:number, diskCheck:{kind:string, name:string}|null}[]}
   */
  partitions() { return [...this.parts.values()].map(view); }

  /** Sets how an account's declaration from disk stands beside the journal (openPilot's). The revision stays. */
  setDiskCheck(id, facts) {
    const p = this.parts.get(id);
    if (p) p.diskCheck = isMap(facts) ? { kind: facts.kind, name: facts.name } : null;
  }

  /**
   * The account a session's root is in, or null: a root it was not given, or whose id met another's, is in none. Every
   * row of the tower's overview asks it, so each root's answer is worked out once and remembered: the accounts do not
   * change while the desk lives.
   */
  partitionFor(root) {
    if (this.rootIds.has(root)) return this.rootIds.get(root);
    const id = partitionOfRoot(root, this.list, { win: this.win, hash: this.hash });
    this.rootIds.set(root, id);
    return id;
  }

  /**
   * Whether the autopilot stands: by `config`, the policy the caller read, where one is given; else by the policy in
   * force now, read each time. A policy that cannot be read stands for nothing.
   * @param {object|null} [config] @returns {boolean}
   */
  stands(config) { return config === undefined ? standsNow(this) : standing(config); }

  /** The pairs of folders whose ids met, the first of that id and a later one: neither is an account. */
  collisions() { return this.pairs.map(([a, b]) => [a, b]); }

  /** The roots given that are no folder even resolved (a spelling canonicalPath refuses): no account, and to be said. */
  dropped() { return [...this.unplaced]; }

  /**
   * What was not taken from the accounts' state.json, one entry per account and kind, to be said: a file larger than
   * STATE_MAX_BYTES, not read (`bytes`: that limit), one the system did not give or that is no JSON object, and fields
   * this version does not know, more than EXTRA_MAX_BYTES of JSON together, dropped and not written back (`keys`,
   * `bytes`: how many, and their size).
   * @returns {({partition:string, why:'too_big', bytes:number}|{partition:string, why:'unreadable'}|{partition:string, why:'extra', keys:number, bytes:number})[]}
   */
  diskProblems() { return this.unread.map((u) => ({ ...u })); }

  /** An account's gauge, a copy; null for an account it does not have. */
  gauge(id) {
    const p = typeof id === 'string' ? this.parts.get(id) : undefined;
    return p ? copyGauge(p.gauge) : null;
  }

  /**
   * The status every screen tells (pilotStatus): off where the autopilot does not stand; on, each account with its
   * gauge, its journal's head, where its chain broke and why (a journal that could not be read broke at 0, 'unreadable'),
   * and a last line cut short that its check cut off (`torn`: the file, how many bytes, their SHA-256; no break).
   * Every journal is checked before a gauge is read: one checked now, the first time anything reads it since the
   * autopilot was turned on, has lowered its account by then (openPilot).
   * @param {{journals?:Map<string, PilotJournal>, now?:number, policy?:object|null}} [o]
   *   policy: the policy in force as the caller read it (health reads it once a request); read here when left out
   */
  status({ journals = new Map(), now = this.clock(), policy } = {}) {
    if (!(policy === undefined ? standsNow(this) : standing(policy))) return pilotStatus({ enabled: false, now });
    for (const p of this.parts.values()) journals.get(p.id)?.verify();
    const gauges = {};
    const heads = {};
    const broken = {};
    const brokenWhy = {};
    const brokenFile = {};
    const brokenCause = {};
    const brokenPlace = {};
    const torn = {};
    for (const p of this.parts.values()) {
      gauges[p.id] = copyGauge(p.gauge);
      const journal = journals.get(p.id);
      if (!journal) continue;
      const head = journal.head();
      if (head) heads[p.id] = head;
      const cut = journal.cutTail();
      if (cut) torn[p.id] = cut;
      const { brokeAt, why, file, cause } = journal.verify();
      if (brokeAt === null) continue;
      broken[p.id] = brokeAt;
      brokenWhy[p.id] = why;
      if (file) brokenFile[p.id] = file;
      if (cause) brokenCause[p.id] = cause;
      const place = journal.brokenPlace();
      if (place !== null) brokenPlace[p.id] = place;
    }
    return pilotStatus({ enabled: true, partitions: this.partitions(), gauges, heads, broken, brokenWhy, brokenFile, brokenCause, brokenPlace, torn, now });
  }

  /**
   * Every account at AP 0, set by a person, at once and with no confirmation. Never refused, an account whose state.json
   * a start would not read included: every start is AP 0 again in any case, and persist leaves such a file as it was,
   * the write health saying why. @returns {string[]} the accounts
   */
  off() {
    const at = this.clock();
    const ids = [];
    for (const p of this.parts.values()) {
      p.gauge = offGauge(at);
      p.rev += 1;
      this.persist(p.id);
      ids.push(p.id);
    }
    return ids;
  }

  /**
   * A person's gauge for an account. Refused, in this order: an account it does not have, a stale revision, a gauge
   * that is not one, a level this version does not open — AP 4 always, and any raise above OPEN_LEVEL (a lowering
   * lifted is a raise) — and a state.json a start would not read (room).
   * @param {string} id @param {object} next @param {{rev?:number}} [o] @returns {import('../core/pilot/gauge.js').Gauge}
   */
  setGauge(id, next, { rev } = {}) {
    const p = known(this, id);
    fresh(p, rev);
    const checked = checkGauge(next);
    if (!checked.ok) throw new PilotError('bad_gauge', `not a gauge: its ${checked.why}`);
    const { gauge } = checked;
    if (gauge.level >= LOCKED_LEVEL || (widens(p.gauge, gauge) && gauge.level > OPEN_LEVEL)) {
      throw new PilotError('level_locked', `this version opens no level above AP ${OPEN_LEVEL}, and AP ${LOCKED_LEVEL} never`);
    }
    const at = this.clock();
    const set = { ...gauge, by: 'human', at };
    room(p, stateOf({ ...p, gauge: set, rev: p.rev + 1 }, at));
    p.gauge = set;
    p.rev += 1;
    this.persist(id);
    return copyGauge(p.gauge);
  }

  /**
   * A person's declaration of an account: its kind, and its name where `name` is given (null or empty: none). It holds
   * from now on: confirmed, and no longer the one from disk. Refused, in this order: an account it does not have, a
   * stale revision, a kind or a name that is not one, and a state.json a start would not read (room).
   * @param {string} id @param {{name?:string|null, kind?:string, rev?:number}} [o]
   */
  declare(id, { name, kind, rev } = {}) {
    const p = known(this, id);
    fresh(p, rev);
    if (!PARTITION_KINDS.includes(kind)) throw new PilotError('bad_partition_kind', `an account is ${PARTITION_KINDS.join(' or ')}`);
    let named = p.name;
    if (name !== undefined) {
      const read = nameOf(name);
      if (!read.ok) throw new PilotError('bad_partition_name', `an account's name is at most ${NAME_MAX} characters, with no control characters`);
      named = read.name;
    }
    room(p, stateOf({ ...p, name: named, declared: kind, rev: p.rev + 1 }, this.clock()));
    Object.assign(p, { name: named, declared: kind, confirmed: true, fromDisk: false, diskCheck: null });
    p.rev += 1;
    this.persist(id);
    return view(p);
  }

  /**
   * A person's confirmation of the declaration read from disk: from now on it holds. The tower cannot tell whether the
   * sheet was shown; the page's sheet points at what differs from the journal and waits before "personal" can be
   * pressed. Refused after the rest where state.json would be larger than a start reads (room).
   * @param {string} id @param {{rev?:number}} [o]
   */
  confirm(id, { rev } = {}) {
    const p = known(this, id);
    fresh(p, rev);
    if (!p.fromDisk || p.declared === null) throw new PilotError('nothing_to_confirm', `account ${id} holds no declaration read from disk`);
    room(p, stateOf({ ...p, rev: p.rev + 1 }, this.clock()));
    Object.assign(p, { confirmed: true, fromDisk: false, diskCheck: null });
    p.rev += 1;
    this.persist(id);
    return view(p);
  }

  /**
   * Lowers an account where the facts say so (selfLowering's rows; this version knows the account's own): its level is
   * the lower of the two, what it held below that level stays, set by the tower for the row's reason. A row that would
   * leave the gauge as it is (the same level, by the tower for the same reason) changes nothing, not even its time, and
   * only a change is written: it may be called at every beat. The revision stays: no person changed anything.
   * @param {string} id @param {{scope:string, key:string|null, level:number, why:string}[]} rows
   */
  applyLowering(id, rows) {
    const p = known(this, id);
    let changed = false;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row?.scope !== 'partition' || !LEVELS.includes(row.level)) continue;
      const level = Math.min(p.gauge.level, row.level);
      const lower = below(p.gauge.lower, level);
      const sessions = below(p.gauge.sessions, level);
      const same = level === p.gauge.level && p.gauge.by === 'tower' && p.gauge.why === row.why
        && Object.keys(lower).length === Object.keys(p.gauge.lower).length && Object.keys(sessions).length === Object.keys(p.gauge.sessions).length;
      if (same) continue;
      p.gauge = { ...p.gauge, level, lower, sessions, by: 'tower', why: row.why, at: this.clock() };
      changed = true;
    }
    if (changed) this.persist(id);
    return copyGauge(p.gauge);
  }

  /**
   * An account's directions, a copy: the whole account's (null where it has none) and each project's by its key, with
   * its name. `confirmed`: it leads; `fromDisk`: read from state.json and not confirmed yet, so only shown (D6). Null for
   * an account it does not have.
   * @param {string} id
   * @returns {{all:object|null, projects:Record<string, object>}|null}
   */
  directions(id) {
    const p = typeof id === 'string' ? this.parts.get(id) : undefined;
    return p ? dirsOut(p.dirs, (d) => ({ ...d })) : null;
  }

  /**
   * A person's direction for an account: the whole account's (`scope` 'all'), or the project's whose key is `key`
   * (projectKey). Refused, in this order: an account it does not have, a revision that is not the scope's now (0 where
   * it has none), a save that says it is made over a revision only shown (`shown`: from an editor opened empty on it,
   * whose text that editor never showed) where the scope holds none now — confirmed meanwhile, it leads; or none read
   * from disk there (`direction_led`) —, the text of the scope's direction read from disk and not confirmed yet
   * (`confirm_first`: the same text as a screen sends it — its line breaks as `\n`, its ends trimmed; only its
   * confirmation, the whole text shown, lets a direction read from disk lead, and a save of it would make it a person's
   * without that (D6, D112)), and a save that would make the account's state.json larger than STATE_MAX_BYTES less
   * STATE_RESERVE and larger than it is now, or larger than STATE_MAX_BYTES whatever it was (`state_full`: measured on
   * what persist would write, whether or not it writes now; room) — a refusal changes nothing.
   * Any other text over a direction read from disk is a person's new direction. It is the scope's next revision (1
   * after DIRECTION_REV_MAX) and leads from now on; a project's keeps the name it had where none is given. The
   * account's revision stays — a direction makes no sheet of its level or declaration stale — and the saves of this run
   * go up by one. What a scope, a key or a text may be is the route's to check (D31).
   * @param {string} id
   * @param {{scope:string, key?:string|null, name?:string|null, text:string, rev:number, shown?:boolean, by?:string|null, source?:'typed'|'applied'}} o
   */
  setDirection(id, { scope, key = null, name = null, text, rev, shown = false, by = null, source = 'typed' } = {}) {
    const p = known(this, id);
    const was = scope === 'all' ? p.dirs.all : (p.dirs.projects.get(key) ?? null);
    const now = was?.rev ?? 0;
    if (rev !== now) throw new PilotError('stale', `this direction of account ${p.id} is at revision ${now}, not ${typeof rev === 'number' ? rev : typeof rev}`);
    if (shown === true && !(was !== null && was.fromDisk && !was.confirmed)) {
      throw new PilotError('direction_led', `this direction of account ${p.id} is no longer only shown at revision ${now}: it was confirmed meanwhile and leads — see its whole text, then save again`);
    }
    if (was !== null && was.fromDisk && !was.confirmed && asSent(text) === asSent(was.text)) {
      throw new PilotError('confirm_first', `this direction of account ${p.id} was read from disk and is not confirmed: confirm it, its whole text shown, to let it lead as it is`);
    }
    const at = this.clock();
    // Revisions are marks of equality, so going round after the last keeps them distinct: never one a route or a start
    // would refuse.
    const next = now >= DIRECTION_REV_MAX ? 1 : now + 1;
    const made = { text, rev: next, source, at, by, appliedAt: source === 'applied' ? at : null, confirmed: true, fromDisk: false };
    const dir = scope === 'all' ? made : { ...made, name: name ?? was?.name ?? null };
    const dirs = scope === 'all' ? { all: dir, projects: p.dirs.projects } : { all: p.dirs.all, projects: new Map(p.dirs.projects).set(key, dir) };
    const file = stateOf(p, at, dirs);
    const bytes = bytesOf(file);
    if (bytes > STATE_MAX_BYTES - STATE_RESERVE && bytes > bytesOf(stateOf(p, at))) {
      throw new PilotError('state_full', `account ${p.id}'s state.json would be ${bytes} bytes with this direction, more than the ${STATE_MAX_BYTES - STATE_RESERVE} a save may make it: shorten some directions`);
    }
    room(p, file);
    p.dirs = dirs;
    p.saves += 1;
    this.persist(id);
    return { ...dir };
  }

  /**
   * A person's confirmation of a direction read from disk: from now on it leads. Refused, in this order: an account it
   * does not have, a scope holding no direction read from disk and not yet confirmed, a revision that is not the one
   * read, a length that is not its text's — the page says how much of the text it showed, and only the whole text may
   * lead again (D112) — and a state.json a start would not read (room). Its revision, its `by` (who wrote it) and the
   * saves of this run stay. It takes no `by`: who confirmed is the journal line's to say.
   * @param {string} id @param {{scope:string, key?:string|null, rev:number, shownLength:number}} o
   */
  confirmDirection(id, { scope, key = null, rev, shownLength } = {}) {
    const p = known(this, id);
    const dir = scope === 'all' ? p.dirs.all : (p.dirs.projects.get(key) ?? null);
    if (dir === null || !dir.fromDisk || dir.confirmed) throw new PilotError('nothing_to_confirm', `account ${p.id} holds no direction read from disk to confirm there`);
    if (rev !== dir.rev) throw new PilotError('stale', `this direction of account ${p.id} is at revision ${dir.rev}, not ${typeof rev === 'number' ? rev : typeof rev}`);
    if (shownLength !== dir.text.length) throw new PilotError('direction_not_shown', 'only a direction shown whole can be confirmed');
    room(p, stateOf(p, this.clock()));
    Object.assign(dir, { confirmed: true, fromDisk: false });
    this.persist(id);
    return { ...dir };
  }

  /** How many directions each account saved in this run (a confirmation is no save). @returns {Record<string, number>} */
  directionStamps() { return Object.fromEntries([...this.parts.values()].map((p) => [p.id, p.saves])); }

  /** The project a session that started in `cwd` is in: the folder's key (pathKey), null where it has none. */
  projectKey(cwd) { return pathKey(cwd, { win: this.win }); }

  /**
   * The directions state.json gave an account at the start, a copy; null for an account it does not have. openPilot's:
   * what the restart facts set beside the journal, however the directions changed since.
   */
  diskDirections(id) {
    const p = typeof id === 'string' ? this.parts.get(id) : undefined;
    return p ? dirsOut(p.diskDirs, (d) => ({ ...d })) : null;
  }

  /** Sets what a restart can say of an account's directions on disk (restartFacts's; openPilot's). */
  setRestart(id, facts) {
    const p = this.parts.get(id);
    if (p) p.restart = isMap(facts) ? copyFacts(facts) : null;
  }

  /**
   * What a restart can say of an account's directions on disk against the journal's last record of each, a copy: null
   * where it has none on disk and none is recorded, for an account it does not have, and until its journal is first checked.
   */
  restart(id) {
    const p = typeof id === 'string' ? this.parts.get(id) : undefined;
    return p?.restart ? copyFacts(p.restart) : null;
  }

  /**
   * Counts a decision point of an account on the UTC day of `at`: one more of `kind`, and of a hold (`held`) one more
   * of the guard that held it where `why` is one of HELD_WHY (S38). Days POINT_DAYS or more before the latest go. Written
   * to points.json where the desk may write (writable), a failure standing in the state's write health. An account it
   * does not have, a kind not of POINT_KINDS, a time no day holds or whose day is after the day after the clock's:
   * nothing is counted. Never throws.
   * @param {string} id @param {string} kind @param {number} at @param {string|null} [why]
   */
  countPoint(id, kind, at, why = null) {
    const p = typeof id === 'string' ? this.parts.get(id) : undefined;
    const day = dayOf(at);
    if (!p || !POINT_KINDS.includes(kind) || day === null || Date.parse(day) > lastDay(this.clock())) return;
    let counts = p.points.get(day);
    if (!counts) {
      counts = { kinds: new Map(), why: new Map() };
      p.points.set(day, counts);
    }
    counts.kinds.set(kind, (counts.kinds.get(kind) ?? 0) + 1);
    if (kind === 'held' && HELD_WHY.includes(why)) counts.why.set(why, (counts.why.get(why) ?? 0) + 1);
    prune(p.points);
    if (!writable(this)) return;
    const what = `pilot/${id}/points.json`;
    try {
      this.state.writePilot(id, 'points', { v: POINTS_V, days: daysOut(p.points) });
      this.state.noteWrite(what);
    } catch (err) {
      this.state.noteWrite(what, err);
    }
  }

  /**
   * An account's decision points, a copy: day by day in their order, each kind's count and, for holds, `heldWhy`. None
   * for an account it does not have.
   * @param {string} id @returns {Record<string, Record<string, number|Record<string, number>>>}
   */
  pointDays(id) {
    const p = typeof id === 'string' ? this.parts.get(id) : undefined;
    return p ? daysOut(p.points) : {};
  }
}

/**
 * The autopilot's desk and journals as the tower and the tests assemble them: one journal per account, the only one
 * that writes it — two writers would fork its chain. Each journal's chain is checked as far as the start reads it (the
 * current file, from the end of the newest file moved aside: PilotJournal#check); an account whose chain broke is
 * lowered to AP 0 by the tower, and `broken` says where and why (a journal that could not be read broke at 0,
 * 'unreadable'; `file` names a file moved aside the break is in). A declaration read from disk is then set beside the
 * journal's last record of one, and the directions read from disk beside the last record of each (the desk's restart
 * facts): in the current file, and once checkMoved has run, in the files moved aside too. A record is a person's line
 * alone, and none is believed where the chain broke — a break the read that looks for them finds as well. It reads and
 * does not write, whatever the policy says.
 * With pilot.enabled off nothing of a journal is read at the opening: a person who turned the autopilot on once and off
 * again does not pay for the journals it left at every start, nor hold their lines. The check is then made the first time
 * anything reads a journal once the autopilot stands — the tower's first beat that finds it on (verify), or a read
 * before it (health's status, a line about to be written) — and does what it does at the opening, a break told to
 * onBroken. A break found later — by checkMoved, which the caller runs once it listens (and once a journal was checked),
 * in the files moved aside the check saw, or in a journal found changed by something other than the tower while it
 * runs (PilotJournal#outside) — lowers its account the same way, sets its declaration and directions from disk beside
 * no record from then on, and onBroken hears of it after: the account, the line, why, and the file where it is one
 * moved aside. A last line cut short that a check cut off (PilotJournal#cutTorn) is no break: onCut hears of it, the
 * account, the file, how many bytes and their SHA-256.
 * @param {{state:import('./state.js').State, roots:string[], clock?:() => number, policy?:(() => object)|null,
 *   readOnly?:boolean, win?:boolean, hash?:(text:string) => string,
 *   onBroken?:((b:{partition:string, line:number, why:string, file?:string, cause?:string}) => void)|null,
 *   onCut?:((c:{partition:string, file:string, bytes:number, sha256:string}) => void)|null}} o as PilotDesk takes them, onBroken and onCut
 * @returns {{desk:PilotDesk, journals:Map<string, PilotJournal>, broken:{partition:string, line:number, why:string, file?:string, cause?:string}[],
 *   checkMoved:() => Promise<string[]>, verify:(policy?:object|null) => void}} verify: checks every journal not checked yet,
 *   where the autopilot stands by `policy` (the policy the caller read; read here when left out)
 */
export function openPilot({ state, roots, clock = Date.now, policy = null, readOnly = false, win, hash, onBroken = null, onCut = null }) {
  const desk = new PilotDesk({ state, roots, clock, policy, readOnly, win, hash });
  const journals = new Map();
  const broken = [];
  let opening = true;
  // Each check below reads the journal first and asks whether its chain broke after: a read that finds a file changed
  // by something other than the tower breaks the chain there and then (PilotJournal#outside, #watchMoved), and a line
  // that read found is then no record. A record is a person's line alone (its actor `human`, as a person's line names
  // its actor: src/server/routes/pilot.js noteHuman); a session's, the pilot's or the tower's records nothing.
  /** A record of a declaration: a person's line that declares an account or confirms one read from disk (declaring). */
  const declared = (line) => line?.actor?.kind === 'human' && declaring(line);
  /**
   * A declaration read from disk set beside the journal's last record of one: in the current file alone when `moved` is
   * false (the check, which may run before the tower listens, reads no file moved aside), in the files moved aside too
   * once checkMoved has read them. A broken chain is set beside no record.
   */
  const diskCheck = (id, { moved }) => {
    const p = desk.partitions().find((x) => x.id === id);
    if (!p || !p.fromDisk || p.declared === null) return;
    const journal = journals.get(id);
    const last = journal.brokenAt() === null ? journal.lastWhere(declared, { moved }) : null;
    const chainBroke = journal.brokenAt() !== null;
    const lines = last && !chainBroke ? [last] : [];
    desk.setDiskCheck(id, declarationFacts({ disk: { name: p.name, declared: p.declared }, lines, broken: chainBroke }));
  };
  /**
   * The directions read from disk set beside the journal's last record of each (restartFacts), for the banner a restart
   * raises: in the current file alone when `moved` is false, in the files moved aside too once checkMoved has read them.
   * The records are gathered in one pass from the journal's end to its start — the first record met of every scope, on
   * disk or not: one recorded and not on disk is gone, and only the whole journal says which scopes were recorded. A
   * line after the journal's end at its check was written in this run, and is no record of what the disk held at the
   * start. A broken chain is set beside no line.
   */
  const restartCheck = (id, { moved }) => {
    const disk = desk.diskDirections(id);
    if (disk === null) return;
    const journal = journals.get(id);
    const found = new Map();         // each record by its scope and key, as restartFacts tells them apart
    const end = journal.verify().head?.seq ?? 0;
    if (journal.brokenAt() === null) {
      journal.lastWhere((line) => {
        const params = line.seq > end ? null : directionRecord(line);
        const scope = params && `${params.scope}\n${params.key ?? ''}`;
        if (params && !found.has(scope)) found.set(scope, line);
        return false;                // never the one looked for: the pass goes on to the journal's start
      }, { moved });
    }
    desk.setRestart(id, restartFacts({ disk, lines: [...found.values()], broken: journal.brokenAt() !== null }));
  };
  /** What the desk holds of an account set beside its journal — its declaration's check, its restart facts — as one text. */
  const checked = (id) => JSON.stringify([desk.partitions().find((x) => x.id === id)?.diskCheck ?? null, desk.restart(id)]);
  for (const { id } of desk.partitions()) {
    const told = (b) => { try { onBroken?.(b); } catch { /* the break stands whoever was told */ } };
    const breakOf = ({ brokeAt, why, file = null, cause = null }) => ({ partition: id, line: brokeAt, why, ...(file ? { file } : {}), ...(cause ? { cause } : {}) });
    // A break found after the check lowers the account and sets its declaration and directions from disk beside the
    // journal again — now beside no record — before onBroken hears of it, so a screen it tells reads the broken chain.
    const onBreak = (b) => {
      desk.applyLowering(id, selfLowering({ chainBroken: true }));
      diskCheck(id, { moved: false });
      restartCheck(id, { moved: false });
      onBroken?.(breakOf(b));
    };
    // What the check found, whenever it runs: the account lowered where the chain broke, and a declaration and the
    // directions read from disk set beside the journal's last records of them in the current file — the files moved
    // aside are read for them after the tower listens (checkMoved) —; then the break is named in `broken` at the
    // opening, or told to onBroken after it.
    const onCheck = (found) => {
      if (found.brokeAt !== null) desk.applyLowering(id, selfLowering({ chainBroken: true }));
      diskCheck(id, { moved: false });
      restartCheck(id, { moved: false });
      if (found.brokeAt === null) return;
      if (opening) broken.push(breakOf(found));
      else told(breakOf(found));
    };
    const cut = (c) => { try { onCut?.({ partition: id, ...c }); } catch { /* the cut stands whoever was told */ } };
    journals.set(id, new PilotJournal({ state, partition: id, clock, readOnly, onBreak, onCheck, onCut: cut }));
  }
  /** Checks every journal not checked yet, where the autopilot stands (PilotJournal#verify; once each). */
  const verify = (read) => {
    if (!(read === undefined ? standsNow(desk) : standing(read))) return;
    for (const journal of journals.values()) journal.verify();
  };
  verify();
  // A journal not checked now (the autopilot off) is marked as its files are, with nothing of them read: its first check
  // sets them beside the mark, so what changed while it waited is found (PilotJournal#markOpening).
  for (const journal of journals.values()) journal.markOpening();
  opening = false;
  /**
   * The files moved aside of every journal, checked one journal after another (PilotJournal#checkMoved, which checks a
   * journal not checked yet first), and each declaration and the directions read from disk set again beside the last
   * records of them, the files moved aside read too. Resolves with the accounts whose check against the records changed
   * meanwhile, a break it found among the causes.
   */
  const checkMoved = async () => {
    const changed = [];
    for (const [id, journal] of journals) {
      const before = checked(id);
      await journal.checkMoved();
      diskCheck(id, { moved: true });
      restartCheck(id, { moved: true });
      if (checked(id) !== before) changed.push(id);
    }
    return changed;
  };
  return { desk, journals, broken, checkMoved, verify };
}
