// Numbers shown on strips. Each one states what it is measured against.

const STANDARD_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;
/** From this share of the window (percent) the context is worth a look; from the second it is going wrong. */
export const CONTEXT_WARN = 80;
export const CONTEXT_CRITICAL = 92;

/**
 * The attention level a context use earns (src/core/attention.js): 0 below CONTEXT_WARN (no signal), 1 from it, 2 from
 * CONTEXT_CRITICAL. The tower's context signal and the status line's, which it draws from Claude Code's own percentage,
 * both take their level from here.
 * @param {number} pct
 * @returns {0|1|2}
 */
export const contextLevel = (pct) => (typeof pct !== 'number' || !(pct >= CONTEXT_WARN) ? 0 : pct >= CONTEXT_CRITICAL ? 2 : 1);

/** Does a model id name the large window ("…[1m]")? */
export const namesLargeWindow = (model) => /\[1m\]/i.test(typeof model === 'string' ? model : '');

/** How many automatic compactions it takes to say where the session compacts. */
const CEILING_FROM = 2;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Where the next compaction is likely to come, read from the session's own history (LS-2): the median size its automatic
 * compactions happened at since the human last set the threshold with /autocompact (`autocompactAt`), once there are
 * CEILING_FROM of them, and how often they came (the median gap between them). Claude Code compacts near a share of its
 * window that the human can move (GROUND-TRUTH §2, the compaction size): a compaction the human asked for (`/compact`),
 * or one before the threshold moved, says nothing of where it is now. It is a reading, `basis: 'history'`, never a
 * reported figure, and it moves no signal: the context signal stays the window's.
 * @returns {{ceiling:number|null, basis:'history', distance:number|null, count:number, lastAt:number|null, cadenceMs:number|null}|null}
 *   null when the session never compacted
 */
function compactionOf(session, tokens) {
  const all = Array.isArray(session.compactions) ? session.compactions.filter((c) => c !== null && typeof c === 'object') : [];
  if (!all.length) return null;
  const since = finite(session.autocompactAt) ? session.autocompactAt : null;
  const read = all.filter((c) => c.trigger === 'auto' && finite(c.preTokens) && c.preTokens > 0 && (since === null || (finite(c.t) && c.t > since)));
  const ceiling = read.length >= CEILING_FROM ? median(read.map((c) => c.preTokens)) : null;
  const times = read.map((c) => c.t).filter(finite);
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((gap) => gap > 0);
  const last = all.at(-1);
  return {
    ceiling, basis: 'history',
    distance: ceiling !== null && finite(tokens) ? Math.max(0, ceiling - tokens) : null,
    count: all.length, lastAt: finite(last.t) ? last.t : null,
    cadenceMs: read.length >= CEILING_FROM && gaps.length ? median(gaps) : null,
  };
}

/**
 * Context usage. The transcript does not record the model's window size, so unless a hook reported
 * it the window is an assumption: 200k, widened to 1M on this session's own evidence — it has used
 * more than 200k itself, or its model id names the large window. What another session of the same
 * model id did says nothing about this one: it may have been given a different window. The model id
 * is read as written: where the session shows another text in its place (a masked export's stand-in),
 * it says what the id as written named (`modelNamesLarge`, see session.js).
 *
 * While Claude Code's status line speaks for the session it reports the window and the share of it in use (`usedPct`,
 * src/core/intake.js). That share is then the percentage, here and so for the attention's context signal and every
 * surface that shows the row: the figure the status line prints. The transcript's count stays only while it reads as
 * that figure (within a point, Claude Code's own rounding); otherwise `tokens` is null, as Claude Code's own count is
 * not reported, and no surface shows a count beside a percentage it contradicts.
 *
 * A session that has compacted also carries `compaction` (compactionOf): how far the next compaction is, read from its
 * history, beside the window's percentage and never instead of it.
 * @param {{window?:number, usedPct?:number|null}} [known] the exact window, if a hook or the status line reported it;
 *   and the percentage Claude Code measured of it, given only with the window the status line reported
 * @returns {{tokens:number|null, window:number, pct:number, windowInferred:boolean, compaction?:object}}
 *   windowInferred: the window is the assumption described above, not a reported size
 */
export function contextInfo(session, known = {}) {
  const counted = session.usage.context;
  const reported = typeof known.window === 'number' && known.window > 0;
  const named = typeof session.modelNamesLarge === 'boolean' ? session.modelNamesLarge : namesLargeWindow(session.model);
  const window = reported ? known.window : (session.usage.contextPeak > STANDARD_WINDOW || named ? LARGE_WINDOW : STANDARD_WINDOW);
  const share = (counted / window) * 100;
  const said = reported && typeof known.usedPct === 'number' && Number.isFinite(known.usedPct) ? Math.max(0, known.usedPct) : null;
  const info = said === null
    ? { tokens: counted, window, pct: Math.min(100, Math.round(share)), windowInferred: !reported }
    : { tokens: Math.abs(share - said) < 1 ? counted : null, window, pct: Math.min(100, Math.round(said)), windowInferred: false };
  const compaction = compactionOf(session, info.tokens);
  if (compaction) info.compaction = compaction;
  return info;
}
