// `centaur cockpit`: the operator's terminal (D49). The refined stream of the fleet above a footer of two to four rows:
// the focused session at phase depth and the others at turn depth (D36), the first waiting approval, the fleet and who
// watches, the focused session's live line — or the editor, a confirm line, the lock line, a hint. Approvals are decided
// in the approval window (`v`); directives, next prompts, memos and north stars — and, while the autopilot is on, the
// directions its Tab moves to from the north star — are written in the footer's editor and sent after a confirm code;
// everything else is one overlay away.
//
// How it stands to the tower (D31, D32, D49): with no tower alive for the state directory it hosts one in this process
// and acts over loopback with a console credential, so the door attributes every act to "관제 터미널"; with a tower alive it
// asks for a terminal ticket (echo off; Enter alone reads only) and attaches; without either it reads, as `centaur watch`
// does, and acts on nothing. What to tell is decided in src/core/feed.js and worded by src/cli/lines.js; what a key does is
// decided by src/core/keymap.js; the footer is src/cli/cockpit/footer.js; the screen is src/cli/tty/screen.js. Every text
// from a transcript or a workspace reaches the terminal through the screen's paint(), which makes it safe (D26).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Index } from '../../store/index.js';
import { State, ASSIST_TIMEOUT_MAX_SEC } from '../../store/state.js';
import { runLastsMs } from '../../assist/run.js';
import { Desk, WATCHING_MS } from '../../store/desk.js';
import { centaurHome, claudeRoot } from '../../store/paths.js';
import { readGlance } from '../../store/glance.js';
import { isWithin } from '../../core/text.js';
import { newMemory, observe, recap, liveOf, liveCountsKey } from '../../core/feed.js';
import { fleetOf, awayDigest, chime } from '../../core/fleet.js';
import { glanceEntries } from '../../core/glance.js';
import { newKeys, step, ask, pending, QUIET_ACT_MS } from '../../core/keymap.js';
import { writeDemo, startPulse } from '../../demo/scenarios.js';
import { t, tOr, setLang } from '../../../web/js/i18n.js';
import { dur, hhmm, sinceWords, accountLines, accountLabel, SAME_LIFT_MS, hookErrorsWords, unfoundWords, STATE_STYLE, STATE_GLYPH, TAG_STYLES } from '../../../web/js/words.js';
import { fleetSince } from '../../core/flow.js';
import { wrapGroups } from '../groups.js';
import { shellOf, resumeLine } from '../../../web/js/shellquote.js';
import { linesOf, viewOf, clockMovesAgents, awayRows } from '../lines.js';
import { UsageError } from '../args.js';
import { runTower } from '../tower.js';
import { createScreen } from '../tty/screen.js';
import { wrap } from '../brief.js';
import { startInput } from '../tty/input.js';
import { createEditor } from '../tty/editor.js';
import { paint, fit, cells } from '../term.js';
import { hostPort, attachPort, readOnlyPort, foundIn, PortError } from './port.js';
import { findTower, parseTicket, claimTicket, readTicket } from './attach.js';
import { footerRows, lineOf, fleetNamed, FOOTER_HINT_ROWS } from './footer.js';
import { fitHints } from './hints.js';
import { EDITORS, EDITOR_OF, nextWhen, promptOf, deliverOf, editorWhen, whatOf, remember, refusalOf, pasteRefusal, stopRefusal, editorWakes, openRefusal, reopenOf, KNOWN_MAX,
  nextScope, scopeWord, directionTarget, withDirection, overlayEditor, staleWords, waitingWords, ledWords, rowBHolds, rowBDrew } from './commands.js';
import { openBrowser } from '../browser.js';
import { readingOf, megabytes } from '../scope.js';
import { overlayFor } from './overlays/index.js';
import { fitRow } from './overlays/frame.js';
import { createApprovalWindow } from './overlays/approval.js';
import { autoContinueReader } from '../../store/claudeSettings.js';

const TICK_MS = 1000;
/** A session that is neither live nor this recent is not followed by default. */
const RECENT_MS = 12 * 3_600_000;
/** At most this many sessions are followed: the most recent ones (the focused one always). */
export const FOLLOW_MAX = 24;
/** Presence is told this often while someone is at the keyboard; health is asked this often. */
const PRESENCE_EVERY_MS = 10_000;
const HEALTH_EVERY_MS = 10_000;
/**
 * A session whose detail holds a subagent at work by its own transcript is read again this often though its row did not
 * change: such a subagent goes quiet by the clock alone (no record, so no change; src/store/index.js agentState), and the
 * row still counts a quiet background subagent as at work (agentAtWork), so neither says it. The stream's "quiet" beat
 * (feed.js tellAgents) waits for this read. One with no transcript is not read again for it (lines.js clockMovesAgents).
 */
const AT_WORK_EVERY_MS = 10_000;
/** A hint stays on row C this long. */
const HINT_MS = 4000;
/** Once its terminal is gone the cockpit is over within this long, whatever its stop still waits for. */
const GONE_MS = 3000;
/** The beats kept for the away recap. */
const TOLD_MAX = 5000;
/** The name the tower gives this cockpit's acts (D31). */
const CONSOLE_LABEL = '관제 터미널';
const TAG_LABEL_CELLS = 11;
/**
 * From this many columns a line's gutter names its session (16 cells); below, its badge and state glyph (4 cells) when
 * the footer's fleet row names the session by that badge, else those and a name of NARROW_LABEL_CELLS (12 cells).
 */
const GUTTER_WIDE = 100;
const NARROW_LABEL_CELLS = 6;
/** Acts that need a credential: refused at the confirm line when this cockpit cannot act, with why. */
const NEEDS_ACT = new Set(['edit.send', 'seen', 'page', 'brief', 'policy.ack', 'ticket', 'approve.page', 'session.stop']);
/** Acts that mint a page link or a terminal ticket: only the console and the page may (D32); a terminal is refused at once. */
const MINTS = new Set(['page', 'ticket', 'approve.page']);
/** How many assisting-session runs one session's watch keeps; how many keys the windows keep things under. */
const ASSIST_WATCHED = 20;
/** After a watched run must have ended (its limit and grace, run.js), the time for its answer to be kept and read on a look. */
const ASSIST_LISTED_MS = 30_000;
const KEPT_MAX = 64;

/**
 * Whether a write to `fd` failed because its reader or its terminal went away (Windows can call it EOF): the reader has what
 * it wanted. A terminal that went away gives EIO, and so does a failing disk: to a regular file it is the disk's.
 */
function readerGone(err, fd) {
  if (err.code !== 'EIO') return err.code === 'EPIPE' || err.code === 'EOF';
  try { return !fs.fstatSync(fd).isFile(); } catch { return true; }
}

/**
 * A terminal written as a file: one frame, nothing redrawn, so --frame prints the same on a terminal and into a pipe. On a
 * terminal the frame leaves the last column alone, as every line the cockpit draws does (a terminal that wraps at the last
 * column would add a blank row). `failed` gets the error of a write that was not made.
 */
function frameOut(out, failed) {
  const cols = out.columns > 0 ? out.columns : 120;
  return {
    isTTY: false, columns: out.isTTY ? Math.max(1, cols - 1) : cols, rows: out.rows > 0 ? out.rows : 24,
    write: (s, cb) => out.write(s, (err) => { if (err) failed(err); cb?.(err); }), on() {}, off() {},
  };
}

/**
 * A reader with no credential: a local index over the transcripts, the desk's journals read only (`centaur watch`'s view),
 * glance.json for a waiting approval's rule and times. With `demo`, generated sessions in a scratch directory.
 */
async function openReader({ roots, home, demo = false, pulse = false, now, days, uptime, why = 'read_only' }) {
  let scratch = null;
  let stopPulse = () => {};
  let readRoots = roots;
  let readHome = home;
  let extra = {};
  if (demo) {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-cockpit-'));
    readRoots = [path.join(scratch, 'claude')];
    readHome = path.join(scratch, 'home');
  }
  const state = new State(readHome);
  const desk = demo ? new Desk({ state }) : new Desk({ state, readOnly: true });
  if (demo) {
    const made = writeDemo(readRoots[0], desk, state, now());
    if (pulse) stopPulse = startPulse(readRoots[0], made.pulse, 4000);
    extra = { isAlive: () => true, procStartOf: () => null };
  }
  const index = new Index({ roots: readRoots, state, desk, recentDays: Number(days ?? 30), now, uptime, ...extra, ...(demo ? {} : { autoContinue: autoContinueReader() }) });
  await index.scan();
  const port = readOnlyPort({ index, desk, state, home: readHome, now, why, ...(demo ? { isAlive: () => true } : {}) });
  return {
    port, state, demo,
    close() { stopPulse(); index.stop?.(); if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); },
  };
}

/**
 * The last report a session gave, for `y l`: the latest turn's that has one — the text it closed with (`final`), else a
 * report filed inside it when the turn went on after it (story.js) — or null. `cut` when the story kept only its first
 * part (session.js marks a text it clipped; the story carries the mark to the report).
 */
function lastReport(story) {
  const turns = Array.isArray(story?.turns) ? story.turns : [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const report = turns[i]?.final ?? (Array.isArray(turns[i]?.phases) ? turns[i].phases.findLast((p) => p?.src === 'report') : null);
    if (typeof report?.text === 'string' && report.text) return { text: report.text, cut: report.cut === true };
  }
  return null;
}

/** A tower's log line as the stream tells it: the tower's own words, without its prefix. */
const logText = (parts) => parts.map((p) => (p instanceof Error ? p.message : String(p ?? ''))).join(' ').replace(/^\[centaur\]\s*/, '').replace(/^!\s*/, '');

/**
 * The alarms of answering from the tower (D92) in the words the page says them (web/js/clients.js alarmWords, D46), from
 * the same explicit maps: another process's pid and port for a tower file it wrote, the kind of an answer the tower did
 * not give; and a decision journal whose chain broke (`journal_chain`, D113): the account and the line, or the account
 * and why for one that could not be read; lines found while the tower ran that it did not write; a break in a file moved
 * aside, that file too. The account as every surface names it (D46: words.js accountLabel, among the accounts the
 * tower's health lists, `parts`), by its id only where the health does not list it. Any other alarm by its name, as before.
 */
const ANSWER_ALARM = { tower_file: 'auth.alarm.tower_file', foreign_answer: 'auth.alarm.foreign_answer' };
const ANSWER_KIND = { question: 'ans.kind.question', plan: 'ans.kind.plan', permission: 'ans.kind.permission' };
const UNREADABLE = { folder: 'auth.alarm.journal_unreadable_folder', file: 'auth.alarm.journal_unreadable_file', fault: 'auth.alarm.journal_unreadable_fault' };
const fact = (v) => (Number.isInteger(v) ? String(v) : '?');
export function alarmText(a, parts = null) {
  if (a?.what === 'journal_chain') {
    const list = Array.isArray(parts) ? parts : [];
    const part = list.find((p) => p?.id === a.partition) ?? null;
    const partition = part ? accountLabel(part, list) : typeof a.partition === 'string' ? a.partition : '?';
    const moved = typeof a.file === 'string' && a.file !== '';
    if (a.why === 'outside') return moved ? t('auth.alarm.journal_outside_moved', { partition, line: fact(a.line), file: a.file }) : t('auth.alarm.journal_outside', { partition, line: fact(a.line) });
    if (moved) return t('auth.alarm.journal_moved', { partition, line: fact(a.line), file: a.file });
    if (a.why === 'unreadable') return t(Object.hasOwn(UNREADABLE, a.cause ?? '') ? UNREADABLE[a.cause] : 'auth.alarm.journal_unreadable', { partition });
    return t('auth.alarm.journal_chain', { partition, line: fact(a.line) });
  }
  if (!Object.hasOwn(ANSWER_ALARM, a?.what ?? '')) return String(a?.what ?? 'alarm');
  const kind = Object.hasOwn(ANSWER_KIND, a.kind ?? '') ? t(ANSWER_KIND[a.kind]) : '?';
  return t(ANSWER_ALARM[a.what], { pid: fact(a.pid), port: fact(a.port), kind });
}

/**
 * Starts the cockpit. Resolves once the first look is on screen (with `frame`, once that frame is printed and the cockpit
 * stopped). The result is driven by the keyboard; tests drive it by hand (press, refresh, settle, redraw, view).
 * @param {{root?:string[], home?:string, days?:string|number, session?:string, here?:boolean, all?:boolean, attach?:boolean,
 *   demo?:boolean, frame?:boolean, color?:boolean, footer?:boolean, lang?:string, bell?:'needs'|'all'|'off', away?:string|number,
 *   checks?:'proof'|'all', port?:string|number, cwd?:string, out?:NodeJS.WriteStream, inp?:NodeJS.ReadStream, now?:()=>number,
 *   rand?:()=>number, tickMs?:number, env?:object, open?:(url:string)=>boolean, onStop?:(stop:()=>Promise<void>)=>void,
 *   screen?:typeof createScreen}} opts
 *   screen: makes the screen in place of tty/screen.js's createScreen (the render tests watch what is handed to it)
 */
export async function runCockpit(opts = {}) {
  const env = opts.env ?? process.env;
  setLang(opts.lang ?? env.CENTAUR_LANG ?? 'ko');
  const out = opts.out ?? process.stdout;
  const inp = opts.inp ?? process.stdin;
  const now = opts.now ?? Date.now;
  const rand = opts.rand ?? Math.random;
  const tty = !!out.isTTY && !!inp?.isTTY;
  if (!opts.frame && !tty) throw new UsageError(t('ck.noTty'));
  const color = opts.color ?? (!!out.isTTY && !env.NO_COLOR);
  const roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot(env)];
  const home = path.resolve(opts.home ?? centaurHome(env));
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const tickMs = Number.isFinite(opts.tickMs) ? opts.tickMs : TICK_MS;
  const checks = opts.checks ?? 'proof';
  const bellMode = opts.bell ?? 'needs';
  const awayMs = Math.max(0, Number(opts.away ?? 10)) * 60_000;
  const footerOn = opts.footer !== false;
  const launch = opts.open ?? openBrowser;
  const say = (pieces) => out.write(`${paint(pieces, { color, cols: Math.max(20, (out.columns > 0 ? out.columns : 80) - 1) })}\r\n`);
  /**
   * While this cockpit reads the transcripts itself (hosting a tower, or reading beside one): how much, on the row the
   * cursor stands on, so the terminal is not blank. The row is erased once the reading is done: the stream
   * starts where it stood. Returns what erases it.
   */
  const reading = () => {
    if (opts.demo || !tty) return () => {};
    const r = readingOf(roots, { now: now(), days: Number(opts.days ?? 30) });
    if (!r.sessions) return () => {};
    out.write(`${paint([['dim', t('w.reading', { n: r.sessions, mb: megabytes(r.bytes) })]], { color, cols: Math.max(20, (out.columns > 0 ? out.columns : 80) - 1) })}\r`);
    return () => out.write('\u001b[2K\r');
  };

  // A stop before the cockpit stands (SIGTERM at the ticket prompt): the prompt gives the keyboard and the terminal's
  // modes back, and nothing opens. Replaced by the cockpit's own stop once it stands.
  let cancelled = false;
  let cancelPrompt = null;
  let halt = async () => { cancelled = true; await cancelPrompt?.(); };
  opts.onStop?.(halt);
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  // The terminal went away (its window was closed): its input ends, and only the next write to it gives EIO or EPIPE. The
  // same stop, over within GONE_MS whatever it waits for, and what is written from then on goes nowhere.
  let gone = false;
  const lost = () => {
    if (gone) return;
    gone = true;
    out.write = (s, cb) => { cb?.(); return true; };
    setTimeout(resolveDone, GONE_MS).unref();
    halt().catch(() => {});
  };
  for (const s of new Set([out, inp])) s?.on?.('error', lost);
  inp?.once?.('end', lost);

  // ── how this cockpit stands to the tower
  let tower = null;
  let reader = null;              // the local reader: the read-only port, and the fallback of an attached cockpit cut off
  let port;
  let state = new State(home);
  const early = [];               // the tower's words before the screen exists
  let screen = null;
  let unwritten = null;           // --frame: why the frame was not written (a full disk), the first failure
  const log = (...parts) => {
    const line = [['yellow', t('ck.tower.log', { text: logText(parts) })]];
    if (screen) screen.print([line]); else early.push(line);
  };
  // Why there is no tower to attach to: one runs that hooks cannot find, nor this terminal, by its own fresh glance; else
  // none is known here.
  const noTower = () => t(foundIn(readGlance(home, { now: now() }))?.found === false ? 'ck.attach.lost' : 'ck.attach.noTower');
  let intro = null;
  if (opts.frame) {
    reader = await openReader({ roots, home, demo: opts.demo, now, days: opts.days, uptime: opts.uptime });
    port = reader.port;
    state = reader.state;
  } else {
    const alive = opts.demo ? null : findTower(state);
    if (alive) {
      say([['bold', t('ck.tower.alive', { pid: alive.pid, base: alive.base })]]);
      say([['dim', t('ck.tower.ask')]]);
      const got = await readTicket({ inp, out, now, color, cancel: (fn) => { cancelPrompt = fn; } });
      cancelPrompt = null;
      if (got.aborted || cancelled) return stoppedCockpit();
      const ticket = got.text ? parseTicket(got.text) : null;
      if (got.text && !ticket) say([['yellow', t('ck.ticket.none')]]);
      if (ticket) {
        try {
          const claimed = await claimTicket(alive.base, ticket);
          port = attachPort({ base: alive.base, kind: claimed.kind, credential: claimed.credential, token: claimed.token, label: claimed.label ?? '', stream: tickMs > 0,
            tower: { pid: alive.pid, port: alive.port }, find: () => findTower(state) });
          intro = [['green', claimed.kind === 'page' ? t('ck.ticket.page') : t('ck.attached', { label: claimed.label ?? '' })]];
        } catch (err) {
          say([['yellow', t('ck.ticket.refused', { why: refusalOf(err) })]]);
        }
      }
      if (cancelled) { port?.close(); return stoppedCockpit(); }
      if (!port) {
        // A tower runs and this terminal holds nothing of it: not attached, and A attaches.
        const read = reading();
        reader = await openReader({ roots, home, now, days: opts.days, uptime: opts.uptime, why: 'unattached' }).finally(read);
        port = reader.port;
        intro = [['dim', t('ck.readOnly')]];
      }
    } else if (opts.attach) {
      throw new UsageError(noTower());
    } else {
      const read = reading();
      tower = await runTower({ root: opts.root, home: opts.home ?? home, days: opts.days, port: opts.port ?? 7373, demo: opts.demo, quiet: true, log }).finally(read);
      state = tower.state;
      // The stream tells a new approval request at once; without a clock of its own the cockpit is driven by hand.
      port = hostPort({ tower, label: CONSOLE_LABEL, stream: tickMs > 0 });
      intro = [['green', t('ck.hosting', { base: tower.base })]];
    }
    if (cancelled) {
      port?.close();
      reader?.close();
      if (tower) await tower.stop().catch(() => {});
      return stoppedCockpit();
    }
  }

  // ── what the cockpit holds
  let keys = newKeys({ rand });
  const followed = new Map();     // id → { mem, key, view, live, resume, lookedAt, readAt }
  let allRows = [];
  let rowById = new Map();
  let approvals = [];             // waiting requests, oldest first
  let fleet = { entries: [], counts: {}, top: null };
  let prevFleet = null;
  let focus = null;
  let filterOn = false;
  let hint = null;                // { text, until, beside }: beside, said in row B after a direction's revision, never in its place
  let menu = null;                // 'copy' while the copy menu waits for its key
  let editor = null;              // { kind, ed, when, sid, dk, opened, resolve? }; a direction's also { scope, partition, project, name, seen, openedOn }
  const drafts = new Map();       // `${kind}:${sid}`, a direction's `direction:${scope}:${sid}` → { text, when }, a direction's also { openedOn }
  const directionsSaving = new Set();   // the drafts' keys of the directions whose save is on its way: no second save asked meanwhile
  // A stale refusal's re-read whose whole text row B could not hold (rowBHolds), by its scope (dirScope) → { rev, text }:
  // no editor of that scope saves over that revision from here (D112), until row B draws it whole.
  const rereadUnshown = new Map();
  // The revision whose whole text row B drew as it was last painted for a direction's editor, by its scope (dirScope) →
  // { rev, text }: what a save may go over on row B's word (directionRefusal). A paint with a hint or the confirm line
  // in row B's place draws nothing of it and leaves it as it was.
  const painted = new Map();
  let hintPainted = false;        // the last paint drew a hint still up: a key after it has gone paints again first
  const history = new Map();      // kind → texts sent, oldest first
  let overlay = null;             // { id, win, ctx }: ctx is the one the window was made with (ctx.shown)
  let asked = null;               // a confirm an overlay asked for: { id, text, parts, resolve, by }: by is the asking window's ctx
  const kept = new Map();         // what a window keeps while the cockpit runs (ctx.kept): key → object
  const assistWatch = new Map();  // sid → Map(runId → by when it must be listed): the runs whose end the stream waits to tell
  const assistLast = new Map();   // sid → { runId, at }: the run b opens on (the last one started or heard of)
  const assistLost = new Set();   // runs given up: not listed by the time they must have ended (ctx.assistLost)
  let assistInfo = null;          // the assisting session as the tower's health says it: { enabled, reachable }
  let launchInfo = null;          // what the tower's health says of opening terminals (D89, I4): { local, platform, handler, off }
  let pilotOn = false;            // the autopilot is on, as the tower's health says: the north star editor's Tab moves through the scopes
  let pilotParts = [];            // the accounts the tower's health lists while it is on: what a broken journal's alarm names (alarmText)
  let directionsSeen = null;      // the directions as last read (GET /api/autopilot/directions), while the autopilot is on
  let watchers = [];
  let you = null;
  let gate = state.config().gate ?? null;   // the gate policy in force, as the tower's health says it: footer row B words nobody watching by it
  let unfound = false;            // hooks cannot find the tower, as its health says it (state.found): row B, and the stream when it turns
  let unwritableTold = false;     // the stream told that a file of the state directory was not written (state.writable)
  let presenceMinutes = state.config().console?.presenceMinutes ?? 2;
  let lastActivity = now();
  let lastPresence = -Infinity;
  let counted = null;             // the last beat answered, { port, at }: that port's tower counts this terminal as watching from then, for WATCHING_MS
  let lastHealth = -Infinity;
  const told = [];
  const knownApprovals = new Set();   // at most KNOWN_MAX each: a request adds one (I11)
  const problemsTold = new Set();
  let policyTold = false;
  let firstLook = true;
  let hookGrewTold = false;       // the hooks' error log grew, and the stream said so (it is said again only after it stops growing)
  let stopTold = [];              // the usage-limit stops the stream has said: {account, type, at}
  const dirty = new Set();
  let stopped = false;
  let stopping = null;
  let timer = null;
  let soonTimer = null;
  let input = null;
  let chain = Promise.resolve();
  let busy = false;
  let offs = [];
  const inflight = new Set();

  const can = () => port.can ?? { act: false, why: 'read_only', brief: false };
  /**
   * Who asks t to open a terminal (commands.js openRefusal): a cockpit that hosts the tower is on the tower's computer;
   * a read-only one has no tower behind it, and says so in its own words.
   */
  const openFrom = () => ({ host: port.mode === 'host', platform: process.platform, readOnly: port.mode === 'read-only' });
  const entryOf = (id) => fleet.entries.find((e) => e.id === id) ?? null;
  const labelOf = (id) => entryOf(id)?.label ?? (id ? String(id).slice(0, 8) : '');
  /** Lets settle() wait for work on its way: a request, a refresh, a decision. */
  function track(p) {
    const q = Promise.resolve(p);
    inflight.add(q);
    const off = () => { inflight.delete(q); };
    q.then(off, off);
    return q;
  }
  function setHint(text, { beside = false } = {}) {
    hint = { text: String(text ?? ''), until: now() + HINT_MS, beside };
    soon(HINT_MS + 20);
  }
  /**
   * An assisting-session run whose end the stream tells (the feed's assist beat): one a window started, or one the tower
   * said started for a session this cockpit follows. b opens on the latest. It is watched until its answer is listed, or
   * until it must have ended — its own time limit (the preview's `timeoutSec`; for a run heard of, the longest the policy
   * allows) and the grace run.js gives it, then ASSIST_LISTED_MS — and then it is given up (expireAssist).
   */
  function watchAssist(sid, runId, { timeoutSec = null } = {}) {
    if (!sid || typeof runId !== 'string' || !runId) return;
    if (!assistWatch.has(sid)) assistWatch.set(sid, new Map());
    const watch = assistWatch.get(sid);
    const limit = typeof timeoutSec === 'number' && Number.isFinite(timeoutSec) && timeoutSec > 0 ? Math.min(timeoutSec, ASSIST_TIMEOUT_MAX_SEC) : ASSIST_TIMEOUT_MAX_SEC;
    const by = now() + runLastsMs(limit) + ASSIST_LISTED_MS;
    watch.set(runId, Math.min(watch.get(runId) ?? Infinity, by));
    while (watch.size > ASSIST_WATCHED) watch.delete(watch.keys().next().value);
    assistLost.delete(runId);
    assistLast.delete(sid);
    assistLast.set(sid, { runId, at: now() });
    for (const m of [assistWatch, assistLast]) while (m.size > KNOWN_MAX) m.delete(m.keys().next().value);
    dirty.add(sid);
  }
  /** The runs of a session not listed by the time they must have ended leave the watch, and are told as lost to b. */
  function expireAssist(sid) {
    const watch = assistWatch.get(sid);
    if (!watch) return;
    const at = now();
    for (const [runId, by] of watch) if (at > by) { watch.delete(runId); remember(assistLost, runId, KNOWN_MAX); }
    if (!watch.size) assistWatch.delete(sid);
  }
  /** What a window keeps between openings, by key (a flow window's open turns, per session). */
  function keptOf(key) {
    if (!kept.has(key)) {
      kept.set(key, {});
      while (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value);
    }
    return kept.get(key);
  }
  /** A redraw a little later: a code that may now be shown, a hint that is over. Only while the cockpit runs on its clock. */
  function soon(ms) {
    if (tickMs <= 0 || stopped) return;
    clearTimeout(soonTimer);
    soonTimer = setTimeout(() => { soonTimer = null; redraw(); }, Math.max(10, ms));
    soonTimer.unref?.();
  }
  const cantText = () => t('ck.cant', { why: tOr(`ck.why.${can().why}.short`, String(can().why ?? '')) });

  // ── the approval window. What allow does is each request's own, as its hook filed it; a request that does not say is
  // worded from the policy in force, read with the tower's health (win.grants()).
  const win = createApprovalWindow({
    decide: (id, decision, o) => port.act.decide(id, decision, o),
    fetch: (id) => port.approval(id),
    now, rand, approveGrants: state.config().gate?.approveGrants === true, label: (sid) => (sid ? entryOf(sid)?.label ?? null : null),
    // Whether a request's session is headless (claude -p), from its row: what the window says a request nobody allows comes to (F8).
    headless: (sid) => (sid ? rowById.get(sid)?.headless === true : false),
    onChange: () => redraw(),
    repaint: () => { if (overlay?.id === 'approval') { screen?.repaint(); drawOverlay(); } },
    track,
  });

  // ── the screen and the keyboard
  screen = (opts.screen ?? createScreen)({
    out: opts.frame ? frameOut(out, (err) => { unwritten ??= err; }) : out, inp: opts.frame ? null : inp, now, color, footerMax: footerOn ? 4 : 1,
    wt: !!env.WT_SESSION, sync: opts.frame ? 'off' : 'probe', cursorRow: env.TERM_PROGRAM === 'vscode' ? 'keep' : 'ask',
  });
  if (intro && !opts.frame) screen.print([intro]);
  const waits = waitingWords(tower?.index.takenOut());
  if (waits) screen.print(wrapGroups(waits, Math.max(20, screen.size().cols - 1)));
  if (early.length) screen.print(early.splice(0));
  offs.push(screen.on('resize', () => redraw()));

  /** The port's events: what changed, a new approval request, the act taken away (and why), the tower's alarms. */
  function wire(p) {
    for (const off of offs.splice(1)) off();
    offs.push(p.on('change', (ids) => { for (const id of ids ?? []) dirty.add(id); }));
    offs.push(p.on('approval', (a) => { if (a?.sessionId) dirty.add(String(a.sessionId)); if (tickMs > 0 && !stopped) refresh(); }));
    // A run of the assisting session started for a session this cockpit follows (by a window here, the page or another
    // terminal): its end is told in the stream. One that ended is looked at again.
    offs.push(p.on('assist', (a) => {
      const sid = a?.sessionId ? String(a.sessionId) : null;
      if (!sid || !followed.has(sid)) return;
      if (a.state === 'running') watchAssist(sid, String(a.runId ?? ''));
      dirty.add(sid);
      if (tickMs > 0 && !stopped) refresh();
    }));
    offs.push(p.on('gone', (g) => {
      const lost = g?.why ?? 'revoked';
      const text = lost === 'unreachable' ? t('ck.unreachable', { why: String(g?.message ?? '') }) : tOr(`ck.gone.${lost}`, t('ck.gone.revoked'));
      screen.print([[['bold yellow', text]]]);
      redraw();
    }));
    if (p.mode === 'attach') offs.push(p.on('alarm', (a) => { screen.print([[['bold red', t('ck.alarm', { text: alarmText(a, pilotParts) })]]]); }));
  }
  wire(port);

  // ── looking: the rows, the fleet, the stream
  /** Where this cockpit reads now: its port, or the local reader while an attached cockpit is cut off. */
  async function source() {
    if (port.mode !== 'attach' || can().act) return port;
    reader ??= await openReader({ roots, home, now, days: opts.days, uptime: opts.uptime });
    return reader.port;
  }
  function scopeOf(rows) {
    const at = now();
    const recent = (r) => r.live === true || (Number.isFinite(r.lastTs) && at - r.lastTs < RECENT_MS);
    let list;
    if (opts.session) list = rows.filter((r) => r.id === opts.session || String(r.id).startsWith(opts.session));
    else if (opts.here) {
      const here = rows.filter((r) => isWithin(r.cwd, cwd));
      const latest = here.reduce((best, r) => (!best || (r.lastTs ?? 0) > (best.lastTs ?? 0) ? r : best), null);
      list = here.filter((r) => recent(r) || r === latest);
    } else if (opts.all) list = rows.slice();
    else list = rows.filter(recent);
    list.sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
    const kept = list.slice(0, FOLLOW_MAX);
    if (focus && !kept.some((r) => r.id === focus)) { const f = list.find((r) => r.id === focus); if (f) kept.push(f); }
    return kept;
  }
  /**
   * The pieces a line of one session starts with when several are followed: its badge and label; in a window narrower
   * than GUTTER_WIDE, its badge and state glyph alone while the footer's fleet row names it by that badge — the
   * name stays on its ━━ line — and with a short name when the row leaves it out ("외 n", "○ n", only counts) or it has
   * no badge. `named`: the ids row B names now (fleetNamed). The tag's colour (words.js TAG_STYLES) is no state's; the
   * state glyph is drawn in its state's style, never in the tag's (D78).
   */
  function tagOf(id, named = new Set()) {
    const e = entryOf(id);
    const style = TAG_STYLES[((e?.badge ?? 1) - 1) % TAG_STYLES.length];
    const label = String(e?.label ?? String(id).slice(0, 8));
    if (screen.size().cols < GUTTER_WIDE) {
      const head = [[style, `${e?.badge ?? ' '}`], [STATE_STYLE[e?.state] ?? '', STATE_GLYPH[e?.state] ?? '·']];
      if (e?.badge && named.has(id)) return [...head, [style, '│ ']];
      const name = fit(label, NARROW_LABEL_CELLS);
      return [...head, [style, ` ${name}${' '.repeat(Math.max(0, NARROW_LABEL_CELLS - cells(name)))} │ `]];
    }
    const name = fit(label, TAG_LABEL_CELLS);
    return [[style, `${e?.badge ?? ' '} ${name}${' '.repeat(Math.max(0, TAG_LABEL_CELLS - cells(name)))} │ `]];
  }
  /** The ids the footer's row B names by badge now, as redraw() will draw it; none without the footer's rows. */
  function namedNow() {
    if (!screen || !footerOn || screen.size().cols >= GUTTER_WIDE) return new Set();
    const at = now();
    const { cols } = screen.size();
    return fleetNamed(model(at, cols), { cols, now: at });
  }
  const keyOfRow = (row, nApprovals) => [row.lastTs, row.status?.state, row.status?.reason, row.status?.since, row.evidence, liveCountsKey(row),
    row.directivesPending, (row.attention ?? []).map((a) => `${a.code}${a.level}@${a.since}`).join(','), row.counts?.tools, row.counts?.prompts,
    row.error ?? '', nApprovals].join('|');

  function refresh(ids = []) {
    for (const id of ids ?? []) dirty.add(id);
    const run = chain.then(() => look()).catch((err) => { if (!stopped) screen.print([[['red', t('ck.error', { text: String(err?.message ?? err) })]]]); });
    chain = run;
    return track(run);
  }

  async function look() {
    if (stopped) return;
    // A tower that did not answer is asked again; the same tower answering gives the act back (port.js probe()).
    if (port.mode !== 'read-only' && !can().act && can().why === 'unreachable' && await port.probe() && !stopped) screen.print([[['green', t('ck.reachable')]]]);
    if (now() - lastHealth >= HEALTH_EVERY_MS) await health();
    let src = await source();
    let r;
    try {
      r = await src.rows();
    } catch (err) {
      // The tower stopped taking this cockpit (gone, and said why): the stream goes on from the local reader at once.
      if (!(err instanceof PortError) || !err.why || src.mode !== 'attach' || can().act) throw err;
      src = await source();
      r = await src.rows();
    }
    if (stopped) return;
    const changed = new Set(dirty);
    dirty.clear();
    allRows = Array.isArray(r.sessions) ? r.sessions : [];
    rowById = new Map(allRows.map((row) => [row.id, row]));
    approvals = (Array.isArray(r.approvals) ? r.approvals : []).filter((a) => a && (a.decision === null || a.decision === undefined));
    const scoped = scopeOf(allRows);
    const inScope = new Set(scoped.map((row) => row.id));
    for (const id of [...followed.keys()]) if (!inScope.has(id)) followed.delete(id);
    for (const row of scoped) if (!followed.has(row.id)) followed.set(row.id, { mem: newMemory(), key: null, view: null, live: null, resume: null, lookedAt: null, readAt: null });

    // The fleet as the tower's glance file makes it (glanceEntries): the rows carry the context and the cost as the index
    // decided them, the queued directives and the memos, whether they came over the door or from the local reader.
    fleet = fleetOf(glanceEntries(scoped, approvals), prevFleet);
    if (!focus || !entryOf(focus)) focus = fleet.entries[0]?.id ?? null;
    tellHead(r.account ?? null, r.accounts ?? null, r.fleetSince ?? fleetSince(scoped));

    const { extraRules } = state.config().gate;
    const many = followed.size > 1;
    const named = many ? namedNow() : new Set();
    for (const e of fleet.entries) {
      const id = e.id;
      const f = followed.get(id);
      const row = rowById.get(id);
      if (!f || !row) continue;
      const key = keyOfRow(row, approvals.filter((a) => a.sessionId === id).length);
      expireAssist(id);
      const watching = assistWatch.get(id);
      // A row that did not change says nothing new of the story: the live line is made again from it, for its clock-driven
      // state (the status, the signals, the activity, the context come with the row), and the full detail is not read
      // again (a long session's is megabytes over the door) — unless a subagent in it was at work by its own
      // transcript, which only the detail says has gone quiet (AT_WORK_EVERY_MS, clockMovesAgents).
      const atWork = clockMovesAgents(f.view) && now() - (f.readAt ?? 0) >= AT_WORK_EVERY_MS;
      if (key === f.key && !changed.has(id) && !watching?.size && !atWork) {
        if (f.view) f.live = liveOf({ ...f.view, status: row.status, attention: row.attention, activity: row.activity, context: row.context });
        continue;
      }
      let d;
      try { d = await src.detail(id); } catch { d = null; }
      if (!d || stopped) continue;
      f.key = key;
      f.readAt = now();
      const view = viewOf(d);
      if (watching?.size) {
        // The answers kept for the session: those of the runs watched are told (feed.js tellAssist), once.
        let rows = [];
        try { rows = (await src.assistList?.(id)) ?? []; } catch { rows = []; }
        view.assist = (Array.isArray(rows) ? rows : []).filter((r) => watching.has(r?.runId));
        for (const r of view.assist) watching.delete(r.runId);
        if (!watching.size) assistWatch.delete(id);
      }
      f.view = view;
      f.resume = d.resume ?? null;
      f.live = liveOf(view);
      const tag = many ? tagOf(id, named) : null;
      const lines = [];
      const width = Math.max(20, screen.size().cols - 1 - (tag ? tag.reduce((n, p) => n + cells(p[1]), 0) : 0));
      for (const beat of observe(f.mem, view, { depth: id === focus ? 'phase' : 'turn', checks, extraRules })) {
        told.push({ ...beat, sid: beat.sid ?? id, ts: now() });
        if (filterOn && id !== focus) continue;
        // A session's first line is followed by its facts (metaWords): its pull request, worktree, effort, Claude Code.
        if (beat.kind === 'hello') beat.meta = row.meta ?? null;
        for (const pieces of linesOf(beat, { tag, width })) lines.push(pieces);
      }
      if (lines.length) screen.print(lines);
    }
    if (told.length > TOLD_MAX) told.splice(0, told.length - TOLD_MAX);

    // The bell, the title, the taskbar: numbers and the program's words only.
    const ch = chime(prevFleet ?? fleet, fleet, { followed: new Set(followed.keys()), focused: focus, bell: bellMode });
    let ring = ch.bell;
    for (const a of approvals) {
      const id = a.id ?? `${a.sessionId}|${a.requestedAt}`;
      if (remember(knownApprovals, id, KNOWN_MAX) && !firstLook && bellMode !== 'off') ring = true;
    }
    if (ring && !firstLook) screen.bell();
    const marks = [ch.counts.needs_you ? `⚑${ch.counts.needs_you}` : '', ch.counts.unread ? `◆${ch.counts.unread}` : ''].filter(Boolean);
    screen.title(marks.length ? `${marks.join(' ')} · centaur` : 'centaur');
    screen.taskbar(ch.taskbar);
    prevFleet = fleet;
    firstLook = false;

    if (port.mode !== 'read-only') await win.load(approvals);
    overlay?.win.refresh?.();
    redraw();
  }

  /**
   * The stream's head (wave B, D46: the shared words): on the first look, the account's band (accountLines, the
   * account's own: no session named; with several accounts a line for each), what happened across the fleet since the human last looked at each session
   * (fleetSince, under since.h: the overview's, the sum every surface says; from the rows followed only where a tower does
   * not send it), and a hooks' error log that grew since the tower started. Later, each again only when it changes: the
   * band, every line of it, when there is a usage-limit stop it has not said, the log when it grows again after it had
   * not. A stop is told apart by its account, the limit's kind and when it lifts (SAME_LIFT_MS): another session that met
   * the same limit is no new stop.
   * @param {object|null} account the overview's account band @param {object[]|null} accounts each account's, when there are
   *   several @param {object|null} summed the fleet's since counts
   */
  function tellHead(account, accounts, summed) {
    const width = Math.max(20, screen.size().cols - 1);
    const lines = [];
    const same = (a, b) => a.account === b.account && a.type === b.type && Math.abs(a.at - b.at) <= SAME_LIFT_MS;
    const stops = (accounts?.length ? accounts : [{ id: '', stopped: account?.stopped }]).filter((a) => a.stopped).map((a) => ({ account: a.id, type: a.stopped.type ?? null, at: a.stopped.resetsAt }));
    const unsaid = stops.filter((stop) => !stopTold.some((told) => same(told, stop)));
    if (firstLook || unsaid.length) for (const band of accountLines(account, accounts, now(), { nameMax: 24, cells })) lines.push(...wrapGroups(band, width));
    stopTold = [...stopTold.filter((told) => told.at + SAME_LIFT_MS > now()), ...unsaid];     // one that lifted is over
    if (firstLook) {
      const since = sinceWords(summed);
      if (since) lines.push(...wrapGroups(since, width, { first: [['bold', t('since.h')], ['dim', ' · ']] }));
    }
    const grew = allRows.some((row) => row?.hookErrorsGrew === true);
    if (grew && !hookGrewTold) lines.push(hookErrorsWords(true));
    hookGrewTold = grew;
    if (lines.length) screen.print(lines);
  }

  /** @param {{opening?:boolean}} [o] opening: the read the approval window makes as it opens */
  async function health({ opening = false } = {}) {
    lastHealth = now();
    // The approval window open before this read (not the read its opening makes, nor one that began while it was closed).
    const before = !opening && overlay?.id === 'approval' ? overlay : null;
    let h;
    try { h = await (await source()).health(); } catch { return; }
    if (!h || stopped) return;
    watchers = Array.isArray(h.watchers) ? h.watchers : [];
    you = h.you ?? null;
    if (h.assist && typeof h.assist === 'object') assistInfo = { enabled: h.assist.enabled === true, reachable: h.assist.reachable === true };
    launchInfo = h.launch && typeof h.launch === 'object' ? h.launch : null;
    pilotOn = h.pilot?.enabled === true;
    pilotParts = pilotOn && Array.isArray(h.pilot.parts) ? h.pilot.parts : [];
    if (!pilotOn) directionsSeen = null;
    if (Number.isFinite(h.console?.presenceMinutes)) presenceMinutes = h.console.presenceMinutes;
    // For a request that does not say what its allow does, the window words it from the policy in force; a change starts
    // the window again while such a request is the card under review (nothing armed survives it; grants() says so). Row C
    // says why only where the change could have touched the human: on the window that was already open before this read
    // and is still, with a decision armed, a reason being written or a reason kept. A window opened after the change had
    // nothing armed, and its own words say what allow does now.
    if (h.gate && typeof h.gate === 'object') {
      gate = h.gate;
      const held = before !== null && overlay === before && (win.held() || editor?.kind === 'reason');
      if (win.grants(h.gate.approveGrants === true, now()) && held) setHint(t('ck.approval.policy'));
    }
    const lines = [];
    const width = Math.max(20, screen.size().cols - 1);
    const lost = unfoundWords(h.state);
    if (lost && !unfound) lines.push(...wrapGroups([...lost, ...(h.state.foundError ? [['dim', ' · '], ['dim', String(h.state.foundError)]] : [])], width, { first: [['bold red', '⚠ ']] }));
    if (unfound && h.state?.found === true) lines.push([['green', t('state.foundAgain')]]);
    unfound = lost !== null;
    // Another file that was not written: told once, until every write is made again. tower.json's is told above.
    const unwritable = !lost && h.state?.writable === false;
    if (unwritable && !unwritableTold) lines.push(...wrapGroups([['yellow', `⚠ ${t('ck.unwritable')}`], ['dim', ' · '], ['dim', String(h.state.lastError ?? '')]], width));
    unwritableTold = unwritable || (unwritableTold && !!lost);
    for (const p of h.policy?.problems ?? []) {
      const text = String(p);
      if (remember(problemsTold, text, KNOWN_MAX)) lines.push([['yellow', t('ck.policy.problem', { text })]]);
    }
    if (h.policyChanged === true && !policyTold) { policyTold = true; lines.push([['yellow', t('ck.policy.changed')]]); }
    if (h.policyChanged === false) policyTold = false;
    if (lines.length) screen.print(lines);
  }

  function presence() {
    if (!can().act || port.mode === 'read-only') return;
    const at = now();
    const beaten = port;
    lastPresence = at;
    track(beaten.act.presence().then(() => {
      // The health read before this beat was answered may say that nobody watches: with a port's first beat, and the first
      // after its tower stopped counting this terminal, it is read again now, not at its next turn.
      const already = counted?.port === beaten && at - counted.at < WATCHING_MS;
      counted = { port: beaten, at };
      if (already) return undefined;
      lastHealth = -Infinity;
      return refresh();
    }).catch(() => {}));
  }

  /** Someone is at the keyboard (a key, the window back in focus): the away recap once, and presence. */
  function active(at) {
    if (awayMs > 0 && at - lastActivity >= awayMs) {
      screen.print(awayRows(awayDigest(told, { since: lastActivity }), at - lastActivity));
    }
    lastActivity = Math.max(lastActivity, at);
    if (now() - lastPresence >= PRESENCE_EVERY_MS) presence();
  }

  // ── focus
  function setFocus(id) {
    if (!id || id === focus || !entryOf(id)) return;
    const before = followed.get(focus);
    if (before) before.lookedAt = now();
    focus = id;
    const f = followed.get(id);
    const label = labelOf(id);
    const lines = f?.view ? recap(f.view, { since: f.lookedAt ?? -Infinity }).flatMap((b) => linesOf(b)) : [];
    // What happened in it since the human last looked (sinceWords: counts only, the one baseline, D65).
    const since = sinceWords(rowById.get(id)?.since ?? null);
    const sinceLines = since ? wrapGroups(since, Math.max(20, screen.size().cols - 1), { first: [['bold', t('since.h')], ['dim', ' · ']] }) : [];
    screen.print([[['bold', t(lines.length ? 'ck.recap' : 'ck.recap.quiet', { label })]], ...sinceLines, ...lines]);
    if (f) f.key = null;      // read again at the focus's depth
  }
  function cycle(d) {
    const list = fleet.entries;
    if (!list.length) return;
    const i = list.findIndex((e) => e.id === focus);
    setFocus(list[(Math.max(0, i) + d + list.length) % list.length].id);
  }

  // ── editors (D34)
  function openEditor(kind, { prefill = null, sid = undefined, resolve = null } = {}) {
    if (port.mode === 'read-only') { setHint(can().why === 'unattached' ? cantText() : t('ck.ro.write')); resolve?.(null); return; }
    const target = kind === 'memoAll' ? null : sid === undefined ? focus : sid;
    if (kind !== 'memoAll' && !target) { setHint(t('ck.noFocus')); resolve?.(null); return; }
    const dk = `${kind}:${target ?? '*'}`;
    const draft = drafts.get(dk);
    // A resting session's next prompt starts at now (editorWhen, D84): the session as the tower's row says it stands.
    const when = draft?.when ?? editorWhen(kind, target ? rowById.get(target) ?? null : null);
    const ed = createEditor({ prompt: promptOf(kind, when), text: prefill ?? draft?.text ?? '', history: history.get(kind) ?? [], review: { name: 's', ctrl: true } });
    editor = { kind, ed, when, sid: target, dk, opened: ed.text(), resolve };
    // The directions, read as the north star editor opens while the autopilot is on: what its Tab moves to.
    if (kind === 'northStar' && pilotOn) readDirections();
  }
  /**
   * What a person typed in an editor stays as its key's draft; a blank one leaves none. What it holds as it opened
   * (`opened`) is no draft: a text it was filled with and nobody touched — a direction as it stood then — never comes
   * back as the person's (D112). A draft it opened with stays, at the delivery time the editor ends on. A direction's
   * draft keeps the revision its editor was opened on (`openedOn`, directionRefusal).
   */
  function keepDraft(e) {
    const text = e.ed.text();
    if (!text.trim()) drafts.delete(e.dk);
    else if (text !== e.opened || drafts.get(e.dk)?.text === text) drafts.set(e.dk, { text, when: e.when, ...(e.kind === 'direction' ? { openedOn: e.openedOn } : {}) });
  }
  function closeEditor({ keep = true, value = null } = {}) {
    const e = editor;
    if (!e) return;
    editor = null;
    // A word said beside a direction's revision is about saving that editor again: it goes with it.
    if (hint?.beside) hint = null;
    if (keep && EDITORS[e.kind]?.send) keepDraft(e);
    e.resolve?.(value);
    screen.caret(null);
  }
  /**
   * Reads the directions again while the autopilot is on (null: off, or none). `then` runs once they are here, and
   * `failed` with why where they could not be read. Nothing is read while it is off.
   */
  function readDirections(then = null, failed = null) {
    if (!pilotOn) return;
    track(port.directions().then((d) => {
      if (stopped || !pilotOn) return;
      directionsSeen = d ?? null;
      then?.();
      redraw();
    }, (err) => {
      if (stopped || !failed) return;
      failed(err);
      redraw();
    }).catch(() => {}));
  }
  /** Where a direction of `scope` goes for a session, by the directions read and the account its row is in. */
  function targetOf(sid, scope) { return directionTarget(directionsSeen, sid, scope, { partition: rowById.get(sid)?.partition ?? null }); }
  /** The direction a direction's editor was made from, as a target reads it: what row B shows and a save names. */
  const seenOf = (target) => ({ rev: target.rev, text: target.text, by: target.by, shown: target.shown });
  /** The scope a direction's editor writes: its account's whole direction, or one project's. */
  const dirScope = (e) => `${e.partition}\n${e.scope}\n${e.project ?? ''}`;
  /** The window's width: row B's, by which a notice says whether it holds a direction whole. */
  const widthNow = () => screen?.size().cols ?? 80;
  /**
   * Why a direction's editor may not save over the revision it names (`seen`), or null: `{ text }`, said as a hint, or
   * `{ text, beside: true }`, said in row B after the revision. The cockpit writes a direction over a revision only when
   * the person had its whole text in front of them here: the editor, or the one its draft was typed in, was opened on
   * that revision and filled with its text (`openedOn`) — or opened empty on one only shown, whose text the cockpit
   * never shows, so that what is saved is the person's new text, while it is still only shown: confirmed since (`led`),
   * it leads, and that exception no longer holds —, or row B drew the whole of it as it was painted (`painted`,
   * rowBDrew). Not even then over one a refusal read again whose whole text row B could not hold: no editor of that
   * scope writes over it from here, not one opened on it after Tab, Esc or in another session, until row B has drawn it
   * whole — said as that refusal said it, changed elsewhere or confirmed meanwhile (`led`). Refused, it is read whole,
   * and written over, on the page (staleWords, ledWords); one row B holds whole but has not drawn yet — a hint stood in
   * its place — is drawn there now, with the word that saving again writes over it. What was typed stays (D112).
   */
  function directionRefusal(e) {
    if (e?.kind !== 'direction' || !e.seen) return null;
    const scope = dirScope(e);
    const same = (r) => !!r && r.rev === e.seen.rev && r.text === e.seen.text;
    const led = same(e.openedOn) && e.openedOn.shown === true && e.seen.shown !== true;
    const words = (confirmed = led) => ({ text: confirmed ? ledWords(e.seen, { cols: widthNow() }) : staleWords(e.seen, { cols: widthNow() }) });
    const reread = rereadUnshown.get(scope);
    if (same(reread)) return words(led || reread.led === true);
    if (same(e.openedOn) && !led) return null;
    if (!Number.isSafeInteger(e.seen.rev) || e.seen.rev < 1) return null;
    if (same(painted.get(scope))) return null;
    return rowBHolds(e.seen, widthNow()) ? { text: t('ck.dir.look'), beside: true } : words();
  }
  /** A direction's save refused here, said as directionRefusal says it. */
  const sayRefused = (r) => setHint(r.text, { beside: r.beside === true });
  /**
   * The direction a direction's editor names, read again (`read`, as directionTarget reads it): row B shows it and the
   * next save names it. Whose whole text row B cannot hold is one no editor of the scope writes over from here
   * (rereadUnshown), with whether it was read again because it was confirmed meanwhile (`led`) or changed. A save asked
   * for meanwhile named what was read before: its code goes, and the person asks again once row B and the notice show
   * what it would write over.
   */
  function seeAgain(e, read, { led = false } = {}) {
    const was = e.seen;
    e.seen = seenOf(read);
    if (e.seen.rev < 1 || rowBHolds(e.seen, widthNow())) rereadUnshown.delete(dirScope(e));
    else rereadUnshown.set(dirScope(e), { rev: e.seen.rev, text: e.seen.text, led });
    if ((was.rev !== e.seen.rev || was.text !== e.seen.text) && keys.confirm?.id === 'edit.send') keys = { ...keys, confirm: null };
  }
  /** The north star editor of the session an editor was for, from its draft: what was typed stays as its own draft. */
  function toNorthStar(e) {
    keepDraft(e);
    const dk = `northStar:${e.sid}`;
    const ed = createEditor({ prompt: promptOf('northStar', null), text: drafts.get(dk)?.text ?? '', history: history.get('northStar') ?? [], review: { name: 's', ctrl: true } });
    editor = { kind: 'northStar', ed, when: null, sid: e.sid, dk, opened: ed.text(), resolve: e.resolve };
  }
  /**
   * Tab in the north star editor or a direction's, while the autopilot is on (D34): the next scope — the session's (the
   * north star), its project's direction, its account's whole one — that the directions read list the session under,
   * and back to the session's. What was typed stays as the draft of the scope it was typed in, as closing the editor
   * keeps it (keepDraft: never the text it opened with, untouched); the next editor starts from its own draft, else
   * from its direction as read (revision 0 and nothing where there is none yet) — empty for one only shown (read from
   * disk, confirmed by nobody): that text leads only once a person confirms it with the whole of it on screen, on the
   * page, and a save from here is what the person typed (D112).
   * It keeps the direction it was made from (`seen`: revision, text, who wrote it, whether it is only shown), which row B
   * shows and a save names, and the revision it was opened on (`openedOn`: its revision, its text, and whether it was
   * only shown then): that one where it starts from it, else the one its draft's editor was opened on (directionRefusal).
   * Nothing is sent.
   */
  function switchScope() {
    const e = editor;
    const from = e.kind === 'direction' ? e.scope : 'session';
    let scope = nextScope(from);
    let target = null;
    while (scope !== 'session' && !(target = targetOf(e.sid, scope))) scope = nextScope(scope);
    if (scope === from) return;
    // A word said beside a direction's revision is about saving that editor again: it goes with the scope, as on close.
    if (hint?.beside) hint = null;
    if (scope === 'session') { toNorthStar(e); return; }
    keepDraft(e);
    const dk = `direction:${scope}:${e.sid}`;
    const draft = drafts.get(dk);
    const text = draft?.text ?? (target.shown ? '' : target.text);
    const onIt = !draft || (!target.shown && draft.text === target.text);
    const ed = createEditor({ prompt: promptOf('direction', null, { scope, name: target.name }), text, history: history.get('direction') ?? [], review: { name: 's', ctrl: true } });
    editor = { kind: 'direction', scope, partition: target.partition, project: target.project, name: target.name, seen: seenOf(target),
      openedOn: onIt ? { rev: target.rev, text: target.text, shown: target.shown } : draft.openedOn ?? null, sid: e.sid, dk, when: null, ed, opened: ed.text(), resolve: e.resolve };
  }
  function sendEditor() {
    const e = editor;
    if (!e) return;
    const text = e.ed.text();
    const label = labelOf(e.sid);
    let p;
    let sent;
    // Sent now to a session the tower says can be woken, it goes by waking it (D93): the confirm line said so, and its code
    // was the human's word that the question the waiter's Stop asked about was read (D35).
    // What the confirm line said when it opened (e.wake), not what the row says now: the code confirmed that send.
    const wakes = Object.hasOwn(e, 'wake') ? e.wake : editorWakes(e, rowById.get(e.sid) ?? null);
    if (wakes) { p = port.act.directive(e.sid, { text, when: e.when, wake: true, ...(wakes.ack ? { ack: true } : {}) }); sent = t('ck.sent.wake', { label }); }
    else if (e.kind === 'directive' || e.kind === 'next') { p = port.act.directive(e.sid, { text, when: e.when }); sent = t('ck.sent.directive', { label, when: tOr(`f.when.${e.when}`, e.when) }); }
    else if (e.kind === 'memo') { p = port.act.memo(e.sid, text); sent = t('ck.sent.memo', { label }); }
    else if (e.kind === 'memoAll') { p = port.act.memo('*', text); sent = t('ck.sent.memoAll'); }
    else if (e.kind === 'northStar') { p = port.act.pin(e.sid, text); sent = t('ck.sent.northStar', { label }); }
    else if (e.kind === 'direction') {
      // No blank direction is ever sent: the keymap asks for no code for one, and none is sent here either. Nor one over a
      // revision whose whole text the person never had in front of them here (directionRefusal): no code, and none sent.
      if (!text.trim()) { setHint(t('key.hint.empty')); return; }
      const refused = directionRefusal(e);
      if (refused) { sayRefused(refused); return; }
      if (directionsSaving.has(e.dk)) { setHint(t('ck.dir.saving')); return; }
      directionsSaving.add(e.dk);
      // Over a revision only shown, the empty editor's word holds only while it still is: the save says so (`shown`), and
      // the tower refuses it once that revision was confirmed meanwhile (409 direction_led) — the cockpit hears nothing of
      // a confirmation on the page.
      const body = { partition: e.partition, scope: e.scope, ...(e.project ? { project: e.project } : {}), text, rev: e.seen.rev, ...(e.seen.shown === true ? { shown: true } : {}) };
      p = port.act.direction(body);
      sent = t('ck.sent.direction', { scope: scopeWord(e.scope, e.name) });
    } else return;
    const sentDone = () => { if (e.kind === 'direction') directionsSaving.delete(e.dk); };
    track(p.then((item) => {
      sentDone();
      drafts.delete(e.dk);
      // What the tower saved is what the scope now shows, whatever editor Tab has moved to meanwhile.
      if (e.kind === 'direction' && pilotOn) directionsSeen = withDirection(directionsSeen, e, item);
      const h = history.get(e.kind) ?? [];
      h.push(text);
      history.set(e.kind, h.slice(-50));
      if (editor === e) closeEditor({ keep: false, value: item });
      else e.resolve?.(item);
      if (e.sid) dirty.add(e.sid);
      setHint(sent);
      redraw();
    }, (err) => {
      sentDone();
      // Confirmed meanwhile — it leads now —, the save of the empty editor over it refused: said at once, as the
      // cockpit's own refusals of a direction are — the revision the save named is no longer only shown, so row B shows it
      // as one that leads and the next save says nothing of the exception — and the words point to the page where row B
      // cannot hold it (D112). Then the directions are read again: still that revision and text, the same words; another
      // written meanwhile, the words of a change, who wrote it, as a stale refusal says them; not read, the refusal and
      // its reason. What was typed stays.
      if (e.kind === 'direction' && err?.code === 'direction_led') {
        const was = e.seen;
        seeAgain(e, { ...was, shown: false }, { led: true });
        setHint(ledWords(e.seen, { cols: widthNow() }));
        readDirections(() => {
          const read = targetOf(e.sid, e.scope);
          if (!read) { setHint(t('ck.dir.gone')); return; }
          const same = read.rev === was.rev && read.text === was.text;
          seeAgain(e, read, { led: same });
          setHint(same ? ledWords(e.seen, { cols: widthNow() }) : staleWords(e.seen, { cols: widthNow() }));
        }, () => setHint(t('ck.failed', { why: refusalOf(err, String, rowById.get(e.sid) ?? null) })));
        redraw();
        return;
      }
      setHint(t('ck.failed', { why: refusalOf(err, String, rowById.get(e.sid) ?? null) }));
      // Changed elsewhere since it was read: the directions are read again, and what it is now — its revision, its text,
      // who wrote it — is what row B shows and the next save names, together; the notice says so. What was typed stays.
      // One whose whole text row B cannot show is not written over from here (directionRefusal): the notice says so.
      if (e.kind === 'direction' && err?.code === 'stale') {
        readDirections(() => {
          const read = targetOf(e.sid, e.scope);
          if (!read) return;
          seeAgain(e, read);
          setHint(staleWords(e.seen, { cols: widthNow() }));
        });
      }
      redraw();
    }));
  }

  // ── the ticket a person types to attach again (A)
  function wantsAttach(k, at) {
    if (k.text !== 'A' || k.ctrl || k.meta || k.paste || k.burst || editor || overlay || keys.locked || keys.confirm || menu) return false;
    if (can().act) return false;
    if (at - keys.lastPrintable < QUIET_ACT_MS) return false;
    return true;
  }
  function attachAgain() {
    if (port.mode === 'host') {
      port.reattach();
      screen.print([[['green', t('ck.reattached')]]]);
      presence();
      return;
    }
    // The tower that runs for the state directory now: after a restart, not the one this cockpit was attached to.
    const rec = findTower(state);
    const base = rec?.base ?? (port.mode === 'attach' ? port.base : null);
    if (!base) { setHint(noTower()); return; }
    editor = { kind: 'ticket', ed: createEditor({ prompt: promptOf('ticket'), echo: false, max: 4096 }), when: null, sid: null, dk: 'ticket', base, tower: rec };
  }
  function ticketKey(k) {
    const e = editor;
    if ((k.ctrl && k.name === 'c') || (k.name === 'escape' && !k.meta)) { closeEditor({ keep: false }); return; }
    if (!(k.name === 'return' && !k.paste)) { e.ed.key(k); return; }
    const ticket = parseTicket(e.ed.text());
    closeEditor({ keep: false });
    if (!ticket) { setHint(t('ck.ticket.none')); return; }
    track(claimTicket(e.base, ticket).then((claimed) => {
      if (stopped) return;
      const old = port;
      port = attachPort({ base: e.base, kind: claimed.kind, credential: claimed.credential, token: claimed.token, label: claimed.label ?? '', stream: tickMs > 0,
        tower: e.tower ? { pid: e.tower.pid, port: e.tower.port } : null, find: () => findTower(state) });
      wire(port);
      if (old.mode === 'attach') { try { old.close(); } catch { /* already closed */ } }
      screen.print([[['green', claimed.kind === 'page' ? t('ck.ticket.page') : t('ck.attached', { label: claimed.label ?? '' })]]]);
      presence();
      redraw();
    }, (err) => { setHint(t('ck.ticket.refused', { why: refusalOf(err) })); redraw(); }));
  }

  // ── the copy menu (y): OSC 52 only
  function copyKey(k) {
    menu = null;
    const f = followed.get(focus);
    const pick = k.text && !k.ctrl && !k.meta ? k.text : '';
    let what;
    let text = null;
    let item = null;
    if (pick === 'r') {
      what = t('ck.copy.resume');
      const r = f?.resume;
      if (r?.cwd && focus) text = resumeLine({ cwd: r.cwd, id: focus }, shellOf({ platform: process.platform, cwd: r.cwd })).text;
      else if (focus) text = `claude --resume ${focus}`;
    } else if (pick === 'l') {
      // The story keeps a report's first part (session.js): what is copied is what it keeps, and the hint says when that
      // is the first part of a longer report rather than the report — the transcript is not read again for the rest.
      const report = lastReport(f?.view?.story);
      text = report?.text ?? null;
      what = report?.cut ? t('ck.copy.reportCut') : t('ck.copy.report');
    } else if (pick === 'h') {
      what = t('ck.copy.held');
      item = (f?.view?.directives ?? []).filter((d) => d.status === 'held' || (d.when === 'hold' && (d.status === 'pending' || d.status === 'copied'))).at(-1) ?? null;
      text = item?.text ?? null;
    } else return;
    if (!text) { setHint(t('ck.copy.none', { what })); return; }
    // The report (model text) and a held directive go through the queue's own check: a paste must not read them as more
    // than they say. The refusal is in the cockpit's words, which name where the cockpit shows the text.
    if (pick !== 'r') {
      const refused = pasteRefusal(text, t('ck.copy.control', { where: pick === 'l' ? t('ck.copy.where.report') : t('ck.copy.where.held') }));
      if (refused) { setHint(refused); return; }
    }
    if (!screen.copy(text)) { setHint(t('ck.copy.failed')); return; }
    setHint(t('ck.copy.done', { what }));
    if (!item || item.status === 'copied') return;
    // As the page does: the item is marked copied at the door, with the revision this cockpit saw. No hook hands it out
    // any more, and the human's prompt with these words is then seen as its delivery (desk observePrompts()).
    const sid = focus;
    if (!can().act) { setHint(t('ck.copy.unmarked', { why: tOr(`ck.why.${can().why}.short`, String(can().why ?? '')) })); return; }
    track(port.act.copied(sid, item.id, item.rev).then(() => { dirty.add(sid); setHint(t('ck.copy.marked')); redraw(); },
      (err) => { setHint(t('ck.copy.unmarked', { why: refusalOf(err) })); redraw(); }));
  }

  // ── overlays
  /**
   * A window's ctx. confirm() asks only for the window on screen, and never over a confirm line another act waits on
   * (the window's own earlier one it may replace): otherwise it answers false at once and nothing is asked.
   */
  const overlayCtx = (id) => {
    const c = {
      get port() { return port; },
      focus: () => focus,
      now,
      t,
      close: () => { if (overlay?.id === id) closeOverlay(); },
      shown: () => overlay?.ctx === c && !stopped,
      // A direction is never a window's to open: it is reached from the north star, by Tab, which knows its target.
      edit: (prefill, kind) => new Promise((resolve) => {
        const as = overlayEditor(kind);
        if (!as) { resolve(null); return; }
        closeOverlay(); openEditor(as, { prefill, resolve }); redraw();
      }),
      confirm: (cid, text, parts = null) => new Promise((resolve) => {
        const waiting = pending(keys, now());
        if (!c.shown() || editor || (waiting && asked?.by !== c)) { resolve(false); return; }
        asked?.resolve(false);
        const r = ask(keys, cid, { now: now() });
        keys = r.s;
        asked = { id: cid, text: String(text ?? ''), parts: parts && typeof parts === 'object' ? parts : null, resolve, by: c };
        redraw();
      }),
      setFocus: (sid) => setFocus(sid),
      sessions: () => fleet.entries.map((e) => ({ ...e, row: rowById.get(e.id) ?? null })),
      copy: (text) => screen.copy(String(text ?? '')),
      redraw: () => redraw(),
      track: (p) => track(p),
      can: () => can(),
      assist: () => assistInfo,
      kept: (key) => keptOf(key),
      watchAssist: (sid, runId, o) => watchAssist(sid, runId, o),
      lastAssist: (sid) => assistLast.get(sid) ?? null,
      assistLost: (runId) => assistLost.has(runId),
      label: (sid) => labelOf(sid),
      policyFile: () => state.configFile(),
      // The terminal hands a link to Windows to open: the cockpit runs on Windows, or in WSL (files.js linkFor).
      windows: process.platform === 'win32' || !!process.env.WSL_DISTRO_NAME,
    };
    return c;
  };
  function openOverlay(id, at) {
    if (id === 'approval') {
      if (port.mode === 'read-only') { setHint(t('ck.ro.approval')); return; }
      if (!can().act) { setHint(cantText()); return; }
      overlay = { id, win };
      win.open(at);
      // What allow does is read again as the window opens: the policy may have changed since the last health.
      track(health({ opening: true }));
    } else {
      const make = overlayFor(id === 'help' ? 'overlay.help' : `overlay.${id}`);
      if (!make) { setHint(t('ck.overlay.missing', { name: tOr(`key.overlay.${id}`, id) })); return; }
      const c = overlayCtx(id);
      overlay = { id, win: make(c), ctx: c };
    }
    screen.overlay.open();
    drawOverlay();
  }
  function closeOverlay() {
    if (!overlay) return;
    if (editor?.kind === 'reason') closeEditor({ keep: false });
    if (overlay.id === 'approval') win.close();
    overlay = null;
    if (asked) { asked.resolve(false); asked = null; keys = { ...keys, confirm: null }; }
    screen.overlay.close();
  }
  function drawOverlay() {
    if (!overlay || stopped) return;
    const at = now();
    const { cols, rows } = screen.size();
    const line = lineNow(at, cols);
    const bottom = line ? lineOf({ ...model(at, cols), line }, { cols, now: at }) : null;
    // The last row is row C's whether or not it says something now: an editor, a confirm line or a hint coming and going
    // does not change the window's size (the approval window settles again on a new size, and lets go of what was armed).
    const room = Math.max(1, rows - 1);
    let body;
    try { body = overlay.win.render({ cols, rows: room }) ?? []; } catch (err) { body = [[['red', String(err?.message ?? err)]]]; }
    body = body.slice(0, room);
    const all = bottom ? [...body, ...Array(Math.max(0, room - body.length)).fill(''), bottom] : body;
    const caret = line?.kind === 'editor' && Number.isFinite(line.caret) ? { row: rows - 1, col: line.caret } : null;
    screen.overlay.draw(all, { caret });
  }

  // ── row C and the footer
  /** What row C says now, before the live line: the lock, a confirm line, the editor, the copy menu, a hint. */
  function lineNow(at, cols) {
    const p = pending(keys, at);
    if (keys.locked && !editor) return { kind: 'lock' };
    if (p) {
      // A window that quotes a text gives its words in parts too, so row C cuts the quote, not the line count (C10).
      const what = asked && asked.id === p.id ? asked.parts ?? asked.text
        : whatOf(p.id, { entry: entryOf(p.id === 'approve.page' ? win.current()?.sessionId : editor?.sid ?? focus), editor, host: port.mode === 'host',
          approvals: approvals.length, queued: allRows.reduce((n, r) => n + (Number(r.directivesPending) || 0), 0), session: rowById.get(editor?.sid ?? focus) ?? null });
      return { kind: 'confirm', what, code: p.code, ready: p.ready, entered: p.entered, wait: p.wait, left: p.left };
    }
    if (editor) { const r = editor.ed.render(cols); return { kind: 'editor', pieces: r.pieces, caret: r.caret }; }
    if (menu) return { kind: 'menu', pieces: [['bold', t('ck.copy.menu')]] };
    if (hint && hint.until > at) return { kind: 'hint', text: hint.text };
    return null;
  }
  function model(at, cols) {
    const line = lineNow(at, cols);
    // A hint stands in row B's place while an editor is open; one said beside a direction's revision follows it instead.
    const hinted = !!editor && !!hint && hint.until > at;
    const busyHint = hinted && !hint.beside ? [['yellow', hint.text]] : null;
    // The north star says Tab moves it through the scopes only where the directions read list its session's account.
    const scopes = editor?.kind === 'northStar' && pilotOn && targetOf(editor.sid, 'all') !== null;
    const deliver = editor && EDITORS[editor.kind]?.send ? busyHint ?? deliverOf(editor.kind, editor.when, entryOf(editor.sid),
      { session: editor.sid ? rowById.get(editor.sid) ?? null : null, now: at, scope: editor.scope ?? null, name: editor.name ?? null, scopes, seen: editor.seen ?? null, unfound,
        note: hinted && hint.beside ? hint.text : null }) : busyHint;
    return {
      fleet, focus, approvals, live: followed.get(focus)?.live ?? null, queued: Number(rowById.get(focus)?.directivesPending) || 0,
      compaction: rowById.get(focus)?.context?.compaction ?? null,
      stop: rowById.get(focus)?.stop ?? null, stopNote: rowById.get(focus)?.stopNote ?? null,
      watchers, you, gate, unfound, can: can(), line, deliver,
      // The editor's keys: Tab moves the scope in a direction's editor, and in the north star's while it may.
      scopeKeys: editor?.kind === 'direction' || scopes, ticket: editor?.kind === 'ticket',
    };
  }
  function footerNow(at) {
    const { cols, rows } = screen.size();
    const m = model(at, cols);
    if (!footerOn) return { rows: [lineOf(m, { cols, now: at })], line: m.line };
    const out = footerRows(m, { cols, rows, now: at });
    // The caret stands on the footer's last row: with the editor open, the key hints go above it.
    if (m.line?.kind === 'editor' && rows >= FOOTER_HINT_ROWS && out.length >= 2) out.splice(out.length - 2, 2, out.at(-1), out.at(-2));
    return { rows: out, line: m.line };
  }
  /**
   * What row B drew for a direction's editor as the footer is painted (`rows`, as footerNow gives them): the revision
   * whose whole text it drew (rowBDrew), kept by the editor's scope, or none for that scope where it drew less; and a
   * stale refusal's re-read it drew whole is no longer one it could not hold (rereadUnshown). Only a paint where row B is
   * that editor's row counts: one with a hint or the confirm line in its place, an overlay, a footer of one row
   * (footer: false) or a window too short for row B draws nothing of it, and leaves what was drawn before as it was.
   */
  function notePainted(rows, line, at) {
    hintPainted = !!hint && hint.until > at;
    const e = editor;
    if (e?.kind !== 'direction' || !e.seen || overlay || !footerOn || line?.kind !== 'editor') return;
    if (hintPainted && !hint.beside) return;
    const b = approvals.length ? 1 : 0;
    if (b >= Math.min(4, screen.size().rows - 2)) return;
    const scope = dirScope(e);
    if (!rowBDrew(rows[b], e.seen)) { painted.delete(scope); return; }
    painted.set(scope, { rev: e.seen.rev, text: e.seen.text });
    const r = rereadUnshown.get(scope);
    if (r && r.rev === e.seen.rev && r.text === e.seen.text) rereadUnshown.delete(scope);
  }
  function redraw() {
    if (stopped || !screen) return;
    const at = now();
    if (overlay) drawOverlay();
    const { rows, line } = footerNow(at);
    notePainted(rows, line, at);
    screen.footer(rows);
    screen.caret(!overlay && line?.kind === 'editor' && Number.isFinite(line.caret) ? line.caret : null);
    const p = pending(keys, at);
    if (p && !p.ready) soon(p.wait + 20);
    const st = win.state();
    if (overlay?.id === 'approval' && st.armed && st.code === null && st.wait > 0) soon(st.wait + 20);
  }

  // ── keys
  function press(k) {
    if (stopped || !k) return;
    const at = Number.isFinite(k.at) ? k.at : now();
    const k2 = Number.isFinite(k.at) ? k : { ...k, at };
    // What the screen shows at a key is what it shows at that moment: a hint gone by then is gone from it — the timer
    // that takes it away (soon) has painted that, or would have —, so it is painted again before the key is taken.
    if (hintPainted && !(hint && hint.until > at)) redraw();
    active(at);
    if (editor?.kind === 'ticket') { ticketKey(k2); redraw(); return; }
    if (menu) { copyKey(k2); redraw(); return; }
    if (wantsAttach(k2, at)) { keys = { ...keys, lastPrintable: at, lastAny: at }; attachAgain(); redraw(); return; }
    const mode = editor ? 'edit' : overlay ? 'overlay' : 'normal';
    const isApproval = overlay?.id === 'approval';
    const r = step(keys, k2, { now: at, mode, overlay: isApproval ? 'approval' : overlay?.id ?? null, editorText: editor?.ed.text() ?? '', editor: editor?.kind ?? null, armed: isApproval && !editor ? win.armed() : false,
      searching: !isApproval && !!overlay?.win?.searching?.() });
    keys = r.s;
    const out = r.out;
    if (asked && !keys.confirm && out?.kind !== 'act') { asked.resolve(false); asked = null; }
    if (isApproval && !editor && out?.kind !== 'confirm' && out?.kind !== 'act') {
      const res = win.key(k2, out) ?? {};
      if (out?.kind === 'hint') setHint(tOr(`key.hint.${out.id}`, out.id));
      if (res.close) closeOverlay();
      else if (res.edit === 'reason') {
        const card = win.current();
        editor = { kind: 'reason', ed: createEditor({ prompt: promptOf('reason'), text: res.text ?? '', max: 500 }), when: null, sid: card?.sessionId ?? null, dk: 'reason' };
      }
      redraw();
      return;
    }
    handle(out, k2, at);
    redraw();
  }

  function handle(out, k, at) {
    if (!out) return;
    switch (out.kind) {
      case 'lock': return;
      case 'hint': setHint(tOr(`key.hint.${out.id}`, out.id)); return;
      case 'confirm': {
        if (out.entered) return;
        if (asked && asked.id === out.id) return;
        const refuse = (text) => { keys = { ...keys, confirm: null }; setHint(text); };
        // b: the brief window, which shows what would be sent before it asks its own code (overlays/brief.js). Off,
        // read-only or cut off, the window says why and how to turn it on.
        if (out.id === 'brief') {
          keys = { ...keys, confirm: null };
          if (!focus) return setHint(t('ck.noFocus'));
          return openOverlay('brief', at);
        }
        if (NEEDS_ACT.has(out.id) && !can().act) return refuse(cantText());
        // Whether the editor's send wakes the session is decided as its confirm line opens: the code confirms that.
        if (out.id === 'edit.send' && editor) editor.wake = editorWakes(editor, rowById.get(editor.sid) ?? null);
        // A direction whose save is on its way is not asked to be saved again until the tower answers it.
        if (out.id === 'edit.send' && editor?.kind === 'direction' && directionsSaving.has(editor.dk)) return refuse(t('ck.dir.saving'));
        // Nor one over a revision whose whole text the person never had in front of them here: refused here, before any code.
        const unshown = out.id === 'edit.send' ? directionRefusal(editor) : null;
        if (unshown) { keys = { ...keys, confirm: null }; return sayRefused(unshown); }
        if (MINTS.has(out.id) && !can().tickets) return refuse(t('ck.cant.tickets'));
        if ((out.id === 'seen' || out.id === 'page' || out.id === 'session.stop') && !focus) return refuse(t('ck.noFocus'));
        // X where no stop can reach (D85): why, in the page's words, and no confirm line.
        if (out.id === 'session.stop') { const why = stopRefusal(rowById.get(focus) ?? null); if (why) return refuse(why); }
        // t where the page would draw no link to reopen the session (D89, lesson 7): why, and no confirm line.
        if (out.id === 'session.open') { const why = openRefusal(focus ? rowById.get(focus) ?? null : null, launchInfo, openFrom()); if (why) return refuse(why); }
        return;
      }
      case 'act': return act(out.id);
      case 'edit':
        if (editor) {
          editor.ed.key(k);
          if (editor.kind === 'reason') win.typed(at);
        } else if (overlay && overlay.id !== 'approval') overlay.win.key(k);
        return;
      case 'command': return command(out.id, out.arg, at);
      default:
    }
  }

  function command(id, arg, at) {
    switch (id) {
      case 'focus.next': return cycle(1);
      case 'focus.prev': return cycle(-1);
      case 'focus.badge': return setFocus(fleet.entries.find((e) => e.badge === arg)?.id ?? null);
      case 'focus.urgent': return setFocus(fleet.top);
      case 'filter': filterOn = !filterOn; return setHint(t(filterOn ? 'ck.filter.on' : 'ck.filter.off'));
      case 'overlay.close': return closeOverlay();
      case 'repaint': screen.repaint(); return drawOverlay();
      case 'copy': menu = 'copy'; return undefined;
      case 'edit.when':
        // While the autopilot is on, the north star editor's Tab moves through the direction's scopes; off, it does nothing
        // there, and takes a direction's editor back to the north star (as it does with no directions read).
        if (editor?.kind === 'direction' && (!pilotOn || !directionsSeen)) toNorthStar(editor);
        else if (editor && (editor.kind === 'northStar' || editor.kind === 'direction') && pilotOn && directionsSeen) switchScope();
        else if (editor && (editor.kind === 'directive' || editor.kind === 'next')) {
          const text = editor.ed.text();
          editor.when = nextWhen(editor.when);
          editor.ed = createEditor({ prompt: promptOf(editor.kind, editor.when), text, history: history.get(editor.kind) ?? [] });
        }
        return undefined;
      case 'edit.close': return closeEditor({ keep: true });
      case 'approve.denyNote': {
        const text = editor?.ed.text() ?? '';
        closeEditor({ keep: false });
        // Written while the approval policy changed: the reason is kept with its card, deny is not armed, and the hint says why.
        if (win.reason(text, at)?.refused === 'policy') setHint(t('ck.approval.policy.reason'));
        return undefined;
      }
      default:
        if (EDITOR_OF[id]) return openEditor(EDITOR_OF[id]);
        if (id.startsWith('overlay.')) return openOverlay(id.slice('overlay.'.length), at);
        return undefined;
    }
  }

  function act(id) {
    if (asked && asked.id === id) { const a = asked; asked = null; a.resolve(true); return; }
    const sid = focus;
    const label = labelOf(sid);
    const fail = (err) => { setHint(t('ck.failed', { why: refusalOf(err) })); redraw(); };
    switch (id) {
      case 'edit.send': return sendEditor();
      case 'quit': stop(); return undefined;
      case 'seen': track(port.act.seen(sid).then(() => { dirty.add(sid); setHint(t('ck.sent.seen', { label })); redraw(); }, fail)); return undefined;
      case 'session.stop': track(port.act.stop(sid).then(() => { dirty.add(sid); setHint(t('ck.sent.stop', { label })); redraw(); }, fail)); return undefined;
      case 'session.open': {
        // Asked again as the code came: the session may have changed since the confirm line opened.
        const row = rowById.get(sid) ?? null;
        const why = openRefusal(row, launchInfo, openFrom());
        if (why) { setHint(why); return undefined; }
        // The link goes to the system's launcher (src/cli/browser.js, which reaches Claude Code's handler the same way),
        // in the folder the page's link opens (reopenOf: the row's resume.cwd, D46).
        const link = reopenOf(row);
        setHint(link.url && launch(link.url) ? t('ck.sent.open', { label }) : t('ck.page.failed'));
        return undefined;
      }
      case 'page': case 'approve.page': {
        const target = id === 'approve.page' ? win.current()?.sessionId ?? sid : sid;
        const name = labelOf(target);
        // A launcher ticket: the link sits in the launcher's argv, where it may be read, so it lives LAUNCHER_TICKET_MS (D32).
        track(port.act.ticket('page', { next: `/s/${encodeURIComponent(target)}`, launcher: true }).then((res) => {
          // The link carries a one-time ticket: it goes to the browser's launcher and nowhere else.
          const ok = typeof res?.link === 'string' && launch(res.link);
          setHint(ok ? t('ck.sent.page', { label: name }) : t('ck.page.failed'));
          redraw();
        }, fail));
        return undefined;
      }
      case 'policy.ack': track(port.act.ackPolicy().then(() => { policyTold = false; setHint(t('ck.sent.policy')); redraw(); }, fail)); return undefined;
      case 'ticket': track(port.act.ticket('terminal', {}).then((res) => showTicket(res), fail)); return undefined;
      default: return undefined;
    }
  }

  /**
   * T: a ticket for another terminal, on the alternate screen only — it never reaches the scrollback. What the window says
   * is wrapped at its width by words, and its key row fits by whole items with y and Esc kept (hints.js), as every
   * window's does. A window too low for it all keeps first what it is for: its key row, last, and the ticket. What
   * gives way, in order: the blank rows, what closing does, how long the ticket lasts, the instructions from their end,
   * the title, and what y did. The rows that stay keep their order.
   */
  function showTicket(res) {
    if (stopped || typeof res?.ticket !== 'string') return;
    let copied = null;
    const ticketWin = {
      title: () => t('ck.tk.title'),
      render: ({ cols = 80, rows = 24 } = {}) => {
        const width = Math.max(8, Math.floor(Number(cols) || 80) - 1);
        const said = (style, text) => wrap(text, width, { even: true }).map((line) => [[style, line]]);
        // Each part with how long it stays (higher stays longer); a part's later rows go before its earlier ones.
        const parts = [
          { keep: 3, rows: [[['bold', t('ck.tk.title')]]] },
          { keep: 2, rows: said('', t('ck.tk.body')) },
          { keep: 6, rows: [[['bold yellow', `  ${res.ticket}`]]] },
          { keep: 1, rows: Number.isFinite(res.expiresAt) ? said('dim', t('ck.tk.until', { time: hhmm(res.expiresAt) })) : [] },
          { keep: 4, rows: copied === null ? [] : said(copied ? 'green' : 'yellow', copied ? t('ck.copy.done', { what: t('ck.tk.title') }) : t('ck.copy.failed')) },
          { keep: 0, rows: said('dim', t('ck.tk.gone')) },
        ].filter((part) => part.rows.length);
        const keys = [['dim', fitHints(t('ck.tk.keys'), width, { kept: new Set(['y', 'Esc']) })]];
        const room = Math.max(1, Math.floor(Number(rows) || 24)) - 1;
        const all = parts.flatMap((part) => part.rows);
        // Blank rows between the parts where everything fits with them, as before.
        if (all.length + parts.length - 1 <= room) return [...parts.flatMap((part, i) => (i ? [[], ...part.rows] : part.rows)), keys].map((row) => fitRow(row, cols));
        const ranked = parts.flatMap((part, p) => part.rows.map((row, i) => ({ p, i, keep: part.keep, row })))
          .sort((a, b) => b.keep - a.keep || a.i - b.i);
        const kept = new Set(ranked.slice(0, Math.max(0, room)));
        return [...ranked.filter((x) => kept.has(x)).sort((a, b) => a.p - b.p || a.i - b.i).map((x) => x.row), keys].map((row) => fitRow(row, cols));
      },
      key(k) {
        if (k.text === 'y' && !k.ctrl && !k.meta && !k.burst && !k.paste) { copied = screen.copy(res.ticket); drawOverlay(); return true; }
        return false;
      },
    };
    if (overlay) closeOverlay();
    overlay = { id: 'ticket', win: ticketWin };
    screen.overlay.open();
    drawOverlay();
  }

  // ── running
  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      const src = await source();
      if (src.mode === 'read-only' && typeof src.tick === 'function') for (const id of await src.tick([...followed.keys()])) dirty.add(id);
      await refresh();
      if (now() - lastActivity <= presenceMinutes * 60_000 && now() - lastPresence >= PRESENCE_EVERY_MS) presence();
      redraw();
    } catch (err) {
      if (!stopped) screen.print([[['red', t('ck.error', { text: String(err?.message ?? err) })]]]);
    } finally { busy = false; }
  }

  /** Stops for good: the keyboard given back, the port closed, a hosted tower stopped, the terminal restored. */
  function stop() {
    stopping ??= (async () => {
      stopped = true;
      clearInterval(timer); clearTimeout(soonTimer);
      for (const off of offs.splice(0)) { try { off(); } catch { /* already gone */ } }
      asked?.resolve(false);
      editor?.resolve?.(null);
      try { await input?.stop(); } catch { /* the keyboard is gone */ }
      try { port.close(); } catch { /* nothing to close */ }
      try { reader?.close(); } catch { /* already closed */ }
      if (tower) await tower.stop().catch(() => {});
      await screen.stop();
      resolveDone();
    })();
    return stopping;
  }
  halt = stop;
  opts.onStop?.(stop);

  const cockpit = {
    get mode() { return port.mode; },
    get port() { return port; },
    get tower() { return tower ?? undefined; },
    done,
    stop,
    press,
    refresh,
    redraw,
    /** One tick of the clock, by hand (tests): a reader reads the transcripts again, then the cockpit looks. */
    tick,
    /** Resolves once nothing is on its way (requests, refreshes, decisions) and the screen has written it all. */
    async settle() {
      while (inflight.size) await Promise.allSettled([...inflight]);
      await screen.flush();
    },
    /** What a person sees and could do now, for tests: the footer as text, the open line, the window, the focus. */
    view() {
      const at = now();
      const { rows, line } = footerNow(at);
      const p = pending(keys, at);
      const st = win.state();
      return {
        mode: port.mode, overlay: overlay?.id ?? null,
        footer: rows.map((r) => r.map((x) => (Array.isArray(x) ? x[1] : x)).join('')),
        confirm: p ? { id: p.id, code: p.code, ready: p.ready, entered: p.entered } : null,
        approval: { armed: st.armed, code: st.code },
        focus, fleet: fleet.entries.map((e) => ({ id: e.id, badge: e.badge, state: e.state, label: e.label })),
        editor: editor ? { kind: editor.kind, text: editor.kind === 'ticket' ? '' : editor.ed.text(), when: editor.when,
          scope: editor.scope ?? (editor.kind === 'northStar' ? 'session' : null) } : null,
        can: { act: can().act, why: can().why ?? null }, line: line?.kind ?? null,
      };
    },
  };

  // A stop that came while the cockpit was being put up (after the ticket prompt, before its own stop was registered).
  if (cancelled) { await stop(); return cockpit; }
  try {
    await health();
    await refresh();
    if (opts.frame) {
      redraw();
      await stop();
      if (unwritten && !readerGone(unwritten, out.fd)) throw unwritten;
      return cockpit;
    }
    if (stopped) return cockpit;      // stopped during that first look: the keyboard is not taken any more
    input = startInput({ inp, out, now, onKey: (k) => press(k), onReply: (r) => screen.reply(r), onFocus: (inFocus) => { win.focus(inFocus, now()); if (inFocus) active(now()); redraw(); } });
    presence();
    redraw();
    if (tickMs > 0) { timer = setInterval(tick, tickMs); }
  } catch (err) {
    await stop().catch(() => {});
    throw err;
  }
  return cockpit;
}

/** A cockpit that was never started (Ctrl+C at the ticket prompt). */
function stoppedCockpit() {
  return { mode: null, port: null, tower: undefined, done: Promise.resolve(), stop: async () => {}, press() {}, refresh: async () => {}, redraw() {}, settle: async () => {}, view: () => null };
}

