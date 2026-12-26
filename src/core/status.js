// Where a session stands from the human's point of view.
//   needs_you — it cannot continue without you     working — it is making progress
//   your_turn — it finished a turn; review/respond  idle    — nothing is happening
// `basis` says whether the state was observed (registry, hook, pending question) or inferred from the tail.
import { AGENT_TOOLS, askKind } from './tools.js';
import { headline } from './text.js';

export const TIMING = { activeMs: 120_000, parkMs: 12 * 3_600_000, blockedMs: 6 * 3_600_000 };
/**
 * The longest period a usage limit covers, as Claude Code's documents name them: a spend limit's `monthly` (GROUND-TRUTH
 * §5; the longest window a rate-limit stop in a transcript has been seen to name is `seven_day`, §2). A month is at most
 * 31 days: no limit lifts later than this after the stop, whatever its record says.
 */
const LONGEST_PERIOD_MS = 31 * 24 * 3_600_000;
/**
 * Claude Code waits for a usage limit and continues on its own only for a reset at most this far from the stop: a weekly
 * limit days away it leaves to the human (docs, not measured; D87).
 */
const AUTO_WAIT_MS = 24 * 3_600_000;
/**
 * After a limit Claude Code is expected to continue past lifts, the session reads as continuing for this long before it is
 * the human's: no notice says it continued until its records do (D87). Only where it is expected to continue.
 */
export const RESUME_GRACE_MS = 10 * 60_000;
/** Claude Code's notices about a wait for a usage limit (Notification quota_auto_resume_fired, _stale, _disabled; D86). */
const QUOTA_KINDS = new Set(['fired', 'stale', 'disabled']);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Does background work that has stopped writing still count as running? Quiet is not finished: a
 * subagent inside a five-minute test run writes nothing. Until its completion notice is seen it
 * counts while the process that owns it is seen alive — and where no registry can say, until the
 * launch is older than the parking threshold. The process that owns it is the one that launched it:
 * work launched before the live process started belonged to an earlier process of the session (it
 * was quit and resumed), and went with it — no notice will come.
 * @param {number|null} startTs when it was launched
 * @param {{now:number, alive?:boolean, startedAt?:number|null}} ctx alive: the registry shows a live
 *   process for the session · startedAt: when that process started, as its registry entry says
 */
export function backgroundOpen(startTs, { now, alive = false, startedAt = null }) {
  if (alive !== true) return now - (startTs ?? 0) < TIMING.parkMs;
  // An entry that does not say when its process started rules nothing out.
  const ownerGone = typeof startTs === 'number' && typeof startedAt === 'number' && startedAt > 0 && startTs < startedAt;
  return !ownerGone;
}

/**
 * Has a permission prompt that a hook saw open at `since` been answered, as far as this transcript
 * shows? Yes when the conversation went on after it and no tool call issued before it is still
 * waiting for its result. Another tool finishing meanwhile is not an answer, and neither is a
 * record that is not part of the conversation (a queued notice, an attachment).
 */
export function promptAnswered(s, since) {
  if (!(s.last.ts > since)) return false;
  for (const p of s.pending.values()) if ((p.t ?? 0) <= since) return false;
  return true;
}

/**
 * Where a session stands while the tower's desk holds an approval request for it: waiting on the human for that
 * approval, observed (the desk holds it), since `since`. inferStatus() says it of every session with a request, and the
 * cockpit's footer of one it learns of from the requests it reads.
 * @param {number|null} since
 */
export function approvalStatus(since) {
  return { state: 'needs_you', reason: 'approval', basis: 'observed', since };
}

/**
 * The session as its transcript reads once Claude Code has recorded the cut it reported at `at` (D86): an Esc record at
 * that instant, the last one, which ends every call still waiting (src/core/session.js orphanPending). Only what
 * inferStatus() reads of it differs from `s`.
 */
const cutRecorded = (s, at) => ({ ...s, pending: new Map(), lastTs: at, last: { kind: 'interrupt', ts: at, stop: null, line: s.last?.line ?? null, apiError: false } });

/**
 * When Claude Code's Interrupt hook reported the open tail of the main turn cut after the transcript's last record (D86),
 * else null: the open tail (calls still waiting, or the turn not yet answered) and the report no older than that record.
 */
function reportedCut(s, ctx) {
  const interruptedAt = finite(ctx?.hook?.interruptedAt) && ctx.hook.interruptedAt >= (s.lastTs ?? 0) ? ctx.hook.interruptedAt : null;
  return tailOpenOf(s) && interruptedAt !== null ? interruptedAt : null;
}
/**
 * Whether the main turn's tail is open — the turn has not ended: calls still waiting, or the last record one the model
 * has not answered (a prompt, a wake, a tool result, a call). The one rule for it: the session model files a wake's
 * reminder by it (src/core/session.js), and the index asks it of reports (src/store/index.js reportsMatter).
 */
export const tailOpenOf = (s) => {
  const last = s.last ?? {};
  return s.pending.size > 0 || last.kind === 'prompt' || last.kind === 'wake' || last.kind === 'tool_result' || (last.kind === 'assistant' && last.stop === 'tool_use');
};

/**
 * Whether the records leave the last turn unfinished: its tail is open, the human cut it, or its last message gives no
 * stop reason (written while the model was still answering).
 */
export const unfinishedOf = (s) => tailOpenOf(s) || s.last?.stop === null;

/**
 * Whether this directive (session.js `D`) was handed over at a turn's end: a Stop hook sent the session on, so the turn had
 * ended, and what it said last was its report. One handed over anywhere else joined a turn at work, and says no such thing.
 */
export const handedAtEnd = (ev) => ev.k === 'D' && ev.hook === 'Stop';

/**
 * The text a finished session tells as its report — the last turn's, or an earlier one's that the human has not looked at
 * and only turns nobody typed came after (a background task's notice, a schedule, a message from elsewhere, a directive a
 * hook handed over): saying nothing, those hide no report. Null: none.
 *
 * What a turn's report is, is the story's rule (src/core/story.js `final`), read from the newest event back so that a row
 * needs no story: the last thing said, unless a call came after it, or it was said to go on (tool_use) and the last turn
 * is unfinished. A call that only keeps the task list is passed over as there, though a text that had closed the turn
 * (end_turn, an API error) before one is no longer its end. Before a directive that joined the turn at work (handedAtEnd
 * says which did not), and before the human's cut, it is only a text that had closed it. The API error an earlier turn died
 * on is no report: that turn left none, and the search goes on. A compaction changes none of it: the story files a report
 * before one ahead of it, here it is still the turn's. A prompt the human typed, or words of theirs mid-turn, ends the
 * search: what came of those is what they ask about.
 * @param {number} seenTs up to when the human has looked at the session
 * @returns {object|null} the text's event (session.js `A`)
 */
export function reportTold(s, seenTs) {
  let last = true;          // still in the last turn, after the last directive in it
  let sentOn = false;       // a directive joined the turn next, or the human's cut: only a text that had closed it was a report
  let after = null;         // what the turn did after the text now looked for: kept its task list, or worked (said more, a call)
  for (let i = s.events.length - 1; i >= 0; i -= 1) {
    const ev = s.events[i];
    const directive = ev.k === 'D' || (ev.k === 'P' && ev.woke === true && ev.queued === true);
    if (directive || ev.k === 'W' || (ev.k === 'P' && ev.woke === true)) { last = false; sentOn = directive && !handedAtEnd(ev); after = null; }
    else if (ev.k === 'I') sentOn = true;
    else if (ev.k === 'P' && !ev.local) return null;
    else if (ev.k === 'U') after = ev.cls === 'plan' ? after ?? 'listed' : 'worked';
    else if (ev.k === 'A' && ev.apiError && !last) after = 'worked';
    else if (ev.k === 'A' && after !== 'worked') {
      const closed = ev.stop === 'end_turn' || ev.apiError === true;
      if (closed ? after === null : !sentOn && !(last && ev.stop === 'tool_use' && unfinishedOf(s))) return last || ev.t > seenTs ? ev : null;
      after = 'worked';
    }
  }
  return null;
}

/**
 * Whether a turn read as finished may still get its closing text, by its records: the tail is open, the last message gives
 * no stop reason (written while the model was still answering), or the human's words went in after it (a message typed
 * mid-turn, a directive a hook handed over). Not once the session came to rest after the last of these: a registry can
 * still say idle when the next prompt is already written. A thought whose message did finish is no sign of more: a
 * message that held nothing else reads the same.
 * @param {number} restedAt since when it is known to rest: Infinity with its process gone, 0 when nothing says so
 */
function textMayCome(s, restedAt) {
  const newest = s.events.findLast((ev) => ev.l <= s.last.line || ev.k === 'D' || (ev.k === 'P' && ev.queued));
  const words = newest && newest.l > s.last.line ? newest : null;
  if (!words && !unfinishedOf(s)) return false;
  return restedAt <= Math.max(s.last.ts, words?.t ?? 0);
}

/**
 * The session as inferStatus() reads it: with a cut only the Interrupt report says, as though Claude Code had recorded it
 * (cutRecorded); else `s` itself. The attention signals and what the human saw (Index#markSeen) read this too (G-N3), so
 * that there the report and the Esc record say the same. The story and the row's current tool still read the transcript.
 */
export function asRead(s, ctx) {
  const cut = reportedCut(s, ctx);
  return cut === null ? s : cutRecorded(s, cut);
}

/**
 * @param {object} s session model
 * @param {{now:number, mtime?:number, registry?:{alive:boolean,status?:string,waitingFor?:string,updatedAt?:number|null,checked?:boolean}|null, registryKnown?:boolean,
 *          hook?:{permissionSince?:number|null, endedAt?:number|null, elicitSince?:number|null, interruptedAt?:number|null,
 *          quota?:{kind:string, ts:number}|null}|null, approvals?:number, approvalSince?:number|null, seenTs?:number|null,
 *          backgroundRunning?:number, agentTs?:number|null, autoContinue?:boolean|null}} ctx
 *   now: the time to judge at — the caller's clock; the core reads none of its own.
 *   registryKnown: the config root has a session registry *and* its process ids can be checked from here,
 *   so a missing entry really means "no process".
 *   registry.updatedAt: when the registry entry was last written — it is rewritten only when its status changes.
 *   registry.checked: false when the pid answers but nothing proves it is still the session's process
 *   (no start time to compare) — what such an entry says is reported as inferred, not observed.
 *   hook.permissionSince: the oldest permission prompt still open (the caller drops the ones the transcript shows answered).
 *   approvalSince: when the oldest of the session's pending approval requests was made. A subagent's command can be
 *   gated while the main transcript has been quiet for an hour: the wait is the request's, not the transcript's.
 *   agentTs: the newest activity of the subagents the session's pending Agent calls are waiting for.
 *   hook.elicitSince: the oldest MCP input dialog still open (Notification elicitation_*; the caller drops the ones a tool's
 *   end or the next turn closed). hook.interruptedAt: when Claude Code last reported the main turn interrupted (Interrupt).
 *   hook.quota: its last notice about a wait for a usage limit — fired (it continued), stale (it waits for Enter), disabled
 *   (it ended the wait without continuing) — and when. All three are what hooks reported (D86): what they say is observed.
 *   autoContinue: whether Claude Code's settings let it wait for a usage limit and continue on its own — true, false, or
 *   null when not known (src/store/claudeSettings.js reads them; the caller passes what it read). An estimate: a
 *   --settings flag or server-managed settings are not seen.
 * @returns {{state:string, reason:string, basis:string, since:number|null, until?:number|null, delegating?:true, auto?:true, noReport?:true, report?:string}}
 *   until: when a rate limit that stopped the turn lifts (reason rate_limited) · delegating: working, and every call the
 *   main transcript waits on is a subagent's — a directive goes in only after that call returns (web/js/delivery.js, D84) ·
 *   auto: stopped by a usage limit that Claude Code is expected to wait for and continue past on its own (D87) ·
 *   noReport: a finished turn (reason turn_done) that left no text at its end, with none still to come and no report
 *   before it the human has yet to look at (reportTold): the human's to look at, and no report · report: the words of the
 *   report they have yet to look at, only where the session said something since: elsewhere its last words are the report
 */
export function inferStatus(s, ctx) {
  const now = ctx?.now;
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError('inferStatus needs ctx.now: the time is the caller\'s to give');
  // Record timestamps are the clock; the file's mtime only stands in when no record carries one.
  const lastActivity = s.lastTs ?? ctx.mtime ?? 0;
  const age = now - lastActivity;
  const out = (state, reason, basis, since = lastActivity) => ({ state, reason, basis, since });

  const ended = !!(ctx.hook?.endedAt && ctx.hook.endedAt >= (s.lastTs ?? 0));
  const reg = !ended && ctx.registry?.alive ? ctx.registry : null;
  const processGone = ended || (!!ctx.registryKnown && !reg);
  const basis = processGone ? 'observed' : 'inferred';
  // What a live registry entry says is observed — unless the pid could not be tied to the session.
  const seen = reg && reg.checked === false ? 'inferred' : 'observed';
  // A finished turn. One the API refused for a rate limit (GROUND-TRUTH §2) failed on nothing the human can fix: it waits
  // until the limit lifts, which the record itself says (observed). A stop that does not say when it lifts waits until a
  // later turn, or until it rests. An interactive session Claude Code is expected to continue past the limit says so
  // (`auto`, D87): its settings allow it, its process is not known gone, nobody runs it headless or from the cloud, and
  // the reset is at most a day after the stop — the cases Claude Code's documents name as waiting on its own.
  const stop = s.last.kind === 'assistant' && s.last.rateLimited === true && s.rateLimit ? s.rateLimit : null;
  const lifted = !!stop && finite(stop.resetsAt) && now >= stop.resetsAt;
  const limited = stop && !lifted ? stop : null;
  // Claude Code's notice about this stop's wait (D86): one from before the stop is about another, and a process known to
  // be gone waits for nothing.
  const q = ctx.hook?.quota;
  const quota = stop && !processGone && q && QUOTA_KINDS.has(q.kind) && finite(q.ts) && q.ts >= (stop.t ?? lastActivity) ? q : null;
  const auto = !!stop && ctx.autoContinue === true && !processGone && s.headless !== true && s.entrypoint !== 'remote'
    && finite(stop.resetsAt) && stop.resetsAt - (stop.t ?? lastActivity) <= AUTO_WAIT_MS && quota?.kind !== 'disabled';
  // No turn at all: no record, or only ones that open none (a slash command of Claude Code's own, a compaction, the
  // harness's). A transcript that starts midway holds the turn it starts in.
  const unasked = !s.lastTs || s.last.kind === null;
  // The open tail of a turn Claude Code's Interrupt hook reported interrupted after the transcript's last record (D86).
  const tailOpen = tailOpenOf(s);
  const cut = reportedCut(s, ctx);
  /**
   * A turn only that report says was cut, its tail still open, reads exactly as the same cut recorded in the transcript
   * does, its process gone or not (D46, D86): the report is Claude Code's own word that the human cut the turn, as the Esc
   * record is. Whatever a live registry says it says of both; with none to say otherwise the human's turn until
   * TIMING.parkMs after the cut, then parked from it — a process not known to be gone is not known to be alive either, so
   * the report alone must not keep the session the human's turn for ever — and so too, observed, once its process is
   * known gone. Only an open tail no such report closed, of a process that is gone, is an interrupted, idle session
   * (below): a crash is not an Esc. An end reported after the open tail's last record says the process is gone, whatever
   * the order of that report and the Interrupt report (two hook processes of one exit stamp their own clocks): the
   * recorded cut is read with that end at the cut at least, so moving the last record to the cut does not undo it.
   */
  if (cut !== null) return inferStatus(cutRecorded(s, cut), ended ? { ...ctx, hook: { ...ctx.hook, endedAt: Math.max(ctx.hook.endedAt, cut) } } : ctx);
  const interrupted = () => out('your_turn', 'interrupted', 'observed');
  /**
   * The turn is over and the session waits for the next one (D87). Stopped by a usage limit: waiting for it to lift, then
   * continuing where Claude Code was expected to — for a while on the clock alone, at once when its notice says so — else
   * the human's to take up again: a lifted limit, not a failed turn. Claude Code's notices outrank the clock: it continued
   * (even before the reset, with usage credits), it waits for Enter, it ended its wait. Interrupted: by the transcript's
   * own record of it (Esc), or by Claude Code's report of an open turn, read as that record (cutRecorded). Else a report,
   * or a turn an API error ended.
   */
  const afterTurn = (b) => {
    if (stop) {
      if (quota?.kind === 'fired') return out('working', 'resuming', 'observed', quota.ts);
      if (quota?.kind === 'stale') return out('needs_you', 'quota_enter', 'observed', quota.ts);
      if (limited) return { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: lastActivity, until: limited.resetsAt ?? null, ...(auto ? { auto: true } : {}) };
      if (quota?.kind === 'disabled') return out('your_turn', 'limit_lifted', 'observed');
      if (auto && now - stop.resetsAt < RESUME_GRACE_MS) return out('working', 'resuming', 'inferred', stop.resetsAt);
      return out('your_turn', 'limit_lifted', b);
    }
    if (s.last.kind === 'interrupt') return interrupted();
    if (s.last.apiError) return out('your_turn', 'turn_failed', b);
    const restedAt = processGone ? Infinity : reg?.status === 'idle' ? reg.updatedAt ?? 0 : 0;
    const done = out('your_turn', 'turn_done', b);
    const report = reportTold(s, ctx.seenTs ?? 0);
    if (!report) return textMayCome(s, restedAt) ? done : { ...done, noReport: true };
    return report.l === s.lastText?.line ? done : { ...done, report: headline(report.text, 120) };
  };
  // An MCP server's input dialog still open (Notification elicitation_dialog / elicitation_url_dialog, D86).
  const elicit = finite(ctx.hook?.elicitSince) ? ctx.hook.elicitSince : null;

  // Every call the main transcript waits on is a subagent's: it is at work only through them (and a directive waits for them).
  const delegating = s.pending.size > 0 && [...s.pending.values()].every((p) => AGENT_TOOLS.has(p.name));
  const asking = [...s.pending.values()].find((p) => askKind(p.name));
  if (asking) {
    if (processGone) return out('idle', 'interrupted', 'observed');
    if (!reg && age >= TIMING.blockedMs) return out('idle', 'abandoned', 'inferred');
    // The question is in the transcript. Past the point where a session without a process would be
    // given up on, only the registry says it still waits — and that is as good as the registry entry.
    return out('needs_you', askKind(asking.name), age >= TIMING.blockedMs ? seen : 'observed', asking.t ?? lastActivity);
  }
  if (ctx.approvals > 0) return approvalStatus(typeof ctx.approvalSince === 'number' && Number.isFinite(ctx.approvalSince) ? ctx.approvalSince : lastActivity);

  // A live registry entry is the best evidence there is: it outranks hook flags and tail heuristics.
  if (reg) {
    const prompt = ctx.hook?.permissionSince;
    // An MCP input dialog comes before a permission prompt open at the same time: it is what the session shows.
    const asked = elicit ?? prompt ?? null;
    if (reg.status === 'waiting') return out('needs_you', elicit ? 'elicitation' : prompt ? 'permission' : 'waiting', asked ? 'observed' : seen, asked ?? lastActivity);
    // …but only for the moment it was written, and it is written only when the status changes. An entry that has not
    // moved since a hook saw a dialog or a permission prompt open says nothing about it being answered — nor, since the
    // turn was cut (the transcript's Esc record, or Claude Code's report of the cut read as one), about the turn going on.
    const still = (since) => since && (reg.status === 'busy' || reg.status === 'idle') && (reg.updatedAt ?? 0) <= since;
    if (still(elicit)) return out('needs_you', 'elicitation', 'observed', elicit);
    if (still(prompt)) return out('needs_you', 'permission', 'observed', prompt);
    if (reg.status === 'busy' && s.last.kind === 'interrupt' && (reg.updatedAt ?? 0) <= lastActivity) return interrupted();
    if (reg.status === 'busy') return delegating ? { ...out('working', 'busy', seen), delegating: true } : out('working', 'busy', seen);
    if (reg.status === 'idle') {
      if (ctx.backgroundRunning > 0) return out('working', 'background', 'inferred');
      return unasked ? out('idle', 'empty', seen) : afterTurn(seen);
    }
  }
  if (!processGone && elicit) {
    // As a permission prompt below: after the blocked threshold it may be a session killed with the dialog on screen.
    if (now - elicit >= TIMING.blockedMs) return out('needs_you', 'maybe_blocked', 'inferred', elicit);
    return out('needs_you', 'elicitation', 'observed', elicit);
  }
  if (!processGone && ctx.hook?.permissionSince) {
    const prompt = ctx.hook.permissionSince;
    // Nothing has moved since the prompt opened. For a while that is a human who has not answered yet;
    // after that it may as well be a session that was killed with the prompt on screen.
    if (now - prompt >= TIMING.blockedMs) return out('needs_you', 'maybe_blocked', 'inferred', prompt);
    return out('needs_you', 'permission', 'observed', prompt);
  }

  if (tailOpen) {
    // Its process gone with the turn open and no report of a cut (that one reads as the Esc, above): it ended mid-turn.
    if (processGone) return out('idle', 'interrupted', 'observed');
    // While all it waits for is its subagents, the session is as active as they are: a foreground
    // agent writes to its own transcript, not to this one.
    const active = delegating ? Math.max(lastActivity, Math.min(ctx.agentTs ?? 0, now)) : lastActivity;
    if (now - active < TIMING.activeMs) return delegating ? { ...out('working', 'recent_activity', 'inferred'), delegating: true } : out('working', 'recent_activity', 'inferred');
    if (s.pending.size > 0 && age < TIMING.blockedMs) return out('needs_you', 'maybe_blocked', 'inferred');
    return out('idle', 'abandoned', 'inferred');
  }
  if (unasked) return out('idle', 'empty', basis);
  if (!processGone && ctx.backgroundRunning > 0) return out('working', 'background', 'inferred');
  const reviewed = (ctx.seenTs ?? 0) >= s.lastTs;
  if (processGone && reviewed) return out('idle', 'reviewed', 'observed');
  // A stop for a usage limit has nothing to do until the limit lifts: it rests twelve hours after that, not after its last
  // record — a weekly or monthly limit can be days away, but never more than the longest period after the stop, whatever
  // it says (one further off is still the stop until then, and rests twelve hours after it). One that does not say when it
  // lifts rests as any finished turn does.
  const restsFrom = stop && typeof stop.resetsAt === 'number' ? Math.max(lastActivity, Math.min(stop.resetsAt, (stop.t ?? lastActivity) + LONGEST_PERIOD_MS)) : lastActivity;
  if (now - restsFrom >= TIMING.parkMs) return out('idle', 'parked', basis);
  // A session `claude -p` ran (every prompt it was given came from it: a script, a measurement, an SDK app) that finished
  // and whose process is gone: no human waits to take the turn. Only a turn that finished cleanly rests so — a question, a
  // request or a permission prompt is still the human's, and returned above; a run that ended on an API error or a rate
  // limit did not finish, and nobody watched it fail.
  if (s.headless === true && processGone && !s.last.apiError) return out('idle', 'headless_done', 'observed');
  return afterTurn(basis);
}
