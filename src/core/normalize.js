// Turns one raw transcript record into a small, stable shape the rest of the core understands.
// The transcript format is officially unstable (docs/GROUND-TRUTH.md), so this is the only module
// that looks at raw field names — and anything it does not recognise is surfaced as `unknown`.
// It is also total: whatever JSON a line holds, it returns a record whose fields have the types
// the reducer relies on, and it never throws. A transcript is input, not something to trust.
import { NAME_KEEP, clip } from './text.js';
import { keptId } from './redact.js';

const AUX_TYPES = new Set(['last-prompt', 'tools-used', 'atis-latch', 'file-history-snapshot', 'queue-operation', 'progress', 'pr-link', 'tag', 'agent-name']);
/** Marker the Centaur hook puts around a delivered directive, so delivery can be observed in the transcript. */
export const DIRECTIVE_MARK = /\[centaur:directive:([A-Za-z0-9_.-]+)\]/g;
const TASK_ID = /<task-id>\s*([^<\s]+)\s*<\/task-id>/g;
const TASK_STATUS = /<status>\s*([^<\s]+)\s*<\/status>/g;
const TITLE_FIELDS = { 'custom-title': 'customTitle', 'ai-title': 'aiTitle', summary: 'summary' };
const SYNTHETIC = /^\s*(<(local-command-stdout|local-command-stderr|local-command-caveat|task-notification|system-reminder|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat: The messages below were generated)/;
const INTERRUPT = /^\s*\[Request interrupted by user/;
const LOCAL_OUTPUT = /^\s*<local-command-(stdout|stderr)>/;
/** A slash command is a record that *is* the wrapper — not a prompt that quotes one somewhere in its text. */
const COMMAND_WRAPPER = /^\s*<command-(name|message)>/;
const SCHEDULER = /schedul|cron|trigger|timer/i;
const NOTIFICATIONS_READ = 64;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const count = (v) => Math.max(0, num(v) ?? 0);
/** Ids and names are strings; a number is tolerated, anything else is "none". */
const label = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/**
 * A name or an id as the model keeps it: no longer than any real one is. A tool call and its
 * result are clipped alike, so they still find each other. `mask` (an export's): one that could show
 * a piece of a secret — it holds one, or it was cut — is replaced whole by its stand-in (see keptId),
 * the same for the call and its result.
 */
const name = (v, mask = null) => keptId(label(v), NAME_KEEP, mask);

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

/**
 * The structured side of a tool result, reduced to the few fields the reducer uses.
 * launched: the result says the work went to the background (measured: status "async_launched") and
 *   names what will report back — an agent by its agent id, anything else (a workflow) by a task id.
 *   A background shell is not one of these: nothing says it will ever finish.
 * notified: what the notifications a ReadNotifications call returned were — 'schedule' when one of them
 *   is a trigger that fired (measured origin "trigger_fire"), 'other' for anything else ("github_webhook"), null for none.
 */
function toolOutcome(value) {
  const o = obj(value);
  const status = str(o.status);
  const launched = status === 'async_launched' ? (label(o.taskId) || label(o.agentId) || null) : null;
  const origins = Array.isArray(o.notifications) ? o.notifications.slice(0, NOTIFICATIONS_READ).map((n) => label(obj(n).origin)).filter(Boolean) : [];
  const notified = origins.length ? (origins.some((x) => SCHEDULER.test(x)) ? 'schedule' : 'other') : null;
  return {
    interrupted: o.interrupted === true, agentId: str(o.agentId), status, taskId: label(obj(o.task).id) || null,
    launched, taskType: launched ? str(o.taskType) : null, runId: launched ? (label(o.runId) || null) : null, launchName: launched ? str(o.workflowName) : null, notified,
  };
}

/** What woke a session that no human prompted: 'task' | 'peer' | 'schedule' | 'other'. */
function wakeKind(origin, notice) {
  if (origin === 'peer') return 'peer';
  // A task notification either names the task that reported back or only says that notifications are waiting.
  if (origin === 'task-notification') return notice ? 'task' : 'other';
  return SCHEDULER.test(origin) ? 'schedule' : 'other';
}

function normalizeUser(raw, base, mask) {
  const content = obj(raw.message).content;
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) {
    return {
      ...base, kind: 'tool_result', structured: toolOutcome(raw.toolUseResult),
      results: content.filter((b) => b?.type === 'tool_result').map((b) => ({ id: name(b.tool_use_id, mask), error: b.is_error === true, text: contentText(b.content) })),
    };
  }
  const text = contentText(content);
  const mode = str(raw.permissionMode);
  if (raw.isCompactSummary) return { ...base, kind: 'compact_summary', text };
  if (INTERRUPT.test(text)) return { ...base, kind: 'interrupt', text };
  // An origin this parser cannot read is still an origin — and not "human".
  const stated = obj(raw.origin).kind;
  const origin = stated == null ? null : str(stated) ?? '(unreadable)';
  // A turn nobody typed (measured, GROUND-TRUTH §2): the record that starts it says so in `turnOrigin`.
  // Without it the same text is only context put in front of the model — it starts nothing.
  if (origin && origin !== 'human' && str(raw.turnOrigin) && !base.sidechain) {
    const notice = taskNotice(text);
    return { ...base, kind: 'wake', wake: wakeKind(origin, notice), origin, notice };
  }
  if (raw.isMeta) return { ...base, kind: 'meta', text };
  if (LOCAL_OUTPUT.test(text)) return { ...base, kind: 'meta', text, local: true };
  // Not typed by the human and starting no turn — but a task notice kept for the transcript still says a task ended.
  if (origin && origin !== 'human') return { ...base, kind: 'meta', text, origin, notice: taskNotice(text) };
  const command = COMMAND_WRAPPER.test(text) ? plainTag(text, 'command-name') : null;
  if (command) {
    const args = tagBody(text, 'command-args').trim();
    return { ...base, kind: 'prompt', human: !base.sidechain, text: args ? `${command} ${args}` : command, mode, command };
  }
  if (!origin && SYNTHETIC.test(text)) return { ...base, kind: 'meta', text };
  return { ...base, kind: 'prompt', human: !base.sidechain, text, mode };
}

function normalizeAssistant(raw, base, mask) {
  const m = obj(raw.message);
  const u = isObj(m.usage) ? m.usage : null;
  const blocks = (Array.isArray(m.content) ? m.content : []).map((b) => {
    if (b?.type === 'text') return { type: 'text', text: str(b.text) ?? '' };
    if (b?.type === 'thinking') return { type: 'thinking', text: str(b.thinking) ?? '' };
    // The input stays as it was written: tools.js is the one place that reads tool inputs, and it trusts none of it.
    // So does the name, which is read against the names of known tools. With a mask, `shown` is the name as it is
    // shown: masked before it is cut.
    if (b?.type === 'tool_use') {
      const block = { type: 'tool_use', id: name(b.id, mask), name: name(b.name) || '?', input: b.input ?? {} };
      return mask ? { ...block, shown: clip(label(mask(label(b.name))), NAME_KEEP) || '?' } : block;
    }
    return { type: str(b?.type) ?? 'other' };
  });
  const model = str(m.model);
  return {
    // modelId: the model id as written (cut as the model is): what is read — whether it is Claude Code's own, which window it names.
    ...base, kind: 'assistant', msgId: str(m.id), model: model === null ? null : name(model, mask), modelId: model === null ? null : name(model), stop: str(m.stop_reason), blocks,
    thinkingMs: count(raw.thinkingDurationMs),
    apiError: raw.isApiErrorMessage === true,
    // Claude Code writes its own messages (an API error, for one) under a model id in angle brackets; no model produced them.
    synthetic: raw.isApiErrorMessage === true || (str(m.model) ?? '').startsWith('<'),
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
 * @param {((value:any)=>any)|null} [mask] given when the record is read for an export (see createSession):
 *   the branch, the version and a tool's shown name, which are only shown, are masked before they are cut; a tool
 *   id, the model id and the mode are kept as keptId() keeps them. Every other field is as written.
 */
export function normalize(record, line, mask = null) {
  const raw = obj(record);
  const type = str(raw.type);
  const shownName = (v) => name(mask && v !== null ? mask(v) : v);
  const base = {
    line, kind: 'unknown', ts: toMs(raw.timestamp), uuid: str(raw.uuid), sidechain: raw.isSidechain === true,
    cwd: str(raw.cwd) || null, branch: shownName(str(raw.gitBranch)) || null, version: shownName(str(raw.version)) || null, entrypoint: str(raw.entrypoint) || null,
  };
  if (type === 'user') return normalizeUser(raw, base, mask);
  if (type === 'assistant') return normalizeAssistant(raw, base, mask);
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
    // A task notice delivered to a busy session arrives as a queued command; it closes its task like the queue record does.
    const notice = kind === 'queued_command' && typeof a.prompt === 'string' && obj(a.origin).kind != null ? taskNotice(a.prompt) : null;
    return { ...base, kind: 'attachment', attachment: kind ?? 'unknown', hookEvent: str(a.hookEvent), directives: kind?.startsWith('hook_') ? directivesIn([a.content, a.blockingError]) : [], notice };
  }
  if (type === 'cost-state') {
    return { ...base, kind: 'cost', usd: num(raw.totalCostUSD) ?? 0, apiMs: num(raw.totalAPIDuration), toolMs: num(raw.totalToolDuration), linesAdded: num(raw.totalLinesAdded), linesRemoved: num(raw.totalLinesRemoved) };
  }
  if (type !== null && Object.hasOwn(TITLE_FIELDS, type)) return { ...base, kind: 'title', source: type, text: str(raw[TITLE_FIELDS[type]]) ?? '' };
  // Measured on a resumed headless session (GROUND-TRUTH §2): `{type:"mode", mode:"normal", sessionId}`, nothing else.
  if (type === 'mode') return { ...base, kind: 'mode', mode: str(raw.mode) === null ? null : name(raw.mode, mask) };
  if (type === 'queue-operation' && raw.operation === 'enqueue') {
    // Background agents report back through the prompt queue (measured: GROUND-TRUTH §2).
    const notice = taskNotice(str(raw.content) ?? '');
    if (notice) return { ...base, kind: 'task_notice', ...notice };
  }
  if (type !== null && AUX_TYPES.has(type)) return { ...base, kind: 'aux', rawType: type };
  return { ...base, kind: 'unknown', rawType: type ?? '(no type)' };
}
