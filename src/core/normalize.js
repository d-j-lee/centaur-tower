// Turns one raw transcript record into a small, stable shape the rest of the core understands.
// The transcript format is officially unstable (docs/GROUND-TRUTH.md), so this is the only module
// that looks at raw field names — and anything it does not recognise is surfaced as `unknown`.
// It is also total: whatever JSON a line holds, it returns a record whose fields have the types
// the reducer relies on, and it never throws. A transcript is input, not something to trust.

const AUX_TYPES = new Set(['last-prompt', 'tools-used', 'atis-latch', 'file-history-snapshot', 'queue-operation', 'progress', 'pr-link', 'tag', 'agent-name']);
/** Marker the Centaur hook puts around a delivered directive, so delivery can be observed in the transcript. */
export const DIRECTIVE_MARK = /\[centaur:directive:([A-Za-z0-9_.-]+)\]/g;
const TASK_ID = /<task-id>\s*([^<\s]+)\s*<\/task-id>/g;
const TASK_STATUS = /<status>\s*([^<\s]+)\s*<\/status>/g;
const TITLE_FIELDS = { 'custom-title': 'customTitle', 'ai-title': 'aiTitle', summary: 'summary' };
const SYNTHETIC = /^\s*(<(local-command-stdout|local-command-stderr|local-command-caveat|task-notification|system-reminder|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat: The messages below were generated)/;
const INTERRUPT = /^\s*\[Request interrupted by user/;
const LOCAL_OUTPUT = /^\s*<local-command-(stdout|stderr)>/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const count = (v) => Math.max(0, num(v) ?? 0);
/** Ids and names are strings; a number is tolerated, anything else is "none". */
const label = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

const toMs = (ts) => {
  if (typeof ts === 'number') return num(ts);
  const ms = typeof ts === 'string' ? Date.parse(ts) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** Flattens string-or-block content to plain text (non-text blocks are skipped). */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'string' ? b : b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
}

// The three readers below walk the text with indexOf instead of one lazy regex: a prompt or a
// notification can be a megabyte of anything, and `[\s\S]*?` between two tags backtracks for minutes.

/** Body of the first `<tag>…</tag>` that holds plain text (no nested tag), trimmed; null when there is none. */
function plainTag(text, tag) {
  const open = `<${tag}>`;
  for (let at = text.indexOf(open); at !== -1; at = text.indexOf(open, at + 1)) {
    const end = text.indexOf('<', at + open.length);
    if (end === -1) return null;
    const body = text.startsWith(`</${tag}>`, end) ? text.slice(at + open.length, end).trim() : '';
    if (body) return body;
  }
  return null;
}

/** Everything between the first `<tag>` and the next `</tag>`. */
function tagBody(text, tag) {
  const open = text.indexOf(`<${tag}>`);
  const close = open === -1 ? -1 : text.indexOf(`</${tag}>`, open);
  return close === -1 ? '' : text.slice(open + tag.length + 2, close);
}

/** Background agents report back as `<task-notification>…<task-id>…</task-id>…<status>…</status>`. */
function taskNotice(text) {
  const start = text.indexOf('<task-notification>');
  if (start === -1) return null;
  TASK_ID.lastIndex = start;
  const id = TASK_ID.exec(text);
  if (!id) return null;
  TASK_STATUS.lastIndex = TASK_ID.lastIndex;
  const status = TASK_STATUS.exec(text);
  return status ? { taskId: id[1], status: status[1] } : null;
}

/** The structured side of a tool result, reduced to the few fields the reducer uses. */
function toolOutcome(value) {
  const o = obj(value);
  return { interrupted: o.interrupted === true, agentId: str(o.agentId), status: str(o.status), taskId: label(obj(o.task).id) || null };
}

function normalizeUser(raw, base) {
  const content = obj(raw.message).content;
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) {
    return {
      ...base, kind: 'tool_result', structured: toolOutcome(raw.toolUseResult),
      results: content.filter((b) => b?.type === 'tool_result').map((b) => ({ id: label(b.tool_use_id), error: b.is_error === true, text: contentText(b.content) })),
    };
  }
  const text = contentText(content);
  const mode = str(raw.permissionMode);
  if (raw.isCompactSummary) return { ...base, kind: 'compact_summary', text };
  if (INTERRUPT.test(text)) return { ...base, kind: 'interrupt', text };
  if (raw.isMeta) return { ...base, kind: 'meta', text };
  if (LOCAL_OUTPUT.test(text)) return { ...base, kind: 'meta', text, local: true };
  // An origin this parser cannot read is still an origin — and not "human".
  const stated = obj(raw.origin).kind;
  const origin = stated == null ? null : str(stated) ?? '(unreadable)';
  if (origin && origin !== 'human') return { ...base, kind: 'meta', text, origin };
  const command = plainTag(text, 'command-name');
  if (command) {
    const args = tagBody(text, 'command-args').trim();
    return { ...base, kind: 'prompt', human: !base.sidechain, text: args ? `${command} ${args}` : command, mode, command };
  }
  if (!origin && SYNTHETIC.test(text)) return { ...base, kind: 'meta', text };
  return { ...base, kind: 'prompt', human: !base.sidechain, text, mode };
}

function normalizeAssistant(raw, base) {
  const m = obj(raw.message);
  const u = isObj(m.usage) ? m.usage : null;
  const blocks = (Array.isArray(m.content) ? m.content : []).map((b) => {
    if (b?.type === 'text') return { type: 'text', text: str(b.text) ?? '' };
    if (b?.type === 'thinking') return { type: 'thinking', text: str(b.thinking) ?? '' };
    // The input stays as it was written: tools.js is the one place that reads tool inputs, and it trusts none of it.
    if (b?.type === 'tool_use') return { type: 'tool_use', id: label(b.id), name: label(b.name) || '?', input: b.input ?? {} };
    return { type: str(b?.type) ?? 'other' };
  });
  return {
    ...base, kind: 'assistant', msgId: str(m.id), model: str(m.model), stop: str(m.stop_reason), blocks,
    thinkingMs: count(raw.thinkingDurationMs),
    apiError: raw.isApiErrorMessage === true,
    usage: u ? { input: count(u.input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens), cacheCreate: count(u.cache_creation_input_tokens) } : null,
  };
}

/** Directive markers in a hook's output: a string, or strings a few levels down in lists and objects. */
function directivesIn(value, depth = 0, found = []) {
  if (typeof value === 'string') for (const m of value.matchAll(DIRECTIVE_MARK)) found.push(m[1]);
  else if (value !== null && typeof value === 'object' && depth < 6) for (const v of Object.values(value)) directivesIn(v, depth + 1, found);
  return found;
}

/**
 * @param {any} record parsed JSONL record — any JSON value
 * @param {number} line zero-based line index in the transcript
 */
export function normalize(record, line) {
  const raw = obj(record);
  const type = str(raw.type);
  const base = {
    line, kind: 'unknown', ts: toMs(raw.timestamp), uuid: str(raw.uuid), sidechain: raw.isSidechain === true,
    cwd: str(raw.cwd) || null, branch: str(raw.gitBranch) || null, version: str(raw.version) || null, entrypoint: str(raw.entrypoint) || null,
  };
  if (type === 'user') return normalizeUser(raw, base);
  if (type === 'assistant') return normalizeAssistant(raw, base);
  if (type === 'system') {
    if (raw.subtype === 'compact_boundary') {
      const meta = obj(raw.compactMetadata);
      return { ...base, kind: 'compact', trigger: str(meta.trigger), preTokens: num(meta.preTokens) };
    }
    return { ...base, kind: 'system', subtype: str(raw.subtype), text: str(raw.content) ?? '', level: str(raw.level) };
  }
  if (type === 'attachment') {
    const a = obj(raw.attachment);
    const kind = str(a.type);
    // A message typed while the model was busy is delivered as a queued command (shape partly inferred, see GROUND-TRUTH §2).
    if (kind === 'queued_command' && typeof a.prompt === 'string' && obj(a.origin).kind === 'human') {
      return { ...base, kind: 'prompt', human: !base.sidechain, queued: true, text: a.prompt, mode: null, ts: base.ts ?? toMs(a.timestamp) };
    }
    // Only hook output can carry a delivery marker. The text sits in `content` (additional context)
    // or in `blockingError` (a Stop-hook continuation) — both measured, see GROUND-TRUTH §3.
    return { ...base, kind: 'attachment', attachment: kind ?? 'unknown', hookEvent: str(a.hookEvent), directives: kind?.startsWith('hook_') ? directivesIn([a.content, a.blockingError]) : [] };
  }
  if (type === 'cost-state') {
    return { ...base, kind: 'cost', usd: num(raw.totalCostUSD) ?? 0, apiMs: num(raw.totalAPIDuration), toolMs: num(raw.totalToolDuration), linesAdded: num(raw.totalLinesAdded), linesRemoved: num(raw.totalLinesRemoved) };
  }
  if (type !== null && Object.hasOwn(TITLE_FIELDS, type)) return { ...base, kind: 'title', source: type, text: str(raw[TITLE_FIELDS[type]]) ?? '' };
  if (type === 'queue-operation' && raw.operation === 'enqueue') {
    // Background agents report back through the prompt queue (measured: GROUND-TRUTH §2).
    const notice = taskNotice(str(raw.content) ?? '');
    if (notice) return { ...base, kind: 'task_notice', ...notice };
  }
  if (type !== null && AUX_TYPES.has(type)) return { ...base, kind: 'aux', rawType: type };
  return { ...base, kind: 'unknown', rawType: type ?? '(no type)' };
}
