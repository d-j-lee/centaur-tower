// Fleet timeline: one lane per session on a shared clock, so "who was doing what, when" is one glance.
import { html, cx, useEffect, useState } from './lib.js';
import { t } from './i18n.js';
import { clock } from './format.js';
import { api } from './api.js';

function Lane({ lane, since, now }) {
  const span = now - since;
  const x = (ts) => `${Math.max(0, Math.min(100, ((ts - since) / span) * 100))}%`;
  const w = (a, b) => `${Math.max(0.3, ((Math.min(b, now) - Math.max(a, since)) / span) * 100)}%`;
  return html`<a class=${`lane st-${lane.state}`} href=${`#/s/${lane.id}`} title=${lane.title}>
    <span class="lane-name"><b>${lane.project}</b> ${lane.name || ''}</span>
    <span class="lane-track">
      ${lane.turns.filter((u) => u.end >= since && u.start !== null).map((u) => html`<i class=${cx('lane-bar', u.state === 'open' && 'is-open')} style=${`left:${x(u.start)};width:${w(u.start, u.state === 'open' && lane.state === 'working' ? now : u.end)}`}></i>`)}
      ${lane.compactions.filter((ts) => ts >= since).map((ts) => html`<i class="lane-cut" style=${`left:${x(ts)}`}></i>`)}
      ${lane.errors.filter((ts) => ts >= since).map((ts) => html`<i class="lane-err" style=${`left:${x(ts)}`}></i>`)}
      ${lane.prompts.filter((ts) => ts >= since).map((ts) => html`<i class="lane-mark" style=${`left:${x(ts)}`}></i>`)}
    </span>
  </a>`;
}

export function Lanes({ data, limit }) {
  if (!data || !data.lanes.length) return html`<p class="muted">${t('tl.empty')}</p>`;
  const { since, now } = data;
  const lanes = limit ? data.lanes.slice(0, limit) : data.lanes;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => clock(since + (now - since) * f));
  return html`<div class="lanes">
    ${lanes.map((lane) => html`<${Lane} key=${lane.id} lane=${lane} since=${since} now=${now} />`)}
    <div class="lane-axis"><div></div><div>${ticks.map((label) => html`<span>${label}</span>`)}</div></div>
  </div>
  <div class="legend">
    <span><i class="lane-bar" style="position:static;width:18px;height:8px;background:var(--pencil)"></i>${t('tl.legend.turn')}</span>
    <span><i class="lane-mark" style="position:static;height:12px"></i>${t('tl.legend.prompt')}</span>
    <span><i class="lane-err" style="position:static;margin:0 5px 0 2px"></i>${t('tl.legend.error')}</span>
    <span><i class="lane-cut" style="position:static;height:12px"></i>${t('tl.legend.compact')}</span>
  </div>`;
}

export function TimelineView({ stamp }) {
  const [hours, setHours] = useState(6);
  const [data, setData] = useState(null);
  useEffect(() => { let on = true; api.timeline(hours).then((d) => on && setData(d)).catch(() => on && setData({ lanes: [] })); return () => { on = false; }; }, [hours, stamp]);
  return html`<div>
    <div class="section-head" style="margin-top:0"><h1 style="font-size:21px">${t('tl.h')}</h1>
      <span style="margin-left:auto;display:flex;gap:4px">${[1, 6, 24, 72].map((h) => html`<button class="ghost" aria-pressed=${hours === h} onClick=${() => setHours(h)}>${t('tl.range', { h })}</button>`)}</span>
    </div>
    <${Lanes} data=${data} />
  </div>`;
}
