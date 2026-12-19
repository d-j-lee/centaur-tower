// The wake waiter (D93; off by default, D94): the second command hook on Stop, run with `asyncRewake` so that Claude
// Code leaves it in the background and wakes the resting session when it exits with 2, handing its stderr to Claude as
// a system reminder (hooks.md, docs, not measured). It arms with the running tower, then long-polls it for what the
// human sends this rest.
//
// It ends with 2 one way only: the tower it armed with handed it directives to wake the session with, under the key it
// gave at arming. Then it writes their text (wakeText) to stderr and a short line to stdout. Every other way ends with 0
// and says nothing — waking off, no tower, a subagent's Stop, the tower closing the wait (a newer turn, the window, the
// human took it back, another waiter), a tower record that changed, an arm that got no answer, an answer without that
// key or one it does not understand, its own deadline, its session's process gone, any exception. An exception is
// written to hook-errors.log, as the hook's are (CLAUDE.md rule 4).
//
// What binds a wake to the tower is the arm exchange (D93). The arm answer carries a random key of 128 bits or more,
// which the tower keeps in memory only. The waiter keeps it in memory only too: it never sends it back, and never writes
// it to disk, telemetry or stderr. It takes a keep-waiting or wake answer only when that answer carries the same key, and
// any other ends the wait with 0 (a close wakes nothing, so it needs none). A process that takes the tower's port after
// the arm was answered was never part of that exchange and cannot know the key, however it got there: the tower died
// and it took the port while the tower is still a zombie (kill(pid, 0) succeeds on one), under a reused pid, or across
// pid namespaces. So a tower started later, or another process writing tower.json, cannot wake the resting sessions
// whose waiters an earlier tower armed (wake review).
//
// The pin is kept as well, as a cheaper first check: the tower it arms with is the one tower.json names when it starts,
// its pid, port and host are pinned, a record that changes or is removed (its stop removes it) ends the wait instead of
// being followed, and the pinned pid must still be alive before the arm and every poll.
//
// A waiter arms once, and sends that arm once (D93). An arm that gets no answer — no connection, a reset, a 5xx, its
// own time limit, an answer that is not JSON — ends the wait with 0 instead of being sent again: a second arm would go
// to whatever holds the port by then, and the key it gave back would be its own. A 404 means that tower does not know
// this waiter (it restarted, or has no such route) and ends it too. The next Stop starts a new waiter. Only after a
// keyed arm does it wait out a tower that does not answer (the backoff below), and only while that tower's process
// still runs; every answer it takes then carries the key. What the key cannot cover is the one arm reaching another
// process: one that holds the record and the port when the waiter starts, or takes the port between the read and the
// arm. The waiter arms with it, and it is a fake tower to the waiter from the start, as it is to the hook (D17's
// remaining risk).
//
// It reaches the tower as the hook does (src/hooks/hook.js towerOrigin, call). Its telemetry is a phase, a reason word
// and directive ids, never the message or the directives' words (rule 7). hooks.json runs it as the second hook on Stop
// (`hook Wait --hard <timeout>`, asyncRewake), and bin/centaur.js sends that line here, never to the Stop hook's handler
// (C1); the tower's side is src/server/routes/wake.js and the desk's waking (src/store/desk.js).
//
// It runs behind every Stop of every session, and waking is off by default (D94), so it is lean until it knows it will
// wait (D_NEW_waiter): it loads up front only the state directory's reader, and the modules a wait needs (the hook's
// call, the release guard's question test, the wake's words) by quoted relative import() once waking is on and a tower is
// recorded. Off or with no tower it has loaded nothing else, asked nothing and said nothing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { State, isSafeId, appendOwnFile } from '../store/state.js';
import { centaurHome } from '../store/paths.js';

/** The hook's timeout in hooks.json, and --hard's default: the longest window (720 min) and room to end before it. */
export const WAKE_HARD_SEC = 43_500;
/** How long one poll asks the tower to wait (the tower cuts it at 30 s). */
export const POLL_MS = 25_000;
/** The least time between two polls, when the tower answers one at once. */
export const MIN_GAP_MS = 500;
/** The gaps between tries while the tower it armed with does not answer, each varied by ±20%. */
export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
/** How long it keeps trying that tower before letting go. */
export const RECONNECT_GRACE_MS = 300_000;
const HTTP_SLACK_MS = 4_000;     // a request's limit beyond the wait it asks for
const ARM_MS = 4_000;
const DONE_MS = 1_500;
const SAFETY_EXIT_MS = 2_000;    // the exit after a wake, should a write's callback never come
const MAX_HARD_SEC = 86_400;
const MAX_BACKGROUND = 1_000;
const WORD = /^[a-z_]{1,40}$/;

/**
 * The key the Stop hook and the waiter both send for the turn's end, so the tower can tell whether the Stop a waiter came
 * from is the one a directive continued (C17): SHA-256 of the last assistant message, its first 16 hex digits — a hash,
 * never the words (rule 7). Null without a message.
 * @param {unknown} message @returns {string|null}
 */
export function endKeyOf(message) {
  return typeof message === 'string' ? crypto.createHash('sha256').update(message, 'utf8').digest('hex').slice(0, 16) : null;
}

/** The --hard seconds (the hook's timeout as hooks.json gives it), when they are a whole number in range. */
function hardSecOf(argv) {
  const at = argv.indexOf('--hard');
  const raw = at >= 0 ? argv[at + 1] : undefined;
  const n = typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number(raw) : NaN;
  return n >= 1 && n <= MAX_HARD_SEC ? n : WAKE_HARD_SEC;
}

/** stdin's one JSON object, or null for anything else (nothing, not JSON, not an object). */
function inputOf(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

const sameTower = (a, b) => !!a && !!b && a.pid === b.pid && a.port === b.port && (a.host ?? null) === (b.host ?? null);
const word = (w) => (typeof w === 'string' && WORD.test(w) ? w : null);

// The arm answer's key (D93): 128 random bits or more, as 22 or more base64url characters or 32 or more hex digits.
// Text made of hex digits alone is read as hex, so 22 to 31 of them (88 to 124 bits) are too few.
const KEY_FORM = /^[A-Za-z0-9_-]{22,128}$/;
const HEX_ONLY = /^[0-9A-Fa-f]+$/;
/** The key the arm answer gives, or null when there is none of that form. */
const keyOf = (v) => (typeof v === 'string' && KEY_FORM.test(v) && (v.length >= 32 || !HEX_ONLY.test(v)) ? v : null);
/** An answer's key is the one it armed with, compared in constant time. */
function sameKey(v, key) {
  if (typeof v !== 'string') return false;
  const a = Buffer.from(v, 'utf8');
  const b = Buffer.from(key, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A process with this id is running: kill(pid, 0), where EPERM is a process of another user. Only a positive whole id — 0 and below name process groups. */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** The parent is still the process that started this waiter. POSIX: a reparented waiter's ppid changes; anywhere: kill(pid, 0). */
function parentAlive(ppid0) {
  if (process.platform !== 'win32' && process.ppid !== ppid0) return false;
  try { process.kill(ppid0, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/**
 * The waiter's input and output as a process has them. Tests hand runWaiter their own.
 * @returns {object}
 */
export function processIo() {
  let state = null;
  const home = () => { state ??= new State(centaurHome()); return state; };
  return {
    readStdin: async () => { const chunks = []; for await (const c of process.stdin) chunks.push(c); return Buffer.concat(chunks).toString('utf8'); },
    config: () => home().config(),
    tower: () => home().towerAlive(),
    // Whether anything is at tower.json, fresh or stale: nothing there means the tower stopped (State#clearTower).
    towerRecorded: () => fs.lstatSync(path.join(home().home, 'tower.json'), { throwIfNoEntry: false }) !== undefined,
    pidAlive,
    // The hook's own request (src/hooks/hook.js), loaded only when the waiter first asks the tower anything.
    call: async (...args) => (await import('./hook.js')).call(...args),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    random: Math.random,
    randomHex: (bytes) => crypto.randomBytes(bytes).toString('hex'),
    ppid: process.ppid,
    pid: process.pid,
    parentAlive,
    appendEvent: (sessionId, event) => home().appendEvent(sessionId, event),
    logError: (text) => {
      const dir = centaurHome();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      // A regular file only: anything planted at that name is refused, never waited on.
      appendOwnFile(path.join(dir, 'hook-errors.log'), text);
    },
    stderr: process.stderr,
    stdout: process.stdout,
    exit: (code) => process.exit(code),
    // A signal or an error nobody caught ends the waiter quietly with 0: never a wake, never a failed hook.
    guard: (end) => {
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) { try { process.on(sig, () => end(0)); } catch { /* not on this platform */ } }
      process.on('uncaughtException', (err) => end(0, err));
      process.on('unhandledRejection', (err) => end(0, err));
    },
  };
}

/**
 * Runs the waiter to its end: 0, or 2 after a wake's text is written. Always ends through `io.exit`, once — an event
 * loop left empty under a pending top-level await would end node with 13, which can read as a failed hook.
 * @param {string[]} argv what follows `hook Wait` (`--hard <seconds>`)
 * @param {object} [io] processIo()'s shape
 * @returns {Promise<0|2>} the code it exited with
 */
export function runWaiter(argv = [], io = processIo()) {
  return new Promise((resolve) => {
    let ended = false;
    let safety = null;
    const end = (code, err) => {
      if (ended) return;
      if (err) report(io, err);
      ended = true;
      if (safety) clearTimeout(safety);
      try { io.exit(code); } catch { /* the exit is the last thing it does */ }
      resolve(code);
    };
    try { io.guard?.(end); } catch { /* the wait goes on unguarded */ }
    wait(argv, io).then((outcome) => {
      if (ended) return;
      if (!outcome?.text) { end(0); return; }
      // Each write is finished before the next and before the exit: a pipe write may be asynchronous, and an exit
      // straight after it can cut it off. stdout is never left empty when it wakes (hooks.md: an empty stdout with
      // "No such file" or "can't open" on stderr reads as a missing script, and 2 as a non-blocking error).
      safety = setTimeout(() => end(2), SAFETY_EXIT_MS);
      safety.unref?.();
      try {
        io.stderr.write(outcome.text, () => {
          try { io.stdout.write(`centaur-wake ${outcome.n}\n`, () => end(2)); } catch { end(2); }
        });
      } catch (err) { end(0, err); }
    }, (err) => end(0, err));
  });
}

/** One line in hook-errors.log, as the hook writes it, under the event name "Wait". Nothing else may fail from here. */
function report(io, err) {
  try { io.logError(`${new Date(io.now()).toISOString()} Wait ${err?.stack ?? err?.message ?? String(err)}\n`); } catch { /* nowhere to report to */ }
}

/**
 * The wait itself: what to write when it wakes ({text, n}), or null to end with 0. An exception is caught here: it is
 * reported, the tower it armed with is told (best effort), and the waiter ends with 0.
 */
async function wait(argv, io) {
  let tower = null;
  let waiter = null;
  let registered = false;
  let key = null;                  // the arm answer's key: in this variable only, never sent or written (D93)
  try {
    const input = inputOf(await io.readStdin());
    const sessionId = input?.session_id;
    if (!isSafeId(sessionId) || input.agent_id) return null;     // the main session only, as directives go
    if (io.config()?.wake?.enabled !== true) return null;         // off (D94): nothing is asked, nothing is read
    tower = io.tower();
    if (!tower) return null;                                      // nobody to wake it (D18)
    // Only now what a wait needs (D_NEW_waiter): a module that does not load is an exception like any other here.
    const [{ endsOnQuestion }, { wakeItems, wakeMargin, wakeText }, { towerOrigin }] = await Promise.all([import('../core/release.js'), import('../core/wake.js'), import('./hook.js')]);
    if (!towerOrigin(tower)) return null;                         // a record with no usable port
    const note = (event) => { try { io.appendEvent(sessionId, { event: 'Wait', ...event }); } catch { /* observed nothing */ } };
    const hardSec = hardSecOf(argv);
    const hardMs = hardSec * 1000;
    const start = io.now();
    const deadline = start + hardMs - wakeMargin(hardMs);
    const ppid0 = io.ppid;
    waiter = io.randomHex(16);
    const message = input.last_assistant_message;
    const arm = {
      sessionId,
      waiter,
      endsOnQuestion: typeof message === 'string' ? endsOnQuestion(message) : null,
      endKey: endKeyOf(message),
      background: Array.isArray(input.background_tasks) ? Math.min(input.background_tasks.length, MAX_BACKGROUND) : 0,
      stopActive: input.stop_hook_active === true,
      ppid: Number.isInteger(ppid0) && ppid0 > 0 ? ppid0 : null,
      pid: Number.isInteger(io.pid) && io.pid > 0 ? io.pid : null,
      hardSec,
    };
    const done = async (outcome) => {
      note({ phase: 'closed', why: outcome });
      try { await io.call(tower, 'POST', `/hook/wake/${waiter}/done`, { outcome }, DONE_MS); } catch { /* it ends either way */ }
    };
    const closed = (why) => { note({ phase: 'closed', why: word(why) }); return null; };
    let until = null;
    let lostSince = null;
    let attempt = 0;
    // After a keyed arm only: the tower it armed with does not answer, or its record is stale. Wait for it while its
    // process runs, for a while; whatever answers then still needs the key.
    const lost = async () => {
      if (!io.pidAlive(tower.pid)) return false;
      const now = io.now();
      lostSince ??= now;
      if (now - lostSince > RECONNECT_GRACE_MS) return false;
      const base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      attempt += 1;
      await io.sleep(Math.round(base * (0.8 + 0.4 * io.random())));
      return true;
    };
    for (;;) {
      const now = io.now();
      const endAt = until === null ? deadline : Math.min(deadline, until);
      if (now >= endAt) { await done('deadline'); return null; }
      if (!io.parentAlive(ppid0)) { await done('parent_gone'); return null; }
      if (!io.pidAlive(tower.pid)) return closed('tower_gone');            // its port may be anyone's now
      const seen = io.tower();
      if (seen && !sameTower(seen, tower)) return closed('tower_changed');   // asks the new one nothing
      if (!seen && !io.towerRecorded()) return closed('tower_gone');        // it stopped: what is written there later is not it
      if (!seen) { if (registered && await lost()) continue; return closed('tower_gone'); }   // the arm is never put off
      let answer;
      let asked;
      let pollEnd = endAt;
      try {
        if (!registered) {
          const armed = await io.call(tower, 'POST', '/hook/wake', arm, ARM_MS);
          if (!armed || typeof armed !== 'object') return closed('bad_answer');
          if (armed.exit !== undefined) return closed(armed.exit);
          key = keyOf(armed.key);
          if (key === null) return closed('bad_answer');        // without a key no later answer can be told for its own
          registered = true;
          until = Number.isFinite(armed.until) ? armed.until : null;
          pollEnd = until === null ? deadline : Math.min(deadline, until);
          note({ phase: 'armed' });
          attempt = 0; lostSince = null;
        }
        asked = io.now();
        if (asked >= pollEnd) continue;                         // the window closed while it armed: said at the top
        const ms = Math.min(POLL_MS, pollEnd - asked);
        answer = await io.call(tower, 'GET', `/hook/wake/${waiter}?wait=${ms}`, null, ms + HTTP_SLACK_MS);
      } catch (err) {
        // The tower said no: 404 is a tower that does not know this waiter, and it is never armed again. A 4xx is a
        // refusal too. An arm with no answer, or a 5xx, is never sent again: whoever holds the port by a second one would
        // answer it with a key of its own (D93). A poll with none, after a keyed arm, may be a tower that comes back.
        if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) return closed(err.status === 404 ? 'unknown_waiter' : 'refused');
        if (!registered) return closed('no_answer');
        if (await lost()) continue;
        return closed('tower_gone');
      }
      if (answer && typeof answer === 'object' && answer.exit !== undefined) return closed(answer.exit);   // wakes nothing: no key needed
      // Not the tower it armed with, whoever holds that port now: it wakes nothing and is not waited on (D93).
      if (!answer || typeof answer !== 'object' || !sameKey(answer.key, key)) return closed('bad_answer');
      attempt = 0; lostSince = null;
      if (Object.hasOwn(answer, 'wake') && answer.wake === null) {
        const took = io.now() - asked;
        const gap = Math.min(MIN_GAP_MS, pollEnd - io.now());
        if (took < MIN_GAP_MS && gap > 0) await io.sleep(gap);
        continue;
      }
      const wake = answer.wake && typeof answer.wake === 'object' ? answer.wake : null;
      const items = wake ? wakeItems(wake.items) : [];
      const text = wakeText(items, wake?.ack === 'question' || wake?.ack === 'unknown' ? wake.ack : null);
      if (!text) return closed('bad_answer');
      note({ phase: 'woke', ids: items.map((d) => d.id) });
      return { text, n: items.length };
    }
  } catch (err) {
    report(io, err);
    if (registered && tower && waiter) { try { await io.call(tower, 'POST', `/hook/wake/${waiter}/done`, { outcome: 'error' }, DONE_MS); } catch { /* it ends either way */ } }
    return null;
  }
}
