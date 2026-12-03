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
 * @param {{window?:number}} [known] the exact window, if a hook reported it
 * @returns {{tokens:number, window:number, pct:number, windowInferred:boolean}}
 *   windowInferred: the window is the assumption described above, not a reported size
 */
export function contextInfo(session, known = {}) {
  const tokens = session.usage.context;
  const reported = typeof known.window === 'number' && known.window > 0;
  const named = typeof session.modelNamesLarge === 'boolean' ? session.modelNamesLarge : namesLargeWindow(session.model);
  const window = reported ? known.window : (session.usage.contextPeak > STANDARD_WINDOW || named ? LARGE_WINDOW : STANDARD_WINDOW);
  return { tokens, window, pct: Math.min(100, Math.round((tokens / window) * 100)), windowInferred: !reported };
}
