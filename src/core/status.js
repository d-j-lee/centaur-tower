// Where a session stands from the human's point of view.
//   needs_you — it cannot continue without you     working — it is making progress
//   your_turn — it finished a turn; review/respond  idle    — nothing is happening
// `basis` says whether the state was observed (registry, hook, pending question) or inferred from the tail.
import { AGENT_TOOLS, askKind } from './tools.js';

export const TIMING = { activeMs: 120_000, parkMs: 12 * 3_600_000, blockedMs: 6 * 3_600_000 };
/**
 * The longest period a usage limit covers, as Claude Code's documents name them: a spend limit's `monthly` (GROUND-TRUTH
 * §5; the longest window a rate-limit stop in a transcript has been seen to name is `seven_day`, §2). A month is at most
 * 31 days: no limit lifts later than this after the stop, whatever its record says.
 */
const LONGEST_PERIOD_MS = 31 * 24 * 3_600_000;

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
 * @param {object} s session model
 * @param {{now:number, mtime?:number, registry?:{alive:boolean,status?:string,waitingFor?:string,updatedAt?:number|null,checked?:boolean}|null, registryKnown?:boolean,
 *          hook?:{permissionSince?:number|null, endedAt?:number|null}|null, approvals?:number, approvalSince?:number|null, seenTs?:number|null,
 *          backgroundRunning?:number, agentTs?:number|null}} ctx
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
 * @returns {{state:string, reason:string, basis:string, since:number|null, until?:number|null, delegating?:true}} until: when
 *   a rate limit that stopped the turn lifts (reason rate_limited) · delegating: working, and every call the main
 *   transcript waits on is a subagent's — a directive goes in only after that call returns (web/js/delivery.js, D84)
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
  // until the limit lifts, which the record itself says (observed). Once that time has passed it waits no more: it is a
  // turn that failed, for the human to take up. A stop that does not say when it lifts waits until a later turn, or until it rests.
  const stop = s.last.kind === 'assistant' && s.last.rateLimited === true && s.rateLimit ? s.rateLimit : null;
  const limited = stop && !(typeof stop.resetsAt === 'number' && now >= stop.resetsAt) ? stop : null;
  const yourTurn = (b) => (limited
    ? { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: lastActivity, until: limited.resetsAt ?? null }
    : out('your_turn', s.last.apiError ? 'turn_failed' : 'turn_done', b));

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
    if (reg.status === 'waiting') return out('needs_you', prompt ? 'permission' : 'waiting', prompt ? 'observed' : seen, prompt ?? lastActivity);
    // …but only for the moment it was written, and it is written only when the status changes. An entry
    // that has not moved since a hook saw a permission prompt open says nothing about the prompt being answered.
    if (prompt && (reg.status === 'busy' || reg.status === 'idle') && (reg.updatedAt ?? 0) <= prompt) return out('needs_you', 'permission', 'observed', prompt);
    if (reg.status === 'busy') return delegating ? { ...out('working', 'busy', seen), delegating: true } : out('working', 'busy', seen);
    if (reg.status === 'idle') {
      if (ctx.backgroundRunning > 0) return out('working', 'background', 'inferred');
      return s.lastTs ? yourTurn(seen) : out('idle', 'empty', seen);
    }
  }
  if (!processGone && ctx.hook?.permissionSince) {
    const prompt = ctx.hook.permissionSince;
    // Nothing has moved since the prompt opened. For a while that is a human who has not answered yet;
    // after that it may as well be a session that was killed with the prompt on screen.
    if (now - prompt >= TIMING.blockedMs) return out('needs_you', 'maybe_blocked', 'inferred', prompt);
    return out('needs_you', 'permission', 'observed', prompt);
  }

  const tailOpen = s.pending.size > 0 || s.last.kind === 'prompt' || s.last.kind === 'wake' || s.last.kind === 'tool_result' || (s.last.kind === 'assistant' && s.last.stop === 'tool_use');
  if (tailOpen) {
    if (processGone) return out('idle', 'interrupted', 'observed');
    // While all it waits for is its subagents, the session is as active as they are: a foreground
    // agent writes to its own transcript, not to this one.
    const active = delegating ? Math.max(lastActivity, Math.min(ctx.agentTs ?? 0, now)) : lastActivity;
    if (now - active < TIMING.activeMs) return delegating ? { ...out('working', 'recent_activity', 'inferred'), delegating: true } : out('working', 'recent_activity', 'inferred');
    if (s.pending.size > 0 && age < TIMING.blockedMs) return out('needs_you', 'maybe_blocked', 'inferred');
    return out('idle', 'abandoned', 'inferred');
  }
  if (!s.lastTs) return out('idle', 'empty', basis);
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
  return yourTurn(basis);
}
