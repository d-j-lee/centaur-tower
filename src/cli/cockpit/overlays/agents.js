// `g`: the focused session's work that runs beside it — its workflow runs (each phase and its agents), the subagents it
// started outside a run, its background commands and its monitors — from the jobs reading (src/core/jobs.js, D37). Each
// says how its status is known: a run record or a completion notice is an observation (observedBasis); a journal or
// anything else is a reading and says "(inferred)". Work whose end nobody reported says why it will not be. What still
// moves comes first: running, then quiet, queued, failed, stopped, done. Read-only: ↑ ↓ PgUp PgDn scroll.
import { t, tOr } from '../../../../web/js/i18n.js';
import { dur, ago, hhmm } from '../../../../web/js/words.js';
import { observedBasis } from '../../../core/jobs.js';
import { createList, loader, refusal } from './frame.js';

const AGENT_ORDER = { running: 0, quiet: 1, queued: 2, failed: 3, killed: 4, done: 5 };
const RUN_ORDER = { running: 0, unknown: 1, failed: 2, killed: 3, completed: 4 };
const GLYPH = {
  running: ['green', '●'], quiet: ['yellow', '◌'], queued: ['dim', '○'], failed: ['red', '✗'], killed: ['yellow', '■'], stopped: ['yellow', '■'],
  done: ['dim', '✓'], completed: ['dim', '✓'], unknown: ['yellow', '?'],
};
/** A plain subagent's status (store/index.js agentRows) in the words of a run's agent. */
const SUB = { completed: 'done', running: 'running', quiet: 'quiet', failed: 'failed', killed: 'killed' };
const ENDED = new Set(['done', 'failed', 'killed']);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const list = (v) => (Array.isArray(v) ? v : []);
/** The first line of a text that says something. */
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
const glyph = (state) => [GLYPH[state]?.[0] ?? '', `${GLYPH[state]?.[1] ?? '·'} `];
const dot = (text) => (text ? [['dim', ' · '], ['', String(text)]] : []);
const dim = (text) => (text ? [['dim', ` · ${text}`]] : []);
/** How a status is known: the source's word, and "(inferred)" when it is a reading rather than an observation. */
function basisWord(basis) {
  if (!basis) return '';
  if (basis === 'inferred') return t('job.basis.inferred');
  const word = tOr(`job.basis.${basis}`, String(basis));
  return observedBasis(basis) ? word : `${word} ${t('wd.inferred')}`;
}
/** How long: for one that runs, since when; for one that ended, how long it took. */
function timeOf(startTs, endTs, now) {
  if (!finite(startTs)) return '';
  if (finite(endTs)) return t('ov.took', { t: dur(Math.max(0, endTs - startTs)) });
  return t('deck.since', { t: dur(Math.max(0, now - startTs)) });
}
const byOrder = (order, of) => (a, b) => (order[of(a)] ?? 9) - (order[of(b)] ?? 9);

function runRows(r, now) {
  const rows = [];
  const phases = list(r.phases);
  const done = phases.filter((p) => list(p.agents).length > 0 && list(p.agents).every((a) => ENDED.has(a.state))).length;
  rows.push({ pieces: [glyph(r.status), ['bold', String(r.label || r.runId || '')], ...dot(tOr(`job.status.${r.status}`, String(r.status ?? ''))),
    ...dim(basisWord(r.basis)), ...dim(phases.length ? t('ov.jb.phases', { done, n: phases.length }) : ''), ...dim(timeOf(r.startTs, r.endTs, now))] });
  const totals = r.totals ?? {};
  rows.push({ pieces: [['dim', `    ${t('job.totals', { agents: totals.agents ?? 0, tokens: Number(totals.tokens ?? 0).toLocaleString('en-US'), tools: totals.tools ?? 0 })}`]] });
  if (r.status === 'unknown') rows.push({ pieces: [['yellow', `    ${r.lostInRestart ? t('job.unknown.restart') : t('job.unknown')}`]] });
  if (r.error) rows.push({ pieces: [['red', `    ${firstLine(r.error)}`]] });
  if (r.summary) rows.push({ pieces: [['dim', `    ${firstLine(r.summary)}`]] });
  for (const p of phases) {
    const agents = [...list(p.agents)].sort(byOrder(AGENT_ORDER, (a) => a.state));
    const ended = agents.filter((a) => ENDED.has(a.state)).length;
    rows.push({ pieces: [['bold', `    ${p.title ?? t('job.phase.none')}`], ['dim', ` · ${ended}/${agents.length}`]] });
    for (const a of agents) {
      rows.push({ pieces: [['', '      '], glyph(a.state), ['', String(a.label || a.agentId || '')], ...dot(tOr(`job.agent.${a.state}`, String(a.state ?? ''))),
        ...dim(a.tools ? t('ov.jb.tools', { n: a.tools }) : ''), ...dim(a.state === 'queued' ? '' : timeOf(a.startTs, a.endTs, now)),
        ...dim(a.lastTool ? String(a.lastTool) : ''), ...dim(firstLine(a.said ?? a.result))] });
    }
  }
  return rows;
}

function bodyOf(d, now) {
  const jobs = d?.jobs ?? {};
  const runs = [...list(jobs.runs)].sort(byOrder(RUN_ORDER, (r) => r.status));
  const subs = list(d?.agents).filter((a) => !a?.workflow).map((a) => ({ ...a, state: SUB[a.status] ?? 'running' })).sort(byOrder(AGENT_ORDER, (a) => a.state));
  const shells = list(jobs.shells);
  const monitors = list(jobs.monitors);
  const rows = [];
  const section = (title, n) => { if (rows.length) rows.push({ pieces: [] }); rows.push({ pieces: [['bold', title], ['dim', ` · ${n}`]] }); };
  if (runs.length) { section(t('job.kind.run'), runs.length); for (const r of runs) rows.push(...runRows(r, now)); }
  if (subs.length) {
    section(t('ov.jb.h.agents'), subs.length);
    for (const a of subs) {
      rows.push({ pieces: [['', '  '], glyph(a.state), ['', `${a.type ?? 'agent'}: `], ['', String(a.description ?? '')], ...dot(tOr(`job.agent.${a.state}`, a.state)),
        ...dim(a.tools ? t('ov.jb.tools', { n: a.tools }) : ''), ...dim(timeOf(a.startTs, a.endTs, now)), ...dim(firstLine(a.said))] });
    }
  }
  if (shells.length) {
    section(t('job.kind.shell'), shells.length);
    for (const s of shells) {
      rows.push({ pieces: [['', '  '], glyph(s.status), ['', String(s.desc || s.cmd || '')], ['dim', s.desc && s.cmd ? ` · $ ${firstLine(s.cmd)}` : ''],
        ...dot(tOr(`job.status.${s.status}`, String(s.status ?? ''))), ...dim(finite(s.exit) ? t('job.exit', { n: s.exit }) : ''), ...dim(basisWord(s.basis)),
        ...dim(s.status === 'stopped' && s.by ? t('job.stopped.by') : ''), ...dim(timeOf(s.startTs, s.endTs, now))] });
      if (s.status === 'unknown') rows.push({ pieces: [['yellow', `    ${t('job.unknown')}`]] });
    }
  }
  if (monitors.length) {
    section(t('job.kind.monitor'), monitors.length);
    for (const m of monitors) {
      rows.push({ pieces: [['', '  '], glyph(m.status), ['', String(m.desc ?? '')], ...dot(tOr(`job.status.${m.status}`, String(m.status ?? ''))),
        ...dim(t('job.events', { n: m.events ?? 0 })), ...dim(basisWord(m.basis)), ...dim(finite(m.expiresAt) && m.status === 'running' ? t('job.expires', { t: hhmm(m.expiresAt) }) : '')] });
      if (m.lastEvent) rows.push({ pieces: [['dim', `    ${t('ov.jb.last', { text: firstLine(m.lastEvent) })}`], ['dim', finite(m.lastEventTs) ? ` · ${ago(Math.max(0, now - m.lastEventTs))}` : '']] });
      if (m.status === 'unknown') rows.push({ pieces: [['yellow', `    ${t('job.unknown')}`]] });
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
