// Fabricates a Claude Code config tree (transcripts, subagents, registry, tasks) with the record
// shapes documented in docs/GROUND-TRUTH.md. Used by `centaur demo` and by the test suites, so the
// tower can be exercised without touching anyone's real sessions.
import fs from 'node:fs';
import path from 'node:path';

const hex = (n, len) => n.toString(16).padStart(len, '0');

/**
 * The text of a task notification (GROUND-TRUTH §2): a background task reporting back, a Monitor's event (`event`, and
 * `status: null` until its stream ends), a container restart (`restart`: no task id), or remote notifications waiting.
 */
function noticeText({ taskId = null, toolUseId = '', status = 'completed', summary = 'Background task finished', event = null, outputFile = null, restart = false }) {
  if (restart) return `<task-notification>\n<status>stopped</status>\n<summary>${summary}</summary>\n</task-notification>`;
  const body = !taskId
    ? ['<task-type>queued-remote-notifications</task-type>', '<status>pending</status>', '<summary>1 unread notification</summary>']
    : status === null
      ? [`<task-id>${taskId}</task-id>`, `<summary>${summary}</summary>`]
      : [`<task-id>${taskId}</task-id>`, `<tool-use-id>${toolUseId}</tool-use-id>`, `<output-file>${outputFile ?? `/tmp/tasks/${taskId}.output`}</output-file>`, `<status>${status}</status>`, `<summary>${summary}</summary>`];
  if (event !== null) body.push(`<event>${event}</event>`);
  return `<task-notification>\n${body.join('\n')}\n</task-notification>`;
}

/** A container restart's notice (measured, GROUND-TRUTH §2): the work it lost, each named "<desc>" (task <id>). */
function restartText(lost) {
  const named = lost.map((x) => `"${x.desc}" (task ${x.taskId})`).join(', ');
  return noticeText({ restart: true, summary: `The container running this session was restarted before background work reported back: ${named}. That work is lost — no result or further notification will arrive for it.` });
}

/** The summary line of a background command's notice, as Claude Code writes it (measured, GROUND-TRUTH §2). */
function shellSummary(desc, status, exit) {
  if (status === 'killed') return `Background command "${desc}" was stopped after reaching its background time limit`;
  return status === 'failed' ? `Background command "${desc}" failed with exit code ${exit}` : `Background command "${desc}" completed (exit code ${exit})`;
}

/**
 * What Claude Code answers a shell call that is in the background (measured, GROUND-TRUTH §2): one the call asked for, or
 * one it `moved` there by itself at its time limit. In a subagent this text is all the record says of it.
 */
function launchText({ id, outputPath, moved, sub }) {
  const head = moved ? `Command did not complete within its 120s timeout and was moved to the background (ID: ${id}).` : `Command running in background with ID: ${id}.`;
  const then = sub ? 'If it exits while you are still working you will be notified, but it is terminated when you give your final response and no notification can follow that.' : 'You will be notified when it completes.';
  return `${head} Output is being written to: ${outputPath}. ${then}`;
}

/** Mirrors Claude Code's project directory naming: every non-alphanumeric character becomes "-". */
export function encodeCwd(cwd) {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

export class FakeSession {
  /**
   * @param {{id:string, cwd:string, start:number, branch?:string, model?:string, version?:string,
   *          entrypoint?:string, context?:number, agentId?:string, name?:string, tmp?:string}} o
   *   tmp: the temporary directory Claude Code writes background output under (`<tmp>/claude-0/<project>/<session>/tasks/`)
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
    this.tmp = o.tmp ?? '/tmp';
    this.records = [];
    this.agents = [];
    this.workflows = [];
    this.shells = [];                 // background commands: {taskId, toolUseId, desc, outputPath, output}
    this.tasks = [];
    this.registry = null;
    this.parent = null;
    this.n = 0;
    this.msgN = 0;
    this.toolN = 0;
    this.promptIndex = 0;
    this.turnIndex = 0;
    this.openMsg = null;
    this.open = null;                 // the last tool_use, until its result is written: tool(), result()
    this.openedLast = null;           // its id, kept: directivesIn()
    this.turnEffort = null;           // perTurnEffort on each assistant record (2.1.337): effort()
    this.sdk = false;                 // prompts are written as `claude -p` writes them: headless()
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
    if (type === 'assistant' && this.turnEffort) r.perTurnEffort = this.turnEffort;
    this.parent = uuid;
    return r;
  }

  /**
   * A prompt typed by the human — or, after headless(), given to `claude -p` (measured, GROUND-TRUTH §2): no origin,
   * turnOrigin and promptSource "sdk", rowSource "local" (2.1.337).
   */
  prompt(text, { mode = 'default' } = {}) {
    this.openMsg = null;
    this.promptIndex += 1;
    this.turnIndex += 1;
    const r = this.base('user');
    const turnPosition = { promptIndex: this.promptIndex, turnIndex: this.turnIndex };
    if (this.sdk) Object.assign(r, { message: { role: 'user', content: text }, promptSource: 'sdk', rowSource: 'local', turnOrigin: 'sdk', permissionMode: mode, turnPosition });
    else Object.assign(r, { message: { role: 'user', content: text }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: mode, turnPosition });
    this.records.push(r);
    return this.tick(900);
  }

  /** The prompts that follow are given to `claude -p`; headless(false) goes back to a human at a terminal (a resumed session). */
  headless(on = true) {
    this.sdk = on;
    return this;
  }

  /** The effort the following assistant records name (`perTurnEffort`, measured on every one in 2.1.337). */
  effort(level) {
    this.turnEffort = level;
    return this;
  }

  /**
   * The response Claude Code writes when the API refuses a request for a rate limit (measured once, 2.1.337, GROUND-TRUTH
   * §2 `assistant`), and the auxiliary records that followed it. `resetsAt` in ms; the record holds Unix seconds.
   */
  rateLimited(type = 'seven_day', resetsAt = this.clock + 683 * 60_000) {
    this.openMsg = null;
    const secs = Math.floor(resetsAt / 1000);
    const limits = { status: 'rejected', rateLimitType: type, resetsAt: secs, overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false };
    const r = this.base('assistant');
    Object.assign(r, {
      message: { id: `msg_${this.id.slice(0, 6)}err${hex(this.n, 4)}`, type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'You have hit your limit. It resets later.' }], stop_reason: 'stop_sequence', stop_sequence: '', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      isApiErrorMessage: true, error: 'rate_limit', apiError: 'rate limited', apiErrorType: 'rate_limit_error', apiErrorStatus: 429,
      apiErrorParams: { rate_limit_info: limits, plan_limit_line: 'You have hit your limit.' }, failedResponseHadNoToolCall: true,
      quotaLimits: { ...limits, unifiedRateLimitFallbackAvailable: false, upgradePaths: [] },
    });
    this.records.push(r);
    this.records.push({ type: 'last-prompt', lastPrompt: '', sessionId: this.id });
    return this.tick(500);
  }

  /** A pull request the session is linked to (measured 2.1.335–2.1.337: the `pr-link` record). */
  prLink(number, { repo = 'acme/shop-api' } = {}) {
    this.records.push({ type: 'pr-link', sessionId: this.id, prNumber: number, prUrl: `https://github.com/${repo}/pull/${number}`, prRepository: repo, timestamp: new Date(this.clock).toISOString() });
    return this.tick(100);
  }

  /**
   * A slash command that never reaches the model, typed by the human (measured six times on 2.1.337, all `/autocompact`):
   * the harness's caveat, the command's wrapper (rowSource "local", no origin) and the system local_command record that
   * holds its output and names it (`commandRun`).
   */
  localCommand(name, stdout = '', { args = '' } = {}) {
    this.openMsg = null;
    const caveat = this.base('user');
    Object.assign(caveat, { message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>' }, isMeta: true, rowSource: 'harness' });
    const wrapper = this.base('user');
    Object.assign(wrapper, { message: { role: 'user', content: `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>` }, rowSource: 'local', clientPlatform: 'cli', turnAttributionKey: `k-${hex(this.n, 6)}`, promptId: `p-${hex(this.n, 6)}` });
    const out = this.base('system');
    Object.assign(out, { subtype: 'local_command', content: `<local-command-stdout>${stdout}</local-command-stdout>`, level: 'info', isMeta: false, commandRun: { command: name, args } });
    this.records.push(caveat, wrapper, out);
    return this.tick(300);
  }

  /**
   * A transcript that starts mid-chain (measured once, 2.1.337, GROUND-TRUTH §2): its first record is an assistant record
   * whose parent the file does not hold, and a compaction follows before any prompt.
   */
  startsMidway({ preTokens = 370_000, postTokens = 60_000 } = {}) {
    this.parent = `${this.id.slice(0, 8)}-0000-4000-8000-ffffffffffff`;
    this.end('Done. The change is in.');
    return this.compact({ preTokens, postTokens });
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
    this.open = { id, name, use };
    this.openedLast = id;
    return res.pending ? this : this.result(res);
  }

  /** The result of the last tool_use (tool() writes it itself; a pending() one gets it here, once it has one). */
  result(res = {}) {
    const { id, name, use } = this.open;
    this.open = null;
    const isError = res.error !== undefined;
    const r = this.base('user');
    r.message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: isError ? res.error : (res.text ?? ''), is_error: isError }],
    };
    r.sourceToolAssistantUUID = use.uuid;
    // A denied call (GROUND-TRUTH §2): the record names the denial, and its result is a string.
    if (isError && res.denial) {
      r.toolDenialKind = res.denial;
      r.toolUseResult = res.denial === 'user-rejected' ? 'User rejected tool use' : `Error: ${res.error}`;
    // A subagent's record of a call that did not fail has no structured side: its text is all there is (GROUND-TRUTH §2). An
    // interrupted one nobody has measured; it keeps the object that says so.
    } else if (this.agentId && !isError && !res.interrupted) { /* nothing to add */ }
    else if (res.structured) r.toolUseResult = res.structured;
    // A shell error's is a string too, without the tag round what Claude Code itself says, and without "Error: " before
    // "This call has not run" (GROUND-TRUTH §2). Only the output of an interrupted command, a shape nobody has measured, is
    // an object with an error.
    else if (name === 'Bash' && isError && !res.interrupted) {
      const said = res.error.replace(/^<tool_use_error>|<\/tool_use_error>$/g, '');
      r.toolUseResult = said.startsWith('This call has not run') ? said : `Error: ${said}`;
    }
    else if (name === 'Bash') {
      r.toolUseResult = { stdout: isError ? '' : (res.text ?? ''), stderr: isError ? res.error : '', interrupted: !!res.interrupted, isImage: false, noOutputExpected: false };
    }
    this.records.push(r);
    return this.tick(300);
  }

  pending(name, input) { return this.tool(name, input, { pending: true }); }

  /**
   * What a PreToolUse hook's context leaves beside the call it came with (GROUND-TRUTH §3: the shape measured for
   * PostToolBatch, assumed for PreToolUse) — here directives, framed as stopFeedback frames one.
   * @param {{id:string, text:string}[]} items @param {string} [name] the tool of the call
   */
  directivesIn(items, name = 'Bash') {
    const a = this.base('attachment');
    const body = items.map((d) => `[centaur:directive:${d.id}]\n${d.text}`).join('\n\n');
    a.attachment = { type: 'hook_additional_context', hookEvent: 'PreToolUse', hookName: `PreToolUse:${name}`, toolUseID: this.openedLast, content: [`[Centaur Tower] The human left this for you.\n\n${body}`] };
    this.records.push(a);
    return this.tick(200);
  }

  /**
   * Compaction boundary followed by a summary message: the measured shape (GROUND-TRUTH §2), reduced to the fields the
   * parser reads. The boundary starts the chain anew (`parentUuid` null) and names the record before it as its logical parent.
   */
  compact({ preTokens = this.context, postTokens = 24000, trigger = 'auto', summary = 'Summary of the earlier conversation.' } = {}) {
    this.openMsg = null;
    const before = this.parent;
    const b = this.base('system');
    Object.assign(b, { parentUuid: null, logicalParentUuid: before, subtype: 'compact_boundary', content: 'Conversation compacted', level: 'info', compactMetadata: { trigger, preTokens, postTokens } });
    this.records.push(b);
    const s = this.base('user');
    Object.assign(s, { message: { role: 'user', content: summary }, isCompactSummary: true });
    this.records.push(s);
    this.context = postTokens;
    return this.tick(2000);
  }

  /** An automatic compaction from `pre` tokens down to `post` (measured 2.1.337: 31 of 35 at 365k–373k, down to 52k–64k). */
  compactBoundary(pre, post) {
    return this.compact({ preTokens: pre, postTokens: post });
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

  /** The `api-request-route` record 2.1.337 writes (measured, GROUND-TRUTH §2): four fields, no timestamp. */
  route({ provider = 'anthropic', credential = 'login' } = {}) {
    this.records.push({ type: 'api-request-route', provider, credential, sessionId: this.id });
    return this;
  }

  // Four auxiliary records a cloud session wrote, 2.1.337–2.1.358 (GROUND-TRUTH §2): measured by their keys and value types
  // only, so every value below is made up. No timestamp, uuid or version, but for call-started's timestamp.

  /** `derived-from`: `v` and the sessions this one comes from (each one measured named its own session). */
  derivedFrom() {
    this.records.push({ type: 'derived-from', v: 1, sessionId: this.id, sessions: [{ type: 'made-up', id: this.id, via: 'made-up' }] });
    return this;
  }

  /** `data-flow-records`: `v` and a list of objects; in a subagent's transcript it names the agent too. */
  dataFlow(records = [{ listed: ['made-up'], mark_sent_by: 'made-up', response_id: `r-${hex(this.n, 4)}` }]) {
    this.records.push({ type: 'data-flow-records', v: 1, sessionId: this.id, ...(this.agentId ? { agentId: this.agentId } : {}), records });
    return this;
  }

  /** `data-flow-incomplete`: `v` and a list of numbers. */
  dataFlowIncomplete(codes = [1, 2]) {
    this.records.push({ type: 'data-flow-incomplete', v: 1, sessionId: this.id, codes });
    return this;
  }

  /**
   * A call written first as `call-started` — the id, tool and whole input of the call, the prompt it serves and the record
   * before it — and then as the call itself (tool()). Measured: 218 of 239 came before their `tool_use`, the rest after it.
   */
  startedCall(name, input, res = {}) {
    const prompt = this.records.findLast((r) => r.type === 'user' && typeof r.message?.content === 'string' && !r.isCompactSummary);
    this.records.push({ type: 'call-started', sessionId: this.id, timestamp: new Date(this.clock).toISOString(), toolUseId: `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`, name, input, promptUuid: prompt?.uuid ?? null, lastRowUuid: this.parent });
    return this.tool(name, input, res);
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

  /**
   * The completion notice of a background task, as it enters the prompt queue — and, with `delivered`, its second copy
   * where a busy session takes it in (an attachment `queued_command`, GROUND-TRUTH §2). A subagent's transcript holds that
   * second copy alone: the queue is the session's.
   */
  notify(taskId, { status = 'completed', toolUseId = '', summary, event = null, outputFile = null, delivered = false } = {}) {
    const content = noticeText({ taskId, toolUseId, status, summary, event, outputFile });
    if (!this.agentId) this.records.push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(this.clock).toISOString(), sessionId: this.id, content });
    if (delivered || this.agentId) {
      const r = this.base('attachment');
      r.attachment = { type: 'queued_command', prompt: content, commandMode: 'task-notification', origin: { kind: 'task-notification' }, rowSource: 'recorded', timestamp: r.timestamp };
      this.records.push(r);
    }
    return this.tick(100);
  }

  /**
   * A Bash call sent to the background (measured, GROUND-TRUTH §2): answered at once with its task id, the file its
   * output goes to and a note on its working directory. `output`: what that file holds, written by writeTree when the
   * file lies inside the tree it writes (see `tmp`). Its ending is its notice: shellDone(). `moved`: the call did not ask
   * for it; Claude Code moved it there at its time limit, after what it had `printed` until then.
   */
  background(command, { desc = '', taskId = null, output = null, moved = false, printed = '' } = {}) {
    const id = taskId ?? `b${hex(this.shells.length + 1, 4)}${this.id.slice(0, 4)}`;
    const outputPath = `${this.tmp}/claude-0/${encodeCwd(this.cwd)}/${this.id}/tasks/${id}.output`;
    const toolUseId = `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`;
    this.shells.push({ taskId: id, toolUseId, desc, outputPath, output });
    return this.tool('Bash', { command, description: desc, ...(moved ? {} : { run_in_background: true }) }, {
      ...(moved ? { ms: 120_000 } : {}),
      text: `${printed ? `${printed}\n` : ''}${launchText({ id, outputPath, moved, sub: !!this.agentId })}`,
      structured: { stdout: printed, stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: id, backgroundOutputPath: outputPath, ...(moved ? { timedOutAfterMs: 120_000 } : {}), backgroundCwdHint: `Session cwd remains ${this.cwd}; directory changes made by the backgrounded command do not apply to subsequent commands.` },
    });
  }

  /** The notice of a background command that ended: exit 0 completed, another code failed, `limit` stopped at its time limit. */
  shellDone(taskId, { exit = 0, limit = false, delivered = false } = {}) {
    const shell = this.shells.find((x) => x.taskId === taskId);
    const status = limit ? 'killed' : exit === 0 ? 'completed' : 'failed';
    return this.notify(taskId, { status, toolUseId: shell?.toolUseId ?? '', summary: shellSummary(shell?.desc ?? taskId, status, exit), outputFile: shell?.outputPath, delivered });
  }

  /** A Monitor call (measured): its result names the task and how long it may run. */
  monitor(desc, { command = 'tail -f log', taskId = null, timeoutMs = 1_800_000 } = {}) {
    const id = taskId ?? `b${hex(this.shells.length + 101, 4)}${this.id.slice(0, 4)}`;
    return this.tool('Monitor', { description: desc, timeout_ms: timeoutMs, command }, {
      text: `Monitor started (task ${id}, expires in ${Math.round(timeoutMs / 60_000)}m unless the source ends first).`,
      structured: { taskId: id, timeoutMs, persistent: false },
    });
  }

  /** One event a Monitor reports (no status), or with `end` the last one, when its stream ended. Delivered as well by default. */
  monitorEvent(taskId, event, { desc = 'monitor', end = false, delivered = true } = {}) {
    return this.notify(taskId, end ? { status: 'completed', summary: `Monitor "${desc}" stream ended`, event, delivered } : { status: null, summary: `Monitor event: "${desc}"`, event, delivered });
  }

  /** The session stops one of its own background tasks (measured: TaskStop's result names the task and its kind). */
  stopTask(taskId, type = 'local_bash', what = '') {
    const message = `Successfully stopped task: ${taskId} (${what})`;
    return this.tool('TaskStop', { task_id: taskId }, { text: JSON.stringify({ message, task_id: taskId, task_type: type, command: what }), structured: { message, task_id: taskId, task_type: type, command: what } });
  }

  /**
   * The container the session runs in was restarted (measured, 2.1.334·2.1.335): the harness's system reminder lists the
   * lost work (all four restarts measured), and a notice with no task id enters the queue (two of the four; the other two
   * left the reminder alone). `delivered`: the notice is also delivered as a turn of its own (isMeta, origin
   * task-notification, rowSource harness — both times a notice was queued). `reminder: false` leaves the reminder out.
   * The reminder and the notice name each lost task as "(task <id>)".
   */
  restart(lost = [], { reminder = true, delivered = false } = {}) {
    this.records.push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(this.clock).toISOString(), sessionId: this.id, content: restartText(lost) });
    if (reminder) {
      const r = this.base('user');
      Object.assign(r, { message: { role: 'user', content: `<system-reminder>\nThe container was restarted. The following background tasks were running and are now stopped:\n${lost.map((x) => `- ${x.desc} (task ${x.taskId})`).join('\n')}\nRe-create them if still needed.\n</system-reminder>` }, isMeta: true, rowSource: 'harness' });
      this.records.push(r);
    }
    if (delivered) this.restartDelivered(lost);
    return this.tick(1000);
  }

  /**
   * A restart's notice delivered as a turn of its own. Claude Code delivers it when the session is next free: measured
   * 4.5 minutes after the reminder with the session's own turns in between (2.1.334), and 2 seconds after it (2.1.335,
   * in the lead transcript past the 3,449 lines GROUND-TRUTH's version table names: see its §2).
   */
  restartDelivered(lost = []) {
    this.openMsg = null;
    this.turnIndex += 1;
    const w = this.base('user');
    Object.assign(w, { message: { role: 'user', content: restartText(lost) }, isMeta: true, origin: { kind: 'task-notification' }, promptSource: 'system', rowSource: 'harness', turnOrigin: 'task_notification', queueSkipAttachments: true, permissionMode: 'default', turnPosition: { promptIndex: this.promptIndex, turnIndex: this.turnIndex } });
    this.records.push(w);
    return this;
  }

  /**
   * What a Stop hook that sent the session back to work leaves (measured, GROUND-TRUTH §2–§3): on 2.1.332 the
   * `hook_blocking_error` attachment with the hook's reason — here a Centaur directive —, then on every version measured
   * the `isMeta` feedback record and the `system` `stop_hook_summary` that carries the reason in `hookErrors`. On 2.1.334
   * (a cloud session, four continuations) there was no attachment: `attachment: false`.
   */
  stopFeedback(directiveId, text, { attachment = true } = {}) {
    const reason = `[Centaur Tower] The human left this for you.\n\n[centaur:directive:${directiveId}]\n${text}`;
    const toolUseID = `toolu_stop${hex(this.n, 6)}`;
    if (attachment) {
      const a = this.base('attachment');
      a.attachment = { type: 'hook_blocking_error', hookEvent: 'Stop', hookName: 'Stop', toolUseID, blockingError: { blockingError: reason, command: 'node' } };
      this.records.push(a);
    }
    const r = this.base('user');
    Object.assign(r, { message: { role: 'user', content: `Stop hook feedback:\n[command hook]: ${reason}\n` }, isMeta: true, rowSource: 'hook', hookText: true, hookTextLead: 'The text below is the output of a hook that the user, their organization or this environment set up.' });
    this.records.push(r);
    const summary = this.base('system');
    Object.assign(summary, { subtype: 'stop_hook_summary', hookCount: 1, hookInfos: [{ command: 'command hook' }], hookErrors: [`[command hook]: ${reason}\n`], failedHookErrorIndexes: [], hookAdditionalContext: [], preventedContinuation: false, stopReason: '', hasOutput: true, level: 'suggestion', toolUseID });
    this.records.push(summary);
    return this.tick(400);
  }

  /**
   * A turn the human did not start: the user-role record that wakes an idle session.
   * @param {'remote'|'task'|'peer'|'monitor'} kind remote: queued notifications (a webhook, a scheduled trigger —
   *   which one only the ReadNotifications result says) · task: a background task reported back · peer: a message from another agent
   *   · monitor: a Monitor's event (`event`), with no status
   * @param {{taskId?:string, toolUseId?:string, status?:string, text?:string, from?:string, handback?:boolean, summary?:string, event?:string, desc?:string}} [o]
   *   handback: a peer's message is a subagent's result handed back (measured, GROUND-TRUTH §2): `from` the subagent's id,
   *   `text` its result, `toolUseId` its own SubagentHandback call. What Claude Code explains before the result and after
   *   the message is left out, and so are the two spaces it puts before each line of the result.
   */
  wake(kind = 'remote', o = {}) {
    this.openMsg = null;
    this.turnIndex += 1;
    const r = this.base('user');
    const turn = { promptSource: 'system', permissionMode: 'default', queueSkipAttachments: true, turnPosition: { promptIndex: this.promptIndex, turnIndex: this.turnIndex } };
    if (kind === 'peer') {
      const text = o.text ?? 'A message from another agent.';
      const from = o.from ?? 'a0001peer';
      const body = o.handback ? `[Subagent hand-back] ${text}` : text;
      const content = o.handback ? `Another Claude session sent a message:\n<agent-message from="${from}">\n${body}\n</agent-message>` : text;
      const handed = o.handback ? { handback: true, handbackReportText: text, handbackToolUseId: o.toolUseId ?? 'toolu_handback' } : {};
      Object.assign(r, { message: { role: 'user', content }, isMeta: true, origin: { kind: 'peer', from, senderTaskId: from, body, name: 'general-purpose', ...handed }, queueSkipSlashCommands: true, turnOrigin: 'peer', ...turn });
    } else if (kind === 'monitor') {
      const text = noticeText({ taskId: o.taskId ?? 'b0001mon', status: null, summary: `Monitor event: "${o.desc ?? 'monitor'}"`, event: o.event ?? 'event' });
      Object.assign(r, { message: { role: 'user', content: text }, origin: { kind: 'task-notification' }, rowSource: 'harness', turnOrigin: 'task_notification', ...turn });
    } else {
      const task = kind === 'task' ? { taskId: o.taskId ?? 'w0001task', toolUseId: o.toolUseId ?? '', status: o.status ?? 'completed', ...(o.summary ? { summary: o.summary } : {}) } : {};
      Object.assign(r, { message: { role: 'user', content: noticeText(task) }, origin: kind === 'task' ? { kind: 'task-notification', producer: 'session-task', runId: `run-${task.taskId}` } : { kind: 'task-notification' }, rowSource: kind === 'task' ? 'recorded' : 'harness', turnOrigin: 'task_notification', ...turn });
    }
    this.records.push(r);
    return this.tick(900);
  }

  /**
   * Launches a workflow: a Workflow tool call whose result says the run went to the background,
   * plus the run's subagent transcripts (written under subagents/workflows/<runId>/).
   * @param {{name?:string, agents?:{label:string, phase?:string, cwd?:string, worktree?:boolean, build:(sub:FakeSession)=>void, done?:boolean}[], done?:boolean|string,
   *          record?:'completed'|'killed'|'failed', queued?:{label:string, phase?:string}[], lost?:boolean, summary?:string, resume?:string}} [o]
   *   agents[].done: false leaves that subagent mid-work · done: also queue the run's completion notice (true = completed, or a status)
   *   agents[].worktree: the subagent is given a checkout of its own (measured): its records carry
   *   <cwd>/.claude/worktrees/<runId>-<n> as cwd and its meta names it (`worktreePath`, `spawnedWithWorktree`)
   *   record: the run ended and Claude Code wrote its run record (workflows/<runId>.json, measured shape, GROUND-TRUTH §1)
   *   queued: agents the run meant to start and never did (in the record as `state: "start"`, with no agent id)
   *   lost: the run left no file at all (as after a container restart, measured)
   *   resume: the run id of an earlier run to resume (measured, 2.1.335: the `resumeFromRunId` input; the run keeps
   *   that id under a new task id, and its files are the resumed run's)
   */
  workflow(o = {}) {
    const n = this.workflows.length + 1;
    const runId = o.resume ?? `wf_${this.id.slice(0, 8)}-${hex(n, 3)}`;
    const taskId = `w${hex(n, 4)}${this.id.slice(0, 4)}`;
    const name = o.name ?? 'workflow';
    const dir = `~/.claude/projects/${encodeCwd(this.cwd)}/${this.id}`;
    const toolUseId = `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`;
    this.tool('Workflow', o.resume ? { scriptPath: `${dir}/workflows/scripts/${name}-${runId}.js`, resumeFromRunId: o.resume } : { script: `// ${name}` }, {
      text: `Workflow launched in background. Task ID: ${taskId}`,
      structured: { status: 'async_launched', taskId, taskType: 'local_workflow', workflowName: name, runId, summary: name, transcriptDir: `${dir}/subagents/workflows/${runId}`, scriptPath: `${dir}/workflows/scripts/${name}-${runId}.js` },
    });
    const run = { runId, taskId, toolUseId, agents: [], journal: [{ type: 'launched' }], record: null, lost: o.lost === true, startTs: this.clock };
    const progress = [];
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
      const tools = sub.records.filter((r) => r.message?.content?.[0]?.type === 'tool_use');
      const last = sub.records.at(-1);
      const usage = sub.records.findLast((r) => r.message?.usage)?.message.usage;
      progress.push({ type: 'workflow_agent', index: i, label: a.label, phaseIndex: 0, phaseTitle: a.phase ?? 'Run', agentId, model: sub.model, state: a.done === false ? 'progress' : 'done',
        startedAt: sub.records[0]?.timestamp, queuedAt: sub.records[0]?.timestamp, attempt: 1, lastToolName: tools.at(-1)?.message.content[0].name ?? null, promptPreview: a.label,
        lastProgressAt: last?.timestamp, tokens: usage ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens : 0, toolCalls: tools.length,
        durationMs: Date.parse(last?.timestamp ?? sub.records[0].timestamp) - Date.parse(sub.records[0].timestamp), resultPreview: a.done === false ? null : '{"result":"ok"}' });
    }
    for (const [j, q] of (o.queued ?? []).entries()) progress.push({ type: 'workflow_agent', index: progress.length + j, label: q.label, phaseIndex: 0, phaseTitle: q.phase ?? 'Run', state: 'start', queuedAt: new Date(this.clock).toISOString(), attempt: 0, promptPreview: q.label, tokens: 0, toolCalls: 0 });
    if (o.record) {
      const phases = [...new Set(progress.map((p) => p.phaseTitle))];
      run.record = {
        runId, timestamp: new Date(this.clock).toISOString(), taskId, script: `// ${name}`, scriptPath: `${dir}/workflows/scripts/${name}-${runId}.js`, result: o.record === 'completed' ? { result: 'ok' } : null,
        agentCount: progress.length, logs: [], durationMs: Math.max(0, this.clock - run.startTs), error: o.record === 'killed' ? 'Error: Workflow aborted' : null, summary: o.summary ?? name, workflowName: name,
        status: o.record, startTime: run.startTs, phases: phases.map((title) => ({ title, detail: '' })), defaultModel: this.model,
        totalTokens: progress.reduce((n, p) => n + (p.tokens ?? 0), 0), totalToolCalls: progress.reduce((n, p) => n + (p.toolCalls ?? 0), 0),
        workflowProgress: [...phases.map((title, index) => ({ type: 'workflow_phase', index, title })), ...progress.map((p) => ({ ...p, phaseIndex: phases.indexOf(p.phaseTitle) }))],
      };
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
    const moved = (v) => (typeof v === 'number' ? v + delta : typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v) + delta).toISOString() : v);
    for (const w of this.workflows) {
      w.startTs += delta;
      if (!w.record) continue;
      for (const key of ['timestamp', 'startTime']) w.record[key] = moved(w.record[key]);
      for (const p of w.record.workflowProgress) for (const key of ['startedAt', 'queuedAt', 'lastProgressAt']) if (p[key] != null) p[key] = moved(p[key]);
    }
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
 * @param {{pid?:number}} [o] pid: the live sessions are the processes after it, and their registry files are named by them;
 *   trees that one tower reads together need pids of their own
 */
export function writeTree(root, sessions, { pid = 4100 } = {}) {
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
      if (w.lost) continue;                                   // lost in a restart: nothing on disk at all
      const run = path.join(dir, s.id, 'subagents', 'workflows', w.runId);
      fs.mkdirSync(run, { recursive: true });
      for (const a of w.agents) {
        fs.writeFileSync(path.join(run, `agent-${a.agentId}.jsonl`), a.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
        fs.writeFileSync(path.join(run, `agent-${a.agentId}.meta.json`), JSON.stringify(a.meta));
      }
      fs.writeFileSync(path.join(run, 'journal.jsonl'), w.journal.map((r) => JSON.stringify(r)).join('\n') + '\n');
      if (w.record) {
        fs.mkdirSync(path.join(dir, s.id, 'workflows'), { recursive: true });
        fs.writeFileSync(path.join(dir, s.id, 'workflows', `${w.runId}.json`), JSON.stringify(w.record, null, 2));
      }
    }
    // A background command's output, where the session says it goes — only inside the tree being written (see `tmp`).
    for (const sh of s.shells) {
      if (sh.output === null || !path.resolve(sh.outputPath).startsWith(path.resolve(root) + path.sep)) continue;
      fs.mkdirSync(path.dirname(sh.outputPath), { recursive: true });
      fs.writeFileSync(sh.outputPath, sh.output);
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
      s.registryFile = path.join(rdir, `${pid}.json`);
      fs.writeFileSync(s.registryFile, JSON.stringify({
        pid, sessionId: s.id, cwd: s.cwd, startedAt: Date.parse(s.records[0]?.timestamp ?? at), version: s.version,
        kind: 'interactive', entrypoint: s.entrypoint, name: s.name ?? undefined, updatedAt: at, statusUpdatedAt: at, ...s.registry,
      }));
    }
  }
  return root;
}

/**
 * What Claude Code gives a status line command on stdin for this session: the documented schema (docs/GROUND-TRUTH.md
 * §5) with made-up values. A key of `over` replaces that section, and one set to undefined drops it.
 * @param {FakeSession} s @param {{transcriptPath?:string, window?:number, usedPct?:number, usd?:number}&Record<string, unknown>} [over]
 */
export function statusLineInput(s, { transcriptPath = `/claude/projects/${encodeCwd(s.cwd)}/${s.id}.jsonl`, window = 200_000, usedPct = 8, usd = 0.01234, ...over } = {}) {
  const input = {
    cwd: s.cwd,
    session_id: s.id,
    session_name: s.name ?? 'checkout-fix',
    prompt_id: '550e8400-e29b-41d4-a716-446655440000',
    transcript_path: transcriptPath,
    model: { id: 'test-model', display_name: 'Test Model' },
    workspace: { current_dir: s.cwd, project_dir: s.cwd, added_dirs: [], git_worktree: 'feature-xyz', repo: { host: 'github.com', owner: 'acme', name: 'shop-api' } },
    version: s.version,
    output_style: { name: 'default' },
    cost: { total_cost_usd: usd, total_duration_ms: 45_000, total_api_duration_ms: 2300, total_lines_added: 156, total_lines_removed: 23 },
    context_window: {
      total_input_tokens: 15_500, total_output_tokens: 1200, context_window_size: window, used_percentage: usedPct, remaining_percentage: 100 - usedPct,
      current_usage: { input_tokens: 8500, output_tokens: 1200, cache_creation_input_tokens: 5000, cache_read_input_tokens: 2000 },
    },
    exceeds_200k_tokens: false,
    prompt_cache: { warm: true, caching_observed: true, ttl: '1h', expires_at: 1738429200, requests: 14, misses: 2, hit_ratio: 0.91 },
    fast_mode: false,
    effort: { level: 'high' },
    thinking: { enabled: true },
    rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1738425600 }, seven_day: { used_percentage: 41.2, resets_at: 1738857600 } },
    vim: { mode: 'NORMAL' },
    agent: { name: 'security-reviewer' },
    pr: { number: 1234, url: 'https://github.com/acme/shop-api/pull/1234', review_state: 'pending' },
    worktree: { name: 'my-feature', path: '/work/.claude/worktrees/my-feature', branch: 'worktree-my-feature', original_cwd: s.cwd, original_branch: 'main' },
    ...over,
  };
  for (const [k, v] of Object.entries(over)) if (v === undefined) delete input[k];
  return input;
}
