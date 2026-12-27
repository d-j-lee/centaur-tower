// `centaur tower` and `centaur demo`: start the index, the desk, the HTTP server and the heartbeat.
// The run token stays in this process (D32): what is printed, and what the browser launcher is given, are one-time
// tickets, and every ticket printed was asked for. In the tower's terminal, `t` and then the digit it shows print a
// fresh page link or a terminal ticket.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { Index, pidAlive } from '../store/index.js';
import { State } from '../store/state.js';
import { shownMark, SKIP_MS } from '../store/unanswered.js';
import { Desk } from '../store/desk.js';
import { openPilot } from '../store/pilotdesk.js';
import { standing } from '../core/pilot/status.js';
import { createLoop } from '../pilot/loop.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { createTower } from '../server/http.js';
import { createAuth, pageLink, LAUNCHER_TICKET_MS } from '../server/auth.js';
import { startPulse, writeDemo } from '../demo/scenarios.js';
import { writeGlance, removeGlance, MAX_SESSIONS } from '../store/glance.js';
import { faceOf } from '../core/fleet.js';
import { killAll } from '../assist/run.js';
import { glanceFileOf } from './glance.js';
import { openBrowser } from './browser.js';
import { autoContinueReader } from '../store/claudeSettings.js';
// The link handler check (deepLinkHandler, I5) by name from the module, so the tower runs whether or not it is there: none
// is a handler not known (health launch.handler, D89).
import * as claudeSettings from '../store/claudeSettings.js';

export const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const HEARTBEAT_MS = 5000;
/** How often the glance is looked at: written when what it says changed, else only kept fresh (src/store/glance.js). */
const GLANCE_TICK_MS = 1000;
/** The glance is made again at least this often, though no session changed: the tower's watching does change. */
const GLANCE_REMAKE_MS = 5000;
const WILDCARDS = { '0.0.0.0': '127.0.0.1', '::': '::1' };     // "every address" → the one a local process reaches it by
const isLoopback = (address) => address === '::1' || address.startsWith('127.');
const inUrl = (address) => (address.includes(':') ? `[${address}]` : address);

/** The addresses other machines reach this one by. Link-local IPv6 is left out: a browser cannot be pointed at it. */
function outsideAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && !/^fe80:/i.test(a.address)).map((a) => a.address);
}

/** How long the digit `t` shows stays good. */
const CONFIRM_MS = 5000;
/** `t`, and the same key in Hangul mode (ㅅ). */
const MINT_KEYS = new Set(['t', 'T', '\u3145']);
/** Two different digits from 2 to 9: one for a page link, one for a terminal ticket. */
const twoDigits = () => {
  const page = crypto.randomInt(2, 10);
  let terminal = crypto.randomInt(2, 9);
  if (terminal >= page) terminal += 1;
  return { page: String(page), terminal: String(terminal) };
};
/** A time of day as the person at this terminal reads it: 14:05:09. */
const clockTime = (ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };

/** How often a tower whose keys are not being read looks whether it was brought to the foreground. */
const FOREGROUND_POLL_MS = 1000;

/**
 * Whether this process may read its terminal now. On Linux and macOS a job in the background that reads its terminal
 * is stopped (SIGTTIN), and a stopped tower answers nobody: keys are read only while this process group is the
 * terminal's foreground group. Windows has no such jobs.
 * @returns {boolean|Promise<boolean>} false when it cannot be told
 */
function inForeground() {
  if (process.platform === 'win32') return true;
  try {
    // /proc/self/stat: "pid (comm) state ppid pgrp session tty_nr tpgid …"; comm may hold spaces and parentheses.
    const stat = fs.readFileSync('/proc/self/stat', 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return Number(f[5]) > 0 && f[2] === f[5];
  } catch { /* no /proc (macOS): ask ps, without holding the event loop */ }
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'pgid=,tpgid=', '-p', String(process.pid)], { timeout: 2000 }, (err, stdout) => {
      const [pgid, tpgid] = String(stdout ?? '').trim().split(/\s+/).map(Number);
      resolve(!err && tpgid > 0 && pgid === tpgid);
    });
  });
}

/**
 * The keys of the tower's own terminal, read a line at a time (cooked mode, so Ctrl-C and Ctrl-Z stay signals and
 * Windows consoles need nothing special). One key makes nothing: a link or a ticket in the scrollback is a credential,
 * so a stray Enter, a key meant for another pane, or one key sent by another program must not print one. `t` (or `ㅅ`)
 * shows two digits, and only one of them, as the very next line within CONFIRM_MS, makes a page link or a terminal
 * ticket. Any other line cancels. Nothing typed is echoed back.
 * @param {{page:()=>void, terminal:()=>void, say:(line:string)=>void, hint:()=>void, clock:()=>number, foreground:()=>boolean|Promise<boolean>}} o
 *   foreground: whether the input may be read now
 * @returns {() => void} what lets go of the input
 */
function consoleKeys(input, { page, terminal, say, hint, clock, foreground }) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let asked = null;               // { at, page, terminal }: the digits on screen
  const onLine = (line) => {
    if (asked && clock() - asked.at > CONFIRM_MS) {
      const late = asked;
      asked = null;
      if (line === late.page || line === late.terminal) { say('  too late — nothing was made. Type t again.'); return; }
    }
    if (asked) {
      const d = asked;
      asked = null;
      if (line === d.page) page();
      else if (line === d.terminal) terminal();
      else say('  cancelled — nothing was made.');
      return;
    }
    if (MINT_KEYS.has(line)) {
      asked = { at: clock(), ...twoDigits() };
      say(`  confirm type ${asked.page} for a page link, or ${asked.terminal} for a terminal ticket, then Enter — within ${CONFIRM_MS / 1000} seconds; anything else cancels`);
      return;
    }
    hint();
  };
  const onData = (chunk) => {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let at;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, at).replace(/\r/g, '').trim();
      buffer = buffer.slice(at + 1);
      onLine(line);
    }
    if (buffer.length > 256) buffer = '';           // a line nobody ends is not a command
  };
  // Read only while in the foreground. A job reading its terminal gets to the background only by being stopped
  // (Ctrl-Z) and continued (bg), which sends SIGCONT: reading stops right then, before anything else runs, and resumes
  // if a look finds the job in front after all. A job not reading looks every second, because `fg` of a job that is
  // running sends no signal at all.
  let reading = false;
  let ended = false;
  let poll = null;
  let looks = 0;
  const start = () => { if (!reading) { reading = true; input.on('data', onData); input.resume?.(); } };
  const halt = () => { if (reading) { reading = false; asked = null; input.off('data', onData); input.pause?.(); } };
  const polling = (on) => {
    if (on && !poll) { poll = setInterval(look, FOREGROUND_POLL_MS); poll.unref?.(); }
    if (!on && poll) { clearInterval(poll); poll = null; }
  };
  function look() {
    const n = ++looks;
    Promise.resolve(foreground()).then((may) => {
      if (ended || n !== looks) return;          // a later look decides
      if (may) start(); else halt();
      polling(!may);
    }, () => {});
  }
  const continued = () => { halt(); look(); };
  const jobs = process.platform !== 'win32';
  if (jobs) process.on('SIGCONT', continued);
  look();
  return () => {
    ended = true;
    polling(false);
    if (jobs) process.off('SIGCONT', continued);
    halt();
  };
}

/**
 * Each session's face for the glance (D99), read once here from its whole overview row with the page's own rules — the
 * kit's data and rules (web/cast: cast.json, cast.js classify) and the page's faceMaker (web/js/faces.js, D46) — so that
 * `centaur statusline --face` shows the character the page shows for the same session. A glance entry could not say it:
 * it has no north star, no shape of the work and keeps no short title, and the page reads the kind from all of them. Only
 * the kind and the character go into the glance (src/core/glance.js glanceOf), never the words they were read from. Like
 * the page, it keeps a kind read before through a moment with nothing to read, while this tower runs and the session
 * stays in its fleet: the status line agrees with a page whose faces were on and drew this session's face before such a
 * moment. Any other page (loaded after it, a strip that drew no face for a blank title, faces switched off and on again),
 * a tower started after it, or this tower once the session left its fleet and came back reads the kind afresh and may
 * draw another, as two pages loaded at different times may (D99's cost).
 * The kit is loaded with import(): an install without web/cast still starts, its glance without faces.
 * @param {{web?:string, read?:(file:string)=>string}} [o] web: where the kit is (the page's own folder unless a test says
 *   otherwise); both its data and its rules come from there, the page's faceMaker from the tower's own web/js
 * @returns {Promise<((row:object) => {kind:string, character:string}|null) | null>} null without a kit that reads
 */
export async function glanceFaces({ web = WEB_DIR, read = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  try {
    const cast = JSON.parse(read(path.join(web, 'cast', 'cast.json')));
    if (!cast || typeof cast !== 'object' || typeof cast.characters !== 'object' || cast.characters === null || !Array.isArray(cast.roles)) return null;
    const kit = await import(pathToFileURL(path.join(web, 'cast', 'cast.js')).href);
    if (typeof kit.classify !== 'function' || !kit.BASIS || typeof kit.BASIS !== 'object') return null;
    const { faceMaker } = await import('../../web/js/faces.js');
    // One kind per session of the fleet, with no cap below it, and the sessions that left forgotten (keepOnly).
    const faces = faceMaker(cast, { BASIS: kit.BASIS, classify: kit.classify }, { kept: Infinity });
    const of = (row) => { const f = faces.of(row); return f ? { kind: f.kind, character: f.character } : null; };
    of.keepOnly = (ids) => faces.keepOnly(ids);
    return of;
  } catch { return null; }
}

/**
 * The glance file (src/cli/glance.js glanceFileOf) with each session's face (glanceFaces) read from its overview row: the
 * overview is made once, and only the sessions the file carries (the first MAX_SESSIONS, in the fleet's order) are read
 * a face. The faces forget the sessions that left the fleet. Without faces, the glance as it is.
 * @param {{index:object, faces?:Function|null}} o and what glanceFileOf takes
 */
export function glanceFileWithFaces({ index, faces = null, ...rest }) {
  if (!faces) return glanceFileOf({ index, ...rest });
  let rows = [];
  const made = glanceFileOf({ index: { roots: index.roots, overview: () => { const view = index.overview(); rows = view.sessions; return view; }, account: (now) => index.account(now),
    accounts: (now) => (typeof index.accounts === 'function' ? index.accounts(now) : []), stopDetailOf: (id) => index.stopDetailOf(id) }, ...rest });
  const byId = new Map(rows.map((row) => [row.id, row]));
  faces.keepOnly?.(new Set(byId.keys()));
  made.file.sessions.slice(0, MAX_SESSIONS).forEach((e) => { const row = byId.get(e.id); if (row) e.face = faceOf(faces(row)); });
  return made;
}

/**
 * The glance file (D44): made from the index and the desk when a session changed (the index says so), when hooks lost the
 * tower or found it again, or every GLANCE_REMAKE_MS, handed to writeGlance every tick — which writes it when what it says
 * changed and otherwise only keeps it fresh — and removed while the policy says glance.write: false. A failure to write is
 * said once, until it is written.
 * Each session's face is read as the glance is made (glanceFileWithFaces, D99).
 * @returns the timer
 */
function startGlance({ index, desk, state, home, log, wrote, found, faces = null, onTick = () => {} }, everyMs) {
  let prev = null;
  let made = null;
  let madeAt = -Infinity;
  let changed = true;
  let foundThen = null;           // whether hooks found the tower when it was made
  let failing = false;
  let on = false;
  index.on('change', () => { changed = true; });
  const tick = () => {
    const now = Date.now();
    try {
      let wanted = true;
      try { wanted = state.config().glance.write !== false; } catch { /* the default */ }
      if (!wanted) {
        if (on) { removeGlance(home); on = false; wrote(false); }
        made = null;
        onTick('off');
        return;
      }
      const foundNow = found(now).found;
      if (!made || changed || foundNow !== foundThen || now - madeAt >= GLANCE_REMAKE_MS || now < madeAt) {
        changed = false;
        foundThen = foundNow;
        madeAt = now;
        const next = glanceFileWithFaces({ index, faces, desk, state, now, prev, found: foundNow });
        prev = next.fleet;
        made = next.file;
      }
      on = true; wrote(true);
      const done = writeGlance(home, { ...made, at: now }, { now });
      failing = false;
      onTick(done);
    } catch (err) {
      if (!failing) log('[centaur] the glance file was not written:', err.message);
      failing = true;
      onTick('failed');
    }
  };
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return timer;
}

/** What an address in a record can be: an IP literal or a name, of the characters those have. Anything else is not said. */
const ADDRESS = /^[A-Za-z0-9.:[\]%_-]{1,255}$/;

/**
 * The heartbeat's look at tower.json before it writes it again (D92). Hooks find the tower by that file alone (D16, D17):
 * a process that writes its own record there — a fake tower, the supervised session itself — gets the hooks' requests,
 * and with answering on (D91) its answers are applied as the tower's. The whole record read is compared with the one this
 * tower last wrote, a random token of this run (`nonce`) among it: a record that differs in anything was written by
 * another process, even one that kept this tower's pid and port and moved only the host to another loopback address
 * (review-answer issue 4). What is said of it is its pid, its port and its host — the same record told once however
 * often it comes back, another record told again. Nothing is compared before this tower first wrote: a record found at
 * start is a predecessor's (a second live tower is refused before this one starts), never another process's at work.
 * A stale record, or none, is no alarm: a hook takes a stale heartbeat for no tower and asks nobody. One whose heartbeat is
 * ahead is an alarm whether or not the process it names runs: a hook of 0.6.0 or older follows it either way.
 * It only sees what is there at a beat: a process that puts this tower's record back before each beat is not seen.
 * @returns {{look:(found:object|null) => ({what:'tower_file', pid:number|null, port:number|null, host:string|null}|null),
 *   wrote:(record:object) => void}} look: tower.json as read now by its heartbeat alone (State#towerRecord), else null;
 *   wrote: the record this tower wrote, heartbeat time and all
 */
export function towerFileWatch() {
  let wrote = null;           // the text of the record this tower last wrote
  let told = null;            // the other record last told, by its pid, port, host and token
  return {
    look(found) {
      if (wrote === null || found === null || typeof found !== 'object' || Array.isArray(found)) return null;
      if (JSON.stringify(found) === wrote) return null;
      const pid = Number.isSafeInteger(found.pid) && found.pid > 0 ? found.pid : null;
      const port = Number.isInteger(found.port) && found.port > 0 && found.port <= 65535 ? found.port : null;
      const host = typeof found.host === 'string' && ADDRESS.test(found.host) ? found.host : null;
      const key = JSON.stringify([found.pid ?? null, found.port ?? null, found.host ?? null, found.nonce ?? null]);
      if (key === told) return null;
      told = key;
      return { what: 'tower_file', pid, port, host };
    },
    wrote(record) { wrote = JSON.stringify(record); },
  };
}

/**
 * The line the tower's terminal prints when it first sees a mark that names it (src/store/unanswered.js): a hook waited
 * out a request to this tower, and for a while the hooks skip asking it. Once per mark — a mark is told by its time — and
 * nothing for no mark. The mark is anything local's to write (D16): this line is how a forged one is seen too.
 * @returns {(mark:{at:number, cause:'approval'|'control'}|null) => string|null}
 */
export function unansweredWatch() {
  let told = null;
  return (mark) => {
    if (!mark || !Number.isFinite(mark.at) || mark.at === told) return null;
    told = mark.at;
    const what = mark.cause === 'approval' ? 'a hook waited out an approval request to this tower' : 'two hooks in a row waited out a stop check on this tower';
    const skip = mark.cause === 'approval' ? 'no stop checks or directives, and gated commands ask in the terminal' : 'no stop checks or directives; gated commands still come here';
    return `[centaur] ! ${what} at ${clockTime(mark.at)}; for ${SKIP_MS / 1000} s after that the hooks skip this tower: ${skip}`;
  };
}

/** Whether any kind of answering from the tower is on (D91), in the policy as read now; an unreadable one is off. */
function answeringOn(config) {
  const a = config?.answer;
  return a?.questions === true || a?.plans === true || a?.permissions === true;
}
/** The policy in force, or null where it cannot be read: a beat reads it once, for every check it makes. */
function policyOf(state) {
  try { return state.config(); } catch { return null; }
}

/**
 * Two towers on one state directory would each rewrite the other's journals and answer each
 * other's hooks, so the second one does not start. Another --home is another tower: no conflict.
 */
function refuseSecondTower(state) {
  const other = state.towerAlive();
  if (!other || other.pid === process.pid || !Number.isInteger(other.pid) || other.pid <= 0 || !pidAlive(other.pid)) return;
  throw new Error(`a tower is already running for this state directory on port ${other.port} (pid ${other.pid}) — open http://${inUrl(other.host ?? '127.0.0.1')}:${other.port}/ in the browser that already has it; for a new link, type t and Enter in the tower's terminal (if a cockpit started it, pick a session there and press o); or stop it first`);
}

/**
 * What a refused listen says: a port in use, and one the system will not give (EACCES), each with the way out. A tower of
 * this state directory whose tower.json could not be written is not there for refuseSecondTower to find: the port it holds
 * is all that tells of it, so the words name it as the case for no other port. Not to a demo, which has a state directory
 * of its own. On Windows EACCES is mostly a port in one of the ranges Hyper-V, WSL2 or Docker reserve (or one another
 * program holds for itself alone), and netsh lists those ranges; elsewhere it is a port that needs privileges. Any other
 * error is passed as it was.
 * @param {Error & {code?:string}} err @param {number} port @param {{demo?:boolean, platform?:string}} [o] demo: what was
 *   to start is a demo
 * @returns {Error}
 */
export function portRefusal(err, port, { demo = false, platform = process.platform } = {}) {
  if (err?.code === 'EADDRINUSE') return new Error(`port ${port} is in use — pick another with --port${demo ? '' : ', unless your own tower already runs there: then look at its terminal (hooks may not find it)'}`);
  if (err?.code !== 'EACCES') return err;
  return new Error(platform === 'win32'
    ? `port ${port} cannot be used here — another program holds it, or Windows reserves it (netsh interface ipv4 show excludedportrange protocol=tcp lists the reserved ranges) — pick another with --port`
    : `port ${port} cannot be used here (permission denied) — pick another with --port`);
}

/**
 * Starts a tower. Until it is listening it changes nothing a running tower relies on, and a start
 * that fails — or is stopped half-way — undoes what it began (the demo's scratch directory included).
 * @param {{port?:string|number, host?:string, allowHost?:string[], root?:string[], home?:string, auth?:boolean, open?:boolean, days?:string|number, demo?:boolean, demoAccounts?:number, quiet?:boolean,
 *          launch?:(url:string)=>void, onStop?:(stop:()=>Promise<void>)=>void, heartbeatMs?:number, log?:(...parts:any[])=>void, input?:import('node:stream').Readable|null,
 *          clock?:()=>number, foreground?:()=>boolean, glanceMs?:number, onGlance?:(what:string)=>void, raise?:(entry:object)=>void,
 *          deepLinkHandler?:(o:{env:object, platform:string, exists:Function, run:Function})=>Promise<string>, loopMs?:number, loopRemakeMs?:number}} opts
 *   allowHost: further names a request's Host may carry (a tunnel, a proxy)
 *   demoAccounts: tests only: 2 writes a second account's config folder beside the demo's; anything else, the one folder
 *   launch: what `open` hands the address to, instead of the system's browser launcher
 *   onStop: called before anything is created, with the function that undoes whatever exists by the time it is called
 *   log: where the tower's news goes (a failed scan, an internal error, an alarm); stderr by default
 *   input: where the console keys are read (default: stdin when it is a terminal); never read when `quiet`
 *   clock: the time tickets expire and the console's digit times out by (tests)
 *   foreground: whether the input may be read now (default: for stdin, whether this is the terminal's foreground job)
 *   glanceMs: how often the glance file is looked at (tests) · onGlance: told what each look did (tests)
 *   raise: where the heartbeat's tower_file alarm goes instead of the door's list (tests: a first beat's alarm too)
 *   deepLinkHandler: the link handler check health's launch.handler is asked from (I4, I5), instead of this computer's —
 *     in the demo too, which otherwise asks none (tests)
 *   loopMs · loopRemakeMs: the autopilot's watch, by hand (tests): how often it looks, and how long it keeps an overview
 *     without a change
 * @returns the running tower. `url` reads as a fresh one-time page link each time; `token` is the run token, for this
 *   process only. Neither is an enumerable field, so printing the object shows neither.
 */
export async function runTower(opts = {}) {
  const port = Number(opts.port ?? 7373);
  // "localhost" is a name, and on Windows it resolves to ::1 first: the tower would listen where no hook looks.
  const host = !opts.host || String(opts.host).toLowerCase() === 'localhost' ? '127.0.0.1' : String(opts.host);
  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  let home = path.resolve(opts.home ?? centaurHome());
  let isAlive;
  let stopPulse = () => {};
  let scratch = null;
  let state = null;
  let index = null;
  let desk = null;
  let tower = null;
  let loop = null;                // the autopilot's watch (src/pilot/loop.js), stopped with the rest
  let heartbeat = null;
  let glancing = null;
  let glanced = false;            // a glance of ours is on disk: removed when the policy says no, and on stop
  let announced = false;
  let stopped = false;
  let keys = null;
  const log = opts.log ?? ((...parts) => console.error(...parts));

  const stop = async () => {
    stopped = true;
    keys?.(); keys = null;
    // A run of the assisting session in flight ends now, as `centaur brief`'s stop ends one (D43): its child is killed,
    // what it made is removed and a "stopped" record is kept, synchronously — before the server closes, so the page
    // hears it.
    killAll();
    clearInterval(heartbeat); clearInterval(glancing); loop?.stop(); stopPulse(); index?.stop();
    if (glanced) { removeGlance(home); glanced = false; }      // no glance is left behind to be read as this tower's
    desk?.flushJournal(); desk?.own();          // what the files are still owed, as on a beat: none comes after, and they are ours until then
    if (announced) state.clearTower();          // tower.json is only ours to remove once we wrote it
    await tower?.close();
    // A start that is stopped half-way may still have a transcript open; on Windows that can hold the directory for a moment.
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  };
  // A signal does not wait for start-up to finish: whoever handles it has the way out from the first moment.
  opts.onStop?.(stop);
  const stillWanted = () => { if (stopped) throw new Error('stopped'); };

  try {
    if (opts.demo) {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-demo-'));
      roots = (opts.demoAccounts === 2 ? ['claude', 'claude-work'] : ['claude']).map((name) => path.join(scratch, name));
      home = path.join(scratch, 'home');
      isAlive = () => true;
    }
    state = new State(home);
    refuseSecondTower(state);
    state.assertUsable();
    desk = new Desk({ state });
    // A journal of a person's words that is there and could not be read shows as nothing on every screen: said here, once.
    for (const u of desk.unread()) {
      const file = path.relative(home, u.file);
      log(u.why === 'unlisted'
        ? `[centaur] ! ${file} in the state directory could not be listed: no session's directives, north star or memos from before are shown. Their files are left as they are, and before the tower writes one of them it keeps the old one beside it, as <its name>.kept-<time>`
        : u.why === 'partly'
          ? `[centaur] ! ${file} in the state directory was read only in part: it holds words the tower cannot take, and the others are shown. Before the tower writes there it keeps the old file beside it, as ${path.basename(u.file)}.kept-<time>`
          : `[centaur] ! ${file} in the state directory could not be read, or is not what the tower writes: nothing of it is shown. The file is left as it is, and before the tower writes there again it keeps the old one beside it, as ${path.basename(u.file)}.kept-<time>`);
    }
    // This run's word in tower.json (D92) is the desk's: the one the index checks a hook's Answered line against, so the
    // hook carries back what the heartbeat wrote. One word for the run — two made every genuine answer look forged. A desk
    // that has none is given one here. No secret: the file is the user's to read; only a mark of which run wrote it.
    if (typeof desk.nonce !== 'string' || !desk.nonce) desk.nonce = crypto.randomBytes(16).toString('base64url');
    if (opts.demo) stopPulse = startPulse(roots[0], writeDemo(roots, desk, state).pulse);

    // The token is never written to disk or printed: a process that can read your files or your scrollback must not
    // be able to act as you. It lives in the authority, in this process.
    // A broken decision journal's alarm is reported only while the autopilot is on (D113): turned off, the door's list
    // leaves it out; turned on again, it is there again. The policy is read only when there is such an alarm to report.
    const auth = createAuth({ ...(opts.clock ? { clock: opts.clock } : {}), shown: (a) => a.what !== 'journal_chain' || standing(policyOf(state)) });
    // The autopilot's desk and journals (D112, D113), opened once for the run: one journal per account, and what the
    // routes, health and anything else of this run get is this one set — a second writer would fork a journal's chain.
    // Opening reads the current files (and the end of the newest file moved aside) while the autopilot is on, and none
    // while it is off: then the first beat that finds it on checks them (opened.verify), or a read before it does; it
    // writes nothing, whatever the policy says. A break found after the opening — by that check, in the files moved
    // aside, checked once the tower listens, or in a journal found changed by something other than the tower while it
    // runs (a look at each beat, a page's read, a line about to be written) — is raised as its alarm, and open pages are
    // told to read the health again: at once while the autopilot is on, else at the first beat that finds it on (`late`).
    // The policy is read only when there is a break to tell.
    // Opened before the index, which is given the desk: each row says its account, and while the autopilot stands the
    // overview carries each account's skeleton. The door is made before it, for raiseBreak can be called while opening:
    // the check reads a journal again for the last records of a declaration and the directions on disk, and a file
    // something else changed in between is told to onBroken at once. The tower is read with ?.: before it is made, the
    // alarm is in the door's list, and health says the break.
    const late = [];
    const raiseBreak = (b) => {
      auth.raise({ what: 'journal_chain', ...b });
      tower?.broadcast?.('pilot', { ids: [b.partition] });
    };
    const tellLate = (config) => { if (late.length > 0 && standing(config)) for (const b of late.splice(0)) raiseBreak(b); };
    // A last journal line cut short that a check cut off — taken as a write that stopped part-way — is said in the
    // console, once, with what health says of it (the file, its bytes and their hash): no alarm, for it is no break.
    // A check runs only while the autopilot stands, so this is said only then.
    const cutSaid = (c) => log(`[centaur] the decision journal of account ${c.partition} ended in a line cut short — taken as a write that stopped part-way (a full disk, a crash) — and was cut back to its last whole line: ${c.file}, ${c.bytes} bytes cut off, sha256 ${c.sha256}. Nothing in the piece was read as a decision; the chain goes on from the line before it`);
    const opened = openPilot({ state, roots, onBroken: (b) => { if (standing(policyOf(state))) raiseBreak(b); else late.push(b); }, onCut: cutSaid });
    const pilot = { desk: opened.desk, journals: opened.journals };
    // Whether a session continues by itself after a usage limit is its Claude Code settings' to say (D87); not the demo's.
    index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), ...(isAlive ? { isAlive, procStartOf: () => null } : {}), ...(opts.demo ? {} : { autoContinue: autoContinueReader() }), pilot: pilot.desk });
    await index.scan();
    stillWanted();
    const authOn = opts.auth !== false;
    // Requests are answered only under a name the tower knows itself by (the defence against DNS
    // rebinding). On "every address" those are this machine's addresses; a name a tunnel or a proxy
    // adds has to be given.
    const wide = Object.hasOwn(WILDCARDS, host);
    const outside = wide ? outsideAddresses() : [];
    const allowHosts = [...(wide ? outside : [host]), ...(isLoopback(host) ? [] : [os.hostname()]), ...(opts.allowHost ?? [])];
    // The demo's sessions are made up: whether Claude Code's link handler is on this computer says nothing of them, and
    // the demo asks nothing of the machine it runs on. A check the caller gives comes first, demo or not (I4: a test fixes
    // what health says of the handler).
    const deepLinkHandler = typeof opts.deepLinkHandler === 'function' ? opts.deepLinkHandler
      : !opts.demo && typeof claudeSettings.deepLinkHandler === 'function' ? claudeSettings.deepLinkHandler : null;
    // The autopilot's watch: at the index's beat it finds the decision points and counts them, account by account, with
    // nothing of what they were about. Made always, for the policy changes while the tower runs; while the autopilot is
    // off a beat is one look at the policy as the index holds it — a stat, the file read again only when it changed —
    // and nothing more. Made here and handed over with the desk and journals: no route imports src/pilot. It hears the
    // index from now on and looks once the index runs; stop() stops it, a start stopped half-way included. A look that
    // fails is said in this tower's log, once until it looks well again.
    loop = createLoop({ index, desk, pilot: pilot.desk, policy: () => index.wakePolicy(), log, ...(opts.loopMs ? { everyMs: opts.loopMs } : {}), ...(opts.loopRemakeMs !== undefined ? { remakeMs: opts.loopRemakeMs } : {}) });
    pilot.loop = loop;
    // Whether hooks find this tower. They look in tower.json alone, so it is found while the last heartbeat was written, or
    // while the last one that was is there still, this run's and fresh. The demo has no hooks to be found by. The health
    // says it at each read, and the beat below tells the terminal and the open pages when it turns.
    let written = null;               // the last record written, as the file holds it
    let unwritten = null;             // why the last heartbeat was not written, or null
    const found = (now = Date.now()) => {
      const ok = opts.demo || unwritten === null || (written !== null && JSON.stringify(state.towerRecord(now)) === written);
      return { found: ok, foundError: ok ? null : unwritten };
    };
    tower = createTower({ index, state, desk, webDir: WEB_DIR, auth, noAuth: !authOn, allowHosts, log, deepLinkHandler, pilot, found, demo: !!opts.demo });
    // What the autopilot has to tell of this run — two config folders whose account ids met (neither is an account), a
    // root that is no folder, an account's state.json not read or whose unknown fields were dropped, a journal
    // whose chain broke — is told only while the autopilot is on: off, health says off and nothing says otherwise. Told
    // once: now, the door listening (its alarm reaches the console too), or at the first beat that finds the policy
    // turned on. The beat hands over the policy it read anyway, so telling adds no read; and
    // with nothing to tell, as for nearly everyone, it is told already.
    let untold = opened.desk.collisions().length > 0 || opened.desk.dropped().length > 0 || opened.desk.diskProblems().length > 0 || opened.broken.length > 0;
    const tellPilot = (config) => {
      if (!untold || !standing(config)) return;
      untold = false;
      for (const [a, b] of opened.desk.collisions()) log(`[centaur] ! two config folders share an account id: ${a} and ${b} — neither is an autopilot account (rename one of the folders)`);
      for (const root of opened.desk.dropped()) log(`[centaur] ! ${root} cannot be an autopilot account: the tower cannot read its path as one folder`);
      for (const u of opened.desk.diskProblems()) {
        log(u.why === 'partly'
          ? `[centaur] ! pilot/${u.partition}/state.json holds a direction the tower could not take whole: the rest is shown. The tower writes a new one and keeps that file beside it, as state.json.kept-<time>`
          : u.why !== 'extra'
          ? `[centaur] ! pilot/${u.partition}/state.json ${u.why === 'too_big' ? `is larger than ${u.bytes / 1024} KiB` : 'could not be read, or is no JSON object'}: nothing of it was taken — that account shows no declaration and no direction from disk. The tower writes a new one and keeps that file beside it, as state.json.kept-<time>`
          : `[centaur] ! pilot/${u.partition}/state.json held ${u.keys} field(s) this version does not know, ${u.bytes} bytes of them — more than it carries over: they were dropped and are not written back`);
      }
      for (const b of opened.broken) auth.raise({ what: 'journal_chain', ...b });
    };
    if (untold) tellPilot(policyOf(state));
    await tower.ready;
    stillWanted();

    await new Promise((resolve, reject) => {
      tower.server.once('error', (err) => reject(portRefusal(err, port, { demo: opts.demo })));
      tower.server.listen(port, host, resolve);
    });
    stillWanted();
    const bound = tower.server.address();
    const actual = bound.port;
    const reach = WILDCARDS[bound.address] ?? bound.address;      // where hooks, and a browser on this machine, find it
    tower.allowHost(reach);                                       // hooks address it by this, whatever name --host gave
    const at = (address) => `http://${inUrl(address)}:${actual}`;
    const destination = opts.touch ? { next: '/touch' } : {};
    const bare = address => at(address) + (opts.touch ? '/#/touch' : '/');
    /** A link that opens the page once: a fresh ticket each time (none with --no-auth). */
    const link = (address, { ttlMs, by = 'tower' } = {}) => (authOn ? pageLink(at(address), auth.mintTicket('page', { by, ...(ttlMs ? { ttlMs } : {}) }).ticket, destination) : bare(address));
    const base = at(reach);
    const until = (expiresAt) => `one use · until ${clockTime(expiresAt)}`;
    /**
     * Prints a page link someone asked for: one ticket, at this machine's address and at the others it listens on,
     * so whichever is opened spends it for all of them.
     */
    const printLink = (by, { also = true } = {}) => {
      const { ticket, expiresAt } = auth.mintTicket('page', { by });
      console.log(`  open    ${pageLink(base, ticket, destination)}   ${until(expiresAt)}`);
      if (also) for (const address of outside.slice(0, 4)) console.log(`  also    ${pageLink(at(address), ticket, destination)}`);
    };

    // Listening: from here on this is the tower for this state directory, and the journals are its to write.
    desk.takeOwnership();
    pilot.desk.takeOwnership();
    // The files moved aside are checked now that the tower listens — one at a time, a turn of the event loop between them,
    // so the start never waits on them — and only while the autopilot is on: off, at the first beat that finds it on.
    let movedChecked = false;
    const checkMoved = (config) => {
      if (movedChecked || !standing(config)) return;
      movedChecked = true;
      opened.checkMoved().then(
        (ids) => { try { if (ids.length > 0) tower?.broadcast?.('pilot', { ids }); } catch { /* the pages read the health at their next tick */ } },
        (err) => log('[centaur] the files moved aside of a decision journal were not checked:', err?.message ?? err),
      );
    };
    checkMoved(policyOf(state));
    index.on('error', (err) => log('[centaur] scan failed:', err.message));
    index.start();
    loop.start();
    // The address goes into the record because hooks have nothing else to find the tower by. While answering from the
    // tower is on (D91), the record carries the run's word, and before each write the record there is looked at (D92):
    // one another process wrote is raised as an alarm, through the door's list as its other alarms are (opts.raise in
    // tests, to hear a first beat too), and written over. With every kind of it off, the record is written as it was
    // before answering, and nothing is looked at (W3: off is as it was). The policy is read at each beat, as the hooks
    // read it at each call: turned on, the next beat writes the word.
    const watch = towerFileWatch();
    const sawMark = unansweredWatch();
    const raise = typeof opts.raise === 'function' ? opts.raise : (entry) => auth.raise?.(entry);
    // Whether the autopilot stood at the last beat: a beat that finds it turned on or off tells open pages to read the
    // health again, so a page sees it turn without waiting for its own next read. Null until the first beat.
    let stood = null;
    let foundBefore = true;
    const beat = () => {
      const now = Date.now();
      // Before tower.json, whose failure matters most and is so the last one noted: the one the health names.
      desk.flushJournal();      // what the approvals journal could not take earlier is tried again
      desk.own(1);              // and one of the sessions' files the start could not write
      const policy = policyOf(state);
      const answering = answeringOn(policy);
      if (answering) {
        try {
          const found = watch.look(state.towerRecord(now));
          if (found) raise({ ...found, at: now });
        } catch { /* the look is the alarm's; the beat is the hooks' and goes on */ }
      }
      const record = { pid: process.pid, port: actual, host: reach, watchingAt: desk.watchingAt, demo: !!opts.demo, ...(answering ? { nonce: desk.nonce } : {}) };
      try {
        state.writeTower(record, now);
        unwritten = null;
        written = JSON.stringify({ ...record, heartbeatAt: now });
        watch.wrote({ ...record, heartbeatAt: now });
      } catch (err) { unwritten = `tower.json: ${err?.message ?? err}`; }
      // Said when it turns: to open pages, which read the health again, and where the person who started the tower looks.
      // A quiet tower's starter says it itself (the cockpit, from the health).
      const at = found(now);
      const turned = at.found !== foundBefore;
      foundBefore = at.found;
      if (turned) try { tower.broadcast('found', { found: at.found }); } catch { /* the pages read the health at their next tick */ }
      if (turned && !opts.quiet) {
        log(at.found ? '[centaur] hooks find this tower again: tower.json is written'
          : `[centaur] ! hooks cannot find this tower (${at.foundError}): until tower.json is written the approval gate asks nothing, and no stop and no directive reaches a session — only Claude Code's own permission prompts remain. Check the disk space and ${path.join(home, 'tower.json')}`);
      }
      // A hook waited out a request to this tower (src/store/unanswered.js): said once, where the person who started it looks.
      try { const line = sawMark(shownMark(state, { pid: process.pid, port: actual }, now)); if (line) log(line); } catch { /* the mark is shown, never relied on */ }
      try { tellPilot(policy); } catch { /* told at a later beat; the beat is the hooks' and goes on */ }
      // While the autopilot is on, each journal is checked once — at the first beat that finds it on, where the policy
      // was off at the start — and then looks whether its file is as it left it: a look, no read (PilotJournal#look).
      try { if (standing(policy)) { opened.verify(policy); for (const journal of opened.journals.values()) journal.look(); } } catch { /* looked at again next beat */ }
      try { tellLate(policy); checkMoved(policy); } catch { /* at a later beat */ }
      try {
        const stands = standing(policy);
        if (stood !== null && stands !== stood) tower.broadcast('pilot', { ids: opened.desk.partitions().map((p) => p.id) });
        stood = stands;
      } catch { /* told at a later beat; the beat is the hooks' and goes on */ }
    };
    announced = true;
    beat();
    heartbeat = setInterval(beat, opts.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref?.();
    const faces = await glanceFaces();
    stillWanted();
    glancing = startGlance({ index, desk, state, home, log, faces, found, wrote: (on) => { glanced = on; }, onTick: opts.onGlance }, opts.glanceMs ?? GLANCE_TICK_MS);

    const input = opts.quiet ? null : opts.input !== undefined ? opts.input : process.stdin.isTTY ? process.stdin : null;
    const keysLine = '  keys    t, then the digit it shows (each with Enter): a page link or a terminal ticket · Ctrl-C: stop';
    if (!opts.quiet) {
      const h = index.health();
      console.log(`\n  Centaur Tower${opts.demo ? ' (demo data)' : ''}\n`);
      // Every ticket printed is one somebody asked for. With --open the browser launcher holds the only one; the
      // other addresses are printed bare, and a link for one of them is asked for (t) when it is wanted.
      if (authOn && !opts.open) printLink('tower', { also: false });
      else console.log(`  open    ${bare(reach)}${authOn ? '   (the browser was handed a link that opens it once, within 30 seconds)' : ''}`);
      for (const address of outside.slice(0, 4)) console.log(`  also    ${bare(address)}`);
      for (const r of h.roots) console.log(`  read    ${r.root}${r.exists ? '' : '  (no projects directory yet)'}`);
      console.log(`  state   ${home}`);
      console.log(`  found   ${h.sessions} recent session(s), ${h.archived} archived`);
      // What a restart left waiting, this one or one before it, goes nowhere until a person puts it back (D6).
      const out = index.takenOut();
      const parts = [out.directives && `${out.directives} directive(s) to put back`, out.northStars && `${out.northStars} north star(s) to confirm`].filter(Boolean);
      if (parts.length) console.log(`  waiting ${parts.join(' and ')}, since a restart; see the page`);
      if (authOn) {
        console.log('\n  A link opens the page once, until the time printed after it; a link opened a second time raises an alarm here.');
        console.log('  The tower never prints its access token and never writes it to disk; your browser keeps it for this address.');
        if (input) console.log(keysLine);
        else if (opts.open) console.log('  If no browser opened, start the tower again without --open, in a terminal, for a link.');
      }
      // The policy in force is not the one in the file: say so where the person starting the tower looks.
      const problems = state.configProblems();
      if (problems.length) console.log(`\n${problems.map((problem) => `  ! policy: ${problem}`).join('\n')}`);
      if (!isLoopback(reach) || wide) console.log(`\n  ! listening beyond loopback — anyone who can reach port ${actual} and has the link can read your transcripts and steer your sessions.`);
      if (!authOn) console.log('\n  ! authentication is off (--no-auth): anyone who can reach the port can read your transcripts and steer your sessions.');
      console.log('');
    }
    // The launcher's arguments are in the process table for anyone to read: it gets a ticket that works once, for
    // half a minute. Whoever uses it first gets in, and the other one's claim raises the alarm.
    if (opts.open) (opts.launch ?? openBrowser)(link(reach, { ttlMs: LAUNCHER_TICKET_MS, by: 'launcher' }));
    if (input && authOn) {
      const mint = (make) => { try { make(); } catch (err) { console.log(`  ! ${err.message}`); } };
      keys = consoleKeys(input, {
        page: () => mint(() => printLink('tower console')),
        terminal: () => mint(() => {
          const { ticket, expiresAt } = auth.mintTicket('terminal', { by: 'tower console' });
          console.log(`  ticket  ${ticket}   ${until(expiresAt)} · a terminal claims it with POST /api/claim`);
        }),
        say: (line) => console.log(line),
        hint: () => console.log(keysLine),
        clock: opts.clock ?? Date.now,
        foreground: opts.foreground ?? (input === process.stdin ? inForeground : () => true),
      });
    }
    const app = { base, port: actual, host: reach, nonce: desk.nonce, auth, index, state, desk, pilot, tower, stop };
    Object.defineProperty(app, 'url', { get: () => link(reach), enumerable: false });
    Object.defineProperty(app, 'token', { get: () => auth.token, enumerable: false });
    return app;
  } catch (err) {
    const halted = stopped;
    await stop().catch(() => {});
    throw halted ? new Error('the tower was stopped while it was starting') : err;
  }
}
