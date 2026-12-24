// What came after a person's decision, read from the session's record. How it went on is worked out each time and kept
// nowhere. Two steps on the way are kept with the model of the session: which calls a request can be about (LOOKS), and
// which files the session changed after a directive (FILES).
// callOutcome: how a tool call a person decided on ended. It says how the whole call ended and only where the record says
// so: never that a command in it worked, and where nothing can be told, why.
// afterDirectives: what stands in the record after a directive was read, in its order and never as the directive's doing.
// Pure: the caller hands in the desk's request or stop, the models it has read, and what it knows of the session's
// process. Neither the hook nor the status line loads this module (test/unit/outcome.test.js).
import { decides, isAfter, latestRuns } from './evidence.js';
import { changeKeyOf } from './flow.js';
import { lives, shellOf } from './jobs.js';
import { COMMAND_KEEP } from './session.js';
import { VERIFYING } from './shell.js';
import { HUMAN_SOURCES } from './story.js';
import { NAME_KEEP, asText, clip } from './text.js';
import { SHELL_TOOLS } from './tools.js';

/**
 * How a call ended, the first that holds: it never ran · no result yet, and a live process waits for one · nobody can
 * tell (UNSEEN_WHY) · it was cut off · it ended with an error · its result says only that a subagent, a workflow, an MCP
 * task or a monitor was started in the background: nothing here says how that went · it ended, and the record marks no error.
 */
export const CALL_OUTCOMES = Object.freeze(['notRun', 'open', 'unseen', 'cut', 'failed', 'launched', 'ended']);
/**
 * Why nobody can tell: there is no record of the subagent that made the call · no call that fits was found: the record
 * holds none of the request's id or, for a request without one, none of its text that was issued in the ten minutes
 * before it and had no result yet (an older one, or one that had ended, may stand there) · the request names no call ·
 * its id is another call's · more than one call fits · the call's end was not recorded.
 */
export const UNSEEN_WHY = Object.freeze(['agent', 'no_call', 'no_id', 'mismatch', 'ambiguous', 'no_end']);

/** How long before a request the call it is about can have been issued, where no id says which call that is. */
const ISSUED_WITHIN_MS = 10 * 60_000;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const time = (t, unknown) => (finite(t) ? t : unknown);
const unseen = (why) => ({ what: 'unseen', basis: null, why });

/**
 * Does a process still wait for this call's result? Only while the call has none and the human has not gone on past it
 * (it is still in `pending`), the process that made it lives (jobs.js lives), and a subagent's call only while that
 * subagent works.
 * @param {object} session the model of the session, or the subagent, that made the call
 * @param {{id:string, line?:number|null, startTs?:number|null}} call
 * @param {{alive?:boolean|null, liveSince?:number|null, agentOpen?:boolean}} [process] alive: the session's process lives ·
 *   liveSince: when it started · agentOpen: the subagent that made the call is at work
 */
export function awaited(session, { id, line = null, startTs = null }, { alive = false, liveSince = null, agentOpen = true } = {}) {
  return session.pending.has(id) && agentOpen && lives({ line, startTs }, { alive, liveSince, restart: session.restart ?? null });
}

/** When a call's result was written, or null: it has none, or its record says no time. */
const endedAt = (ev) => (ev.done && finite(ev.t) && finite(ev.ms) ? ev.t + ev.ms : null);
/** The exit code the record says, as a key of its own: a shell's only, and none where the model filled it in. */
const exitOf = (c) => (c && !c.exitUnsaid && finite(c.exit) ? { exit: c.exit } : {});
/** The background shell a call started. One whose result named no task has none: then nothing says how it ends. */
const shellFor = (session, ev) => session.shells.find((sh) => sh.toolUseId === ev.id) ?? { line: ev.l, startTs: ev.t, endTs: null, status: null };

/** The tools whose result comes at once and says only that what they start was started (GROUND-TRUTH §2). */
const LAUNCHERS = new Set(['Workflow', 'Monitor']);

/** What a call came to whose result is no error, a shell's aside: it ended, or its result was only the launch's. */
function doneOf(session, ev) {
  if (LAUNCHERS.has(ev.name) || session.background.some((b) => b.toolUseId === ev.id)) return { what: 'launched' };
  const a = session.agentByTool.get(ev.id);
  if (!a) return { what: 'ended' };
  // The status its own result gave says it (session.js resultStatus). What the row says of the subagent, its notice writes over.
  if (a.resultStatus === 'async_launched') return { what: 'launched' };
  if (a.resultStatus === 'completed') return { what: 'ended' };
  // A result that gave none does not say whether the call waited (a subagent's record of a call of its own has no structured
  // side, GROUND-TRUTH §2), and Claude Code sends one to the background that was not asked to go: only one that asked is
  // known to be there.
  return a.resultStatus === null && a.background ? { what: 'launched' } : unseen('no_end');
}

/** How the call `ev` ended, `c` being its command if a shell made it. */
function endOf(session, ev, c, process) {
  if (ev.denied) return { what: 'notRun' };
  if (!ev.done) return awaited(session, { id: ev.id, line: ev.l, startTs: ev.t }, process) ? { what: 'open' } : unseen('no_end');
  if (c?.background && !ev.err) {
    // Its result was the launch's: how it ended is what jobs.js reads of its notice, a stop or a restart.
    const { status, exit } = shellOf(shellFor(session, ev), { ...process, restart: session.restart ?? null }, session);
    // The notice of a subagent's command enters that subagent's own record, and only while it works (GROUND-TRUTH §2).
    if (status === 'running') return process.agentOpen ? { what: 'open' } : unseen('no_end');
    if (status === 'stopped' || status === 'lost') return { what: 'cut' };
    if (status === 'unknown') return unseen('no_end');
    return status === 'failed' || exit ? { what: 'failed', ...exitOf(c) } : { what: 'ended' };
  }
  if (c?.interrupted) return { what: 'cut' };
  return ev.err ? { what: 'failed', ...exitOf(c) } : doneOf(session, ev);
}

/**
 * What a look for the call of a request found, by the model of the session it was looked for in: the calls that may be it,
 * newest first (`calls`), and how many of the model's events were read for it (`read`). Which events those are never
 * changes — the id, the tool and the time of a call are written once, and events are only ever added —, so the next look
 * reads what was added since and nothing else, for a call the record does not hold too. How a call went is not kept.
 */
const LOOKS = new WeakMap();
/** How many looks of one session are kept, the last asked for: its detail asks for ten. */
const LOOKS_KEPT = 32;
/** What a look is kept by: the id the request names, or its tool and its time (callByText). No tool of a shell begins with "#". */
const lookOf = (request) => (request.toolUseId ? `#${request.toolUseId}` : `${request.tool} ${request.requestedAt}`);

/**
 * Looks for the calls of these requests in a session's record, reading it once for all of them. callOutcome looks for its
 * own request's by itself: this is for a caller that is about to ask it of several.
 * @param {object} session the model of the session that made the calls @param {object[]} requests as callOutcome takes them
 */
export function findCalls(session, requests) {
  const { events } = session;
  let looks = LOOKS.get(session);
  if (!looks) LOOKS.set(session, looks = new Map());
  const behind = [];
  for (const request of requests) {
    if (!hasCall(request) || !(request.toolUseId || SHELL_TOOLS.has(request.tool))) continue;
    const key = lookOf(request);
    const look = looks.get(key) ?? { read: 0, calls: [] };
    looks.delete(key);
    looks.set(key, look);
    if (look.read < events.length && !behind.some((x) => x.look === look)) behind.push({ look, request, added: [], over: false });
  }
  for (const key of looks.keys()) { if (looks.size <= LOOKS_KEPT) break; looks.delete(key); }
  const from = Math.min(...behind.map((x) => x.look.read));
  for (let i = events.length - 1; i >= from; i -= 1) {
    const ev = events[i];
    if (ev.k !== 'U') continue;
    let over = true;
    for (const x of behind) {
      if (!x.over && i >= x.look.read) take(x, ev);
      if (!x.over) over = false;
    }
    if (over) break;
  }
  for (const { look, added, over } of behind) { look.calls = over ? added : [...added, ...look.calls]; look.read = events.length; }
}

/** Takes a tool call into a look if it may be the one looked for. `over`: nothing before it can be. */
function take(x, ev) {
  const { toolUseId, tool, requestedAt } = x.request;
  if (toolUseId) { if (ev.id === toolUseId) { x.added.push(ev); x.over = true; } return; }
  if (!finite(ev.t)) return;
  if (ev.t < requestedAt - ISSUED_WITHIN_MS) x.over = true;
  else if (!(ev.t > requestedAt) && ev.name === tool) x.added.push(ev);
}

/** The calls that may be the one a request is about, newest first: the one its id names, or its tool's in the ten minutes before it. */
function callsFor(request, session) {
  findCalls(session, [request]);
  return LOOKS.get(session).get(lookOf(request)).calls;
}

/**
 * The call a request names by its id, in the record of the session that made it — or why it is not that call's: the
 * tool, or a shell's command, is another, or the call had its result before the request was made. Any local process can
 * file a request under an id of its choosing (the hook's door has no key), so an id alone joins nothing.
 */
function callById(request, session, show) {
  const [ev] = callsFor(request, session);
  if (!ev) return { why: 'no_call' };
  const c = session.commandById.get(ev.id);
  const at = endedAt(ev);
  const other = clip(show(request.tool), NAME_KEEP) !== ev.name || (c && clip(show(request.command), COMMAND_KEEP) !== c.cmd) || (at !== null && at < request.requestedAt);
  return other ? { why: 'mismatch' } : { ev, c };
}

/** A line that stands beside the command on a permission check's card: `name: value` (answer.js shellCard). */
const CARD_FIELD = /^(?:[A-Za-z_$][A-Za-z0-9_$]*|"(?:[^"\\]|\\.)*"): ./;

/**
 * The commands a permission check's card may hold. The card is lines `name: value`, a blank line, the command, a blank
 * line and lines `name: value`, either group left out when it is empty; a command can hold such lines itself, so each
 * group is read both as a group and as a part of the command.
 */
function commandsOn(card) {
  const lines = card.split('\n');
  let above = 0;
  while (above < lines.length && CARD_FIELD.test(lines[above])) above += 1;
  let below = lines.length;
  while (below > 0 && CARD_FIELD.test(lines[below - 1])) below -= 1;
  const starts = above > 0 && lines[above] === '' ? [0, above + 1] : [0];
  const ends = below < lines.length && lines[below - 1] === '' ? [lines.length, below - 1] : [lines.length];
  return starts.flatMap((from) => ends.filter((to) => to > from).map((to) => lines.slice(from, to).join('\n')));
}

/**
 * The one shell call a request without an id can be about: the same tool and the whole of the same command, issued in the
 * ten minutes before the request, its result not in before the decision (or, for a request that went back to the
 * terminal, before the request: the tower can hear of that after the call ended). Two that fit are not chosen between,
 * and a text the model or the desk's journal cut joins nothing.
 */
function callByText(request, session, show) {
  const card = request.kind === 'permission';
  const text = asText(show(request.command));
  const whole = !(card && request.length > asText(request.command).length);
  const commands = SHELL_TOOLS.has(request.tool) && whole ? (card ? commandsOn(text) : [text]).filter((cmd) => cmd.length <= COMMAND_KEEP) : [];
  if (!commands.length) return { why: 'no_id' };
  const until = request.decision === 'allow' && finite(request.decidedAt) ? request.decidedAt : request.requestedAt;
  let found = null;
  for (const ev of callsFor(request, session)) {
    const c = session.commandById.get(ev.id);
    const at = endedAt(ev);
    if (!c || c.cut || !commands.includes(c.cmd) || (at !== null && at < until)) continue;
    if (found) return { why: 'ambiguous' };
    found = { ev, c };
  }
  return found ?? { why: 'no_call' };
}

/**
 * What a call its person denied came to all the same, or null where the record does not show that it ran: Claude Code
 * writes an error for a call that never ran too, so only an error that says its exit code shows a run. One launched in
 * the background ran.
 */
function ranAnyway(session, ev, c, process) {
  if (ev.denied || !ev.done) return null;
  const said = exitOf(c);
  if (ev.err) return 'exit' in said ? { what: 'failed', ...said } : null;
  const end = endOf(session, ev, c, process);
  return end.what === 'failed' ? end : { what: 'ended' };
}

/**
 * Has this request a call whose end can be said? Not a question or a plan, whose answer is their result; not a request
 * nobody decided; not a permission check's allow that no hook said it applied; a denied one only by the id of its call.
 */
function hasCall({ kind, decision, toolUseId, applied }) {
  if (kind === 'question' || kind === 'plan' || !decision) return false;
  if (decision === 'deny') return !!toolUseId;
  return !(kind === 'permission' && decision === 'allow' && applied !== true);
}

/**
 * How the call of a finished approval request ended.
 * @param {object} request the desk's, with `applied`: whether the hook said it applied the answer (a permission check's)
 * @param {object|null} session the model of the session that made the call: the subagent's for a subagent's call, null
 *   when there is no record of it
 * @param {{show?:(value:any)=>any, alive?:boolean|null, liveSince?:number|null, agentOpen?:boolean}} [o] show: how the
 *   model shows what it keeps (the mask of an export); the rest: see awaited()
 * @returns {{what:string, basis:'observed'|'inferred'|null, line?:number, exit?:number, why?:string}|null} null when the
 *   request has no call to speak of (hasCall), or was denied and nothing shows that its call ran · what: one of
 *   CALL_OUTCOMES · basis: `observed` when the request names the call by its id, `inferred` when it was found by its text,
 *   null with `unseen` · line: the call's, once it is joined · exit: only where the record says it · why: one of UNSEEN_WHY
 */
export function callOutcome(request, session, { show = (v) => v, alive = false, liveSince = null, agentOpen = true } = {}) {
  if (!hasCall(request)) return null;
  const denied = request.decision === 'deny';
  const call = !session ? { why: 'agent' } : (request.toolUseId ? callById : callByText)(request, session, show);
  if (!call.ev) return denied ? null : unseen(call.why);
  const end = (denied ? ranAnyway : endOf)(session, call.ev, call.c, { alive, liveSince, agentOpen });
  return end && { basis: request.toolUseId ? 'observed' : 'inferred', ...end, line: call.ev.l };
}

// ── after a directive ─────────────────────────────────────────────────────────────────────────────────────────────────

/** How many of a sorted list's items stand before a place, found by halves. */
function countBefore(sorted, at, place) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(sorted[mid]) < place) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** The items of a list between two places, `to` left out: sorted once and found by halves, so that a window costs what it holds. */
function shelf(items, at) {
  const kept = items.filter((x) => finite(at(x))).sort((a, b) => at(a) - at(b));
  return (from, to) => kept.slice(countBefore(kept, at, from), countBefore(kept, at, to));
}

/** The same of a list the model wrote in the order of its lines: it is neither copied nor put in order. */
const written = (items, at) => (from, to) => items.slice(countBefore(items, at, from), countBefore(items, at, to));

/** The items of a list by the subagent they name. */
function byAgent(items, idOf) {
  const found = new Map();
  for (const x of items) {
    const id = idOf(x);
    if (found.has(id)) found.get(id).push(x); else found.set(id, [x]);
  }
  return (ids) => ids.flatMap((id) => found.get(id) ?? []);
}

/**
 * When a subagent, by its own model, did what changes a file or runs a check, or may have: of each such call the time it
 * was made and the time its result came (the first again while it has none), or null where its time is not known. What
 * the session does itself is read by the same rule: a failed edit and a denied call are as if absent, a call with no
 * result may have been made. An edit of any file counts, one outside the project too, and so does a command that changes
 * files, or a check, wherever it ran: nothing else says that those were made.
 * @param {object} session the subagent's model
 * @returns {([number, number]|null)[]}
 */
export function actsOf(session) {
  const acts = [];
  const add = (t, ms) => acts.push(finite(t) ? [t, t + time(ms, 0)] : null);
  for (const ev of session.events) if (ev.k === 'U' && ev.cls === 'edit' && !ev.err) add(ev.t, ev.ms);
  for (const c of session.commands) if ((c.mutating === true || VERIFYING.has(c.category)) && c.denied !== true) add(c.ts, c.ms);
  return acts;
}

/** Is one of these acts (actsOf) going on at a time between `since` and `until`, `until` left out? One whose time is not known may be. */
function spread(acts) {
  if (acts.includes(null)) return () => true;
  const sorted = [...acts].sort((a, b) => a[0] - b[0]);
  let last = -Infinity;
  const ended = sorted.map(([, end]) => { last = Math.max(last, end); return last; });      // the latest end among the acts up to each
  return (since, until) => {
    const begun = countBefore(sorted, ([start]) => start, until);
    return begun > 0 && ended[begun - 1] >= since;
  };
}

/**
 * What the windows are read from, each list put in order once. The session's own work stands by its line; a subagent's
 * has no line there and stands by its clock.
 */
function shelvesOf(session, agents, work, evidence, acts) {
  const runs = (evidence?.runs ?? []).map((run, n) => ({ run, n }));      // n: its place among all the runs, the evidence's order
  const delegated = runs.filter((x) => x.run.agentId !== null);
  const wrote = new Map((work?.last ?? []).map((x) => [x.agentId, x.t]));
  const read = new Map();
  return {
    session,
    evidence,
    agents,
    // When a subagent last did anything: its transcript's last record where it is here, for one can go on after its
    // notice said it was done (GROUND-TRUTH §2); else its row's end. Infinity where nothing says when: a transcript with
    // no time in it, a row with no end.
    lastOf: (a) => time(a.hasTranscript ? wrote.get(a.agentId) : a.endTs, Infinity),
    // Its acts (spread), read from its model once, and only when a window asks.
    actsBy: (id) => { if (!read.has(id)) read.set(id, spread(acts(id))); return read.get(id); },
    standing: latestRuns(evidence?.runs),
    events: written(session.events, (ev) => ev.l),
    changes: written(session.changes, (c) => c.l),       // a late one (session.js) stands half a line on, and a place is a whole line
    commands: written(session.commands, (c) => c.line),
    jobs: shelf([...session.background, ...session.shells, ...session.monitors], (job) => job.line),
    launches: shelf(agents, (a) => a.line),
    ownRuns: shelf(runs, (x) => x.run.line),
    runsAt: shelf(delegated, (x) => x.run.ts),
    runsBy: byAgent(delegated, (x) => x.run.agentId),
    touchedBy: byAgent(work?.touched ?? [], (c) => c.agentId),
    changedAt: shelf(work?.changes ?? [], (t) => t),
  };
}

/**
 * The human's words in a turn — the prompt that opened it, and those that came inside it — in the groups they were read
 * in: words read at one place are one. Words nobody has read yet are in none, and neither are those read only once the
 * turn was over (`end`, the line of the next one): what was done after them is that turn's. Nor is a phase whose every
 * directive was first told in another one (`first`: the phase of each id): the same words handed over again, no others.
 * @returns {{heard:number, start:number|null, words:object[]}[]} start: when the first of them came
 */
function groupsOf(turn, end, first) {
  const groups = [];
  const again = (p) => !!p.directives?.length && p.directives.every((id) => first.get(id) !== p);
  for (const w of [...(turn.human ? [turn] : []), ...turn.phases.filter((p) => HUMAN_SOURCES.has(p.src) && !again(p))]) {
    if (!finite(w.heard) || w.heard >= end) continue;
    if (groups.at(-1)?.heard !== w.heard) groups.push({ heard: w.heard, start: w.start, words: [] });
    groups.at(-1).words.push(w);
  }
  return groups;
}

/**
 * The latest check of each kind in a window. In an open window it says what the evidence mark says: a kind whose mark
 * rests on a run outside the window is not said, and a pass the mark no longer counts has more work after it (`later`).
 * In a window that is over, `later` is asked of the changes that belong to it.
 */
function checksOf(runs, w, shelves, changedAfter) {
  const latest = latestRuns(runs);
  const beside = new Map(runs.filter((run) => !decides(run)).map((run) => [run.category, run]));
  const checks = [];
  for (const cat of VERIFYING) {
    const run = latest.get(cat) ?? beside.get(cat);
    if (!run) continue;
    const elsewhere = !decides(run);
    if (w.open && !elsewhere && shelves.standing.get(cat) !== run) continue;
    const later = !elsewhere && run.outcome === 'pass' && (w.open ? !shelves.evidence.passed.includes(cat) : changedAfter(run));
    const check = { cat, outcome: run.outcome };
    if (later) check.later = true;
    if (elsewhere) check.elsewhere = true;
    if (run.agentId !== null) check.agent = true;
    checks.push(check);
  }
  return checks;
}

/**
 * Did a subagent change a file or run a check in a window, or may it have? Of one launched in it, all it ever did counts,
 * as its files do. Of any other — launched before, or by no call of this transcript: a workflow's, a subagent's own —
 * what it did between the window's times. One whose transcript is not here may have done anything until it ended.
 */
function agentsActed(w, launched, { agents, lastOf, actsBy }) {
  const others = agents.filter((a) => (finite(a.line) ? a.line < w.from : time(a.startTs, -Infinity) < w.until) && lastOf(a) >= w.since);
  if ([...launched, ...others].some((a) => !a.hasTranscript)) return true;
  return launched.some((a) => actsBy(a.agentId)(-Infinity, Infinity)) || others.some((a) => actsBy(a.agentId)(w.since, w.until));
}

/**
 * The files the session itself changed in each window, by the model: counted again only once a change was made, answered
 * or taken back (its `changesRev`), so that a line that changes no file counts none of a long turn's files.
 */
const FILES = new WeakMap();

/** The files (changeKeyOf) of the session's own changes in a window, `own`: those that have their result, a shell command's naming none. */
function ownFiles(session, { from, to }, own) {
  let kept = FILES.get(session);
  if (!kept || kept.changesRev !== session.changesRev) FILES.set(session, kept = { changesRev: session.changesRev, windows: new Map() });
  const place = `${from} ${to}`;
  let files = kept.windows.get(place);
  if (!files) {
    files = new Set(own.filter((c) => !c.open).map((c) => changeKeyOf(session, c)));
    files.delete(null);
    kept.windows.set(place, files);
  }
  return files;
}

/**
 * What a window holds.
 * @param {{from:number, to:number, since:number, until:number, open:boolean}} w from, to: its lines · since, until: its
 *   times, for the work of a subagent · open: it is the last window, and nothing has ended it
 * @returns {{seen:object, quiet:()=>boolean}} seen: the keys of After that say it, none when there is nothing · quiet:
 *   does `seen` leave out nothing that is a change or a check, or may be one: an edit with no result, a file of another
 *   checkout, a subagent whose transcript is not here? It may leave out a subagent that only read. Asked only where the
 *   answer turns on it: it can read the models of subagents
 */
function windowOf(w, shelves) {
  const { session } = shelves;
  const launched = shelves.launches(w.from, w.to);
  const ids = [...new Set(launched.map((a) => a.agentId).filter(Boolean))];
  const own = shelves.changes(w.from, w.to);
  const theirs = shelves.touchedBy(ids);
  const meanwhile = shelves.changedAt(w.since, w.until);
  const commands = shelves.commands(w.from, w.to);
  const edits = shelves.events(w.from, w.to).filter((ev) => ev.k === 'U' && ev.cls === 'edit');
  const atWork = launched.filter((a) => a.atWork === true).length;
  const jobs = shelves.jobs(w.from, w.to).length;

  const files = ownFiles(session, w, own);
  const more = new Set(theirs.filter((c) => c.key !== null && !c.open && !files.has(c.key)).map((c) => c.key));
  const shell = commands.some((c) => c.mutating === true && c.denied !== true) || theirs.some((c) => c.key === null);
  const unanswered = edits.some((ev) => !ev.done);      // an edit with no result: it may have been made

  const runs = [...new Set([...shelves.ownRuns(w.from, w.to), ...shelves.runsBy(ids), ...shelves.runsAt(w.since, w.until)])]
    .sort((a, b) => a.n - b.n).map((x) => x.run);
  const changedAfter = (run) => own.some((c) => isAfter(c, run)) || [...theirs.map((c) => c.t), ...meanwhile].some((t) => isAfter({ l: null, t }, run));
  const checks = checksOf(runs, w, shelves, changedAfter);
  // A check of a subagent in the list says so by itself. The rest of what one did is in its own transcript.
  let known = null;
  const acted = () => (known ??= runs.some((run) => run.agentId !== null) || agentsActed(w, launched, shelves));

  const seen = {};
  if (files.size + more.size) {
    seen.files = files.size + more.size;
    if (shell || atWork) seen.least = true;
  } else if (shell) seen.shellOnly = true;
  else if (!unanswered && edits.some((ev) => ev.done && !ev.err) && !acted()) seen.scratchOnly = true;
  if (checks.length) seen.checks = checks;
  if (atWork) seen.agents = atWork;
  if (jobs) seen.jobs = jobs;
  const quiet = () => !runs.length && !commands.some((c) => VERIFYING.has(c.category) && c.denied !== true) && !unanswered && !acted();
  return { seen, quiet };
}

/** How a turn ended, for the last words read in it, or null: it ended with a report, or goes on. */
function turnEnd(turn, last, stop, status) {
  if (turn.interrupted) return 'interrupted';
  if (turn.final) return turn.final.limited ? 'limit' : turn.final.apiError ? 'failed' : null;
  if (!last || !status) return null;
  if (turn.state === 'waiting' && status.state === 'needs_you' && (status.reason === 'question' || status.reason === 'plan')) return 'waiting';
  const rests = status.state === 'your_turn' || status.state === 'idle';
  if (rests && stop?.outcome === 'stopped' && stop.requestedAt >= (turn.start ?? 0)) return 'stopped';
  return status.reason === 'interrupted' ? 'interrupted' : null;
}

/**
 * What stands in the record after each directive the session read: from the first record of the message written after it
 * was read (the `heard` of its words) to the end of that turn, or to where the session read the human's next words. The
 * order is all it says, not that the directive caused any of it. While nothing has ended the window its checks say what
 * the evidence mark of the same detail says; one that is over says how things stood then.
 * @param {object} o session: the session's model · story: buildStory()'s · agents: the index's rows of its subagents, of
 *   which `agentId`, `line`, `startTs`, `endTs`, `atWork` and `hasTranscript` are read · work: what they did
 *   (delegatedWork), with the time of each one's last record (`last`) · evidenceDetail: evidenceFor(session, work) ·
 *   stop: the detail's · status: inferStatus()'s · acts: actsOf() of the subagent of that id. Asked only of one that has
 *   its transcript here, at most once, and only where `scratchOnly`, `cut` or `none` turns on it
 * @returns {Map<string, {files?:number, least?:true, shellOnly?:true, scratchOnly?:true,
 *   checks?:{cat:string, outcome:'pass'|'fail'|'masked', later?:true, elsewhere?:true, agent?:true}[], agents?:number,
 *   jobs?:number, end?:'waiting'|'interrupted'|'stopped'|'limit'|'failed'|'cut', with?:number, none?:true}>} by the
 *   directive's id, only where there is something to say · files: the project files changed, by the session or a subagent
 *   launched in the window; least: maybe more · shellOnly: only commands that change files, which name none · scratchOnly:
 *   every edit the session made in the window with an edit tool has its result and changed only files outside the project,
 *   and no subagent changed a file or ran a check in it, or may have (agentsActed); what a script or an MCP tool changed is
 *   not known · checks: each kind's latest; later: more changes were made or asked for after a pass; elsewhere: only in
 *   another tree; agent: a subagent ran it · agents: launched and at work ·
 *   jobs: background work launched · end: how the turn ended, or `cut`: the human's next words were read, and before them
 *   there was what `none` says · with: the turn's other words of the human read at the same place · none: the turn is
 *   over, and in the window the record holds no edit and no check, the session's or a subagent's, nor one that may have been
 */
export function afterDirectives({ session, story = null, agents = [], work = null, evidenceDetail = null, stop = null, status = null, acts = () => [null] } = {}) {
  const out = new Map();
  const turns = story?.turns ?? [];
  // Handed over twice, a directive is told where it first came, as the ledger's row of it is (flow.js decisionsOf).
  const first = new Map();
  const given = new Set();      // the places of the turns with one: read again at every new line of a session, the others are not
  turns.forEach((turn, i) => {
    for (const p of turn.phases) {
      if (!p.directives?.length) continue;
      given.add(i);
      for (const id of p.directives) if (!first.has(id)) first.set(id, p);
    }
  });
  if (!first.size) return out;
  const shelves = shelvesOf(session, agents, work, evidenceDetail, acts);
  for (const i of given) {
    const turn = turns[i];
    const next = turns[i + 1] ?? null;
    const groups = groupsOf(turn, next ? next.line : Infinity, first);
    groups.forEach((group, k) => {
      const ids = group.words.flatMap((p) => (p.directives ?? []).filter((id) => first.get(id) === p));
      if (!ids.length) return;
      const then = groups[k + 1] ?? null;
      const ender = then ?? next;
      const w = { from: group.heard, to: then ? then.heard : next ? next.line : Infinity, since: time(group.start, -Infinity), until: time(ender?.start, Infinity), open: !ender };
      const { seen: after, quiet } = windowOf(w, shelves);
      const nothing = !Object.keys(after).length;
      const end = then ? (nothing && quiet() ? 'cut' : null) : turnEnd(turn, !next, stop, status);
      if (end) after.end = end;
      if (nothing && !end && (next || turn.state === 'done') && quiet()) after.none = true;
      if (!Object.keys(after).length) return;
      if (group.words.length > 1) after.with = group.words.length - 1;
      for (const id of ids) out.set(id, after);
    });
  }
  return out;
}
