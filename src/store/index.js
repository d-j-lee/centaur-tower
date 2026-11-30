// The live index: discovers Claude Code sessions on disk, tails them incrementally and answers
// "what is every session doing, and which one needs me?" from memory.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Tail } from './tail.js';
import { Desk } from './desk.js';
import { createSession, ingestLine, sessionTitle, tally } from '../core/session.js';
import { buildStory } from '../core/story.js';
import { inferStatus } from '../core/status.js';
import { attentionFor, attentionScore } from '../core/attention.js';
import { evidenceFor } from '../core/evidence.js';
import { contextInfo } from '../core/metrics.js';
import { asText, baseName, clip, headline } from '../core/text.js';

const STATE_ORDER = { needs_you: 0, working: 1, your_turn: 2, idle: 3 };
const HOT_MS = 15 * 60_000;
const AGENT_LIVE_MS = 120_000;
const RAW_CLIP = 4000;
const RAW_MAX_LINES = 400;
const RAW_MAX_DEPTH = 200;
const ERROR_KEEP = 300;

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
/** Start time of a process as the kernel reports it (Linux only) — tells a reused pid from the original process. */
export function procStartOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}
/** This process's pid namespace (Linux only). Registry entries from another namespace cannot be checked from here. */
export function pidNamespace() {
  try { return fs.readlinkSync('/proc/self/ns/pid'); } catch { return null; }
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// Everything read from disk here was written by another program. These keep one odd file from
// reaching a view as an odd value: a field is the type the views expect, or it is absent.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const short = (v) => clip(asText(v), 300);
const messageOf = (err) => clip(asText(err?.message) || 'unknown error', ERROR_KEEP);

/** agent-<id>.meta.json, reduced to the fields that are shown. */
function readMeta(file) {
  const m = readJson(file);
  return isObj(m) ? { agentType: short(m.agentType) || null, description: short(m.description), toolUseId: short(m.toolUseId) || null, model: short(m.model) || null } : null;
}

/** A copy that is safe to send: long strings clipped, and nothing nested deeper than JSON.stringify can follow. */
function clipDeep(value, max, depth = 0) {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}… [+${value.length - max} chars]` : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= RAW_MAX_DEPTH) return '… [nested too deeply to show]';
  if (Array.isArray(value)) return value.map((v) => clipDeep(v, max, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipDeep(v, max, depth + 1)]));
}

/**
 * State of a subagent judged from its own transcript: it is done when it gave a final answer or
 * handed its report back, running while records keep arriving, and merely quiet otherwise.
 */
function agentState(sub, now) {
  const lastTool = [...sub.events].reverse().find((ev) => ev.k === 'U');
  const handedBack = lastTool?.name === 'SubagentHandback' && lastTool.done;
  if (handedBack || (sub.last.kind === 'assistant' && sub.last.stop === 'end_turn')) return 'completed';
  return now - (sub.lastTs ?? 0) < AGENT_LIVE_MS ? 'running' : 'quiet';
}

const newHook = () => ({ count: 0, last: null, perms: new Map(), pre: new Map(), permissionSince: null, endedAt: null, window: null });

/**
 * Folds one hook telemetry event into a session's hook state. A permission prompt is tracked per
 * tool call, so another tool (or a subagent) finishing does not make it look answered.
 */
function foldHookEvent(hook, ev) {
  hook.count += 1;
  // Times and sizes from the spool are compared and divided by in every view: a number, or not used.
  const ts = num(ev.ts) ?? hook.last?.ts ?? 0;
  hook.last = { event: short(ev.event), ts };
  const scope = short(ev.agent_id) || 'main';
  switch (ev.event) {
    case 'PreToolUse':
      if (ev.tool_use_id) { hook.pre.set(ev.tool_use_id, { name: ev.tool_name, hash: ev.input_hash ?? null, scope }); if (hook.pre.size > 64) hook.pre.delete(hook.pre.keys().next().value); }
      break;
    case 'PermissionRequest': {
      const match = [...hook.pre].reverse().find(([, p]) => p.name === ev.tool_name && p.scope === scope && (!ev.input_hash || p.hash === ev.input_hash));
      hook.perms.set(match ? match[0] : `ask:${scope}`, ts);
      break;
    }
    case 'Notification':
      if (ev.notification_type === 'permission_prompt' && ![...hook.perms.keys()].some((k) => !k.startsWith('ask:'))) hook.perms.set(`ask:${scope}`, ts);
      break;
    case 'PostToolUse': case 'PostToolUseFailure': case 'PermissionDenied': case 'PostToolBatch': {
      const ids = ev.tool_use_ids ?? (ev.tool_use_id ? [ev.tool_use_id] : []);
      const answered = ids.filter((id) => hook.perms.delete(id)).length;
      // A prompt that could not be tied to a tool call is cleared by anything finishing in the same scope.
      if (!answered && ![...hook.perms.keys()].some((k) => !k.startsWith('ask:'))) hook.perms.delete(`ask:${scope}`);
      for (const id of ids) hook.pre.delete(id);
      break;
    }
    case 'UserPromptSubmit': case 'Stop': if (!ev.agent_id) hook.perms.clear(); break;
    case 'SessionEnd': hook.perms.clear(); hook.endedAt = ts; break;
    case 'SessionStart': hook.endedAt = null; break;
    default: break;
  }
  if (num(ev.context_window) > 0) hook.window = ev.context_window;
  hook.permissionSince = hook.perms.size ? Math.min(...hook.perms.values()) : null;
}

export class Index extends EventEmitter {
  /**
   * @param {{roots:string[], state:import('./state.js').State, desk?:Desk, now?:()=>number, recentDays?:number,
   *          isAlive?:(pid:number)=>boolean, procStartOf?:(pid:number)=>string|null, pidNamespace?:()=>string|null}} o
   */
  constructor({ roots, state, desk, now = Date.now, isAlive = pidAlive, procStartOf: startOf = procStartOf, pidNamespace: namespace = pidNamespace, recentDays = 30 }) {
    super();
    this.roots = roots;
    this.state = state;
    this.desk = desk ?? new Desk({ state, clock: now, readOnly: true });
    this.now = now;
    this.isAlive = isAlive;
    this.procStartOf = startOf;
    this.namespace = namespace();
    this.recentMs = recentDays * 86_400_000;
    this.entries = new Map();
    this.registry = new Map();
    this.registryRoots = new Map();      // root → true when every entry in it can be checked from this process
    this.modelPeaks = new Map();
    this.scanning = null;
    this.timer = null;
    this.ticks = 0;
  }

  // ── discovery ─────────────────────────────────────────────────────────────────────────────────
  /** Reads sessions/<pid>.json. `alive` is true/false when the pid can be checked here, null when it cannot. */
  readRegistry() {
    this.registry.clear();
    this.registryRoots.clear();
    const rank = (r) => (r.alive === true ? 2 : r.alive === null ? 1 : 0);
    for (const root of this.roots) {
      const dir = path.join(root, 'sessions');
      if (!fs.existsSync(dir)) continue;
      let checkableRoot = true;
      for (const d of listDir(dir)) {
        if (!d.name.endsWith('.json')) continue;
        const r = obj(readJson(path.join(dir, d.name)));
        if (typeof r.sessionId !== 'string' || !r.sessionId) continue;
        const pid = Number.isInteger(r.pid) && r.pid > 0 ? r.pid : null;
        const foreign = !!(r.pidDomain && this.namespace && !asText(r.pidDomain).endsWith(this.namespace));
        let alive = null;
        if (foreign) checkableRoot = false;
        else {
          alive = pid !== null && this.isAlive(pid);
          const started = alive && r.procStart != null ? this.procStartOf(pid) : null;
          if (started != null && String(started) !== asText(r.procStart)) alive = false;   // the pid was reused by another process
        }
        const entry = { pid, status: short(r.status) || null, waitingFor: short(r.waitingFor) || null, name: r.nameSource === 'derived' ? null : (short(r.name) || null), kind: short(r.kind) || null, alive, startedAt: num(r.startedAt) ?? 0, updatedAt: num(r.statusUpdatedAt) ?? num(r.updatedAt) };
        const prev = this.registry.get(r.sessionId);
        if (!prev || rank(entry) > rank(prev) || (rank(entry) === rank(prev) && entry.startedAt > prev.startedAt)) this.registry.set(r.sessionId, entry);
      }
      this.registryRoots.set(root, checkableRoot);
    }
  }

  discover() {
    const cutoff = this.now() - this.recentMs;
    for (const root of this.roots) {
      for (const proj of listDir(path.join(root, 'projects'))) {
        if (!proj.isDirectory()) continue;
        const dir = path.join(root, 'projects', proj.name);
        for (const f of listDir(dir)) {
          if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
          const id = f.name.slice(0, -6);
          if (this.entries.has(id)) continue;
          const file = path.join(dir, f.name);
          let st;
          try { st = fs.statSync(file); } catch { continue; }
          const stub = st.mtimeMs < cutoff && this.registry.get(id)?.alive !== true;
          this.entries.set(id, {
            id, root, projectDir: proj.name, file, dir: path.join(dir, id), tail: new Tail(file), stub, fresh: true,
            session: createSession({ id, file, project: proj.name }), agents: new Map(), tasks: null,
            hook: newHook(), events: null, seen: 0, sig: '', mtime: st.mtimeMs, size: st.size,
            error: null,          // why the last refresh of this entry failed, if it did
          });
        }
      }
    }
  }

  async refreshEntry(e) {
    if (e.stub) return;
    e.fresh = false;
    await e.tail.readNew((text, n) => ingestLine(e.session, text, n), () => { e.session = createSession({ id: e.id, file: e.file, project: e.projectDir }); });
    e.mtime = e.tail.mtime; e.size = e.tail.size;
    // A subagent transcript that cannot be read costs that subagent, not the rest of this refresh.
    let failure = null;
    for (const f of listDir(path.join(e.dir, 'subagents'))) {
      if (!f.name.startsWith('agent-') || !f.name.endsWith('.jsonl')) continue;
      const agentId = f.name.slice(6, -6);
      let a = e.agents.get(agentId);
      if (!a) {
        const file = path.join(e.dir, 'subagents', f.name);
        a = { agentId, file, tail: new Tail(file), meta: null, session: createSession({ id: e.id, file, project: e.projectDir, agent: { agentId } }) };
        e.agents.set(agentId, a);
      }
      a.meta ??= readMeta(a.file.replace(/\.jsonl$/, '.meta.json'));
      if (a.meta) a.session.agent = { agentId, ...a.meta };
      try {
        await a.tail.readNew((text, n) => ingestLine(a.session, text, n), () => { a.session = createSession({ id: e.id, file: a.file, project: e.projectDir, agent: { agentId, ...a.meta } }); });
      } catch (err) { failure ??= err; }
    }
    const tasks = listDir(path.join(e.root, 'tasks', e.id)).filter((d) => /^\d+\.json$/.test(d.name))
      .map((d) => readJson(path.join(e.root, 'tasks', e.id, d.name))).filter(isObj)
      .map((t) => ({ id: short(t.id), subject: short(t.subject), activeForm: short(t.activeForm) || null, status: short(t.status) || 'pending', blockedBy: Array.isArray(t.blockedBy) ? t.blockedBy.map(short).filter(Boolean) : [] }))
      .sort((a, b) => Number(a.id) - Number(b.id));
    e.tasks = tasks.length ? tasks : null;
    try {
      e.events ??= new Tail(this.state.eventsFile(e.id));
      await e.events.readNew((text) => { try { foldHookEvent(e.hook, JSON.parse(text)); } catch { /* skip a torn line */ } }, () => { e.hook = newHook(); });
      e.seen = num(this.state.seen(e.id)) ?? 0;
    } catch { /* an id that is not safe as a file name simply has no tower-side state */ }
    if (e.session.deliveredDirectives.size) this.desk.observeDelivered(e.id, e.session.deliveredDirectives);
    const peak = e.session.usage.contextPeak;
    if (e.session.model && peak > (this.modelPeaks.get(e.session.model) ?? 0)) this.modelPeaks.set(e.session.model, peak);
    if (failure) throw failure;
  }

  /**
   * refreshEntry() for callers that have other sessions to think of: a failure is recorded on the
   * entry — and cleared by the next refresh that works — instead of ending the scan for everyone.
   */
  async refresh(e) {
    try { await this.refreshEntry(e); e.error = null; } catch (err) { e.error = messageOf(err); }
  }

  signature(e) {
    const r = this.registry.get(e.id);
    const agents = [...e.agents.values()].reduce((a, x) => a + x.session.rev, 0);
    const tasks = (e.tasks ?? []).map((t) => t.status).join('');
    const directives = this.desk.listDirectives(e.id).map((d) => d.status[0]).join('');
    return [e.session.rev, agents, r?.status, r?.alive, r?.updatedAt, e.hook.count, tasks, this.desk.approvalsFor(e.id), e.seen, this.desk.northStar(e.id)?.updatedAt, directives, e.stub, e.error].join('|');
  }

  /**
   * Reads whatever changed on disk. `hotOnly` limits the work to sessions that moved recently.
   * @returns {Promise<string[]>} ids of sessions whose visible state changed
   */
  async scan({ hotOnly = false } = {}) {
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      this.readRegistry();
      if (!hotOnly) this.discover();
      const now = this.now();
      const changed = [];
      for (const e of this.entries.values()) {
        const mtime = e.mtime <= now ? e.mtime : 0;
        const hot = now - Math.max(mtime, e.session.lastTs ?? 0) < HOT_MS || this.registry.get(e.id)?.alive === true || this.desk.approvalsFor(e.id) > 0;
        if (hotOnly && !hot) continue;
        let moved = hot || e.fresh;
        if (!moved) {
          // A cold session costs one stat; it is re-read only if its transcript actually changed.
          try { const st = fs.statSync(e.file); moved = st.size !== e.size || st.mtimeMs !== e.mtime; } catch { moved = false; }
        }
        if (moved) await this.refresh(e);
        const sig = this.signature(e);
        if (sig !== e.sig) { e.sig = sig; changed.push(e.id); }
      }
      return changed.sort();
    })();
    try { return await this.scanning; } finally { this.scanning = null; }
  }

  start(intervalMs = 1000) {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      this.ticks += 1;
      try {
        const swept = this.desk.readOnly ? [] : this.desk.sweep();
        const changed = await this.scan({ hotOnly: this.ticks % 10 !== 0 });
        const all = [...new Set([...swept, ...changed])];
        if (all.length) this.emit('change', all);
      } catch (err) { this.emit('error', err); }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  // ── views ─────────────────────────────────────────────────────────────────────────────────────
  statusCtx(e, agentRows) {
    const now = this.now();
    const reg = this.registry.get(e.id);
    // "No live entry" proves the process is gone only where pids can be checked from this process.
    const checkable = this.registryRoots.get(e.root) === true;
    return {
      now, mtime: e.mtime <= now ? e.mtime : 0,
      registry: reg?.alive === true ? { alive: true, status: reg.status, waitingFor: reg.waitingFor, updatedAt: reg.updatedAt } : null,
      registryKnown: reg ? reg.alive === false : checkable,
      hook: e.hook, seenTs: e.seen, approvals: this.desk.approvalsFor(e.id),
      backgroundRunning: agentRows.filter((a) => a.background && a.status === 'running').length,
      context: { window: e.hook.window ?? undefined, modelPeak: this.modelPeaks.get(e.session.model) },
    };
  }

  /**
   * What this session's subagents changed and ran. Their transcripts are separate files, so the
   * session's own record does not show it — and a check proves nothing about a file a subagent rewrote afterwards.
   */
  delegatedWork(e) {
    if (!e.agents.size) return null;
    const changes = [];
    const runs = [];
    for (const a of e.agents.values()) {
      for (const c of a.session.changes) changes.push(c.t);
      for (const c of a.session.commands) runs.push({ ts: c.ts, cmd: c.cmd, category: c.category, ok: c.ok, masked: c.masked, background: c.background, exit: c.exit, ms: c.ms, agentId: a.agentId });
    }
    return { changes, runs };
  }

  summary(e) {
    const s = e.session;
    const agentRows = this.agentRows(e);
    const ctx = this.statusCtx(e, agentRows);
    const status = inferStatus(s, ctx);
    const evidence = evidenceFor(s, this.delegatedWork(e));
    const attention = attentionFor(s, status, { ...ctx, evidence });
    const tasks = e.tasks ?? s.tasks;
    const activeTask = tasks.find((t) => t.status === 'in_progress');
    const pendingTool = [...s.pending.values()].at(-1);
    const reg = this.registry.get(e.id);
    const pin = this.desk.northStar(e.id);
    return {
      id: e.id, project: baseName(s.cwd) || e.projectDir.replace(/^-+/, ''), cwd: s.cwd, branch: s.branch, model: s.model, entrypoint: s.entrypoint,
      title: sessionTitle(s) || e.id.slice(0, 8), name: reg?.name ?? null, startedAt: s.firstTs, lastTs: s.lastTs,
      status, attention, score: attentionScore(attention, ctx.now),
      activity: {
        tool: pendingTool ? { name: pendingTool.name, cls: pendingTool.cls, label: pendingTool.label, since: pendingTool.t } : null,
        task: activeTask ? (activeTask.activeForm || activeTask.subject) : null,
        said: s.lastText ? headline(s.lastText.text, 120) : null,
      },
      context: contextInfo(s, ctx.context),
      tokens: { input: s.usage.input, output: s.usage.output, cacheRead: s.usage.cacheRead, cacheCreate: s.usage.cacheCreate },
      counts: { prompts: s.counts.prompts, tools: s.counts.tools, errors: s.counts.toolErrors, edits: s.counts.edits, files: [...s.files.values()].filter((f) => f.edits + f.writes > 0).length, compactions: s.counts.compactions },
      taskProgress: { done: tasks.filter((t) => t.status === 'completed').length, total: tasks.length, active: activeTask?.subject ?? null },
      agents: { total: agentRows.length, running: agentRows.filter((a) => a.status === 'running').length },
      evidence: evidence.state,
      intent: s.intents.length ? headline(s.intents.at(-1).text, 140) : null,
      northStar: pin ? headline(pin.text, 160) : (s.intents[0] ? headline(s.intents[0].text, 160) : null),
      unread: status.state === 'your_turn' && e.seen < (s.lastTs ?? 0),
      directivesPending: this.desk.pendingCount(e.id), hooked: e.hook.count > 0, live: reg?.alive === true,
      error: e.error ?? null,
    };
  }

  /**
   * summary() for the fleet views. If one session cannot be summarised, that is a bug to see, not a
   * reason to show no session at all: it is listed as an empty session that carries the reason.
   */
  row(e) {
    try { return this.summary(e); } catch (err) {
      const empty = { ...e, session: createSession({ id: e.id, file: e.file, project: e.projectDir }), agents: new Map(), tasks: null, hook: newHook(), seen: 0 };
      return { ...this.summary(empty), error: messageOf(err) };
    }
  }

  agentRows(e) {
    const now = this.now();
    const disk = [...e.agents.values()];
    const rows = e.session.agents.map((a) => {
      const d = disk.find((x) => x.agentId === a.agentId || x.meta?.toolUseId === a.toolUseId);
      const sub = d?.session;
      let status = a.status;
      if (sub && (status === 'running' || status === 'async_launched')) status = agentState(sub, now);
      else if (status === 'async_launched') status = 'running';
      return {
        agentId: d?.agentId ?? a.agentId, toolUseId: a.toolUseId, line: a.line, type: d?.meta?.agentType ?? a.type, description: a.description, background: a.background,
        status, startTs: a.startTs, endTs: a.endTs ?? (status === 'completed' ? sub?.lastTs ?? null : null), model: sub?.model ?? d?.meta?.model ?? null,
        tools: sub?.counts.tools ?? 0, errors: sub?.counts.toolErrors ?? 0, tokens: sub ? sub.usage.output + sub.usage.input + sub.usage.cacheCreate : 0,
        said: sub?.lastText ? headline(sub.lastText.text, 140) : null, hasTranscript: !!sub,
      };
    });
    // Agents present on disk but not (yet) linked from a tool call in the parent transcript.
    for (const d of disk) {
      if (rows.some((r) => r.agentId === d.agentId)) continue;
      const sub = d.session;
      const state = agentState(sub, now);
      rows.push({ agentId: d.agentId, toolUseId: d.meta?.toolUseId ?? null, line: null, type: d.meta?.agentType ?? 'agent', description: d.meta?.description ?? '', background: false,
        status: state, startTs: sub.firstTs, endTs: state === 'completed' ? sub.lastTs : null, model: sub.model,
        tools: sub.counts.tools, errors: sub.counts.toolErrors, tokens: sub.usage.output + sub.usage.input + sub.usage.cacheCreate, said: sub.lastText ? headline(sub.lastText.text, 140) : null, hasTranscript: true });
    }
    return rows;
  }

  overview() {
    const sessions = [];
    let archived = 0;
    for (const e of this.entries.values()) {
      if (e.stub) { archived += 1; continue; }
      // Nothing read because there is nothing to read is not worth a row. Nothing read because reading failed is.
      if (e.session.lines === 0 && !e.error) continue;
      sessions.push(this.row(e));
    }
    sessions.sort((a, b) => STATE_ORDER[a.status.state] - STATE_ORDER[b.status.state] || b.score - a.score || (b.lastTs ?? 0) - (a.lastTs ?? 0));
    return { generatedAt: this.now(), sessions, archived, errors: sessions.filter((r) => r.error).length, approvals: this.desk.pendingApprovals() };
  }

  archive() {
    return [...this.entries.values()].filter((e) => e.stub).map((e) => ({ id: e.id, project: e.projectDir.replace(/^-+/, ''), mtime: e.mtime, size: e.size })).sort((a, b) => b.mtime - a.mtime);
  }

  /** Full view of one session, or of one of its subagents. Loads archived sessions on demand. */
  async detail(id, agentId = null) {
    const e = this.entries.get(id);
    if (!e) return null;
    if (e.stub) { e.stub = false; await this.refresh(e); e.sig = this.signature(e); }
    if (agentId) {
      const a = e.agents.get(agentId);
      if (!a) return null;
      const s = a.session;
      return { id, agentId, title: sessionTitle(s) || a.meta?.description || agentId, type: a.meta?.agentType ?? null, model: s.model, startedAt: s.firstTs, lastTs: s.lastTs,
        story: buildStory(s), files: [...s.files.values()], commands: s.commands, counts: s.counts, context: contextInfo(s, { modelPeak: this.modelPeaks.get(s.model) }), lines: s.lines };
    }
    const s = e.session;
    const pin = this.desk.northStar(id);
    return {
      ...this.summary(e),
      file: e.file, version: s.version, lines: s.lines, badLines: s.badLines, recordErrors: s.errors, firstError: s.firstError,
      intents: s.intents, story: buildStory(s),
      files: [...s.files.values()].sort((a, b) => (b.edits + b.writes) - (a.edits + a.writes) || b.last - a.last),
      commands: s.commands, agents: this.agentRows(e), tasks: e.tasks ?? s.tasks, taskLog: s.taskLog,
      evidenceDetail: evidenceFor(s, this.delegatedWork(e)), tools: s.tools, usage: { ...s.usage }, cost: s.cost,
      northStarFull: pin ?? (s.intents[0] ? { text: s.intents[0].text, source: 'first-prompt', updatedAt: s.intents[0].ts } : null),
      directives: this.desk.listDirectives(id), approvals: this.desk.pendingApprovals().filter((a) => a.sessionId === id),
      hook: { count: e.hook.count, last: e.hook.last, permissionSince: e.hook.permissionSince, endedAt: e.hook.endedAt },
      drift: s.drift.unknown, thinkingMs: s.counts.thinkingMs,
      // The directory the session is in now: after a `cd` or a move into a worktree, that is where its work is.
      resume: { command: `claude --resume ${id}`, cwd: s.cwdNow ?? s.cwd },
    };
  }

  /**
   * Raw transcript records for a line range, re-read from disk. A range that makes no sense, or a
   * transcript that has vanished since it was indexed, is an empty answer rather than an exception.
   */
  async raw(id, range) {
    const { from = 0, to = from, full = false, agentId = null } = obj(range);
    const e = this.entries.get(id);
    const tail = agentId ? e?.agents.get(agentId)?.tail : e?.tail;
    if (!tail) return [];
    const first = Math.max(0, Math.trunc(num(from) ?? 0));
    const last = Math.min(Math.trunc(num(to) ?? first), first + RAW_MAX_LINES - 1);
    let lines;
    try { lines = await tail.readRange(first, last); } catch { return []; }
    return lines.map(([line, text]) => {
      let record;
      try { record = JSON.parse(text); } catch { record = { type: '(unparsable)', text: text.slice(0, RAW_CLIP) }; }
      return { line, record: clipDeep(record, full ? Infinity : RAW_CLIP) };
    });
  }

  /** Lanes for the fleet timeline: every loaded session active since `since`. */
  timeline(since) {
    const from = num(since) ?? 0;
    const lanes = [];
    for (const e of this.entries.values()) {
      if (e.stub || (e.session.lastTs ?? 0) < from) continue;
      const s = e.session;
      try {
        const sum = this.summary(e);
        lanes.push({
          id: e.id, project: sum.project, title: sum.title, name: sum.name, state: sum.status.state, firstTs: s.firstTs, lastTs: s.lastTs,
          turns: buildStory(s).turns.map((t) => ({ n: t.n, start: t.start, end: t.end, state: t.state })),
          prompts: s.intents.map((i) => i.ts),
          errors: s.events.filter((ev) => ev.k === 'U' && ev.err).map((ev) => ev.t),
          compactions: s.events.filter((ev) => ev.k === 'C').map((ev) => ev.t),
          agents: this.agentRows(e).map((a) => ({ start: a.startTs, end: a.endTs, status: a.status })),
        });
      } catch { /* one session without a lane; the overview lists it with the reason */ }
    }
    lanes.sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
    return { since: from, now: this.now(), lanes };
  }

  markSeen(id) {
    const e = this.entries.get(id);
    if (!e) return false;
    e.seen = e.session.lastTs ?? this.now();
    this.state.markSeen(id, e.seen);
    e.sig = this.signature(e);
    return true;
  }

  /** Re-reads one session right after the API changed something about it. */
  async touch(id) {
    const e = this.entries.get(id);
    if (e) { await this.refresh(e); e.sig = this.signature(e); }
  }

  /** Case-insensitive substring search over prompts, assistant text and tool labels. */
  search(query, limit = 60) {
    const q = asText(query).trim().toLowerCase();
    if (q.length < 2) return [];
    const hits = [];
    for (const e of this.entries.values()) {
      if (e.stub) continue;
      for (const ev of e.session.events) {
        const text = ev.k === 'P' || ev.k === 'A' ? ev.text : ev.k === 'U' ? `${ev.label} ${ev.detail}` : null;
        if (!text) continue;
        const at = text.toLowerCase().indexOf(q);
        if (at === -1) continue;
        hits.push({ id: e.id, title: sessionTitle(e.session), project: baseName(e.session.cwd), line: ev.l, ts: ev.t, kind: ev.k, excerpt: text.slice(Math.max(0, at - 40), at + q.length + 80).replace(/\s+/g, ' ') });
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  }

  /**
   * errors: sessions whose last refresh failed, with the reason · recordErrors: records the reducer
   * could not digest, in the sessions' transcripts and in their subagents' (a bug in the parser, not in the transcript).
   */
  health() {
    const drift = {};
    const errors = [];
    let badLines = 0; let recordErrors = 0; let loaded = 0; let archived = 0; let hooked = 0;
    for (const e of this.entries.values()) {
      if (e.stub) { archived += 1; continue; }
      loaded += 1; badLines += e.session.badLines;
      if (e.error) errors.push({ id: e.id, message: e.error });
      recordErrors += e.session.errors;
      for (const a of e.agents.values()) recordErrors += a.session.errors;
      if (e.hook.count) hooked += 1;
      for (const [k, n] of Object.entries(e.session.drift.unknown)) tally(drift, k, n);
    }
    return { roots: this.roots.map((root) => ({ root, exists: fs.existsSync(path.join(root, 'projects')), registry: this.registryRoots.has(root) })), sessions: loaded, archived, hooked, badLines, recordErrors, errors, drift, stateHome: this.state.home };
  }
}
