// The session reducer: folds normalized records into one compact, append-only session model.
// It keeps summaries and line references, never whole transcripts — raw content is re-read on demand.
import { normalize } from './normalize.js';
import { analyzeCommand } from './shell.js';
import { clip, countLines, firstLine, headline, relPath } from './text.js';
import { AGENT_TOOLS, EDIT_TOOLS, FILE_TOOLS, SHELL_TOOLS, describeTool, filePathOf, toolClass } from './tools.js';

const TEXT_KEEP = 4000;
const COMMAND_KEEP = 600;
/** Slash commands that never reach the model. Others are detected by the local output record that follows them. */
const LOCAL_COMMANDS = new Set(['/model', '/clear', '/help', '/config', '/cost', '/status', '/login', '/logout', '/rename', '/export', '/permissions', '/hooks', '/mcp', '/memory', '/context', '/usage', '/fast', '/effort', '/theme', '/plugin', '/agents', '/resume', '/doctor', '/exit', '/quit', '/vim', '/statusline', '/terminal-setup']);

/** @param {{id:string, file:string, project:string, agent?:object|null}} o */
export function createSession({ id, file, project, agent = null }) {
  return {
    id, file, project, agent,
    cwd: null, branch: null, version: null, entrypoint: null, model: null,
    titles: { custom: null, ai: null, summary: null },
    firstTs: null, lastTs: null, lines: 0, badLines: 0, rev: 0,
    events: [],
    counts: { prompts: 0, assistant: 0, tools: 0, toolErrors: 0, edits: 0, thinkingMs: 0, compactions: 0, meta: 0, interrupts: 0, sidechain: 0 },
    usage: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, context: 0, contextPeak: 0, messages: 0 },
    usageByMsg: new Map(),
    tools: {},
    files: new Map(),
    changeLines: [],          // lines of every observed project change: Edit/Write calls and mutating shell commands
    commands: [],
    commandById: new Map(),
    intents: [],
    pending: new Map(),
    agents: [],
    agentByTool: new Map(),
    tasks: [],
    taskLog: [],
    deliveredDirectives: new Set(),
    cost: null,               // Claude Code's own end-of-session cost record, when present
    drift: { unknown: {}, attachments: {} },
    last: { kind: null, ts: null, stop: null, line: -1, apiError: false },
    lastText: null,
    creating: new Map(),      // TaskCreate calls waiting for the id in their result
    slash: null,              // the most recent slash-command prompt, in case it turns out to be local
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
  // Scratch files outside the project do not change what a check verified.
  const absolute = /^(\/|[A-Za-z]:[\\/]|~)/.test(String(raw));
  if (!s.cwd || !absolute || key !== String(raw).replace(/\\/g, '/')) s.changeLines.push(ev.l);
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

/** Tool calls nobody is waiting for any more: the human moved on or interrupted. */
function orphanPending(s) {
  for (const ev of s.pending.values()) ev.orphan = true;
  s.pending.clear();
  s.creating.clear();
}

function onToolUse(s, rec, block) {
  const input = block.input ?? {};
  const { label, detail } = describeTool(block.name, input, s.cwd);
  const ev = { k: 'U', l: rec.line, t: rec.ts ?? s.lastTs, id: block.id, name: block.name, cls: toolClass(block.name), label, detail, done: false, err: false, ms: null, head: '', rl: null };
  // Task bookkeeping is applied when it is issued, so it keeps its place among parallel tool calls.
  if (block.name === 'TaskUpdate') setTaskStatus(s, String(input.taskId ?? ''), input.status, input.subject, ev);
  if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
    const before = new Map(s.tasks.map((t) => [t.subject, t.status]));
    s.tasks = input.todos.map((t, i) => ({ id: String(i + 1), subject: String(t.content ?? ''), activeForm: t.activeForm ?? null, status: t.status ?? 'pending' }));
    for (const t of s.tasks) {
      if (before.get(t.subject) === t.status) continue;
      s.taskLog.push({ id: t.id, subject: t.subject, status: t.status, ts: ev.t, line: ev.l });
      if (t.status === 'in_progress') s.events.push({ k: 'K', l: ev.l, t: ev.t, id: t.id, subject: t.activeForm || t.subject, status: t.status });
    }
  }
  s.events.push(ev);
  s.pending.set(block.id, ev);
  s.counts.tools += 1;
  s.tools[block.name] = (s.tools[block.name] ?? 0) + 1;
  if (FILE_TOOLS.has(block.name)) touchFile(s, input, block.name, ev);
  if (SHELL_TOOLS.has(block.name)) {
    const full = String(input.command ?? '');
    const a = analyzeCommand(full, s.cwd ?? '');
    const c = { id: block.id, line: rec.line, ts: ev.t, cmd: clip(full, COMMAND_KEEP), desc: clip(String(input.description ?? ''), 200), category: a.category, masked: a.masked, mutating: a.mutating, ok: null, exit: null, ms: null, interrupted: false, background: input.run_in_background === true };
    s.commands.push(c);
    s.commandById.set(block.id, c);
    if (a.mutating) s.changeLines.push(rec.line);
  }
  if (AGENT_TOOLS.has(block.name)) {
    const a = { toolUseId: block.id, line: rec.line, type: input.subagent_type ?? 'general-purpose', description: String(input.description ?? ''), background: input.run_in_background === true, startTs: ev.t, endTs: null, agentId: null, status: 'running' };
    s.agents.push(a);
    s.agentByTool.set(block.id, a);
  }
  if (block.name === 'TaskCreate') s.creating.set(block.id, input);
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
  const c = s.commandById.get(result.id);
  if (c) {
    c.ok = !result.error; c.ms = ev.ms; c.interrupted = st.interrupted === true;
    c.exit = result.error ? Number(/Exit code (\d+)/.exec(result.text)?.[1] ?? 1) : 0;
  }
  const a = s.agentByTool.get(result.id);
  if (a) {
    a.agentId = st.agentId ?? /agentId: ([a-zA-Z0-9]+)/.exec(result.text)?.[1] ?? null;
    a.status = result.error ? 'failed' : (st.status ?? 'completed');
    a.endTs = a.status === 'async_launched' ? null : rec.ts;
  }
  const created = s.creating.get(result.id);
  if (created) {
    s.creating.delete(result.id);
    if (result.error) return;
    const id = String(st.task?.id ?? /Task #(\d+)/.exec(result.text)?.[1] ?? s.tasks.length + 1);
    if (!s.tasks.some((t) => t.id === id)) s.tasks.push({ id, subject: String(created.subject ?? ''), activeForm: created.activeForm ?? null, status: 'pending' });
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
  s.last = { kind: 'assistant', ts: rec.ts ?? s.lastTs, stop: rec.stop, line: rec.line, apiError: rec.apiError === true };
}

function onPrompt(s, rec, t) {
  const text = clip(rec.text, TEXT_KEEP);
  const ev = { k: 'P', l: rec.line, t, text, human: rec.human, mode: rec.mode, queued: rec.queued === true };
  s.events.push(ev);
  if (rec.queued) {                                         // a steer typed mid-turn: the turn keeps running
    if (rec.human) s.intents.push({ n: s.intents.length + 1, line: rec.line, ts: t, text, queued: true });
    return;
  }
  const prevLast = s.last;
  let intent = null;
  if (rec.human) {
    orphanPending(s);
    s.counts.prompts += 1;
    intent = { n: s.intents.length + 1, line: rec.line, ts: t, text };
    s.intents.push(intent);
  }
  s.last = { kind: 'prompt', ts: t, stop: null, line: rec.line, apiError: false };
  s.slash = rec.command ? { ev, intent, prevLast } : null;
  if (rec.command && LOCAL_COMMANDS.has(rec.command.split(/\s/)[0])) markLocal(s);
}

/** Undoes the bookkeeping of a slash command that turned out to run locally (it never reached the model). */
function markLocal(s) {
  const { ev, intent, prevLast } = s.slash;
  s.slash = null;
  ev.local = true;
  if (intent) {
    s.intents.splice(s.intents.indexOf(intent), 1);
    s.intents.forEach((x, i) => { x.n = i + 1; });
    s.counts.prompts -= 1;
  }
  s.last = prevLast;
}

/** Applies one normalized record. Mutates and returns the session. */
export function apply(s, rec) {
  s.rev += 1;
  // Older versions stored subagent traffic inline; it must not bleed into the main session's numbers.
  if (rec.sidechain && !s.agent) { s.counts.sidechain += 1; return s; }
  if (rec.ts !== null) { s.firstTs ??= rec.ts; s.lastTs = Math.max(s.lastTs ?? 0, rec.ts); }
  if (rec.cwd && !s.cwd) s.cwd = rec.cwd;
  if (rec.branch) s.branch = rec.branch;
  if (rec.version) s.version = rec.version;
  if (rec.entrypoint) s.entrypoint = rec.entrypoint;
  const t = rec.ts ?? s.lastTs;
  if (rec.kind === 'meta' && rec.local && s.slash) markLocal(s);
  else if (rec.kind !== 'prompt' && rec.kind !== 'attachment' && rec.kind !== 'aux') s.slash = null;
  switch (rec.kind) {
    case 'prompt': onPrompt(s, rec, t); break;
    case 'assistant': onAssistant(s, rec); break;
    case 'tool_result':
      for (const r of rec.results) onToolResult(s, rec, r);
      s.last = { kind: 'tool_result', ts: t, stop: null, line: rec.line, apiError: false };
      break;
    case 'meta': s.counts.meta += 1; break;
    case 'interrupt':
      s.counts.interrupts += 1;
      orphanPending(s);
      s.events.push({ k: 'I', l: rec.line, t });
      s.last = { kind: 'interrupt', ts: t, stop: null, line: rec.line, apiError: false };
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
    case 'cost': s.cost = { usd: rec.usd, apiMs: rec.apiMs, toolMs: rec.toolMs, linesAdded: rec.linesAdded, linesRemoved: rec.linesRemoved }; break;
    case 'title': if (rec.text) s.titles[rec.source === 'custom-title' ? 'custom' : rec.source === 'ai-title' ? 'ai' : 'summary'] = clip(rec.text, 160); break;
    case 'system': if (rec.level === 'error' || rec.subtype === 'api_error') s.events.push({ k: 'S', l: rec.line, t, text: clip(rec.text || rec.subtype || 'error', 300) }); break;
    case 'attachment':
      s.drift.attachments[rec.attachment] = (s.drift.attachments[rec.attachment] ?? 0) + 1;
      for (const id of rec.directives ?? []) s.deliveredDirectives.add(id);
      break;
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
