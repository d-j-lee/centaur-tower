// The rack: every session as one strip, grouped into four bays by what it needs from the human.
import { html, cx, useState } from './lib.js';
import { t } from './i18n.js';
import { ago, legible, marked } from './format.js';
import { isSnapshot } from './api.js';
import { Icon } from './icons.js';
import { sessionHash } from './route.js';

const BAYS = ['needs_you', 'working', 'your_turn', 'idle'];
const BAY_LIMIT = 7;
// A report without proof behind it gets a mark on its strip. Three different facts, three different marks:
// checked before the last change · never checked · checked, but the result cannot be read.
const EVIDENCE_MARKS = ['stale', 'none', 'unclear'];

function EvidenceMark({ state }) {
  if (state === 'none') return html`<${Icon} name="unchecked" />`;
  return state === 'unclear' ? '?' : '△';
}

// Signals whose text is a command line: the check that fails or hides its result, the call that keeps failing.
const COMMAND_SIGNALS = ['failing', 'unclear', 'error_loop'];

/**
 * Whether a signal's text is a command line, to be shown as it runs (legible()): a check's, a failing call's,
 * or the shell command the session waits on — which the tower writes as "<tool>: <command>".
 */
export function isCommand(s, a) {
  if (!a) return false;
  if (COMMAND_SIGNALS.includes(a.code)) return true;
  const tool = s.activity?.tool;
  return !!tool && tool.cls === 'run' && typeof a.text === 'string' && a.text === `${tool.name}: ${tool.label}`;
}

/**
 * The one line a strip shows under the intent: what the session needs or is doing right now.
 * command: the text is a command line (a shell call, a check), not what someone said.
 */
export function stripNow(s) {
  const state = s.status.state;
  const top = s.attention[0];
  if (state === 'needs_you') return { tag: t(`sig.${top ? top.code : s.status.reason}`, top), text: top ? top.text : '', command: isCommand(s, top) };
  if (state === 'working') {
    const loop = s.attention.find((a) => a.code === 'error_loop');
    if (loop) return { tag: t('sig.error_loop', loop), text: loop.text, alarm: true, command: true };
    if (s.activity.tool) return { tag: t(`cls.${s.activity.tool.cls}`), text: s.activity.tool.label, command: s.activity.tool.cls === 'run' };
    return { tag: s.status.reason === 'background' ? t('reason.background') : '', text: s.activity.task || s.activity.said || '' };
  }
  if (state === 'your_turn') {
    const bad = s.attention.find((a) => a.level >= 2);
    if (bad) return { tag: t(`sig.${bad.code}`, bad), text: bad.text, alarm: true, command: isCommand(s, bad) };
    return { tag: t('reason.turn_done'), text: s.activity.said || '' };
  }
  return { tag: t(`reason.${s.status.reason}`), text: s.activity.said || '' };
}

/** stripNow()'s text as it is shown: a command line as it runs, anything else with its hidden characters marked. */
export const nowText = (line) => (line.command ? legible(line.text) : marked(line.text));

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
  const evidence = state === 'your_turn' && EVIDENCE_MARKS.includes(s.evidence) ? s.evidence : null;
  return html`<a class=${cx('strip', `st-${state}`, state === 'needs_you' && 'is-cocked', selected && 'is-selected', s.unread && 'is-unread')}
      href=${sessionHash(s.id)} aria-current=${selected ? 'true' : undefined} data-session=${s.id}>
    <span class="strip-tab" title=${t(`state.${state}`)}><${Icon} name=${state} /><span class="sr">${t(`state.${state}`)}</span></span>
    <span class="strip-box strip-call" translate=${false}><b>${s.project}</b><span>${s.name || s.branch || ''}</span></span>
    <span class="strip-box strip-main">
      <span class="strip-intent" translate=${false}>${s.title}</span>
      <span class=${cx('strip-now', line.alarm && 'is-alarm')}>${line.tag && html`<span class="tag">${line.tag}</span>`}<span translate=${false}>${nowText(line)}</span></span>
    </span>
    <span class="strip-box strip-side">
      <span class="strip-time">${ago(s.status.since, now)}</span>
      <span class="strip-flags">
        ${s.error && html`<span class="flag is-alarm" title=${`${t('strip.error')} — ${s.error}`}>!<span class="sr">${t('strip.error')}</span></span>`}
        ${s.directivesPending > 0 && html`<span class="flag is-hold" title=${t('flag.directive', { n: s.directivesPending })}>✎${s.directivesPending}</span>`}
        ${evidence && html`<span class="flag is-hold" title=${t(`ev.${evidence}.mark`)}><${EvidenceMark} state=${evidence} /><span class="sr">${t(`ev.${evidence}`)}</span></span>`}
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

/** `<root>/projects` as the tower's own machine would write it. */
const projectsDir = (root) => `${root.replace(/[\\/]+$/, '')}${root.includes('\\') && !root.includes('/') ? '\\' : '/'}projects`;

/** An empty board says why it is empty, as far as the tower knows. */
function Empty({ health }) {
  if (health === null) return null;      // not known yet: better nothing for a moment than the wrong reason
  if (!health) return html`<div class="empty"><h2>${t('empty.h')}</h2><p>${t('empty.p')}</p></div>`;
  const missing = health.roots.filter((r) => r.exists === false);
  if (missing.length) {
    return html`<div class="empty"><h2>${t('empty.noroot.h')}</h2>
      ${missing.map((r) => html`<code class="cmd" translate=${false}>${projectsDir(r.root)}</code>`)}
      <p>${t('empty.noroot.p')}</p></div>`;
  }
  if (health.archived > 0) {
    return html`<div class="empty"><h2>${t('empty.archived.h', { n: health.archived })}</h2><p>${t('empty.archived.p')}</p>
      ${!isSnapshot && html`<p><a href="#/archive">${t('archive.open')}</a></p>`}</div>`;
  }
  return html`<div class="empty"><h2>${t('empty.h')}</h2><p>${t('empty.p')}</p></div>`;
}

const Legend = () => html`<p class="rack-legend">
  <span class="sr">${t('legend.h')}</span>
  <span><span class="flag is-hold">△</span>${t('ev.stale')}</span>
  <span><span class="flag is-hold"><${Icon} name="unchecked" /></span>${t('ev.none')}</span>
  <span><span class="flag is-hold">?</span>${t('ev.unclear')}</span>
  <span><span class="flag is-hold">✎</span>${t('legend.directive')}</span>
</p>`;

/** @param {{sessions:object[], selectedId?:string, now:number, health:object|null}} props */
export function Rack({ sessions, selectedId, now, health }) {
  if (!sessions.length) return html`<${Empty} health=${health} />`;
  return html`<nav aria-label=${t('rack.label')}>
    ${BAYS.map((state) => html`<${Bay} key=${state} state=${state} sessions=${sessions.filter((s) => s.status.state === state)} selectedId=${selectedId} now=${now} />`)}
    <${Legend} />
  </nav>`;
}
