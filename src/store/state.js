// Centaur's state directory: the part of it that both sides touch.
// Hooks (AI side) append telemetry, keep a little per-session bookkeeping (a prompt count while the north star is
// set to go in every N prompts, whether the last compaction had a focus) and read the policy and the tower's record here. Everything a human authored —
// directives, pinned north stars, approval decisions — is owned by the tower's Desk and reaches
// hooks over HTTP on the address the tower bound, so editing these files cannot put words in the
// human's mouth.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { RULE_IDS } from '../core/ruleids.js';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
// An account id: src/core/partition.js defines it (PARTITION_ID). A hook loads this file, so it does not import that
// one; a test holds the two the same.
export const ACCOUNT_ID = /^[0-9a-f]{8}$/;
/** The files an account folder holds by name: the desk's journal and the count of its decision points. */
const ACCOUNT_FILES = Object.freeze(['state', 'points']);
/** `<name>.json` for a name an account folder holds; any other name ('../x' among them) is refused. */
function accountFile(name) {
  if (!ACCOUNT_FILES.includes(name)) throw new Error(`invalid account file: ${JSON.stringify(name)}`);
  return `${name}.json`;
}
export const HEARTBEAT_STALE_MS = 20_000;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_GATE_SEC = 540;                 // the PreToolUse hook is given 600 seconds; the gate has to give up before that
const LOG_MAX_BYTES = 4 * 1024 * 1024;
const MAX_LINK_HOPS = 40;                 // as many links on the way to the policy file as the system follows (Linux's ELOOP)

// Every key anything reads (docs/GUIDE.md#정책). A value of the wrong type or out of range falls back to the default
// here and is reported, so each default is the careful choice: off where a switch reaches further.
export const DEFAULT_CONFIG = {
  // The north star (D105): off until the human turns it on; on, only a goal they pinned in the tower goes in.
  northStar: { everyPrompts: 0, onCompact: false, onResume: false },
  directives: { midTurn: true, onStop: true, chain: 1 },                     // chain: turn-end items per human prompt, 0–8; 0 = none
  // timeoutSec (D107): how long a gated call waits for the human in the tower before Claude Code's own prompt asks.
  // waitForNotified (D90): a hidden tab with notifications on counts as watching. On, a gated command may wait out timeoutSec for nobody.
  gate: { enabled: true, timeoutSec: 20, whenUnwatched: 'ask', waitForNotified: false, approveGrants: false, disable: [], extraRules: [] },
  // Answering from the tower (D91): each kind is off until the human turns it on. On, a forged tower's answer takes effect too.
  answer: { questions: false, plans: false, permissions: false, timeoutSec: 120 },
  // Waking a resting session (D93, D94): off, as nothing measured yet; on, a waiter process stays per resting session.
  wake: { enabled: false, windowMinutes: 60, maxSessions: 8 },
  console: { presenceMinutes: 2 },                                            // a terminal counts as watching this long after a key or focus-in
  workspace: { enabled: true, remote: false, maxFileKiB: 1024 },
  assist: { enabled: false, remote: false, model: '', maxUsdPerRun: 0.5, maxRunsPerHour: 6, timeoutSec: 120, settingSources: 'user' },
  glance: { write: true },
  terminal: { progress: 'auto', launch: 'auto' },                              // launch (D89): 'off' draws no link that opens a terminal
  // The autopilot (D112): shown only. On, the head's chip, the account declarations and the decision journal stand;
  // no level above AP 0 opens by it — the desk raises, and only a person.
  pilot: { enabled: false },
};

export const isSafeId = (id) => typeof id === 'string' && SAFE_ID.test(id) && !id.includes('..');

/**
 * Whether a process with this id runs: EPERM is another user's. Only a positive whole id is asked about, since 0 and below
 * name process groups. Not src/store/index.js's pidAlive: a hook loads this file, and that one is not among a hook's files.
 */
function pidRuns(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  // A volume with no room left still hands out the name: what could not be filled is not left lying there.
  try { fs.writeFileSync(tmp, text, { mode: FILE_MODE }); } catch (err) { try { fs.unlinkSync(tmp); } catch { /* it was never made */ } throw err; }
  // On Windows a rename can fail for a moment while a scanner or another reader holds the target.
  for (let attempt = 0; ; attempt += 1) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) { try { fs.unlinkSync(tmp); } catch { /* leave it */ } throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

/**
 * Writes over a file that exists, where it lies: no new name and, for a record this small, no new
 * block. The text is padded with spaces to at least the old length, so one write replaces all of
 * it and a reader never finds the tail of the previous record behind the new one.
 */
function overwrite(file, text) {
  const fd = fs.openSync(file, fs.constants.O_RDWR | NONBLOCK | NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw notRegular(file);
    const bytes = Buffer.from(text.padEnd(st.size));
    fs.writeSync(fd, bytes, 0, bytes.length, 0);
  } finally { fs.closeSync(fd); }
}

/**
 * Text as its byte-order mark says it is encoded. People write these files with what they have:
 * Windows PowerShell 5.1's Out-File and ">" produce UTF-16LE, and its "-Encoding UTF8" and Notepad's
 * "UTF-8 with BOM" put EF BB BF first. JSON.parse takes neither as it comes.
 * @param {Buffer} bytes
 */
export function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  const text = bytes.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// ── only regular files ──────────────────────────────────────────────────────────────────────────
// Every journal, flag and record in the state directory is read and appended to only if it is a regular file of its
// own. Anything else planted where one should be is refused, never waited on: a FIFO would hang every reader (the
// tower starting, doctor, watch, snapshot, a hook), a device would be read for ever, and a symbolic link would make
// another file speak for the desk. Opened without blocking and without following a link, and checked again on the
// open descriptor, so nothing swapped in between the look and the read is read either.
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const notRegular = (file) => Object.assign(new Error(`${file} is not a regular file`), { code: 'not a regular file' });

/**
 * The bytes of a regular file, or null when nothing is there.
 * @param {{follow?:boolean}} [o] follow: a symbolic link to a regular file is read too (the policy file alone, which
 *   people keep with their other dotfiles)
 * @throws {Error} code 'not a regular file' for a FIFO, a device, a socket, a directory or (unless `follow`) a link
 */
export function readOwnFile(file, { follow = false } = {}) {
  let st;
  try { st = follow ? fs.statSync(file) : fs.lstatSync(file); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  if (!st.isFile()) throw notRegular(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | (follow ? 0 : NOFOLLOW));
  try {
    if (!fs.fstatSync(fd).isFile()) throw notRegular(file);
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
/**
 * The last `max` bytes of a regular file, or null when nothing is there: read as readOwnFile reads, so nothing else at
 * that name is waited on or followed. `cut`: the read did not start at the file's beginning, so its first line may be
 * a part of one.
 * @returns {{bytes:Buffer, cut:boolean}|null}
 * @throws {Error} code 'not a regular file', as readOwnFile
 */
export function readOwnTail(file, max) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  if (!st.isFile()) throw notRegular(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
  try {
    const open = fs.fstatSync(fd);
    if (!open.isFile()) throw notRegular(file);
    const start = Math.max(0, open.size - max);
    const bytes = Buffer.alloc(open.size - start);
    const n = fs.readSync(fd, bytes, 0, bytes.length, start);
    return { bytes: bytes.subarray(0, n), cut: start > 0 };
  } finally { fs.closeSync(fd); }
}

/**
 * Appends to a regular file, creating it for the owner alone. Anything else at that name is refused, never waited on:
 * the look comes first, and the open neither blocks (a FIFO without a reader is ENXIO) nor follows a link (ELOOP).
 */
export function appendOwnFile(file, text) {
  let st = null;
  try { st = fs.lstatSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (st && !st.isFile()) throw notRegular(file);
  try { fs.appendFileSync(file, text, { mode: FILE_MODE, flag: fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | NONBLOCK | NOFOLLOW }); } catch (err) {
    throw err.code === 'ENXIO' || err.code === 'ELOOP' ? notRegular(file) : err;
  }
}

const readJson = (file) => { try { const bytes = readOwnFile(file); return bytes === null ? null : JSON.parse(decodeText(bytes)); } catch { return null; } };

/** Whether a file stops in the middle of a line: the last write to it ran out of room part-way, or the process died in it. */
function endsMidLine(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return false;
    const { size } = st;
    const last = Buffer.alloc(1);
    return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
  } catch { return false; } finally { if (fd !== null) fs.closeSync(fd); }
}

// ── the policy file ─────────────────────────────────────────────────────────────────────────────
// Ids that gate.disable may name. 'mcp-destructive' is accepted whether or not this build's rule table lists it.
const KNOWN_RULE_IDS = [...new Set([...RULE_IDS, 'mcp-destructive'])];
const SWITCHES = [['northStar', 'onCompact'], ['northStar', 'onResume'], ['directives', 'midTurn'], ['directives', 'onStop'], ['gate', 'enabled'], ['gate', 'approveGrants'],
  ['gate', 'waitForNotified'], ['answer', 'questions'], ['answer', 'plans'], ['answer', 'permissions'], ['wake', 'enabled'],
  ['workspace', 'enabled'], ['workspace', 'remote'], ['assist', 'enabled'], ['assist', 'remote'], ['glance', 'write'], ['pilot', 'enabled']];
/** The longest time limit an assisting-session run may be given (assist.timeoutSec): what a reader that does not know a run's own waits for. */
export const ASSIST_TIMEOUT_MAX_SEC = 600;
// Whole numbers in a range: [section, key, least, most].
// answer.timeoutSec shares the gate's limit (the hooks are given 600 seconds) but, unlike the gate's, takes whole seconds only.
const WHOLES = [['directives', 'chain', 0, 8], ['answer', 'timeoutSec', 1, MAX_GATE_SEC], ['wake', 'windowMinutes', 5, 720], ['wake', 'maxSessions', 1, 64],
  ['console', 'presenceMinutes', 0, 60], ['workspace', 'maxFileKiB', 64, 16384], ['assist', 'maxRunsPerHour', 1, 60], ['assist', 'timeoutSec', 10, ASSIST_TIMEOUT_MAX_SEC]];
// Numbers in a range: [section, key, least, most].
const NUMBERS = [['assist', 'maxUsdPerRun', 0.01, 10]];
// One of a few words: [section, key, words].
const CHOICES = [['assist', 'settingSources', ['user', 'user,project', 'local']], ['terminal', 'progress', ['auto', 'off']], ['terminal', 'launch', ['auto', 'off']]];
// A model name goes on the assisting session's command line: letters, digits and . [ ] _ - only; empty means Claude Code's default.
const MODEL = /^[A-Za-z0-9.[\]_-]{0,64}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// JSON prints a number too large for it (1e309, read as Infinity) as null, which the file does not hold.
const shown = (v) => { const text = (typeof v === 'number' && !Number.isFinite(v) ? String(v) : JSON.stringify(v)) ?? String(v); return text.length > 60 ? `${text.slice(0, 60)}…` : text; };

/** Why the gate could not apply a rule the user wrote, or null when it can. */
function ruleFlaw(rule) {
  if (!isObject(rule)) return 'a rule is an object with "id", "tool" and "pattern"';
  for (const key of ['id', 'tool', 'pattern']) if (typeof rule[key] !== 'string' || !rule[key]) return `"${key}" must be a non-empty string`;
  try { new RegExp(`^(?:${rule.tool})$`); new RegExp(rule.pattern, rule.flags ?? ''); } catch (err) { return `not a valid regular expression (${err.message})`; }
  return null;
}

/**
 * Reads the policy file into a configuration every reader can rely on. A value of the wrong type
 * never switches a setting silently: it falls back to the default (always the more careful one),
 * or the nearest usable value where there is one (a single id for a list, a timeout clamped to its
 * range), and the correction is reported. Keys nobody reads are passed through and reported too.
 * @returns {{config: typeof DEFAULT_CONFIG, problems: string[]}}
 */
function readPolicy(file) {
  const problems = [];
  let user = {};
  try {
    const bytes = readOwnFile(file, { follow: true });
    if (bytes === null) throw Object.assign(new Error('no policy file'), { code: 'ENOENT' });
    user = JSON.parse(decodeText(bytes));
  } catch (err) {
    if (err instanceof SyntaxError) problems.push(`${file} is not valid JSON (${err.message}) — the defaults are in effect`);
    else if (err.code !== 'ENOENT') problems.push(`${file} cannot be read (${err.code ?? err.message}) — the defaults are in effect`);
  }
  if (!isObject(user)) { problems.push(`the policy must be a JSON object, not ${shown(user)} — the defaults are in effect`); user = {}; }
  for (const key of Object.keys(user)) if (!Object.hasOwn(DEFAULT_CONFIG, key)) problems.push(`unknown key "${key}" — nothing reads it`);
  const config = {};
  for (const [name, defaults] of Object.entries(DEFAULT_CONFIG)) {
    let section = user[name] ?? {};
    if (name in user && !isObject(user[name])) { problems.push(`${name} must be an object, not ${shown(user[name])} — its defaults are in effect`); section = {}; }
    for (const key of Object.keys(section)) if (!Object.hasOwn(defaults, key)) problems.push(`unknown key "${name}.${key}" — nothing reads it`);
    config[name] = { ...defaults, ...section };
  }
  const correct = (name, key, value, rule) => {
    problems.push(`${name}.${key} ${rule} — read ${shown(config[name][key])} as ${shown(value)}`);
    config[name][key] = value;
  };
  for (const [name, key] of SWITCHES) if (typeof config[name][key] !== 'boolean') correct(name, key, DEFAULT_CONFIG[name][key], 'must be true or false');
  const every = config.northStar.everyPrompts;
  if (!Number.isInteger(every) || every < 0) correct('northStar', 'everyPrompts', DEFAULT_CONFIG.northStar.everyPrompts, 'must be a whole number, 0 or more');
  for (const [name, key, least, most] of WHOLES) {
    const v = config[name][key];
    if (!Number.isInteger(v) || v < least || v > most) correct(name, key, DEFAULT_CONFIG[name][key], `must be a whole number from ${least} to ${most}`);
  }
  for (const [name, key, least, most] of NUMBERS) {
    const v = config[name][key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < least || v > most) correct(name, key, DEFAULT_CONFIG[name][key], `must be a number from ${least} to ${most}`);
  }
  for (const [name, key, words] of CHOICES) {
    if (!words.includes(config[name][key])) correct(name, key, DEFAULT_CONFIG[name][key], `must be ${words.map((w) => `"${w}"`).join(', ').replace(/, ([^,]*)$/, ' or $1')}`);
  }
  if (typeof config.assist.model !== 'string' || !MODEL.test(config.assist.model)) correct('assist', 'model', DEFAULT_CONFIG.assist.model, 'must be a model name of up to 64 letters, digits and . [ ] _ - ("" for Claude Code\'s default)');

  const { gate } = config;
  if (typeof gate.timeoutSec !== 'number' || !Number.isFinite(gate.timeoutSec)) correct('gate', 'timeoutSec', DEFAULT_CONFIG.gate.timeoutSec, 'must be a number of seconds');
  else if (gate.timeoutSec < 1 || gate.timeoutSec > MAX_GATE_SEC) correct('gate', 'timeoutSec', Math.min(MAX_GATE_SEC, Math.max(1, gate.timeoutSec)), `must be between 1 and ${MAX_GATE_SEC}`);
  if (gate.whenUnwatched !== 'ask' && gate.whenUnwatched !== 'pass') correct('gate', 'whenUnwatched', 'ask', 'must be "ask" or "pass"');
  if (typeof gate.disable === 'string') correct('gate', 'disable', [gate.disable], 'must be a list of rule ids');
  else if (!Array.isArray(gate.disable)) correct('gate', 'disable', [], 'must be a list of rule ids');
  else if (gate.disable.some((id) => typeof id !== 'string')) correct('gate', 'disable', gate.disable.filter((id) => typeof id === 'string'), 'may only hold rule ids');
  else gate.disable = [...gate.disable];
  if (!Array.isArray(gate.extraRules)) correct('gate', 'extraRules', [], 'must be a list of rules');
  else {
    gate.extraRules = gate.extraRules.filter((rule, i) => {
      const flaw = ruleFlaw(rule);
      if (flaw) problems.push(`gate.extraRules[${i}] is ignored: ${flaw}`);
      return !flaw;
    });
  }
  const known = new Set([...KNOWN_RULE_IDS, ...gate.extraRules.map((rule) => rule.id)]);
  for (const id of gate.disable) if (!known.has(id)) problems.push(`gate.disable names "${id}", which is not a rule id (the rules are ${KNOWN_RULE_IDS.join(', ')})`);
  return { config, problems };
}

/** A path's names after its root, as the system takes them one by one: empty ones and '.' dropped, '..' kept. */
const namesOf = (p) => p.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).filter((part) => part && part !== '.');

/**
 * Every symbolic link met on the way to `name`, as `realpath` meets them: name by name from the root, each link
 * followed with its target taken from the real directory the link sits in — not from the name it was reached by, so a
 * '..' in it after a directory link climbs out of where that link leads. Each is `link:<inode>:<change time>:<target>`.
 * The walk stops where a name is missing or cannot be read, or past as many links as the system follows, and gives
 * what it met until then: what the file is, or that it is not there, is the system's own stat of the name to say.
 */
function linksOnTheWay(name) {
  const links = [];
  const start = path.isAbsolute(name) ? name : `${process.cwd()}${path.sep}${name}`;
  let dir = path.parse(start).root;
  let rest = namesOf(start.slice(dir.length));
  while (rest.length) {
    const [part, ...after] = rest;
    rest = after;
    if (part === '..') { dir = path.dirname(dir); continue; }    // dir has no link left in it: its parent is the real one
    const here = path.join(dir, part);
    let target;
    try {
      const l = fs.lstatSync(here, { bigint: true });
      if (!l.isSymbolicLink()) { dir = here; continue; }
      if (links.length >= MAX_LINK_HOPS) break;
      target = fs.readlinkSync(here);
      links.push(`link:${l.ino}:${l.ctimeNs}:${JSON.stringify(target)}`);
    } catch { break; }
    if (path.isAbsolute(target)) { dir = path.parse(target).root; rest = [...namesOf(target.slice(dir.length)), ...rest]; }
    else rest = [...namesOf(target), ...rest];
  }
  return links;
}

export class State {
  /** @param {string} home state directory @param {() => number} [clock] */
  constructor(home, clock = Date.now) {
    this.home = home;
    this.clock = clock;
    this.failed = new Map();            // file → why the last write to it failed
  }

  /**
   * Remembers whether writing here works. The writes a running tower depends on report in — the
   * heartbeat, the approvals journal — and a failure stands until the same file is written again.
   * @param {string} what file name @param {Error|null} [err] the failure, or nothing when the write worked
   */
  noteWrite(what, err = null) {
    this.failed.delete(what);
    if (err) this.failed.set(what, `${what}: ${err.message ?? err}`);
  }
  /** @returns {{writable:boolean, lastError:string|null}} lastError: the most recent failure still standing */
  writeHealth() { return { writable: this.failed.size === 0, lastError: [...this.failed.values()].at(-1) ?? null }; }

  sessionDir(sessionId) {
    if (!isSafeId(sessionId)) throw new Error(`invalid session id: ${JSON.stringify(sessionId)}`);
    return path.join(this.home, 'sessions', sessionId);
  }

  /**
   * Proves the tower can write here by writing: permission bits do not tell the whole story
   * (a read-only mount, a file where a directory should be). Throws with a message a person can act on.
   */
  assertUsable() {
    for (const dir of [this.home, path.join(this.home, 'sessions')]) {
      try {
        fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
        const probe = path.join(dir, `.probe.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
        fs.writeFileSync(probe, '', { mode: FILE_MODE });
        fs.unlinkSync(probe);
      } catch (err) {
        const what = dir === this.home ? 'it' : `its ${path.basename(dir)}/`;
        throw new Error(`the state directory ${this.home} cannot be used: ${what} is not a writable directory (${err.code ?? err.message}) — fix that, or pick another with --home`);
      }
    }
  }

  /** Session ids that have any tower-side state. */
  sessionIds() {
    try { return fs.readdirSync(path.join(this.home, 'sessions')).filter(isSafeId); } catch { return []; }
  }

  // ── configuration ─────────────────────────────────────────────────────────────────────────────
  configFile() { return path.join(this.home, 'config.json'); }
  config() { return readPolicy(this.configFile()).config; }
  /** What in the policy file does not mean what its author wrote: corrected values, unknown keys, unknown rule ids, unreadable JSON. */
  configProblems() { return readPolicy(this.configFile()).problems; }
  /**
   * When the policy file last changed, as a word that changes with every write, every rename over it, and every change to
   * its permissions or owner (its device, inode, size, and modification and change times): 'none' when there is none. Two
   * that differ say the file changed between them, not what it said meanwhile — a setting turned off and on again reads
   * the same as before, and only this tells. A change of permissions alone moves only the change time, as a write that
   * put the modification time back (cp -p) does, so the two cannot be told apart and both count. A file system whose
   * clock is coarse may miss two writes within one of its ticks; a person's edits are not that close.
   * The file is the one the system finds by the name (stat follows the links), and every symbolic link met on the way to
   * it adds its own inode, change time and target — the name's own (people keep the policy with their dotfiles), a link
   * it points to, a directory link inside where it points (a profile switched by one link), a directory link above the
   * name (the state directory itself): pointing one elsewhere and back leaves the file it reads exactly as it was, and
   * only the link, made again, tells.
   * A known limit: a directory on the way that is not a link adds nothing. Renamed away, another put in its place, and
   * then moved back, it leaves the word as it was whenever the file it ends at is the same file, untouched — a policy
   * that was off in between is not seen. A directory's own times are not taken, since every write inside it moves them
   * and the state directory is written all the time.
   */
  configStamp() {
    const name = this.configFile();
    const links = linksOnTheWay(name);
    try {
      const s = fs.statSync(name, { bigint: true });
      return [...links, [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')].join('>');
    } catch (err) { return [...links, err?.code === 'ENOENT' ? 'none' : `unreadable:${err?.code ?? 'error'}`].join('>'); }
  }
  /** Fingerprint of the policy file, so the tower can tell when it changes underneath it. */
  configHash() {
    try {
      const bytes = readOwnFile(this.configFile(), { follow: true });
      return bytes === null ? 'default' : crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    } catch { return 'default'; }
  }

  // ── tower presence ────────────────────────────────────────────────────────────────────────────
  /**
   * The tower's record and heartbeat. Hooks take a stale heartbeat for "no tower" and stop asking,
   * so it has to stay fresh even when the volume is full: there is no room for a second copy then,
   * but the record already there can be written over. The failure is remembered either way.
   */
  writeTower(info, now = this.clock()) {
    const file = path.join(this.home, 'tower.json');
    const text = JSON.stringify({ ...info, heartbeatAt: now });
    try { writeAtomic(file, text); this.noteWrite('tower.json'); } catch (err) {
      this.noteWrite('tower.json', err);
      try { overwrite(file, text); } catch { throw err; }
    }
  }
  clearTower() { try { fs.unlinkSync(path.join(this.home, 'tower.json')); } catch { /* already gone */ } }
  /**
   * The tower's record by its heartbeat alone, else null: less than HEARTBEAT_STALE_MS old, or ahead of `now` by whatever
   * it is, and nothing asked about the process it names. The hooks of 0.6.0 and older follow every such record, so it is
   * what the tower looks for another process's record with (src/cli/tower.js towerFileWatch).
   */
  towerRecord(now = this.clock()) {
    const t = readJson(path.join(this.home, 'tower.json'));
    return t && now - t.heartbeatAt < HEARTBEAT_STALE_MS ? t : null;
  }
  /**
   * The tower's record when a tower is there, else null: its heartbeat is less than HEARTBEAT_STALE_MS old. One ahead of
   * `now` by that much or more (the PC's clock went back) would not go stale for as long as it is ahead, so it counts only
   * while the process it names runs. One ahead by less is read by its age alone, as one behind is: a hook that cannot see
   * that process (another pid namespace on the same state folder) would take a running tower for none. So a tower that died
   * is read as on, and a hook then asks rather than keeps silent, until its heartbeat is 20 s old: for up to 40 s when it
   * died with its heartbeat ahead by less than 20 s. One that died with it further ahead is read as off until it is less
   * than 20 s ahead, and as on for the 40 s after that.
   */
  towerAlive(now = this.clock()) {
    const t = this.towerRecord(now);
    return t && t.heartbeatAt - now >= HEARTBEAT_STALE_MS && !pidRuns(t.pid) ? null : t;
  }

  // ── hook telemetry (append-only) ──────────────────────────────────────────────────────────────
  eventsFile(sessionId) { this.sessionDir(sessionId); return path.join(this.home, 'events', `${sessionId}.jsonl`); }
  /**
   * What the hooks said of themselves when sessions last started: for the `files` sessions whose telemetry changed last,
   * the last SessionStart in the file's last `tailBytes` — its time and the hooks' version (`v`, null when that hook
   * reported none: older than reporting, or unreadable). Sessions with no SessionStart there are left out; newest first.
   * Telemetry is written by anything local (D16): this is for showing, never for deciding.
   * @returns {{sessionId:string, ts:number|null, v:string|null}[]}
   */
  hookStarts({ files = 20, tailBytes = 1024 * 1024 } = {}) {
    const dir = path.join(this.home, 'events');
    let names;
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl') && isSafeId(n.slice(0, -'.jsonl'.length))); } catch { return []; }
    const recent = names.flatMap((n) => { try { return [{ n, at: fs.lstatSync(path.join(dir, n)).mtimeMs }]; } catch { return []; } })
      .sort((a, b) => b.at - a.at).slice(0, files);
    const out = [];
    for (const { n } of recent) {
      let tail;
      try { tail = readOwnTail(path.join(dir, n), tailBytes); } catch { continue; }
      if (!tail) continue;
      const lines = tail.bytes.toString('utf8').split('\n');
      if (tail.cut) lines.shift();
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        let e;
        try { e = JSON.parse(lines[i]); } catch { continue; }
        if (e?.event !== 'SessionStart') continue;
        out.push({ sessionId: n.slice(0, -'.jsonl'.length), ts: Number.isFinite(e.ts) ? e.ts : null, v: typeof e.v === 'string' && e.v ? e.v.slice(0, 40) : null });
        break;
      }
    }
    return out.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
  }
  appendEvent(sessionId, event) {
    const file = this.eventsFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
    appendOwnFile(file, `${JSON.stringify({ ts: this.clock(), ...event })}\n`);
  }

  // ── small per-session files ───────────────────────────────────────────────────────────────────
  read(sessionId, name) { return readJson(path.join(this.sessionDir(sessionId), `${name}.json`)); }
  /**
   * When a session's file (`name`.json) or, with no session, a journal (`name`.jsonl) last changed, as one string; null
   * when there is none. A reader that keeps what it read compares this before reading the file again.
   */
  stamp(sessionId, name) {
    const file = sessionId === null ? path.join(this.home, `${name}.jsonl`) : path.join(this.sessionDir(sessionId), `${name}.json`);
    // Whole numbers, as configStamp takes them: a file id past 2^53 (NTFS, once a record's sequence number reaches 32) does not survive as a number.
    try { const st = fs.statSync(file, { bigint: true }); return `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.dev}:${st.ino}`; } catch { return null; }
  }
  write(sessionId, name, value) { writeAtomic(path.join(this.sessionDir(sessionId), `${name}.json`), JSON.stringify(value)); }

  /**
   * Hook-side bookkeeping: `prompts`, how many prompts so far (kept only while northStar.everyPrompts is above 0), and
   * `compactFocus`, whether the compaction under way had a focus (PreCompact writes it, the SessionStart after it reads and
   * clears it). The session can write this file (D6): all it can do is put a north star in a prompt early or late, or keep
   * one out after a compaction. A key set to undefined is dropped.
   */
  meta(sessionId) { return this.read(sessionId, 'meta') ?? {}; }
  setMeta(sessionId, patch) { const next = { ...this.meta(sessionId), ...patch }; this.write(sessionId, 'meta', next); return next; }

  /**
   * What waits for this session, as counts — the only thing a hook reads before calling the tower.
   * `pending`: items for the next hook point (`now`); `turnEnd`: items a `Stop` may hand out as the
   * next prompt. A count is a hint, never a word of the human's: the tower decides what goes (D6).
   * @returns {{pending:number, turnEnd:number}}
   */
  inbox(sessionId) {
    const flag = this.read(sessionId, 'inbox');
    const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
    return { pending: count(flag?.pending), turnEnd: count(flag?.turnEnd) };
  }
  setInbox(sessionId, { pending = 0, turnEnd = 0 } = {}) { this.write(sessionId, 'inbox', { pending, turnEnd }); }
  /** The `now` count alone, for callers that know only those. */
  inboxCount(sessionId) { return this.inbox(sessionId).pending; }
  setInboxCount(sessionId, pending) { this.setInbox(sessionId, { pending, turnEnd: this.inbox(sessionId).turnEnd }); }

  // ── journals at the top of the state directory (memos for every session, the prompt pool) ─────
  readHome(name) { return readJson(path.join(this.home, `${name}.json`)); }
  writeHome(name, value) { writeAtomic(path.join(this.home, `${name}.json`), JSON.stringify(value)); }

  /** What the human has already looked at. */
  seen(sessionId) { return this.read(sessionId, 'seen')?.ts ?? 0; }
  markSeen(sessionId, ts) { this.write(sessionId, 'seen', { ts, at: this.clock() }); }

  appendLog(name, record) {
    const file = path.join(this.home, `${name}.jsonl`);
    fs.mkdirSync(this.home, { recursive: true, mode: DIR_MODE });
    // A record starts on a line of its own. Glued to what an earlier, failed write left behind it would be lost with it.
    appendOwnFile(file, `${endsMidLine(file) ? '\n' : ''}${JSON.stringify(record)}\n`);
    // A journal is recent history for the UI, not an archive. Hooks add to it without a token, so
    // past a size only its newest half is kept: asking often must not be a way to fill the disk.
    try {
      if (fs.lstatSync(file).size <= LOG_MAX_BYTES) return;
      const lines = (readOwnFile(file) ?? Buffer.alloc(0)).toString('utf8').split('\n').filter(Boolean);
      let from = lines.length - 1;          // the record just written always stays
      for (let bytes = Buffer.byteLength(lines[from]); from > 0; from -= 1) {
        bytes += Buffer.byteLength(lines[from - 1]) + 1;
        if (bytes > LOG_MAX_BYTES / 2) break;
      }
      writeAtomic(file, lines.slice(from).map((line) => `${line}\n`).join(''));
    } catch { /* the record is written; trimming is tried again on the next one */ }
  }
  readLog(name, limit = 50) {
    let lines;
    try { lines = (readOwnFile(path.join(this.home, `${name}.jsonl`)) ?? Buffer.alloc(0)).toString('utf8').split('\n').filter(Boolean).slice(-limit); } catch { return []; }
    // One line cut off by a crash must not hide the rest of the journal.
    return lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  }

  // ── the autopilot's account folders (D112, D113) ─────────────────────────────────────────────
  /** `<home>/pilot/<account>`. @param {string} partition an account id: 8 lowercase hex digits @throws {Error} on any other name */
  pilotDir(partition) {
    if (typeof partition !== 'string' || !ACCOUNT_ID.test(partition)) throw new Error(`invalid account id: ${JSON.stringify(partition)}`);
    return path.join(this.home, 'pilot', partition);
  }
  /**
   * `<pilotDir>/<name>.json` as JSON, or null when it is not there or cannot be read.
   * @param {string} partition @param {'state'|'points'} name @throws {Error} on any other account id or name, before anything is read
   */
  readPilot(partition, name) { return readJson(path.join(this.pilotDir(partition), accountFile(name))); }
  /** Writes `<pilotDir>/<name>.json` for the owner alone (folders 0700, the file 0600). A failure is thrown: the caller notes it. */
  writePilot(partition, name, value) { writeAtomic(path.join(this.pilotDir(partition), accountFile(name)), JSON.stringify(value)); }
}
