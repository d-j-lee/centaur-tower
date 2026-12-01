// Numbers shown on strips. Each one states what it is measured against.

const STANDARD_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;

/**
 * Context usage. The transcript does not record the model's window size, so unless a hook reported
 * it the window is an assumption: 200k, widened to 1M on this session's own evidence — it has used
 * more than 200k itself, or its model id names the large window. What another session of the same
 * model id did says nothing about this one: it may have been given a different window.
 * @param {{window?:number}} [known] the exact window, if a hook reported it
 * @returns {{tokens:number, window:number, pct:number, windowInferred:boolean}}
 *   windowInferred: the window is the assumption described above, not a reported size
 */
export function contextInfo(session, known = {}) {
  const tokens = session.usage.context;
  const reported = typeof known.window === 'number' && known.window > 0;
  const window = reported ? known.window : (session.usage.contextPeak > STANDARD_WINDOW || /\[1m\]/i.test(session.model ?? '') ? LARGE_WINDOW : STANDARD_WINDOW);
  return { tokens, window, pct: Math.min(100, Math.round((tokens / window) * 100)), windowInferred: !reported };
}
