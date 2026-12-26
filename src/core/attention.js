// Decides what deserves a human's attention, and in which order.
// Levels: 3 blocked on you · 2 going wrong · 1 worth a look · 0 for your information.
// A signal's code is worded by the interface as `sig.<code>` (web/js/i18n.js and web/js/strings/).
import { evidenceFor, namedRun } from './evidence.js';
import { contextInfo, contextLevel } from './metrics.js';
import { excerpt } from './text.js';
import { askKind } from './tools.js';
import { asRead, reportTold } from './status.js';

const LOOP_LENGTH = 3;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** When a rate-limit stop lifts: the status's word for it, else the session's last stop (the field contract's `until`, `rateLimit`). */
const rateLimitEnd = (status, s) => (finite(status.until) ? status.until : finite(s.rateLimit?.resetsAt) ? s.rateLimit.resetsAt : null);

/**
 * The calls at the end of this turn that did not go through, back to the last that did: how many failed, how many something
 * other than the human refused (`blocked`: a rule, a hook, a check nobody was there to answer), and the last of each. A
 * refused call is no failure and a failed one was not refused, so neither ends the other's count; one the human refused,
 * or Claude Code set aside for their message, counts in neither.
 */
function trailing(s) {
  const failed = { n: 0, latest: null };
  const blocked = { n: 0, latest: null };
  for (let i = s.events.length - 1; i >= 0; i -= 1) {
    const ev = s.events[i];
    if (ev.k === 'P' || ev.k === 'W') break;                // a new turn — prompted or woken — starts the count again
    if (ev.k !== 'U' || !ev.done) continue;
    if (!ev.err) break;
    const run = ev.blocked ? blocked : ev.denied ? null : failed;
    if (!run) continue;
    run.n += 1;
    run.latest ??= ev;
  }
  return { failed, blocked };
}

/**
 * The signal of a session that cannot go on without the human: its reason, at 3 when the state was observed and at 2 when
 * it was inferred. attentionFor() raises it for a session in that state; a surface that learns of a wait the session's
 * own records do not show (the cockpit's footer, of a tower approval) says it with this, so it is told as the core tells it.
 * @param {{reason:string, basis:string, since?:number|null}} status @param {string} [text] what the session asks
 * @returns {{code:string, level:2|3, since:number|null, text:string}}
 */
export function needsYouSignal(status, text = '') {
  return { code: status.reason, level: status.basis === 'observed' ? 3 : 2, since: status.since ?? null, text };
}

/**
 * @param {object} [ctx] the status context, plus `evidence`: the result of evidenceFor() when the
 *   caller already has it — the index does, and its version includes what the subagents did
 * @returns {{code:string, level:0|1|2|3, since:number, text?:string, n?:number, until?:number|null, auto?:true}[]} most urgent
 *   first. `until`: when a rate-limit stop (`rate_limited`) lifts · `auto`: Claude Code is expected to continue then (D87).
 *   A session waiting on the human says why by its status's reason (needsYouSignal): an MCP input dialog (`elicitation`)
 *   and a lifted limit Claude Code waits for Enter after (`quota_enter`) among them (D86, D87)
 */
export function attentionFor(given, status, ctx = {}) {
  // The session as its state read it: a turn only the Interrupt report says was cut reads as the cut recorded (G-N3) —
  // newer than the human saw from the cut, its ended calls asking nothing.
  const s = asRead(given, ctx);
  const out = [];
  const add = (code, level, extra = {}) => out.push({ code, level, since: status.since, ...extra });
  const live = status.state === 'working' || status.state === 'needs_you';

  if (status.state === 'needs_you') {
    const asking = [...s.pending.values()].find((p) => askKind(p.name));
    const waitingTool = [...s.pending.values()].at(-1);
    const text = asking ? asking.label : waitingTool ? `${waitingTool.name}: ${waitingTool.label}` : '';
    out.push(needsYouSignal(status, text));
  }
  if (live) {
    // At most one of the two: a call that fails again and again is what goes wrong, whatever is refused beside it.
    const { failed, blocked } = trailing(s);
    const [code, run] = failed.n >= LOOP_LENGTH ? ['error_loop', failed] : ['blocked_loop', blocked];
    if (run.n >= LOOP_LENGTH) add(code, 2, { n: run.n, text: run.latest.label ?? '' });
    const c = contextInfo(s, ctx.context);
    const level = contextLevel(c.pct);
    if (level) add('context_high', level, { n: c.pct });
  }
  if (status.state === 'your_turn') {
    const ev = ctx.evidence ?? evidenceFor(s);
    // The run to name is the latest one of a category in that state (namedRun, the lite detail names the same).
    const latestRun = (outcome) => namedRun(ev, outcome)?.cmd ?? '';
    // What went wrong comes before the report that may claim everything went right.
    if (status.reason === 'turn_failed') add('turn_failed', 2, { text: s.lastText ? excerpt(s.lastText.text, 140) : '' });
    // A usage limit stopped it and has lifted, and nothing took the turn up: the human's to prompt again, as a failed turn
    // was before (D87) — at its level, under its own code, with the same last words.
    else if (status.reason === 'limit_lifted') add('limit_lifted', 2, { text: s.lastText ? excerpt(s.lastText.text, 140) : '' });
    // A rate limit stopped it: nothing failed, and nothing goes on before the reset. The code and the time, and whether
    // Claude Code is expected to continue on its own then (`auto`, D87); the surfaces word them.
    else if (status.reason === 'rate_limited') add('rate_limited', 2, { until: rateLimitEnd(status, s), ...(status.auto === true ? { auto: true } : {}) });
    if (ev.state === 'failing') add('failing', 2, { text: latestRun('fail') });
    // Nothing changed, yet the latest run of a kind of check failed: it is not a failure this session made,
    // and it is not news to file under an ordinary report either.
    else if (ev.state === 'na' && Object.values(ev.checks ?? {}).includes('fail')) add('check_failed', 2, { text: latestRun('fail') });
    // A turn that ended with no text is to be looked at too: the last words are an earlier moment's, not its report.
    // Where the session said something after a report still unread, the report is what there is to look at.
    const said = status.report === undefined ? s.lastText : reportTold(s, ctx.seenTs ?? 0);
    if ((ctx.seenTs ?? 0) < (s.lastTs ?? 0)) add('review', 1, { text: said && status.noReport !== true ? excerpt(said.text, 140) : '' });
    if (ev.state === 'none' || ev.state === 'stale') add('unverified', 0, { n: ev.editsAfter });
    else if (ev.state === 'unclear') add('unclear', 0, { text: latestRun('masked') });
  }
  if (status.reason === 'interrupted') add('interrupted', 0);
  return out.sort((a, b) => b.level - a.level);
}

/** Single number for ordering sessions on the radar: urgency first, then how long it has waited. `now`: the caller's clock. */
export function attentionScore(signals, now) {
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError('attentionScore needs now: the time is the caller\'s to give');
  if (!signals.length) return 0;
  const top = signals[0];
  const waitedMin = Math.max(0, (now - (top.since ?? now)) / 60_000);
  return top.level * 1000 + Math.min(999, Math.round(waitedMin));
}
