// App shell: routing, live updates, keyboard, and the two-pane layout (rack on the left, briefing or deck on the right).
import { html, render, cx, store, useCallback, useEffect, useRef, useState } from './lib.js';
import { getLang, setLang, t } from './i18n.js';
import { clock } from './format.js';
import { api, isSnapshot, snapshotMeta, subscribe } from './api.js';
import { Rack } from './rack.js';
import { Briefing } from './briefing.js';
import { AgentDeck, Deck } from './deck.js';
import { TimelineView } from './timeline.js';

const STATES = ['needs_you', 'working', 'your_turn', 'idle'];

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (parts[0] === 's' && parts[1]) return { view: 'session', id: parts[1], agentId: parts[2] === 'a' ? parts[3] : null };
  if (parts[0] === 'timeline') return { view: 'timeline' };
  if (parts[0] === 'search' && parts[1]) return { view: 'search', q: parts.slice(1).join('/') };
  return { view: 'home' };
}

function RawDrawer({ raw, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    api.raw(raw.id, raw.from, raw.to, raw.agentId).then((r) => on && setRows(r)).catch((e) => on && setError(isSnapshot ? t('raw.snapshot') : e.message));
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => { on = false; window.removeEventListener('keydown', key); };
  }, [raw]);
  return html`<div class="drawer-back" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <aside class="drawer" role="dialog" aria-label=${t('raw.h')}>
      <div class="drawer-head"><h2>${t('raw.h')}</h2><span class="muted">${raw.from === raw.to ? t('raw.line', { n: raw.from + 1 }) : `${raw.from + 1}–${raw.to + 1}`}</span><button class="btn is-small" style="margin-left:auto" onClick=${onClose}>${t('act.close')}</button></div>
      <div class="drawer-body">
        ${error && html`<p class="muted">${error}</p>`}
        ${rows && rows.map((r) => html`<div class="raw" key=${r.line}><div class="raw-head"><span>${t('raw.line', { n: r.line + 1 })}</span><span>${r.record.type}</span><span>${r.record.timestamp || ''}</span></div><pre>${JSON.stringify(r.record, null, 2)}</pre></div>`)}
      </div>
    </aside>
  </div>`;
}

function SearchResults({ q }) {
  const [hits, setHits] = useState(null);
  useEffect(() => { let on = true; api.search(q).then((h) => on && setHits(h)).catch(() => on && setHits([])); return () => { on = false; }; }, [q]);
  if (!hits) return null;
  return html`<div><h1 style="font-size:19px;margin-bottom:12px">${t('search.h', { q, n: hits.length })}</h1>
    ${hits.length ? html`<div class="results">${hits.map((h) => html`<a class="result" href=${`#/s/${h.id}`}><small><b>${h.project}</b> · ${h.title} · ${clock(h.ts, true)}</small>${h.excerpt}</a>`)}</div>` : html`<p class="muted">${t('search.none')}</p>`}</div>`;
}

function App() {
  const [route, setRoute] = useState(parseRoute());
  const [overview, setOverview] = useState(null);
  const [health, setHealth] = useState(null);
  const [timeline, setTimeline] = useState(null);
  const [detail, setDetail] = useState(null);
  const [agent, setAgent] = useState(null);
  const [error, setError] = useState(null);
  const [online, setOnline] = useState(isSnapshot);
  const [now, setNow] = useState(Date.now());
  const [raw, setRaw] = useState(null);
  const [lang, setLangState] = useState(getLang());
  const [stamp, setStamp] = useState(0);
  const routeRef = useRef(route);
  routeRef.current = route;
  const searchRef = useRef(null);

  const loadOverview = useCallback(async () => {
    try {
      const o = await api.overview();
      setOverview(o); setError(null); setNow(isSnapshot ? o.generatedAt : Date.now()); setStamp((n) => n + 1);
      api.health().then(setHealth).catch(() => {});
      api.timeline(3).then(setTimeline).catch(() => {});
    } catch (e) { setError(e); }
  }, []);

  const loadDetail = useCallback(async () => {
    const r = routeRef.current;
    if (r.view !== 'session') { setDetail(null); setAgent(null); return; }
    try {
      const d = await api.session(r.id);
      if (routeRef.current.id !== r.id) return;
      setDetail(d);
      setAgent(r.agentId ? await api.agent(r.id, r.agentId) : null);
    } catch (e) { setDetail({ missing: true, id: r.id }); }
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { loadDetail(); document.querySelector('.deck-pane')?.scrollTo?.(0, 0); }, [route.view, route.id, route.agentId]);

  useEffect(() => {
    loadOverview();
    let timer = null;
    const unsubscribe = subscribe((ev) => {
      clearTimeout(timer);
      timer = setTimeout(() => { loadOverview(); if (ev.type === 'tick' || !ev.ids || ev.ids.includes(routeRef.current.id)) loadDetail(); }, 250);
    }, setOnline);
    const poll = isSnapshot ? null : setInterval(() => { setNow(Date.now()); }, 15000);
    const presence = () => { if (!isSnapshot && document.visibilityState === 'visible') api.presence().catch(() => {}); };
    presence();
    const beat = isSnapshot ? null : setInterval(presence, 10000);
    document.addEventListener('visibilitychange', presence);
    return () => { unsubscribe(); clearInterval(poll); clearInterval(beat); clearTimeout(timer); document.removeEventListener('visibilitychange', presence); };
  }, []);

  const sessions = overview ? overview.sessions : [];
  const needs = sessions.filter((s) => s.status.state === 'needs_you').length;
  useEffect(() => { document.title = `${needs ? `(${needs}) ` : ''}Centaur Tower`; }, [needs]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.target.matches('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === 'Escape') location.hash = '#/';
      else if (e.key === 't') location.hash = '#/timeline';
      else if (e.key === 'j' || e.key === 'k') {
        const order = STATES.flatMap((st) => sessions.filter((s) => s.status.state === st)).map((s) => s.id);
        if (!order.length) return;
        const at = order.indexOf(routeRef.current.id);
        const next = order[Math.max(0, Math.min(order.length - 1, at === -1 ? 0 : at + (e.key === 'j' ? 1 : -1)))];
        location.hash = `#/s/${next}`;
        document.querySelector(`[data-session="${next}"]`)?.scrollIntoView?.({ block: 'nearest' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessions]);

  const refresh = () => { loadOverview(); loadDetail(); };
  const decide = async (id, decision, note) => { await api.decide(id, decision, note); refresh(); };
  const toggleLang = () => { const next = lang === 'ko' ? 'en' : 'ko'; setLang(next); store('centaur.lang', next); setLangState(next); };
  const toggleTheme = () => {
    const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'light' : 'dark';
    store('centaur.theme', dark ? 'light' : 'dark');
  };

  if (error && !overview) {
    return html`<div class="empty" style="margin:12vh auto"><h2>Centaur Tower</h2><p>${error.status === 401 ? t('err.locked') : t('err.load', { m: error.message })}</p></div>`;
  }
  if (!overview) return null;

  const selected = route.view === 'session';
  let pane;
  if (route.view === 'timeline') pane = html`<${TimelineView} stamp=${stamp} />`;
  else if (route.view === 'search') pane = html`<${SearchResults} q=${route.q} />`;
  else if (selected && detail && detail.missing) pane = html`<div class="empty"><h2>${t('err.gone')}</h2><a class="ghost" href="#/">${t('act.back')}</a></div>`;
  else if (selected && route.agentId && agent) pane = html`<${AgentDeck} a=${agent} parentId=${route.id} onRaw=${(from, to) => setRaw({ id: route.id, agentId: route.agentId, from, to })} />`;
  else if (selected && detail && detail.id === route.id) pane = html`<${Deck} d=${detail} now=${now} onChanged=${refresh} onDecide=${decide} onRaw=${(from, to) => setRaw({ id: route.id, from, to })} />`;
  else if (!selected) pane = html`<${Briefing} overview=${overview} health=${health} timeline=${timeline} now=${now} onDecide=${decide} onAckPolicy=${() => api.ackPolicy().then(refresh)} />`;

  return html`<div class="app" key=${lang}>
    <header class="top">
      <a class="brand" href="#/">Centaur <span>Tower</span></a>
      <div class="tally">${STATES.map((st) => html`<span class=${`st-${st}`}><i class="dot"></i><b>${sessions.filter((s) => s.status.state === st).length}</b>${t(`state.${st}`)}</span>`)}</div>
      <div class="top-tools">
        ${!isSnapshot && html`<input ref=${searchRef} class="search" type="search" placeholder=${t('nav.search')} onKeyDown=${(e) => { if (e.key === 'Enter' && e.target.value.trim()) location.hash = `#/search/${encodeURIComponent(e.target.value.trim())}`; }} />`}
        <a class="ghost" href="#/" aria-pressed=${route.view === 'home'}>${t('nav.board')}</a>
        <a class="ghost" href="#/timeline" aria-pressed=${route.view === 'timeline'}>${t('nav.timeline')}</a>
        <button class="ghost" onClick=${toggleTheme} title=${t('nav.theme')} aria-label=${t('nav.theme')}><svg viewBox="0 0 16 16" width="14" height="14" style="vertical-align:-2px" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" /></svg></button>
        <button class="ghost" onClick=${toggleLang}>${t('nav.lang')}</button>
        <span class=${cx('live', !online && 'is-off')} title=${isSnapshot ? '' : t('watch.tip')}><i></i>${isSnapshot ? t('live.snapshot') : online ? t('live.on') : t('live.off')}</span>
      </div>
    </header>
    <div style="display:grid;grid-template-rows:auto 1fr;min-height:0">
      ${isSnapshot ? html`<div class="banner">${t('snapshot.banner', { at: clock(snapshotMeta.generatedAt, true) })}</div>` : html`<div></div>`}
      <div class=${cx('layout', selected && 'has-selection')}>
        <div class="rack-pane"><${Rack} sessions=${sessions} selectedId=${route.id} now=${now} /></div>
        <main class="deck-pane">${pane}</main>
      </div>
    </div>
    ${raw && html`<${RawDrawer} raw=${raw} onClose=${() => setRaw(null)} />`}
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
