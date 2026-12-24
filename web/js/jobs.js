// Work running beside a session: subagents, workflow runs, background shells and monitors. The deck's Jobs tab and
// the fleet's jobs view (`#/jobs`, key J). The lite detail carries the counts and the heads of the runs; the rows of
// subagents and the background work come from their own route (`/api/sessions/<id>/agents`), and the jobs as
// src/core/jobs.js reads them — each run with its phases and agents, each shell with its exit code, each monitor with its
// events, every status with its basis — from theirs (`/api/sessions/<id>/jobs`), both read when the tab is opened. A
// shell's output is read when the human asks for it, and again while it is shown when its size moves. The fleet view
// reads `/api/jobs?since=`: running and unknown work always, ended work of the period chosen. Without those (a
// snapshot, a refusal) each view says so and shows what it has.
import { html, cx, store, useEffect, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, clock, count, dur, explain, legible, legibleText, marked, since } from './format.js';
import { api, isSnapshot } from './api.js';
import { sessionHash } from './route.js';
import { jobBasisWord } from './words.js';
import { SessionName } from './rack.js';

/** A status's colour: what runs, what failed, what nobody can vouch for, and what a restart took (`lost`, over with no result). */
const STATE_CLASS = { running: 'ev-verified', failed: 'ev-failing', unknown: 'is-unknown', lost: 'is-lost' };
const stateClass = (status) => (typeof status === 'string' && Object.hasOwn(STATE_CLASS, status) ? STATE_CLASS[status] : '');
const list = (v) => (Array.isArray(v) ? v : []);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** A run's agents, tokens and tool calls, in words. */
const totals = (job) => t('job.totals', { agents: count(job.totals.agents), tokens: count(job.totals.tokens ?? 0), tools: count(job.totals.tools ?? 0) });

/**
 * A status's basis as every surface words it (words.js jobBasisWord: the cockpit's g window says the same), with the
 * reason behind it for a tooltip. A `notice` is what the session's transcript says — a task notice, or the session's own
 * TaskStop — so its tooltip names both. Null for no basis.
 * @param {string|null} basis @returns {{word:string, tip:string}|null}
 */
export function basisOf(basis) {
  if (!basis) return null;
  return { word: jobBasisWord(basis), tip: basis === 'notice' ? t('basis.transcript.tip') : tOr(`jb.basis.${basis}.tip`, '') };
}

function Basis({ basis }) {
  const said = basisOf(basis);
  return said && html`<span class=${cx('job-basis', `is-${basis}`)} title=${said.tip}>${said.word}</span>`;
}

/** When a job started and ended, or how long it has run. */
function Times({ job, now }) {
  if (finite(job.endTs)) {
    return html`<span class="job-time" title=${clock(job.endTs, true)}>${t('jb.ended', { t: since(job.endTs, now) })}${finite(job.startTs) && job.endTs >= job.startTs ? ` · ${t('jb.took', { d: dur(job.endTs - job.startTs) })}` : ''}</span>`;
  }
  return finite(job.startTs) ? html`<span class="job-time" title=${clock(job.startTs, true)}>${t('jb.started', { t: since(job.startTs, now) })}</span>` : null;
}

/**
 * Why a job's status is what it is, when the status alone does not say: a restart's notice named it (lost), launched
 * before a restart that named nothing, not known, stopped by the session.
 */
function Why({ job }) {
  if (job.status === 'lost') return html`<span class="job-why">${t('job.lost')}</span>`;
  if (job.status === 'unknown') return html`<span class="job-why">${t(job.lostInRestart ? 'job.unknown.restart' : 'job.unknown')}</span>`;
  if (job.by === 'stop') return html`<span class="job-why">${t('job.stopped.by')}</span>`;
  return null;
}

/**
 * The rows of one launch of a workflow run: its phases in order, each with its agents. An agent with a transcript is the
 * row the agents route gives (a link to it, listed once); one without (queued, or not written yet) is a plain row from
 * the run. `agents`: this launch's own (ownersOf()); `elsewhere`: the ids of the run's agents another launch lists.
 * @returns {{rows:object[], agents:number}} the rows, and how many of them are agents (what the launch's head counts)
 */
function runRows({ run, agents, elsewhere, row }) {
  const mine = agents;
  const placed = new Set();
  const out = [];
  let n = 0;
  // A run whose agents name no phase has one phase without a title: no phase rows then, only its agents.
  const titled = list(run.phases).some((p) => p.title);
  for (const [k, p] of list(run.phases).entries()) {
    const here = list(p.agents).filter((a) => !(a.agentId && elsewhere.has(a.agentId)));
    if (!here.length && list(p.agents).length) continue;
    const ids = new Set(here.map((a) => a.agentId).filter(Boolean));
    const known = mine.filter((a) => ids.has(a.agentId));
    if (titled) out.push(html`<tr class="run-phase" key=${`p${k}`}><td colspan="5"><span class="run-phase-title" translate=${false}>${p.title ? marked(p.title) : t('job.phase.none')}</span>
      <span class="muted">${t('jb.phase.agents', { n: here.length })}</span></td></tr>`);
    for (const a of known) { placed.add(a); out.push(row(a)); n += 1; }
    for (const a of here) {
      if (a.agentId && known.some((x) => x.agentId === a.agentId)) continue;
      n += 1;
      out.push(html`<tr class="run-agent is-plain" key=${`q${k}:${a.label}`}><td></td><td translate=${false}>${marked(a.label || a.agentId || '')}</td>
        <td class=${stateClass(a.state)}>${tOr(`job.agent.${a.state}`, a.state ?? '')}</td><td class="num">${a.tools || ''}</td><td class="muted" translate=${false}>${marked(a.said || '')}</td></tr>`);
    }
  }
  // An agent of this run the run's phases do not name is still listed, after them.
  for (const a of mine) if (!placed.has(a)) { out.push(row(a)); n += 1; }
  if (run.summary || run.error) {
    out.push(html`<tr class="run-foot" key="foot"><td colspan="5">${run.summary && html`<span><b>${t('jb.summary')}</b> <span translate=${false}>${marked(run.summary)}</span></span>`}
      ${run.error && html` <span class="ev-failing"><b>${t('jb.error')}</b> <span class="mono" translate=${false}>${marked(run.error)}</span></span>`}</td></tr>`);
  }
  return { rows: out, agents: n };
}

/**
 * Which launch of a run each of its agents belongs to, when a run was launched more than once under one id (resumed):
 * the latest launch that started before the agent did; for an agent with no start, the launch whose phases name it;
 * else the latest. (A resumed run's files are one, so every launch's phases can name every agent: the time decides.)
 * @param {{key:string, startTs:number|null, job:object|null}[]} given one run's launches
 * @returns {Map<object, string>} agent → the key of its launch
 */
function ownersOf(given, agents) {
  const launches = [...given].sort((x, y) => (finite(x.startTs) ? x.startTs : Infinity) - (finite(y.startTs) ? y.startTs : Infinity));
  const owner = new Map();
  const last = launches.at(-1);
  for (const a of agents) {
    const started = finite(a.startTs) ? launches.filter((l) => finite(l.startTs) && l.startTs <= a.startTs).at(-1) : null;
    const named = started ? null : launches.find((l) => list(l.job?.phases).some((p) => list(p.agents).some((x) => x.agentId && x.agentId === a.agentId)));
    owner.set(a, (started ?? named ?? last).key);
  }
  return owner;
}

/**
 * Subagents, and the background work that is not one. A workflow run is listed with its state and has its subagents
 * under it: no tool call of the session names those, so without the run they would be a list of strangers. Background
 * work is labelled by its name or, without one, by the label of the call that started it, which may be a command: it
 * is shown as it runs (legible()). With the session's jobs (`jobs`), each run says the basis of its state, its phases
 * in order with their agents, and how it ended.
 */
export function Agents({ id, agents, background, now, jobs }) {
  const own = agents.filter((a) => !a.workflow);
  // Background work that is one of the subagents above is already listed there, as that subagent.
  const runs = background.filter((b) => b.runId || !own.some((a) => a.toolUseId && a.toolUseId === b.toolUseId));
  // Subagents of a run the session's own record does not announce are still shown as a run, under its id.
  const unannounced = [...new Set(agents.map((a) => a.workflow).filter((w) => w && !runs.some((b) => b.runId === w)))].map((runId) => ({ runId, label: runId, status: null, startTs: null }));
  const jobOf = (b) => list(jobs?.runs).find((r) => (b.taskId && r.taskId === b.taskId) || (!b.taskId && b.runId && r.runId === b.runId)) ?? null;
  const heads = [...runs, ...unannounced];
  // A run the jobs reading knows and the agents route does not (found on disk only) is listed too, under its own head.
  const matched = new Set(heads.map(jobOf).filter(Boolean));
  for (const r of list(jobs?.runs)) if (!matched.has(r) && (r.runId || r.taskId)) heads.push({ runId: r.runId, taskId: r.taskId, label: r.label || r.runId || r.taskId, status: r.status, startTs: r.startTs, job: r });
  if (!agents.length && !heads.length) return jobs && (list(jobs.shells).length || list(jobs.monitors).length) ? null : html`<p class="muted">${t('agents.empty')}</p>`;
  const row = (a) => html`<tr key=${a.toolUseId || a.agentId} class=${cx(a.status === 'failed' && 'is-error')}>
    <td translate=${false}>${marked(a.type)}${a.background ? ' ↻' : ''}</td>
    <td translate=${false}>${a.hasTranscript ? html`<a href=${sessionHash(id, a.agentId)}>${marked(a.description || a.agentId)}</a>` : marked(a.description)}</td>
    <td class=${stateClass(a.status)}>${tOr(`agent.${a.status}`, a.status)}</td>
    <td class="num">${a.tools}${a.errors ? html` <span class="minus">!${a.errors}</span>` : ''}${a.denied ? html` <span class="muted">${t('turn.notRun', { n: a.denied })}</span>` : ''}</td><td class="muted" translate=${false}>${marked(a.said || '')}</td></tr>`;
  // A run launched more than once under one id: each launch is its own head, with its own agents.
  const keyOf = (b) => `${b.runId || ''}\u0000${b.taskId || ''}`;
  const owner = new Map();
  for (const runId of new Set(heads.map((b) => b.runId).filter(Boolean))) {
    const launches = heads.filter((b) => b.runId === runId).map((b) => { const job = b.job ?? jobOf(b); return { key: keyOf(b), startTs: job?.startTs ?? b.startTs ?? null, job }; });
    for (const [a, k] of ownersOf(launches, agents.filter((a) => a.workflow === runId))) owner.set(a, k);
  }
  const ownAgents = (b) => agents.filter((a) => b.runId && a.workflow === b.runId && owner.get(a) === keyOf(b));
  const elsewhere = (b) => new Set(agents.filter((a) => b.runId && a.workflow === b.runId && a.agentId && owner.get(a) !== keyOf(b)).map((a) => a.agentId));
  return html`<table class="table jobs-agents"><thead><tr><th>${t('agents.type')}</th><th>${t('agents.what')}</th><th>${t('agents.status')}</th><th class="num">${t('agents.tools')}</th><th>${t('agents.said')}</th></tr></thead>
    ${own.length > 0 && html`<tbody>${own.map(row)}</tbody>`}
    ${heads.map((b) => {
      const job = b.job ?? jobOf(b);
      const status = job?.status ?? b.status;
      const drawn = job && b.runId ? runRows({ run: job, agents: ownAgents(b), elsewhere: elsewhere(b), row }) : { rows: ownAgents(b).map(row), agents: ownAgents(b).length };
      // A run launched more than once: each head counts the agents it lists; the run's record, which one launch holds and
      // which counts every launch's agents, is shown once, as the whole record's.
      const split = !!b.runId && heads.filter((x) => x.runId === b.runId).length > 1;
      const whole = split && job?.recorded && job.totals?.agents > 0;
      return html`<tbody key=${keyOf(b)} data-run=${b.runId || b.taskId} data-task=${b.taskId || undefined}>
      <tr class="run-head"><th colspan="5" scope="rowgroup">
        <span>${b.runId ? t('run.workflow') : t('run.other')}</span> <b translate=${false}>${legible(b.label)}</b>
        ${status && html` <span class=${cx('run-state', stateClass(status))}>${tOr(`agent.${status}`, status)}</span>`}
        ${job && html` <${Basis} basis=${job.basis} />`}
        ${job ? html` <${Times} job=${job} now=${now} />` : b.startTs && html` <span>${t('run.since', { t: since(b.startTs, now) })}</span>`}
        ${split ? html` <span class="muted run-own">${t('jb.launch.agents', { n: count(drawn.agents) })}</span>` : job?.totals?.agents > 0 && html` <span class="muted">${totals(job)}</span>`}
        ${whole && html` <span class="muted run-whole">${t('jb.totals.record', { agents: count(job.totals.agents), tokens: count(job.totals.tokens ?? 0), tools: count(job.totals.tools ?? 0) })}</span>`}
        ${job && html` <${Why} job=${job} />`}
      </th></tr>
      ${drawn.rows}
    </tbody>`;
    })}
  </table>`;
}

/** Output text as the tower sends it (colours dropped, other controls written ⟨U+…⟩): each such mark drawn as a mark. */
function outputText(text) {
  return String(text ?? '').split(/(⟨U\+[0-9A-F]{4,6}⟩)/).map((piece, i) => (i % 2 ? html`<span class="ctl">${piece}</span>` : marked(piece)));
}

/**
 * The last 64 KiB of one shell's output, read when asked for, and again while it is open each time the jobs say the
 * output's size moved (`size`: its bytes as the tower last asked the disk).
 */
function Output({ id, taskId, size }) {
  const [got, setGot] = useState(null);
  useEffect(() => {
    let live = true;
    api.output(id, taskId).then((x) => { if (live) setGot({ ok: x }); }, (e) => { if (live) setGot({ error: e }); });
    return () => { live = false; };
  }, [id, taskId, size]);
  if (!got) return html`<p class="muted">${t('pg.loading')}</p>`;
  if (got.error) return html`<p class="form-error" role="alert">${got.error.why ? tOr(`ws.why.${got.error.why}`, explain(got.error)) : explain(got.error)}</p>`;
  const o = got.ok;
  return html`<div class="job-output-box">
    <p class="muted job-output-note">${t('jb.output.note')}${o.truncated ? ` · ${t('jb.output.cut', { n: 64 })}` : ''}</p>
    ${o.text ? html`<pre class="job-output" translate=${false}>${outputText(o.text)}</pre>` : html`<p class="muted">${t('jb.output.empty')}</p>`}
  </div>`;
}

/** The session's background shells: each its command, status with its basis, exit code, and its output on demand. */
function Shells({ id, shells, now }) {
  const [open, setOpen] = useState(() => new Set());
  if (!shells.length) return null;
  const flip = (taskId) => setOpen((o) => { const next = new Set(o); if (next.has(taskId)) next.delete(taskId); else next.add(taskId); return next; });
  return html`<table class="table jobs-table jobs-shells"><caption>${t('job.kind.shell')}</caption>
    <thead><tr><th>${t('jb.col.what')}</th><th>${t('jb.col.status')}</th><th>${t('jb.col.basis')}</th><th>${t('jb.col.result')}</th><th>${t('jb.col.time')}</th><th></th></tr></thead>
    ${shells.map((s) => html`<tbody key=${s.taskId} data-shell=${s.taskId} class=${cx(s.status === 'failed' && 'is-error')}>
      <tr class="job-head">
        <td>${s.desc && html`<b translate=${false}>${marked(s.desc)}</b>`}<div class="mono job-cmd" translate=${false}>${legible(s.cmd)}</div></td>
        <td class=${cx('job-state', stateClass(s.status))}>${tOr(`job.status.${s.status}`, s.status)} <${Why} job=${s} /></td>
        <td><${Basis} basis=${s.basis} /></td>
        <td class="job-exit">${finite(s.exit) ? t('job.exit', { n: s.exit }) : ''}</td>
        <td><${Times} job=${s} now=${now} /></td>
        <td>${!isSnapshot && s.outputPath && html`<button type="button" class="linkish" aria-expanded=${open.has(s.taskId)} onClick=${() => flip(s.taskId)}>${t(open.has(s.taskId) ? 'jb.output.hide' : 'jb.output.show')}</button>`}</td>
      </tr>
      ${open.has(s.taskId) && html`<tr class="job-output-row"><td colspan="6"><${Output} id=${id} taskId=${s.taskId} size=${s.outputBytes ?? null} /></td></tr>`}
    </tbody>`)}
  </table>`;
}

/** The session's monitors: what each watches, its status with its basis, how many events and the last. */
function Monitors({ monitors, now }) {
  if (!monitors.length) return null;
  return html`<table class="table jobs-table jobs-monitors"><caption>${t('job.kind.monitor')}</caption>
    <thead><tr><th>${t('jb.col.what')}</th><th>${t('jb.col.status')}</th><th>${t('jb.col.basis')}</th><th>${t('jb.col.result')}</th><th>${t('jb.col.time')}</th></tr></thead>
    ${monitors.map((m) => html`<tbody key=${m.taskId} data-monitor=${m.taskId}>
      <tr class="job-head">
        <td><b translate=${false}>${marked(m.desc || m.taskId)}</b></td>
        <td class=${cx('job-state', stateClass(m.status))}>${tOr(`job.status.${m.status}`, m.status)} <${Why} job=${m} /></td>
        <td><${Basis} basis=${m.basis} /></td>
        <td>${t('job.events', { n: m.events ?? 0 })}${m.lastEvent && html` · <span translate=${false}>${t('jb.events.last', { e: legibleText(m.lastEvent) })}</span>`}</td>
        <td><${Times} job=${m} now=${now} />${m.status === 'running' && finite(m.expiresAt) ? html` · <span>${t('job.expires', { t: clock(m.expiresAt) })}</span>` : ''}</td>
      </tr>
    </tbody>`)}
  </table>`;
}

/**
 * The session's jobs. The subagent rows and the background work come from their own route, never with the whole
 * detail, and the jobs (phases, shells, monitors, bases) from theirs: both are read when the tab opens and again when
 * the lite detail says the jobs moved — the subagents, the counts, a run's status, an open shell's status, exit code or
 * output size, an open monitor's event count or the time of its last event. A shell's output that is open is read again
 * when its size moves. When the jobs route cannot be read, the tab shows what
 * the agents route gave and says why the rest is missing.
 * @param {{d:object, now:number}} props d: the lite detail
 */
export function JobsTab({ d, now }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [jobs, setJobs] = useState(null);
  const [jobsError, setJobsError] = useState('');
  const moved = JSON.stringify([d.agents, d.jobs?.counts ?? null, list(d.jobs?.runs).map((r) => r?.status),
    list(d.jobs?.shells).map((x) => [x?.taskId, x?.status, x?.exit, x?.outputBytes ?? null]), list(d.jobs?.monitors).map((x) => [x?.taskId, x?.status, x?.events, x?.lastEventTs])]);
  useEffect(() => {
    let live = true;
    api.agents(d.id).then((x) => { if (live) { setRows(x); setError(''); } }, (e) => { if (live) setError(explain(e)); });
    api.jobs(d.id).then((x) => { if (live) { setJobs(x && typeof x === 'object' ? x : null); setJobsError(''); } }, (e) => { if (live) setJobsError(explain(e)); });
    return () => { live = false; };
  }, [d.id, moved]);
  if (error && !rows) return html`<p class="form-error" role="alert">${error}</p>`;
  if (!rows) return html`<p class="muted">${t('pg.loading')}</p>`;
  const restart = jobs?.restartAt ?? d.jobs?.restartAt ?? null;
  const shells = inOrder(jobs?.shells);
  const monitors = inOrder(jobs?.monitors);
  return html`<div class="jobs-tab">
    ${jobs?.counts && (jobs.counts.running || jobs.counts.failed || jobs.counts.unknown) ? html`<p class="jobs-counts">${t('job.counts', jobs.counts)}</p>` : ''}
    ${finite(restart) && html`<p class="notice jobs-restart" role="status">${t('jb.restart', { t: clock(restart, true) })}</p>`}
    ${jobsError && html`<p class="muted jobs-unavailable">${t('jb.unavailable', { why: jobsError })}</p>`}
    <${Agents} id=${d.id} agents=${Array.isArray(rows.agents) ? rows.agents : []} background=${Array.isArray(rows.background) ? rows.background : []} now=${now} jobs=${jobs} />
    <${Shells} id=${d.id} shells=${shells} now=${now} />
    <${Monitors} monitors=${monitors} now=${now} />
  </div>`;
}

/** The order jobs are listed in: what wants a look first — running, failed, unknown, lost, stopped — then what finished. */
const STATUS_RANK = { running: 0, failed: 1, unknown: 2, lost: 3, killed: 4, stopped: 4 };
const rankOf = (status) => (typeof status === 'string' && Object.hasOwn(STATUS_RANK, status) ? STATUS_RANK[status] : status === 'completed' ? 9 : 5);
const latestOf = (job) => (finite(job?.endTs) ? job.endTs : finite(job?.startTs) ? job.startTs : -Infinity);
/** By rank, then the newest first: a job's end, else its start. */
const byRank = (a, b) => rankOf(a.job?.status) - rankOf(b.job?.status) || latestOf(b.job) - latestOf(a.job);
/** Jobs of one kind in the order the fleet view lists them: what wants a look first, then the newest (the deck's tab). */
export const inOrder = (jobs) => list(jobs).map((job) => ({ job })).sort(byRank).map((x) => x.job);

/**
 * A session's jobs as the fleet view lists them: the ones that want a look first, each its own row — running,
 * failed, unknown, lost, stopped, the newest first within each — then the finished ones, newest first, folded into one
 * line of groups by what they are: a run by its label, a shell by its description (else its command) with how many and
 * the exit code they all share, the monitors counted together. Groups in the order their newest member is listed.
 * @param {{runs?:object[], shells?:object[], monitors?:object[]}} s
 * @returns {{first:{kind:string, job:object}[], done:{kind:string, job:object}[], groups:{kind:string, what:string|null, n:number, exit:number|null}[]}}
 */
export function fleetOrder(s) {
  const all = [...list(s?.runs).map((job) => ({ kind: 'run', job })), ...list(s?.shells).map((job) => ({ kind: 'shell', job })),
    ...list(s?.monitors).map((job) => ({ kind: 'monitor', job }))].sort(byRank);
  const first = all.filter((x) => x.job?.status !== 'completed');
  const done = all.filter((x) => x.job?.status === 'completed');
  const groups = new Map();
  for (const { kind, job } of done) {
    const what = kind === 'monitor' ? null : kind === 'run' ? String(job.label || job.runId || job.taskId || '') : String(job.desc || job.cmd || job.taskId || '');
    const key = `${kind}\u0000${what ?? ''}`;
    const g = groups.get(key) ?? { kind, what, n: 0, exits: new Set() };
    g.n += 1;
    if (kind === 'shell') g.exits.add(finite(job.exit) ? job.exit : null);
    groups.set(key, g);
  }
  const shared = (exits) => { const [only] = exits; return exits.size === 1 && finite(only) ? only : null; };
  return { first, done, groups: [...groups.values()].map(({ exits, ...g }) => ({ ...g, exit: shared(exits) })) };
}

/**
 * The line a session's finished jobs fold into: "끝남 9: e2e 실행 ×8 (모두 0) · 모니터 1 · export-review". Pieces [what, text]:
 * what is 'name' for a group's name, the session's own words (a description, a command, a label), else ''.
 * @param {number} n @param {{kind:string, what:string|null, n:number, exit:number|null}[]} groups
 * @returns {[string,string][]}
 */
export function doneWords(n, groups) {
  const out = [['', `${t('jb.done', { n })}: `]];
  for (const [i, g] of groups.entries()) {
    if (i) out.push(['', ' · ']);
    if (g.kind === 'monitor') { out.push(['', t('jb.done.monitors', { n: g.n })]); continue; }
    out.push(['name', g.what ?? '']);
    if (g.n > 1) out.push(['', ` ×${g.n}`]);
    if (g.kind === 'shell' && g.exit !== null) out.push(['', ` (${t('jb.done.exit', { n: g.exit })})`]);
  }
  return out;
}

const PERIODS = [['24h', 24 * 3600_000], ['3d', 3 * 24 * 3600_000], ['7d', 7 * 24 * 3600_000]];
const PERIOD_KEY = 'centaur.jobs.period';

/** The board's counts by session: what the fleet view shows when it has nothing more (a snapshot, a refusal). */
function Counts({ overview, now }) {
  const rows = (overview?.sessions ?? []).filter((s) => s.jobs && (s.jobs.running || s.jobs.failed || s.jobs.unknown));
  return html`${!rows.length && html`<p class="muted">${t('pg.jobs.none')}</p>`}
    ${rows.length > 0 && html`<table class="table"><thead><tr><th>${t('pg.jobs.session')}</th><th class="num">${t('pg.jobs.running')}</th><th class="num">${t('pg.jobs.failed')}</th><th class="num">${t('pg.jobs.unknown')}</th><th class="num">${t('pg.jobs.last')}</th></tr></thead>
      <tbody>${rows.map((s) => html`<tr key=${s.id}><td><a href=${sessionHash(s.id)} translate=${false}><${SessionName} s=${s} /> — ${marked(s.title)}</a></td>
        <td class="num">${s.jobs.running || ''}</td><td class=${cx('num', s.jobs.failed > 0 && 'ev-failing')}>${s.jobs.failed || ''}</td><td class="num">${s.jobs.unknown || ''}</td><td class="num muted">${ago(s.lastTs, now)}</td></tr>`)}</tbody></table>`}`;
}

/** One job of the fleet view, as a row: its kind, what it is, its status with its basis, how it ended, when. */
function FleetRow({ kind, job, now }) {
  const what = kind === 'run' ? legible(job.label) : kind === 'shell' ? (job.desc ? marked(job.desc) : legible(job.cmd)) : marked(job.desc || job.taskId);
  const result = kind === 'shell' && finite(job.exit) ? t('job.exit', { n: job.exit })
    : kind === 'monitor' ? t('job.events', { n: job.events ?? 0 })
      : kind === 'run' && job.totals?.agents > 0 ? totals(job) : '';
  return html`<tr class=${cx('fleet-job', job.status === 'failed' && 'is-error')} data-job=${`${kind}:${job.taskId || job.runId}`}>
    <td>${t(`job.kind.${kind}`)}</td>
    <td translate=${false}><b>${what}</b>${kind === 'shell' && job.desc ? html`<div class="mono job-cmd">${legible(job.cmd)}</div>` : ''}</td>
    <td class=${cx('job-state', stateClass(job.status))}>${tOr(`job.status.${job.status}`, job.status)} <${Why} job=${job} /></td>
    <td><${Basis} basis=${job.basis} /></td>
    <td>${result}</td>
    <td><${Times} job=${job} now=${now} /></td>
  </tr>`;
}

/**
 * One session of the fleet view: its name as every surface says it (the board's `label`, the project second), the
 * jobs that want a look each on its own row, and the finished ones folded into one line until it is opened.
 */
function FleetSession({ s, row, now }) {
  const [open, setOpen] = useState(false);
  const { first, done, groups } = fleetOrder(s);
  const job = ({ kind, job: j }) => html`<${FleetRow} key=${`${kind[0]}${j.taskId || j.runId}`} kind=${kind} job=${j} now=${now} />`;
  return html`<section class="fleet-job-session" data-session=${s.id}>
    <h2><a href=${sessionHash(s.id)} translate=${false}><${SessionName} s=${row ?? s} /> — ${marked(s.title)}</a>
      ${s.state && html` <span class="muted">${tOr(`state.${s.state}`, s.state)}</span>`}</h2>
    ${finite(s.restartAt) && html`<p class="muted">${t('jb.restart', { t: clock(s.restartAt, true) })}</p>`}
    <table class="table jobs-table"><tbody>
      ${first.map(job)}
      ${done.length > 0 && html`<tr class="fleet-done"><td colspan="6"><button type="button" class="linkish" aria-expanded=${open} onClick=${() => setOpen(!open)}>
        ${open ? '▾' : '▸'} ${doneWords(done.length, groups).map(([what, text]) => (what === 'name' ? html`<span translate=${false}>${marked(text)}</span>` : text))}</button></td></tr>`}
      ${open && done.map(job)}
    </tbody></table>
    ${(s.more?.runs || s.more?.shells || s.more?.monitors) ? html`<p class="muted">${t('jb.more', { n: (s.more.runs ?? 0) + (s.more.shells ?? 0) + (s.more.monitors ?? 0) })}</p>` : ''}
  </section>`;
}

/**
 * Every session's jobs on one page: running and unknown work always, and what ended in the period chosen (24 hours by
 * default), by session, each with its status and the basis of it, and the sessions the cap leaves out counted by kind
 * (`moreOf`: open work, ended work only). Read from `/api/jobs` when the view opens and again when the board's job
 * counts move; without that answer (a snapshot, a refusal), the board's counts by session.
 * @param {{overview:object, now:number}} props
 */
export function FleetJobs({ overview, now }) {
  const [period, setPeriod] = useState(() => { const v = store(PERIOD_KEY); return PERIODS.some(([k]) => k === v) ? v : '24h'; });
  const [got, setGot] = useState(null);
  const [error, setError] = useState(null);
  const moved = JSON.stringify((overview?.sessions ?? []).map((s) => [s.id, s.jobs ?? null]));
  useEffect(() => {
    if (isSnapshot) return undefined;
    let live = true;
    const ms = PERIODS.find(([k]) => k === period)?.[1] ?? PERIODS[0][1];
    api.fleetJobs(Date.now() - ms).then((x) => { if (live) { setGot(x); setError(null); } }, (e) => { if (live) setError(e); });
    return () => { live = false; };
  }, [moved, period]);
  const pick = (v) => { store(PERIOD_KEY, v); setPeriod(v); };
  const sessions = list(got?.sessions);
  const all = sessions.flatMap((s) => [...list(s.runs), ...list(s.shells), ...list(s.monitors)]);
  const tally = { running: all.filter((j) => j.status === 'running').length, unknown: all.filter((j) => j.status === 'unknown').length };
  tally.ended = all.length - tally.running - tally.unknown;
  return html`<section class="fleet-jobs">
    <h1>${t('pg.jobs.h')}</h1>
    ${isSnapshot && html`<p class="muted">${t('jb.fleet.snapshot')}</p>`}
    ${!isSnapshot && html`<div class="fleet-jobs-tools">
      <label>${t('jb.since')} <select value=${period} onChange=${(e) => pick(e.target.value)}>${PERIODS.map(([k]) => html`<option value=${k}>${t(`jb.since.${k}`)}</option>`)}</select></label>
      ${got && html`<span class="muted">${t('jb.fleet.summary', tally)}</span>`}
    </div>`}
    ${(isSnapshot || (error && !got)) && html`${error && html`<p class="muted">${t('jb.fleet.fallback', { why: explain(error) })}</p>`}<${Counts} overview=${overview} now=${now} />`}
    ${!isSnapshot && !got && !error && html`<p class="muted">${t('pg.loading')}</p>`}
    ${got && !sessions.length && html`<p class="muted">${t('jb.fleet.none')}</p>`}
    ${sessions.map((s) => html`<${FleetSession} key=${s.id} s=${s} row=${(overview?.sessions ?? []).find((r) => r.id === s.id) ?? null} now=${now} />`)}
    ${['open', 'ended'].map((k) => got?.moreOf?.[k] > 0 && html`<p class="muted fleet-jobs-more">${t(`jb.fleet.more.${k}`, { n: got.moreOf[k] })}</p>`)}
  </section>`;
}
