// App shell: routing, live updates, keyboard, and the layout — requests at the gate on top, the
// rack on the left, briefing or deck on the right.
import { html, render, cx, store, useCallback, useEffect, useRef, useState } from './lib.js';
import { getLang, setLang, t } from './i18n.js';
import { clock, explain } from './format.js';
import { api, isSnapshot, snapshotMeta, subscribe, writesOutFrom } from './api.js';
import { Rack } from './rack.js';
import { Briefing } from './briefing.js';
import { ApprovalDock } from './approvals.js';
import { AgentDeck, Deck } from './deck.js';
import { TimelineView } from './timeline.js';
import { ArchiveView, SearchResults } from './panes.js';
import { RawDrawer } from './drawer.js';
import { currentRoute, navigate, onRoute, sessionHash } from './route.js';

const STATES = ['needs_you', 'working', 'your_turn', 'idle'];
const KEPT_DECKS = 8;
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

// What the focus last fell from to the page (nothing in focus after it), until something takes the focus again.
// A button busy with what the human asked switches itself off, and the focus falls from it.
let fell = null;
document.addEventListener('focusout', (e) => { fell = e.relatedTarget ? null : e.target; });
document.addEventListener('focusin', () => { fell = null; });

// The keys that scroll, and what the mouse last went down on: with nothing in focus, the browser sends those
// keys to its scroller. A press puts the focus where the browser puts it — the deck pane takes the focus only
// for those keys (below), and a click must not find it focusable and leave the focus there. A press that lands
// on no content (the window's scroll bar, whose press goes to the root element, or one sent to the document
// itself) moves no focus, and changes nothing here either.
const SCROLLS = [' ', 'PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'End', 'Home'];
let pressed = null;
document.addEventListener('mousedown', (e) => {
  if (!(e.target instanceof Element) || e.target === document.documentElement) return;
  pressed = e.target;
  document.querySelector('.deck-pane')?.removeAttribute('tabindex');
}, true);

/**
 * Keys are text right now (focus is in a field), a dialog owns the keyboard, or a write the human started is
 * still out and the focus is on the control that started it, or fell from it to the page: the single-key
 * shortcuts stand down. The keys typed then were meant for that control, from the click on: the stand-down
 * begins with the request and ends with its answer or its failure, online or not. (Only a control that
 * switches itself off while its write is out counts: Seen and Acknowledge stay on, with the focus on them,
 * and the keys stay the page's — see api.js.)
 */
const keysAreTaken = (target) => !!target?.closest?.(EDITABLE) || !!document.querySelector('[aria-modal="true"]')
  || writesOutFrom().some((from) => target === from || (target === document.body && fell === from));
const deckKey = (route) => `${route.id}/${route.agentId ?? ''}`;

/** Scrolls the rack, and nothing else, so that this strip is inside the window. */
function intoRack(strip) {
  const pane = strip?.closest('.rack-pane');
  if (!pane) return;
  const box = strip.getBoundingClientRect();
  const view = pane.getBoundingClientRect();
  const below = box.bottom - Math.min(view.bottom, window.innerHeight);
  const above = Math.max(view.top, 0) - box.top;
  pane.scrollTop += below > 0 ? below : above > 0 ? -above : 0;
}

function App() {
  const [route, setRoute] = useState(currentRoute());
  const [overview, setOverview] = useState(null);
  const [health, setHealth] = useState(null);
  const [timeline, setTimeline] = useState(null);
  const [detail, setDetail] = useState(null);
  const [agent, setAgent] = useState(null);
  const [error, setError] = useState(null);
  // connecting → live ⇄ down; locked once the tower no longer knows this page's token
  const [link, setLink] = useState(isSnapshot ? 'snapshot' : 'connecting');
  const [unanswered, setUnanswered] = useState(false);   // a request got no answer although the stream has not noticed yet
  const [updatedAt, setUpdatedAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [raw, setRaw] = useState(null);
  const [lang, setLangState] = useState(getLang());
  const [stamp, setStamp] = useState(0);
  const routeRef = useRef(route);
  routeRef.current = route;
  const overviewRef = useRef(overview);
  overviewRef.current = overview;
  const linkRef = useRef(link);
  const searchRef = useRef(null);
  const deckRef = useRef(null);
  const routed = useRef(false);        // false until the first route has been drawn: only a change of route moves the page
  const decks = useRef(new Map());     // the last known deck of each session opened, for when the tower stops answering
  const joined = useRef(new Set());    // sessions the board was re-read for after they were opened from the archive

  /** Locked is final for this page load: only a new link (and the reload it brings) leads out of it. */
  const moveLink = (state) => {
    if (linkRef.current === 'locked') return;
    linkRef.current = state;
    setLink(state);
  };
  /** What a failed request says about the tower itself. */
  const noteFailure = (e) => {
    if (e.status === 401) moveLink('locked');
    else if (e.status === 0) setUnanswered(true);
  };

  const loadOverview = useCallback(async () => {
    try {
      const o = await api.overview();
      setOverview(o); setError(null); setUnanswered(false); setNow(isSnapshot ? o.generatedAt : Date.now()); setUpdatedAt(Date.now()); setStamp((n) => n + 1);
      // false: asked and not answered — unlike null, which is "not asked yet"
      api.health().then(setHealth).catch(() => setHealth((h) => h || false));
      api.timeline(3).then(setTimeline).catch(() => {});
    } catch (e) { setError(e); noteFailure(e); }
  }, []);

  const loadDetail = useCallback(async () => {
    const r = routeRef.current;
    if (r.view !== 'session') { setDetail(null); setAgent(null); return; }
    const key = deckKey(r);
    const stillHere = () => routeRef.current.view === 'session' && deckKey(routeRef.current) === key;
    try {
      const d = await api.session(r.id);
      const a = r.agentId ? await api.agent(r.id, r.agentId) : null;
      decks.current.delete(key); decks.current.set(key, { d, a });
      if (decks.current.size > KEPT_DECKS) decks.current.delete(decks.current.keys().next().value);
      if (!stillHere()) return;
      setDetail(d); setAgent(a); setUnanswered(false);
      // A session opened from the archive joins the board, and nothing announces that: ask once.
      if (!overviewRef.current?.sessions.some((s) => s.id === d.id) && !joined.current.has(d.id)) { joined.current.add(d.id); loadOverview(); }
    } catch (e) {
      noteFailure(e);
      if (!stillHere() || e.status === 401) return;
      // Only the tower saying so makes a session "not found". No answer means it cannot be loaded
      // now: what was last known of it stays on screen, if it was ever opened.
      const kept = e.status === 404 ? null : decks.current.get(key);
      setDetail(kept ? kept.d : { id: r.id, [e.status === 404 ? 'missing' : 'unloaded']: true });
      setAgent(kept ? kept.a : null);
    }
  }, []);

  // The raw-record drawer shows a record of the session it was opened from: another route (Back, Forward, an
  // address typed into the tab) closes it with the change. An address that changed between the first draw and
  // this subscription was announced to no one here: the route the page holds gives way to it.
  useEffect(() => {
    const unsubscribe = onRoute((next) => { setRaw(null); setRoute(next); });
    if (currentRoute().hash !== routeRef.current.hash) setRoute(currentRoute());
    return unsubscribe;
  }, []);
  useEffect(() => {
    loadDetail();
    // The document is what scrolls: another view or another session starts at its top. (The raw-record
    // drawer and live updates are not part of the route, so neither moves the page.) The rack scrolls by
    // itself: the strip of the session now open is brought into sight there — after the page has gone to
    // its top, which would undo it where the end of the rack is below the window.
    if (routed.current) {
      window.scrollTo(0, 0);
      document.querySelector('.strip.is-selected')?.scrollIntoView?.({ block: 'nearest' });
    }
    routed.current = true;
  }, [route.view, route.id, route.agentId]);

  // A page loaded on a session's address: once the rack is first drawn, the strip of that session is brought
  // into sight there. Only the rack moves; the page stays at its top, as on any first draw.
  const boarded = !!overview;
  useEffect(() => { if (boarded) intoRack(document.querySelector('.strip.is-selected')); }, [boarded]);

  useEffect(() => {
    loadOverview();
    let timer = null;
    // The page waits a moment for more news, then reads once — for every session it heard of meanwhile
    // (null: news that names no session, which may be about any).
    let heard = new Set();
    const unsubscribe = subscribe((ev) => {
      clearTimeout(timer);
      heard = !heard || ev.type === 'tick' || !ev.ids ? null : new Set([...heard, ...ev.ids]);
      timer = setTimeout(() => {
        const ids = heard;
        heard = new Set();
        loadOverview();
        if (!ids || ids.has(routeRef.current.id)) loadDetail();
      }, 250);
    }, (state) => {
      // Back after a gap: whatever happened meanwhile was never announced to this page.
      if (state === 'live' && linkRef.current === 'down') { loadOverview(); loadDetail(); }
      moveLink(state);
    });
    const poll = isSnapshot ? null : setInterval(() => { setNow(Date.now()); }, 15000);
    const presence = () => { if (!isSnapshot && linkRef.current !== 'locked' && document.visibilityState === 'visible') api.presence().catch(() => {}); };
    presence();
    const beat = isSnapshot ? null : setInterval(presence, 10000);
    document.addEventListener('visibilitychange', presence);
    return () => { unsubscribe(); clearInterval(poll); clearInterval(beat); clearTimeout(timer); document.removeEventListener('visibilitychange', presence); };
  }, []);

  const locked = link === 'locked';
  const sessions = overview ? overview.sessions : [];
  const needs = sessions.filter((s) => s.status.state === 'needs_you').length;
  useEffect(() => { document.title = `${needs && !locked ? `(${needs}) ` : ''}Centaur Tower`; }, [needs, locked]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || keysAreTaken(e.target)) return;
      // After a click in the rack, a key that scrolls would scroll the rack, which scrolls by itself: the browser
      // sends it to the strip or button the click focused, or with nothing in focus to what the mouse pressed.
      // It is the deck's: the deck pane takes the focus for it, and only for it. (Space on a button presses it.)
      if (deckRef.current && SCROLLS.includes(e.key) && !(e.key === ' ' && e.target.closest?.('button')) && pressed?.closest('.rack-pane')
        && (e.target === document.body || e.target.closest?.('.rack-pane'))) {
        deckRef.current.tabIndex = -1;
        deckRef.current.focus({ preventScroll: true });
      }
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === 'Escape') navigate('#/');
      else if (e.key === 't') navigate('#/timeline');
      else if (e.key === 'j' || e.key === 'k') {
        // Through the strips the rack shows, in its order: a session folded away has no strip to mark.
        // The strip is the element itself, never one looked up by a selector built from its id: an id is a
        // file name, and a quote or a backslash in it would be read as the selector's own syntax.
        const strips = [...document.querySelectorAll('.rack-pane a.strip')];
        const order = strips.map((el) => el.dataset.session);
        if (!order.length) return;
        const at = order.indexOf(routeRef.current.id);
        const to = Math.max(0, Math.min(order.length - 1, at === -1 ? 0 : at + (e.key === 'j' ? 1 : -1)));
        const next = order[to];
        // A strip that has the focus hands it on to the strip of the session now open: its ring, and the Enter
        // pressed on it, go with the deck. The page does not move for that. Focus anywhere else stays there.
        if (next !== routeRef.current.id && e.target.closest?.('.rack-pane a.strip')) strips[to].focus({ preventScroll: true });
        navigate(sessionHash(next));
        strips[to].scrollIntoView?.({ block: 'nearest' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refresh = () => { loadOverview(); loadDetail(); };
  // Whatever the tower answered, the board is asked again: a refusal means the board is not what this page thought.
  const decide = async (id, decision, note) => { try { await api.decide(id, decision, note); } finally { refresh(); } };
  const toggleLang = () => { const next = lang === 'ko' ? 'en' : 'ko'; setLang(next); store('centaur.lang', next); setLangState(next); };
  const toggleTheme = () => {
    const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'light' : 'dark';
    store('centaur.theme', dark ? 'light' : 'dark');
  };

  if (locked) {
    // Also when a board is on screen: it belongs to a tower run that is over, and its controls would do nothing.
    return html`<div class="empty locked" style="margin:12vh auto"><h2>Centaur Tower</h2><p>${t(overview ? 'err.restarted' : 'err.locked')}</p><p>${t('err.locked.how')}</p></div>`;
  }
  if (error && !overview) {
    return html`<div class="empty" style="margin:12vh auto"><h2>Centaur Tower</h2><p>${t('err.load', { m: explain(error) })}</p></div>`;
  }
  if (!overview) return null;

  // The tower is not answering: the board is the last known state, and nothing that writes is offered.
  const offline = !isSnapshot && (link === 'down' || unanswered);
  const selected = route.view === 'session';
  const mine = selected && detail && detail.id === route.id ? detail : null;
  const onRaw = isSnapshot ? null : (from, to) => setRaw({ id: route.id, agentId: route.agentId, from, to });
  let pane;
  if (route.view === 'timeline') pane = html`<${TimelineView} stamp=${stamp} />`;
  else if (route.view === 'search') pane = html`<${SearchResults} q=${route.q} />`;
  else if (route.view === 'archive') pane = html`<${ArchiveView} now=${now} />`;
  else if (mine && mine.missing) pane = html`<div class="empty"><h2>${t('err.gone')}</h2><a class="ghost" href="#/">${t('act.back')}</a></div>`;
  else if (mine && mine.unloaded) pane = html`<div class="empty"><h2>${t('err.unloaded.h')}</h2><p>${t('err.unloaded.p')}</p><a class="ghost" href="#/">${t('act.back')}</a></div>`;
  else if (mine && route.agentId && agent && agent.agentId === route.agentId) pane = html`<${AgentDeck} a=${agent} parentId=${route.id} onRaw=${onRaw} />`;
  // Keyed by session: a draft typed for one session must not follow the human into another.
  else if (mine) pane = html`<${Deck} key=${mine.id} d=${mine} now=${now} offline=${offline} onChanged=${refresh} onRaw=${onRaw} />`;
  else if (!selected) pane = html`<${Briefing} overview=${overview} health=${health} timeline=${timeline} now=${now} offline=${offline} onAckPolicy=${() => api.ackPolicy().then(refresh).catch(noteFailure)} />`;

  return html`<div class="app" key=${lang}>
    <header class="top">
      <a class="brand" href="#/">Centaur <span>Tower</span></a>
      <div class="tally">${STATES.map((st) => html`<span class=${`st-${st}`}><i class="dot"></i><b>${sessions.filter((s) => s.status.state === st).length}</b>${t(`state.${st}`)}</span>`)}</div>
      <div class="top-tools">
        ${!isSnapshot && html`<input ref=${searchRef} class="search" type="search" placeholder=${t('nav.search')} aria-label=${t('nav.search')} onKeyDown=${(e) => { if (e.key === 'Enter' && e.target.value.trim()) navigate(`#/search/${encodeURIComponent(e.target.value.trim())}`); }} />`}
        <a class="ghost" href="#/" aria-pressed=${route.view === 'home'}>${t('nav.board')}</a>
        <a class="ghost" href="#/timeline" aria-pressed=${route.view === 'timeline'}>${t('nav.timeline')}</a>
        <button class="ghost" onClick=${toggleTheme} title=${t('nav.theme')} aria-label=${t('nav.theme')}><svg viewBox="0 0 16 16" width="14" height="14" style="vertical-align:-2px" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" /></svg></button>
        <button class="ghost" onClick=${toggleLang} lang=${lang === 'ko' ? 'en' : 'ko'} translate=${false}>${t('nav.lang')}</button>
        <span class=${cx('live', link === 'down' && 'is-off')} title=${isSnapshot ? '' : t('watch.tip')}><i></i>${isSnapshot ? t('live.snapshot') : link === 'live' ? t('live.on') : link === 'down' ? t('live.off') : t('live.connecting')}</span>
      </div>
    </header>
    <div class="shell">
      ${isSnapshot && html`<div class="banner">${t('snapshot.banner', { at: clock(snapshotMeta.generatedAt, true) })}</div>`}
      ${offline && html`<div class="banner is-offline" role="status">${t('offline.banner', { at: clock(updatedAt, true) })}</div>`}
      <${ApprovalDock} approvals=${overview.approvals} sessions=${sessions} now=${now} offline=${offline} onDecide=${decide} />
      <div class=${cx('layout', selected && 'has-selection')}>
        <div class="rack-pane"><${Rack} sessions=${sessions} selectedId=${route.id} now=${now} health=${health} /></div>
        <main class="deck-pane" ref=${deckRef}>${pane}</main>
      </div>
    </div>
    ${raw && html`<${RawDrawer} raw=${raw} onClose=${() => setRaw(null)} />`}
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
