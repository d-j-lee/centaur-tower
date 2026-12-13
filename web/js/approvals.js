// Requests waiting at the gate. A session is held while one waits, so they are the one thing on
// the board with a clock running against the human: they sit in a band above the board on every
// route and at every width, and the band stays in sight while the page scrolls — never inside a
// view that may not be the one on screen.
//
// The board carries each request's head (D41): the first characters of the command, its length and its lines. The
// card asks for the whole command and draws it; Allow and Deny wait until it is on screen, and then a moment more
// (D19). A decision says how much of the command was shown: all of it for an allow, what was drawn for a deny.
// With the whole command comes the session's north star, which the card says with where it came from (D81): what the
// session is for, beside a decision on what it is about to do. Allow and Deny are of one weight there.
//
// The band arrives unasked, on top of whatever the human was about to do. So it takes nothing from
// them: not the click or the key that was already on its way somewhere else, not the keyboard, and
// not what they did to the band itself — how they folded it, what they were typing on a card.
import { html, cx, store, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, count, explain, legible, legibleText, marked } from './format.js';
import { api, isSnapshot } from './api.js';
import { sessionHash } from './route.js';
import { gaveBackWhy, gaveBackHead } from './pending.js';
import { nameText } from './rack.js';

// Up to this many requests are shown as cards right away where there is room; more than that, or a
// small window, starts as one bar that opens on request.
const FEW = 2;
const ROOMY = '(min-width: 981px) and (min-height: 621px)';
// Beyond this many, the rest are one row each, which opens the card.
const CARDS_SHOWN = 5;
const NOTE_MAX = 500;      // what the tower keeps of a note
// Allow and Deny do nothing for this long after their card comes on screen or moves: a press that
// was aimed at whatever was there a moment ago must not become a decision.
const SETTLE_MS = 800;
// A request the gate gave back to the terminal stays in the band of its session this long (ARCHITECTURE, the approvals area).
const GIVEN_BACK_MS = 10 * 60_000;
const OPEN_KEY = 'centaur.band';

// What the human did to the band, for as long as the page lives (memory only): the reason they were typing for each
// request, the requests they opened from the list, those whose trace they put away. Neither belongs to the card that
// happened to be on screen, so neither goes when cards are re-drawn, folded away or joined by others. Kept with them,
// so that re-drawing the whole page (a change of language) is not taken for news: how the band started this time it
// appeared, and which requests have been on this page before. Their own fold or unfold is kept in the browser.
const kept = { notes: new Map(), start: null, seen: new Set(), opened: new Set(), dismissed: new Set() };
/** Whole commands as the tower gave them, by request: asked for once. */
const wholes = new Map();
/** Requests whose command did not fit one line of the compact row: they keep the card. */
const tooWide = new Set();

/** Why the gate stopped this: the interface's words for a built-in rule, the user's own for a rule they wrote. */
const builtInReason = (a) => tOr(`gate.why.${a.rule}`, null);
/** The exact part that matched, when it is not the whole command anyway. */
const matchedPart = (command, segment) => (segment && segment.trim() !== command.trim() ? segment : '');
/** The session's one name: its label, the project second. */
const who = (session) => (session ? nameText(session) : '');
/** Whether the head is the whole command: one line, no longer than the head. */
const headIsWhole = (a) => typeof a.head === 'string' && Number.isInteger(a.length) && a.head.length >= a.length;
/** A request that may take the compact row: one line, short enough that the head is all of it. */
const oneLine = (a) => headIsWhole(a) && (a.lines ?? 1) <= 1 && !tooWide.has(a.id);

/**
 * What the allow of a request says it does (D7, D81, D84): its name is the act — without gate.approveGrants it only lifts
 * the tower's brake, and Claude Code's own check may still ask. In a headless session that second ask has no terminal
 * and is a denial (GROUND-TRUTH §3), which the card's existing line says at its end; no line is added.
 * @param {{grants:boolean, headless:boolean}} o
 * @returns {{label:string, ask:string|null}} interface keys: the allow button's words, and the headless tail or null
 */
export function allowWords({ grants, headless }) {
  return { label: grants ? 'act.allow' : 'act.allow.brake', ask: headless === true && !grants ? 'approval.headless.ask' : null };
}

/** The words that say where a north star came from, by the source the tower gave (deck.js says them alike). */
const NORTH_FROM = { human: 'deck.north.human', 'first-prompt': 'deck.north.first' };
/** The same in short, for the one-line row, where every word it takes is the text's (the line's title says them in full). */
const NORTH_FROM_SHORT = { human: 'pg.ap.north.human', 'first-prompt': 'pg.ap.north.first' };

/**
 * The session's north star as the tower gave it with the whole command (Index.approvalNorthStar, D81): a pin the human
 * confirmed in this run, else the first prompt that states the work of a session somebody sits at — always with where it
 * came from; nothing when the tower gave none or a source it has no words for. It is what came with this request's
 * command, kept with it (`wholes`): a pin changed while the request waits does not change the words on the card.
 * It takes no line of its own: it comes after the card is drawn, and a line of its own would move the buttons it came
 * over (D19) — or, under them, push the first screen down by its height. It takes the room left on a line the card already
 * has, beside the command it is to be weighed against: on the card the line that names the whole command, after its
 * label; in the one-line row the command's own line, after the command, where it says where it came from in short words
 * (`short`) so that the text has room. It gives way first (never the label or the command). The whole line carries its
 * title, so that the pointer anywhere on it shows it: the label, where it came from in full, and the whole headline.
 * Drawn as the briefing draws a prompt: a character that would reorder the words or hide among them is shown as its mark,
 * in the text (marked()) and in the title (legibleText()); the words keep the direction they are written in.
 * @param {{star?:{text:string, source:string}|null, short?:boolean}} props
 */
function NorthLine({ star, short = false }) {
  const from = star && typeof star.text === 'string' && star.text ? NORTH_FROM[star.source] : null;
  if (!from) return null;
  // The title holds the session's words, so the line is not for translating (translate="no"); the label and where it came
  // from, the interface's words, are again (translate="yes").
  const title = `${t('deck.north')} · ${t(from)} · ${legibleText(star.text)}`;
  return html`<span class="approval-north" title=${title} translate=${false}><span translate=${true}><b>${t('deck.north')}</b> · ${t(short ? NORTH_FROM_SHORT[star.source] : from)} · </span><span class="approval-north-text">${marked(star.text)}</span></span>`;
}

/** m:ss to the deadline (h:mm:ss from an hour), or '' when there is none. */
export function countdown(deadline, now) {
  if (!Number.isFinite(deadline)) return '';
  const left = Math.max(0, Math.ceil((deadline - now) / 1000));
  const two = (v) => String(v).padStart(2, '0');
  if (left >= 3600) return `${Math.floor(left / 3600)}:${two(Math.floor(left / 60) % 60)}:${two(left % 60)}`;
  return `${Math.floor(left / 60)}:${two(left % 60)}`;
}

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

/** How long a card waits before it asks again for a command it could not have: 1 s, twice as long each time, up to 30 s. */
const RETRY_MS = 1000;
const RETRY_MAX_MS = 30_000;
export const retryAfter = (tries) => Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, tries - 1));

/**
 * The whole command of a request: { whole } once it came, { failed } while it has not (gone: 404). A failure that may
 * pass (the tower restarting, an answer lost) is asked again, later each time, for as long as the card is there; until
 * the whole command is here the card stays closed to an allow. Only "gone" and a page the tower no longer knows stop it.
 */
function useWhole(a) {
  const [got, setGot] = useState(() => wholes.get(a.id) ?? null);
  useEffect(() => {
    if (got?.whole || isSnapshot) return undefined;
    let live = true;
    let timer = null;
    let tries = 0;
    const askAgain = () => { timer = setTimeout(fetchWhole, retryAfter(tries)); };
    const fetchWhole = () => {
      tries += 1;
      api.approval(a.id).then((x) => {
        if (!live) return;
        if (x && typeof x.command === 'string') { const value = { whole: x }; wholes.set(a.id, value); setGot(value); return; }
        setGot({ failed: 'shape' });
        askAgain();
      }, (e) => {
        if (!live) return;
        if (e.status === 404) { setGot({ failed: 'gone', error: e }); return; }
        setGot({ failed: 'error', error: e });
        if (e.status !== 401) askAgain();
      });
    };
    fetchWhole();
    return () => { live = false; clearTimeout(timer); };
  }, [a.id]);
  return got;
}

/** The seconds left, ticking: a fixed-width clock, so its ticking moves nothing beside it. */
function Clock({ deadline }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!Number.isFinite(deadline)) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  const left = countdown(deadline, now);
  if (!left) return null;
  return html`<span class=${cx('approval-clock', deadline - now < 30_000 && 'is-short')} title=${t('pg.ap.deadline')} role="timer">${t('pg.ap.left', { t: left })}</span>`;
}

/**
 * One command waiting at the gate. The human decides on exactly what the card shows: the part that matched the rule
 * first, then the whole command — long ones scroll inside their box, with their length stated. Both read in the order
 * they run, and a character that would reorder the text is shown as its code point (legible()). Allow and Deny take a
 * press only once the whole command is on the card and the card has been where it is for a moment (SETTLE_MS).
 * `compact`: one row, for a command that fits one line; the card goes back to its full form if it does not fit.
 * What Allow does is said as the hook filed the request (its `grants`): that is what the hook will do with an allow.
 * @param {{a:object, session?:object, now:number, offline?:boolean, compact?:boolean, approveGrants?:boolean, settled?:{outcome:string|null, by?:string|null}|null,
 *          onDecide:(id:string, decision:string, note:string, shownLength:number)=>Promise<void>, onSettled?:(a:object, e?:any)=>void,
 *          onDismiss?:(id:string)=>void, onWide?:()=>void}} props
 *   a: the request's head (id, sessionId, rule, why, tool, cwd, agentId, requestedAt, deadline, head, length, lines, grants) ·
 *   approveGrants: gate.approveGrants as the page last read the policy, for a request that does not say (an older hook's) ·
 *   settled: the request stopped waiting before the human's decision arrived; the card says so instead of offering buttons
 */
function ApprovalCard({ a, session, now, offline, compact = false, approveGrants = false, settled, onDecide, onSettled, onDismiss, onWide }) {
  const [note, setNoteText] = useState(() => kept.notes.get(a.id) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scrolls, setScrolls] = useState(false);
  const [ready, setReady] = useState(false);     // how the controls look; readyAt is what they go by
  const got = useWhole(a);
  const box = useRef(null);
  const card = useRef(null);
  const place = useRef(null);                    // where the controls were when last looked at
  const readyAt = useRef(Infinity);
  const unseen = useRef(false);                  // drawn or moved while the page was in the background: not on screen yet
  const pressAt = useRef(null);                  // when the press now going on began, if one is
  const timer = useRef(null);
  const forget = useRef(null);
  const whole = got?.whole ?? null;
  // What is on the card: the whole command once it came; until then the head (the whole of a short one).
  const command = whole ? whole.command : a.command ?? a.head ?? '';
  const complete = !!whole || (isSnapshot && headIsWhole(a));
  const gone = got?.failed === 'gone';
  useEffect(() => { const el = box.current; if (el) setScrolls(el.scrollHeight > el.clientHeight + 1); }, [command, compact]);
  const setNote = (text) => { kept.notes.set(a.id, text); setNoteText(text); };

  const hold = () => {
    unseen.current = document.visibilityState !== 'visible';
    readyAt.current = performance.now() + SETTLE_MS;
    setReady(false);
    clearTimeout(timer.current);
    // A timer can fire a little before its time by the page's clock: the controls never look ready before they are.
    const settle = () => {
      const left = readyAt.current - performance.now();
      if (left > 0) timer.current = setTimeout(settle, Math.ceil(left));
      else setReady(true);
    };
    timer.current = setTimeout(settle, SETTLE_MS);
  };
  // After every drawing — the band draws its cards again whenever it was laid out anew — look where
  // the controls are. New here, or not where they were: they wait. A compact row whose command runs past its end
  // is not one line on screen: it becomes the card.
  useLayoutEffect(() => {
    if (compact && box.current && box.current.scrollWidth > box.current.clientWidth + 1) { tooWide.add(a.id); onWide?.(); }
    const at = card.current ? controlsAt(card.current) : null;
    const before = place.current;
    place.current = at;
    if (at && (!before || moved(before, at))) hold();
  });
  // The whole command arriving is the card coming on screen as it will be decided on: its moment starts again.
  useEffect(() => { if (whole) hold(); }, [!!whole]);
  // Gone before the whole command could be asked for: nothing on the card can count, and the human is told.
  useEffect(() => { if (gone && onSettled && !settled) onSettled(a, got.error); }, [gone]);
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
  // An allow needs the whole command on the card; a deny can be made on the part that was drawn, when the rest
  // could not be had (the tower did not answer).
  const canAllow = complete;
  const canDeny = complete || got?.failed === 'error';
  const decide = async (decision) => {
    const began = pressAt.current;
    pressAt.current = null;
    if (performance.now() < readyAt.current || (began !== null && began < readyAt.current)) return;
    if (decision === 'allow' ? !canAllow : !canDeny) return;
    setBusy(true); setError('');
    // How much of the command was on the card: all of it for an allow; for a deny, what was drawn.
    const shown = decision === 'allow' ? command.length : Math.min(command.length, Number.isInteger(a.length) ? a.length : command.length);
    try { await onDecide(a.id, decision, note, shown); } catch (e) {
      // 409: the hook stopped waiting, or another tab decided first. This click decided nothing, and the human must be told.
      if (e.status === 409 && e.code === 'not_pending' && onSettled) onSettled(a, e);
      else setError(t('approval.err', { why: explain(e) }));
    } finally { setBusy(false); }
  };
  // Not ready is said with aria-disabled, not with the disabled attribute: a control that is switched
  // off drops the keyboard focus that was on it.
  const guard = (can) => ({ 'aria-disabled': ready && can ? undefined : 'true', onPointerDown: onPress, onKeyDown: onPress, onPointerUp: onRelease, onPointerCancel: onRelease, onKeyUp: onRelease });
  const part = matchedPart(command, whole?.segment ?? a.segment ?? '');
  const at = part ? command.indexOf(part) : -1;
  const shownCommand = at < 0 ? legible(command) : [legible(command.slice(0, at)), html`<mark>${legible(part)}</mark>`, legible(command.slice(at + part.length))];
  const builtIn = builtInReason(a);
  const label = `approval-cmd-${a.id}`;
  const cwd = whole?.cwd ?? a.cwd;
  // What an allow does here: under gate.approveGrants it also skips Claude Code's own check, otherwise it only lifts the brake.
  const grants = [a.grants, whole?.grants].find((v) => typeof v === 'boolean') ?? approveGrants === true;
  const allowSays = t(grants ? 'arm.grants' : 'approval.restrict');
  const allow = allowWords({ grants, headless: session?.headless === true });
  const asksAgain = allow.ask ? ` · ${t(allow.ask)}` : '';
  const reason = builtIn ? html`<span class="approval-why">${builtIn}</span>` : a.why && html`<span class="approval-why" translate=${false}>${a.why}</span>`;
  const meta = html`${t('approval.rule')} <code translate=${false}>${a.rule}</code> · ${ago(a.requestedAt, now)}${a.agentId ? ` · ${t('approval.agent')}` : ''}${a.tool && html` · <span translate=${false}>${a.tool}</span>`}${cwd && html` · <span class="mono" translate=${false}>${legible(cwd)}</span>`}${compact ? asksAgain : ''}`;
  const waiting = !complete && !gone && html`<span class="muted approval-wait" role="status">${got?.failed === 'error' ? t('pg.ap.failed', { why: explain(got.error) }) : t('pg.ap.loading')}</span>`;
  const controls = settled
    ? html`<div class="approval-gone" role="alert"><p>${t('approval.gone')}${settled.outcome ? ` ${tOr(`approval.was.${settled.outcome}`, '')}` : ''}${settled.by ? ` ${t('pg.ap.by', { by: settled.by })}` : ''}</p><button class="btn is-small" onClick=${() => onDismiss(a.id)}>${t('act.close')}</button></div>`
    : !isSnapshot && html`<div class="row approval-act">
        <button class="btn is-primary" disabled=${busy || offline} ...${guard(canAllow)} title=${compact ? allowSays : undefined} onClick=${() => decide('allow')}>${t(allow.label)}</button>
        <button class="btn is-deny" disabled=${busy || offline} ...${guard(canDeny)} onClick=${() => decide('deny')}>${t('act.deny')}</button>
        <input class="search approval-note" placeholder=${t('approval.note')} aria-label=${t('approval.note')} maxlength=${NOTE_MAX} value=${note} onInput=${(e) => setNote(e.target.value)} />
      </div>`;
  if (compact) {
    return html`<div class="sheet approval is-compact st-needs_you" data-approval=${a.id} ref=${card}>
      <div class="approval-line">
        <p class="approval-meta">${session && html`<a class="approval-who" href=${sessionHash(a.sessionId)} translate=${false}>${who(session)}</a> · `}${reason}${reason && ' · '}${meta}</p>
        <div class="approval-cmdline">
          <code class="cmd" ref=${box} tabindex="0" aria-label=${t('approval.full', { n: count(command.length) })} translate=${false}>${shownCommand}</code>
          ${!settled && html`<${NorthLine} star=${whole?.northStar} short=${true} />`}
        </div>
      </div>
      <${Clock} deadline=${a.deadline} />
      ${controls}
      ${(offline || error || (waiting && got?.failed)) && html`<div class="approval-notes">${waiting}${offline && html`<span class="form-error">${t('offline.held')}</span>`}${error && html`<span class="form-error" role="alert">${error}</span>`}</div>`}
      ${waiting && !got?.failed && html`<span class="sr" role="status">${t('pg.ap.loading')}</span>`}
    </div>`;
  }
  return html`<div class="sheet approval st-needs_you" data-approval=${a.id} ref=${card}>
    <h2>${t('approval.h')}${session && html` <a class="approval-who" href=${sessionHash(a.sessionId)} translate=${false}>${who(session)}</a>`}<${Clock} deadline=${a.deadline} /></h2>
    ${builtIn ? html`<p class="approval-why">${builtIn}</p>` : a.why && html`<p class="approval-why" translate=${false}>${a.why}</p>`}
    <p class="approval-meta">${meta}</p>
    ${part && html`<div class="approval-label">${t('approval.part')}</div><code class="approval-segment" translate=${false}>${legible(part)}</code>`}
    <div class="approval-label approval-labelline">
      <span class="approval-labeltext" id=${label}>${t('approval.full', { n: count(Number.isInteger(a.length) ? a.length : command.length) })}${scrolls ? ` — ${t('approval.scroll')}` : ''}</span>
      ${!settled && html`<${NorthLine} star=${whole?.northStar} />`}
    </div>
    <pre class="cmd" ref=${box} tabindex="0" role="group" aria-labelledby=${label} translate=${false}>${shownCommand}${!complete && command.length < (a.length ?? 0) ? '…' : ''}</pre>
    ${waiting && html`<p>${waiting}</p>`}
    ${controls}
    ${!settled && !isSnapshot && html`${offline && html`<p class="form-error">${t('offline.held')}</p>`}
      ${error && html`<p class="form-error" role="alert">${error}</p>`}
      <p class="approval-restrict">${allowSays}${asksAgain}</p>`}
  </div>`;
}

/** A request beyond the first five: one row, which opens its card. */
const ListRow = ({ a, session, now, onOpen }) => html`<li class="approval-row" data-approval=${a.id}>
  <button class="linkish" onClick=${() => onOpen(a.id)}>
    ${session && html`<b translate=${false}>${who(session)}</b> `}<code translate=${false}>${legible(a.head ?? '')}${headIsWhole(a) ? '' : '…'}</code>
    <span class="muted"> · ${ago(a.requestedAt, now)}</span></button><${Clock} deadline=${a.deadline} /></li>`;

/**
 * The trace of a request of the open session the tower did not decide — given back to its terminal, or stepped aside
 * from because nobody watched: what it was, why, and when — for ten minutes, or until the human puts it away.
 */
function GaveBack({ x, now, onDismiss }) {
  const why = x.decision === 'withdrawn' ? x.note : 'expired';
  return html`<div class="dock-back" role="status" data-gave-back=${x.id}>
    <b>${gaveBackHead({ why, headless: x.headless === true })}</b>
    <code translate=${false}>${legible(x.head ?? '')}${(x.length ?? 0) > (x.head ?? '').length ? '…' : ''}</code>
    <span>${gaveBackWhy(why)}</span>
    <span class="muted">${ago(x.decidedAt, now)}</span>
    <button class="linkish" onClick=${() => onDismiss(x.id)}>${t('act.close')}</button>
  </div>`;
}

/**
 * The requests of the open session that the gate gave back to its terminal within the last ten minutes: the latest one,
 * with whether the session is headless — where one given back was a denial.
 * @param {object|null} d the open session's lite detail
 */
export function gaveBackOf(d, now) {
  const list = Array.isArray(d?.approvalsDecided) ? d.approvalsDecided : [];
  const back = list.filter((x) => x && (x.decision === 'withdrawn' || x.decision === 'expired') && now - (x.decidedAt ?? 0) < GIVEN_BACK_MS && !kept.dismissed.has(x.id));
  return back.slice(-1).map((x) => ({ ...x, headless: d?.headless === true }));
}

/**
 * Every pending request, above the pane: a bar with the count and what the first one asks for,
 * opening to the cards — or the cards at once when they are few and the window has room. How it
 * starts is settled when the band appears; after that only the human folds or unfolds it (remembered here).
 * @param {{approvals:object[], sessions:object[], now:number, offline:boolean, wide?:boolean, gaveBack?:object[],
 *   approveGrants?:boolean, onDecide:(id:string, decision:string, note:string, shownLength:number)=>Promise<void>}} props
 *   approvals: heads · wide: the window is wide enough for one-row requests · gaveBack: gaveBackOf() the open session ·
 *   approveGrants: the policy as the page last read it, for the requests that do not say what their allow does
 */
export function ApprovalDock({ approvals, sessions, now, offline, wide = false, gaveBack = [], approveGrants = false, onDecide }) {
  const [choice, setChoice] = useState(() => { const v = store(OPEN_KEY); return v === '1' ? true : v === '0' ? false : null; });
  const [settled, setSettled] = useState([]);       // requests that stopped waiting under the human's hand: {a, outcome, by}
  const [news, setNews] = useState(0);              // counts up with every arrival the folded bar has not been opened for
  const [, laidOut] = useState(0);
  const [, putAway] = useState(0);
  const band = useRef(null);
  const order = useRef([]);                         // ids as they came on screen
  const none = approvals.length === 0;
  const ids = approvals.map((a) => a.id).join(' ');
  const gone = settled.filter((s) => !approvals.some((a) => a.id === s.a.id));
  const back = gaveBack.filter((x) => !kept.dismissed.has(x.id));
  const shown = !none || gone.length > 0 || back.length > 0;
  // How the band starts depends on the room and on how many are waiting, and is settled once, when it
  // appears. A request that arrives later changes neither that nor what the human chose since: a
  // band that opened or folded by itself would move the page under their pointer.
  // (A snapshot starts folded: there the requests are a record of what was waiting, with nothing to press.)
  if (none) kept.start = null;
  else if (kept.start === null) kept.start = !isSnapshot && approvals.length <= FEW && (!window.matchMedia || window.matchMedia(ROOMY).matches);
  const open = none || (choice ?? kept.start);
  // Cards stay in the order they came on screen and a new one goes below them, so none of those already there moves.
  const cards = new Map([...approvals.map((a) => [a.id, a]), ...gone.map((s) => [s.a.id, s.a])]);
  order.current = [...order.current.filter((id) => cards.has(id)), ...[...cards.keys()].filter((id) => !order.current.includes(id))];
  // The first five are cards, and any the human opened from the list; the rest are one row each.
  const asCard = order.current.filter((id, i) => i < CARDS_SHOWN || kept.opened.has(id) || gone.some((s) => s.a.id === id));
  const asRow = order.current.filter((id) => !asCard.includes(id));
  const listed = `${asCard.join(' ')}|${asRow.join(' ')}`;
  const row = open && asCard.length === 1 && !asRow.length && wide && oneLine(cards.get(asCard[0])) && !gone.length;

  useEffect(() => {
    const fresh = approvals.some((a) => !kept.seen.has(a.id));
    kept.seen = new Set(approvals.map((a) => a.id));
    // A folded bar stays folded when a request arrives. It says so where it is: the count, and a mark that draws the eye.
    if (none) setNews(0);
    else if (fresh && !open) setNews((n) => n + 1);
    for (const id of kept.notes.keys()) if (!cards.has(id)) kept.notes.delete(id);
    for (const id of kept.opened) if (!cards.has(id)) kept.opened.delete(id);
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
  }, [shown, open, listed, row]);
  if (!shown) return null;

  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const first = approvals[0];
  const toggle = () => { store(OPEN_KEY, open ? '0' : '1'); setChoice(!open); setNews(0); };
  const onSettled = (a, e) => {
    // The refusal says what became of it — withdrawn by the hook, or decided elsewhere, and by whom — when the tower knows.
    const said = e && typeof e.decision === 'string' ? { outcome: e.decision, by: e.decidedBy ?? null } : null;
    setSettled((list) => [...list.filter((s) => s.a.id !== a.id), { a, outcome: said?.outcome ?? null, by: said?.by ?? null }]);
    if (said) return;
    api.approvals().then((r) => {
      const was = (r.decided ?? []).find((d) => d.id === a.id);
      if (was?.decision) setSettled((list) => list.map((s) => (s.a.id === a.id ? { ...s, outcome: was.decision, by: was.decidedBy ?? null } : s)));
    }).catch(() => {});
  };
  const dismiss = (id) => setSettled((list) => list.filter((s) => s.a.id !== id));
  const openCard = (id) => { kept.opened.add(id); laidOut((n) => n + 1); };
  const card = (a, compact) => html`<${ApprovalCard} key=${a.id} a=${a} session=${byId[a.sessionId]} now=${now} offline=${offline} compact=${compact} approveGrants=${approveGrants}
    settled=${settled.find((s) => s.a.id === a.id) ?? null} onDecide=${onDecide} onSettled=${onSettled} onDismiss=${dismiss} onWide=${() => laidOut((n) => n + 1)} />`;
  const marked = !open && news > 0;
  const firstText = first ? (first.head ?? first.command ?? '') : '';
  return html`<section ref=${band} class=${cx('dock st-needs_you', open && 'is-open', row && 'is-row')} aria-label=${t('dock.label')}>
    <span class="sr" role="status">${first ? t('dock.live', { n: approvals.length }) : ''}</span>
    ${first && html`<button class=${cx('dock-head', marked && 'is-news')} aria-expanded=${open} onClick=${toggle}>
      ${marked && html`<i class="dock-pulse" key=${news} aria-hidden="true"></i>`}
      <b class="dock-count">${approvals.length}</b>
      <span class="dock-title">${t('dock.h')}</span>
      ${!open && html`<span class="dock-first">
        ${byId[first.sessionId] && html`<b translate=${false}>${who(byId[first.sessionId])}</b>${' '}`}
        ${builtInReason(first) ? html`<span>${builtInReason(first)}</span>${' '}` : first.why && html`<span translate=${false}>${first.why}</span>${' '}`}
        <code translate=${false}>${legible(firstText)}${headIsWhole(first) ? '' : '…'}</code>
        ${approvals.length > 1 && html`${' '}<span>${t('items.more', { n: approvals.length - 1 })}</span>`}
      </span>`}
      ${!row && html`<span class="hint">${open ? t('bay.hide') : t('dock.show')}</span>`}
    </button>`}
    ${open && (asCard.length > 0 || asRow.length > 0) && html`<div class="dock-body">
      ${asCard.map((id) => card(cards.get(id), wide && oneLine(cards.get(id)) && !gone.some((s) => s.a.id === id)))}
      ${asRow.length > 0 && html`<ul class="approval-rows" aria-label=${t('pg.ap.more', { n: asRow.length })}>${asRow.map((id) => html`<${ListRow} key=${id} a=${cards.get(id)} session=${byId[cards.get(id).sessionId]} now=${now} onOpen=${openCard} />`)}</ul>`}
    </div>`}
    ${back.map((x) => html`<${GaveBack} key=${x.id} x=${x} now=${now} onDismiss=${(id) => { kept.dismissed.add(id); putAway((n) => n + 1); }} />`)}
  </section>`;
}
