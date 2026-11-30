// The briefing: what needs the human, most urgent first — shown when no session is selected.
import { html, useState } from './lib.js';
import { t } from './i18n.js';
import { ago } from './format.js';
import { isSnapshot } from './api.js';
import { Lanes } from './timeline.js';

/** A command waiting at the gate. Always shows the whole command: a human must not approve what they cannot see. */
export function ApprovalCard({ a, session, now, onDecide }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const decide = async (decision) => { setBusy(true); try { await onDecide(a.id, decision, note); } finally { setBusy(false); } };
  return html`<div class="sheet approval st-needs_you" data-approval=${a.id}>
    <h2>${t('approval.h')}${session && html` <span class="muted" style="font-weight:400">— ${session.project} ${session.name || ''}</span>`}</h2>
    <p class="muted" style="font-size:13px">${t('approval.rule')}: <code>${a.rule}</code>${a.why && ` · ${a.why}`} · ${ago(a.requestedAt, now)}</p>
    <code class="cmd" aria-label=${t('approval.full', { n: a.command.length })}>${a.command}</code>
    ${!isSnapshot && html`<div class="row">
      <button class="btn is-primary" disabled=${busy} onClick=${() => decide('allow')}>${t('act.allow')}</button>
      <button class="btn is-deny" disabled=${busy} onClick=${() => decide('deny')}>${t('act.deny')}</button>
      <input class="search" style="flex:1;min-width:14ch" placeholder=${t('approval.note')} value=${note} onInput=${(e) => setNote(e.target.value)} />
    </div>
    <p class="faint" style="font-size:12px;margin-top:6px">${t('approval.restrict')}</p>`}
  </div>`;
}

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

export function Briefing({ overview, health, timeline, now, onDecide, onAckPolicy }) {
  const sessions = overview.sessions;
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const items = sessions.flatMap((s) => s.attention.filter((a) => a.level >= 1 && a.code !== 'approval').slice(0, 1).map((a) => ({ s, a })))
    .sort((x, y) => y.a.level - x.a.level || (x.a.since ?? 0) - (y.a.since ?? 0));
  const calm = !items.length && !overview.approvals.length;
  const drift = health ? Object.keys(health.drift) : [];
  return html`<div class="brief">
    <h1>${headline(sessions)}</h1>
    <p class="brief-sub">${calm ? t('brief.sub.calm') : t('brief.sub')}</p>
    ${health && health.policyChanged && html`<div class="banner" style="margin-top:14px;border:1px solid var(--rail)">${t('policy.changed')} <button class="linkish" onClick=${onAckPolicy}>${t('policy.ack')}</button></div>`}
    ${overview.approvals.map((a) => html`<${ApprovalCard} key=${a.id} a=${a} session=${byId[a.sessionId]} now=${now} onDecide=${onDecide} />`)}
    ${items.length > 0 && html`<div class="queue">
      ${items.map(({ s, a }) => html`<div key=${s.id + a.code} class=${`queue-item st-${s.status.state} lv-${a.level}`}>
        <i></i>
        <div class="queue-body">
          <div class="queue-who"><b>${s.project}</b> ${s.name || s.branch || ''}<span class="queue-title">${s.title}</span></div>
          <div class="queue-what"><span class="tag">${t(`sig.${a.code}`, a)}</span>${a.text || ''}</div>
        </div>
        <div class="queue-act"><span class="queue-age">${ago(a.since, now)}</span><a class="btn" href=${`#/s/${s.id}`}>${t('act.open')}</a></div>
      </div>`)}
    </div>`}
    ${sessions.length > 0 && html`<div class="section-head"><h2>${t('brief.timeline', { h: 3 })}</h2><span class="muted">${t('brief.timeline.sub')}</span></div>
      <${Lanes} data=${timeline} limit=${8} />`}
    ${health && html`<div class="health">
      ${health.roots.map((r) => html`<div>${t('health.watch')} <b class="mono">${r.root}</b></div>`)}
      <div>${t('health.sessions', { n: health.sessions, a: health.archived })} · ${t('health.hooks', { n: health.hooked })}</div>
      <div>${drift.length ? t('health.drift', { kinds: drift.join(', ') }) : t('health.nodrift')}</div>
    </div>`}
  </div>`;
}
