// Fabricates a Claude Code config tree (transcripts, subagents, registry, tasks) with the record
// shapes documented in docs/GROUND-TRUTH.md. Used by `centaur demo` and by the test suites, so the
// tower can be exercised without touching anyone's real sessions.
import fs from 'node:fs';
import path from 'node:path';

const hex = (n, len) => n.toString(16).padStart(len, '0');

/** The text of a task notification: a background task reporting back, or remote notifications waiting to be read. */
function noticeText({ taskId = null, toolUseId = '', status = 'completed', summary = 'Background task finished' }) {
  const body = taskId
    ? [`<task-id>${taskId}</task-id>`, `<tool-use-id>${toolUseId}</tool-use-id>`, `<output-file>/tmp/tasks/${taskId}.output</output-file>`, `<status>${status}</status>`, `<summary>${summary}</summary>`]
    : ['<task-type>queued-remote-notifications</task-type>', '<status>pending</status>', '<summary>1 unread notification</summary>'];
  return `<task-notification>\n${body.join('\n')}\n</task-notification>`;
}

/** Mirrors Claude Code's project directory naming: every non-alphanumeric character becomes "-". */
export function encodeCwd(cwd) {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

export class FakeSession {
  /**
   * @param {{id:string, cwd:string, start:number, branch?:string, model?:string, version?:string,
   *          entrypoint?:string, context?:number, agentId?:string, name?:string}} o
   */
  constructor(o) {
    this.id = o.id;
    this.cwd = o.cwd;
    this.clock = o.start;
    this.branch = o.branch ?? 'main';
    this.model = o.model ?? 'claude-model-a';
    this.version = o.version ?? '2.1.332';
    this.entrypoint = o.entrypoint ?? 'cli';
    this.context = o.context ?? 21000;
    this.agentId = o.agentId ?? null;
    this.name = o.name ?? null;
    this.records = [];
    this.agents = [];
    this.workflows = [];
    this.tasks = [];
    this.registry = null;
    this.parent = null;
    this.n = 0;
    this.msgN = 0;
    this.toolN = 0;
    this.promptIndex = 0;
    this.turnIndex = 0;
    this.openMsg = null;
  }

  uid() {
    this.n += 1;
    return `${this.id.slice(0, 8)}-${hex(this.n, 4)}-4000-8000-${hex(this.n, 12)}`;
  }

  tick(ms) { this.clock += ms; return this; }

  base(type) {
    const uuid = this.uid();
    const r = {
      parentUuid: this.parent, isSidechain: !!this.agentId, type, uuid,
      timestamp: new Date(this.clock).toISOString(), userType: 'external', entrypoint: this.entrypoint,
      cwd: this.cwd, sessionId: this.id, version: this.version, gitBranch: this.branch,
    };
    if (this.agentId) r.agentId = this.agentId;
    this.parent = uuid;
    return r;
  }

  /** A prompt typed by the human. */
  prompt(text, { mode = 'default' } = {}) {
    this.openMsg = null;
    this.promptIndex += 1;
    this.turnIndex += 1;
    const r = this.base('user');
    Object.assign(r, {
      message: { role: 'user', content: text }, origin: { kind: 'human' }, turnOrigin: 'human',
      promptSource: 'cli', permissionMode: mode,
      turnPosition: { promptIndex: this.promptIndex, turnIndex: this.turnIndex },
    });
    this.records.push(r);
    return this.tick(900);
  }

  /** Injected (non-human) user-role text, e.g. skill bodies. */
  meta(text) {
    const r = this.base('user');
    Object.assign(r, { message: { role: 'user', content: [{ type: 'text', text }] }, isMeta: true });
    this.records.push(r);
    return this;
  }

  message(stop) {
    if (!this.openMsg) {
      this.msgN += 1;
      const grown = 600 + (this.msgN % 5) * 350;
      this.openMsg = {
        id: `msg_${this.id.slice(0, 6)}${hex(this.msgN, 6)}`,
        usage: {
          input_tokens: 14, output_tokens: 180 + (this.msgN % 7) * 95,
          cache_read_input_tokens: this.context, cache_creation_input_tokens: grown,
        },
      };
      this.context += grown;
    }
    this.openMsg.stop = stop;
    return this.openMsg;
  }

  block(block, stop) {
    const m = this.message(stop);
    const r = this.base('assistant');
    r.message = {
      id: m.id, type: 'message', role: 'assistant', model: this.model, content: [block],
      stop_reason: stop, stop_sequence: null, usage: m.usage,
    };
    r.requestId = `req_${m.id.slice(4)}`;
    this.records.push(r);
    return r;
  }

  think(ms = 4000) {
    this.block({ type: 'thinking', thinking: '…', signature: 'sig' }, 'tool_use').thinkingDurationMs = ms;
    return this.tick(ms);
  }

  /** Narration inside a turn (the model keeps going afterwards). */
  say(text) {
    this.block({ type: 'text', text }, 'tool_use');
    return this.tick(700);
  }

  /** Final answer of a turn. */
  end(text) {
    this.openMsg = null;
    this.block({ type: 'text', text }, 'end_turn');
    this.openMsg = null;
    return this.tick(500);
  }

  toolId() {
    this.toolN += 1;
    return `toolu_${this.id.slice(0, 6)}${hex(this.toolN, 8)}`;
  }

  /** Emits a tool_use and, unless `res.pending`, its tool_result. */
  tool(name, input, res = {}) {
    const id = this.toolId();
    const use = this.block({ type: 'tool_use', id, name, input }, 'tool_use');
    this.openMsg = null;
    this.tick(res.ms ?? 900);
    if (res.pending) return this;
    const isError = res.error !== undefined;
    const r = this.base('user');
    r.message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: isError ? res.error : (res.text ?? ''), is_error: isError }],
    };
    r.sourceToolAssistantUUID = use.uuid;
    if (res.structured) r.toolUseResult = res.structured;
    else if (name === 'Bash') {
      r.toolUseResult = { stdout: isError ? '' : (res.text ?? ''), stderr: isError ? res.error : '', interrupted: !!res.interrupted, isImage: false, noOutputExpected: false };
    }
    this.records.push(r);
    return this.tick(300);
  }

  pending(name, input) { return this.tool(name, input, { pending: true }); }

  /** Compaction boundary followed by a summary message: the measured shape (GROUND-TRUTH §2), reduced to the fields the parser reads. */
  compact({ preTokens = this.context, trigger = 'auto', summary = 'Summary of the earlier conversation.' } = {}) {
    this.openMsg = null;
    const b = this.base('system');
    Object.assign(b, { subtype: 'compact_boundary', content: 'Conversation compacted', level: 'info', compactMetadata: { trigger, preTokens } });
    this.records.push(b);
    const s = this.base('user');
    Object.assign(s, { message: { role: 'user', content: summary }, isCompactSummary: true });
    this.records.push(s);
    this.context = 24000;
    return this.tick(2000);
  }

  title(text) {
    this.records.push({ type: 'custom-title', customTitle: text, sessionId: this.id });
    return this;
  }

  /** The `mode` record a resumed session writes (measured, GROUND-TRUTH §2): three fields, no timestamp. */
  mode(value = 'normal') {
    this.records.push({ type: 'mode', mode: value, sessionId: this.id });
    return this;
  }

  /** Any other raw record (used to exercise the drift sensor). */
  raw(record) { this.records.push({ sessionId: this.id, ...record }); return this; }

  /**
   * Spawns a subagent: an Agent tool call in this transcript plus a sidechain transcript.
   * @param {{type:string, description:string, prompt?:string, build:(sub:FakeSession)=>void,
   *          background?:boolean|'auto', running?:boolean, model?:string}} o
   *   background 'auto': Claude Code sent the agent to the background itself — the call does not ask for it, the result says so
   */
  agent(o) {
    const agentId = `a${hex(this.agents.length + 1, 4)}${this.id.slice(0, 11).replace(/-/g, '')}`;
    const sub = new FakeSession({ id: this.id, cwd: this.cwd, start: this.clock + 400, branch: this.branch, model: o.model ?? 'claude-model-c', agentId, context: 9000 });
    sub.n = 5000 + this.agents.length * 1000;
    sub.msgN = 500 + this.agents.length * 100;
    sub.toolN = 9000 + this.agents.length * 100;
    sub.promptRaw(o.prompt ?? o.description);
    o.build(sub);
    const toolUseId = `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`;
    this.agents.push({ agentId, records: sub.records, meta: { agentType: o.type, description: o.description, toolUseId, spawnDepth: 1, model: sub.model } });
    const input = { description: o.description, subagent_type: o.type, prompt: o.prompt ?? o.description, ...(o.background === true ? { run_in_background: true } : {}) };
    if (o.background) {
      this.tool('Agent', input, { text: 'Async agent launched successfully.', structured: { agentId, status: 'async_launched', isAsync: true, description: o.description } });
    } else if (o.running) {
      this.pending('Agent', input);
    } else {
      this.tool('Agent', input, { text: 'Agent finished.', ms: Math.max(1500, sub.clock - this.clock), structured: { agentId, status: 'completed', isAsync: false, description: o.description } });
    }
    return this;
  }

  /** The completion notice of a background task, as it enters the prompt queue. */
  notify(taskId, { status = 'completed', toolUseId = '', summary } = {}) {
    this.records.push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(this.clock).toISOString(), sessionId: this.id, content: noticeText({ taskId, toolUseId, status, summary }) });
    return this.tick(100);
  }

  /**
   * A turn the human did not start: the user-role record that wakes an idle session.
   * @param {'remote'|'task'|'peer'} kind remote: queued notifications (a webhook, a scheduled trigger —
   *   which one only the ReadNotifications result says) · task: a background task reported back · peer: a message from another agent
   * @param {{taskId?:string, toolUseId?:string, status?:string, text?:string, from?:string}} [o]
   */
  wake(kind = 'remote', o = {}) {
    this.openMsg = null;
    this.turnIndex += 1;
    const r = this.base('user');
    const turn = { promptSource: 'system', permissionMode: 'default', queueSkipAttachments: true, turnPosition: { promptIndex: this.promptIndex, turnIndex: this.turnIndex } };
    if (kind === 'peer') {
      const text = o.text ?? 'A message from another agent.';
      Object.assign(r, { message: { role: 'user', content: text }, isMeta: true, origin: { kind: 'peer', from: o.from ?? 'a0001peer', senderTaskId: o.from ?? 'a0001peer', body: text, name: 'general-purpose' }, queueSkipSlashCommands: true, turnOrigin: 'peer', ...turn });
    } else {
      const task = kind === 'task' ? { taskId: o.taskId ?? 'w0001task', toolUseId: o.toolUseId ?? '', status: o.status ?? 'completed' } : {};
      Object.assign(r, { message: { role: 'user', content: noticeText(task) }, origin: kind === 'task' ? { kind: 'task-notification', producer: 'session-task', runId: `run-${task.taskId}` } : { kind: 'task-notification' }, rowSource: kind === 'task' ? 'recorded' : 'harness', turnOrigin: 'task_notification', ...turn });
    }
    this.records.push(r);
    return this.tick(900);
  }

  /**
   * Launches a workflow: a Workflow tool call whose result says the run went to the background,
   * plus the run's subagent transcripts (written under subagents/workflows/<runId>/).
   * @param {{name?:string, agents?:{label:string, phase?:string, cwd?:string, worktree?:boolean, build:(sub:FakeSession)=>void, done?:boolean}[], done?:boolean|string}} [o]
   *   agents[].done: false leaves that subagent mid-work · done: also queue the run's completion notice (true = completed, or a status)
   *   agents[].worktree: the subagent is given a checkout of its own (measured): its records carry
   *   <cwd>/.claude/worktrees/<runId>-<n> as cwd and its meta names it (`worktreePath`, `spawnedWithWorktree`)
   */
  workflow(o = {}) {
    const n = this.workflows.length + 1;
    const runId = `wf_${this.id.slice(0, 8)}-${hex(n, 3)}`;
    const taskId = `w${hex(n, 4)}${this.id.slice(0, 4)}`;
    const name = o.name ?? 'workflow';
    const dir = `~/.claude/projects/${encodeCwd(this.cwd)}/${this.id}`;
    const toolUseId = `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`;
    this.tool('Workflow', { script: `// ${name}` }, {
      text: `Workflow launched in background. Task ID: ${taskId}`,
      structured: { status: 'async_launched', taskId, taskType: 'local_workflow', workflowName: name, runId, summary: name, transcriptDir: `${dir}/subagents/workflows/${runId}`, scriptPath: `${dir}/workflows/scripts/${name}-${runId}.js` },
    });
    const run = { runId, taskId, toolUseId, agents: [], journal: [{ type: 'launched' }] };
    for (const [i, a] of (o.agents ?? []).entries()) {
      const agentId = `a${hex(n, 2)}${hex(i + 1, 2)}${this.id.slice(0, 11).replace(/-/g, '')}`;
      const worktree = a.worktree ? `${a.cwd ?? this.cwd}/.claude/worktrees/${runId}-${i + 1}` : null;
      const sub = new FakeSession({ id: this.id, cwd: worktree ?? a.cwd ?? this.cwd, start: this.clock + 400, branch: this.branch, model: this.model, agentId, context: 9000 });
      sub.n = 20000 + n * 4000 + i * 400;
      sub.msgN = 2000 + n * 400 + i * 40;
      sub.toolN = 20000 + n * 4000 + i * 400;
      sub.promptRaw(a.label);
      a.build(sub);
      const key = `${runId}:${a.label}`;
      run.journal.push({ type: 'started', key, agentId, label: a.label, phase: a.phase ?? 'Run' });
      // A workflow subagent's last act is its structured answer (measured: no closing text follows it).
      if (a.done !== false) {
        sub.tool('StructuredOutput', { result: 'ok' }, { text: 'Structured output provided successfully' });
        run.journal.push({ type: 'result', key, agentId, result: { result: 'ok' }, sessionId: this.id });
      }
      run.agents.push({ agentId, records: sub.records, meta: { agentType: 'workflow-subagent', isBuiltIn: true, ...(worktree ? { worktreePath: worktree, spawnedWithWorktree: true } : {}), description: a.label, workflowPhase: a.phase ?? 'Run', spawnDepth: 1, model: sub.model, inWorkflowRun: true } });
    }
    this.workflows.push(run);
    if (o.done) this.notify(taskId, { toolUseId, status: o.done === true ? 'completed' : o.done });
    return this;
  }

  /** First record of a sidechain: the delegated prompt (not a human turn). */
  promptRaw(text) {
    const r = this.base('user');
    r.message = { role: 'user', content: text };
    this.records.push(r);
    return this.tick(600);
  }

  /** Task list as persisted under tasks/<session-id>/. */
  setTasks(list) {
    this.tasks = list.map((t, i) => ({ id: String(i + 1), subject: t.subject, description: t.description ?? t.subject, activeForm: t.activeForm ?? t.subject, status: t.status ?? 'pending', blocks: [], blockedBy: [] }));
    return this;
  }

  /** Shifts every timestamp so that the last record lands on `endTs` (keeps the shape of the timeline). */
  endAt(endTs) {
    const stamps = this.records.map((r) => Date.parse(r.timestamp)).filter(Number.isFinite);
    const delta = endTs - Math.max(...stamps);
    const shift = (r) => { if (r.timestamp) r.timestamp = new Date(Date.parse(r.timestamp) + delta).toISOString(); };
    this.records.forEach(shift);
    for (const a of [...this.agents, ...this.workflows.flatMap((w) => w.agents)]) a.records.forEach(shift);
    this.clock += delta;
    return this;
  }

  /** Marks the session as a live process in sessions/<pid>.json. */
  live(status = 'busy', extra = {}) {
    this.registry = { status, ...extra };
    return this;
  }
}

/**
 * Writes sessions into `root` using Claude Code's on-disk layout.
 * @param {string} root config dir (the fake ~/.claude)
 * @param {FakeSession[]} sessions
 */
export function writeTree(root, sessions) {
  let pid = 4100;
  for (const s of sessions) {
    const dir = path.join(root, 'projects', encodeCwd(s.cwd));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${s.id}.jsonl`), s.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    if (s.agents.length) {
      const sub = path.join(dir, s.id, 'subagents');
      fs.mkdirSync(sub, { recursive: true });
      for (const a of s.agents) {
        fs.writeFileSync(path.join(sub, `agent-${a.agentId}.jsonl`), a.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
        fs.writeFileSync(path.join(sub, `agent-${a.agentId}.meta.json`), JSON.stringify(a.meta));
      }
    }
    for (const w of s.workflows) {
      const run = path.join(dir, s.id, 'subagents', 'workflows', w.runId);
      fs.mkdirSync(run, { recursive: true });
      for (const a of w.agents) {
        fs.writeFileSync(path.join(run, `agent-${a.agentId}.jsonl`), a.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
        fs.writeFileSync(path.join(run, `agent-${a.agentId}.meta.json`), JSON.stringify(a.meta));
      }
      fs.writeFileSync(path.join(run, 'journal.jsonl'), w.journal.map((r) => JSON.stringify(r)).join('\n') + '\n');
    }
    if (s.tasks.length) {
      const tdir = path.join(root, 'tasks', s.id);
      fs.mkdirSync(tdir, { recursive: true });
      for (const t of s.tasks) fs.writeFileSync(path.join(tdir, `${t.id}.json`), JSON.stringify(t, null, 2));
    }
    if (s.registry) {
      pid += 1;
      const rdir = path.join(root, 'sessions');
      fs.mkdirSync(rdir, { recursive: true });
      const last = s.records.at(-1)?.timestamp;
      const at = last ? Date.parse(last) : s.clock;
      fs.writeFileSync(path.join(rdir, `${pid}.json`), JSON.stringify({
        pid, sessionId: s.id, cwd: s.cwd, startedAt: Date.parse(s.records[0]?.timestamp ?? at), version: s.version,
        kind: 'interactive', entrypoint: s.entrypoint, name: s.name ?? undefined, updatedAt: at, statusUpdatedAt: at, ...s.registry,
      }));
    }
  }
  return root;
}
