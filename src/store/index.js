// The live index: discovers Claude Code sessions on disk, tails them incrementally and answers
// "what is every session doing, and which one needs me?" from memory.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Tail } from './tail.js';
import { createSession, ingestLine, sessionTitle } from '../core/session.js';
import { buildStory } from '../core/story.js';
import { inferStatus } from '../core/status.js';
import { attentionFor, attentionScore } from '../core/attention.js';
import { evidenceFor } from '../core/evidence.js';
import { contextInfo } from '../core/metrics.js';
import { baseName, headline } from '../core/text.js';

const STATE_ORDER = { needs_you: 0, working: 1, your_turn: 2, idle: 3 };
const HOT_MS = 15 * 60_000;
const AGENT_LIVE_MS = 120_000;
const RAW_CLIP = 4000;
const RAW_MAX_LINES = 400;

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

function clipDeep(value, max) {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}… [+${value.length - max} chars]` : value;
  if (Array.isArray(value)) return value.map((v) => clipDeep(v, max));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipDeep(v, max)]));
  return value;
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

function foldHookEvent(hook, ev) {
  hook.count += 1;
  hook.last = { event: ev.event, ts: ev.ts };
  if (ev.event === 'PermissionRequest' || (ev.event === 'Notification' && ev.notification_type === 'permission_prompt')) hook.permissionSince = ev.ts;
  else if (['PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'PermissionDenied'].includes(ev.event)) hook.permissionSince = null;
  if (ev.event === 'SessionEnd') hook.endedAt = ev.ts;
  if (ev.event === 'SessionStart') hook.endedAt = null;
  if (ev.context_window) hook.window = ev.context_window;
}

export class Index extends EventEmitter {
  /**
   * @param {{roots:string[], state:import('./state.js').State, now?:()=>number, isAlive?:(pid:number)=>boolean, recentDays?:number}} o
   */
  constructor({ roots, state, now = Date.now, isAlive = pidAlive, recentDays = 30 }) {
    super();
    this.roots = roots;
    this.state = state;
    this.now = now;
    this.isAlive = isAlive;
    this.recentMs = recentDays * 86_400_000;
    this.entries = new Map();
    this.registry = new Map();
    this.registryKnown = new Set();
    this.approvals = [];
    this.scanning = null;
    this.timer = null;
    this.ticks = 0;
  }

  // ── discovery ─────────────────────────────────────────────────────────────────────────────────
  readRegistry() {
    this.registry.clear();
    this.registryKnown.clear();
    for (const root of this.roots) {
      const dir = path.join(root, 'sessions');
      if (!fs.existsSync(dir)) continue;
      this.registryKnown.add(root);
      for (const d of listDir(dir)) {
        if (!d.name.endsWith('.json')) continue;
        const r = readJson(path.join(dir, d.name));
        if (!r?.sessionId) continue;
        this.registry.set(r.sessionId, { pid: r.pid, status: r.status ?? null, waitingFor: r.waitingFor ?? null, name: r.name ?? null, kind: r.kind ?? null, alive: this.isAlive(r.pid), updatedAt: r.statusUpdatedAt ?? r.updatedAt ?? null });
      }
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
          const stub = st.mtimeMs < cutoff && !this.registry.get(id)?.alive;
          this.entries.set(id, {
            id, root, projectDir: proj.name, file, dir: path.join(dir, id), tail: new Tail(file), stub,
            session: createSession({ id, file, project: proj.name }), agents: new Map(), tasks: null,
            hook: { count: 0, last: null, permissionSince: null, endedAt: null, window: null }, events: null,
            seen: 0, northStar: null, directivesPending: 0, sig: '', mtime: st.mtimeMs, size: st.size,
          });
        }
      }
    }
  }

  async refreshEntry(e) {
    if (e.stub) return;
    await e.tail.readNew((text, n) => ingestLine(e.session, text, n));
    e.mtime = e.tail.mtime; e.size = e.tail.size;
    for (const f of listDir(path.join(e.dir, 'subagents'))) {
      if (!f.name.startsWith('agent-') || !f.name.endsWith('.jsonl')) continue;
      const agentId = f.name.slice(6, -6);
      let a = e.agents.get(agentId);
      if (!a) {
        const file = path.join(e.dir, 'subagents', f.name);
        a = { agentId, file, tail: new Tail(file), meta: null, session: createSession({ id: e.id, file, project: e.projectDir, agent: { agentId } }) };
        e.agents.set(agentId, a);
      }
      a.meta ??= readJson(a.file.replace(/\.jsonl$/, '.meta.json'));
      if (a.meta) a.session.agent = { agentId, ...a.meta };
      await a.tail.readNew((text, n) => ingestLine(a.session, text, n));
    }
    const tasks = listDir(path.join(e.root, 'tasks', e.id)).filter((d) => /^\d+\.json$/.test(d.name))
      .map((d) => readJson(path.join(e.root, 'tasks', e.id, d.name))).filter(Boolean).sort((a, b) => Number(a.id) - Number(b.id));
    e.tasks = tasks.length ? tasks.map((t) => ({ id: String(t.id), subject: t.subject ?? '', activeForm: t.activeForm ?? null, status: t.status ?? 'pending', blockedBy: t.blockedBy ?? [] })) : null;
    try {
      e.events ??= new Tail(this.state.eventsFile(e.id));
      await e.events.readNew((text) => { try { foldHookEvent(e.hook, JSON.parse(text)); } catch { /* skip a torn line */ } });
      e.seen = this.state.seen(e.id);
      e.northStar = this.state.northStar(e.id);
      e.directivesPending = this.state.listDirectives(e.id).filter((d) => d.status === 'pending').length;
    } catch { /* an id that is not safe as a file name simply has no tower-side state */ }
  }

  signature(e) {
    const r = this.registry.get(e.id);
    const agents = [...e.agents.values()].reduce((a, x) => a + x.session.rev, 0);
    const tasks = (e.tasks ?? []).map((t) => t.status).join('');
    const approvals = this.approvals.filter((a) => a.sessionId === e.id).length;
    return [e.session.rev, agents, r?.status, r?.alive, e.hook.count, tasks, approvals, e.seen, e.northStar?.updatedAt, e.directivesPending, e.stub].join('|');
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
      try { this.approvals = this.state.pendingApprovals(); } catch { this.approvals = []; }
      const now = this.now();
      const changed = [];
      for (const e of this.entries.values()) {
        const hot = now - Math.max(e.mtime, e.session.lastTs ?? 0) < HOT_MS || this.registry.get(e.id)?.alive || this.approvals.some((a) => a.sessionId === e.id);
        if (hotOnly && !hot) continue;
        await this.refreshEntry(e);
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
        const changed = await this.scan({ hotOnly: this.ticks % 10 !== 0 });
        if (changed.length) this.emit('change', changed);
      } catch (err) { this.emit('error', err); }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  // ── views ─────────────────────────────────────────────────────────────────────────────────────
  statusCtx(e) {
    const now = this.now();
    const reg = this.registry.get(e.id);
    return {
      now, mtime: e.mtime <= now ? e.mtime : 0,
      registry: reg ? { alive: reg.alive, status: reg.status, waitingFor: reg.waitingFor } : null,
      registryKnown: this.registryKnown.has(e.root), hook: e.hook, seenTs: e.seen,
      approvals: this.approvals.filter((a) => a.sessionId === e.id).length,
      context: e.hook.window ? { window: e.hook.window } : {},
    };
  }

  summary(e) {
    const s = e.session;
    const ctx = this.statusCtx(e);
    const status = inferStatus(s, ctx);
    const attention = attentionFor(s, status, ctx);
    const tasks = e.tasks ?? s.tasks;
    const activeTask = tasks.find((t) => t.status === 'in_progress');
    const pendingTool = [...s.pending.values()].at(-1);
    const agentStates = this.agentRows(e).map((a) => a.status);
    const reg = this.registry.get(e.id);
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
      agents: { total: agentStates.length, running: agentStates.filter((x) => x === 'running').length },
      evidence: evidenceFor(s).state,
      intent: s.intents.length ? headline(s.intents.at(-1).text, 140) : null,
      northStar: e.northStar ? headline(e.northStar.text, 160) : (s.intents[0] ? headline(s.intents[0].text, 160) : null),
      unread: status.state === 'your_turn' && e.seen < (s.lastTs ?? 0),
      directivesPending: e.directivesPending, hooked: e.hook.count > 0, live: !!reg?.alive,
    };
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
      const finished = state === 'completed';
      rows.push({ agentId: d.agentId, toolUseId: d.meta?.toolUseId ?? null, line: null, type: d.meta?.agentType ?? 'agent', description: d.meta?.description ?? '', background: false,
        status: state, startTs: sub.firstTs, endTs: finished ? sub.lastTs : null, model: sub.model,
        tools: sub.counts.tools, errors: sub.counts.toolErrors, tokens: sub.usage.output + sub.usage.input + sub.usage.cacheCreate, said: sub.lastText ? headline(sub.lastText.text, 140) : null, hasTranscript: true });
    }
    return rows;
  }

  overview() {
    const sessions = [];
    let archived = 0;
    for (const e of this.entries.values()) {
      if (e.stub) { archived += 1; continue; }
      if (e.session.lines === 0) continue;
      sessions.push(this.summary(e));
    }
    sessions.sort((a, b) => STATE_ORDER[a.status.state] - STATE_ORDER[b.status.state] || b.score - a.score || (b.lastTs ?? 0) - (a.lastTs ?? 0));
    return { generatedAt: this.now(), sessions, archived, approvals: this.approvals };
  }

  archive() {
    return [...this.entries.values()].filter((e) => e.stub).map((e) => ({ id: e.id, project: e.projectDir.replace(/^-+/, ''), mtime: e.mtime, size: e.size })).sort((a, b) => b.mtime - a.mtime);
  }

  /** Full view of one session, or of one of its subagents. Loads archived sessions on demand. */
  async detail(id, agentId = null) {
    const e = this.entries.get(id);
    if (!e) return null;
    if (e.stub) { e.stub = false; await this.refreshEntry(e); e.sig = this.signature(e); }
    if (agentId) {
      const a = e.agents.get(agentId);
      if (!a) return null;
      const s = a.session;
      return { id, agentId, title: sessionTitle(s) || a.meta?.description || agentId, type: a.meta?.agentType ?? null, model: s.model, startedAt: s.firstTs, lastTs: s.lastTs,
        story: buildStory(s), files: [...s.files.values()], commands: s.commands, counts: s.counts, context: contextInfo(s), lines: s.lines };
    }
    const s = e.session;
    let directives = [];
    try { directives = this.state.listDirectives(id); } catch { /* no tower-side state for this id */ }
    return {
      ...this.summary(e),
      file: e.file, version: s.version, lines: s.lines, badLines: s.badLines,
      intents: s.intents, story: buildStory(s),
      files: [...s.files.values()].sort((a, b) => (b.edits + b.writes) - (a.edits + a.writes) || b.last - a.last),
      commands: s.commands, agents: this.agentRows(e), tasks: e.tasks ?? s.tasks, taskLog: s.taskLog,
      evidenceDetail: evidenceFor(s), tools: s.tools, usage: { ...s.usage },
      northStarFull: e.northStar ?? (s.intents[0] ? { text: s.intents[0].text, source: 'first-prompt', updatedAt: s.intents[0].ts } : null),
      directives, approvals: this.approvals.filter((a) => a.sessionId === id), hook: e.hook, drift: s.drift.unknown, thinkingMs: s.counts.thinkingMs,
      resume: { command: `claude --resume ${id}`, cwd: s.cwd },
    };
  }

  /** Raw transcript records for a line range, re-read from disk. */
  async raw(id, { from = 0, to = from, full = false, agentId = null } = {}) {
    const e = this.entries.get(id);
    const tail = agentId ? e?.agents.get(agentId)?.tail : e?.tail;
    if (!tail) return [];
    const last = Math.min(to, from + RAW_MAX_LINES - 1);
    const lines = await tail.readRange(from, last);
    return lines.map(([line, text]) => {
      let record;
      try { record = JSON.parse(text); } catch { record = { type: '(unparsable)', text: text.slice(0, RAW_CLIP) }; }
      return { line, record: full ? record : clipDeep(record, RAW_CLIP) };
    });
  }

  /** Lanes for the fleet timeline: every loaded session active since `since`. */
  timeline(since) {
    const lanes = [];
    for (const e of this.entries.values()) {
      if (e.stub || (e.session.lastTs ?? 0) < since) continue;
      const s = e.session;
      const sum = this.summary(e);
      lanes.push({
        id: e.id, project: sum.project, title: sum.title, name: sum.name, state: sum.status.state, firstTs: s.firstTs, lastTs: s.lastTs,
        turns: buildStory(s).turns.map((t) => ({ n: t.n, start: t.start, end: t.end, state: t.state })),
        prompts: s.intents.map((i) => i.ts),
        errors: s.events.filter((ev) => ev.k === 'U' && ev.err).map((ev) => ev.t),
        compactions: s.events.filter((ev) => ev.k === 'C').map((ev) => ev.t),
        agents: this.agentRows(e).map((a) => ({ start: a.startTs, end: a.endTs, status: a.status })),
      });
    }
    lanes.sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
    return { since, now: this.now(), lanes };
  }

  markSeen(id) {
    const e = this.entries.get(id);
    if (!e) return false;
    e.seen = e.session.lastTs ?? this.now();
    this.state.markSeen(id, e.seen);
    e.sig = this.signature(e);
    return true;
  }

  /** Re-reads tower-side state for one session right after the API changed it. */
  async touch(id) {
    const e = this.entries.get(id);
    if (e) { await this.refreshEntry(e); e.sig = this.signature(e); }
    try { this.approvals = this.state.pendingApprovals(); } catch { /* keep the previous list */ }
  }

  /** Case-insensitive substring search over prompts, assistant text and tool labels. */
  search(query, limit = 60) {
    const q = String(query ?? '').trim().toLowerCase();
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

  health() {
    const drift = {};
    let badLines = 0; let loaded = 0; let archived = 0; let hooked = 0;
    for (const e of this.entries.values()) {
      if (e.stub) { archived += 1; continue; }
      loaded += 1; badLines += e.session.badLines;
      if (e.hook.count) hooked += 1;
      for (const [k, n] of Object.entries(e.session.drift.unknown)) drift[k] = (drift[k] ?? 0) + n;
    }
    return { roots: this.roots.map((root) => ({ root, exists: fs.existsSync(path.join(root, 'projects')), registry: this.registryKnown.has(root) })), sessions: loaded, archived, hooked, badLines, drift, stateHome: this.state.home };
  }
}
