// Work running beside a session: subagents, workflow runs, background shells and monitors. The deck's Jobs tab and
// the fleet's jobs view (`#/jobs`, key J). The lite detail carries the counts and the heads of the runs; the rows of
// subagents and the background work come from their own route (`/api/sessions/<id>/agents`), read when the tab is opened.
import { html, cx, useEffect, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, explain, legible, since } from './format.js';
import { api } from './api.js';
import { sessionHash } from './route.js';

const stateClass = (status) => (status === 'running' ? 'ev-verified' : status === 'failed' ? 'ev-failing' : '');

/**
 * Subagents, and the background work that is not one. A workflow run is listed with its state and has its subagents
 * under it: no tool call of the session names those, so without the run they would be a list of strangers. Background
 * work is labelled by its name or, without one, by the label of the call that started it, which may be a command: it
 * is shown as it runs (legible()).
 */
function Agents({ id, agents, background, now }) {
  const own = agents.filter((a) => !a.workflow);
  // Background work that is one of the subagents above is already listed there, as that subagent.
  const runs = background.filter((b) => b.runId || !own.some((a) => a.toolUseId && a.toolUseId === b.toolUseId));
  // Subagents of a run the session's own record does not announce are still shown as a run, under its id.
  const unannounced = [...new Set(agents.map((a) => a.workflow).filter((w) => w && !runs.some((b) => b.runId === w)))].map((runId) => ({ runId, label: runId, status: null, startTs: null }));
  if (!agents.length && !runs.length) return html`<p class="muted">${t('agents.empty')}</p>`;
  const row = (a) => html`<tr key=${a.toolUseId || a.agentId} class=${cx(a.status === 'failed' && 'is-error')}>
    <td translate=${false}>${a.type}${a.background ? ' ↻' : ''}</td>
    <td translate=${false}>${a.hasTranscript ? html`<a href=${sessionHash(id, a.agentId)}>${a.description || a.agentId}</a>` : a.description}</td>
    <td class=${stateClass(a.status)}>${tOr(`agent.${a.status}`, a.status)}</td>
    <td class="num">${a.tools}${a.errors ? html` <span class="minus">!${a.errors}</span>` : ''}</td><td class="muted" translate=${false}>${a.said || ''}</td></tr>`;
  return html`<table class="table"><thead><tr><th>${t('agents.type')}</th><th>${t('agents.what')}</th><th>${t('agents.status')}</th><th class="num">${t('agents.tools')}</th><th>${t('agents.said')}</th></tr></thead>
    ${own.length > 0 && html`<tbody>${own.map(row)}</tbody>`}
    ${[...runs, ...unannounced].map((b) => html`<tbody key=${b.runId || b.taskId} data-run=${b.runId || b.taskId}>
      <tr class="run-head"><th colspan="5" scope="rowgroup">
        <span>${b.runId ? t('run.workflow') : t('run.other')}</span> <b translate=${false}>${legible(b.label)}</b>
        ${b.status && html` <span class=${cx('run-state', stateClass(b.status))}>${tOr(`agent.${b.status}`, b.status)}</span>`}
        ${b.startTs && html` <span>${t('run.since', { t: since(b.startTs, now) })}</span>`}
      </th></tr>
      ${agents.filter((a) => b.runId && a.workflow === b.runId).map(row)}
    </tbody>`)}
  </table>`;
}

/**
 * The session's jobs. The subagent rows and the background work come from their own route, never with the whole
 * detail: they are read when the tab opens and again when the lite detail says the count or the state of the jobs moved.
 * @param {{d:object, now:number}} props d: the lite detail
 */
export function JobsTab({ d, now }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const moved = JSON.stringify([d.agents, d.jobs?.counts ?? null, (d.jobs?.runs ?? []).map((r) => r?.status)]);
  useEffect(() => {
    let live = true;
    api.agents(d.id).then((x) => { if (live) { setRows(x); setError(''); } }, (e) => { if (live) setError(explain(e)); });
    return () => { live = false; };
  }, [d.id, moved]);
  if (error && !rows) return html`<p class="form-error" role="alert">${error}</p>`;
  if (!rows) return html`<p class="muted">${t('pg.loading')}</p>`;
  return html`<${Agents} id=${d.id} agents=${Array.isArray(rows.agents) ? rows.agents : []} background=${Array.isArray(rows.background) ? rows.background : []} now=${now} />`;
}

/**
 * Every session's jobs on one page: how many run, failed or cannot be told, by session, from the board.
 * @param {{overview:object, now:number}} props
 */
export function FleetJobs({ overview, now }) {
  const rows = (overview?.sessions ?? []).filter((s) => s.jobs && (s.jobs.running || s.jobs.failed || s.jobs.unknown));
  return html`<section class="fleet-jobs">
    <h1>${t('pg.jobs.h')}</h1>
    ${!rows.length && html`<p class="muted">${t('pg.jobs.none')}</p>`}
    ${rows.length > 0 && html`<table class="table"><thead><tr><th>${t('pg.jobs.session')}</th><th class="num">${t('pg.jobs.running')}</th><th class="num">${t('pg.jobs.failed')}</th><th class="num">${t('pg.jobs.unknown')}</th><th class="num">${t('pg.jobs.last')}</th></tr></thead>
      <tbody>${rows.map((s) => html`<tr key=${s.id}><td><a href=${sessionHash(s.id)} translate=${false}><b>${s.project}</b> ${s.name || s.branch || ''} — ${s.title}</a></td>
        <td class="num">${s.jobs.running || ''}</td><td class=${cx('num', s.jobs.failed > 0 && 'ev-failing')}>${s.jobs.failed || ''}</td><td class="num">${s.jobs.unknown || ''}</td><td class="num muted">${ago(s.lastTs, now)}</td></tr>`)}</tbody></table>`}
  </section>`;
}
