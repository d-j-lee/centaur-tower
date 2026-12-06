// Fleet timeline: one lane per session on a shared clock, so "who was doing what, when" is one glance.
import { html, cx, useEffect, useState } from './lib.js';
import { t } from './i18n.js';
import { clock, explain, legibleText, monthDay } from './format.js';
import { api, isSnapshot } from './api.js';
import { sessionHash } from './route.js';
import { SessionName } from './rack.js';

const HOUR = 3_600_000;
const RANGES = [1, 6, 24, 72];

/**
 * How many hours a timeline answer covers: what the tower says it used, or else the span of the data.
 * @param {{hours?:number, since?:number, now?:number}|null} data
 * @returns {number|null} null while nothing has been loaded
 */
export function spanHours(data) {
  if (!data) return null;
  if (Number.isFinite(data.hours)) return data.hours;
  return Number.isFinite(data.since) && Number.isFinite(data.now) ? Math.max(1, Math.round((data.now - data.since) / HOUR)) : null;
}

function Lane({ lane, row, since, now }) {
  const span = now - since;
  const x = (ts) => `${Math.max(0, Math.min(100, ((ts - since) / span) * 100))}%`;
  const w = (a, b) => `${Math.max(0.3, ((Math.min(b, now) - Math.max(a, since)) / span) * 100)}%`;
  // A lane names its session as every surface does (UI-7: the board row's label, the project second; a lane whose session
  // the board does not list, by its project and name) in someone's own words; its title is a first prompt, which may be
  // a command typed there: every hidden character in them is marked.
  return html`<a class=${`lane st-${lane.state}`} href=${sessionHash(lane.id)} title=${lane.title ? legibleText(lane.title) : lane.title} translate=${false}>
    <span class="lane-name"><${SessionName} s=${row ?? { project: lane.project, name: lane.name }} /></span>
    <span class="lane-track">
      ${lane.turns.filter((u) => u.end >= since && u.start !== null).map((u) => html`<i class=${cx('lane-bar', u.state === 'open' && 'is-open')} style=${`left:${x(u.start)};width:${w(u.start, u.state === 'open' && lane.state === 'working' ? now : u.end)}`}></i>`)}
      ${lane.compactions.filter((ts) => ts >= since).map((ts) => html`<i class="lane-cut" style=${`left:${x(ts)}`}></i>`)}
      ${lane.errors.filter((ts) => ts >= since).map((ts) => html`<i class="lane-err" style=${`left:${x(ts)}`}></i>`)}
      ${lane.prompts.filter((ts) => ts >= since).map((ts) => html`<i class="lane-mark" style=${`left:${x(ts)}`}></i>`)}
    </span>
  </a>`;
}

export function Lanes({ data, limit, sessions = [] }) {
  if (!data || !data.lanes.length) return html`<p class="muted">${t('tl.empty')}</p>`;
  const { since, now } = data;
  const lanes = limit ? data.lanes.slice(0, limit) : data.lanes;
  // From a day up the same time of day comes round again, so a tick without its date says nothing.
  const dated = now - since >= 24 * HOUR;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => since + (now - since) * f);
  return html`<div class="lanes">
    ${lanes.map((lane) => html`<${Lane} key=${lane.id} lane=${lane} row=${sessions.find((s) => s.id === lane.id)} since=${since} now=${now} />`)}
    <div class="lane-axis"><div></div><div>${ticks.map((ts) => html`<span class="tick">${dated && html`<span>${monthDay(ts)}</span>`}<span>${clock(ts)}</span></span>`)}</div></div>
  </div>
  <div class="legend">
    <span><i class="lane-bar" style="position:static;width:18px;height:8px;background:var(--pencil)"></i>${t('tl.legend.turn')}</span>
    <span><i class="lane-mark" style="position:static;height:12px"></i>${t('tl.legend.prompt')}</span>
    <span><i class="lane-err" style="position:static;margin:0 5px 0 2px"></i>${t('tl.legend.error')}</span>
    <span><i class="lane-cut" style="position:static;height:12px"></i>${t('tl.legend.compact')}</span>
  </div>`;
}

export function TimelineView({ stamp, sessions }) {
  const [hours, setHours] = useState(6);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  // A refresh that fails keeps the lanes already drawn. A first load that fails has none to keep, and
  // says that it failed: "no session was active" would be a statement about the fleet, and nothing is known about it.
  useEffect(() => {
    let on = true;
    api.timeline(hours).then((d) => { if (on) { setData(d); setError(''); } }).catch((e) => on && setError(t('tl.err', { why: explain(e) })));
    return () => { on = false; };
  }, [hours, stamp]);
  const span = spanHours(data);
  return html`<div>
    <div class="section-head" style="margin-top:0"><h1 class="pane-h">${t('tl.h')}</h1>
      ${isSnapshot
        // A snapshot holds the one range it was exported with: there is nothing to switch to.
        ? html`<span class="muted">${span ? t('brief.timeline', { h: span }) : ''}</span>`
        : html`<span class="tl-ranges">${RANGES.map((h) => html`<button class="ghost" aria-pressed=${hours === h} onClick=${() => setHours(h)}>${t('tl.range', { h })}</button>`)}</span>`}
    </div>
    ${error && !data ? html`<p class="form-error" role="alert">${error}</p>` : html`<${Lanes} data=${data} sessions=${sessions} />`}
  </div>`;
}
