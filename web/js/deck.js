// The deck: one session in full — who it is, what it was asked, where it stands, what it did turn by turn, and the
// controls for stepping in. It reads the lite detail (D38): the summary, a page of the turn index, the last turn whole,
// the decisions; a tab that needs more (the commands, the subagents) asks its own route when it is opened.
import { html, cx, store, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, clock, compact, count, dur, explain, heldFor, legible, legibleText, marked, since } from './format.js';
import { COMMANDS_PAGE, api, commandsReader, isSnapshot } from './api.js';
import { Face, Fuel, Pieces, SessionName, nameOf, nowText, stripNow } from './rack.js';
import { branchWords, changesWords, compactionWords, metaWords, sinceWords } from './words.js';
import { noEndWords } from './ledger.js';
import { Story } from './story.js';
import { sessionHash } from './route.js';
import { SHELLS, resumeLine, shellOf } from './shellquote.js';
import { FlowTab, ReportsTab, foldAllIn } from './flow.js';
import { QuickCompose, holdForReopen, recheckText, seedCompose, useDraft } from './notes.js';
import { JobsTab } from './jobs.js';
import { WorkspaceTab, filesSaid } from './workspace.js';
import { pendingOf } from './pending.js';
import { useModal } from './modal.js';
import { Icon } from './icons.js';
import { stopOf, stopTakesBack } from './delivery.js';
import { LAUNCH_WORDS, REFUSAL_WORDS, launchWhy, reopenLink } from './deeplink.js';

const VERIFYING = ['test', 'typecheck', 'lint', 'build'];
// The tower's own limit (MAX_NORTH_STAR in src/server/validate.js): a field never holds more than a save can carry.
const NORTH_STAR_MAX = 2000;
/** The tabs, in the order of their keys 1–6. */
export const TABS = ['flow', 'reports', 'workspace', 'commands', 'jobs', 'tasks'];
const TAB_WORDS = { flow: 'pg.tab.flow', reports: 'pg.tab.reports', workspace: 'pg.tab.workspace', commands: 'tab.commands', jobs: 'pg.tab.jobs', tasks: 'pg.tab.tasks' };
// Modes that let the session change files (or anything) without asking: the badge takes the warning colour and leads the
// head's line of facts, whose end gives way when the line is longer than the head (wider than 980 px): a warning is never
// what is cut. Any other mode stays among the facts.
const LOOSE_MODES = new Set(['acceptEdits', 'bypassPermissions']);
const LOOKED_KEY = 'centaur.looked';
const LOOKED_KEPT = 200;

/**
 * When this page last showed the human a session, as this browser remembers it (at most LOOKED_KEPT sessions).
 * With `at`, remembers that time; returns what was remembered before.
 */
export function lookedAt(id, at) {
  let all = {};
  try { all = JSON.parse(store(LOOKED_KEY) || '{}') || {}; } catch { all = {}; }
  const before = Number.isFinite(all[id]) ? all[id] : null;
  if (Number.isFinite(at)) {
    delete all[id];
    all[id] = at;
    const ids = Object.keys(all);
    for (const old of ids.slice(0, Math.max(0, ids.length - LOOKED_KEPT))) delete all[old];
    store(LOOKED_KEY, JSON.stringify(all));
  }
  return before;
}

/** Whether a turn runs that a stop would reach — stopOf()'s answer for the session as if its hook were seen (D85). */
export const stopRuns = (d) => !!d && typeof d === 'object' && stopOf({ ...d, hooked: true }) !== null;
/** How long the mark of a stop that ended stays in the deck's stop place (design-truth §4.6). */
export const STOP_SHOWN_MS = 10 * 60_000;
/** How long the stop button's confirm place stays open: the second press within it asks the tower (D85). */
export const STOP_CONFIRM_MS = 5000;
/**
 * How long the confirm takes no press after it opens, as long as the approval cards' moment (D19): it opens where the
 * button was, so the second click of a double click, or an Enter on its way, would otherwise be the second press.
 */
export const STOP_SETTLE_MS = 800;
/** What the deck says of a stop that ended or ran out, by what became of it (the detail's `outcome`, stopOutcome's). */
const STOP_ENDED = { stopped: 'stop.ended', first: 'stop.ended.first', agentFirst: 'stop.ended.agentFirst', failed: 'stop.ended.failed', unconfirmed: 'stop.ended.unconfirmed',
  expired: 'stop.expired', agentExpired: 'stop.expired.agent', deniedExpired: 'stop.expired.denied' };
/** The hook point a stop went out at, in the words a directive's is said with (`f.via.*`); one with none, as it came. */
const viaWords = (via) => (typeof via === 'string' && via ? tOr(`f.via.${via}`, via) : '');

/**
 * What the deck's stop place shows (D85), from the stop the tower holds for the session (the detail's `stop`, design-truth
 * §4.5) and what a stop would do now (web/js/delivery.js stopOf, the routes' own conditions). A stop that stands takes the
 * button's place: requested (with cancel, where the desk would take it back: delivery.js stopTakesBack), taken by the
 * hook — which is not yet a stopped turn (review-truth 2) —, taken by a subagent's hook, or, where the tower sees it is
 * not reaching the session (`unreached`), the alarm and Esc in its terminal. A stop that ended is said for STOP_SHOWN_MS as the index made of it (the detail's `outcome`, src/core/flow.js
 * stopOutcome — the reading the ledger and the terminals say, D46; the deck does not read the record a second way): the
 * turn stopped (the index saw it at rest after the hook took it, with no further call to the model; review-truth 2);
 * taken, while the index may still see that (said as taken); no hook took it: the turn ended before the stop reached it
 * (review-truth 3) — or, where a subagent's hook took it, that, and the turn ended without it; the turn it was for failed;
 * not confirmed; withdrawn after fifteen minutes with no hook point — or, where a subagent's hook took it, that, and the
 * session's own turn reached no hook point of its own in that time; where it denied the waiting approval request, that,
 * and no hook point came in that time (never "withdrawn": either went to the session, D46). A
 * record with no outcome the deck knows claims nothing. A new turn then has the button beside it. A stop taken back says nothing. Where
 * nothing runs that a stop would reach (stopOf says so of the session as if its hook were seen) there is no button, hook
 * or none: a finished deck of a session without the plugin carries no switched-off stop (D100).
 * @param {object|null} d the lite detail · @param {number} now
 * @returns {{mark:{key:string, vars?:object, alarm:boolean, cancel:boolean}|null, button:{can:boolean, key:string}|null, stop:object|null}}
 */
export function stopView(d, now) {
  const rec = d?.stop && typeof d.stop === 'object' ? d.stop : null;
  const button = stopRuns(d) ? stopOf(d) : null;
  const out = (mark, b = null) => ({ mark, button: b, stop: rec });
  if (!rec) return out(null, button);
  if (rec.status === 'armed' || rec.status === 'applied') {
    // Taken back only where the desk would take it back (delivery.js stopTakesBack: not after any hook took it, nor once
    // it denied a waiting request, A5) — one predicate for every surface that offers it (D46).
    const cancel = stopTakesBack(rec);
    if (rec.unreached === true) return out({ key: 'stop.unreached', alarm: true, cancel });
    if (rec.status === 'applied') return out({ key: 'stop.applied', vars: { via: viaWords(rec.appliedVia), ago: ago(rec.appliedAt, now) }, alarm: false, cancel });
    if (rec.agentHits > 0) return out({ key: 'stop.applied.agent', alarm: false, cancel });
    return out({ key: 'stop.armed', alarm: false, cancel });
  }
  const shown = Number.isFinite(rec.endedAt) && now - rec.endedAt < STOP_SHOWN_MS;
  if (!shown || (rec.status !== 'ended' && rec.status !== 'expired')) return out(null, button);
  const said = (key, vars) => out({ key, ...(vars ? { vars } : {}), alarm: false, cancel: false }, button);
  if (rec.outcome === 'applied') return said('stop.applied', { via: viaWords(rec.appliedVia), ago: ago(rec.appliedAt, now) });
  if (rec.outcome === 'stopped') return said('stop.ended', { ago: ago(rec.endedAt, now) });
  return typeof rec.outcome === 'string' && Object.hasOwn(STOP_ENDED, rec.outcome) ? said(STOP_ENDED[rec.outcome]) : out(null, button);
}

/**
 * The deck's stop place, at the end of its status line, where the state it would stop is said (no new line: D80; the
 * head's line of actions has no room to spare at 1920 px, design-truth §4.6's "행동 자리"). The button asks once and
 * opens its confirm place for STOP_CONFIRM_MS — [멈춤 확인] [취소] — and the second press asks the tower; X opens that place
 * from the keyboard (`opener`), and Enter on its confirm button is the second press. The confirm stands where the button
 * was, so for STOP_SETTLE_MS a press on it counts for nothing — one that began before then, however late it is let go,
 * nor a key held down from elsewhere — and it says so with aria-disabled (not disabled: that would drop the focus it
 * takes): a double click on the button is one press, as on the approval cards (D19). A switched-off button says in its
 * title why no stop can reach the session. Not drawn offline (nothing that writes is offered) nor in a snapshot.
 * @param {{d:object, now:number, offline:boolean, onChanged:()=>void, opener?:{current:Function|null}}} props
 */
function StopPlace({ d, now, offline, onChanged, opener }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);     // how the confirm looks; readyAt is what it goes by
  const confirm = useRef(null);
  const readyAt = useRef(Infinity);
  const pressAt = useRef(null);                  // when the press now going on the confirm began, if one is
  const view = stopView(d, now);
  const can = !offline && !busy && view.button?.can === true;
  // The confirm takes the focus as it is drawn, before a key can come: Enter on it is the second press — once it settled.
  useLayoutEffect(() => {
    if (!asking) return undefined;
    readyAt.current = performance.now() + STOP_SETTLE_MS;
    pressAt.current = null;
    setReady(false);
    confirm.current?.focus();
    // A timer can fire a little before its time by the page's clock: the confirm never looks ready before it is.
    let settle = null;
    const settled = () => { const left = readyAt.current - performance.now(); if (left > 0) settle = setTimeout(settled, Math.ceil(left)); else setReady(true); };
    settle = setTimeout(settled, STOP_SETTLE_MS);
    const timer = setTimeout(() => setAsking(false), STOP_CONFIRM_MS);
    return () => { clearTimeout(settle); clearTimeout(timer); };
  }, [asking]);
  // A press counts from where it begins (approvals.js): one that began before the confirm settled asks nothing.
  const onPress = (e) => {
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    if (!e.repeat) pressAt.current = performance.now();
    else if (pressAt.current === null) pressAt.current = -Infinity;
    if (e.type === 'keydown' && pressAt.current < readyAt.current) e.preventDefault();
  };
  const second = () => {
    const began = pressAt.current;
    pressAt.current = null;
    if (performance.now() < readyAt.current || (began !== null && began < readyAt.current)) return;
    run(() => api.stop(d.id));
  };
  if (opener) opener.current = can ? () => { setError(''); setAsking(true); } : null;
  useEffect(() => () => { if (opener) opener.current = null; }, []);
  if (offline || (!view.mark && !view.button)) return null;
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); setAsking(false); onChanged(); } catch (e) { setError(explain(e)); } finally { setBusy(false); }
  };
  const mark = view.mark;
  return html`<span class="deck-stop-place">
    ${mark && html`<span class=${cx('deck-stop-state', mark.alarm && 'is-alarm')} role="status">${t(mark.key, mark.vars)}</span>`}
    ${mark?.cancel && html`<button class="btn is-small deck-unstop" disabled=${busy} onClick=${() => run(() => api.unstop(d.id, view.stop.id))}>${t('act.cancel')}</button>`}
    ${view.button && (asking
      ? html`<button class="btn is-deny is-small deck-stop-confirm" ref=${confirm} disabled=${busy} aria-disabled=${ready ? undefined : 'true'}
          onPointerDown=${onPress} onKeyDown=${onPress} onClick=${second}>${t('stop.confirm')}</button><button class="btn is-small deck-stop-back" disabled=${busy} onClick=${() => setAsking(false)}>${t('act.cancel')}</button>`
      : html`<button class="btn is-deny is-small deck-stop" disabled=${!can} title=${t(view.button.key)} onClick=${() => setAsking(true)}>${t('stop.btn')}</button>`)}
    ${error && html`<span class="form-error" role="alert">${error}</span>`}
  </span>`;
}

/** Which shell a resume line is written for: the human's last choice for this kind of path, else the path's own. */
const shellKey = (cwd) => `centaur.shell.${shellOf({ cwd }) === 'posix' ? 'posix' : 'win'}`;
function shellFor(cwd) {
  const kept = store(shellKey(cwd));
  return SHELLS.includes(kept) ? kept : shellOf({ cwd });
}

/** The words of each point at which a hook puts a pinned north star into the session, named whole (no prefix built). */
const STAR_WHEN = { compact: 'w.north.compact', resume: 'w.north.resume', every: 'w.north.every' };

/**
 * What the deck says under the north star of its going into the session (0.5.3, owner decision 4), one short note or none.
 * While the policy puts a pin in at some point: when the hook last put it in, and at which point (`sent`: the hook's own
 * NorthStar line, detail.hook.lastNorthStar); else, while no goal is pinned here, that only a pinned goal goes in — the
 * first request the deck shows by default is never put in. While the policy is off, a pinned goal does not go in. Nothing
 * for a pin not yet confirmed while the policy is on (the hold under it says so), for the first request while it is off,
 * and when the health carries no north-star policy (an older tower, a snapshot).
 * @param {object} d the lite detail @param {{northStar?:{everyPrompts?:number, onCompact?:boolean, onResume?:boolean}}|null} health
 * @returns {{key:string, when?:string, ts?:number|null}|null} when: the point it went in at (compact, resume, every)
 */
export function northStarNote(d, health) {
  const ns = health?.northStar;
  if (!ns || typeof ns !== 'object') return null;
  const on = ns.onCompact === true || ns.onResume === true || (Number.isInteger(ns.everyPrompts) && ns.everyPrompts > 0);
  const pinned = d?.northStarFull?.source === 'human';
  if (!on) return pinned ? { key: 'deck.north.off' } : null;
  const last = d?.hook?.lastNorthStar;
  if (last && typeof last === 'object' && Object.hasOwn(STAR_WHEN, last.trigger)) return { key: 'deck.north.sent', when: last.trigger, ts: Number.isFinite(last.ts) ? last.ts : null };
  return pinned ? null : { key: 'deck.north.pinOnly' };
}

/**
 * A northStarNote in words: "세션에 넣음 · 압축 뒤 · 3분 전" ("방금" within the first 45 seconds).
 * @param {{key:string, when?:string, ts?:number|null}} note @param {number} now
 */
export function northStarNoteText(note, now) {
  if (note.key !== 'deck.north.sent') return t(note.key);
  const was = Number.isFinite(note.ts) ? ago(note.ts, now) : '';
  const when = !was ? '' : was === t('t.now') ? t('deck.justNow') : t('deck.ago', { t: was });
  return t('deck.north.sent', { when: t(STAR_WHEN[note.when] ?? 'w.north.every'), ago: when });
}

/**
 * The session's own north star, the narrowest scope of what the person wants of it. With the autopilot on, the direction
 * of the project it started in (`inherit`, pilot.js inheritOf) is one press away on the label's row — open, its text is
 * drawn under the north star's, as text (marked, CLAUDE.md rule 8), and the project's name in its title as legibleText
 * writes it; folded, the card is as tall as with the autopilot off — but in a window so narrow that a long north star's
 * [더 보기] stands on the label's row too (Korean at 360 px): there the row takes a second line, and the card is 18 px
 * taller (the cost D80 accepts). A snapshot draws none.
 * @param {{d:object, offline:boolean, onChanged:() => void, health?:object|null, now?:number,
 *   inherit?:{name:string, text:string, rev:number, confirmed:boolean}|null}} props
 */
function NorthStar({ d, offline, onChanged, health = null, now = Date.now(), inherit = null }) {
  const pin = d.northStarFull;
  const [editing, setEditing] = useDraft(`${d.id}/north.open`, false);
  const [full, setFull] = useState(false);
  const [text, setText] = useDraft(`${d.id}/north.text`, '');
  const [, setFrom] = useDraft(`${d.id}/north.from`, '');   // what the editor opened with: words nobody typed here
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  const shown = useRef(null);
  const [cut, setCut] = useState(false);  // the clamp hides part of the text: offer the rest
  const [inheritOpen, setInheritOpen] = useState(false);   // the project's direction drawn under the north star
  useLayoutEffect(() => { const el = shown.current; setCut(!!el && el.scrollHeight > el.clientHeight + 1); });
  const restored = useRef(editing);    // open because unsaved text was waiting here, not because of a click just now
  // Opened by the human's own click: what they type next belongs in the field, not to the page's shortcuts.
  // (A layout effect: focus moves with the render itself, before another key can arrive.) An editor that
  // comes back with its unsaved text takes no focus: opening a session is not a request to type.
  useLayoutEffect(() => { if (editing && !restored.current) field.current?.focus(); restored.current = false; }, [editing]);
  // A pin the tower read from disk at start is shown, not injected, until the human says it is theirs.
  // (A snapshot reads every pin from disk, so there the flag says nothing.)
  const unconfirmed = !isSnapshot && !!pin && pin.source === 'human' && pin.confirmed === false;
  const clipped = !!pin && pin.text.length > NORTH_STAR_MAX;
  const edit = () => { const was = pin ? pin.text.slice(0, NORTH_STAR_MAX) : ''; setFrom(was); setText(was); setError(''); setEditing(true); };
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); onChanged(); return true; } catch (e) { setError(t('north.err', { why: explain(e) })); return false; } finally { setBusy(false); }
  };
  // Save switches itself off while saving, and the focus falls to the page with it. Refused, the text is still
  // here: so is the keyboard, unless the human has put it somewhere else meanwhile.
  const save = async () => {
    if (await run(() => api.northStar(d.id, text))) setEditing(false);
    else if (document.activeElement === document.body) field.current?.focus();
  };
  const confirm = () => run(() => api.confirmNorthStar(d.id));
  // Whether the pin goes into the session, said on the label's own row: a line of its own would push the flow down the
  // first screen (layout budget, P1). Cut with an ellipsis where the row is narrow; the whole sentence is its title.
  const note = !editing && northStarNote(d, health);
  const noteText = note ? northStarNoteText(note, now) : '';
  // With the autopilot on, the project's direction it inherits is one press away on the label's row, for the same reason
  // as the note: the session's own north star is the narrowest scope, and what it inherits is read where it is written.
  const inherits = !isSnapshot && !!inherit;
  const inheritWords = inherits ? t(inherit.confirmed ? 'ap.dir.inherit' : 'ap.dir.inherit.shown') : '';
  return html`<section class="sheet north">
    <div class="north-label" title=${t('deck.north.tip')}><b>${t('deck.north')}</b>
      ${inherits && html`<button class="linkish north-inherit" aria-expanded=${inheritOpen ? 'true' : 'false'} title=${`${inheritWords} — ${t('ap.dir.scope.project', { name: legibleText(inherit.name) })} v${inherit.rev}`}
        onClick=${() => setInheritOpen(!inheritOpen)}>${inheritWords}</button>`}
      ${pin && !unconfirmed && html`<span>${t(pin.source === 'human' ? 'deck.north.human' : 'deck.north.first')}</span>`}
      ${note && html`<span class="muted north-note" title=${noteText}>${noteText}</span>`}
      ${!isSnapshot && !editing && !unconfirmed && html`<button class="linkish" style="margin-left:auto" onClick=${edit}>${t('act.edit')}</button>`}
      ${!editing && pin && (full || cut) && html`<button class=${cx('north-more', (isSnapshot || unconfirmed) && 'is-alone')} aria-expanded=${full} onClick=${() => setFull(!full)}>${full ? t('act.less') : t('act.more')}</button>`}
    </div>
    ${unconfirmed && !editing && html`<div class="north-hold" role="status"><span>${t('deck.north.unconfirmed')}</span>
      <button class="btn is-small is-primary" disabled=${busy || offline} onClick=${confirm}>${t('act.confirm')}</button><button class="btn is-small" onClick=${edit}>${t('act.edit')}</button></div>`}
    ${editing
      ? html`<textarea ref=${field} value=${text} onInput=${(e) => setText(e.target.value)} maxlength=${NORTH_STAR_MAX} aria-label=${t('deck.north')}></textarea>
          <div class="row"><button class="btn is-primary" disabled=${busy || offline || !text.trim()} onClick=${save}>${t('act.save')}</button><button class="btn" onClick=${() => { setEditing(false); setError(''); }}>${t('act.cancel')}</button>
            <span class="muted field-count">${t('north.count', { n: count(text.length), max: count(NORTH_STAR_MAX) })}${clipped ? ` · ${t('north.clipped', { max: count(NORTH_STAR_MAX) })}` : ''}</span></div>`
      : html`<p ref=${shown} class=${cx('north-text', !full && 'is-clamped')} translate=${false}>${pin ? marked(pin.text) : '—'}</p>`}
    ${inherits && inheritOpen && html`<div class="north-inherit-text" translate=${false}>${marked(inherit.text)}</div>`}
    ${offline && (editing || unconfirmed) && html`<p class="form-error">${t('offline.held')}</p>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
  </section>`;
}

/**
 * The turn whose report the deck refers to (its status line, statusRef): the last one, once it is finished with a report
 * and the session is the human's or at rest. Null while it works or waits, or when its last turn has no report.
 * @param {object} d the lite detail @returns {object|null} the turn (story.last)
 */
export function reportTurn(d) {
  const last = d?.story?.last;
  return !!last?.final?.text && last.state === 'done' && (d.status?.state === 'your_turn' || d.status?.state === 'idle') ? last : null;
}

/**
 * How the deck's status line refers to the report the last turn closed with (reportTurn), whenever there is one: it names
 * that turn, as the button that opens it whole ("전체 보기"); the Flow tab's turn pane holds the words, which the deck says
 * once (wave C, page density).
 * beside: false where the line's text is what the session said last (rack.js stripNow `said`), the report or a failed
 * turn's last words: the turn takes the text's place. true where the line tells a signal the report does not say (failing
 * checks, a check failed with nothing changed, a stop by a usage limit, a context nearly full): the line keeps its own text
 * and the turn follows it, so the report is one control away there too.
 * named: the line's tag is the report's own word ("보고", stripNow `report`), so the turn alone follows it; after any other
 * tag (a reason a session rests, a signal) the line says "보고 턴 n", so what it refers to is still a report.
 * @param {object} d the lite detail @param {{said?:boolean, report?:boolean}} line stripNow()'s line for it
 * @returns {{turn:number, named:boolean, beside:boolean}|null} null: no finished turn with a report (a session at work or
 *   waiting, a turn without one): the line says its own text alone
 */
export function statusRef(d, line) {
  const last = reportTurn(d);
  return last ? { turn: last.n, named: line?.report === true, beside: line?.said !== true } : null;
}

/**
 * Beside the north star, while the session works or waits: the titles of the latest turn's phases. Once its last
 * turn is finished with a report, nothing: the Flow tab's turn pane opens on that turn with the report first (CHARTER P3)
 * and says its words once (wave C, page density), the status line names its turn (statusRef) as the button that opens it
 * whole, beside a signal too, the chips say the verdict and "확인함으로 표시" is the head's, so the north star has its row
 * to itself.
 */
function LatestCard({ d }) {
  return reportTurn(d) ? null : html`<${LatestPhases} d=${d} />`;
}

/** The titles of the latest turn's phases: where the work went last, beside the intent it was meant to serve. */
function LatestPhases({ d }) {
  const last = d.story?.last;
  const titles = (last?.phases ?? []).filter((p) => p.title && p.src !== 'compact' && p.src !== 'report').map((p) => p.title).slice(-5);
  if (!titles.length) return null;
  return html`<section class="sheet latest">
    <div class="latest-label"><b>${t('pg.latest')}</b><span>${t('flow.turn', { n: last.n })}</span></div>
    <ol class="latest-phases">${titles.map((x, i) => html`<li key=${i} translate=${false}>${marked(x)}</li>`)}</ol>
  </section>`;
}

/** Two records of one run: where it is in the transcript, when, and what it ran. */
const sameRun = (a, b) => !!a && !!b && a.line === b.line && a.ts === b.ts && a.cmd === b.cmd && (a.agentId ?? null) === (b.agentId ?? null);

/**
 * The run the state rests on, as the tower names it (the evidence's `restsOn`, by src/core/evidence.js restingRun): the
 * run the attention signal names and, for an unclear state, the one "검사만 따로 다시 돌리기" asks for; never a run made in
 * another tree. Which is not always the most recent check: lint may be what fails while a build ran after it. A state
 * that rests on no run (nothing changed, no check) shows the most recent deciding run, as the last check.
 * @returns {{run:object, label:string, counted:boolean}|null}
 *   counted: the tower's count of later changes (editsAfter) is about this very run — it counts from the most recent one
 */
export function restsOn(ev) {
  const run = ev.restsOn ?? null;
  if (run) return { run, label: t(`ev.run.${ev.state}`), counted: sameRun(run, ev.last) };
  return ev.last ? { run: ev.last, label: t('ev.last'), counted: true } : null;
}

/** A chip of the meta strip: its name opens what it summarises. */
const Chip = ({ cls, name, title, onOpen, open, children }) => html`<div class=${cx('gauge', cls)} title=${title}>
  <dt><button class="gauge-key" aria-expanded=${open === undefined ? undefined : open} onClick=${onOpen}>${name}</button></dt><dd>${children}</dd></div>`;

/** Verification as what it is: the state, every kind of check by its latest run, and the run the state rests on. */
function Evidence({ d, now, onRaw, onOpen, open }) {
  const ev = d.evidence ?? {};
  const checks = ev.checks ?? {};
  const passed = ev.passed ?? [];
  // A pass speaks for the work as it stands only if nothing changed after it.
  const outcome = (kind) => (checks[kind] === 'pass' && !passed.includes(kind) ? 'old' : checks[kind]);
  const kinds = VERIFYING.filter((kind) => checks[kind]);
  const basis = restsOn(ev);
  const run = basis && basis.run;
  // How many changes came after the run named. Where that is not the run the tower counted from, there were at least as many.
  const later = !basis || !(ev.editsAfter > 0) ? '' : basis.counted ? t('ev.editsAfter', { n: ev.editsAfter }) : ev.state === 'stale' ? t('ev.editsAfter.min', { n: ev.editsAfter }) : '';
  const state = ev.state ?? 'none';
  return html`<${Chip} cls="is-wide is-evidence" name=${t('g.evidence')} title=${state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')} onOpen=${onOpen} open=${open}>
    <span class=${`ev-${state}`}>${t(`ev.${state}`)}</span>
    ${kinds.length > 0 && html` <small class="checks">${kinds.map((kind) => html`<span class=${`ck-${outcome(kind)}`}>${t(`ev.check.${outcome(kind)}`, { what: t(`ev.what.${kind}`) })}</span>`)}</small>`}
    ${run && html` <small class="line">${basis.label}: <span class="mono" translate=${false} title=${legibleText(run.cmd)}>${legible(run.cmd.length > 120 ? `${run.cmd.slice(0, 120)}…` : run.cmd)}</span>${run.ts ? ` · ${since(run.ts, now)}` : ''}${run.agentId
      ? html` · <a href=${sessionHash(d.id, run.agentId)}>${t('ev.byAgent')}</a>`
      : onRaw && run.line !== null && run.line !== undefined && html` · <button class="linkish" onClick=${() => onRaw(run.line, run.line + 1)}>${t('act.raw')}</button>`}${later && ` · ${later}`}</small>`}
  <//>`;
}

/**
 * The context in use against its window. Where the percentage is Claude Code's own and the transcript's count reads
 * otherwise, the row carries no count (src/core/metrics.js contextInfo): the window alone, said to be Claude Code's figure.
 * The window is said to be assumed only where it is (windowInferred): a window Claude Code reported is just its size.
 */
export function contextOf(ctx) {
  if (ctx.tokens === null) return t('g.context.measured', { window: compact(ctx.window ?? 0) });
  const words = { used: compact(ctx.tokens ?? 0), window: compact(ctx.window ?? 0) };
  return ctx.windowInferred === false ? t('g.context.exact', words) : t('g.context.of', words);
}

/**
 * The session's cost and where it was measured (C7): the figure Claude Code's status line is counting now (the board's row
 * says so, `cost.live`), else the transcript's own record as of when it was written (the detail's `cost`), else the last
 * figure the status line reported. Null when none is known.
 * @param {object} d the lite detail @param {{cost?:{usd?:number, live?:boolean}}|null} row the board's row of the session
 * @returns {{usd:number, how:'live'|'record'|'last'}|null}
 */
export function costOf(d, row) {
  const usd = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (row?.cost?.live === true && usd(row.cost.usd) !== null) return { usd: row.cost.usd, how: 'live' };
  if (usd(d?.cost?.usd) !== null) return { usd: d.cost.usd, how: 'record' };
  if (usd(row?.cost?.usd) !== null) return { usd: row.cost.usd, how: 'last' };
  return null;
}

/**
 * The meta strip: one line of chips — context, verification, tasks, files, jobs, errors, cost — each opening what it
 * summarises (a detail under the strip, a tab, or the info sheet). A call that did not run is none of the errors: the title of
 * their count says how many there are.
 */
export function MetaStrip({ d, row, now, onRaw, detail, onDetail, onTab, onInfo }) {
  const ctx = d.context ?? {};
  const tp = d.taskProgress ?? { done: 0, total: 0 };
  const jobs = d.jobs?.counts ?? {};
  const agents = d.agents ?? { total: 0, running: 0 };
  const counts = d.counts ?? {};
  const cost = costOf(d, row);
  const next = compactionWords(d.compaction);
  const changes = changesWords(d.counts, d.files);
  return html`<dl class="gauges meta-strip">
    <${Chip} cls="is-context" name=${t('g.context')} title=${ctx.windowInferred === true ? t('g.context.tip') : undefined} onOpen=${() => onDetail('context')} open=${detail === 'context'}>
      ${ctx.pct ?? 0}% <${Fuel} pct=${ctx.pct ?? 0} bare=${true} /><small>${contextOf(ctx)}</small>${next && html`<span class="next-compaction"><${Pieces} pieces=${next.slice(0, 1)} /></span>`}<//>
    <${Evidence} d=${d} now=${now} onRaw=${onRaw} onOpen=${() => onDetail('evidence')} open=${detail === 'evidence'} />
    ${tp.total > 0 && html`<${Chip} cls="is-tasks" name=${t('pg.meta.tasks')} onOpen=${() => onTab('tasks')}>${tp.done}/${tp.total}${tp.active && html` <small class="line" translate=${false} title=${tp.active}>${marked(tp.active)}</small>`}<//>`}
    <${Chip} cls=${changes.lines ? undefined : 'is-worded'} name=${t('g.changes')} title=${changes.tip ?? undefined} onOpen=${() => onTab('workspace')}>${changes.text}${changes.lines && html`<small><span class="plus">+${changes.lines.added}</span> <span class="minus">−${changes.lines.removed}</span></small>`}<//>
    <${Chip} name=${t('pg.meta.jobs')} onOpen=${() => onTab('jobs')}>${t('pg.meta.jobs.v', { run: jobs.running ?? 0, failed: jobs.failed ?? 0 })}${agents.total > 0 && html`<small>${t('g.agents.v', { run: agents.running, total: agents.total })}</small>`}<//>
    <${Chip} name=${t('g.errors')} title=${counts.denied > 0 ? t('turn.notRun', { n: counts.denied }) : undefined} onOpen=${() => onTab('commands', 'failed')}>${counts.errors ?? 0}<small>/ ${counts.tools ?? 0}</small><//>
    ${cost && html`<${Chip} cls="is-cost" name=${t('g.cost')} title=${t(`g.cost.${cost.how}.tip`)} onOpen=${onInfo}>${`$${cost.usd.toFixed(2)}`}<small>${t(`g.cost.${cost.how}`)}</small><//>`}
  </dl>`;
}

/** What a chip of the strip opens in place: the context window and the verification, in full. */
function ChipDetail({ d, now, what, onRaw, onClose }) {
  const ctx = d.context ?? {};
  const ev = d.evidence ?? {};
  const runs = Array.isArray(ev.runs) ? ev.runs : [];
  return html`<section class="sheet chip-detail" data-detail=${what}>
    <div class="row"><b>${what === 'context' ? t('g.context') : t('g.evidence')}</b><button class="btn is-small" style="margin-left:auto" onClick=${onClose}>${t('act.close')}</button></div>
    ${what === 'context' && html`<dl class="info-list">
      <dt>${t('pg.info.context')}</dt><dd>${contextOf(ctx)} (${ctx.pct ?? 0}%)</dd>
      <dt>${t('pg.info.window')}</dt><dd>${ctx.windowInferred === true ? t('pg.info.window.inferred') : t('pg.info.window.exact')}</dd>
      ${ctx.tokens !== null && d.usage?.contextPeak > 0 && html`<dt>${t('pg.info.peak')}</dt><dd>${compact(d.usage.contextPeak)}</dd>`}
      <dt>${t('pg.info.compactions')}</dt><dd>${d.counts?.compactions ?? 0}${compactionWords(d.compaction) && html` · <${Pieces} pieces=${compactionWords(d.compaction)} />`}</dd></dl>`}
    ${what === 'evidence' && html`<p class=${`ev-${ev.state ?? 'none'}`}>${t(`ev.${ev.state ?? 'none'}`)} — ${ev.state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')}</p>
      ${ev.state === 'unclear' && ev.unclearRun && !isSnapshot && html`<p><button class="btn is-small" data-act="recheck" onClick=${() => seedCompose(d.id, recheckText(ev.unclearRun?.cmd), 'typed')}>${t('nt.recheck.btn')}</button></p>`}
      ${runs.length ? html`<table class="table"><thead><tr><th>${t('cmd.kind')}</th><th>${t('cmd.cmd')}</th><th>${t('cmd.result')}</th><th class="num">${t('cmd.time')}</th>${onRaw && html`<th></th>`}</tr></thead>
        <tbody>${runs.map((r, i) => html`<tr key=${i} class=${cx(r.outcome === 'fail' && 'is-error')}><td>${tOr(`ev.what.${r.category}`, r.category)}</td>
          <td><span class="mono" translate=${false}>${legible(r.cmd ?? '')}</span>${r.agentId ? html` · <a href=${sessionHash(d.id, r.agentId)}>${t('ev.byAgent')}</a>` : ''}</td>
          <td>${t(`ev.check.${r.outcome === 'pass' || r.outcome === 'fail' || r.outcome === 'masked' ? r.outcome : 'masked'}`, { what: tOr(`ev.what.${r.category}`, r.category) })}</td>
          <td class="num muted">${r.ts ? since(r.ts, now) : ''}</td>
          ${onRaw && html`<td>${r.line !== null && r.line !== undefined && !r.agentId && html`<button class="linkish" onClick=${() => onRaw(r.line, r.line + 1)}>${t('act.raw')}</button>`}</td>`}</tr>`)}</tbody></table>`
        : html`<p class="muted">${t('ev.none')}</p>`}
      ${ev.editsAfter > 0 && html`<p class="muted">${t('ev.editsAfter', { n: ev.editsAfter })}</p>`}`}
  </section>`;
}

/**
 * What a closed session's resume box offers beside its resume command (D89): the link that reopens it in a new terminal
 * through /resume — the command stays the main way, as /resume goes on in the new session's permission mode where
 * claude --resume brings back the one it ended in (review-truth 7) —, or why there is none as one short word with the
 * reason for its title, or nothing. Whether a link may stand is the one predicate the cockpit's t asks too
 * (web/js/deeplink.js launchWhy, lesson 7); nothing is drawn while the viewer has not said this browser is on the tower's
 * computer — the policy's "off" included, said only to a viewer whose switch was on, why the link went —, the tower says
 * nothing of launching, or the session is open: no line is added (D80).
 * @param {object} d the session · @param {object|null|undefined} launch the health's `launch` (I4)
 * @param {{sameComputer?:boolean, platform?:string|null}} [viewer]
 * @returns {{url:string, doubt:boolean}|{no:string}|null} doubt: whether a handler is registered on the tower's computer is not known
 */
export function reopenOffer(d, launch, viewer = {}) {
  const same = viewer.sameComputer === true;
  const why = launchWhy(launch, { session: d, sameComputer: same, platform: viewer.platform ?? null });
  if (why === 'off' && !same) return null;
  if (why !== null) return Object.hasOwn(LAUNCH_WORDS, why) ? { no: LAUNCH_WORDS[why] } : null;
  const link = reopenLink({ cwd: d.resume?.cwd ?? d.cwd ?? '', id: d.id });
  if (link.url) return { url: link.url, doubt: launch.handler === 'unknown' };
  return { no: REFUSAL_WORDS[link.error] ?? REFUSAL_WORDS.cwd_relative };
}

/** The words of what the reopen link did with the composer's text (holdForReopen): an explicit map. */
const REOPENED = { copied: ['muted', 'status', 'launch.copied'], unclipped: ['form-error', 'alert', 'nt.copy.failed'] };

/**
 * The resume line exactly as it is copied, for the shell chosen, with what that shell needs to know beside it (never
 * in it). A character that would reorder the text is shown as its code point; what is copied holds the character itself.
 * Beside the copy button, a closed session's link to reopen it in a terminal, or why there is none (reopenOffer): its
 * click keeps the composer's text as a held item on the clipboard (holdForReopen) and the link opens as links do.
 */
function ResumeBox({ line, shell, copied, onCopy, reopen = null, sessionId = null }) {
  const forWhom = shell === 'posix' ? '' : t(`pg.resume.for.${shell}`);
  const [reopened, setReopened] = useState(null);
  const prepare = () => { setReopened(null); holdForReopen(sessionId).then(setReopened, () => setReopened(null)); };
  const said = Object.hasOwn(REOPENED, reopened ?? '') ? REOPENED[reopened] : null;
  return html`<div class="resume-box">
    <code class="cmd resume" translate=${false}>${line.text ? legible(line.text) : '—'}</code>
    ${(forWhom || line.note) && html`<span class="muted resume-for">${[forWhom, line.note].filter(Boolean).join(' · ')}</span>`}
    ${onCopy && html`<button class="btn is-small" onClick=${onCopy}>${t('act.copy')}</button>`}
    ${reopen?.url && html`<a class="btn is-small launch-reopen" href=${reopen.url} title=${reopen.doubt ? `${t('launch.reopen.tip')} — ${t('launch.unknown')}` : t('launch.reopen.tip')} onClick=${prepare}>${t('launch.reopen')}</a>`}
    ${reopen?.no && html`<span class="muted launch-no" title=${t(reopen.no)}>${t('launch.no')}</span>`}
    ${copied === 'copied' && html`<span class="muted" role="status">${t('act.copied')}</span>`}
    ${copied === 'failed' && html`<span class="form-error" role="alert">${t('resume.failed')}</span>`}
    ${said && html`<span class=${said[0]} role=${said[1]}>${t(said[2])}</span>`}
  </div>`;
}

/**
 * The session's commands, a page at a time (D68): the newest COMMANDS_PAGE when the tab opens (and again when
 * the lite detail says the list starts again, `commandsEpoch`); on each change while the newest end is held, what came
 * after the last line read, merged by id (a command that ended replaces its running row); older pages on request. All of
 * them through one reader (api.js commandsReader), one request at a time.
 */
function Commands({ d, onRaw, filter: first }) {
  const [filter, setFilter] = useState(first ?? 'all');
  const [held, setHeld] = useState(null);
  const [error, setError] = useState('');
  const [older, setOlder] = useState(false);          // an older page is being read
  // What the tab holds, as the reader merges its pages onto it: set with the state, so a page that lands before the next
  // drawing merges onto the last one, not onto what was drawn.
  const heldRef = useRef(null);
  const hold = (next) => { heldRef.current = next; setHeld(next); setError(''); };
  const rev = d.rev ?? d.commandsTotal;
  const revRef = useRef(rev);
  revRef.current = rev;
  const reader = useRef(null);
  const epoch = d.commandsEpoch ?? 0;
  // One reader for the session and the start of its list: the newest page, then what came after on each change, and the
  // older pages the human asks for.
  useEffect(() => {
    heldRef.current = null;
    setHeld(null);
    const r = commandsReader({ read: (page) => api.commands(d.id, page), get: () => heldRef.current, put: hold, rev: () => revRef.current, fail: (e) => setError(explain(e)) });
    reader.current = r;
    r.ask();
    return () => { r.stop(); if (reader.current === r) reader.current = null; };
  }, [d.id, epoch]);
  useEffect(() => { reader.current?.ask(); }, [rev]);
  // The page before the first command held, asked of the same reader: one request at a time (and never merged into a list
  // started again, whose reader is another).
  const readOlder = async () => {
    const r = reader.current;
    if (!r) return;
    setOlder(true);
    try { await r.older(); } finally { setOlder(false); }
  };
  if (error && !held) return html`<p class="form-error" role="alert">${error}</p>`;
  if (!held) return html`<p class="muted">${t('pg.loading')}</p>`;
  const commands = held.commands;
  if (!commands.length) return html`<p class="muted">${t('cmd.empty')}</p>`;
  const verify = commands.filter((c) => VERIFYING.includes(c.category));
  const failed = commands.filter(commandFailed);
  const rows = filter === 'verify' ? verify : filter === 'failed' ? failed : commands;
  const read = { awaiting: d.awaiting, lastLine: d.lastLine, through: held.through };
  return html`<div>
    <div class="filters">${[['all', held.total], ['verify', verify.length], ['failed', failed.length]].map(([k, n]) => html`<button class="ghost" aria-pressed=${filter === k} onClick=${() => setFilter(k)}>${t(held.older > 0 && k !== 'all' ? `cmd.${k}.held` : `cmd.${k}`, { n: count(n) })}</button>`)}
      ${held.older > 0 && html`<span class="muted cmd-held">${t('cmd.held', { n: count(commands.length), total: count(held.total) })}</span>`}</div>
    ${held.older > 0 && html`<button class="linkish cmd-older" disabled=${older} onClick=${readOlder}>${t('cmd.older', { n: count(Math.min(held.older, COMMANDS_PAGE)) })}</button>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    <table class="table"><thead><tr><th>${t('cmd.cmd')}</th><th>${t('cmd.kind')}</th><th class="num">${t('cmd.time')}</th><th>${t('cmd.result')}</th>${onRaw && html`<th></th>`}</tr></thead>
      <tbody>${rows.map((c) => html`<tr key=${c.id} class=${cx(commandFailed(c) && 'is-error')}>
        <td translate=${false}><span class="mono">${legible(c.cmd)}</span>${c.desc && html`<div class="muted">${marked(c.desc)}</div>`}</td>
        <td>${c.category !== 'other' ? tOr(`cat.${c.category}`, c.category) : ''}</td><td class="num muted">${dur(c.ms)}</td>
        <td class=${commandFailed(c) ? 'ev-failing' : c.denied === true ? 'muted' : (c.masked || c.interrupted === true) && VERIFYING.includes(c.category) ? 'ev-stale' : ''}>${commandResult(c, read)}</td>
        ${onRaw && html`<td><button class="linkish" onClick=${() => onRaw(...rawSpan(c))}>${t('act.raw')}</button></td>`}</tr>`)}</tbody></table>
  </div>`;
}

/**
 * A command that ran and failed. A call denied before it ran (`denied`: the human refused it, a PreToolUse hook — the
 * tower's gate among them — or auto mode blocked it) has an error result but no exit status: it did not fail.
 */
export const commandFailed = (c) => c.ok === false && c.denied !== true;
/** The lines of the record a command's raw view opens: from its call to its result, wherever that was written. */
export const rawSpan = (c) => [c.line, c.rl ?? c.line];
/**
 * What a command came to, in the Commands tab's words, which say what the ledger says of its call (web/js/ledger.js): how
 * the call ended, never that the command worked. A denied call did not run, never "ended with an error"; one the result
 * says was cut off before its end is that (src/core/evidence.js counts it as no check either); an exit code only where
 * the record says it. One with no result runs only while the session's live process waits for it (the detail's
 * `awaiting`): else its end was not recorded. What the detail cannot know is not said so: a command the list read after
 * it, or one that may have ended in the lines the list was not yet read to.
 * @param {object} c
 * @param {{awaiting?:string[]|null, lastLine?:number, through?:number|null}} [d] awaiting, lastLine: the detail's (an
 *   older snapshot has neither), lastLine the line of the last record it was made from · through: the last line the list
 *   was read to, null where it does not say. Lines of the file, as `c.line` is; the detail's `lines` counts records
 */
export function commandResult(c, { awaiting = null, lastLine = -1, through = null } = {}) {
  if (c.ok === null) {
    if (c.background) return t('cmd.bg');
    const told = Array.isArray(awaiting) && c.line <= lastLine && (through === null || through >= lastLine);
    return told && !awaiting.includes(c.id) ? noEndWords() : t('cmd.running');
  }
  if (c.denied === true) return t('cmd.denied');
  if (!c.ok) return c.exitUnsaid === true || !Number.isFinite(c.exit) ? t('cmd.fail.plain') : t('cmd.fail', { n: c.exit });
  return c.interrupted === true ? t('cmd.cut') : c.masked ? t('ev.unclear') : t('cmd.ok');
}

const Tasks = ({ tasks }) => (tasks.length
  ? html`<ul class="tasklist">${tasks.map((x) => html`<li key=${x.id} class=${x.status}><i class="box"></i><span translate=${false}>${marked(x.status === 'in_progress' ? (x.activeForm || x.subject) : x.subject)}</span></li>`)}</ul>`
  : html`<p class="muted">${t('tasks.empty')}</p>`);

/** A value of the info sheet that can be copied as it is (an id, a path). */
function Copyable({ text }) {
  const [done, setDone] = useState(null);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setDone('copied'); } catch { setDone('failed'); } };
  return html`<span class="copyable"><span class="mono" translate=${false}>${legible(text)}</span>
    <button class="linkish" onClick=${copy}>${t('pg.copy')}</button>${done === 'copied' && html` <span class="muted" role="status">${t('act.copied')}</span>`}${done === 'failed' && html` <span class="form-error" role="alert">${t('pg.copy.failed')}</span>`}</span>`;
}

/** Whether the registry says the session's process runs, and how the tower knows. */
function processWords(p) {
  if (!p || p.pid === null || p.pid === undefined) return t('pg.info.pid.none');
  if (p.alive === true) return t(p.checked ? 'pg.info.pid.alive' : 'pg.info.pid.listed', { pid: p.pid });
  if (p.alive === false) return t('pg.info.pid.gone', { pid: p.pid });
  return t('pg.info.pid.unknown', { pid: p.pid });
}

/**
 * The info sheet (`i`): the facts about the session that are not about its work — where its record is and how it
 * read, how it is connected, what it used.
 */
export function InfoSheet({ d, onClose }) {
  const box = useRef(null);
  useModal(box, onClose);
  const usage = d.usage ?? {};
  const hook = d.hook ?? {};
  const drift = Object.entries(d.drift ?? {});
  const ctx = d.context ?? {};
  const row = (key, value) => html`<dt>${t(`pg.info.${key}`)}</dt><dd>${value}</dd>`;
  return html`<div class="sheet-backdrop" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section class="sheet modal info-sheet" role="dialog" aria-modal="true" aria-label=${t('pg.info.h')} tabindex="-1" ref=${box}>
      <header class="modal-head"><h2>${t('pg.info.h')}</h2><button class="btn is-small" onClick=${onClose}>${t('act.close')}</button></header>
      <dl class="info-list">
        ${row('id', html`<${Copyable} text=${d.id} />`)}
        ${row('file', d.file ? html`<${Copyable} text=${d.file} />` : '—')}
        ${row('size', Number.isFinite(d.size) ? t('pg.info.size.v', { bytes: count(d.size), lines: count(d.lines ?? 0) }) : t('pg.info.size.lines', { lines: count(d.lines ?? 0) }))}
        ${row('records', d.recordErrors > 0 || d.badLines > 0
          ? html`${t('pg.info.records.v', { n: d.recordErrors ?? 0, bad: d.badLines ?? 0 })}${d.firstError && html` <span class="mono" translate=${false}>${d.firstError}</span>`}`
          : t('pg.info.records.none'))}
        ${row('drift', drift.length ? html`${drift.map(([k, n]) => html`<span class="mono" translate=${false}>${k}</span> ×${n} `)}` : t('pg.info.drift.none'))}
        ${row('hook', hook.count > 0 ? t('pg.info.hook.v', { n: hook.count, what: hook.last?.event ?? '—', ago: hook.last?.ts ? clock(hook.last.ts, true) : '—' }) : t('pg.info.hook.none'))}
        ${row('mode', d.modeSaid ? tOr(`mode.${d.modeSaid}`, d.modeSaid) : t('pg.info.mode.none'))}
        ${row('pid', processWords(d.process))}
        ${row('tokens', t('pg.info.tokens.v', { input: compact(usage.input ?? 0), output: compact(usage.output ?? 0), read: compact(usage.cacheRead ?? 0), made: compact(usage.cacheCreate ?? 0) }))}
        ${row('cost', d.cost ? t('pg.info.cost.v', { usd: d.cost.usd.toFixed(2) }) : t('pg.info.cost.none'))}
        ${row('thinking', d.thinkingMs > 0 ? dur(d.thinkingMs) : '—')}
        ${row('compactions', String(d.counts?.compactions ?? 0))}
        ${row('window', `${compact(ctx.window ?? 0)} · ${ctx.windowInferred === true ? t('pg.info.window.inferred') : t('pg.info.window.exact')}`)}
        ${d.version && row('version', html`<span translate=${false}>${d.version}</span>`)}
      </dl>
    </section>
  </div>`;
}

/**
 * What the deck's head says beside the session's name: its facts in metaWords' words — less the worktree where the name
 * already says it ("shop-api ⑂settlement"), never said twice — and its git branch where the facts do not say it, as it is
 * shown: right after a name that says the worktree, bare, as metaWords sets a worktree's branch after its name; anywhere
 * else as the cockpit's sessions window names one (branchWords, "⎇ main"). ⑂ names a worktree only.
 * @returns {{facts:[string,string][]|null, branch:string|null, tree:boolean}} branch: the text shown, its mark with it
 */
export function deckHead(d) {
  const tree = d?.meta?.worktree ?? null;
  const told = !!tree?.name && nameOf(d).label.includes(`⑂${tree.name}`);
  const facts = metaWords(d?.meta ? { ...d.meta, worktree: told ? null : tree } : null);
  const said = (facts ?? []).map((p) => p[1]).join('');
  const branch = typeof d?.branch === 'string' && d.branch && !said.includes(d.branch) ? d.branch : null;
  return { facts, branch: branch && (told ? branch : branchWords(branch)), tree: !!tree };
}

/**
 * The head's branch as deckHead says it, its mark drawn: a font's ⎇ can read as a slash before a branch full of them
 * ("docs/v2-spec"), so the page draws a branch icon and keeps the mark as text a screen reader reads (and a copy holds),
 * unpainted. A branch said bare, after a name that says its worktree, is drawn as it is.
 * @param {{text:string, name:string}} props text: deckHead's branch · name: the branch itself
 */
function BranchText({ text, name }) {
  const mark = name && text !== name && text.endsWith(name) ? text.slice(0, -name.length).trim() : '';
  if (!mark) return html`<span class="deck-branch">${marked(text)}</span>`;
  return html`<span class="deck-branch"><span class="branch-mark"><${Icon} name="branch" /><span class="branch-glyph">${mark}</span></span> ${marked(name)}</span>`;
}

/**
 * @param {{d:object, now:number, offline:boolean, onChanged:()=>void, onRaw:((from:number,to:number)=>void)|null,
 *   keys?:{current:any}, openers?:{compose:{current:any}}, drawer?:boolean, onRail?:()=>void, health?:object|null}} props
 *   d: the lite detail · offline: the tower does not answer, so nothing that writes is offered · onRaw: null where raw
 *   records cannot be fetched (a snapshot) · keys: where the page sends the deck's keys · drawer: the rail is not docked
 *   beside the deck — a drawer here, closed, or put away by Esc — so the head carries its count, which brings it back ·
 *   health: the tower's health (the composer reads from it whether turn-end directives go, and how far they chain, and the
 *   answer policy its line is said under: K8) ·
 *   faces: the viewer's session faces (D83), null for none (main.js: while the kit comes, faces that draw none, so the
 *   head keeps the face's place from its first paint): the board's row gives the kind, so the face is the strip's; its
 *   expression is the deck's ·
 *   viewer: whether the viewer said this browser is on the tower's computer, and the browser's system (reopenOffer, D89) ·
 *   inherit: the direction of the project the session started in, while the autopilot is on (pilot.js inheritOf), drawn
 *   by its north star; none otherwise
 */
export function Deck({ d, row = null, initialTab = 'flow', now, offline, onChanged, onRaw, keys, openers, drawer, onRail, health = null, faces = null, viewer = null, inherit = null }) {
  const [tab, setTab] = useState(TABS.includes(initialTab) ? initialTab : 'flow');
  const [filter, setFilter] = useState(null);         // the Commands tab's first filter, when a chip opened it
  const [detail, setDetail] = useState(null);         // the chip whose detail is open under the strip
  const [info, setInfo] = useState(false);
  const cwd = d.resume?.cwd ?? d.cwd ?? '';
  const [shell, setShell] = useState(() => shellFor(cwd));
  const [copied, setCopied] = useState(null);         // { text, status } once asked: 'copied' · 'failed' (no clipboard here: the line is shown to select by hand)
  const [error, setError] = useState('');
  // The turn whose report the human asked to read whole (the status line's turn, "전체 보기"): its pane shows it with no
  // clamp.
  const [reportWhole, setReportWhole] = useState(null);
  // The status line's turn asks the Flow tab to show it: { n, at } until the tab has done so.
  const [goTo, setGoTo] = useState(null);
  // When the human last looked at this session: the tower's seenAt or this page's own last showing, whichever is later.
  // Fixed for this visit, so what was new when the deck opened stays marked while it is read.
  const [looked] = useState(() => { const v = Math.max(d.seenAt ?? 0, lookedAt(d.id) ?? 0); return v > 0 ? v : null; });
  useEffect(() => { lookedAt(d.id, Date.now()); }, [d.id]);
  const flowKeys = useRef(null);
  const stopper = useRef(null);       // opens the stop place's confirm (X), while a stop can be asked for
  const panel = useRef(null);
  const mine = useRef(null);          // this deck's key handler, while it is the one in place
  const line = stripNow(d, now);
  const state = d.status.state;
  // The face its strip shows: the kind read from the board's row when the session is on the board (the deck's own record
  // fills its agents and tasks with rows, which the kit would read as a different shape), the expression what this deck's
  // status line says — its state and the alarm of its line.
  const face = faces ? faces.of(row ?? d, line.alarm === true, state) : null;
  // The permission mode: a loose one leads the line of facts in the warning colour (LOOSE_MODES); any other stays among them.
  const loose = LOOSE_MODES.has(d.mode);
  const mode = d.mode && html`<span class=${cx('flag mode-badge', loose && 'is-alarm')} title=${t('meta.mode')}>${tOr(`mode.${d.mode}`, d.mode)}</span>`;
  const resume = resumeLine({ cwd, id: d.id }, shell);
  const copy = async () => { try { await navigator.clipboard.writeText(resume.text); setCopied({ text: resume.text, status: 'copied' }); } catch { setCopied({ text: resume.text, status: 'failed' }); } };
  // The head's shell menu gives way first when its row is short (down to 6em): its options are the shells' short names,
  // which say what tells one from the others within that width ("PS 7", "PS 5.1"); the full name is the menu's title,
  // and each option's.
  const pickShell = (next) => { store(shellKey(cwd), next); setShell(next); };
  const copiedNow = copied && copied.text === resume.text ? copied.status : null;
  // The session id, copied whole: said copied or not (no clipboard on http over another host or a tunnel), as Copyable says.
  const [idCopied, setIdCopied] = useState(null);
  const copyId = async () => { try { await navigator.clipboard.writeText(d.id); setIdCopied('copied'); } catch { setIdCopied('failed'); } };
  const seen = async () => { setError(''); try { await api.seen(d.id); onChanged(); } catch (e) { setError(explain(e)); } };
  const openTab = (name, first = null) => { setTab(name); setFilter(first); setDetail(null); };
  const rows = d.story?.index ?? [];
  const fresh = looked === null ? 0 : rows.filter((r) => (r.end ?? r.start ?? 0) > looked).length;
  const pending = pendingOf(d, now).length;
  const elapsed = d.startedAt ? (d.lastTs ?? now) - d.startedAt : null;
  // What happened since the human last looked, in the words every surface says it with (sinceWords): beside the tabs.
  const said = sinceWords(d.since);
  const head = deckHead(d);
  const report = reportTurn(d);
  const ref = statusRef(d, line);
  const readWhole = () => { if (!report) return; openTab('flow'); setReportWhole(report.n); setGoTo({ n: report.n, at: Date.now() }); };
  const refButton = ref && html`<button class="linkish statusline-ref" title=${t('flow.reports.all')} onClick=${readWhole}>${t(ref.named ? 'flow.turn' : 'flow.report.turn', { n: ref.turn })}</button>`;

  // Put in place as the deck is drawn (see FlowTab): a key right after another reads what is now on screen.
  if (keys) {
    keys.current = mine.current = (k) => {
      const at = '123456'.indexOf(k);
      if (at >= 0 && k.length === 1) { openTab(TABS[at]); return true; }
      if (k === 'i') { setInfo(true); return true; }
      if (k === 'n' && openers?.compose?.current) { openers.compose.current(); return true; }
      // X opens the stop place's confirm (D85; x unfolds, C21): the stop itself is its button's Enter or click.
      if (k === 'X') { if (!stopper.current) return false; stopper.current(); return true; }
      if ('[]{}hoODzx'.includes(k) && k.length === 1) {
        if (tab === 'flow') return flowKeys.current ? flowKeys.current(k) !== false : false;
        // z and x fold the markdown of the tab on screen (the reports, say); the other keys move through the flow.
        if (k === 'z' || k === 'x') { foldAllIn(panel.current, k === 'z'); return true; }
        openTab('flow');
        return true;
      }
      return false;
    };
  }
  // A deck or list drawn in its place may already have put its own handler there: only this one's is taken away.
  useEffect(() => () => { if (keys && keys.current === mine.current) keys.current = null; }, []);

  return html`<article class=${`deck st-${state}`}>
    <a class="ghost deck-back" href="#/">${t('act.back')}</a>
    <header class="deck-head">
      <div class="deck-id">
        <h1 translate=${false}>${marked(d.title)}</h1>
        <div class="deck-meta">
          ${loose && mode}
          <${Face} face=${face} cls="deck-face" room=${!!faces} />
          <span translate=${false}><${SessionName} s=${d} />${head.branch && html` <${BranchText} text=${head.branch} name=${d.branch} />`}</span>
          ${head.facts && html`<span class="deck-facts" translate=${false}><${Pieces} pieces=${head.facts} /></span>`}
          ${cwd && html`<span class="mono deck-cwd" translate=${false} title=${cwd}>${legible(cwd)}</span>`}
          ${d.model && html`<span translate=${false}>${d.model}</span>`}
          ${d.version && !d.meta?.version && html`<span translate=${false}>${t('meta.version', { v: d.version })}</span>`}
          ${d.entrypoint && html`<span>${marked(tOr(`meta.entry.${d.entrypoint}`, d.entrypoint))}</span>`}
          ${!loose && mode}
          <span title=${t('pg.started')}>${clock(d.startedAt, true)}</span>
          ${elapsed !== null && elapsed > 0 && html`<span title=${t('pg.elapsed')}>${dur(elapsed)}</span>`}
          <span>${t('pg.turns', { n: d.counts?.prompts ?? 0 })}</span>
          ${d.counts?.compactions > 0 && html`<span>${t('pg.compactions', { n: d.counts.compactions })}</span>`}
          ${d.hooked && html`<span>${t('flag.hook')}</span>`}
        </div>
      </div>
      <div class="deck-tools">
        <button class="ghost deck-short" title=${t('pg.id.copy')} onClick=${copyId} translate=${false}>${d.id.slice(0, 8)}</button>
        ${idCopied === 'copied' && html`<span class="muted" role="status">${t('act.copied')}</span>`}${idCopied === 'failed' && html`<span class="form-error" role="alert">${t('pg.copy.failed')}</span>`}
        <button class="ghost deck-info" title=${t('pg.info.h')} aria-label=${t('pg.info.h')} onClick=${() => setInfo(true)}><kbd class="key-hint">i</kbd></button>
        ${drawer && html`<button class="ghost rail-badge" onClick=${onRail} title=${t('pg.rail')}>${t('pg.card.pending')}<span class="n">${pending}</span></button>`}
        ${!isSnapshot && html`<div class="deck-actions">
          ${d.unread && html`<button class="btn" disabled=${offline} onClick=${seen}>${t('act.seen')}</button>`}
          <select class="resume-shell" aria-label=${t('pg.resume.shell')} title=${t(`pg.shell.${shell}`)} value=${shell} onChange=${(e) => pickShell(e.target.value)}>
            ${SHELLS.map((s) => html`<option value=${s} title=${t(`pg.shell.${s}`)}>${t(`pg.shell.short.${s}`)}</option>`)}</select>
          <button class="btn" onClick=${copy}>${t('act.copy')}</button>
        </div>`}
      </div>
    </header>
    ${copied && html`<div class="resume-row"><${ResumeBox} line=${resume} shell=${shell} copied=${copiedNow} /></div>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    <div class="statusline">
      <strong>${t(`state.${state}`)}</strong>
      <span class="grow">${line.tag && html`<b>${line.tag}</b>`}${line.evidence && html` <b class=${`ev-${line.evidence}`}>${t(`ev.${line.evidence}`)}</b>`} ${ref && !ref.beside
        ? refButton
        : html`<span translate=${false}>${nowText(line)}</span>${ref && html`${line.text ? ' · ' : ' '}${refButton}`}`}</span>
      <span class="basis" title=${t(`basis.${d.status.basis}.tip`)}>${d.status.basis === 'inferred' ? t('wd.inferred') : t('basis.observed')}</span>
      <span class="muted">${heldFor(d.status.since, now, { idle: state === 'idle' })}</span>
      ${!isSnapshot && html`<${StopPlace} d=${d} now=${now} offline=${offline} onChanged=${onChanged} opener=${stopper} />`}
    </div>
    ${d.error && html`<div class="notice is-alarm" role="status">${t('deck.error')} <span class="mono" translate=${false}>${d.error}</span></div>`}
    ${d.recordErrors > 0 && html`<div class="notice" role="status">${t('deck.records', { n: d.recordErrors })}${d.firstError && html` <span class="mono" translate=${false}>${d.firstError}</span>`}</div>`}
    <div class="deck-brief"><${NorthStar} d=${d} offline=${offline} onChanged=${onChanged} health=${health} now=${now} inherit=${inherit} /><${LatestCard} d=${d} /></div>
    <div class="deck-strip">
      <${MetaStrip} d=${d} row=${row} now=${now} onRaw=${onRaw} detail=${detail} onDetail=${(w) => setDetail(detail === w ? null : w)} onTab=${openTab} onInfo=${() => setInfo(true)} />
      ${detail && html`<${ChipDetail} d=${d} now=${now} what=${detail} onRaw=${onRaw} onClose=${() => setDetail(null)} />`}
      ${!isSnapshot && html`<${QuickCompose} d=${d} now=${now} offline=${offline} onChanged=${onChanged} opener=${openers?.compose} turnEnd=${health?.directives ?? null}
        answer=${health ? health.answer ?? null : undefined}
        resume=${html`<${ResumeBox} line=${resume} shell=${shell} copied=${copiedNow} onCopy=${copy} sessionId=${d.id} reopen=${reopenOffer(d, health?.launch, viewer ?? {})} />`} />`}
    </div>
    <div class="tabs" role="tablist">
      ${TABS.map((k, i) => html`<button class="tab" role="tab" aria-selected=${tab === k} onClick=${() => openTab(k)} title=${t('pg.tab.key', { n: i + 1 })}>${t(TAB_WORDS[k])}${k === 'flow' && html`<span class="n">${d.story?.total ?? rows.length}</span>`}${k === 'commands' && html`<span class="n">${d.commandsTotal ?? 0}</span>`}${k === 'workspace' && html`<span class="n">${filesSaid(d)}</span>`}${k === 'tasks' && html`<span class="n">${(d.tasks ?? []).length}</span>`}${k === 'jobs' && html`<span class="n">${(d.agents?.running ?? 0) + (d.jobs?.counts?.running ?? 0)}</span>`}</button>`)}
      ${said && html`<span class="deck-since" title=${`${t('since.h')}: ${said.map((p) => p[1]).join('')}`}><b class="deck-since-h">${t('since.h')}</b> <${Pieces} pieces=${said} /></span>`}
      ${fresh > 0 && html`<button class="news-pill" onClick=${() => openTab('flow')} title=${t('pg.news.tip')}>${t('pg.news', { n: fresh })}</button>`}
    </div>
    <div class="tabpanel" role="tabpanel" ref=${panel}>
      ${tab === 'flow' && html`<${FlowTab} key=${d.id} d=${d} lookedAt=${looked ?? Infinity} onRaw=${onRaw} keys=${flowKeys}
        reportWhole=${reportWhole} goTo=${goTo} onGone=${() => setGoTo(null)} />`}
      ${tab === 'reports' && html`<${ReportsTab} d=${d} />`}
      ${tab === 'workspace' && html`<${WorkspaceTab} d=${d} now=${now} />`}
      ${tab === 'commands' && html`<${Commands} key=${filter ?? 'all'} d=${d} onRaw=${onRaw} filter=${filter} />`}
      ${tab === 'jobs' && html`<${JobsTab} d=${d} now=${now} />`}
      ${tab === 'tasks' && html`<${Tasks} tasks=${d.tasks ?? []} />`}
    </div>
    ${info && html`<${InfoSheet} d=${d} onClose=${() => setInfo(false)} />`}
  </article>`;
}

export function AgentDeck({ a, parentId, onRaw }) {
  return html`<article class="deck st-working">
    <a class="ghost" href=${sessionHash(parentId)} style="display:inline-block;margin-bottom:10px">${t('agent.back')}</a>
    <header class="deck-head"><div><h1 translate=${false}>${marked(a.title)}</h1>
      <div class="deck-meta">${a.type && html`<span translate=${false}><b>${marked(a.type)}</b></span>`}${a.model && html`<span translate=${false}>${a.model}</span>`}<span>${clock(a.startedAt, true)}</span><span>${t('turn.tools', { n: a.counts.tools })}</span></div></div></header>
    <div class="tabpanel" style="margin-top:14px"><${Story} turns=${a.story.turns} onRaw=${onRaw} /></div>
  </article>`;
}
