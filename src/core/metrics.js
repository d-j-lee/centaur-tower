// Numbers shown on strips. Each one states what it is measured against.

const STANDARD_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;

/**
 * Context usage. The transcript does not record the model's window size, so the window is an
 * assumption: 200k, widened to 1M once the session has demonstrably used more than 200k.
 * @param {{window?:number}} [known] exact window if a hook/statusline reported it
 */
export function contextInfo(session, known = {}) {
  const tokens = session.usage.context;
  const window = known.window ?? (session.usage.contextPeak > STANDARD_WINDOW || /\[1m\]/i.test(session.model ?? '') ? LARGE_WINDOW : STANDARD_WINDOW);
  return { tokens, window, pct: Math.min(100, Math.round((tokens / window) * 100)) };
}
