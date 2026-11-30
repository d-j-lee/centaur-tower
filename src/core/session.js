// The session reducer: folds normalized records into one compact, append-only session model.
// It keeps summaries and line references, never whole transcripts — raw content is re-read on demand.
import { normalize } from './normalize.js';
import { classifyCommand } from './evidence.js';
import { clip, countLines, firstLine, headline, relPath } from './text.js';
import { AGENT_TOOLS, EDIT_TOOLS, FILE_TOOLS, SHELL_TOOLS, describeTool, filePathOf, toolClass } from './tools.js';

const TEXT_KEEP = 4000;

/** @param {{id:string, file:string, project:string, agent?:object|null}} o */
export function createSession({ id, file, project, agent = null }) {
  return {
    id, file, project, agent,
    cwd: null, branch: null, version: null, entrypoint: null, model: null,
    titles: { custom: null, ai: null, summary: null },
    firstTs: null, lastTs: null, lines: 0, badLines: 0, rev: 0,
    events: [],
    counts: { prompts: 0, assistant: 0, tools: 0, toolErrors: 0, edits: 0, thinkingMs: 0, compactions: 0, meta: 0, interrupts: 0 },
    usage: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, context: 0, contextPeak: 0, messages: 0 },
    usageByMsg: new Map(),
    tools: {},
    files: new Map(),
    editLines: [],
    commands: [],
    intents: [],
    pending: new Map(),
    agents: [],
    tasks: [],
    taskLog: [],
    drift: { unknown: {}, attachments: {} },
    last: { kind: null, ts: null, stop: null, line: -1 },
    lastText: null,
    open: new Map(),
  };
}

export function sessionTitle(s) {
  return s.titles.custom || s.titles.ai || s.titles.summary || (s.intents[0] ? headline(s.intents[0].text, 80) : '') || s.agent?.description || '';
}

function touchFile(s, input, name, ev) {
  const raw = filePathOf(input);
  if (!raw) return;
  const key = relPath(raw, s.cwd);
  let f = s.files.get(key);
  if (!f) { f = { path: key, reads: 0, edits: 0, writes: 0, added: 0, removed: 0, first: ev.t, last: ev.t, lastLine: ev.l }; s.files.set(key, f); }
  f.last = ev.t; f.lastLine = ev.l;
  if (!EDIT_TOOLS.has(name)) { f.reads += 1; return; }
  if (name === 'Write') { f.writes += 1; f.added += countLines(input.content); }
  else {
    f.edits += 1;
    const edits = Array.isArray(input.edits) ? input.edits : [input];
    for (const e of edits) { f.added += countLines(e.new_string); f.removed += countLines(e.old_string); }
  }
  s.counts.edits += 1;
  s.editLines.push(ev.l);
}

function setTaskStatus(s, id, status, subject, ev) {
  let task = s.tasks.find((t) => t.id === id);
  if (!task) { task = { id, subject: subject ?? `#${id}`, activeForm: null, status: 'pending' }; s.tasks.push(task); }
  if (subject) task.subject = subject;
  if (!status || status === task.status) return;
  task.status = status;
  s.taskLog.push({ id, subject: task.subject, status, ts: ev.t, line: ev.l });
  s.events.push({ k: 'K', l: ev.l, t: ev.t, id, subject: task.activeForm || task.subject, status });
}

function onToolUse(s, rec, block) {
  const { label, detail } = describeTool(block.name, block.input, s.cwd);
  const ev = { k: 'U', l: rec.line, t: rec.ts ?? s.lastTs, id: block.id, name: block.name, cls: toolClass(block.name), label, detail, done: false, err: false, ms: null, head: '', rl: null };
  s.events.push(ev);
  s.pending.set(block.id, ev);
  s.counts.tools += 1;
  s.tools[block.name] = (s.tools[block.name] ?? 0) + 1;
  const input = block.input ?? {};
  if (FILE_TOOLS.has(block.name)) touchFile(s, input, block.name, ev);
  if (SHELL_TOOLS.has(block.name)) {
    const cmd = String(input.command ?? '');
    s.commands.push({ id: block.id, line: rec.line, ts: ev.t, cmd, desc: input.description ?? '', category: classifyCommand(cmd), ok: null, exit: null, ms: null, interrupted: false, background: input.run_in_background === true });
  }
  if (AGENT_TOOLS.has(block.name)) {
    s.agents.push({ toolUseId: block.id, line: rec.line, type: input.subagent_type ?? 'general-purpose', description: String(input.description ?? ''), background: input.run_in_background === true, startTs: ev.t, endTs: null, agentId: null, status: 'running' });
  }
  if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
    const before = new Map(s.tasks.map((t) => [t.subject, t.status]));
    s.tasks = input.todos.map((t, i) => ({ id: String(i + 1), subject: String(t.content ?? ''), activeForm: t.activeForm ?? null, status: t.status ?? 'pending' }));
    for (const t of s.tasks) {
      if (before.get(t.subject) === t.status) continue;
      s.taskLog.push({ id: t.id, subject: t.subject, status: t.status, ts: ev.t, line: ev.l });
      if (t.status === 'in_progress') s.events.push({ k: 'K', l: ev.l, t: ev.t, id: t.id, subject: t.activeForm || t.subject, status: t.status });
    }
  }
  if (block.name === 'TaskCreate' || block.name === 'TaskUpdate') s.open.set(block.id, { name: block.name, input, ev });
}

function onToolResult(s, rec, result) {
  const ev = s.pending.get(result.id);
  if (!ev) return;
  s.pending.delete(result.id);
  ev.done = true; ev.err = result.error; ev.rl = rec.line;
  ev.ms = rec.ts !== null && ev.t !== null ? Math.max(0, rec.ts - ev.t) : null;
  ev.head = result.error ? clip(result.text.trim(), 300) : firstLine(result.text, 160);
  ev.bytes = result.text.length;
  if (result.error) s.counts.toolErrors += 1;
  const st = rec.structured && typeof rec.structured === 'object' ? rec.structured : {};
  if (SHELL_TOOLS.has(ev.name)) {
    const c = s.commands.find((x) => x.id === result.id);
    if (c) {
      c.ok = !result.error; c.ms = ev.ms; c.interrupted = st.interrupted === true;
      c.exit = result.error ? Number(/Exit code (\d+)/.exec(result.text)?.[1] ?? 1) : 0;
    }
  }
  if (AGENT_TOOLS.has(ev.name)) {
    const a = s.agents.find((x) => x.toolUseId === result.id);
    if (a) {
      a.agentId = st.agentId ?? /agentId: ([a-zA-Z0-9]+)/.exec(result.text)?.[1] ?? null;
      a.status = result.error ? 'failed' : (st.status ?? 'completed');
      a.endTs = a.status === 'async_launched' ? null : rec.ts;
    }
  }
  const open = s.open.get(result.id);
  if (open) {
    s.open.delete(result.id);
    if (result.error) return;
    if (open.name === 'TaskCreate') {
      const id = String(st.task?.id ?? /Task #(\d+)/.exec(result.text)?.[1] ?? s.tasks.length + 1);
      s.tasks.push({ id, subject: String(open.input.subject ?? ''), activeForm: open.input.activeForm ?? null, status: 'pending' });
    } else {
      setTaskStatus(s, String(open.input.taskId ?? ''), open.input.status, open.input.subject, { t: rec.ts ?? ev.t, l: open.ev.l });
    }
  }
}

function onAssistant(s, rec) {
  s.counts.assistant += 1;
  if (rec.model && !rec.model.startsWith('<')) s.model = rec.model;
  if (rec.usage && rec.msgId) {
    const prev = s.usageByMsg.get(rec.msgId);
    const u = s.usage;
    if (prev) { u.input -= prev.input; u.output -= prev.output; u.cacheRead -= prev.cacheRead; u.cacheCreate -= prev.cacheCreate; } else u.messages += 1;
    u.input += rec.usage.input; u.output += rec.usage.output; u.cacheRead += rec.usage.cacheRead; u.cacheCreate += rec.usage.cacheCreate;
    s.usageByMsg.set(rec.msgId, rec.usage);
    u.context = rec.usage.input + rec.usage.cacheRead + rec.usage.cacheCreate;
    u.contextPeak = Math.max(u.contextPeak, u.context);
  }
  if (rec.thinkingMs) s.counts.thinkingMs += rec.thinkingMs;
  for (const b of rec.blocks) {
    if (b.type === 'text' && b.text.trim()) {
      s.events.push({ k: 'A', l: rec.line, t: rec.ts ?? s.lastTs, text: clip(b.text, TEXT_KEEP), stop: rec.stop, apiError: rec.apiError });
      s.lastText = { line: rec.line, ts: rec.ts, text: clip(b.text, TEXT_KEEP) };
    } else if (b.type === 'thinking') {
      s.events.push({ k: 'H', l: rec.line, t: rec.ts ?? s.lastTs, ms: rec.thinkingMs });
    } else if (b.type === 'tool_use') onToolUse(s, rec, b);
  }
  s.last = { kind: 'assistant', ts: rec.ts ?? s.lastTs, stop: rec.stop, line: rec.line };
}

/** Applies one normalized record. Mutates and returns the session. */
export function apply(s, rec) {
  s.rev += 1;
  if (rec.ts !== null) { s.firstTs ??= rec.ts; s.lastTs = Math.max(s.lastTs ?? 0, rec.ts); }
  if (rec.cwd && !s.cwd) s.cwd = rec.cwd;
  if (rec.branch) s.branch = rec.branch;
  if (rec.version) s.version = rec.version;
  if (rec.entrypoint) s.entrypoint = rec.entrypoint;
  const t = rec.ts ?? s.lastTs;
  switch (rec.kind) {
    case 'prompt':
      s.events.push({ k: 'P', l: rec.line, t, text: clip(rec.text, TEXT_KEEP), human: rec.human, mode: rec.mode });
      if (rec.human) { s.counts.prompts += 1; s.intents.push({ n: s.intents.length + 1, line: rec.line, ts: t, text: clip(rec.text, TEXT_KEEP) }); }
      s.last = { kind: 'prompt', ts: t, stop: null, line: rec.line };
      break;
    case 'assistant': onAssistant(s, rec); break;
    case 'tool_result':
      for (const r of rec.results) onToolResult(s, rec, r);
      s.last = { kind: 'tool_result', ts: t, stop: null, line: rec.line };
      break;
    case 'meta': s.counts.meta += 1; break;
    case 'interrupt':
      s.counts.interrupts += 1;
      s.events.push({ k: 'I', l: rec.line, t });
      s.last = { kind: 'interrupt', ts: t, stop: null, line: rec.line };
      break;
    case 'compact':
      s.counts.compactions += 1;
      s.events.push({ k: 'C', l: rec.line, t, trigger: rec.trigger, preTokens: rec.preTokens });
      break;
    case 'task_notice': {
      const a = s.agents.find((x) => x.agentId === rec.taskId);
      if (a) { a.status = rec.status; a.endTs = t; }
      break;
    }
    case 'title': if (rec.text) s.titles[rec.source === 'custom-title' ? 'custom' : rec.source === 'ai-title' ? 'ai' : 'summary'] = clip(rec.text, 160); break;
    case 'system': if (rec.level === 'error' || rec.subtype === 'api_error') s.events.push({ k: 'S', l: rec.line, t, text: clip(rec.text || rec.subtype || 'error', 300) }); break;
    case 'attachment': s.drift.attachments[rec.attachment] = (s.drift.attachments[rec.attachment] ?? 0) + 1; break;
    case 'unknown': s.drift.unknown[rec.rawType] = (s.drift.unknown[rec.rawType] ?? 0) + 1; break;
    default: break;
  }
  return s;
}

/** Parses and applies one transcript line. Blank lines are ignored; broken JSON is counted. */
export function ingestLine(s, text, line) {
  if (!text || !text.trim()) return false;
  let raw;
  try { raw = JSON.parse(text); } catch { s.badLines += 1; return false; }
  s.lines += 1;
  apply(s, normalize(raw, line));
  return true;
}
