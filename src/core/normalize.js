// Turns one raw transcript record into a small, stable shape the rest of the core understands.
// The transcript format is officially unstable (docs/GROUND-TRUTH.md), so this is the only module
// that looks at raw field names — and anything it does not recognise is surfaced as `unknown`.

const AUX_TYPES = new Set(['last-prompt', 'tools-used', 'atis-latch', 'file-history-snapshot', 'queue-operation', 'progress', 'pr-link', 'tag', 'agent-name']);
/** Marker the Centaur hook puts around a delivered directive, so delivery can be observed in the transcript. */
export const DIRECTIVE_MARK = /\[centaur:directive:([A-Za-z0-9_.-]+)\]/g;
const TASK_NOTICE = /<task-notification>[\s\S]*?<task-id>\s*([^<\s]+)\s*<\/task-id>[\s\S]*?<status>\s*([^<\s]+)\s*<\/status>/;
const TITLE_FIELDS = { 'custom-title': 'customTitle', 'ai-title': 'aiTitle', summary: 'summary' };
const SYNTHETIC = /^\s*(<(local-command-stdout|local-command-stderr|local-command-caveat|task-notification|system-reminder|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat: The messages below were generated)/;
const INTERRUPT = /^\s*\[Request interrupted by user/;
const LOCAL_OUTPUT = /^\s*<local-command-(stdout|stderr)>/;
const COMMAND = /<command-name>\s*([^<]+?)\s*<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;

const toMs = (ts) => {
  if (typeof ts === 'number') return ts;
  const ms = typeof ts === 'string' ? Date.parse(ts) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** Flattens string-or-block content to plain text (non-text blocks are skipped). */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'string' ? b : b?.type === 'text' ? b.text ?? '' : '')).filter(Boolean).join('\n');
}

function normalizeUser(raw, base) {
  const content = raw.message?.content;
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) {
    return {
      ...base, kind: 'tool_result', structured: raw.toolUseResult ?? null,
      results: content.filter((b) => b?.type === 'tool_result').map((b) => ({ id: b.tool_use_id, error: b.is_error === true, text: contentText(b.content) })),
    };
  }
  const text = contentText(content);
  if (raw.isCompactSummary) return { ...base, kind: 'compact_summary', text };
  if (INTERRUPT.test(text)) return { ...base, kind: 'interrupt', text };
  if (raw.isMeta) return { ...base, kind: 'meta', text };
  if (LOCAL_OUTPUT.test(text)) return { ...base, kind: 'meta', text, local: true };
  const origin = raw.origin?.kind;
  if (origin && origin !== 'human') return { ...base, kind: 'meta', text, origin };
  const cmd = COMMAND.exec(text);
  if (cmd) {
    const args = (COMMAND_ARGS.exec(text)?.[1] ?? '').trim();
    return { ...base, kind: 'prompt', human: !base.sidechain, text: args ? `${cmd[1]} ${args}` : cmd[1], mode: raw.permissionMode ?? null, command: cmd[1] };
  }
  if (!origin && SYNTHETIC.test(text)) return { ...base, kind: 'meta', text };
  return { ...base, kind: 'prompt', human: !base.sidechain, text, mode: raw.permissionMode ?? null };
}

function normalizeAssistant(raw, base) {
  const m = raw.message ?? {};
  const u = m.usage;
  const blocks = (Array.isArray(m.content) ? m.content : []).map((b) => {
    if (b?.type === 'text') return { type: 'text', text: b.text ?? '' };
    if (b?.type === 'thinking') return { type: 'thinking', text: b.thinking ?? '' };
    if (b?.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {} };
    return { type: b?.type ?? 'other' };
  });
  return {
    ...base, kind: 'assistant', msgId: m.id ?? null, model: m.model ?? null, stop: m.stop_reason ?? null, blocks,
    thinkingMs: typeof raw.thinkingDurationMs === 'number' ? raw.thinkingDurationMs : 0,
    apiError: raw.isApiErrorMessage === true,
    usage: u ? { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheCreate: u.cache_creation_input_tokens ?? 0 } : null,
  };
}

/**
 * @param {any} raw parsed JSONL record
 * @param {number} line zero-based line index in the transcript
 */
export function normalize(raw, line) {
  const type = raw?.type;
  const base = {
    line, kind: 'unknown', ts: toMs(raw?.timestamp), uuid: raw?.uuid ?? null, sidechain: raw?.isSidechain === true,
    cwd: raw?.cwd ?? null, branch: raw?.gitBranch ?? null, version: raw?.version ?? null, entrypoint: raw?.entrypoint ?? null,
  };
  if (type === 'user') return normalizeUser(raw, base);
  if (type === 'assistant') return normalizeAssistant(raw, base);
  if (type === 'system') {
    if (raw.subtype === 'compact_boundary') {
      return { ...base, kind: 'compact', trigger: raw.compactMetadata?.trigger ?? null, preTokens: raw.compactMetadata?.preTokens ?? null };
    }
    return { ...base, kind: 'system', subtype: raw.subtype ?? null, text: typeof raw.content === 'string' ? raw.content : '', level: raw.level ?? null };
  }
  if (type === 'attachment') {
    const a = raw.attachment ?? {};
    // A message typed while the model was busy is delivered as a queued command (shape partly inferred, see GROUND-TRUTH §2).
    if (a.type === 'queued_command' && typeof a.prompt === 'string' && a.origin?.kind === 'human') {
      return { ...base, kind: 'prompt', human: !base.sidechain, queued: true, text: a.prompt, mode: null, ts: base.ts ?? toMs(a.timestamp) };
    }
    // Only hook output can carry a delivery marker. The text sits in `content` (additional context)
    // or in `blockingError` (a Stop-hook continuation) — both measured, see GROUND-TRUTH §3.
    const hookText = typeof a.type === 'string' && a.type.startsWith('hook_') ? JSON.stringify([a.content ?? null, a.blockingError ?? null]) : '';
    return { ...base, kind: 'attachment', attachment: a.type ?? 'unknown', hookEvent: a.hookEvent ?? null, directives: [...hookText.matchAll(DIRECTIVE_MARK)].map((m) => m[1]) };
  }
  if (type === 'cost-state') {
    return { ...base, kind: 'cost', usd: Number(raw.totalCostUSD) || 0, apiMs: raw.totalAPIDuration ?? null, toolMs: raw.totalToolDuration ?? null, linesAdded: raw.totalLinesAdded ?? null, linesRemoved: raw.totalLinesRemoved ?? null };
  }
  if (type in TITLE_FIELDS) return { ...base, kind: 'title', source: type, text: String(raw[TITLE_FIELDS[type]] ?? '') };
  if (type === 'queue-operation' && raw.operation === 'enqueue') {
    // Background agents report back through the prompt queue (measured: GROUND-TRUTH §2).
    const notice = TASK_NOTICE.exec(String(raw.content ?? ''));
    if (notice) return { ...base, kind: 'task_notice', taskId: notice[1], status: notice[2] };
  }
  if (AUX_TYPES.has(type)) return { ...base, kind: 'aux', rawType: type };
  return { ...base, kind: 'unknown', rawType: typeof type === 'string' ? type : '(no type)' };
}
