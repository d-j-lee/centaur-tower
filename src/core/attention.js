// Decides what deserves a human's attention, and in which order.
// Levels: 3 blocked on you · 2 going wrong · 1 worth a look · 0 for your information.
// A signal's code is worded by the interface as `sig.<code>` (web/js/i18n.js and web/js/strings/).
import { evidenceFor } from './evidence.js';
import { contextInfo } from './metrics.js';
import { excerpt } from './text.js';
import { askKind } from './tools.js';

const LOOP_LENGTH = 3;
const CONTEXT_WARN = 80;
const CONTEXT_CRITICAL = 92;

function trailingErrors(s) {
  let n = 0;
  for (let i = s.events.length - 1; i >= 0; i -= 1) {
    const ev = s.events[i];
    if (ev.k === 'P' || ev.k === 'W') break;                // a new turn — prompted or woken — starts the count again
    if (ev.k !== 'U' || !ev.done) continue;
    if (!ev.err) break;
    n += 1;
  }
  return n;
}

/**
 * @param {object} [ctx] the status context, plus `evidence`: the result of evidenceFor() when the
 *   caller already has it — the index does, and its version includes what the subagents did
 * @returns {{code:string, level:0|1|2|3, since:number, text?:string, n?:number}[]} most urgent first
 */
export function attentionFor(s, status, ctx = {}) {
  const out = [];
  const add = (code, level, extra = {}) => out.push({ code, level, since: status.since, ...extra });
  const live = status.state === 'working' || status.state === 'needs_you';

  if (status.state === 'needs_you') {
    const asking = [...s.pending.values()].find((p) => askKind(p.name));
    const waitingTool = [...s.pending.values()].at(-1);
    const text = asking ? asking.label : waitingTool ? `${waitingTool.name}: ${waitingTool.label}` : '';
    add(status.reason, status.basis === 'observed' ? 3 : 2, { text });
  }
  if (live) {
    const failures = trailingErrors(s);
    if (failures >= LOOP_LENGTH) add('error_loop', 2, { n: failures, text: [...s.events].reverse().find((e) => e.k === 'U' && e.err)?.label ?? '' });
    const c = contextInfo(s, ctx.context);
    if (c.pct >= CONTEXT_WARN) add('context_high', c.pct >= CONTEXT_CRITICAL ? 2 : 1, { n: c.pct });
  }
  if (status.state === 'your_turn') {
    const ev = ctx.evidence ?? evidenceFor(s);
    // The run to name is the latest one of a category in that state — not simply the last check that
    // ran, and never one that ran somewhere else: that one decided nothing.
    const latestRun = (outcome) => ev.runs.findLast((r) => !r.elsewhere && ev.checks[r.category] === outcome)?.cmd ?? '';
    // What went wrong comes before the report that may claim everything went right.
    if (status.reason === 'turn_failed') add('turn_failed', 2, { text: s.lastText ? excerpt(s.lastText.text, 140) : '' });
    if (ev.state === 'failing') add('failing', 2, { text: latestRun('fail') });
    // Nothing changed, yet the latest run of a kind of check failed (S14): it is not a failure this session made,
    // and it is not news to file under an ordinary report either.
    else if (ev.state === 'na' && Object.values(ev.checks ?? {}).includes('fail')) add('check_failed', 2, { text: latestRun('fail') });
    if ((ctx.seenTs ?? 0) < (s.lastTs ?? 0)) add('review', 1, { text: s.lastText ? excerpt(s.lastText.text, 140) : '' });
    if (ev.state === 'none' || ev.state === 'stale') add('unverified', 0, { n: ev.editsAfter });
    else if (ev.state === 'unclear') add('unclear', 0, { text: latestRun('masked') });
  }
  if (status.reason === 'interrupted') add('interrupted', 0);
  const unknown = Object.values(s.drift.unknown).reduce((a, b) => a + b, 0);
  if (unknown && ctx.reportDrift) add('drift', 0, { n: unknown });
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
