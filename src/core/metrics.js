// Numbers shown on strips. Each one states what it is measured against.

const STANDARD_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;

/**
 * Context usage. The transcript does not record the model's window size, so the window is an
 * assumption: 200k, widened to 1M once this session — or any session of the same model — has
 * demonstrably used more than 200k.
 * @param {{window?:number, modelPeak?:number}} [known] exact window if a hook reported it; largest context seen for this model
 */
export function contextInfo(session, known = {}) {
  const tokens = session.usage.context;
  const seen = Math.max(session.usage.contextPeak, known.modelPeak ?? 0);
  const window = known.window ?? (seen > STANDARD_WINDOW || /\[1m\]/i.test(session.model ?? '') ? LARGE_WINDOW : STANDARD_WINDOW);
  return { tokens, window, pct: Math.min(100, Math.round((tokens / window) * 100)) };
}
