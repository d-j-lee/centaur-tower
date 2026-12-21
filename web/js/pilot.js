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
// a level's name LEVEL_WORD, a reason WHY_WORD, a kind KIND_WORD, a sheet's mark MARK_WORD —, never built from data, and
// the rows and the sheet draw what partRow and sheetPlan decide: no rule of theirs is written again in a component. What
// a person wrote (an account's name, a folder's path) is text only (CLAUDE.md rule 8). With pilot.enabled off nothing is
// drawn.
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t } from './i18n.js';
import { clock, explain } from './format.js';
import { pilotWords, LEVEL_WORD } from './words.js';
import { useModal } from './modal.js';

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
/** An account's kind, in words. */
const KIND_WORD = { personal: 'ap.part.personal', work: 'ap.part.work' };
/** Why an account is at its level, in words: its gauge's `why`. */
const WHY_WORD = { restart: 'ap.down.restart', chain: 'ap.down.chain', off: 'ap.by.off', set: 'ap.by.set' };
/** What the account sheet marks beside a field that differs from the journal's last confirmed record. */
const MARK_WORD = { changed: 'ap.sheet.changed', unrecorded: 'ap.sheet.unrecorded' };
/** What of an account the chip tells: a change in any of these, in any account, boxes it. */
const TOLD = ['id', 'level', 'by', 'why', 'at'];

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
    kind: own(KIND_WORD, part.kind) ?? KIND_WORD.work,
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
 * says broke — or could not be read, broken at 0 — as the alarm would (`journal_chain`, its account, line and why, and
 * the file moved aside the break is in, if it is in one: the same break the stream would say, closed by the same key),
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
      ...(typeof p.brokenFile === 'string' ? { file: p.brokenFile } : {}), key: `journal_chain:${p.id}:health` }))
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
      <b class="ap-part-name" translate=${false} title=${part.root}>${part.name ?? part.root}</b>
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
  // As the view's popover: a click outside closes it (the focus back on the chip if it was inside), and Esc is the
  // popover's while it is open, wherever the focus is — heard on the window in the capture phase, before the page's own
  // Esc, which never hears it. Listened for as soon as it is drawn, before the browser paints it.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const away = (e) => {
      if (!box.current || box.current.contains(e.target)) return;
      const inside = box.current.contains(document.activeElement);
      setOpen(false);
      if (inside) btn.current?.focus();
    };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', away, true); window.removeEventListener('keydown', esc, true); };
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
