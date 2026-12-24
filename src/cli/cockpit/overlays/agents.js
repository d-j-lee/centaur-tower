// `g`: the focused session's work that runs beside it — its workflow runs (each phase and its agents), the subagents it
// started outside a run, its background commands and its monitors — from the jobs reading (src/core/jobs.js, D37). Every
// row says how its status is known, in words.js jobBasisWord's one word: a run record, or what the session's transcript
// says (a task notice, its own TaskStop, a subagent's end), is an observation; a journal or anything else is a reading and
// says "(inferred)" — the one marker the terminals use (`wd.inferred`). A run's agents
// stand on the run's record when it has one, else they are read from its journal and transcripts; a plain subagent's
// end is a record in the session's transcript, while "running" and "quiet" are read from its own transcript moving (as
// the feed's agent beats say). A status the window does not know — an agent's, a run's, a shell's or a monitor's — is
// shown as unknown, with the word it came as, never as running; and nothing whose status is unknown has a running clock.
// Work whose end nobody reported says why it will not be; work a container restart named is lost, and says so. What
// still moves comes first: running, then quiet, queued, failed, lost, stopped, done. Read-only: ↑ ↓ PgUp PgDn scroll.
import { t, tOr } from '../../../../web/js/i18n.js';
import { dur, ago, hhmm, jobBasisWord, STATE_STYLE, STATE_GLYPH } from '../../../../web/js/words.js';
import { whole } from '../../term.js';
import { createList, loader, refusal } from './frame.js';

const AGENT_ORDER = { running: 0, quiet: 1, queued: 2, unknown: 3, failed: 4, killed: 5, done: 6 };
const RUN_ORDER = { running: 0, unknown: 1, failed: 2, lost: 3, killed: 4, completed: 5 };
/** A row's status as a glyph: running and queued in working's and resting's glyph and colour, as a session's (D78). */
const GLYPH = {
  running: [STATE_STYLE.working, STATE_GLYPH.working], quiet: ['yellow', '◌'], queued: [STATE_STYLE.idle, STATE_GLYPH.idle], failed: ['red', '✗'], killed: ['yellow', '■'], stopped: ['yellow', '■'],
  done: ['dim', '✓'], completed: ['dim', '✓'], unknown: ['yellow', '?'], lost: ['yellow', '⊘'],
};
/** A plain subagent's status (store/index.js agentRows) in the words of a run's agent. */
const SUB = { completed: 'done', running: 'running', quiet: 'quiet', failed: 'failed', killed: 'killed' };
const ENDED = new Set(['done', 'failed', 'killed']);
/** The states a run's agent can have (core/jobs.js agentsOf); any other is shown as unknown. */
const KNOWN = new Set(Object.keys(AGENT_ORDER));
/**
 * The statuses a run, a shell and a monitor can have (core/jobs.js RUN_END, SHELL_END, and `lost`: a container restart
 * named it); any other is shown as unknown.
 */
const RUN_KNOWN = new Set(Object.keys(RUN_ORDER));
const SHELL_KNOWN = new Set(['running', 'unknown', 'completed', 'failed', 'stopped', 'lost']);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const list = (v) => (Array.isArray(v) ? v : []);
/** The first line of a text that says something. */
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
const glyph = (state) => [GLYPH[state]?.[0] ?? '', `${GLYPH[state]?.[1] ?? '·'} `];
const dot = (text) => (text ? [['dim', ' · '], ['', String(text)]] : []);
const dim = (text) => (text ? [['dim', ` · ${text}`]] : []);
/**
 * How a status is known, in the one word of every surface (words.js jobBasisWord, D46): a task notice, the session's own
 * TaskStop and a subagent's end are all what the session's transcript says; a reading carries "(inferred)".
 */
const basisWord = (basis) => jobBasisWord(basis);
/**
 * A status, what stands `between` it and its basis, then the basis. Where the basis says the status is a reading, the
 * three are one piece, whole or not there: no narrow row says a guess without its mark.
 */
function stands(word, basis, between = '') {
  const known = basisWord(basis);
  return known.endsWith(t('wd.inferred')) ? [whole('', [word, between, known].filter(Boolean).map((x) => ` · ${x}`).join(''))] : [...dot(word), ...dim(between), ...dim(known)];
}
/** A run's agents stand on its record when it has one; otherwise they are a reading of its journal and transcripts. */
const agentBasis = (run) => (run.basis === 'record' ? 'record' : 'inferred');
/** A plain subagent: its end is in the session's transcript; running and quiet are read from its own moving. */
const subBasis = (state) => (ENDED.has(state) ? 'transcript' : 'inferred');
/** A state the window knows, else unknown — with the word it came as, so nothing reads as live work it is not. */
const stateOf = (state) => (KNOWN.has(state) ? state : 'unknown');
function stateWord(a) {
  if (a.state !== 'unknown') return tOr(`job.agent.${a.state}`, a.state);
  return a.raw && a.raw !== 'unknown' ? `${t('job.status.unknown')} (${a.raw})` : t('job.status.unknown');
}
/** A run, shell or monitor with a status the window knows, else unknown — keeping the word it came as (`raw`). */
const jobOf = (x, known) => ({ ...x, raw: x.status == null ? null : String(x.status), status: known.has(x.status) ? x.status : 'unknown' });
function statusWord(x) {
  if (x.status !== 'unknown') return tOr(`job.status.${x.status}`, x.status);
  return x.raw && x.raw !== 'unknown' ? `${t('job.status.unknown')} (${x.raw})` : t('job.status.unknown');
}
/**
 * Why no result will come for a job: one a restart named (lost), or one whose own record says unknown — the core's
 * reading, not a status the window did not know.
 */
function whyOf(x) {
  if (x.status === 'lost') return t('job.lost');
  return x.raw === 'unknown' ? (x.lostInRestart ? t('job.unknown.restart') : t('job.unknown')) : null;
}
/** The states whose clock runs: what still moves. */
const MOVING = new Set(['running', 'quiet']);
/**
 * How long: for one that runs, since when — plain "방금" / "just now" under a second, never wrapped ("1초 미만째" is no
 * word), as the deck's status line says it (format.js heldFor); for one that ended, how long it took. Nothing else has a
 * running clock: not one whose state is unknown or queued, nor one that ended with no end time of its own (an agent
 * stopped with its run).
 */
function timeOf(startTs, endTs, now, state = null) {
  if (!finite(startTs)) return '';
  if (finite(endTs)) return t('ov.took', { t: dur(Math.max(0, endTs - startTs)) });
  if (state !== null && !MOVING.has(state)) return '';
  const ran = dur(Math.max(0, now - startTs));
  return ran === t('t.lt1s') ? t('deck.justNow') : t('deck.since', { t: ran });
}
const byOrder = (order, of) => (a, b) => (order[of(a)] ?? 9) - (order[of(b)] ?? 9);

function runRows(r, now) {
  const rows = [];
  const phases = list(r.phases);
  const done = phases.filter((p) => list(p.agents).length > 0 && list(p.agents).every((a) => ENDED.has(a.state))).length;
  rows.push({ pieces: [glyph(r.status), ['bold', String(r.label || r.runId || '')], ...stands(statusWord(r), r.basis),
    ...dim(phases.length ? t('ov.jb.phases', { done, n: phases.length }) : ''), ...dim(timeOf(r.startTs, r.endTs, now, r.status))] });
  const totals = r.totals ?? {};
  rows.push({ pieces: [['dim', `    ${t('job.totals', { agents: totals.agents ?? 0, tokens: Number(totals.tokens ?? 0).toLocaleString('en-US'), tools: totals.tools ?? 0 })}`]] });
  if (whyOf(r)) rows.push({ pieces: [['yellow', `    ${whyOf(r)}`]] });
  if (r.error) rows.push({ pieces: [['red', `    ${firstLine(r.error)}`]] });
  if (r.summary) rows.push({ pieces: [['dim', `    ${firstLine(r.summary)}`]] });
  for (const p of phases) {
    const agents = list(p.agents).map((a) => ({ ...a, raw: a.state == null ? null : String(a.state), state: stateOf(a.state) })).sort(byOrder(AGENT_ORDER, (a) => a.state));
    const ended = agents.filter((a) => ENDED.has(a.state)).length;
    rows.push({ pieces: [['bold', `    ${p.title ?? t('job.phase.none')}`], ['dim', ` · ${ended}/${agents.length}`]] });
    for (const a of agents) {
      rows.push({ pieces: [['', '      '], glyph(a.state), ['', String(a.label || a.agentId || '')], ...stands(stateWord(a), agentBasis(r)),
        ...dim(a.tools ? t('ov.jb.tools', { n: a.tools }) : ''), ...dim(timeOf(a.startTs, a.endTs, now, a.state)),
        ...dim(typeof a.lastTool?.name === 'string' ? a.lastTool.name : ''), ...dim(firstLine(a.said ?? a.result))] });
    }
  }
  return rows;
}

function bodyOf(d, now) {
  const jobs = d?.jobs ?? {};
  const runs = list(jobs.runs).map((r) => jobOf(r, RUN_KNOWN)).sort(byOrder(RUN_ORDER, (r) => r.status));
  const subs = list(d?.agents).filter((a) => !a?.workflow).map((a) => ({ ...a, raw: a.status == null ? null : String(a.status), state: Object.hasOwn(SUB, a.status) ? SUB[a.status] : 'unknown' }))
    .sort(byOrder(AGENT_ORDER, (a) => a.state));
  const shells = list(jobs.shells).map((s) => jobOf(s, SHELL_KNOWN));
  const monitors = list(jobs.monitors).map((m) => jobOf(m, SHELL_KNOWN));
  const rows = [];
  const section = (title, n) => { if (rows.length) rows.push({ pieces: [] }); rows.push({ pieces: [['bold', title], ['dim', ` · ${n}`]] }); };
  if (runs.length) { section(t('job.kind.run'), runs.length); for (const r of runs) rows.push(...runRows(r, now)); }
  if (subs.length) {
    section(t('ov.jb.h.agents'), subs.length);
    for (const a of subs) {
      rows.push({ pieces: [['', '  '], glyph(a.state), ['', `${a.type ?? 'agent'}: `], ['', String(a.description ?? '')], ...stands(stateWord(a), subBasis(a.state)),
        ...dim(a.tools ? t('ov.jb.tools', { n: a.tools }) : ''),
        ...dim(timeOf(a.startTs, a.endTs, now, a.state)), ...dim(firstLine(a.said))] });
    }
  }
  if (shells.length) {
    section(t('job.kind.shell'), shells.length);
    for (const s of shells) {
      rows.push({ pieces: [['', '  '], glyph(s.status), ['', String(s.desc || s.cmd || '')], ['dim', s.desc && s.cmd ? ` · $ ${firstLine(s.cmd)}` : ''],
        ...stands(statusWord(s), s.basis, finite(s.exit) ? t('job.exit', { n: s.exit }) : ''),
        ...dim(s.status === 'stopped' && s.by ? t('job.stopped.by') : ''), ...dim(timeOf(s.startTs, s.endTs, now, s.status))] });
      if (whyOf(s)) rows.push({ pieces: [['yellow', `    ${whyOf(s)}`]] });
    }
  }
  if (monitors.length) {
    section(t('job.kind.monitor'), monitors.length);
    for (const m of monitors) {
      rows.push({ pieces: [['', '  '], glyph(m.status), ['', String(m.desc ?? '')], ...stands(statusWord(m), m.basis, t('job.events', { n: m.events ?? 0 })),
        ...dim(finite(m.expiresAt) && m.status === 'running' ? t('job.expires', { t: hhmm(m.expiresAt) }) : '')] });
      if (m.lastEvent) rows.push({ pieces: [['dim', `    ${t('ov.jb.last', { text: firstLine(m.lastEvent) })}`], ['dim', finite(m.lastEventTs) ? ` · ${ago(Math.max(0, now - m.lastEventTs))}` : '']] });
      if (whyOf(m)) rows.push({ pieces: [['yellow', `    ${whyOf(m)}`]] });
    }
  }
  if (!rows.length) rows.push({ pieces: [['dim', t('job.empty')]] });
  return rows;
}

export function createJobs(ctx) {
  const sid = ctx.focus();
  const view = createList({ selectable: false });
  const d = loader(ctx, () => (sid ? ctx.port.detail(sid) : null));
  d.load();
  return {
    title: () => t('key.overlay.jobs'),
    render({ cols, rows }) {
      const counts = d.value?.jobs?.counts;
      const head = [['bold', t('ov.jb.title', { label: ctx.label?.(sid) ?? String(sid ?? '').slice(0, 8) })], ['dim', counts ? `  ${t('job.counts', counts)}` : '']];
      let body;
      if (!sid) body = [{ pieces: [['dim', t('ck.noFocus')]] }];
      else if (d.error) body = [{ pieces: [['red', t('ov.failed', { why: refusal(d.error) })]] }];
      else if (!d.loaded) body = [{ pieces: [['dim', t('ov.loading')]] }];
      else body = bodyOf(d.value, ctx.now());
      return view.layout({ cols, rows, head, body, keys: t('ov.jb.keys') });
    },
    key: (k) => view.key(k),
    refresh() { if (sid) d.load(); },
  };
}
