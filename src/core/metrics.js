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
 * @param {{window?:number, usedPct?:number|null}} [known] the exact window, if a hook or the status line reported it;
 *   and the percentage Claude Code measured of it, given only with the window the status line reported
 * @returns {{tokens:number|null, window:number, pct:number, windowInferred:boolean}}
 *   windowInferred: the window is the assumption described above, not a reported size
 */
export function contextInfo(session, known = {}) {
  const counted = session.usage.context;
  const reported = typeof known.window === 'number' && known.window > 0;
  const named = typeof session.modelNamesLarge === 'boolean' ? session.modelNamesLarge : namesLargeWindow(session.model);
  const window = reported ? known.window : (session.usage.contextPeak > STANDARD_WINDOW || named ? LARGE_WINDOW : STANDARD_WINDOW);
  const share = (counted / window) * 100;
  const said = reported && typeof known.usedPct === 'number' && Number.isFinite(known.usedPct) ? Math.max(0, known.usedPct) : null;
  if (said === null) return { tokens: counted, window, pct: Math.min(100, Math.round(share)), windowInferred: !reported };
  return { tokens: Math.abs(share - said) < 1 ? counted : null, window, pct: Math.min(100, Math.round(said)), windowInferred: false };
}
