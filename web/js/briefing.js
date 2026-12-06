// The briefing: what needs the human, most urgent first — shown when no session is selected.
// (Requests waiting at the gate are not listed here: they sit above the pane, on every route.)
import { html } from './lib.js';
import { t } from './i18n.js';
import { ago, legible, marked } from './format.js';
import { isSnapshot } from './api.js';
import { Lanes, spanHours } from './timeline.js';
import { Pieces, SessionName, isCommand } from './rack.js';
import { hookErrorsWords, signalWords } from './words.js';
import { sessionHash } from './route.js';
import { PoolBoard } from './notes.js';
import { FleetAssist } from './assist.js';

function headline(sessions) {
  const count = (state) => sessions.filter((s) => s.status.state === state).length;
  const needs = count('needs_you');
  if (needs) return t('brief.h.needs', { n: needs });
  const reports = sessions.filter((s) => s.unread).length;
  if (reports) return t('brief.h.turn', { n: reports });
  const working = count('working');
  if (working) return t('brief.h.work', { n: working });
  return t('brief.h.calm');
}

/** Things about the tower itself that change what the human can rely on. */
function Notices({ health, sessions, offline, onAckPolicy }) {
  // The hooks' error log grew since the tower started (every row says it alike: it is the tower's, not a session's).
  const hook = hookErrorsWords(sessions.some((s) => s.hookErrorsGrew === true));
  const hookLine = hook && html`<div class="notice is-hook-errors" role="status">${hook.map(([style, text]) => (style === 'bold' ? html`<code translate=${false}>${text}</code>` : html`<${Pieces} pieces=${[[style, text]]} />`))}</div>`;
  if (!health) return hookLine || null;
  const problems = Array.isArray(health.policy?.problems) ? health.policy.problems : [];
  return html`${hookLine}
    ${health.state?.writable === false && html`<div class="notice is-alarm" role="status">${t('state.unwritable')}${health.state.lastError && html` <span class="mono" translate=${false}>${health.state.lastError}</span>`}</div>`}
    ${problems.length > 0 && html`<div class="notice" role="status">${t('policy.problems')}<ul>${problems.map((p) => html`<li translate=${false}>${p}</li>`)}</ul></div>`}
    ${health.policyChanged && html`<div class="notice" role="status">${t('policy.changed')} <button class="linkish" disabled=${offline} onClick=${onAckPolicy}>${t('policy.ack')}</button></div>`}`;
}

/** Where the tower looks and what it could not make sense of. */
function Health({ health, sessions }) {
  const drift = Object.keys(health.drift ?? {});
  const errors = Array.isArray(health.errors) ? health.errors : [];
  // The session's own words, with their hidden characters marked (marked()), as the rack names it.
  const name = (id) => { const s = sessions.find((x) => x.id === id); return marked(s ? `${s.project} ${s.name || s.branch || ''}`.trim() : id.slice(0, 8)); };
  return html`<div class="health">
    ${health.roots.map((r) => html`<div>${t('health.watch')} <b class="mono" translate=${false}>${r.root}</b>${r.exists === false && html` <span class="health-bad">— ${t('health.noroot')}</span>`}</div>`)}
    <div>${t('health.sessions', { n: health.sessions, a: health.archived })}${health.archived > 0 && !isSnapshot && html` · <a href="#/archive">${t('archive.open')}</a>`} · ${t('health.hooks', { n: health.hooked })}</div>
    <div>${drift.length ? t('health.drift', { kinds: drift.join(', ') }) : t('health.nodrift')}</div>
    ${errors.length > 0 && html`<div class="health-bad">${t('health.errors', { n: errors.length })}
      <ul>${errors.map((e) => html`<li><a href=${sessionHash(e.id)} translate=${false}>${name(e.id)}</a> — <span class="mono" translate=${false}>${e.message}</span></li>`)}</ul></div>`}
    ${health.recordErrors > 0 && html`<div class="health-bad">${t('health.records', { n: health.recordErrors })}</div>`}
  </div>`;
}

/**
 * @param {{overview:object, health:object|null|false, timeline:object|null, now:number, offline:boolean, onAckPolicy:()=>void,
 *   news?:{pool:number}, assisted?:object|null}} props news: how many pool frames the stream carried (the pool reads
 *   itself again) · assisted: the last run of the briefing helper that started or ended (the fleet's has no session)
 */
export function Briefing({ overview, health, timeline, now, offline, onAckPolicy, news = null, assisted = null }) {
  const sessions = overview.sessions;
  const items = sessions.flatMap((s) => s.attention.filter((a) => a.level >= 1 && a.code !== 'approval').slice(0, 1).map((a) => ({ s, a })))
    .sort((x, y) => y.a.level - x.a.level || (x.a.since ?? 0) - (y.a.since ?? 0));
  const calm = !items.length && !overview.approvals.length;
  const span = spanHours(timeline);
  return html`<div class="brief">
    <h1>${headline(sessions)}</h1>
    <p class="brief-sub">${calm ? t('brief.sub.calm') : t('brief.sub')}</p>
    <${Notices} health=${health} sessions=${sessions} offline=${offline} onAckPolicy=${onAckPolicy} />
    ${items.length > 0 && html`<div class="queue">
      ${items.map(({ s, a }) => html`<div key=${s.id + a.code} class=${`queue-item st-${s.status.state} lv-${a.level}`}>
        <i></i>
        <div class="queue-body">
          <div class="queue-who" translate=${false}><${SessionName} s=${s} /><span class="queue-title">${marked(s.title)}</span></div>
          <div class="queue-what"><span class="tag">${signalWords(a, now)}</span><span translate=${false}>${isCommand(s, a) ? legible(a.text || '') : marked(a.text || '')}</span></div>
        </div>
        <div class="queue-act"><span class="queue-age">${ago(a.since, now)}</span><a class="btn" href=${sessionHash(s.id)}>${t('act.open')}</a></div>
      </div>`)}
    </div>`}
    <${PoolBoard} sessions=${sessions} offline=${offline} news=${news?.pool ?? 0} />
    ${sessions.length > 0 && html`<${FleetAssist} assisted=${assisted} health=${health} offline=${offline} />`}
    ${sessions.length > 0 && html`<div class="section-head"><h2>${span ? t('brief.timeline', { h: span }) : t('brief.timeline.any')}</h2><span class="muted">${t('brief.timeline.sub')}</span></div>
      <${Lanes} data=${timeline} limit=${8} />`}
    ${health && html`<${Health} health=${health} sessions=${sessions} />`}
  </div>`;
}
