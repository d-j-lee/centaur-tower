// Requests waiting at the gate. A session is held while one waits, so they are the one thing on
// the board with a clock running against the human: they sit in a band above the board on every
// route and at every width, and the band stays in sight while the page scrolls — never inside a
// view that may not be the one on screen.
//
// The band arrives unasked, on top of whatever the human was about to do. So it takes nothing from
// them: not the click or the key that was already on its way somewhere else, not the keyboard, and
// not what they did to the band itself — how they folded it, what they were typing on a card.
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, count, explain, legible } from './format.js';
import { api, isSnapshot } from './api.js';
import { sessionHash } from './route.js';

// Up to this many requests are shown as cards right away where there is room; more than that, or a
// small window, starts as one bar that opens on request.
const FEW = 2;
const ROOMY = '(min-width: 981px) and (min-height: 621px)';
const NOTE_MAX = 500;      // what the tower keeps of a note
// Allow and Deny do nothing for this long after their card comes on screen or moves: a press that
// was aimed at whatever was there a moment ago must not become a decision.
const SETTLE_MS = 800;

// What the human did to the band, for as long as the page lives (memory only): their own fold or
// unfold, and the reason they were typing for each request. Neither belongs to the card that
// happened to be on screen, so neither goes when cards are re-drawn, folded away or joined by others.
// Kept with them, so that re-drawing the whole page (a change of language) is not taken for news:
// how the band started this time it appeared, and which requests have been on this page before.
const kept = { open: null, notes: new Map(), start: null, seen: new Set() };

/** Why the gate stopped this: the interface's words for a built-in rule, the user's own for a rule they wrote. */
const builtInReason = (a) => tOr(`gate.why.${a.rule}`, null);
/** The exact part that matched, when it is not the whole command anyway. */
const matchedPart = (a) => (a.segment && a.segment.trim() !== a.command.trim() ? a.segment : '');
const who = (session) => (session ? `${session.project} ${session.name || session.branch || ''}`.trim() : '');

/**
 * Where a card's Allow and Deny are, in numbers that scrolling does not change: where the band
 * belongs in the page (the end of whatever is above it), and where the buttons are inside the band.
 * @param {Element} card
 * @returns {number[]|null} null when there is nothing to press
 */
function controlsAt(card) {
  const band = card.closest('.dock');
  const buttons = [...card.querySelectorAll('.approval-act .btn')];
  if (!band || !buttons.length) return null;
  const above = band.previousElementSibling;
  const flow = (above ? above.getBoundingClientRect().bottom : band.parentElement.getBoundingClientRect().top) + window.scrollY;
  const frame = band.getBoundingClientRect();
  const inner = card.parentElement.scrollTop;
  return [flow, ...buttons.flatMap((button) => { const r = button.getBoundingClientRect(); return [r.left - frame.left, r.top - frame.top + inner]; })];
}
const moved = (a, b) => a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > 1);

/**
 * One command waiting at the gate. The human decides on exactly what the card shows: the part that
 * matched the rule first, then the whole command — long ones scroll inside their box, with their length stated.
 * Both read in the order they run, and a character that would reorder the text is shown as its code point (legible()).
 * Allow and Deny take a press only once the card has been where it is for a moment (SETTLE_MS).
 * @param {{a:object, session?:object, now:number, offline?:boolean, settled?:{outcome:string|null}|null,
 *          onDecide:(id:string, decision:string, note:string)=>Promise<void>, onSettled?:(a:object)=>void, onDismiss?:(id:string)=>void}} props
 *   settled: the request stopped waiting before the human's decision arrived; the card says so instead of offering buttons
 */
export function ApprovalCard({ a, session, now, offline, settled, onDecide, onSettled, onDismiss }) {
  const [note, setNoteText] = useState(() => kept.notes.get(a.id) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scrolls, setScrolls] = useState(false);
  const [ready, setReady] = useState(false);     // how the controls look; readyAt is what they go by
  const box = useRef(null);
  const card = useRef(null);
  const place = useRef(null);                    // where the controls were when last looked at
  const readyAt = useRef(Infinity);
  const unseen = useRef(false);                  // drawn or moved while the page was in the background: not on screen yet
  const pressAt = useRef(null);                  // when the press now going on began, if one is
  const timer = useRef(null);
  const forget = useRef(null);
  useEffect(() => { const el = box.current; if (el) setScrolls(el.scrollHeight > el.clientHeight + 1); }, [a.command]);
  const setNote = (text) => { kept.notes.set(a.id, text); setNoteText(text); };

  const hold = () => {
    unseen.current = document.visibilityState !== 'visible';
    readyAt.current = performance.now() + SETTLE_MS;
    setReady(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setReady(true), SETTLE_MS);
  };
  // After every drawing — the band draws its cards again whenever it was laid out anew — look where
  // the controls are. New here, or not where they were: they wait.
  useLayoutEffect(() => {
    const at = card.current ? controlsAt(card.current) : null;
    const before = place.current;
    place.current = at;
    if (at && (!before || moved(before, at))) hold();
  });
  useEffect(() => {
    // A card drawn or moved while the page was in the background has not been on screen there yet: its
    // moment starts when the page is shown. One the human has already seen in its place does not wait again.
    const seen = () => { if (document.visibilityState === 'visible' && unseen.current) hold(); };
    document.addEventListener('visibilitychange', seen);
    return () => { document.removeEventListener('visibilitychange', seen); clearTimeout(timer.current); clearTimeout(forget.current); };
  }, []);

  // A press counts from where it begins: one that began before the controls were ready decides
  // nothing, however late it is let go. A key held down from somewhere else never began here at all.
  const onPress = (e) => {
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    clearTimeout(forget.current);
    if (!e.repeat) pressAt.current = performance.now();
    else if (pressAt.current === null) pressAt.current = -Infinity;
    if (e.type === 'keydown' && pressAt.current < readyAt.current) e.preventDefault();
  };
  // The click a release brings may come a little after it (a tap on a touch screen): the press is remembered until then.
  const onRelease = () => { clearTimeout(forget.current); forget.current = setTimeout(() => { pressAt.current = null; }, 1000); };
  const decide = async (decision) => {
    const began = pressAt.current;
    pressAt.current = null;
    if (performance.now() < readyAt.current || (began !== null && began < readyAt.current)) return;
    setBusy(true); setError('');
    try { await onDecide(a.id, decision, note); } catch (e) {
      // 409: the hook stopped waiting, or another tab decided first. This click decided nothing, and the human must be told.
      if (e.status === 409 && onSettled) onSettled(a);
      else setError(t('approval.err', { why: explain(e) }));
    } finally { setBusy(false); }
  };
  // Not ready is said with aria-disabled, not with the disabled attribute: a control that is switched
  // off drops the keyboard focus that was on it.
  const guard = { 'aria-disabled': ready ? undefined : 'true', onPointerDown: onPress, onKeyDown: onPress, onPointerUp: onRelease, onPointerCancel: onRelease, onKeyUp: onRelease };
  const part = matchedPart(a);
  const at = part ? a.command.indexOf(part) : -1;
  const builtIn = builtInReason(a);
  const label = `approval-cmd-${a.id}`;
  return html`<div class="sheet approval st-needs_you" data-approval=${a.id} ref=${card}>
    <h2>${t('approval.h')}${session && html` <a class="approval-who" href=${sessionHash(a.sessionId)} translate=${false}>${who(session)}</a>`}</h2>
    ${builtIn ? html`<p class="approval-why">${builtIn}</p>` : a.why && html`<p class="approval-why" translate=${false}>${a.why}</p>`}
    <p class="approval-meta">${t('approval.rule')} <code translate=${false}>${a.rule}</code> · ${ago(a.requestedAt, now)}${a.agentId ? ` · ${t('approval.agent')}` : ''}${a.tool && html` · <span translate=${false}>${a.tool}</span>`}${a.cwd && html` · <span class="mono" translate=${false}>${legible(a.cwd)}</span>`}</p>
    ${part && html`<div class="approval-label">${t('approval.part')}</div><code class="approval-segment" translate=${false}>${legible(part)}</code>`}
    <div class="approval-label" id=${label}>${t('approval.full', { n: count(a.command.length) })}${scrolls ? ` — ${t('approval.scroll')}` : ''}</div>
    <pre class="cmd" ref=${box} tabindex="0" role="group" aria-labelledby=${label} translate=${false}>${at < 0 ? legible(a.command) : [legible(a.command.slice(0, at)), html`<mark>${legible(part)}</mark>`, legible(a.command.slice(at + part.length))]}</pre>
    ${settled
      ? html`<div class="approval-gone" role="alert"><p>${t('approval.gone')}${settled.outcome ? ` ${tOr(`approval.was.${settled.outcome}`, '')}` : ''}</p><button class="btn is-small" onClick=${() => onDismiss(a.id)}>${t('act.close')}</button></div>`
      : !isSnapshot && html`<div class="row approval-act">
          <button class="btn is-primary" disabled=${busy || offline} ...${guard} onClick=${() => decide('allow')}>${t('act.allow')}</button>
          <button class="btn is-deny" disabled=${busy || offline} ...${guard} onClick=${() => decide('deny')}>${t('act.deny')}</button>
          <input class="search approval-note" placeholder=${t('approval.note')} aria-label=${t('approval.note')} maxlength=${NOTE_MAX} value=${note} onInput=${(e) => setNote(e.target.value)} />
        </div>
        ${offline && html`<p class="form-error">${t('offline.held')}</p>`}
        ${error && html`<p class="form-error" role="alert">${error}</p>`}
        <p class="approval-restrict">${t('approval.restrict')}</p>`}
  </div>`;
}

/**
 * Every pending request, above the pane: a bar with the count and what the first one asks for,
 * opening to the cards — or the cards at once when they are few and the window has room. How it
 * starts is settled when the band appears; after that only the human folds or unfolds it.
 * @param {{approvals:object[], sessions:object[], now:number, offline:boolean, onDecide:(id:string, decision:string, note:string)=>Promise<void>}} props
 */
export function ApprovalDock({ approvals, sessions, now, offline, onDecide }) {
  const [choice, setChoice] = useState(kept.open);  // the human's own open/closed; null until they use the bar
  const [settled, setSettled] = useState([]);       // requests that stopped waiting under the human's hand: {a, outcome}
  const [news, setNews] = useState(0);              // counts up with every arrival the folded bar has not been opened for
  const [, laidOut] = useState(0);
  const band = useRef(null);
  const order = useRef([]);                         // ids as they came on screen
  const none = approvals.length === 0;
  const ids = approvals.map((a) => a.id).join(' ');
  const gone = settled.filter((s) => !approvals.some((a) => a.id === s.a.id));
  const shown = !none || gone.length > 0;
  // How the band starts depends on the room and on how many are waiting, and is settled once, when it
  // appears. A request that arrives later changes neither that nor what the human chose since: a
  // band that opened or folded by itself would move the page under their pointer.
  // (A snapshot starts folded: there the requests are a record of what was waiting, with nothing to press.)
  if (!shown) kept.start = null;
  else if (kept.start === null) kept.start = !isSnapshot && approvals.length <= FEW && (!window.matchMedia || window.matchMedia(ROOMY).matches);
  const open = none || (choice ?? kept.start);
  // Cards stay in the order they came on screen and a new one goes below them, so none of those already there moves.
  const cards = new Map([...approvals.map((a) => [a.id, a]), ...gone.map((s) => [s.a.id, s.a])]);
  order.current = [...order.current.filter((id) => cards.has(id)), ...[...cards.keys()].filter((id) => !order.current.includes(id))];
  const listed = order.current.join(' ');

  useEffect(() => {
    const fresh = approvals.some((a) => !kept.seen.has(a.id));
    kept.seen = new Set(approvals.map((a) => a.id));
    // A folded bar stays folded when a request arrives. It says so where it is: the count, and a mark that draws the eye.
    if (none) setNews(0);
    else if (fresh && !open) setNews((n) => n + 1);
    for (const id of kept.notes.keys()) if (!cards.has(id)) kept.notes.delete(id);
  }, [ids]);
  // The band stays at the top of the window while the page scrolls under it. The page is told how
  // tall it is (scroll-padding), so a field the browser scrolls into view — on focus, say — stops below it, not under it.
  // Whenever the band or a card changes size the cards are drawn again, so each can see whether its controls moved.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = band.current;
    if (!el) return undefined;
    const measure = () => root.style.setProperty('--dock-h', `${Math.ceil(el.getBoundingClientRect().height) + 8}px`);
    const relaid = () => { measure(); laidOut((n) => n + 1); };
    measure();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(relaid) : null;
    watch?.observe(el);
    for (const each of el.querySelectorAll('.approval')) watch?.observe(each);
    window.addEventListener('resize', relaid);
    return () => { watch?.disconnect(); window.removeEventListener('resize', relaid); root.style.removeProperty('--dock-h'); };
  }, [shown, open, listed]);
  if (!shown) return null;

  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const first = approvals[0];
  const toggle = () => { kept.open = !open; setChoice(!open); setNews(0); };
  const onSettled = (a) => {
    setSettled((list) => [...list.filter((s) => s.a.id !== a.id), { a, outcome: null }]);
    // What became of it — withdrawn by the hook, or decided elsewhere — if the tower can still say.
    api.approvals().then((r) => {
      const outcome = (r.decided ?? []).find((d) => d.id === a.id)?.decision ?? null;
      if (outcome) setSettled((list) => list.map((s) => (s.a.id === a.id ? { ...s, outcome } : s)));
    }).catch(() => {});
  };
  const dismiss = (id) => setSettled((list) => list.filter((s) => s.a.id !== id));
  const card = (a) => html`<${ApprovalCard} key=${a.id} a=${a} session=${byId[a.sessionId]} now=${now} offline=${offline} settled=${settled.find((s) => s.a.id === a.id) ?? null}
    onDecide=${onDecide} onSettled=${onSettled} onDismiss=${dismiss} />`;
  const marked = !open && news > 0;
  return html`<section ref=${band} class=${cx('dock st-needs_you', open && 'is-open')} aria-label=${t('dock.label')}>
    <span class="sr" role="status">${first ? t('dock.live', { n: approvals.length }) : ''}</span>
    ${first && html`<button class=${cx('dock-head', marked && 'is-news')} aria-expanded=${open} onClick=${toggle}>
      ${marked && html`<i class="dock-pulse" key=${news} aria-hidden="true"></i>`}
      <b class="dock-count">${approvals.length}</b>
      <span class="dock-title">${t('dock.h')}</span>
      ${!open && html`<span class="dock-first">
        ${byId[first.sessionId] && html`<b translate=${false}>${who(byId[first.sessionId])}</b>${' '}`}
        ${builtInReason(first) ? html`<span>${builtInReason(first)}</span>${' '}` : first.why && html`<span translate=${false}>${first.why}</span>${' '}`}
        <code translate=${false}>${legible(matchedPart(first) || first.command)}</code>
        ${approvals.length > 1 && html`${' '}<span>${t('items.more', { n: approvals.length - 1 })}</span>`}
      </span>`}
      <span class="hint">${open ? t('bay.hide') : t('dock.show')}</span>
    </button>`}
    ${open && html`<div class="dock-body">${order.current.map((id) => card(cards.get(id)))}</div>`}
  </section>`;
}
