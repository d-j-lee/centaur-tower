// The rack: every session as one strip, grouped into four bays by what it needs from the human.
import { html, cx, useState } from './lib.js';
import { t } from './i18n.js';
import { ago } from './format.js';
import { Icon } from './icons.js';

const BAYS = ['needs_you', 'working', 'your_turn', 'idle'];
const BAY_LIMIT = 7;

/** The one line a strip shows under the intent: what the session needs or is doing right now. */
export function stripNow(s) {
  const state = s.status.state;
  const top = s.attention[0];
  if (state === 'needs_you') return { tag: t(`sig.${top ? top.code : s.status.reason}`, top), text: top ? top.text : '' };
  if (state === 'working') {
    const loop = s.attention.find((a) => a.code === 'error_loop');
    if (loop) return { tag: t('sig.error_loop', loop), text: loop.text, alarm: true };
    if (s.activity.tool) return { tag: t(`cls.${s.activity.tool.cls}`), text: s.activity.tool.label };
    return { tag: s.status.reason === 'background' ? t('reason.background') : '', text: s.activity.task || s.activity.said || '' };
  }
  if (state === 'your_turn') {
    const bad = s.attention.find((a) => a.level >= 2);
    if (bad) return { tag: t(`sig.${bad.code}`, bad), text: bad.text, alarm: true };
    return { tag: t('reason.turn_done'), text: s.activity.said || '' };
  }
  return { tag: t(`reason.${s.status.reason}`), text: s.activity.said || '' };
}

export function Fuel({ pct, bare }) {
  const level = pct >= 92 ? 'is-crit' : pct >= 80 ? 'is-warn' : '';
  return html`<span class=${cx('fuel', level)} title=${`${t('g.context')} ${pct}%`}>
    ${!bare && pct >= 70 && html`<span>${pct}%</span>`}
    <span class="fuel-bar"><i style=${`width:${Math.max(2, pct)}%`}></i></span>
  </span>`;
}

function Strip({ s, selected, now }) {
  const state = s.status.state;
  const line = stripNow(s);
  const evidence = state === 'your_turn' && ['stale', 'none', 'unclear'].includes(s.evidence) ? s.evidence : null;
  return html`<a class=${cx('strip', `st-${state}`, state === 'needs_you' && 'is-cocked', selected && 'is-selected', s.unread && 'is-unread')}
      href=${`#/s/${s.id}`} aria-current=${selected ? 'true' : undefined} data-session=${s.id}>
    <span class="strip-tab" title=${t(`state.${state}`)}><${Icon} name=${state} /><span class="sr">${t(`state.${state}`)}</span></span>
    <span class="strip-box strip-call"><b>${s.project}</b><span>${s.name || s.branch || ''}</span></span>
    <span class="strip-box">
      <span class="strip-intent">${s.title}</span>
      <span class=${cx('strip-now', line.alarm && 'is-alarm')}>${line.tag && html`<span class="tag">${line.tag}</span>`}${line.text}</span>
    </span>
    <span class="strip-box strip-side">
      <span class="strip-time">${ago(s.status.since, now)}</span>
      <span class="strip-flags">
        ${s.directivesPending > 0 && html`<span class="flag is-hold" title=${t('flag.directive', { n: s.directivesPending })}>✎${s.directivesPending}</span>`}
        ${evidence && html`<span class="flag is-hold" title=${t(`ev.${evidence}`)}>${evidence === 'unclear' ? '?' : '△'}</span>`}
        <${Fuel} pct=${s.context.pct} />
      </span>
    </span>
  </a>`;
}

function Bay({ state, sessions, selectedId, now }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(state !== 'idle');
  const shown = all ? sessions : sessions.slice(0, BAY_LIMIT);
  const head = html`<b>${t(`state.${state}`)}</b><span class="n">${sessions.length}</span>`;
  return html`<section class=${`bay st-${state}`} aria-label=${t(`state.${state}`)}>
    ${state === 'idle'
      ? html`<button class="bay-head" onClick=${() => setOpen(!open)} aria-expanded=${open}>${head}<span class="hint">${open ? t('bay.hide') : t('bay.show')}</span></button>`
      : html`<div class="bay-head">${head}</div>`}
    ${open && shown.map((s) => html`<${Strip} key=${s.id} s=${s} selected=${s.id === selectedId} now=${now} />`)}
    ${open && !sessions.length && state !== 'idle' && html`<p class="bay-empty">${t(`bay.empty.${state}`)}</p>`}
    ${open && sessions.length > BAY_LIMIT && html`<button class="linkish" style="margin-top:6px" onClick=${() => setAll(!all)}>${all ? t('bay.less') : t('bay.more', { n: sessions.length - BAY_LIMIT })}</button>`}
  </section>`;
}

export function Rack({ sessions, selectedId, now }) {
  if (!sessions.length) return html`<div class="empty"><h2>${t('empty.h')}</h2><p>${t('empty.p')}</p></div>`;
  return html`<nav aria-label="sessions">
    ${BAYS.map((state) => html`<${Bay} key=${state} state=${state} sessions=${sessions.filter((s) => s.status.state === state)} selectedId=${selectedId} now=${now} />`)}
  </nav>`;
}
