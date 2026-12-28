// The autopilot's lamp on the page (D46): the chip right after the brand, its popover, and the account sheet. The chip's
// words are pilotWords' (./words.js), the one function every surface says the status with. It borrows no state's colour
// and takes the attention style only while the tower lowered an account nobody asked it to (D78); a change of status is
// boxed for ten seconds, with no movement. The popover is the view's kind (./view.js, D97): not modal — Esc, a click
// outside and the chip again close it, the focus back on the chip — and while it is open it holds the keyboard (main.js
// keysAreTaken). In this version it shows the five levels (1–3 do not open in this version, 4 is locked), and for each
// account its name, kind and whether it is confirmed, why its level is what it is, its journal's head or the line its
// chain broke at — said here, and in a banner the page draws from the health (journalBanners), because the alarm of a
// chain found broken as the tower starts goes out before any page is there to hear it —, [선언…] and [확인…]; and
// [끄기]. A refusal as off makes the page read the health again (offRefusal). The runtime's row, changing the level,
// the pilot and a quiet spell come with the parts of the autopilot that build them. Words are picked by explicit maps —
// a level's name LEVEL_WORD, a reason WHY_WORD, a kind ACCOUNT_KIND (words.js), a sheet's mark MARK_WORD —, never built
// from data, and the rows and the sheet draw what partRow and sheetPlan decide: no rule of theirs is written again in a
// component. What a person wrote (an account's name, a folder's path) is text only (CLAUDE.md rule 8). With
// pilot.enabled off nothing is drawn.
//
// The direction card: one per account, where the fleet briefing card stands on the briefing, starting folded to one
// line — the whole account's revision and the skeleton's three numbers (dirLine). Open, it shows the whole account's
// direction and each project's, an editor for one of them at a time with about how many tokens it is, and the
// decision-free skeleton: the sessions done, in progress and waiting. A direction is a person's text, drawn as text
// (marked, CLAUDE.md rule 8), and it is never put into a session (D105). The skeleton's numbers come from the
// overview's plan alone. A snapshot draws no card.
//
// After a restart a direction read from disk is shown only (D112): under its whole text the card says so, with
// [방향 다시 켜기], which keeps the rule every confirmation on the page keeps (approvals.js useSettle, D19, D41) from when
// every part of the text has been on screen (useSeenWhole: in the window, or the part of it a pinch zoomed in on, and
// never while a modal sheet or a drawer is over the page), and sends the length of the text it was given (confirmBody);
// [고치기] on it opens an empty editor, for a text of the person's own, with a line that says why it is empty. A save
// after a refusal as stale waits, in the same way, for the text read again with it to have been on screen whole — and
// so does one from an editor opened over that revision again, after [취소] or however the first closed (rereadAt). The
// restart banner (RestartBanner, restartWords) says, for each account, which directions came back shown only and whether
// they match the journal's last confirmed record, and which that record holds and the disk did not give — each until a
// person confirms it or writes there again; its [보고 고치기] opens the account's card. A scope's name and what is said
// of it are picked by explicit maps, RESTART_SCOPE and RESTART_SAID.
// Two accounts that would be named the same are told apart by their folders (partLabel). The names an account or a
// project goes by are drawn with the marks of their hidden characters (marked), as every person's or session's words on
// the page are. The project's direction a session inherits (inheritOf) is drawn on its deck (web/js/deck.js).
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t } from './i18n.js';
import { clock, count, explain, legibleText, marked } from './format.js';
import { pilotWords, LEVEL_WORD, PLAN_WORD, planWords, tokenEstimate, accountLabel, ACCOUNT_KIND } from './words.js';
import { useModal } from './modal.js';
import { api, isSnapshot } from './api.js';
import { Pieces, SessionName } from './rack.js';
import { sessionHash } from './route.js';
import { useDraft } from './notes.js';
import { holdConfirms, lookAtBand, useSettle } from './approvals.js';

/** How long "personal" waits before it can be saved or confirmed: a declaration that widens (D19). */
export const SETTLE_MS = 800;
/** The longest name an account takes, in code points of the name trimmed: the tower's own count (src/store/pilotdesk.js nameOf). */
export const NAME_MAX = 40;
/**
 * The narrowest window, in px, where the chip draws its level's name after it ("AP 0 끔", "AP 0 Off"). The name costs
 * 17–24 px, more than the room the brand gives the chip leaves (web/styles.css), so it is drawn only where the head has
 * room to spare after the longest account band — a stop that lifts on another day, and every limit known — in both
 * languages and with Hangul drawn 45% wider: measured, 84 px or more from here, under 40 px at 2180, and short of the
 * whole band at 1920 in English. Narrower, the chip draws "AP 0" and the name is read out and in its title. The page's
 * threshold alone: pilotWords' `wide` means the same as ever to every surface that asks it.
 */
export const CHIP_WORD_PX = 2240;
/** How long a change of status keeps the chip boxed. */
const BOXED_MS = 10_000;
/** The levels, AP 0 … AP 4, in the popover's order; the last is locked in this version (src/core/pilot/gauge.js LOCKED_LEVEL). */
const LEVELS = Object.keys(LEVEL_WORD).map(Number);
const LOCKED = 4;
/** Why an account is at its level, in words: its gauge's `why`. */
const WHY_WORD = { restart: 'ap.down.restart', chain: 'ap.down.chain', off: 'ap.by.off', set: 'ap.by.set' };
/** What the account sheet marks beside a field that differs from the journal's last confirmed record. */
const MARK_WORD = { changed: 'ap.sheet.changed', unrecorded: 'ap.sheet.unrecorded' };
/** What of an account the chip tells: a change in any of these, in any account, boxes it. */
const TOLD = ['id', 'level', 'by', 'why', 'at'];
/**
 * The longest direction the tower takes, in the characters a text field counts: src/core/pilot/direction.js
 * MAX_DIRECTION (the page imports no core module).
 */
export const DIRECTION_MAX = 4000;
/** A direction's scope, in words: the whole account, or a project in it. */
const SCOPE_WORD = { all: 'ap.dir.scope.all', project: 'ap.dir.scope.project' };
/** Where a direction's text came from, in words: a person typed it, or applied what was put to them. */
const SOURCE_WORD = { typed: 'ap.dir.typed', applied: 'ap.dir.applied' };
/** A direction the restart banner names, by its scope: the whole account's, or a project's. */
const RESTART_SCOPE = { all: 'ap.restart.allDir', project: 'ap.restart.projectDir' };
/**
 * What the restart banner says of an account's directions beside the journal: the chain broke, so nothing was compared;
 * they match its last confirmed record; or, for each that does not, how many lines changed, or that no line recorded it;
 * and, for each it recorded that was not read from disk, where the start of its text still is.
 */
const RESTART_SAID = { chain: 'ap.restart.chain', match: 'ap.restart.match', changed: 'ap.restart.changed', unrecorded: 'ap.restart.unrecorded', gone: 'ap.restart.gone' };

/** `map[key]` where `key` is the map's own, else undefined: a word never comes from a prototype. */
const own = (map, key) => (typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined);

/**
 * Whether the chip's status changed: not the first one (no `prev`); whether the autopilot is on, how many accounts there
 * are, or any account's id, level, who set it, why or when. The time the status was read is no change.
 * @param {object|null} prev @param {object|null} next @returns {boolean}
 */
export function chipChanged(prev, next) {
  if (!prev) return false;
  if ((prev.enabled === true) !== (next?.enabled === true)) return true;
  const was = Array.isArray(prev.parts) ? prev.parts : [];
  const now = Array.isArray(next?.parts) ? next.parts : [];
  return was.length !== now.length || was.some((p, i) => TOLD.some((k) => p?.[k] !== now[i]?.[k]));
}

/**
 * What a row of the popover says of an account, and which buttons it holds: its kind's word; a note while nobody
 * declared it, or while its declaration is only shown from disk; [선언…] always, and [확인…] only beside a declaration
 * read from disk (a name from disk alone is nothing to confirm).
 * @param {{kind:string, declared:string|null, confirmed:boolean, fromDisk:boolean}} part the desk's account
 * @returns {{kind:string, note:string|null, actions:('declare'|'confirm')[]}}
 */
export function partRow(part) {
  return {
    kind: own(ACCOUNT_KIND, part.kind) ?? ACCOUNT_KIND.work,
    note: part.declared === null ? 'ap.part.undeclared' : part.fromDisk && !part.confirmed ? 'ap.part.fromDisk' : null,
    actions: part.fromDisk && part.declared ? ['declare', 'confirm'] : ['declare'],
  };
}

/** A name as the sheet compares it: trimmed, and none when empty. */
const nameOf = (v) => { const s = typeof v === 'string' ? v.trim() : ''; return s === '' ? null : s; };

/**
 * How long a name is as the tower counts it — code points of the name trimmed (an emoji is one, where the UTF-16 a
 * maxlength counts makes it two) —: what the account sheet shows beside its field and holds against NAME_MAX.
 * @param {unknown} v @returns {number}
 */
export function nameLength(v) {
  return typeof v === 'string' ? [...v.trim()].length : 0;
}

/**
 * Whether a refusal is the tower saying the autopilot is off (403 pilot_off): the page then reads the health again, and
 * what it drew of the autopilot — the chip, its popover, the account sheet, [결정] — goes at once, not at the next slow read.
 * @param {{status?:number, code?:string|null}|null} e @returns {boolean}
 */
export function offRefusal(e) {
  return e?.status === 403 && e?.code === 'pilot_off';
}

/** The break a broken journal's banner is closed for: its account, why and the line it broke at. @param {object} a @returns {string} */
export function journalBreak(a) {
  return JSON.stringify([a?.partition ?? null, a?.why ?? null, a?.line ?? null]);
}

/**
 * The page's alarm banners with a broken journal's (D113) from the health as well as from the stream: an alarm raised as
 * the tower starts goes out before any page is there to hear it, so the page says each account whose journal the health
 * says broke — or could not be read, broken at 0 — as the alarm would (`journal_chain`, its account, line and why, the
 * file moved aside the break is in, if it is in one, and why a journal could not be read: the same break the stream
 * would say, closed by the same key),
 * where the stream brought no banner for that account. One banner per account, outside the others' cap, as the stream's
 * (web/js/clients.js heardAlarm); none for a break the person closed in this page (`closed`, of journalBreak), whether the
 * health says it again or the stream does. Off, the health brings none (and alarmsShown puts the stream's away).
 * @param {object[]} list the banners the stream brought @param {object|null} status the health's `pilot`
 * @param {Set<string>} [closed] @returns {object[]}
 */
export function journalBanners(list, status, closed = new Set()) {
  const kept = list.filter((a) => a?.what !== 'journal_chain' || !closed.has(journalBreak(a)));
  if (status?.enabled !== true || !Array.isArray(status.parts)) return kept;
  const told = new Set(kept.filter((a) => a?.what === 'journal_chain').map((a) => a.partition));
  const broken = status.parts.filter((p) => typeof p?.id === 'string' && Number.isInteger(p.brokenAt) && !told.has(p.id))
    .map((p) => ({ what: 'journal_chain', partition: p.id, line: p.brokenAt, why: typeof p.brokenWhy === 'string' ? p.brokenWhy : null,
      ...(typeof p.brokenFile === 'string' ? { file: p.brokenFile } : {}), ...(typeof p.brokenCause === 'string' ? { cause: p.brokenCause } : {}), key: `journal_chain:${p.id}:health` }))
    .filter((a) => !closed.has(journalBreak(a)));
  return broken.length > 0 ? [...kept, ...broken] : kept;
}

/**
 * What the account sheet sends and when it can: a declaration read from disk is confirmed as it is, or, once the sheet
 * changes its name or kind, saved as a new declaration; "personal" — new or confirmed — widens, and waits SETTLE_MS (D19).
 * While confirming, the sheet marks each field the account's diskCheck says is not the same as the journal's last
 * confirmed record.
 * @param {{name:string|null, declared:string|null, diskCheck?:{kind:string, name:string}|null}} part the desk's account
 * @param {{name:string, kind:string}} form what the sheet holds
 * @param {{confirming?:boolean}} [o]
 * @returns {{send:'confirm'|'declare', settle:boolean, marks:{name:null|'changed'|'unrecorded', kind:null|'changed'|'unrecorded'}}}
 */
export function sheetPlan(part, form, { confirming = false } = {}) {
  const same = nameOf(form?.name) === nameOf(part?.name) && form?.kind === part?.declared;
  const check = confirming && part?.diskCheck ? part.diskCheck : null;
  const mark = (v) => (own(MARK_WORD, v) ? v : null);
  return {
    send: confirming && same ? 'confirm' : 'declare',
    settle: form?.kind === 'personal',
    marks: { name: check ? mark(check.name) : null, kind: check ? mark(check.kind) : null },
  };
}

/**
 * Why an account is at its level, as the key that says it and its values: a restart, a person's off or setting (when),
 * a broken chain (its line), lines the tower did not write (from which line) or a journal that could not be read. Null
 * for a reason this version has no words for.
 * @param {{why?:string, at?:number, brokenAt?:number|null, brokenWhy?:string|null}} part @returns {{key:string, vars:object}|null}
 */
export function whyKey(part) {
  const key = own(WHY_WORD, part?.why);
  if (!key) return null;
  if (part.why === 'chain' && part.brokenWhy === 'unreadable') return { key: 'ap.down.unreadable', vars: {} };
  if (part.why === 'chain' && part.brokenWhy === 'outside') return { key: 'ap.down.outside', vars: { line: part.brokenAt } };
  if (part.why === 'chain') return { key, vars: { line: part.brokenAt } };
  return { key, vars: { at: clock(part.at) } };
}

/**
 * An account's journal in its row: the line its chain broke at, the line from which it holds lines the tower did not
 * write, or that it could not be read — whatever its level's reason says now: a person may have turned it off since —;
 * else the first 8 digits of its head, or none yet.
 * @param {{head8?:string|null, brokenAt?:number|null, brokenWhy?:string|null}} part @returns {{key:string, vars:object}}
 */
export function journalKey(part) {
  if (Number.isInteger(part?.brokenAt) && part.brokenWhy === 'unreadable') return { key: 'ap.journal.unreadable', vars: {} };
  if (Number.isInteger(part?.brokenAt) && part.brokenWhy === 'outside') return { key: 'ap.journal.outside', vars: { line: part.brokenAt } };
  if (Number.isInteger(part?.brokenAt)) return { key: 'ap.journal.broken', vars: { line: part.brokenAt } };
  if (typeof part?.head8 === 'string' && part.head8 !== '') return { key: 'ap.journal', vars: { h: part.head8 } };
  return { key: 'ap.journal.none', vars: {} };
}

/**
 * The account sheet after the tower refused it as stale (changed meanwhile elsewhere): the account as the health holds it
 * now — what the sheet then shows, plans with and sends the revision of —, still confirming only while that account has
 * a declaration read from disk to confirm (partRow), the refusal's words kept on it, and the next round, which draws the
 * sheet anew (its fields, and personal's wait from the refill). Null where the health no longer holds the account, or
 * the autopilot is off: the sheet closes.
 * @param {{part:{id:string}, confirming:boolean, round?:number}} sheet @param {object|null} status the health's `pilot`
 * @param {string} said the refusal's words @returns {{part:object, confirming:boolean, said:string, round:number}|null}
 */
export function refilled(sheet, status, said) {
  const parts = status?.enabled === true && Array.isArray(status.parts) ? status.parts : [];
  const part = parts.find((p) => p?.id === sheet.part.id);
  if (!part) return null;
  return { part, confirming: sheet.confirming === true && partRow(part).actions.includes('confirm'), said, round: (sheet.round ?? 0) + 1 };
}

/** One account's row in the popover: what partRow says, why its level, its journal, and the buttons partRow gives it. */
function PartRow({ part, offline, onDeclare, onConfirm }) {
  const row = partRow(part);
  const why = whyKey(part);
  const journal = journalKey(part);
  return html`<section class="ap-part">
    <div class="ap-part-head">
      <b class="ap-part-name" translate=${false} title=${typeof part.root === 'string' ? legibleText(part.root) : undefined}>${marked(part.name ?? part.root)}</b>
      <span class="ap-part-level">AP ${part.level}</span>
      <span class="ap-part-kind">${t(row.kind)}</span>
      ${row.note && html`<span class="ap-part-note muted">${t(row.note)}</span>`}
    </div>
    ${why && html`<p class="ap-part-facts"><span class="muted">${t('ap.why')}</span> <span class="ap-part-why">${t(why.key, why.vars)}</span></p>`}
    <p class="ap-part-journal muted">${t(journal.key, journal.vars)}</p>
    <div class="ap-part-act">
      ${row.actions.includes('declare') && html`<button class="btn is-small ap-declare" disabled=${offline} onClick=${() => onDeclare(part)}>${t('ap.part.declare')}</button>`}
      ${row.actions.includes('confirm') && html`<button class="btn is-small ap-confirm" disabled=${offline} onClick=${() => onConfirm(part)}>${t('ap.part.confirm')}</button>`}
    </div>
  </section>`;
}

/**
 * A level in the popover's list: its number and name, "(잠김)" after the locked one. A screen reader hears which level
 * is now (aria-current), not only a weight; the locked one is named by what it shows — a title would otherwise be its
 * name — and its reason, in its title for a pointer, is read after it as its description.
 */
function levelItem(n, isNow) {
  const shown = `${n} ${t(LEVEL_WORD[n])}${n === LOCKED ? ` (${t('ap.locked.short')})` : ''}`;
  return html`<li key=${n} class=${cx('ap-level', isNow && 'is-now')} aria-current=${isNow ? 'true' : undefined}
    aria-label=${n === LOCKED ? shown : undefined} title=${n === LOCKED ? t('ap.locked') : undefined}>${shown}</li>`;
}

/**
 * The head's autopilot chip, right after the brand, and its popover. Nothing while the autopilot is off.
 * @param {{status:object|null, told?:{current:object|null}, wide?:boolean, offline?:boolean, onOff:() => Promise<unknown>,
 *   onDeclare:(part:object) => void, onConfirm:(part:object) => void}} props status: the health's `pilot`
 *   (src/core/pilot/status.js pilotStatus) · told: the status the chip last told, held by the caller above the chip —
 *   which is not drawn while the autopilot is off, so the caller holds an off there too, and the chip that comes as the
 *   policy turns on is boxed like any change; none: the chip holds its own, and its first status is no change ·
 *   wide: a window of CHIP_WORD_PX or wider, where a single level's name is drawn after it; narrower, the name is read
 *   out and in the chip's title, not drawn · offline: nothing that writes is offered ·
 *   onOff: every account to AP 0, refused with the tower's error · onDeclare, onConfirm: open the account sheet
 */
export function PilotChip({ status, told: held = null, wide = false, offline = false, onOff, onDeclare, onConfirm }) {
  const [open, setOpen] = useState(false);
  const [boxed, setBoxed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const box = useRef(null);
  const btn = useRef(null);
  const mine = useRef(null);
  const told = held ?? mine;       // the status last drawn
  const unbox = useRef(null);
  useEffect(() => {
    if (chipChanged(told.current, status)) {
      setBoxed(true);
      clearTimeout(unbox.current);
      unbox.current = setTimeout(() => setBoxed(false), BOXED_MS);
    }
    told.current = status;
  }, [status]);
  useEffect(() => () => clearTimeout(unbox.current), []);
  // As the view's popover: a click outside closes it (the focus back on the chip if it was inside, the page staying where
  // it is scrolled to), and Esc is the popover's while it is open, wherever the focus is — heard on the window in the
  // capture phase, before the page's own Esc, which never hears it. Listened for as soon as it is drawn, before the
  // browser paints it. As it goes, the page's confirmations it lay over wait their moment again — but not one in sight
  // that the click outside is on (approvals.js holdConfirms).
  useLayoutEffect(() => {
    if (!open) return undefined;
    let pressed = null;
    const away = (e) => {
      if (!box.current || box.current.contains(e.target)) return;
      pressed = e.target;
      const inside = box.current.contains(document.activeElement);
      setOpen(false);
      if (inside) btn.current?.focus({ preventScroll: true });
    };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', away, true);
      window.removeEventListener('keydown', esc, true);
      holdConfirms(pressed);
    };
  }, [open]);
  if (status?.enabled !== true) return null;
  const close = () => { setOpen(false); btn.current?.focus(); };
  const toggle = () => { if (open) close(); else { setError(null); setOpen(true); } };
  const off = async () => {
    setBusy(true);
    setError(null);
    try { await onOff(); close(); } catch (e) { setError(explain(e)); } finally { setBusy(false); }
  };
  // The sheet takes the popover's place; the focus is on the chip as it opens, so that it goes back there as it closes.
  const toSheet = (opens, part) => { btn.current?.focus(); setOpen(false); opens(part); };
  const [style = '', text = ''] = pilotWords(status, { wide })[0] ?? [];
  // What the widest chip says (a level's name after it), and what of that this one does not draw: read out, and in the
  // title for a pointer. The title is what is not drawn and the tip; read out, the name carries the level and the
  // description is the tip alone (aria-describedby, which a title never overrides), so the level is heard once.
  const full = pilotWords(status, { wide: true })[0]?.[1] ?? text;
  const unsaid = full.startsWith(text) ? full.slice(text.length) : '';
  const tip = t('ap.chip.tip');
  const now = new Set(Array.isArray(status.levels) ? status.levels : []);
  const parts = Array.isArray(status.parts) ? status.parts : [];
  return html`<div class="ap" ref=${box}>
    <button ref=${btn} class=${cx('ap-chip', style && `is-${style}`, boxed && 'ap-boxed')} aria-haspopup="dialog" aria-expanded=${open ? 'true' : 'false'} aria-describedby="ap-chip-tip" title=${unsaid.trim() ? `${unsaid.trim()} · ${tip}` : tip} onClick=${toggle}>${text}${unsaid && html`<span class="sr">${unsaid}</span>`}</button>
    <span id="ap-chip-tip" hidden>${tip}</span>
    ${open && html`<div class="ap-menu" role="dialog" aria-label=${t('ap.h')}>
      <h2>${t('ap.h')}</h2>
      <ol class="ap-levels">${LEVELS.map((n) => levelItem(n, now.has(n)))}</ol>
      <p class="muted">${t('ap.notOpen')}</p>
      <h3>${t('ap.parts')}</h3>
      ${parts.map((p) => html`<${PartRow} key=${p.id} part=${p} offline=${offline} onDeclare=${(part) => toSheet(onDeclare, part)} onConfirm=${(part) => toSheet(onConfirm, part)} />`)}
      ${error && html`<p class="form-error" role="alert">${error}</p>`}
      <div class="ap-menu-act"><button class="btn ap-off" title=${t('ap.off.tip')} disabled=${offline || busy} onClick=${off}>${t('ap.off')}</button></div>
    </div>`}
  </div>`;
}

/**
 * The account sheet: an account's name (NAME_MAX, counted as the tower counts it: nameLength) and kind, a new
 * declaration — or, `confirming`, the one read from disk, filled with what disk says and each field that differs from the
 * journal's last confirmed record marked. Its button is what sheetPlan says: [확인] while the sheet holds what disk says,
 * [저장] once it is changed; "personal" can be pressed only SETTLE_MS after the sheet opened or its kind changed (D19).
 * The name's count is shown beside it, and past NAME_MAX the button is off: the field takes what is typed (no maxlength,
 * which counts UTF-16 and would cut an emoji name at 20) and the browser's own check never speaks (novalidate). A refusal
 * is said in the page's words — a change made meanwhile elsewhere among them (409 stale), for the sheet plans and sends
 * from the account it opened with — until the person edits or presses again.
 * @param {{part:object, confirming?:boolean, said?:string|null, offline?:boolean, onSave:(body:{name:string, kind:string}) => Promise<unknown>,
 *   onConfirm:() => Promise<unknown>, onClose:() => void}} props part: the account as the person saw it when the sheet
 *   opened, or was filled again after a refusal as stale — what it plans with, and what the caller sends the revision of ·
 *   said: a refusal's words the sheet opens with (refilled)
 */
export function DeclareSheet({ part, confirming = false, said = null, offline = false, onSave, onConfirm, onClose }) {
  const panel = useRef(null);
  const first = useRef(null);
  useModal(panel, onClose, { first });
  const [name, setName] = useState(() => part.name ?? '');
  const [kind, setKind] = useState(() => (confirming && part.declared ? part.declared : part.kind));
  // Each change of kind is a round; the wait has run out for the round in readyFor (-1: none yet).
  const [round, setRound] = useState(0);
  const [readyFor, setReadyFor] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(said);
  const plan = sheetPlan(part, { name, kind }, { confirming });
  useEffect(() => {
    if (!plan.settle) return undefined;
    const timer = setTimeout(() => setReadyFor(round), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [round, plan.settle]);
  const ready = !plan.settle || readyFor === round;
  const length = nameLength(name);
  const over = length > NAME_MAX;
  const pick = (k) => { if (k !== kind) { setKind(k); setRound((r) => r + 1); setError(null); } };
  const send = async (e) => {
    e.preventDefault();
    if (!ready || busy || offline || over) return;
    setBusy(true);
    setError(null);
    try {
      if (plan.send === 'confirm') await onConfirm(); else await onSave({ name, kind });
    } catch (err) { setError(explain(err)); } finally { setBusy(false); }
  };
  const head = confirming ? t('ap.sheet.confirm.h', { root: part.root }) : t('ap.sheet.h', { root: part.root });
  const diff = (m) => m && html`<span class="ap-sheet-diff">${t(MARK_WORD[m])}</span>`;
  return html`<div class="sheet-backdrop" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <form class="sheet modal ap-sheet" role="dialog" aria-modal="true" aria-label=${head} tabindex="-1" ref=${panel} novalidate onSubmit=${send}>
      <header class="modal-head"><h2>${head}</h2><button type="button" class="btn is-small" onClick=${onClose}>${t('act.close')}</button></header>
      <div class="ap-sheet-field ap-sheet-name">
        <label><span>${t('ap.sheet.name')}</span> <input ref=${first} name="ap-name" autocomplete="off" aria-describedby="ap-name-count" aria-invalid=${over ? 'true' : undefined} value=${name} onInput=${(e) => { setName(e.target.value); setError(null); }} /></label>
        <span id="ap-name-count" class=${cx('muted field-count ap-sheet-count', over && 'is-over')}>${t('ap.sheet.count', { n: length, max: NAME_MAX })}</span>
        ${diff(plan.marks.name)}
      </div>
      <fieldset class="ap-sheet-field ap-sheet-kind">
        <legend>${t('ap.sheet.kind')}</legend>
        ${diff(plan.marks.kind)}
        <label class="ap-sheet-choice"><input type="radio" name="ap-kind" value="work" checked=${kind === 'work'} onChange=${() => pick('work')} /> ${t('ap.part.work')}</label>
        <p class="muted">${t('ap.sheet.work.p')}</p>
        <label class="ap-sheet-choice"><input type="radio" name="ap-kind" value="personal" checked=${kind === 'personal'} onChange=${() => pick('personal')} /> ${t('ap.part.personal')}</label>
        <p class="muted">${t('ap.sheet.personal.p')}</p>
      </fieldset>
      ${offline && html`<p class="form-error">${t('offline.held')}</p>`}
      ${error && html`<p class="form-error" role="alert">${error}</p>`}
      <div class="ap-sheet-act"><button type="submit" class="btn is-primary ap-sheet-send" disabled=${!ready || busy || offline || over}>${t(plan.send === 'confirm' ? 'ap.sheet.confirm' : 'ap.sheet.save')}</button></div>
    </form>
  </div>`;
}

/**
 * An account as the direction cards and the restart banner name it — as every surface does (web/js/words.js
 * accountLabel, D46): by its name, else by its kind's word, with its folder's last segment where another account of
 * `parts` would be named the same.
 * @param {{id?:string, name?:string|null, kind?:string, root?:string}} part
 * @param {object[]|null} [parts] the accounts listed with it @returns {string}
 */
export function partLabel(part, parts = null) {
  return accountLabel(part, parts);
}

/**
 * The direction card's folded line: "방향 · 전체 v4 · 끝남 3 · 진행 2 · 기다림 1" — the account named after "방향" only
 * where there are two or more (`many`), "비어 있음" for an account with no whole direction, then the skeleton's numbers
 * (planWords). A direction read from disk and confirmed by nobody is said shown only, as the deck's inherited line says
 * it (D112): the whole one after its revision ("전체 v1 · 보이기만"), the projects' by how many ("프로젝트 2 보이기만") —
 * so the card folded, with the restart banner closed, does not read as one whose directions lead. No opinion and no
 * time: nothing in it is a model's.
 * @param {{name?:string|null, kind?:string, all?:{rev:number}|null}} part an account of the directions
 * @param {object|null} plan the overview's plan for the account
 * @param {{many?:boolean, label?:string}} [o] label: what names the account (partLabel among the accounts listed)
 * @returns {[string,string][]}
 */
export function dirLine(part, plan, { many = false, label = partLabel(part) } = {}) {
  const sep = ['dim', ' · '];
  const rev = part?.all?.rev;
  const whole = Number.isInteger(rev) ? ['', t(shownOnly(part.all) ? 'ap.dir.allRev.shown' : 'ap.dir.allRev', { rev })] : ['dim', t('ap.dir.empty')];
  const shownProjects = projectsIn(part).filter((p) => shownOnly(p?.direction)).length;
  return [['bold', t('ap.dir.fold')], sep, ...(many ? [['', label], sep] : []), whole,
    ...(shownProjects > 0 ? [sep, ['', t('ap.dir.projectsShown', { n: shownProjects })]] : []), sep, ...planWords(plan)];
}

/** An account's projects as the directions list them; none where it lists none. */
const projectsIn = (part) => (Array.isArray(part?.projects) ? part.projects : []);
/** The direction an account holds now in a scope — the whole account's, or that of the project `key` —; null where none. */
const directionIn = (part, scope, key) => (scope === 'all' ? part?.all : scope === 'project' ? projectsIn(part).find((p) => p?.key === key)?.direction : null) ?? null;

/**
 * The body [방향 다시 켜기] sends for a direction read from disk: its account, scope and project (the key, for a project's;
 * none for the whole account's), the revision it was given, and `shownLength`, the length of the text it was given — the
 * text as written, never what marked drew of it nor what the page shows, which lose its line breaks and marks: the tower
 * takes the confirmation only where the length is its text's (409 direction_not_shown). Null where the account holds no
 * direction there.
 * @param {{id:string, all?:object|null, projects?:object[]}} part an account of the directions
 * @param {'all'|'project'} scope @param {string|null} [key] the project's key
 * @returns {{partition:string, scope:string, project:string|null, rev:number, shownLength:number}|null}
 */
export function confirmBody(part, scope, key = null) {
  const dir = directionIn(part, scope, key);
  if (!dir || typeof dir.text !== 'string' || !Number.isInteger(dir.rev)) return null;
  return { partition: part.id, scope, project: scope === 'project' ? key : null, rev: dir.rev, shownLength: dir.text.length };
}

/** Whether a direction was read from disk and nobody confirmed it yet: it is shown only (D112). */
const shownOnly = (dir) => dir?.fromDisk === true && dir.confirmed !== true;
/** Whether an account holds a direction read from disk that nobody confirmed yet: the whole account's or a project's. */
const holdsShown = (part) => [part?.all, ...projectsIn(part).map((p) => p?.direction)].some(shownOnly);

/**
 * The directions a restart found recorded in the journal and not on disk (`restart.gone`) that the account still has none
 * for: once a person writes one there, nothing is missed.
 */
const stillGone = (part) => (Array.isArray(part?.restart?.gone) ? part.restart.gone : []).filter((g) => directionIn(part, g?.scope, g?.key) === null);

/**
 * The accounts the restart banner speaks of: those the tower checked beside the journal as it started (`restart`) that
 * still hold a direction read from disk and not confirmed, or still miss one that was recorded. The restart's facts stay
 * as they were at the start: what is said of them is only what is still so (restartWords).
 */
const restartParts = (partitions) => (Array.isArray(partitions) ? partitions : []).filter((p) => p?.restart && typeof p.restart === 'object' && (holdsShown(p) || stillGone(p).length > 0));

/** A direction the restart facts name, by its scope; a project by `name`, else by its folder. Null for no such scope. */
function restartScope(c, name = c?.name) {
  const scope = own(RESTART_SCOPE, c?.scope);
  return scope ? t(scope, { name: name ?? c.key ?? '' }) : null;
}
/** One direction the restart facts say does not match the journal's last confirmed record, in words. */
function changedWords(c) {
  const what = restartScope(c);
  if (what === null) return null;
  return Number.isInteger(c.lines) ? t(RESTART_SAID.changed, { what, n: c.lines }) : t(RESTART_SAID.unrecorded, { what });
}
/** One direction the journal recorded and the disk did not give, in words: a project as its card names it, where it has one. */
function goneWords(part, g) {
  const what = restartScope(g, projectsIn(part).find((p) => p?.key === g?.key)?.name ?? g?.name);
  return what === null ? null : t(RESTART_SAID.gone, { what });
}

/**
 * What the restart banner says: none where no account has a direction read from disk left to confirm, nor one recorded
 * and not on disk left to write — no banner. Else its head, then a line for each such account: which directions came
 * back (the whole account's revision, how many projects') and are still shown only, then that the journal's chain broke
 * and nothing was compared, or for each of them that does not match its last confirmed record, how many lines changed or
 * that no line recorded it, and each direction recorded there that is still missing; with none of these, that they match.
 * What was confirmed or written since is not spoken of: the facts are the start's, the words are of now. With two
 * accounts or more, each line starts with the account's name (partLabel among all the accounts listed).
 * @param {object[]} partitions the accounts of the directions (GET /api/autopilot/directions) @returns {string[]}
 */
export function restartWords(partitions) {
  const parts = restartParts(partitions);
  if (parts.length === 0) return [];
  const sep = ' · ';
  const lines = parts.map((p) => {
    const r = p.restart;
    const projects = projectsIn(p).filter((x) => shownOnly(x?.direction)).length;
    const what = [shownOnly(p.all) ? t('ap.restart.all', { rev: p.all.rev }) : null, projects > 0 ? t('ap.restart.projects', { n: projects }) : null].filter(Boolean).join(sep);
    const changed = (Array.isArray(r.changed) ? r.changed : []).filter((c) => shownOnly(directionIn(p, c?.scope, c?.key)));
    const differs = [...changed.map(changedWords), ...stillGone(p).map((g) => goneWords(p, g))].filter(Boolean);
    const said = r.chain === true ? [t(RESTART_SAID.chain)] : differs.length > 0 ? differs : [t(RESTART_SAID.match)];
    const line = [...(what ? [t('ap.restart.dirs', { what })] : []), ...said].join(sep);
    return parts.length > 1 ? `${partLabel(p, partitions)}${sep}${line}` : line;
  });
  return [t('ap.restart.h'), ...lines];
}

/**
 * The project's direction a session inherits: that of the project the session started in, as the directions list it
 * (its `sessions`), with its name, revision and whether it leads (confirmed) or is only shown. Null where the session is
 * in no project of them, or its project has no direction.
 * @param {{partitions?:object[]}|null} directions @param {string} sessionId
 * @returns {{name:string, text:string, rev:number, confirmed:boolean}|null}
 */
export function inheritOf(directions, sessionId) {
  const parts = Array.isArray(directions?.partitions) ? directions.partitions : [];
  for (const part of parts) {
    const project = projectsIn(part).find((p) => Array.isArray(p?.sessions) && p.sessions.includes(sessionId));
    if (!project) continue;
    const dir = project.direction;
    return dir && typeof dir.text === 'string' ? { name: project.name ?? project.key, text: dir.text, rev: dir.rev, confirmed: dir.confirmed === true } : null;
  }
  return null;
}

/**
 * The restart banner, where the page's alarm banners stand: what restartWords says, a line each — the names in it, an
 * account's and a project's, with the marks of their hidden characters (marked) —, [보고 고치기] — which opens the card of
 * the first account it speaks of, the focus going into it — and [닫기]. Null where restartWords says nothing, and in a
 * snapshot.
 * @param {{partitions:object[], onReview:(id:string) => void, onClose:() => void}} props
 */
export function RestartBanner({ partitions, onReview, onClose }) {
  if (isSnapshot) return null;
  const words = restartWords(partitions);
  if (words.length === 0) return null;
  const first = restartParts(partitions)[0];
  return html`<div class="banner ap-restart" role="status">
    ${words.map((w, i) => html`<span key=${i} class="ap-restart-line">${marked(w)}</span>`)}
    <button class="linkish ap-restart-review" onClick=${() => onReview(first.id)}>${t('ap.restart.review')}</button>
    <button class="linkish" onClick=${onClose}>${t('act.close')}</button>
  </div>`;
}

/** The directions an account card lists: the whole account's first, then each project's, by its key. */
function scopesOf(part) {
  const projects = projectsIn(part);
  return [{ id: 'all', scope: 'all', key: null, name: null, dir: part?.all ?? null },
    ...projects.map((p) => ({ id: `project:${p.key}`, scope: 'project', key: p.key, name: p.name ?? p.key, dir: p.direction ?? null }))];
}
/** Whether a scope of the list is the one `e` names ({scope, key}). */
const sameScope = (e) => (s) => s.scope === e.scope && s.key === (e.key ?? null);
/**
 * A scope by its name: "전체", or "프로젝트 <name>" — a project's name from the folder its sessions started in, or from
 * disk: drawn with the marks of its hidden characters (marked), and in an attribute as legibleText writes it.
 */
const scopeName = (s) => t(SCOPE_WORD[s.scope], { name: s.name ?? '' });
/**
 * The same for a scope named by its id (scopesOf) in the directions the page holds, for what was typed there and not sent
 * (notes.js UnsentTexts): a project off the list, or with no directions held, by its key.
 * @param {{partitions:object[]}|null} directions @param {string} partId @param {string} id
 */
export function scopeWords(directions, partId, id) {
  const key = id.startsWith('project:') ? id.slice('project:'.length) : null;
  const known = scopesOf(directions?.partitions?.find((p) => p.id === partId) ?? null).find((s) => s.id === id);
  return scopeName(known ?? { scope: 'project', name: key });
}
/** What a direction is and where it came from: "전체 v1 · 직접 씀 12/21 14:20" (drawn as scopeName is). */
function metaOf(s) {
  const source = s.dir.source === 'applied' ? t(SOURCE_WORD.applied, { at: clock(s.dir.appliedAt, true) }) : t(SOURCE_WORD.typed);
  return t('ap.dir.meta', { scope: scopeName(s), rev: s.dir.rev, source, at: clock(s.dir.at, true) }).trim();
}

/**
 * The decision-free skeleton of an account: its sessions done, in progress and waiting, each column headed by its
 * number and listing the sessions by name, each a link to its deck; under them how many rest, and what done means.
 * A session is named from its row on the board, else as the plan names it.
 */
function PlanSkeleton({ plan, rows }) {
  const resting = Number.isFinite(plan?.resting) ? plan.resting : 0;
  return html`<div class="ap-plan">
    ${Object.entries(PLAN_WORD).map(([bucket, key]) => {
      const list = Array.isArray(plan?.[bucket]) ? plan[bucket] : [];
      return html`<div key=${bucket} class="ap-plan-col" data-bucket=${bucket}>
        <h3>${t(key, { n: list.length })}</h3>
        ${list.length > 0 && html`<ul>${list.map((item) => html`<li key=${item.id}><a href=${sessionHash(item.id)}><${SessionName} s=${rows.get(item.id) ?? item} /></a></li>`)}</ul>`}
      </div>`;
    })}
    <p class="muted">${t('ap.plan.resting', { n: resting })}</p>
    <p class="muted">${t('ap.plan.basis')}</p>
  </div>`;
}

/** Where a button is on the page, for useSettle: it moves when what is drawn above it changes, not when the page scrolls. */
const placeOnPage = (el) => { const r = el.getBoundingClientRect(); return [r.left + window.scrollX, r.top + window.scrollY]; };

/**
 * The revision each scope took from a refusal as stale — that of the direction read again with it —, by its account and
 * scope (a project's scope names its key), for as long as the page lives (memory only): an editor opened over that
 * revision again — after [취소], or however the one the refusal was said in closed — waits as that one did, until the
 * text has been on screen whole (DirectionEditor). Kept by the scope, not by the editor, so that closing it drops
 * nothing; another revision drawn is another text, which an editor opened on it does not wait for.
 * @type {Map<string, number>}
 */
const rereadAt = new Map();

/**
 * The editor of one scope's direction: its text — the scope's own draft, kept by account, scope and project while the
 * briefing is away or the project is off the list (useDraft), and never another scope's —, the count of characters,
 * about how many tokens the text is per decision, and [저장], off while the text is blank: no blank direction is ever
 * sent. A direction read from disk and not confirmed is not put in the field: its whole text stands above it on the
 * card, a line over the field says so and that what is written there becomes the new direction (the field described by
 * it), and what is saved is the person's own new text (the same text again is refused, to be confirmed with
 * [방향 다시 켜기] instead: 409 confirm_first). [저장] keeps the rule every confirmation on the page keeps (approvals.js
 * useSettle, D19, D41): it waits SETTLE_MS from when it is drawn or moves, from when the page is shown, from when
 * what lay over the page went, and from every
 * drawing that shows the card another text or revision of the scope above it — the direction as the tower holds it now,
 * read again after a refusal or brought by the tower's news —, and a press begun before then decides nothing. The save
 * goes through the card's onChanged, which says a refusal back; it is said here in the page's words, and the typed text
 * stays. [취소] and a save drop the draft. The revision a save names changes only where the person is told what the text
 * now is: the one drawn as the editor opened, then, after each refusal as stale, the one read again with it (the card
 * takes it, `rev`; `reread`). A direction written elsewhere later, drawn and on screen however long, is not taken
 * without a word: the next save is refused as stale again, which says so. And a save over a revision read again waits,
 * as [방향 다시 켜기] does, until every part of the text drawn above it has been on screen (useSeenWhole), and SETTLE_MS
 * from then, saying so in its description: no save goes over a text the person never had on screen. The revision read
 * again is the scope's to wait for, not this editor's (rereadAt): opened over it again — after [취소], or however this
 * one closed —, the editor waits for that text as this one did, with what was on screen of it kept.
 */
function DirectionEditor({ partId, s, rev, reread, openedShown = false, lost = false, named, offline, typing, onChanged, onClose, onStale }) {
  const field = useRef(null);
  const button = useRef(null);
  const fresh = !!s.dir && shownOnly(s.dir);
  const seed = s.dir && !fresh ? s.dir.text : '';
  const [text, setText] = useDraft(`ap-dir/${partId}/${s.id}`, seed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const settle = useSettle(button, { at: placeOnPage });
  // Another text or revision drawn above it starts the wait again, as it is drawn: before the page is painted or a press is heard.
  const drawn = `${s.dir?.rev ?? 0}\n${s.dir?.text ?? ''}`;
  useLayoutEffect(() => { settle.hold(); }, [drawn]);
  // Over a revision read again — taken in this editor, or in one before it on the scope (rereadAt) —, the text above it
  // seen whole first; the wait starts from then.
  const at = `${partId}/${s.id}`;
  const readAgain = reread || (rereadAt.has(at) && rereadAt.get(at) === (s.dir?.rev ?? 0));
  const whole = useSeenWhole(() => field.current?.closest('.ap-dir-scope')?.querySelector('.ap-dir-text') ?? null, at, readAgain ? drawn : null);
  useLayoutEffect(() => { if (whole) settle.hold(); }, [whole]);
  // Opened by a press: the cursor goes in the field with the render that draws it.
  useLayoutEffect(() => { if (typing.current) { typing.current = false; field.current?.focus(); } }, []);
  const cancel = () => { setText(seed); onClose(); };
  // A save names the revision the person was told of (`rev`): none is named while the card has yet to take the one
  // read again after a refusal (null). Refused, the text and the keyboard stay here, unless the person has put the focus
  // somewhere else meanwhile.
  const save = async (event) => {
    if (!settle.take(event) || !whole || rev === null || busy || offline || lost || !text.trim()) return;
    // Opened empty on a direction read from disk and confirmed by nobody, it saves the person's new text over that
    // revision only while it is still only shown, as the directions the page keeps — read again with the tower's news —
    // say at the press: confirmed meanwhile (it leads now), changed or gone, the save is refused here as one refused as
    // changed meanwhile is, and the next press names the revision as it stands, once its text has been on screen whole.
    // The save says so (`shown`), and the tower holds it to that when it gets there: confirmed between the press and
    // then, it is refused there (409 direction_led), said and read again as the refusal here is.
    if (openedShown && !(s.dir && shownOnly(s.dir) && s.dir.rev === rev)) {
      setError(t('ap.dir.err', { why: t(s.dir && s.dir.rev === rev ? 'ap.dir.led' : 'err.code.stale') }));
      onStale();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onChanged(() => api.setDirection({ partition: partId, scope: s.scope, project: s.scope === 'project' ? s.key : null, text, rev, ...(openedShown ? { shown: true } : {}) }));
    } catch (e) {
      setBusy(false);
      const led = e?.status === 409 && e.code === 'direction_led';
      setError(t('ap.dir.err', { why: led ? t('ap.dir.led') : explain(e) }));
      if (e?.status === 409 && (e.code === 'stale' || led)) onStale();
      if (document.activeElement === document.body) field.current?.focus();
      return;
    }
    setBusy(false);
    setText(seed);
    onClose();
  };
  const says = `${named}-fresh`;
  const unseen = `${named}-above`;
  return html`<div class="ap-dir-edit">
    ${fresh && html`<p class="muted ap-dir-fresh" id=${says}>${t('ap.dir.fresh')}</p>`}
    <textarea ref=${field} value=${text} maxlength=${DIRECTION_MAX} aria-label=${`${t('ap.dir.fold')} · ${legibleText(scopeName(s))}`}
      aria-describedby=${fresh ? says : undefined} onInput=${(e) => setText(e.target.value)}></textarea>
    <div class="row">
      <button ref=${button} class="btn is-primary ap-dir-save" disabled=${busy || offline || lost || !text.trim()} aria-describedby=${whole ? undefined : unseen}
        title=${whole ? undefined : t('ap.dir.readAbove')} ...${settle.guard(whole)} onClick=${save}>${t('act.save')}</button>
      <span id=${unseen} hidden>${t('ap.dir.readAbove')}</span>
      <button class="btn" onClick=${cancel}>${t('act.cancel')}</button>
      <span class="muted field-count">${t('north.count', { n: count(text.length), max: count(DIRECTION_MAX) })}</span>
      <span class="muted ap-dir-tokens">${t('ap.dir.tokens', { n: count(tokenEstimate(text.trim())) })}</span>
    </div>
    ${offline && html`<p class="form-error">${t('offline.held')}</p>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
  </div>`;
}

/**
 * What of the page is shown, in the window's coordinates (those getBoundingClientRect gives): the window's view — the
 * layout viewport, `layout` its width and height —, and where a visual viewport is (`vv`, window.visualViewport: its
 * offset in the window and its size), only the part of the window it shows: zoomed in by a pinch, the rest of the
 * window is off the screen.
 * @param {{width:number, height:number}} layout
 * @param {{offsetTop:number, offsetLeft:number, width:number, height:number}|null} vv
 * @returns {{top:number, bottom:number, left:number, right:number}}
 */
export function viewOf(layout, vv = null) {
  if (!vv) return { top: 0, bottom: layout.height, left: 0, right: layout.width };
  return {
    top: Math.max(0, vv.offsetTop), bottom: Math.min(layout.height, vv.offsetTop + vv.height),
    left: Math.max(0, vv.offsetLeft), right: Math.min(layout.width, vv.offsetLeft + vv.width),
  };
}

/**
 * What of a text's box is in view, from its top, in px — [from, to] —, and its height: the part of it inside the view
 * (viewOf), inside the box of each scroll container around it (`clips`) and below the gate's band where the band is
 * over its top (`band`). Null where none of it is, and where its width does not fit in the view, to a pixel either side:
 * zoomed in on a part of its lines, the rest of each line is out of view.
 * @param {{top:number, bottom:number, left:number, right:number}} box
 * @param {{top:number, bottom:number, left:number, right:number}} view
 * @param {{top:number, bottom:number}[]} clips @param {{top:number, bottom:number}|null} band
 * @returns {[number, number, number]|null}
 */
export function inView(box, view, clips = [], band = null) {
  if (!(box.bottom > box.top) || box.left < view.left - 1 || box.right > view.right + 1) return null;
  let top = Math.max(box.top, view.top);
  let bottom = Math.min(box.bottom, view.bottom);
  for (const clip of clips) {
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  if (band && band.top <= top && band.bottom > top) top = band.bottom;
  return top < bottom ? [top - box.top, bottom - box.top, box.bottom - box.top] : null;
}

/**
 * What is drawn over the page while it is open, the page behind it then not on screen however it scrolls meanwhile: a
 * modal sheet — the key sheet, the connections sheet, the account sheet, a session's info sheet: each a dialog marked
 * aria-modal over its backdrop — or a drawer — the raw-record drawer, and the rail as a drawer over the deck.
 */
const OVER_PAGE = '[aria-modal="true"], .sheet-backdrop, .drawer-back, .rail.is-drawer';

/**
 * What of `el` is on screen now (inView), or null where the page is not shown — hidden, or under a modal sheet or a
 * drawer (OVER_PAGE) —: the view is the window's, or the part of it the visual viewport shows (viewOf); around `el`,
 * only an element whose content does scroll — its overflow clipped and taller than its box — cuts it. Never the body or
 * the root: the window is what clips the document, and a body that clips sideways (overflow-x hidden, its overflow-y
 * then computed as auto) scrolls nothing of its own, its box a window's height at the document's top. The gate's band
 * stays over the page as it scrolls (approvals.js ApprovalDock, sticky at the top), and what is under it is not on
 * screen.
 * @param {Element} el @returns {[number, number, number]|null}
 */
function onScreen(el) {
  if (document.visibilityState !== 'visible' || document.querySelector(OVER_PAGE)) return null;
  const root = document.documentElement;
  const clips = [];
  for (let p = el.parentElement; p && p !== document.body && p !== root; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === 'visible' || p.scrollHeight <= p.clientHeight) continue;
    const b = p.getBoundingClientRect();
    clips.push({ top: b.top + p.clientTop, bottom: b.top + p.clientTop + p.clientHeight });
  }
  const view = viewOf({ width: root.clientWidth, height: root.clientHeight }, window.visualViewport ?? null);
  return inView(el.getBoundingClientRect(), view, clips, document.querySelector('.dock')?.getBoundingClientRect() ?? null);
}

/**
 * `spans` — parts of a height, [from, to] as fractions of it, in order and apart — with `span` put in: one part where
 * they meet or overlap, or are less than `gap` apart.
 * @param {[number, number][]} spans @param {[number, number]} span @param {number} gap @returns {[number, number][]}
 */
export function spansWith(spans, [from, to], gap = 0) {
  const meets = (s) => s[1] >= from - gap && s[0] <= to + gap;
  const met = spans.filter(meets);
  const joined = [Math.min(from, ...met.map((s) => s[0])), Math.max(to, ...met.map((s) => s[1]))];
  return [...spans.filter((s) => s[1] < from - gap), joined, ...spans.filter((s) => s[0] > to + gap)];
}

/**
 * What has been on screen of a text — `seen`: the parts of its height, and the size it was laid out at as they were on
 * screen — with the part on screen now put in (`part`, onScreen's [from, to, height], the text `width` px wide). Kept
 * while the text is laid out at that size, to a pixel; laid out at another — the window resized so that its lines wrap
 * elsewhere — it starts from nothing, for a share of one height is not the same lines at another. Whole once one part
 * covers its height, to the pixel.
 * @param {{spans:[number, number][], width:number|null, height:number|null}} seen
 * @param {[number, number, number]} part @param {number} width
 * @returns {{spans:[number, number][], width:number, height:number, whole:boolean}}
 */
export function seenWith(seen, [from, to, height], width) {
  const same = seen.height !== null && Math.abs(seen.height - height) <= 1 && Math.abs(seen.width - width) <= 1;
  const spans = spansWith(same ? seen.spans : [], [from / height, to / height], 1 / height);
  return {
    spans, width: same ? seen.width : width, height: same ? seen.height : height,
    whole: spans.length === 1 && spans[0][0] <= 1 / height && spans[0][1] >= 1 - 1 / height,
  };
}

/**
 * The shares of a text on screen at which the observer looks at it as it comes in and goes out: for what moves it with
 * no scroll to hear of (a layout above it changed).
 */
const CROSSINGS = [0, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 1];

/**
 * What of each direction's text has been on screen, for as long as the page lives (memory only), by its account and
 * scope: the text it is of (its key), the parts of its height and the size it was laid out at (seenWith). A hold drawn
 * anew — the briefing drawn again, the window resized with the text laid out as it was — keeps what was covered of the
 * same text.
 * @type {Map<string, {key:string, spans:[number, number][], width:number|null, height:number|null, whole:boolean}>}
 */
const covered = new Map();

/**
 * Whether every part of a text has been on screen since it was drawn as it is (`key`, its revision and words): the
 * parts of it on screen at each moment — looked at as it is drawn, as the page or any element in it scrolls, as the
 * window is resized, as a pinch zooms or pans the visual viewport, as the page is shown again and as the text crosses
 * the window's edges, and as a modal sheet or drawer over the page goes — put together cover its whole height, to the
 * pixel. No part counts while the page is hidden or under a modal sheet or a drawer, or while the part is scrolled away
 * (onScreen); a text short enough to be on screen whole as it is drawn is covered at once. What was covered is kept as
 * parts of the text's height, by `id` (`covered`), so a resize that leaves the text laid out as it was keeps it for the
 * same text, and one that wraps its lines elsewhere starts it over (seenWith); another text starts from nothing. Once
 * whole, it stays whole. With no key there is nothing to see: true, and nothing is looked at.
 * @param {() => Element|null} find the text's element @param {string} id its account and scope @param {string|null} key
 * @returns {boolean}
 */
function useSeenWhole(find, id, key) {
  const wholeOf = () => { const kept = covered.get(id); return kept?.key === key && kept.whole ? key : null; };
  const [whole, setWhole] = useState(wholeOf);       // the text that has been on screen whole: its key
  useLayoutEffect(() => {
    if (key === null) return undefined;
    const kept = covered.get(id)?.key === key ? covered.get(id) : { key, spans: [], width: null, height: null, whole: false };
    covered.set(id, kept);
    let off = () => {};
    // A sheet or drawer over the page, watched until it goes: the text it uncovers, with nothing scrolled, is looked at then.
    let over = null;
    const watch = () => {
      if (over || typeof MutationObserver !== 'function') return;
      over = new MutationObserver(() => {
        if (document.querySelector(OVER_PAGE)) return;
        over.disconnect();
        over = null;
        look();
      });
      over.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-modal'] });
    };
    // (Covered by another look at the same text — the hold's and a save's are one — it is whole here too.)
    const look = () => {
      if (!kept.whole) {
        const el = find();
        const part = el ? onScreen(el) : null;
        if (!part) {
          if (document.querySelector(OVER_PAGE)) watch();
          return;
        }
        Object.assign(kept, seenWith(kept, part, el.getBoundingClientRect().width));
        if (!kept.whole) return;
      }
      off();
      setWhole(key);
    };
    look();
    if (kept.whole) return undefined;
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(look, { threshold: CROSSINGS }) : null;
    const el = find();
    if (el) io?.observe(el);
    const scroll = { capture: true, passive: true };
    const vv = window.visualViewport ?? null;
    document.addEventListener('scroll', look, scroll);
    window.addEventListener('resize', look);
    vv?.addEventListener('scroll', look, { passive: true });
    vv?.addEventListener('resize', look);
    document.addEventListener('visibilitychange', look);
    off = () => {
      io?.disconnect();
      over?.disconnect();
      over = null;
      document.removeEventListener('scroll', look, scroll);
      window.removeEventListener('resize', look);
      vv?.removeEventListener('scroll', look);
      vv?.removeEventListener('resize', look);
      document.removeEventListener('visibilitychange', look);
    };
    return () => off();
  }, [key]);
  return key === null || whole === key;
}

/**
 * Under a direction read from disk and not confirmed — after its whole text —: that it is shown only, with the scope's
 * name for a screen reader, and [방향 다시 켜기], which keeps the rule every confirmation on the page keeps (approvals.js
 * useSettle, D19, D41) from when every part of the text above it has been on screen (useSeenWhole), not before: the
 * keyboard reaches the button from [고치기] in one Tab, past a middle never shown, and until then it waits, saying so
 * with aria-disabled, which keeps the keyboard's focus, and in its description, which names its scope too. From then it
 * waits SETTLE_MS — and from when it is drawn or moves, from when the page is shown, and from when what lay over
 * the page went —, a press begun before then
 * deciding nothing; a change of the text above it starts it all again from the drawing that shows the new text. It
 * sends what confirmBody says through the card's onChanged; not offered while an editor on the card is open (`offered`),
 * when what the hold says asks for no confirmation but says the editor is to be closed first. A refusal is said after
 * the hold, outside its status, in the page's words; done, the button stays off until the directions read again take
 * the hold away, the focus that was on it going to the scope's [고치기].
 */
function DirectionHold({ part, s, named, offered, lost = false, offline, onChanged }) {
  const wrap = useRef(null);
  const button = useRef(null);
  const settle = useSettle(button, { at: placeOnPage });
  // Another text above it starts the wait again, as it is drawn: before the page is painted or a press is heard.
  const seen = `${s.dir.rev}\n${s.dir.text}`;
  useLayoutEffect(() => { settle.hold(); }, [seen]);
  const whole = useSeenWhole(() => wrap.current?.closest('.ap-dir-scope')?.querySelector('.ap-dir-text') ?? null, `${part.id}/${s.id}`, seen);
  // The whole text has been on screen: the wait starts from then.
  useLayoutEffect(() => { if (whole) settle.hold(); }, [whole]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const led = useRef(null);       // confirmed: its button, and the scope whose [고치기] takes the focus from it as the hold goes
  useLayoutEffect(() => () => {
    const done = led.current;
    const at = document.activeElement;
    if (!done?.scope || (at && at !== document.body && at !== done.button)) return;
    (done.scope.querySelector('.ap-dir-act') ?? done.scope.closest('.ap-dir')?.querySelector('.ap-dir-line'))?.focus();
  }, []);
  const body = confirmBody(part, s.scope, s.key);
  const confirm = async (event) => {
    if (!settle.take(event) || !whole || !body || busy || offline || lost) return;
    setBusy(true);
    setError('');
    try { await onChanged(() => api.confirmDirection(body)); } catch (e) {
      setBusy(false);
      setError(t('ap.dir.confirmErr', { why: explain(e) }));
      return;
    }
    led.current = { button: button.current, scope: wrap.current?.closest('.ap-dir-scope') ?? null };
  };
  const unseen = `${named}-whole`;
  return html`<div class="ap-dir-hold" role="status" ref=${wrap}><span><span class="sr">${marked(scopeName(s))} · </span>${t(lost ? 'ap.dir.shownOnly.lost' : offered ? 'ap.dir.shownOnly' : 'ap.dir.shownOnly.editing')}</span>
      ${offered && !lost && html`<button ref=${button} class="btn is-small is-primary ap-dir-confirm" disabled=${busy || offline} aria-describedby=${whole ? named : `${named} ${unseen}`}
        title=${whole ? undefined : t('ap.dir.readWhole')} ...${settle.guard(body !== null && whole)} onClick=${confirm}>${t('ap.dir.confirm')}</button>`}
      <span id=${unseen} hidden>${t('ap.dir.readWhole')}</span>
    </div>
    ${error && html`<p class="form-error ap-dir-confirm-err" role="alert">${error}</p>`}`;
}

/** A write the card was given no one to run for it: run as it is. */
const runWrite = (ask) => (typeof ask === 'function' ? ask() : undefined);

/**
 * An account's direction card, where the fleet briefing card stands: folded to one line (dirLine), and open the whole
 * account's direction and each project's — what it is, its revision and where it came from, its text whole, and [고치기]
 * or [쓰기], described by what it is for —, then the skeleton (PlanSkeleton). A direction read from disk and not
 * confirmed is said to be shown only. One editor at a time (DirectionEditor), above the skeleton so that nothing it is
 * drawn over moves while it is written in; while it is open the scopes' buttons are not offered, and closed by [저장] or
 * [취소] the focus goes back to the button that opened it — or to the folded line, where that button is gone. A save
 * names the revision the person saw as the editor opened (0 where there was none), so a direction changed meanwhile
 * elsewhere is refused (409 stale), never saved over: the card then shows the direction read again, and the next press
 * names its revision — taken once, with the refusal that said so (`reread`, and kept by the scope: rereadAt), and
 * pressed only once that text has been on screen whole, in that editor or in one opened over it again; one written
 * elsewhere after it is refused as stale in turn. Which scope is open and whether the card is are kept while the
 * briefing is away (useDraft). A direction read from disk and not confirmed has its hold under its text
 * (DirectionHold), whose [방향 다시 켜기] is not offered while an editor is open. Names — the account's in the head, a
 * project's in its scope — are drawn with the marks of their hidden characters. Null in a snapshot.
 * @param {{part:object, plan:object|null, sessions:object[], many?:boolean, label?:string, open?:boolean, offline?:boolean,
 *   lost?:boolean, onChanged?:(ask?:() => Promise<unknown>) => Promise<unknown>, onOpened?:() => void}} props part: the account of the
 *   directions (GET /api/autopilot/directions) · plan: the overview's plan for it · sessions: the board's rows · many:
 *   there are two accounts or more, and the card names its own · label: what names it (partLabel among the accounts
 *   listed, so that two named the same are told apart) · open: open the card, bring it into sight and put the focus on
 *   its folded line, once it turns true · onChanged: runs a write of the directions (`ask`), throwing back its refusal,
 *   and has them read again (main.js directionsDone); with no write, reads them again. None given: the write is run as
 *   it is · onOpened: the card opened for `open`, which the caller then takes back — else every time the briefing is
 *   drawn again the card would open again, however the person left it · lost: the page's last read of the directions
 *   failed (main.js loadDirections): the card is as last read, says so in one quiet line under its folded line, and
 *   offers nothing to write or confirm on it — no [고치기] or [쓰기], no [방향 다시 켜기], an open editor's [저장] off —
 *   until a read comes
 */
export function DirectionCard({ part, plan, sessions, many = false, label = partLabel(part), open = false, offline = false, lost = false, onChanged = runWrite, onOpened = null }) {
  const box = useRef(null);
  const [unfolded, setUnfolded] = useDraft(`ap-dir/${part.id}/open`, false);
  // The scope being written, {scope, key, rev, reread}: rev is the revision the person saw as it opened, or the one read
  // again with a refusal as stale (null from that refusal until the card takes it, in the drawing that shows it, and
  // reread from then on).
  const [editing, setEditing] = useDraft(`ap-dir/${part.id}/editing`, null);
  const bring = useRef(false);        // `open` turned true: into sight once it is drawn open
  const typing = useRef(false);       // the editor opened by a press: the cursor goes in it
  const back = useRef(null);          // the editor closed by a press: the scope whose button takes the focus back
  const scopes = scopesOf(part);
  const writing = editing && scopes.some(sameScope(editing)) ? editing : null;
  useEffect(() => { if (open) { bring.current = true; setUnfolded(true); onOpened?.(); } }, [open]);
  useEffect(() => {
    if (!bring.current || !unfolded) return;
    bring.current = false;
    box.current?.scrollIntoView?.({ block: 'nearest' });
    lookAtBand();                      // the band went up with the page, under the hand that pressed above it (D19)
    box.current?.querySelector('.ap-dir-line')?.focus({ preventScroll: true });
  });
  // A refusal as stale comes back once the directions were read again (main.js directionsDone): the drawing it brings is
  // of the direction read again, whose revision the next save names. Taken here, once; never as the card is drawn anew.
  // The revision taken is kept by the scope too (rereadAt): an editor opened on it again waits as this one does.
  useLayoutEffect(() => {
    if (!writing || writing.rev !== null) return;
    const s = scopes.find(sameScope(writing));
    const rev = s?.dir?.rev ?? 0;
    if (s) rereadAt.set(`${part.id}/${s.id}`, rev);
    setEditing({ ...writing, rev, reread: true });
  });
  // Found by its place among the scopes, never by a selector built from a project's key (a path holds any character).
  useLayoutEffect(() => {
    const to = back.current;
    if (!to || writing) return;
    back.current = null;
    const at = scopes.findIndex(sameScope(to));
    const button = at < 0 ? null : box.current?.querySelectorAll('.ap-dir-scope')[at]?.querySelector('.ap-dir-act');
    (button ?? box.current?.querySelector('.ap-dir-line'))?.focus();
  });
  if (isSnapshot) return null;
  const line = dirLine(part, plan, { many, label });
  // `shown`: opened on a direction only shown, which the editor saves the person's new text over only while it still is.
  const edit = (s) => { typing.current = true; setEditing({ scope: s.scope, key: s.key, rev: s.dir?.rev ?? 0, shown: shownOnly(s.dir) }); };
  const close = (s) => { back.current = { scope: s.scope, key: s.key }; setEditing(null); };
  const rows = new Map((Array.isArray(sessions) ? sessions : []).map((s) => [s.id, s]));
  return html`<section class="sheet ap-dir" ref=${box}>
    <button class="ap-dir-line" aria-expanded=${unfolded ? 'true' : 'false'} title=${legibleText(line.map((p) => p[1]).join(''))} onClick=${() => setUnfolded(!unfolded)}><${Pieces} pieces=${line} /></button>
    ${lost && html`<p class="muted ap-dir-lost" role="status">${t('ap.dir.lost')}</p>`}
    ${unfolded && html`<div class="ap-dir-body">
      <h2>${t('ap.dir.h')}${many ? [' · ', marked(label)] : null}</h2>
      ${scopes.map((s, i) => {
        // What the scope's buttons and its hold are for, by the element that says it: by place, never by a project's key.
        const named = `ap-dir-${part.id}-${i}`;
        return html`<div key=${s.id} class="ap-dir-scope" data-scope=${s.scope}>
        ${s.dir ? html`<span class="ap-dir-meta" id=${named}>${marked(metaOf(s))}</span>` : html`<b id=${named}>${marked(scopeName(s))}</b>`}
        ${!writing && !lost && html`<button class="linkish ap-dir-act" aria-describedby=${named} onClick=${() => edit(s)}>${t(s.dir ? 'act.edit' : 'ap.dir.write')}</button>`}
        ${s.dir ? html`<p class="ap-dir-text" translate=${false}>${marked(s.dir.text)}</p>` : html`<p class="ap-dir-text muted">${t('ap.noDirection')}</p>`}
        ${s.dir && shownOnly(s.dir) && html`<${DirectionHold} part=${part} s=${s} named=${named} offered=${!writing} lost=${lost} offline=${offline} onChanged=${onChanged} />`}
        ${writing && sameScope(writing)(s) && html`<${DirectionEditor} key=${s.id} partId=${part.id} s=${s} rev=${writing.rev} reread=${writing.reread === true} openedShown=${writing.shown === true} lost=${lost}
          named=${named} offline=${offline} typing=${typing} onChanged=${onChanged} onClose=${() => close(s)} onStale=${() => setEditing({ ...writing, rev: null, shown: false })} />`}
      </div>`;
      })}
      <${PlanSkeleton} plan=${plan} rows=${rows} />
    </div>`}
  </section>`;
}
