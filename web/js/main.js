// App shell: routing, live updates, keyboard, and the layout — requests at the gate on top, the
// rack on the left, briefing or deck in the middle, and beside a deck the rail of what is caught.
// The width of the window picks the layout (xl ≥ 1600, l ≥ 1200, m ≥ 981, s below): the rail is docked
// on a wide window and a drawer on a narrower one.
import { html, render, cx, store, useCallback, useEffect, useRef, useState } from './lib.js';
import { getLang, setLang, t, tOr } from './i18n.js';
import { clock, explain, legibleText, lockedKeys } from './format.js';
import { api, boardOutdated, isSnapshot, mergeLite, mergeOverview, snapshotMeta, subscribe, writesOutFrom } from './api.js';
import { Pieces, Rack, ReadGuide, nextUnseen, urgentOf } from './rack.js';
import { STATE_GLYPH, accountLines, bandHead } from './words.js';
import { Briefing } from './briefing.js';
import { ApprovalDock, SkippedBanner, UnfoundBanner, gaveBackOf, lookAtBand } from './approvals.js';
import { AgentDeck, Deck } from './deck.js';
import { TimelineView } from './timeline.js';
import { ArchiveView, SearchResults } from './panes.js';
import { RawDrawer } from './drawer.js';
import { TouchDeck } from './touch.js';
import { currentRoute, navigate, onRoute, sessionHash } from './route.js';
import { keyOf } from './keys.js';
import { Rail } from './pending.js';
import { UnsentTexts, answerPolicyIs, launchIs } from './notes.js';
import { FleetJobs } from './jobs.js';
import { ClientsSheet, alarmWords, heardAlarm, alarmsShown } from './clients.js';
import { useModal } from './modal.js';
import { freshNeeds, notify, notifyState, presenceOf } from './notify.js';
import { showFavicon } from './favicon.js';
import { FACES_KEY, ViewMenu, facesOnFrom, keepSameComputer, sameComputerKept } from './view.js';
import { systemOf } from './deeplink.js';
import { CHIP_WORD_PX, DeclareSheet, PilotChip, RestartBanner, inheritOf, journalBanners, journalBreak, offRefusal, refilled, scopeWords } from './pilot.js';

const STATES = ['needs_you', 'working', 'your_turn', 'idle'];
const KEPT_DECKS = 8;
/** Every this many ticks of the stream (15 s each), the page reads the whole board, the open deck and the tower's health again. */
const SLOW_TICKS = 4;
/** How long after a direction card's write the page waits for the tower's news of it before it reads the directions itself. */
const ECHO_MS = 1000;
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
/**
 * The page's keys, in the order the key sheet lists them (none of them decides anything: D19). X opens the stop place's
 * confirm (D85), beside x, which unfolds the markdown (C21); the stop is that place's second press. The cockpit's stop is
 * X too (src/core/keymap.js).
 */
export const KEYS = [['/', 'search'], ['Esc', 'esc'], ['0', 'urgent'], ['u', 'unseen'], ['c', 'seen'], ['t', 'timeline'], ['j', 'next'], ['k', 'prev'], ['?', 'keys'], ['\\', 'rail'], ['1–6', 'tabs'],
  ['[', 'turnPrev'], [']', 'turnNext'], ['{', 'humanPrev'], ['}', 'humanNext'], ['h', 'humanOnly'], ['o', 'phases'], ['O', 'steps'], ['D', 'ledger'],
  ['i', 'info'], ['n', 'compose'], ['m', 'memo'], ['z', 'fold'], ['x', 'unfold'], ['X', 'stop'], ['J', 'jobs'], ['b', 'brief']];

/** The width class of a window this wide. */
export function widthOf(px) {
  return px >= 1600 ? 'xl' : px >= 1200 ? 'l' : px > 980 ? 'm' : 's';
}
/**
 * A bay's count in the header: its glyph and its number, and its word — drawn on the widest windows only. Below 1600 px
 * the word gives way as a whole (D70), to leave the account's band its room (D79): it stays in the count's title and in
 * what a screen reader reads.
 */
const tally = (st, n, width) => html`<span class=${`st-${st}`} title=${`${t(`state.${st}`)} ${n}`}><i class="tally-glyph" aria-hidden="true">${STATE_GLYPH[st]}</i><b>${n}</b><span class=${width === 'xl' ? undefined : 'sr'}>${t(`state.${st}`)}</span></span>`;

/**
 * The board's faces (./faces.js, the kit's data from web/cast), asked for only while faces are on (D95: unless the viewer
 * turned them off, view.js): the page's boot graph holds none of it. Null when either does not come — the board is drawn
 * as before, and nothing is said.
 */
const loadFaces = () => import('./faces.js').then((m) => m.loadFaces(), () => null);
/** The tower's own face (D96, ./toolface.js), asked for with the faces and like them never part of the boot graph or a snapshot; null when it does not come. */
const loadToolFace = () => import('./toolface.js').then((m) => m.ToolFace, () => null);
/** The faces while the kit comes: they draw no picture, but the strips and the deck's head keep the faces' places. */
const FACES_COMING = { of: () => null };

/** Whether the rail is docked open at this width: the human's choice, else open on the widest windows only. */
const railPref = (w) => { const v = store(`centaur.rail.${w}`); return v === '1' ? true : v === '0' ? false : w === 'xl'; };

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
 * Keys are text right now (focus is in a field), a dialog owns the keyboard (a modal sheet, or the head's view or its
 * autopilot popover while it is open, wherever the focus is: view.js, pilot.js), or a write the human started is
 * still out and the focus is on the control that started it, or fell from it to the page: the single-key
 * shortcuts stand down. The keys typed then were meant for that control, from the click on: the stand-down
 * begins with the request and ends with its answer or its failure, online or not. (Only a control that
 * switches itself off while its write is out counts: Seen and Acknowledge stay on, with the focus on them,
 * and the keys stay the page's — see api.js.)
 */
const keysAreTaken = (target) => !!target?.closest?.(EDITABLE) || !!document.querySelector('[aria-modal="true"], .view-menu, .ap-menu')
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

/**
 * The help sheet (`?`): how to read the screen first — what a first look needs (D97) —, then every key of the page and what it
 * does (none of them decides anything), and where the brightness and the faces are changed: the head's view (view.js; in a
 * snapshot, which draws no face, the brightness only). `faces`: faces are drawn, so the guide says what a strip's face is.
 */
function KeySheet({ onClose, faces }) {
  const box = useRef(null);
  useModal(box, onClose);
  return html`<div class="sheet-backdrop" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section class="sheet modal key-sheet" role="dialog" aria-modal="true" aria-label=${t('pg.help.h')} tabindex="-1" ref=${box}
      onKeyDown=${(e) => { if (keyOf(e) === '?') { e.stopPropagation(); e.preventDefault(); onClose(); } }}>
      <header class="modal-head"><h2>${t('pg.help.h')}</h2><button class="btn is-small" onClick=${onClose}>${t('act.close')}</button></header>
      <${ReadGuide} faces=${faces} />
      <section class="key-guide">
        <h3>${t('pg.keys.h')}</h3>
        <p class="muted">${t('pg.keys.p')}</p>
        <dl class="key-list">${KEYS.map(([k, id]) => html`<dt><kbd>${k}</kbd></dt><dd>${t(`pg.key.${id}`)}</dd>`)}</dl>
        <p class="muted key-view">${t(isSnapshot ? 'pg.keys.view.snap' : 'pg.keys.view')}</p>
      </section>
    </section>
  </div>`;
}

/** From this many px the head's one line has room for two stopped accounts' whole words; from 1600 px to it, it says an account's stop in fewer, so that its name has the room, and the other stopped accounts by their number. */
const BAND_BOTH_PX = 1900;

function App() {
  const [route, setRoute] = useState(currentRoute());
  const touch = useRef({});
  if (route.view === 'home') touch.current.returning = null;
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
  const [width, setWidth] = useState(() => widthOf(window.innerWidth));
  const [chipWord, setChipWord] = useState(() => window.innerWidth >= CHIP_WORD_PX);   // the autopilot chip draws its level's name (pilot.js)
  const [bothInline, setBothInline] = useState(() => window.innerWidth >= BAND_BOTH_PX);
  const [railOpen, setRailOpen] = useState(() => railPref(widthOf(window.innerWidth)));
  const [drawer, setDrawer] = useState(false);           // the rail as a drawer, on a window too narrow to dock it
  const [railShut, setRailShut] = useState(null);        // the deck whose docked rail Esc put away: for this view only, never stored
  const [unfold, setUnfold] = useState(null);            // a rail card a key asked for
  const [sheet, setSheet] = useState(null);              // 'keys' · 'clients'
  const [declaring, setDeclaring] = useState(null);      // the account sheet (pilot.js): {part, confirming}, the account as the person saw it when the sheet opened
  const [directions, setDirections] = useState(null);    // every account's directions while the autopilot is on (pilot.js DirectionCard): none while it is off
  // The last read of the directions failed (not as off): what is drawn of them stays as last read, offered for nothing, and
  // the slow beat reads them again. Held in a ref as well, for the stream's handler.
  const [directionsLost, setDirectionsLost] = useState(false);
  const directionsLostRef = useRef(false);
  const [openDirection, setOpenDirection] = useState(null);   // the account whose direction card is to be opened and brought into sight: none once it opened
  const [restartShut, setRestartShut] = useState(false);       // the restart banner (pilot.js RestartBanner) put away: for this page only, never stored
  const [alarms, setAlarms] = useState([]);
  const [closedBreaks, setClosedBreaks] = useState(() => new Set());   // the broken journals whose banner the person closed (pilot.js journalBreak)
  const [assisted, setAssisted] = useState(null);       // the last run of the assisting session that started or ended: {sessionId, runId, state, gap?}
  const [news, setNews] = useState({ notes: null, pool: 0 });   // the last memo frame ({scope, n}) and how many pool frames came
  const [claim, setClaim] = useState(() => document.documentElement.dataset.claim || null);
  // Session faces (D95): on unless the viewer turned them off in this browser (storage that refuses keeps them on), never
  // in a snapshot; the kit's faces — undefined while they come, null when they did not —; and the tower's own face (D96).
  const [facesOn, setFacesOn] = useState(() => !isSnapshot && facesOnFrom(store(FACES_KEY)));
  // Whether the viewer said this browser is on the tower's computer (D89, D97): off unless said, never in a snapshot.
  const [sameComputer, setSameComputer] = useState(() => !isSnapshot && sameComputerKept());
  const [loadedFaces, setFaces] = useState(undefined);
  const [ToolFace, setToolFace] = useState(null);
  const routeRef = useRef(route);
  routeRef.current = route;
  const overviewRef = useRef(overview);
  overviewRef.current = overview;
  const healthRef = useRef(health);    // the beat's presence reads the gate's policy from the health (D90)
  healthRef.current = health;
  // The page's own order of what happens, for the directions' reads (loadDirections): each read and each cause of one
  // takes the next moment; healthAt is the moment the last health came.
  const moments = useRef(0);
  const moment = () => { moments.current += 1; return moments.current; };
  const healthAt = useRef(0);
  const chipTold = useRef(null);       // the autopilot's status the chip last told — an off too, while no chip is drawn (pilot.js PilotChip)
  const linkRef = useRef(link);
  const searchRef = useRef(null);
  const deckRef = useRef(null);
  const deckKeys = useRef(null);       // the open deck's keys (deck.js)
  const openers = useRef({ compose: { current: null }, memo: { current: null }, assist: { current: null } }).current;
  const focusNext = useRef(null);      // where to put the cursor once the rail is drawn: 'memo' · 'assist'
  const needsSeen = useRef(null);      // the board's needs this page has seen (notify.js freshNeeds)
  const routed = useRef(false);        // false until the first route has been drawn: only a change of route moves the page
  const decks = useRef(new Map());     // the last known deck of each session opened, for when the tower stops answering
  const joined = useRef(new Set());    // sessions the board was re-read for after they were opened from the archive
  const refreshRef = useRef(() => {});  // the board and the open deck read again (the c key, after it marks a report seen)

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

  // The board is read whole at the start, after a gap, after the human acted and every minute; news of some sessions
  // reads only their rows (`ids`), which take the place of theirs. One read at a time, in the order asked: a whole read
  // answered after a newer row would put the older row back. What is asked meanwhile is read next, together.
  const reading = useRef({ busy: null, want: undefined });      // want: undefined nothing · null the whole board · Set of ids
  const loadOverview = useCallback((ids = null) => {
    const q = reading.current;
    q.want = q.want === null || !ids ? null : new Set([...(q.want ?? []), ...ids]);
    if (q.busy) return q.busy;
    q.busy = (async () => {
      while (q.want !== undefined) {
        const want = q.want;
        q.want = undefined;
        try {
          const o = await api.overview(want && overviewRef.current ? [...want] : null);
          // The first answer to tell the accounts apart, or the first not to: the whole board is read next.
          if (boardOutdated(overviewRef.current, o)) q.want = null;
          const board = mergeOverview(overviewRef.current, o);
          overviewRef.current = board;
          setOverview(board); setError(null); setUnanswered(false); setNow(isSnapshot ? o.generatedAt : Date.now()); setUpdatedAt(Date.now()); setStamp((n) => n + 1);
        } catch (e) { setError(e); noteFailure(e); }
      }
      q.busy = null;
    })();
    return q.busy;
  }, []);
  // The tower's health (the rack's empty board, the briefing's notices, the autopilot) and the briefing's timeline are not
  // read on every change: with the whole board, and the timeline only while the briefing is on screen. Settles with the
  // health read, or null when none came.
  const loadAside = useCallback(() => {
    // false: asked and not answered — unlike null, which is "not asked yet". A health that came is at once the one the
    // next reads go by (the directions' below), before it is drawn, and the moment it came is kept.
    const read = api.health().then((h) => { healthAt.current = moment(); healthRef.current = h; setHealth(h); return h; }, () => { setHealth((h) => h || false); return null; });
    if (routeRef.current.view === 'home') api.timeline(3).then(setTimeline).catch(() => {});
    return read;
  }, []);
  const loadBoard = useCallback(() => { loadAside(); return loadOverview(); }, []);
  // Every account's directions, for the briefing's direction cards (pilot.js DirectionCard): asked for only while the
  // health says the autopilot is on, and never in a snapshot — otherwise none, and nothing is asked. Each read builds the
  // board on the tower, so they are never one per cause: one read at a time, and what is asked meanwhile is one read
  // after it, which goes by the health as it is when it starts; their answers come in the order they were asked. A cause
  // names the moment it happened (`since`): a read that started after it answers it, under way or done, and nothing
  // more is read for it. So the news of five decisions at once, each read with the health it comes with, is one read,
  // and a page that gets its health and its board in either order reads once. One that fails takes nothing away without a
  // word: what was read before stays drawn — the direction cards, the restart banner, a deck's inherited direction —, and
  // the cards say in one quiet line that the directions could not be read and offer nothing to write or confirm on them
  // (pilot.js DirectionCard `lost`; with none read yet, that line alone stands where the cards would), until the slow
  // beat reads them again. A refusal as off is no such failure: it takes them away, and reads the health again.
  const directionsRead = useRef({ busy: null, queued: false, started: 0 });
  const loseDirections = (lost) => { directionsLostRef.current = lost; setDirectionsLost(lost); };
  const loadDirections = useCallback((since = moment()) => {
    const q = directionsRead.current;
    if (q.queued || q.started > since) return q.busy ?? Promise.resolve();
    q.queued = true;
    if (q.busy) return q.busy;
    q.busy = (async () => {
      // Never all at once: a pass that asks nothing (the autopilot off) would be done before `busy` is set, and stay set.
      await Promise.resolve();
      while (q.queued) {
        q.queued = false;
        q.started = moment();
        if (isSnapshot || healthRef.current?.pilot?.enabled !== true) { setDirections(null); loseDirections(false); continue; }
        try { setDirections(await api.directions()); loseDirections(false); } catch (e) {
          noteFailure(e);
          if (offRefusal(e)) { setDirections(null); loseDirections(false); loadAside(); } else loseDirections(true);
        }
      }
      q.busy = null;
    })();
    return q.busy;
  }, []);
  /** The health read again, then the directions as it says — for a cause that happened now. */
  const loadPilot = useCallback(() => {
    const since = moment();
    return loadAside().then((h) => { if (h) loadDirections(since); return h; });
  }, []);

  // A session's deck reads the lite detail (D38): the summary, a page of the turn index, the last turn whole, the
  // ledger. A subagent's deck reads that subagent's own story.
  const loadDetail = useCallback(async () => {
    const r = routeRef.current;
    if (r.view !== 'session') { setDetail(null); setAgent(null); return; }
    const key = deckKey(r);
    const stillHere = () => routeRef.current.view === 'session' && deckKey(routeRef.current) === key;
    try {
      // The lite detail since the revision this page holds of it: only the turn rows that changed come (mergeLite).
      const was = decks.current.get(key)?.d ?? null;
      const asked = was && !was.missing && !was.unloaded && typeof was.rev === 'string' ? was.rev : undefined;
      const d = mergeLite(was, await api.lite(r.id, undefined, asked), asked);
      if (!d) throw Object.assign(new Error('not found'), { status: 404 });
      const a = r.agentId ? await api.agent(r.id, r.agentId) : null;
      decks.current.delete(key); decks.current.set(key, { d, a });
      if (decks.current.size > KEPT_DECKS) decks.current.delete(decks.current.keys().next().value);
      if (!stillHere()) return;
      setDetail(d); setAgent(a); setUnanswered(false);
      // A session opened from the archive joins the board, and nothing announces that: ask once.
      if (!overviewRef.current?.sessions.some((s) => s.id === d.id) && !joined.current.has(d.id)) { joined.current.add(d.id); loadOverview([d.id]); }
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
  // Another view or session of the tower's page starts at its top (the next effect), so the browser keeps no scroll place
  // for Back and Forward: it would put the page there first, and that reads as the human's own scrolling (approvals.js
  // lookAtBand). A snapshot has nothing to press, and there the browser may bring a reload back to where it was read.
  useEffect(() => { if (!isSnapshot) history.scrollRestoration = 'manual'; }, []);
  useEffect(() => {
    loadDetail();
    // The document is what scrolls: another view, session or search starts at its top. (The raw-record
    // drawer and live updates are not part of the route, so neither moves the page.) The rack scrolls by
    // itself: the strip of the session now open is brought into sight there — after the page has gone to
    // its top, which would undo it where the end of the rack is below the window.
    if (routed.current) {
      window.scrollTo(0, 0);
      document.querySelector('.strip.is-selected')?.scrollIntoView?.({ block: 'nearest' });
      lookAtBand();                          // the band came down with the page, under a hand that may press again (D19)
    }
    routed.current = true;
  }, [route.view, route.id, route.agentId, route.q]);

  // A shallow extended screen may fit only the session header. Reveal the requested control once,
  // after the deck has mounted and the route has reset its scroll. Leave keyboard focus with the user.
  useEffect(() => {
    const target = touch.current.returning;
    if (!target || target.revealed || route.view !== 'session' || route.agentId || route.id !== target.id || detail?.id !== target.id) return;
    const control = deckRef.current?.querySelector(target.draft ? '.compose-write textarea' : '.deck .tabs');
    if (!control) return;
    target.revealed = true;
    const area = control.getBoundingClientRect();
    // In portrait, the tab strip itself can scroll horizontally.
    const picked = !target.draft && control.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    if (picked && (picked.left < area.left || picked.right > area.right)) {
      control.scrollLeft += (picked.left + picked.right - area.left - area.right) / 2;
    }
    const need = target.draft ? 0 : Math.min(120, window.innerHeight / 3);
    if (area.bottom + need > window.innerHeight || area.top < 0) {
      control.scrollIntoView({ block: target.draft ? 'center' : 'start', inline: 'nearest' });
      lookAtBand();
    }
  }, [route.view, route.id, route.agentId, detail]);

  // The width class follows the window; the rail takes the human's choice for the new width.
  useEffect(() => {
    const onResize = () => {
      const w = widthOf(window.innerWidth);
      setWidth((was) => { if (was !== w) { setRailOpen(railPref(w)); setDrawer(false); } return w; });
      setChipWord(window.innerWidth >= CHIP_WORD_PX);
      setBothInline(window.innerWidth >= BAND_BOTH_PX);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const docks = width === 'xl' || width === 'l';
  // \ and the rail's close button: the human's choice for this width, stored. A rail Esc put away comes back first.
  const toggleRail = () => {
    if (!docks) { setDrawer(!drawer); return; }
    if (railShut && railOpen) { setRailShut(null); return; }
    const next = !railOpen;
    store(`centaur.rail.${width}`, next ? '1' : '0');
    setRailOpen(next);
    setRailShut(null);
  };
  // Esc: puts the rail away — a drawer closes; a docked rail is set aside for this deck only, the stored choice untouched.
  const shutRail = () => { if (drawer) setDrawer(false); else setRailShut(routeRef.current.id ?? null); };
  useEffect(() => { setRailShut(null); }, [route.id]);
  /** Shows the rail with this card open, wherever the rail is at this width. */
  const showCard = (name, focus = null) => {
    setUnfold(name);
    focusNext.current = focus;
    if (docks) { setRailOpen(true); setRailShut(null); } else setDrawer(true);
  };
  useEffect(() => {
    const to = focusNext.current;
    if (to && openers[to]?.current) { focusNext.current = null; openers[to].current(); }
  });

  // A page loaded on a session's address: once the rack is first drawn, the strip of that session is brought
  // into sight there. Only the rack moves; the page stays at its top, as on any first draw.
  const boarded = !!overview;
  useEffect(() => { if (boarded) intoRack(document.querySelector('.strip.is-selected')); }, [boarded]);

  useEffect(() => {
    loadBoard();
    let timer = null;
    let ticks = 0;
    // The page waits a moment for more news, then reads once — the rows of every session it heard of meanwhile, and the
    // open deck if it was one of them (null: news that names no session, which may be about any: the whole board).
    let heard = new Set();
    const unsubscribe = subscribe((ev) => {
      // An alarm of the door is said where the human looks, until they put it away. It is not news of a session.
      if (ev.type === 'alarm') {
        if (typeof ev.what === 'string') setAlarms((list) => heardAlarm(list, ev, Date.now()));
        return;
      }
      // A run of the assisting session started or ended: news for its card, not of any session (a run changes none).
      if (ev.type === 'assist') {
        if (typeof ev.runId === 'string') setAssisted({ sessionId: typeof ev.sessionId === 'string' ? ev.sessionId : null, runId: ev.runId, state: ev.state });
        return;
      }
      // Memos and pool drafts changed: news for the cards that show them, which read them again. No row of the board
      // shows either, so the board is not read for them.
      if (ev.type === 'notes') {
        setNews((n) => ({ ...n, notes: { scope: typeof ev.scope === 'string' ? ev.scope : null, n: (n.notes?.n ?? 0) + 1 } }));
        return;
      }
      if (ev.type === 'pool') { setNews((n) => ({ ...n, pool: n.pool + 1 })); return; }
      // The autopilot's accounts changed (a level, an off, a declaration, a direction, a person's line): the health says
      // how, and the directions are read again where it says the autopilot is on. No row of the board shows it.
      if (ev.type === 'pilot') { loadPilot(); return; }
      // Hooks lost the tower, or find it again: the health says it with why, and the banner follows it. No row shows it.
      if (ev.type === 'found') { loadAside(); return; }
      // The stream's heartbeat: now and then, everything again (what no news names, such as the health, changes too).
      if (ev.type === 'tick') {
        ticks += 1;
        // With them the directions, where their last read failed.
        if (ticks % SLOW_TICKS === 0) { loadBoard(); loadDetail(); if (directionsLostRef.current) loadDirections(); }
        return;
      }
      clearTimeout(timer);
      const named = ev.type === 'change' && Array.isArray(ev.ids) ? ev.ids.filter((x) => typeof x === 'string')
        : ev.type === 'approval' && typeof ev.sessionId === 'string' ? [ev.sessionId] : null;
      heard = !heard || !named ? null : new Set([...heard, ...named]);
      timer = setTimeout(() => {
        const ids = heard;
        heard = new Set();
        loadOverview(ids ? [...ids] : null);
        if (!ids || ids.has(routeRef.current.id)) loadDetail();
      }, 250);
    }, (state) => {
      // Back after a gap: whatever happened meanwhile was never announced to this page — a run of the assisting
      // session that ended meanwhile included: its cards read their runs again (gap).
      if (state === 'live' && linkRef.current === 'down') {
        loadPilot(); loadOverview(); loadDetail();
        setAssisted((a) => ({ ...(a ?? { sessionId: null, runId: null, state: null }), gap: (a?.gap ?? 0) + 1 }));
      }
      moveLink(state);
    });
    const poll = isSnapshot ? null : setInterval(() => { setNow(Date.now()); }, 15000);
    return () => { unsubscribe(); clearInterval(poll); clearTimeout(timer); };
  }, []);

  // Returning to an ordinary page resumes watching immediately. Opening just the deck never does.
  const observing = route.view === 'touch';
  const hiddenAt = useRef(-Infinity);
  useEffect(() => {
    if (observing || isSnapshot) return;
    // Presence that gets no answer in its time (a tower that hangs with its stream open) is said as no answer; an
    // answer says the tower answers again. A hidden tab says nothing — unless the policy counts a hidden tab with
    // notifications on as watching (gate.waitForNotified, D90) and this one has them on: then it says so, every 30 s at
    // most (notify.js presenceOf). Its answer says nothing of the link: a hidden tab's timers are slowed.
    const presence = () => {
      if (isSnapshot || linkRef.current === 'locked' || currentRoute().view === 'touch') return;
      const visible = document.visibilityState === 'visible';
      const body = presenceOf({ visible, gate: healthRef.current?.gate ?? null, notifyOn: notifyState().on, now: Date.now(), lastHidden: hiddenAt.current });
      if (!body) return;
      if (visible) { api.presence().then(() => setUnanswered(false), noteFailure); return; }
      hiddenAt.current = Date.now();
      api.presence(undefined, body).catch(() => {});
    };
    presence();
    const beat = setInterval(presence, 10000);
    document.addEventListener('visibilitychange', presence);
    return () => { clearInterval(beat); document.removeEventListener('visibilitychange', presence); };
  }, [observing]);

  // The faces are asked for when the viewer turns them on, or as the page boots with them on (beside the board's first data,
  // not after it), and let go when they are turned off. The places are the switch's: on, the strips and the deck's head
  // keep them from their first paint while the kit comes, so nothing moves when it arrives; a kit that does not come gives
  // them back, and the board is as with faces off.
  useEffect(() => {
    setFaces(undefined);
    if (!facesOn) return undefined;
    let gone = false;
    loadFaces().then((f) => { if (!gone) setFaces(f); });
    return () => { gone = true; };
  }, [facesOn]);
  const faces = !facesOn ? null : loadedFaces === undefined ? FACES_COMING : loadedFaces;
  const switchFaces = (on) => { store(FACES_KEY, on ? '1' : '0'); setFacesOn(on); };
  const switchSameComputer = (on) => setSameComputer(keepSameComputer(on));
  // The tower's own face comes and goes with the switch; it needs none of the kit's data.
  useEffect(() => {
    setToolFace(null);
    if (!facesOn) return undefined;
    let gone = false;
    loadToolFace().then((f) => { if (!gone && f) setToolFace(() => f); });
    return () => { gone = true; };
  }, [facesOn]);

  const locked = link === 'locked';
  if (!locked && route.view !== 'touch') delete touch.current.draft;
  const sessions = overview ? overview.sessions : [];
  const needs = sessions.filter((s) => s.status.state === 'needs_you').length;
  useEffect(() => { document.title = `${needs && !locked ? `(${needs}) ` : ''}Centaur Tower`; }, [needs, locked]);
  // The tab's icon says what its title counts (D82): with a pinned tab it is all the tab shows. A snapshot keeps the icon it
  // was written with: a record calls nobody.
  useEffect(() => { if (!isSnapshot) showFavicon(needs && !locked ? needs : 0); }, [needs, locked]);
  // A session that starts waiting for the human while this tab is hidden: a desktop notification, if the human turned
  // them on (notify.js). The first board only says what was already waiting.
  useEffect(() => {
    if (!overview || isSnapshot || locked || currentRoute().view === 'touch') return;
    const { seen, fresh } = freshNeeds(needsSeen.current, overview.sessions);
    needsSeen.current = seen;
    notify(fresh, { faces, gate: health?.gate ?? null, answer: health?.answer ?? null });
  }, [overview]);

  // The composer's line reads the answer policy the page last read (notes.js answerPolicyIs, C8): set before the deck is
  // drawn with this health.
  answerPolicyIs(health?.answer ?? null);
  // Where a link that opens a terminal may stand (D89): the tower's word (its health's launch, I4), the viewer's switch and
  // the browser's system — what the deck's reopen link and the pool's new-session link ask (web/js/deeplink.js launchWhy).
  const viewer = { sameComputer, platform: systemOf(globalThis.navigator) };
  launchIs({ launch: health?.launch ?? null, ...viewer });

  // Every shortcut reads keyOf(e): under a Korean IME the key a letter is on, not the jamo it types.
  const keyState = useRef({});
  keyState.current = { docks, drawer, toggleRail, shutRail, showCard, sheet, sessions, docked: false, seenNow: null };   // docked, seenNow: below, once known
  useEffect(() => {
    const onKey = (e) => {
      if (currentRoute().view === 'touch') return;
      if (e.metaKey || e.ctrlKey || e.altKey || keysAreTaken(e.target)) return;
      // After a click in the rack, a key that scrolls would scroll the rack, which scrolls by itself: the browser
      // sends it to the strip or button the click focused, or with nothing in focus to what the mouse pressed.
      // It is the deck's: the deck pane takes the focus for it, and only for it. (Space on a button presses it.)
      if (deckRef.current && SCROLLS.includes(e.key) && !(e.key === ' ' && e.target.closest?.('button')) && pressed?.closest('.rack-pane')
        && (e.target === document.body || e.target.closest?.('.rack-pane'))) {
        deckRef.current.tabIndex = -1;
        deckRef.current.focus({ preventScroll: true });
      }
      const k = keyOf(e);
      // A held touch-deck number may arrive here again after navigation, with a different tab mapping.
      if (e.repeat && /^[1-6]$/.test(k)) return;
      const s = keyState.current;
      if (k === '/') { e.preventDefault(); searchRef.current?.focus(); }
      // Esc: the rail first, docked or a drawer; with no rail, back to the briefing.
      else if (k === 'Escape') { if (s.drawer || s.docked) s.shutRail(); else navigate('#/'); }
      // The review keys, as the cockpit's: 0 the most urgent session, u the next report not yet seen, c marks the
      // open report seen. None of them decides anything (D19).
      else if (k === '0') { const id = urgentOf(s.sessions); if (id) navigate(sessionHash(id)); }
      else if (k === 'u') { const id = nextUnseen(s.sessions, routeRef.current.view === 'session' ? routeRef.current.id : null); if (id) navigate(sessionHash(id)); }
      else if (k === 'c' && s.seenNow) { e.preventDefault(); api.seen(s.seenNow).then(refreshRef.current, noteFailure); }
      else if (k === 't') navigate('#/timeline');
      else if (k === 'J') navigate('#/jobs');
      else if (k === '?') { e.preventDefault(); setSheet('keys'); }
      else if (k === '\\') { e.preventDefault(); if (routeRef.current.view === 'session') s.toggleRail(); }
      else if (k === 'm' && routeRef.current.view === 'session' && !isSnapshot) { e.preventDefault(); s.showCard('notes', 'memo'); }
      else if (k === 'b' && routeRef.current.view === 'session' && !isSnapshot) { e.preventDefault(); s.showCard('assist', 'assist'); }
      else if (k === 'j' || k === 'k') {
        // Through the strips the rack shows, in its order: a session folded away has no strip to mark.
        // The strip is the element itself, never one looked up by a selector built from its id: an id is a
        // file name, and a quote or a backslash in it would be read as the selector's own syntax.
        const strips = [...document.querySelectorAll('.rack-pane a.strip')];
        const order = strips.map((el) => el.dataset.session);
        if (!order.length) return;
        const at = order.indexOf(routeRef.current.id);
        const to = Math.max(0, Math.min(order.length - 1, at === -1 ? 0 : at + (k === 'j' ? 1 : -1)));
        const next = order[to];
        // A strip that has the focus hands it on to the strip of the session now open: its ring, and the Enter
        // pressed on it, go with the deck. The page does not move for that. Focus anywhere else stays there.
        if (next !== routeRef.current.id && e.target.closest?.('.rack-pane a.strip')) strips[to].focus({ preventScroll: true });
        navigate(sessionHash(next));
        strips[to].scrollIntoView?.({ block: 'nearest' });
        lookAtBand();
      } else if (routeRef.current.view === 'session' && deckKeys.current && k.length === 1 && deckKeys.current(k)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The briefing's timeline, read again when the briefing comes back on screen (the first board read brings the first),
  // and with the whole board while it stays.
  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current && route.view === 'home' && !isSnapshot) api.timeline(3).then(setTimeline).catch(() => {});
    viewed.current = true;
  }, [route.view]);

  const refresh = () => { loadBoard(); loadDetail(); };
  refreshRef.current = refresh;
  // Whatever the tower answered, the board is asked again: a refusal means the board is not what this page thought.
  // A question's picks and a permission denial's interrupt go with the decision (D91).
  const decide = async (id, decision, note, shownLength, extra) => { try { await api.decide(id, decision, note, shownLength, extra); } finally { refresh(); } };
  // The search field lets go once it has been used, or on Esc: the single keys are the page's again.
  const searchKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const q = e.target.value.trim();
    if (e.key === 'Enter' && q) navigate(`#/search/${encodeURIComponent(q)}`);
    if ((e.key === 'Enter' && q) || e.key === 'Escape') e.target.blur();
  };
  const toggleLang = () => { const next = lang === 'ko' ? 'en' : 'ko'; setLang(next); store('centaur.lang', next); setLangState(next); };
  // The autopilot (pilot.js), while pilot.enabled is on. Off, a declaration or its confirmation each read the health again
  // before they settle, so the next one, opened from the popover drawn after it, names the revision this page's change
  // left. The account sheet keeps the account as it opened: what it shows, what it plans (sheetPlan) and the revision it
  // sends are what the person saw, so a change made meanwhile elsewhere (another tab, a terminal) is refused, 409 stale,
  // never saved over: the sheet then fills again with the account as the health has it now, the refusal's words kept on
  // it (refilled), and the next press names the revision the person now sees. Any other refusal goes back to where it
  // was asked, which says it (explain).
  const pilot = health?.pilot?.enabled === true ? health.pilot : null;
  // The status the chip tells is held here, above it: off, no chip is drawn to hold it, and the chip that comes as the
  // policy turns on is boxed like any change of its status (a page's first status still is none).
  useEffect(() => { const p = health?.pilot; if (p && typeof p === 'object' && p.enabled !== true) chipTold.current = p; }, [health]);
  // The directions follow the policy: read as it turns on — the health that says so is their cause, so a read the news
  // that brought it started is the one —, put away as it turns off. And the folders the board's sessions started in, by
  // account: a new one is a project a direction may be written for. The board's first answer is no change of them (the
  // tower answers the directions from the same board), so the page reads once as it loads.
  const pilotOn = !isSnapshot && health?.pilot?.enabled === true;
  useEffect(() => { loadDirections(healthAt.current); }, [pilotOn]);
  const folders = overview ? [...new Set(sessions.filter((s) => typeof s.partition === 'string').map((s) => `${s.partition}\n${s.cwd ?? ''}`))].sort().join('\0') : null;
  const foldersWere = useRef(null);
  useEffect(() => {
    const were = foldersWere.current;
    foldersWere.current = folders;
    if (pilotOn && were !== null && folders !== null && were !== folders) loadDirections();
  }, [folders]);
  // A refusal as off (pilot.js offRefusal) means the autopilot is off now: the health is read again at once, and the chip,
  // its popover, the account sheet and [결정] go with it, rather than standing until the next slow read.
  const offNow = (e) => (offRefusal(e) ? loadAside() : null);
  // A direction card's write (pilot.js DirectionCard onChanged), as the page's other autopilot writes go (pilotDone): a
  // refusal is noted (a page the tower no longer knows is locked, no answer is said as such), one as off reads the health
  // again, one as changed meanwhile — or as nothing left to confirm, which says the same of a direction confirmed or
  // rewritten elsewhere — reads the directions again, and each is thrown back to the card, which says it: one as changed
  // meanwhile only once that read is in, so that what the card takes with the refusal is the direction read again. Done,
  // the tower's own news of it ('pilot') reads them: that read answers this cause too, as it started after the write was
  // sent, so a save is one read. Only where that news has not come within ECHO_MS (a stream that went quiet unnoticed)
  // does this read them itself. With no write, the directions are read again.
  const directionsDone = async (ask = null) => {
    if (typeof ask !== 'function') return loadDirections();
    const since = moment();
    try { await ask(); } catch (e) {
      noteFailure(e);
      await offNow(e);
      if (e?.status === 409 && e.code === 'stale') await loadDirections();
      else if (e?.status === 409 && e.code === 'nothing_to_confirm') loadDirections();
      throw e;
    }
    setTimeout(() => loadDirections(since), ECHO_MS);
    return undefined;
  };
  const pilotDone = async (ask) => {
    try { await ask(); } catch (e) { noteFailure(e); await offNow(e); throw e; }
    await loadAside();
  };
  const switchOff = () => pilotDone(() => api.autopilotOff());
  // Whether the sheet's account is still one the health holds: only that is read from the health now. One it no longer
  // holds (the policy turned off) closes the sheet for good: it does not come back by itself when the account does.
  const held = declaring && pilot?.parts.some((p) => p.id === declaring.part.id) ? declaring.part : null;
  useEffect(() => { if (declaring && !held) setDeclaring(null); }, [declaring, held]);
  const sheetDone = async (ask) => {
    try { await pilotDone(ask); } catch (e) {
      if (e?.status !== 409 || e.code !== 'stale') throw e;
      const h = await loadAside();
      if (!h || typeof h !== 'object') throw e;      // no health came: the words, and the sheet as it is
      setDeclaring((d) => (d ? refilled(d, h.pilot, explain(e)) : d));
      return;
    }
    setDeclaring(null);
    if (overview?.accounts) refresh();      // the band calls an account by its name: it does not wait for the next event
  };
  // An alarm's banner offers the connection sheet ([연결]), where the door's alarms are listed — not a broken journal's,
  // of which the sheet has nothing: that one names its account (alarmWords, D46) and has [닫기] alone.
  // A banner put away: gone from what the stream brought, and a broken journal's break kept as closed, so that neither the
  // health read again nor the stream saying it again brings it back to this page (pilot.js journalBanners).
  const closeBanner = (a) => {
    setAlarms((list) => list.filter((x) => x.key !== a.key));
    if (a.what === 'journal_chain') setClosedBreaks((s) => new Set(s).add(journalBreak(a)));
  };
  // Why the link this page was opened with did not let it in (boot.js): said once, until the human puts it away.
  const claimNote = claim && html`<div class="banner is-claim" role="alert">${tOr(`auth.claim.${claim}`, t('auth.claim.unknown'))}
    <button class="linkish" onClick=${() => { delete document.documentElement.dataset.claim; setClaim(null); }}>${t('act.close')}</button></div>`;

  if (locked) {
    // Also when a board is on screen: its token no longer works (the tower restarted, or the token was rotated), and its
    // controls would do nothing.
    // The tower's own face first where faces are on (D96), at rest: the page says what to do, the face says nothing more.
    // Under it, what the person typed here and did not send, and nothing else of the board: a new link starts the page over.
    return html`<div class="empty locked" style="margin:12vh auto">${ToolFace && html`<${ToolFace} state="idle" cls="is-locked" />`}<h2>Centaur Tower</h2>${claimNote}${lockedKeys({ restarted: !!overview, claim }).map((k) => html`<p key=${k}>${t(k)}</p>`)}
      <${UnsentTexts} touchDraft=${touch.current.draft} sessions=${sessions} scopeOf=${(part, scope) => scopeWords(directions, part, scope)} /></div>`;
  }
  if (error && !overview) {
    return html`<div class="empty" style="margin:12vh auto"><h2>Centaur Tower</h2>${claimNote}<p>${t('err.load', { m: explain(error) })}</p></div>`;
  }
  if (!overview) return null;

  // The tower is not answering: the board is the last known state, and nothing that writes is offered.
  const offline = !isSnapshot && (link === 'down' || unanswered);
  if (route.view === 'touch') {
    const notice = claimNote || health?.state?.found === false || health?.state?.writable === false ||
      health?.hooks?.unanswered || health?.policyChanged || health?.policy?.problems?.length ||
      sessions.some(s => s.hookErrorsGrew) ||
      alarmsShown(journalBanners(alarms, health?.pilot ?? null, closedBreaks), health).length > 0;
    const open = (id, tab, draft = false) => { touch.current.returning = { id, tab, draft }; navigate(sessionHash(id)); };
    return html`<${TouchDeck} overview=${overview} health=${health} notice=${!!notice} poolStamp=${news.pool}
      offline=${offline} updatedAt=${updatedAt} link=${link} memory=${touch.current} onOpen=${open} />`;
  }
  const selected = route.view === 'session';
  const mine = selected && detail && detail.id === route.id ? detail : null;
  const onRaw = isSnapshot ? null : (from, to) => setRaw({ id: route.id, agentId: route.agentId, from, to });
  const deckOn = !!(mine && !mine.missing && !mine.unloaded && !route.agentId);
  const docked = deckOn && docks && railOpen && railShut !== mine.id;
  keyState.current.docked = docked;
  keyState.current.seenNow = mine && !mine.missing && !mine.unloaded && mine.unread && !isSnapshot && !offline ? mine.id : null;
  let pane;
  if (route.view === 'timeline') pane = html`<${TimelineView} stamp=${stamp} sessions=${sessions} health=${health} directions=${directions} onRefused=${offNow} />`;
  else if (route.view === 'search') pane = html`<${SearchResults} q=${route.q} />`;
  else if (route.view === 'archive') pane = html`<${ArchiveView} now=${now} />`;
  else if (route.view === 'jobs') pane = html`<${FleetJobs} overview=${overview} now=${now} />`;
  else if (mine && mine.missing) pane = html`<div class="empty"><h2>${t('err.gone')}</h2><a class="ghost" href="#/">${t('act.back')}</a></div>`;
  else if (mine && mine.unloaded) pane = html`<div class="empty"><h2>${t('err.unloaded.h')}</h2><p>${t('err.unloaded.p')}</p><a class="ghost" href="#/">${t('act.back')}</a></div>`;
  else if (mine && route.agentId && agent && agent.agentId === route.agentId) pane = html`<${AgentDeck} a=${agent} parentId=${route.id} onRaw=${onRaw} />`;
  // Keyed by session: a draft typed for one session must not follow the human into another. While the autopilot is on,
  // its north star offers the direction of the project the session started in.
  else if (mine) pane = html`<${Deck} key=${mine.id} d=${mine} initialTab=${touch.current.returning?.id === mine.id ? touch.current.returning.tab : 'flow'} row=${sessions.find((s) => s.id === mine.id) ?? null} faces=${faces} now=${now} offline=${offline} onChanged=${refresh} onRaw=${onRaw} keys=${deckKeys} openers=${openers} drawer=${!docked} onRail=${() => showCard('pending')} health=${health} viewer=${viewer}
    inherit=${pilotOn ? inheritOf(directions, mine.id) : null} />`;
  else if (!selected) pane = html`<${Briefing} overview=${overview} health=${health} timeline=${timeline} now=${now} offline=${offline} onAckPolicy=${() => api.ackPolicy().then(refresh).catch(noteFailure)} news=${news} assisted=${assisted} ToolFace=${ToolFace}
    directions=${directions} directionsLost=${pilotOn && directionsLost} openDirection=${openDirection} onDirections=${directionsDone} onDirectionOpened=${() => setOpenDirection(null)} />`;
  const rail = deckOn && (docked || drawer) && html`<${Rail} key=${mine.id} d=${mine} now=${now} offline=${offline} drawer=${!docked} onClose=${() => (docked ? toggleRail() : setDrawer(false))} openers=${openers} unfold=${unfold} assisted=${assisted} health=${health} news=${news} />`;

  // The account's band takes the room the head leaves and gives way first, all of it in its title. One that warns (a stop,
  // a limit nearly used: red or yellow) takes a row of its own below the widest windows, where the head has no room for
  // it: kept inline, even its first piece made the tally wrap at 1200 (a 68 px head, 135 px for a seven-day warning behind
  // the five hours). Inline, what it says up to the warning is kept whole; the rest gives way by whole groups (D70,
  // words.js bandHead): a group the room cannot hold goes to a line nobody sees (styles.css), so a band with no room for
  // its first group is not drawn at all, never a fragment of it. A chip of its own, it starts its own line of text: its
  // first words are a line's head. A band that knows neither a stop nor a limit says nothing (D100): it is not drawn, and
  // has no title. With several accounts it is the first one's (accountLines), by its name, and what it keeps says the
  // other stopped accounts too; the title has a line for each account anything is known of, its words whole.
  const band = bandHead(accountLines(overview.account ?? null, overview.accounts ?? null, now, { unknown: false, others: width === 'xl' && !bothInline ? 'count' : true }));
  const bandRow = band.kept.length > 0 && width !== 'xl';
  const back = selected && touch.current.returning && html`<a class="touch-back" href="#/touch">← ${t('touch.h')}</a>`;
  return html`<div class=${cx('app', `w-${width}`)} key=${lang}>
    <header class=${cx('top', bandRow && 'has-band-row', pilot && 'has-ap')}>
      <a class="brand" href="#/">Centaur <span>Tower</span></a>
      ${pilot && html`<${PilotChip} status=${pilot} told=${chipTold} wide=${chipWord} offline=${offline} onOff=${switchOff}
        onDeclare=${(part) => setDeclaring({ part, confirming: false })} onConfirm=${(part) => setDeclaring({ part, confirming: true })} />`}
      <div class="tally">${STATES.map((st) => tally(st, sessions.filter((s) => s.status.state === st).length, width))}</div>
      ${band.title && html`<span class=${cx('account-band', band.kept.length > 0 && 'is-kept', band.both && 'is-both')} title=${band.title.split('\n').map(legibleText).join('\n')}>${band.kept.length > 0 && html`<${Pieces} cls="band-kept" pieces=${band.kept} />`}${band.rest.map((g, i) => html`<${Pieces} key=${i} cls="band-group" pieces=${g} />`)}</span>`}
      <div class="top-tools">
        ${!isSnapshot && html`<input ref=${searchRef} class="search" type="search" placeholder=${t('nav.search')} aria-label=${t('nav.search')} onKeyDown=${searchKey} />`}
        <a class="ghost" href="#/" aria-pressed=${route.view === 'home'}>${t('nav.board')}</a>
        <a class="ghost" href="#/timeline" aria-pressed=${route.view === 'timeline'}>${t('nav.timeline')}</a>
        <a class="ghost" href="#/jobs" aria-pressed=${route.view === 'jobs'}>${t('pg.nav.jobs')}</a>
        ${!isSnapshot && html`<button class="ghost top-clients" onClick=${() => setSheet('clients')}>${t('pg.nav.clients')}</button>`}
        <button class="ghost" onClick=${() => setSheet('keys')} title=${t('pg.help.h')} aria-label=${t('pg.help.h')}>?</button>
        <${ViewMenu} faces=${facesOn} onFaces=${switchFaces} snapshot=${isSnapshot} local=${health?.launch && typeof health.launch === 'object' && health.launch.off !== true ? sameComputer : null} onLocal=${switchSameComputer} />
        <button class="ghost" onClick=${toggleLang} lang=${lang === 'ko' ? 'en' : 'ko'} translate=${false}>${t('nav.lang')}</button>
        <span class=${cx('live', offline && 'is-off')} title=${isSnapshot ? '' : t(health?.state?.found === false ? 'state.notFound' : 'watch.tip')}><i></i>${isSnapshot ? t('live.snapshot') : link === 'down' ? t('live.off') : unanswered ? t('live.unanswered') : link === 'live' ? t('live.on') : t('live.connecting')}</span>
      </div>
    </header>
    <div class="shell">
      ${isSnapshot && html`<div class="banner">${t('snapshot.banner', { at: clock(snapshotMeta.generatedAt, true) })}</div>`}
      ${offline && html`<div class="banner is-offline" role="status">${t('offline.banner', { at: clock(updatedAt, true) })}</div>`}
      <${UnfoundBanner} state=${health?.state} />
      ${health?.hooks?.unanswered && html`<${SkippedBanner} unanswered=${health.hooks.unanswered} />`}
      ${pilotOn && !restartShut && directions && html`<${RestartBanner} partitions=${directions.partitions}
        onReview=${(id) => { setOpenDirection(id); navigate('#/'); }} onClose=${() => setRestartShut(true)} />`}
      ${claimNote}
      ${alarmsShown(journalBanners(alarms, health?.pilot ?? null, closedBreaks), health).map((a) => html`<div class="banner is-alarm" role="alert" key=${a.key}>${alarmWords(a, health?.pilot?.parts)}
        ${a.what !== 'journal_chain' && html`<button class="linkish" onClick=${() => setSheet('clients')}>${t('pg.nav.clients')}</button>`}
        <button class="linkish" onClick=${() => closeBanner(a)}>${t('act.close')}</button></div>`)}
      <${ApprovalDock} approvals=${overview.approvals} sessions=${sessions} now=${now} offline=${offline} wide=${width === 'xl' || width === 'l'}
        gaveBack=${mine && !mine.missing && !mine.unloaded ? gaveBackOf(mine, now) : []} approveGrants=${health?.gate?.approveGrants === true} onDecide=${decide} />
      <div class=${cx('layout', selected && 'has-selection', docked && 'has-rail')}>
        <div class="rack-pane">${width !== 's' && back}<${Rack} sessions=${sessions} selectedId=${route.id} now=${now} health=${health} faces=${faces} ToolFace=${ToolFace} /></div>
        <main class="deck-pane" ref=${deckRef}>${width === 's' && back}${pane}</main>
        ${docked && rail}
      </div>
    </div>
    ${!docked && rail}
    ${raw && html`<${RawDrawer} raw=${raw} onClose=${() => setRaw(null)} />`}
    ${sheet === 'keys' && html`<${KeySheet} onClose=${() => setSheet(null)} faces=${!!faces} />`}
    ${sheet === 'clients' && html`<${ClientsSheet} now=${now} onClose=${() => setSheet(null)} />`}
    ${held && html`<${DeclareSheet} key=${`${held.id}/${declaring.round ?? 0}`} part=${held} confirming=${declaring.confirming} said=${declaring.said ?? null} offline=${offline} onClose=${() => setDeclaring(null)}
      onSave=${(body) => sheetDone(() => api.declarePartition(held.id, { ...body, rev: held.rev }))} onConfirm=${() => sheetDone(() => api.confirmPartition(held.id, held.rev))} />`}
  </div>`;
}

if (snapshotMeta?.touch && !location.hash) navigate('#/touch');
render(html`<${App} />`, document.getElementById('app'));
