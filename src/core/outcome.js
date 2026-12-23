// How a tool call a person decided on ended, read from the session's record each time and kept nowhere. It says how the
// whole call ended and only where the record says so: never that a command in it worked, and where nothing can be told, why.
// Pure: the caller hands in the desk's request, the model of the session that made the call, and what it knows of the
// session's process. Neither the hook nor the status line loads this module (test/unit/outcome.test.js).
import { lives, shellOf } from './jobs.js';
import { COMMAND_KEEP } from './session.js';
import { NAME_KEEP, asText, clip } from './text.js';
import { SHELL_TOOLS } from './tools.js';

/**
 * How a call ended, the first that holds: it never ran · no result yet, and a live process waits for one · nobody can
 * tell (UNSEEN_WHY) · it was cut off · it ended with an error · it ended, and the record marks no error.
 */
export const CALL_OUTCOMES = Object.freeze(['notRun', 'open', 'unseen', 'cut', 'failed', 'ended']);
/**
 * Why nobody can tell: there is no record of the subagent that made the call · the record does not hold the call · the
 * request names no call · its id is another call's · more than one call fits · the call's end was not recorded.
 */
export const UNSEEN_WHY = Object.freeze(['agent', 'no_call', 'no_id', 'mismatch', 'ambiguous', 'no_end']);

/** How long before a request the call it is about can have been issued, where no id says which call that is. */
const ISSUED_WITHIN_MS = 10 * 60_000;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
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
  return ev.err ? { what: 'failed', ...exitOf(c) } : { what: 'ended' };
}

/**
 * The call a request names by its id, in the record of the session that made it — or why it is not that call's: the
 * tool, or a shell's command, is another, or the call had its result before the request was made. Any local process can
 * file a request under an id of its choosing (the hook's door has no key), so an id alone joins nothing.
 */
function callById(request, session, show) {
  const ev = session.events.findLast((e) => e.k === 'U' && e.id === request.toolUseId);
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
  for (let i = session.events.length - 1; i >= 0; i -= 1) {
    const ev = session.events[i];
    if (ev.k !== 'U' || !finite(ev.t)) continue;
    if (ev.t < request.requestedAt - ISSUED_WITHIN_MS) break;
    if (ev.t > request.requestedAt || ev.name !== request.tool) continue;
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
