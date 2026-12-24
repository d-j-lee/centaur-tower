// What runs in a session's background, what ended, and what nobody can tell any more (D37): workflow runs with
// their phases and agents, background shells, monitors. Each status carries its basis: `record` (the run record says
// so), `notice` (a task notice or the session's own TaskStop) and `restart` (a container restart's reminder or notice
// that names the task) are observed; `journal` (the run's journal or its agents' transcripts moved lately) and `inferred` are not. Work a
// container restart names by its task id is `lost`: over, with no result to come (GROUND-TRUTH §2). Work with neither a
// record nor a notice runs only while the process that launched it lives; otherwise it is `unknown`, never "running".
// Pure: the store reads the files (src/store/jobs.js), the index passes them in with the liveness of the process
// and the caller's clock.

/** A run, a shell or a monitor that wrote nothing for this long has gone quiet (as a subagent does, src/store/index.js). */
const JOB_LIVE_MS = 120_000;

const RUN_END = { completed: 'completed', failed: 'failed', killed: 'killed', stopped: 'killed' };
const SHELL_END = { completed: 'completed', failed: 'failed', killed: 'stopped', stopped: 'stopped' };
/** Run-record agent states (measured: start = queued, never started; progress; done). */
const RECORD_STATE = { start: 'queued', done: 'done', failed: 'failed' };
const SUB_STATE = { completed: 'done', running: 'running', quiet: 'quiet', failed: 'failed' };
const ENDED_AGENT = { completed: 'done', failed: 'failed', killed: 'killed' };
const OBSERVED = new Set(['record', 'notice', 'restart']);

/** Is a basis an observation (P4), or a reading? */
export const observedBasis = (basis) => OBSERVED.has(basis);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null);

/**
 * Did a container restart name this task as lost (the session's `restartLost`, src/core/session.js onRestart)? Then it
 * is over and no result will come for it: observed, as the restart's reminder and notice name it (GROUND-TRUTH §2).
 */
const namedLost = (session, taskId) => typeof taskId === 'string' && taskId !== '' && typeof session?.restartLost?.has === 'function' && session.restartLost.has(taskId);
/**
 * When a lost task was lost: the time of the restart that first named it, as the session model keeps it per task (a Map
 * of id → time, or → {t}; src/core/session.js onRestart). A model without that time (a set of ids) leaves the latest
 * restart's time to stand for it: every task a restart named was launched before the latest restart.
 */
function lostAt(session, taskId) {
  const named = session?.restartLost;
  if (named instanceof Map) {
    const at = named.get(taskId);
    if (finite(at)) return at;
    if (finite(at?.t)) return at.t;
  }
  return finite(session?.restart?.t) ? session.restart.t : null;
}

/**
 * Is work that never reported back still running? Only while the process that launched it lives (D37): the
 * session's process is alive, the work was launched after the session's last container restart (by its line in
 * the transcript, else by its time), and not before the live process started — work an earlier process of the
 * session launched went with that process (status.js backgroundOpen, the same reading for agents).
 */
export function lives({ line = null, startTs = null } = {}, { alive = false, liveSince = null, restart = null } = {}) {
  if (alive !== true) return false;
  if (restart) {
    if (finite(line) && finite(restart.l)) { if (line < restart.l) return false; }
    else if (finite(startTs) && finite(restart.t) && startTs <= restart.t) return false;
  }
  return !(finite(startTs) && finite(liveSince) && liveSince > 0 && startTs < liveSince);
}

const emptyAgent = () => ({ agentId: null, label: '', phase: null, state: null, model: null, startTs: null, endTs: null, tools: 0, tokens: 0, lastTool: null, said: null, result: null });
const fill = (to, from) => {
  for (const key of ['label', 'phase', 'model', 'startTs', 'endTs', 'lastTool', 'said', 'result']) if ((to[key] === null || to[key] === '') && from[key] !== null && from[key] !== undefined && from[key] !== '') to[key] = from[key];
  for (const key of ['tools', 'tokens']) if (!to[key] && finite(from[key]) && from[key] > 0) to[key] = from[key];
};

/**
 * The agents of one run: from its record (when it ended), its journal (while it runs) and the agents' own
 * transcripts, in that order of authority for the state; the transcripts say most about tools, context and the
 * last tool. Agents the record lists as queued (`start`) never started.
 */
function agentsOf(record, journal, subs, runStatus) {
  const list = [];
  const byId = new Map();
  const at = (id) => {
    let a = id ? byId.get(id) : null;
    if (!a) { a = emptyAgent(); a.agentId = id ?? null; list.push(a); if (id) byId.set(id, a); }
    return a;
  };
  for (const r of record?.agents ?? []) {
    const a = at(r.agentId);
    fill(a, r);
    a.state = own(RECORD_STATE, r.state) ?? (r.state === 'progress' ? (runStatus === 'killed' ? 'killed' : runStatus === 'failed' ? 'failed' : 'running') : a.state);
  }
  for (const j of journal?.agents ?? []) {
    const a = at(j.agentId);
    fill(a, j);
    a.state ??= j.state;
  }
  for (const s of subs) {
    const a = at(s.agentId);
    fill(a, s);
    // A live transcript says more than a journal: started and gone quiet, or finished before the journal says so.
    const seen = own(SUB_STATE, s.status);
    if (seen && (a.state === null || (a.state === 'running' && seen !== 'running'))) a.state = seen;
    if (s.lastTool) a.lastTool = s.lastTool;
    if (finite(s.tokens) && s.tokens > 0) a.tokens = s.tokens;
  }
  const ended = own(ENDED_AGENT, runStatus);
  for (const a of list) {
    a.state ??= 'running';
    if (a.state === 'running' || a.state === 'quiet') {
      if (ended) a.state = ended;
      else if (runStatus !== 'running') a.state = 'quiet';
    }
  }
  return list;
}

/** Phases in the order the run declared them (its record), then as its agents started (its journal), then any other. */
function phasesOf(record, journal, agents) {
  const titles = [];
  const add = (title) => { if (typeof title === 'string' && title && !titles.includes(title)) titles.push(title); };
  for (const p of record?.phases ?? []) add(p.title);
  for (const a of journal?.agents ?? []) add(a.phase);
  for (const a of agents) add(a.phase);
  const phases = titles.map((title) => ({ title, agents: agents.filter((a) => a.phase === title) }));
  const loose = agents.filter((a) => !a.phase);
  if (loose.length) phases.push({ title: null, agents: loose });
  return phases;
}

const total = (agents, key) => agents.reduce((n, a) => n + (finite(a[key]) ? a[key] : 0), 0);
const earliest = (values) => values.filter(finite).reduce((m, v) => (m === null || v < m ? v : m), null);

function runOf({ b, runId, disk, subs, now, live, session }) {
  const record = disk?.record ?? null;
  const journal = disk?.journal ?? null;
  const startTs = b?.startTs ?? record?.startTs ?? earliest(subs.map((a) => a.startTs));
  const moving = (finite(disk?.journalMtime) && disk.journalMtime <= now && now - disk.journalMtime < JOB_LIVE_MS) || subs.some((a) => a.status === 'running');
  // Launched before the last container restart: what moves on disk now is not its (a resumed launch's, by the same run id).
  const beforeRestart = !!b && !!live.restart && finite(b.line) && finite(live.restart.l) && b.line < live.restart.l;
  let status;
  let basis;
  const recorded = own(RUN_END, record?.status);
  if (recorded) { status = recorded; basis = 'record'; }
  else if (b && b.endTs !== null) { status = own(RUN_END, b.status) ?? 'unknown'; basis = 'notice'; }
  else if (b && namedLost(session, b.taskId)) { status = 'lost'; basis = 'restart'; }
  else if (beforeRestart) { status = 'unknown'; basis = 'inferred'; }
  else if (moving) { status = 'running'; basis = 'journal'; }
  else { status = lives({ line: b?.line ?? null, startTs }, live) ? 'running' : 'unknown'; basis = 'inferred'; }
  const agents = agentsOf(record, journal, subs, status === 'lost' ? 'killed' : status);
  const recordEnd = record && finite(record.startTs) && finite(record.ms) ? record.startTs + record.ms : null;
  const endTs = status === 'lost' ? lostAt(session, b.taskId) : status === 'running' || status === 'unknown' ? null : (b?.endTs ?? recordEnd);
  return {
    runId: runId ?? null, taskId: b?.taskId ?? null, label: b?.label || record?.name || runId || b?.taskId || '', status, basis,
    startTs: startTs ?? null, endTs: endTs ?? null, line: b?.line ?? null,
    lostInRestart: status === 'unknown' && beforeRestart,
    // Whether this launch holds the run's record: its totals are then the whole run's, every launch's agents (filesOf()).
    recorded: record !== null,
    totals: { tokens: record?.totals?.tokens ?? total(agents, 'tokens'), tools: record?.totals?.tools ?? total(agents, 'tools'), agents: record?.totals?.agents ?? agents.length },
    phases: phasesOf(record, journal, agents),
    summary: record?.summary ?? null, error: record?.error ?? null,
  };
}

/**
 * One background command (the session model's `shells`): how it stands, and what says so.
 * @param {object} sh @param {{alive?:boolean, liveSince?:number|null, restart?:object|null}} live see lives() @param {object} session
 */
export function shellOf(sh, live, session) {
  const ended = sh.endTs !== null && sh.status !== null;
  const lost = !ended && namedLost(session, sh.taskId);
  const status = ended ? own(SHELL_END, sh.status) ?? 'unknown' : lost ? 'lost' : lives(sh, live) ? 'running' : 'unknown';
  return {
    taskId: sh.taskId, line: sh.line, cmd: sh.cmd, desc: sh.desc, status, basis: ended ? 'notice' : lost ? 'restart' : 'inferred', by: sh.by ?? null,
    exit: sh.exit, startTs: sh.startTs, endTs: lost ? lostAt(session, sh.taskId) : sh.endTs, outputPath: sh.outputPath,
  };
}

function monitorOf(m, now, live, session) {
  const expiresAt = !m.persistent && finite(m.timeoutMs) && m.timeoutMs > 0 && finite(m.startTs) ? m.startTs + m.timeoutMs : null;
  let status;
  let basis = 'inferred';
  let endTs = m.endTs;
  if (m.endTs !== null && m.status !== null) { status = own(SHELL_END, m.status) ?? 'unknown'; basis = 'notice'; }
  else if (namedLost(session, m.taskId)) { status = 'lost'; basis = 'restart'; endTs = lostAt(session, m.taskId); }
  else if (expiresAt !== null && now >= expiresAt) { status = 'completed'; endTs = expiresAt; }      // Claude Code ends it then (documented in its result)
  else status = lives(m, live) ? 'running' : 'unknown';
  return { taskId: m.taskId, line: m.line, desc: m.desc, status, basis, by: m.by ?? null, events: m.events, lastEvent: m.lastEvent, lastEventTs: m.lastEventTs, startTs: m.startTs, endTs, expiresAt };
}

/**
 * What on disk belongs to one launch of a run. A run resumed (Workflow's `resumeFromRunId`, measured 2.1.335) keeps
 * its id under a new task id, so one id can name several launches, and its files are one: the journal and the agents'
 * transcripts are the latest launch's, and the record is the launch's whose task id it names — the latest launch's
 * when it names none of them.
 */
function filesOf(b, launches, disk, subs) {
  const latest = launches.at(-1) === b;
  const named = disk?.record?.taskId ?? null;
  const owner = named && launches.some((x) => x.taskId === named) ? named : null;
  const record = (owner ? owner === b.taskId : latest) ? disk?.record ?? null : null;
  if (latest) return { disk: disk && record !== disk.record ? { ...disk, record } : disk, subs };
  return { disk: record ? { runId: disk.runId, record, journal: null, journalMtime: null } : null, subs: [] };
}

/**
 * Is this subagent at work — does it keep its session working? One in the foreground while it runs. One sent to the
 * background while its transcript moves, or, gone quiet or with no transcript here, while it is still open (`open`, the
 * store's backgroundOpen) and was not launched before a restart that took it (`lost`, GROUND-TRUTH §2): a quiet one
 * has not thereby finished. The store's state (working, background) and every count (agentCounts) ask this one question,
 * so whatever makes a session work in the background is a subagent the lines count running.
 * @param {{status?:string, background?:boolean, hasTranscript?:boolean, startTs?:number|null}|null} a a subagent row
 * @param {{open?:(startTs:number|null|undefined)=>boolean, lost?:(a:object)=>boolean}} [o] without `open`, nothing
 *   says a background subagent that is not moving is still open
 */
export function agentAtWork(a, { open = () => false, lost = () => false } = {}) {
  if (!a || typeof a !== 'object') return false;
  if (a.background !== true) return a.status === 'running';
  if (a.status === 'running' && a.hasTranscript === true) return true;
  return (a.status === 'running' || a.status === 'quiet') && open(a.startTs) === true && !lost(a);
}

/**
 * A session's subagents as every line counts them: the ones running, and the ones that failed since the human last
 * spoke — an older failure is history, not news. The index's row and the live view (src/core/feed.js liveOf) count with
 * this, so glance and the live line give one number. A workflow run is a job (jobCounts), never a subagent. Running is
 * at work (agentAtWork) as the store found it (a row's `atWork`); a row the store did not mark counts while it runs.
 * @param {{status?:string, endTs?:number|null, atWork?:boolean}[]} rows the session's subagents (src/store/index.js agentRows)
 * @param {{since?:number|null}} [o] since: when the human last spoke
 * @returns {{total:number, running:number, failed:number}}
 */
export function agentCounts(rows, { since = null } = {}) {
  const list = Array.isArray(rows) ? rows.filter((a) => a && typeof a === 'object') : [];
  return {
    total: list.length,
    running: list.filter((a) => (typeof a.atWork === 'boolean' ? a.atWork : a.status === 'running')).length,
    failed: list.filter((a) => a.status === 'failed' && (a.endTs ?? 0) >= (since ?? 0)).length,
  };
}

/**
 * @returns {{running:number, failed:number, unknown:number}} over runs, shells and monitors. Work a restart named (`lost`)
 *   is over, as completed work is: it is in none of them.
 */
export function jobCounts(jobs) {
  const counts = { running: 0, failed: 0, unknown: 0 };
  for (const list of [jobs?.runs, jobs?.shells, jobs?.monitors]) {
    for (const j of Array.isArray(list) ? list : []) if (Object.hasOwn(counts, j.status)) counts[j.status] += 1;
  }
  return counts;
}

/**
 * The background work of one session.
 * @param {{session:object, runs?:object[], agents?:object[], now:number, alive?:boolean, liveSince?:number|null}} o
 *   session: the session model (background, shells, monitors, restart — src/core/session.js)
 *   runs: its workflow runs as the store read them from disk: {runId, record, journal, journalMtime} (runId as the
 *     session's records show it; record and journal null when there is none)
 *   agents: its workflow subagents as their transcripts read: {agentId, workflow (the run id), label, phase,
 *     status ('running'|'quiet'|'completed'|…), model, startTs, endTs, tools, tokens (context now), lastTool, said}
 *   alive: the registry shows a live process for the session · liveSince: when the oldest live one started
 * @returns {{runs:object[], shells:object[], monitors:object[], counts:{running:number, failed:number, unknown:number}, restartAt:number|null}}
 */
export function jobsOf({ session, runs = [], agents = [], now, alive = false, liveSince = null }) {
  if (!finite(now)) throw new TypeError('jobsOf needs now: the time is the caller\'s to give');
  const live = { alive, liveSince, restart: session?.restart ?? null };
  const disk = new Map((Array.isArray(runs) ? runs : []).filter((r) => r && r.runId).map((r) => [r.runId, r]));
  const subs = new Map();
  for (const a of Array.isArray(agents) ? agents : []) {
    if (!a?.workflow) continue;
    if (!subs.has(a.workflow)) subs.set(a.workflow, []);
    subs.get(a.workflow).push(a);
  }
  const out = [];
  const listed = new Set();
  const background = session?.background ?? [];
  const launches = new Map();
  for (const b of background) if (b.runId) launches.set(b.runId, [...(launches.get(b.runId) ?? []), b]);
  for (const b of background) {
    const runId = b.runId ?? null;
    if (runId) listed.add(runId);
    const mine = runId ? filesOf(b, launches.get(runId), disk.get(runId) ?? null, subs.get(runId) ?? []) : { disk: null, subs: [] };
    out.push(runOf({ b, runId, disk: mine.disk, subs: mine.subs, now, live, session }));
  }
  // Runs with files but no launch in this transcript (launched in a copy of it the session no longer writes, or by a subagent).
  for (const runId of new Set([...disk.keys(), ...subs.keys()])) {
    if (!listed.has(runId)) out.push(runOf({ b: null, runId, disk: disk.get(runId) ?? null, subs: subs.get(runId) ?? [], now, live, session }));
  }
  const jobs = {
    runs: out,
    shells: (session?.shells ?? []).map((sh) => shellOf(sh, live, session)),
    monitors: (session?.monitors ?? []).map((m) => monitorOf(m, now, live, session)),
  };
  jobs.counts = jobCounts(jobs);
  jobs.restartAt = session?.restart?.t ?? null;
  return jobs;
}
