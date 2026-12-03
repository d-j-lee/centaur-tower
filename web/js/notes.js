// What the human leaves for a session: a directive written now (the composer), the items still open at the desk —
// queued, held, dropped by a restart, copied — and the memos. The desk is the authority on all of them (D6): every
// change says which revision of the item the human saw (`rev`), and a refusal is shown in the interface's words.
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, explain } from './format.js';
import { api, isSnapshot } from './api.js';

// The tower's own limit (MAX_TEXT in src/store/desk.js): a field never holds more than a save can carry.
const DIRECTIVE_MAX = 4000;
const MEMO_MAX = 4000;
/** Items the human has not let go of: each can still be withdrawn, and some sent again. */
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied']);
const OPEN_KEPT = 50;
const CLOSED_KEPT = 5;
/** Holds that lift by themselves (src/core/release.js SELF_LIFTING): there is nothing to release by hand. */
const SELF_LIFTING = new Set(['chain', 'off']);

// What the human was writing, per session, for as long as the page lives (memory only). A deck is drawn anew for
// every session opened, so a draft kept only in its components would be gone after one look at another session.
const drafts = new Map();
/** useState() for something of a session that must still be there when its deck is opened again. */
export function useDraft(key, initial) {
  const [value, setValue] = useState(() => (drafts.has(key) ? drafts.get(key) : initial));
  return [value, (next) => { if (next === initial) drafts.delete(key); else drafts.set(key, next); setValue(next); }];
}

/** The open items first (oldest first, at most OPEN_KEPT), then the last few that are done. */
export function itemsShown(directives) {
  const all = (Array.isArray(directives) ? directives : []).filter((x) => x && x.status !== 'cancelled');
  const open = all.filter((x) => OPEN.has(x.status)).slice(-OPEN_KEPT);
  const closed = all.filter((x) => !OPEN.has(x.status)).slice(-CLOSED_KEPT);
  return [...closed, ...open];
}

/** How an item stands, in the interface's words: a held one says why, a turn-end one says when it goes. */
function standing(x) {
  if (x.status === 'held') return x.heldWhy ? tOr(`item.held.${x.heldWhy}`, t('dir.held')) : t('dir.held');
  if (x.status === 'pending' && x.when === 'turnEnd') return t('pg.item.turnEnd');
  if (x.status === 'pending' && x.when === 'hold') return t('pg.item.kept');
  return t(`dir.${x.status}`, { via: x.via || '' });
}

/**
 * One open item and what can be done with it: withdraw it, release a hold the human can lift, send a dropped or a
 * copied item again. Each says the revision it was shown at.
 */
function Item({ d, x, now, busy, offline, run }) {
  const open = OPEN.has(x.status) && x.status !== 'claimed';
  const releasable = x.status === 'held' && !SELF_LIFTING.has(x.heldWhy);
  const again = x.status === 'draft' || x.status === 'copied';
  const off = busy || offline || isSnapshot;
  return html`<li key=${x.id} data-item=${x.id} class=${cx(x.status === 'held' && 'is-held')}>
    <span class="when">${ago(x.queuedAt, now)}</span><span class="body" translate=${false}>${x.text}</span>
    <span class=${cx('flag', (x.status === 'pending' || x.status === 'claimed' || x.status === 'held') && 'is-hold', (x.status === 'stale' || x.status === 'undelivered') && 'is-alarm')}>${standing(x)}</span>
    ${releasable && html`<button class="linkish" disabled=${off} onClick=${() => run(() => api.release(d.id, x.id, x.rev))}>${t('pg.item.release')}</button>`}
    ${again && html`<button class="linkish" disabled=${off} onClick=${() => run(() => api.editDirective(d.id, x.id, { when: x.when === 'hold' ? 'now' : x.when, rev: x.rev }))}>${t('pg.item.again')}</button>`}
    ${open && html`<button class="linkish" disabled=${off} onClick=${() => run(() => api.cancelDirective(d.id, x.id, x.rev))}>${t('act.cancel')}</button>`}
  </li>`;
}

/**
 * The composer: a directive for this session, and the items still open at the desk under it. Closed, it is one line
 * that opens it; `n` opens it from anywhere on the deck (opener.current).
 * @param {{d:object, now:number, offline:boolean, onChanged:()=>void, opener?:{current:Function|null}, resume?:any}} props
 *   resume: what to show when the session is not running (the resume line and its copy button)
 */
export function QuickCompose({ d, now, offline, onChanged, opener, resume }) {
  const directives = Array.isArray(d.directives) ? d.directives : [];
  const waiting = directives.some((x) => OPEN.has(x.status));
  const [open, setOpen] = useDraft(`${d.id}/compose.open`, false);
  const [text, setText] = useDraft(`${d.id}/compose.text`, '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  const restored = useRef(open);       // open because a draft was waiting here, not because of a click just now
  // Opened by the human's own click: what they type next belongs in the field, not to the page's shortcuts.
  // (A layout effect: focus moves with the render itself, before another key can arrive.) A composer that
  // comes back with its draft takes no focus: opening a session is not a request to type.
  useLayoutEffect(() => { if (open && !restored.current) field.current?.focus(); restored.current = false; }, [open]);
  useEffect(() => {
    if (!opener) return undefined;
    opener.current = () => { if (open) field.current?.focus(); else setOpen(true); };
    return () => { opener.current = null; };
  });
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); onChanged(); return true; } catch (e) { setError(t('compose.err', { why: explain(e) })); onChanged(); return false; } finally { setBusy(false); }
  };
  // Send switches itself off while sending, and the focus falls to the page with it. Sent or refused, what the
  // human types next is a directive: the focus goes back to the field, unless they have put it somewhere else meanwhile.
  const send = async () => {
    if (await run(() => api.directive(d.id, text))) setText('');
    if (document.activeElement === document.body) field.current?.focus();
  };
  const resting = d.status.state === 'your_turn' || d.status.state === 'idle';
  const shown = itemsShown(directives);
  if (!open && !waiting) {
    return html`<button class="sheet compose-closed" title=${t('compose.h')} onClick=${() => setOpen(true)}><span>✎</span> <span class="compose-word">${t('compose.h')}</span><span class="muted"> — ${t('compose.short')}</span><kbd class="key-hint">n</kbd></button>`;
  }
  return html`<section class="sheet compose">
    <h2>${t('compose.h')}</h2>
    <p>${t('compose.p')}</p>
    ${!d.hooked && html`<p style="color:var(--hold-ink)">${t('compose.nohook')}</p>`}
    ${resting && resume && html`<p>${t('compose.idle')}</p>${resume}`}
    <textarea ref=${field} placeholder=${t('compose.ph')} aria-label=${t('compose.h')} value=${text} maxlength=${DIRECTIVE_MAX} onInput=${(e) => setText(e.target.value)}></textarea>
    <div class="row compose-send"><button class="btn is-primary" disabled=${busy || offline || !text.trim()} onClick=${send}>${t('act.send')}</button></div>
    ${(offline || error) && html`<div class="row compose-notes">${offline && html`<span class="form-error">${t('offline.held')}</span>`}${error && html`<span class="form-error" role="alert">${error}</span>`}</div>`}
    ${shown.length > 0 && html`<ul class="directives">${shown.map((x) => html`<${Item} key=${x.id} d=${d} x=${x} now=${now} busy=${busy} offline=${offline} run=${run} />`)}</ul>`}
  </section>`;
}

/**
 * The session's memos: notes the human keeps beside it, never sent anywhere. `m` puts the cursor in the field.
 * @param {{d:object, now:number, offline:boolean, opener?:{current:Function|null}}} props
 */
export function NotesCard({ d, now, offline, opener }) {
  const [memos, setMemos] = useState(null);
  const [text, setText] = useDraft(`${d.id}/memo.text`, '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef(null);
  const load = () => { if (!isSnapshot) api.memos(d.id).then((r) => setMemos(Array.isArray(r) ? r : r?.memos ?? []), () => setMemos([])); };
  useEffect(load, [d.id]);
  useEffect(() => {
    if (!opener) return undefined;
    opener.current = () => field.current?.focus();
    return () => { opener.current = null; };
  });
  if (isSnapshot) return html`<p class="muted">${t('pg.notes.snapshot')}</p>`;
  const add = async () => {
    setBusy(true); setError('');
    try { await api.memo(d.id, text); setText(''); load(); } catch (e) { setError(explain(e)); } finally { setBusy(false); }
  };
  const drop = async (m) => { setError(''); try { await api.dropMemo(d.id, m.id, m.rev); load(); } catch (e) { setError(explain(e)); load(); } };
  return html`<div class="notes">
    ${memos && memos.length > 0 && html`<ul class="memo-list">${memos.map((m) => html`<li key=${m.id}><span class="body" translate=${false}>${m.text}</span>
      <span class="muted">${ago(m.editedAt ?? m.at, now)}</span><button class="linkish" disabled=${offline} onClick=${() => drop(m)}>${t('pg.notes.drop')}</button></li>`)}</ul>`}
    ${memos && memos.length === 0 && html`<p class="muted">${t('pg.notes.empty')}</p>`}
    <textarea ref=${field} class="memo-field" rows="2" placeholder=${t('pg.notes.ph')} aria-label=${t('pg.notes.ph')} value=${text} maxlength=${MEMO_MAX} onInput=${(e) => setText(e.target.value)}></textarea>
    <div class="row"><button class="btn is-small" disabled=${busy || offline || !text.trim()} onClick=${add}>${t('pg.notes.add')}</button>
      ${error && html`<span class="form-error" role="alert">${error}</span>`}</div>
  </div>`;
}

/** The fleet's prompt pool (filled in by the pool's own panel; nothing here yet). */
export function PoolCard() {
  return null;
}
