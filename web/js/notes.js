// What the human leaves for a session: a directive written now (the composer) at the delivery time they choose, the
// items still at the desk under it — by delivery time, each saying where it stands —, the memos and the prompt pool.
// The desk is the authority on all of them (D6): every change says which revision of the item the human saw (`rev`),
// and a refusal is shown in the interface's words. Nothing here sends anything without the human's click or key.
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, explain, hiddenIn, legibleText, marked } from './format.js';
import { api, isSnapshot } from './api.js';

// The tower's own limit (MAX_TEXT in src/store/desk.js): a field never holds more than a save can carry.
const DIRECTIVE_MAX = 4000;
const MEMO_MAX = 4000;
/** Items the human has not let go of: each can still be withdrawn, and some sent again. */
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied']);
/** What the desk lets the human change (src/store/desk.js EDITABLE): everything open but what a hook has taken. */
const EDITABLE = new Set(['pending', 'held', 'draft', 'copied']);
const WHEN = ['now', 'turnEnd', 'hold'];
const OPEN_KEPT = 50;
const CLOSED_KEPT = 5;
const POOL_SHOWN = 50;
const MEMOS_SHOWN = 50;
/** Holds that lift by themselves (src/core/release.js SELF_LIFTING): there is nothing to release by hand. */
const SELF_LIFTING = new Set(['chain', 'off']);
/** How long the memo field waits after the last key before it saves. */
const MEMO_SAVE_MS = 900;

// What the human was writing, per session, for as long as the page lives (memory only). A deck is drawn anew for
// every session opened, so a draft kept only in its components would be gone after one look at another session.
const drafts = new Map();
/** useState() for something of a session that must still be there when its deck is opened again. */
export function useDraft(key, initial) {
  const [value, setValue] = useState(() => (drafts.has(key) ? drafts.get(key) : initial));
  return [value, (next) => { if (next === initial) drafts.delete(key); else drafts.set(key, next); setValue(next); }];
}

/** How human the source of a draft's words is: the assistant's least, a memo's or the pool's next, the human's own typing most. */
const HUMAN = { assistant: 0, memo: 1, pool: 1, typed: 2 };
/** The less human of two sources (an equal one: the first); one this page does not know counts as the least human. */
const lessHuman = (a, b) => ((HUMAN[b] ?? 0) < (HUMAN[a] ?? 0) ? b : a);
/**
 * Where a field's words came from once words from `from` are put after the ones it holds: the less human source of the
 * two (an equal one leaves it as it was) — or, in a field that holds nothing yet, the new words' own.
 * @param {string} text what the field holds now · @param {string} origin where that came from · @param {string} from where the new words came from
 */
export function originAfter(text, origin, from) {
  if (!String(text ?? '').trim()) return from;
  return lessHuman(origin, from);
}
/** The origin a pool draft carries into a field, as the desk gives it when the draft goes to a session: the assistant's and a memo's stay theirs, any other is the pool's. */
export function poolOrigin(p) {
  return p?.origin === 'assistant' || p?.origin === 'memo' ? p.origin : 'pool';
}

// The composer of each session on screen, for what puts a draft into it (a memo, a snippet, the evidence chip).
const composers = new Map();
// A directive of each session on its way to the desk: {origin} — the least human source of the words put into that
// session's field since it left (typed while none were), which is where the words left in the field came from.
const sending = new Map();
/**
 * Puts text into a session's composer as a draft and opens it, the cursor in the field. Nothing is sent: that stays
 * the human's click. Text already in the field is kept, the new text after it, and the field's origin becomes the less
 * human of the two (originAfter).
 * @param {string} sessionId
 * @param {string} text
 * @param {'typed'|'pool'|'memo'|'assistant'} [origin] where the draft came from (said beside the field, and kept with the item)
 */
export function seedCompose(sessionId, text, origin = 'typed') {
  const out = sending.get(sessionId);
  if (out) out.origin = lessHuman(out.origin, origin);
  const into = composers.get(sessionId);
  if (into) { into(text, origin); return; }
  const was = drafts.get(`${sessionId}/compose.text`) ?? '';
  drafts.set(`${sessionId}/compose.text`, (was.trim() ? `${was}\n\n${text}` : text).slice(0, DIRECTIVE_MAX));
  drafts.set(`${sessionId}/compose.origin`, originAfter(was, drafts.get(`${sessionId}/compose.origin`) ?? 'typed', origin));
  drafts.set(`${sessionId}/compose.open`, true);
}

/** A field cannot draw the marks of hidden characters: one line under it says which it holds, when it holds any. */
function HiddenNote({ text, cls }) {
  const found = hiddenIn(text);
  return found.length > 0 && html`<p class=${cx('muted', 'field-hidden', cls)}>${t('nt.hidden', { list: found.map((c) => `⟨${c}⟩`).join(' ') })}</p>`;
}

/** The open items first (oldest first, at most OPEN_KEPT), then the last few that are done. */
export function itemsShown(directives) {
  const all = (Array.isArray(directives) ? directives : []).filter((x) => x && x.status !== 'cancelled');
  const open = all.filter((x) => OPEN.has(x.status)).slice(-OPEN_KEPT);
  const closed = all.filter((x) => !OPEN.has(x.status)).slice(-CLOSED_KEPT);
  return [...closed, ...open];
}

/** The hook event an item went with, in words (never the event's name). */
const viaWords = (via) => (via ? tOr(`f.via.${via}`, '—') : '—');

/** How an item stands, in the interface's words: a held one says why, a waiting one when it goes. */
function standing(x) {
  if (x.status === 'held') return x.heldWhy ? tOr(`item.held.${x.heldWhy}`, t('dir.held')) : t('dir.held');
  if (x.status === 'pending') return t(x.when === 'turnEnd' ? 'nt.st.turnEnd' : x.when === 'hold' ? 'nt.st.hold' : 'nt.st.now');
  if (x.status === 'delivered') return x.via === 'hand' ? t('item.delivered.hand') : t('nt.st.delivered', { via: viaWords(x.via) });
  if (x.status === 'claimed') return t('nt.st.claimed', { via: viaWords(x.via) });
  return tOr(`dir.${x.status}`, x.status);
}

/** A failure of the clipboard, told apart from a refusal of the desk. */
class ClipboardError extends Error {}

/**
 * One item and what can be done with it: queue a dropped one again, release a hold the human can lift, move it to
 * another delivery time, edit it in the composer's field, copy it (marked copied), withdraw it. Each says the revision
 * it was shown at.
 */
function Item({ d, x, now, off, run, onEdit, editing }) {
  const editable = EDITABLE.has(x.status);
  const releasable = x.status === 'held' && !SELF_LIFTING.has(x.heldWhy);
  const dropped = x.status === 'draft';
  const again = dropped || x.status === 'copied';
  const copy = () => run(async () => {
    try { await navigator.clipboard.writeText(x.text); } catch { throw new ClipboardError('clipboard'); }
    await api.copied(d.id, x.id, x.rev);
  });
  // Queue again, release and withdraw are links as they always were (`.directives .linkish`); moving, editing and
  // copying look the same but are named apart (`.item-act`).
  const act = (name, label, work, tip, kind = 'linkish') => html`<button class=${kind} data-act=${name} disabled=${off} title=${tip} onClick=${work}>${label}</button>`;
  return html`<li key=${x.id} data-item=${x.id} data-status=${x.status} data-when=${x.when} class=${cx(x.status === 'held' && 'is-held', editing && 'is-editing')}>
    <span class="when">${ago(x.queuedAt, now)}</span><span class="body" translate=${false}>${marked(x.text)}</span>
    <span class=${cx('flag', (x.status === 'pending' || x.status === 'claimed' || x.status === 'held') && 'is-hold', (x.status === 'stale' || x.status === 'undelivered') && 'is-alarm')}>${standing(x)}</span>
    ${(x.origin && x.origin !== 'typed') || x.fromDisk ? html`<span class="item-notes muted">${x.origin && x.origin !== 'typed' ? tOr(`item.origin.${x.origin}`, '') : ''}${x.fromDisk ? html` <span class="from-disk">${t('item.fromDisk')}</span>` : ''}</span>` : ''}
    ${editable && html`<span class="item-acts">
      ${again && act('requeue', t('item.requeue'), () => run(() => api.editDirective(d.id, x.id, { when: x.when === 'hold' ? 'now' : x.when, rev: x.rev })), t(`item.when.${x.when === 'hold' ? 'now' : x.when}.tip`))}
      ${releasable && act('release', t('item.release'), () => run(() => api.release(d.id, x.id, x.rev)), t('item.release.tip'))}
      ${!dropped && WHEN.filter((w) => w !== x.when).map((w) => act(`move-${w}`, t(`nt.move.${w}`), () => run(() => api.editDirective(d.id, x.id, { when: w, rev: x.rev })), t(`item.when.${w}.tip`), 'item-act'))}
      ${act('edit', t('act.edit'), () => onEdit(x), undefined, 'item-act')}
      ${act('copy', t('item.copy'), copy, t('item.when.hold.tip'), 'item-act')}
      ${act('cancel', t('act.cancel'), () => run(() => api.cancelDirective(d.id, x.id, x.rev)))}
    </span>`}
  </li>`;
}

/** The items under the composer, by delivery time, and the last few that are done. */
function Queue({ shown, ...rest }) {
  const open = shown.filter((x) => OPEN.has(x.status));
  const done = shown.filter((x) => !OPEN.has(x.status));
  const group = (key, head, tip, xs) => xs.length > 0 && html`<div class="when-group" data-group=${key} key=${key}>
    <h3 class="when-head" title=${tip}>${head}</h3>
    <ul class="directives">${xs.map((x) => html`<${Item} key=${x.id} x=${x} editing=${rest.editingId === x.id} ...${rest} />`)}</ul>
  </div>`;
  return html`<div class="queue-by-when">
    ${WHEN.map((w) => group(w, t(`item.when.${w}`), t(`item.when.${w}.tip`), open.filter((x) => x.when === w)))}
    ${group('done', t('nt.group.done'), '', done)}
  </div>`;
}

/**
 * The composer: a directive for this session — now (Send, Ctrl+Enter), at the turn end (Alt+Enter) or kept on hold —
 * and the items still at the desk under it. Closed, it is one line that opens it; `n` opens it from anywhere on the
 * deck (opener.current). Editing an item happens in this same field.
 * @param {{d:object, now:number, offline:boolean, onChanged:()=>void, opener?:{current:Function|null}, resume?:any}} props
 *   resume: what to show when the session is not running (the resume line and its copy button)
 */
export function QuickCompose({ d, now, offline, onChanged, opener, resume }) {
  const directives = Array.isArray(d.directives) ? d.directives : [];
  const waiting = directives.some((x) => OPEN.has(x.status));
  const [open, setOpen] = useDraft(`${d.id}/compose.open`, false);
  const [text, setText] = useDraft(`${d.id}/compose.text`, '');
  const [origin, setOrigin] = useDraft(`${d.id}/compose.origin`, 'typed');
  // The item being edited in the field: {id, rev, origin: the item's own, stash: what the field held before}.
  const [editing, setEditing] = useDraft(`${d.id}/compose.editing`, null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  const restored = useRef(open);       // open because a draft was waiting here, not because of a click just now
  const textRef = useRef(text);
  textRef.current = text;
  const originRef = useRef(origin);
  originRef.current = origin;
  // Opened by the human's own click: what they type next belongs in the field, not to the page's shortcuts.
  // (A layout effect: focus moves with the render itself, before another key can arrive.) A composer that
  // comes back with its draft takes no focus: opening a session is not a request to type.
  useLayoutEffect(() => { if (open && !restored.current) field.current?.focus(); restored.current = false; }, [open]);
  useEffect(() => {
    if (!opener) return undefined;
    opener.current = () => { if (open) field.current?.focus(); else setOpen(true); };
    return () => { opener.current = null; };
  });
  useEffect(() => {
    composers.set(d.id, (more, from) => {
      const was = textRef.current;
      setText((was.trim() ? `${was}\n\n${more}` : more).slice(0, DIRECTIVE_MAX));
      setOrigin(originAfter(was, originRef.current, from));
      if (open) field.current?.focus(); else setOpen(true);
    });
    return () => composers.delete(d.id);
  });
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); onChanged(); return true; } catch (e) {
      setError(e instanceof ClipboardError ? t('nt.copy.failed') : t('compose.err', { why: explain(e) }));
      onChanged(); return false;
    } finally { setBusy(false); }
  };
  const settle = () => { if (document.activeElement === document.body) field.current?.focus(); };
  // Send switches itself off while sending, and the focus falls to the page with it. Sent or refused, what the
  // human types next is a directive: the focus goes back to the field, unless they have put it somewhere else meanwhile.
  const send = async (when) => {
    if (!text.trim() || busy || offline) return;
    if (editing) {
      // The origin of the words saved goes with them: the desk keeps the less human of it and the item's own.
      if (await run(() => api.editDirective(d.id, editing.id, { text, rev: editing.rev, ...(origin !== 'typed' ? { origin } : {}) }))) {
        setText(editing.stash.text); setOrigin(editing.stash.origin); setEditing(null);
      }
    } else {
      // Only the words that went out leave the field. If the field still starts with them, what came after them while
      // they went out stays, and its origin is the least human of the words put into the field meanwhile (seedCompose:
      // a memo, a snippet, the assistant's answer) — typed when none were, and typed for a field left blank. A field
      // changed in some other way is left whole, with the origin it has.
      const sent = text;
      const meanwhile = { origin: 'typed' };
      sending.set(d.id, meanwhile);
      try {
        if (await run(() => api.directive(d.id, sent, { when, ...(origin !== 'typed' ? { origin } : {}) }))) {
          const now = textRef.current;
          if (now.startsWith(sent)) {
            const rest = now.slice(sent.length);
            setText(rest); setOrigin(rest.trim() ? meanwhile.origin : 'typed');
          }
        }
      } finally { if (sending.get(d.id) === meanwhile) sending.delete(d.id); }
    }
    settle();
  };
  // An item edited in the field brings its own origin: words put into it are merged with that (originAfter), and the
  // line above the field says the result, as it does for a new directive.
  const onEdit = (x) => {
    setError('');
    const own = x.origin || 'typed';
    setEditing({ id: x.id, rev: x.rev, origin: own, stash: editing ? editing.stash : { text, origin } });
    setText(x.text); setOrigin(own);
    if (open) field.current?.focus(); else setOpen(true);
  };
  const stopEdit = () => { setText(editing.stash.text); setOrigin(editing.stash.origin); setEditing(null); field.current?.focus(); };
  // A field cleared to empty holds nothing from anywhere: what is typed into it next is the human's — or, for an item
  // being edited, as human as the item was (the desk never makes an item more human).
  const onInput = (e) => { setText(e.target.value); if (!e.target.value.trim()) setOrigin(editing ? editing.origin ?? 'typed' : 'typed'); };
  const onKey = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); send('now'); } else if (e.altKey && !editing) { e.preventDefault(); send('turnEnd'); }
  };
  const resting = d.status.state === 'your_turn' || d.status.state === 'idle';
  const shown = itemsShown(directives);
  if (!open && !waiting && !editing) {
    return html`<button class="sheet compose-closed" title=${t('compose.h')} onClick=${() => setOpen(true)}><span>✎</span> <span class="compose-word">${t('compose.h')}</span><span class="muted"> — ${t('compose.short')}</span><kbd class="key-hint">n</kbd></button>`;
  }
  const off = busy || offline || !text.trim();
  return html`<section class="sheet compose">
    <h2>${t('compose.h')}</h2>
    <p>${t('compose.p')}</p>
    ${!d.hooked && html`<p style="color:var(--hold-ink)">${t('compose.nohook')}</p>`}
    ${resting && resume && html`<p>${t('compose.idle')}</p>${resume}`}
    ${editing && html`<p class="compose-editing" role="status">${t('nt.edit.h')}</p>`}
    ${origin !== 'typed' && text.trim() && html`<p class="muted compose-origin">${t('nt.draft.from', { from: tOr(`item.origin.${origin}`, origin) })}</p>`}
    <${HiddenNote} text=${text} cls="compose-hidden" />
    <textarea ref=${field} placeholder=${t('compose.ph')} aria-label=${t('compose.h')} value=${text} maxlength=${DIRECTIVE_MAX} onInput=${onInput} onKeyDown=${onKey}></textarea>
    <div class="row compose-send">
      <button class="btn is-primary" disabled=${off} title=${editing ? '' : t('item.when.now.tip')} onClick=${() => send('now')}>${editing ? t('nt.edit.save') : t('act.send')}</button>
      ${editing ? html`<button class="btn compose-stop" disabled=${busy} onClick=${stopEdit}>${t('nt.edit.stop')}</button>`
        : html`<button class="btn send-turnEnd" disabled=${off} title=${t('item.when.turnEnd.tip')} onClick=${() => send('turnEnd')}>${t('nt.send.turnEnd')}</button>
          <button class="btn send-hold" disabled=${off} title=${t('item.when.hold.tip')} onClick=${() => send('hold')}>${t('nt.send.hold')}</button>
          <span class="muted compose-keys">${t('nt.send.keys')}</span>`}
    </div>
    ${(offline || error) && html`<div class="row compose-notes">${offline && html`<span class="form-error">${t('offline.held')}</span>`}${error && html`<span class="form-error" role="alert">${error}</span>`}</div>`}
    ${shown.length > 0 && html`<${Queue} shown=${shown} d=${d} now=${now} off=${busy || offline || isSnapshot} run=${run} onEdit=${onEdit} editingId=${editing?.id ?? null} />`}
  </section>`;
}

/**
 * The session's memos: notes the human keeps beside it, never sent anywhere. The field saves itself a moment after
 * the last key (the first save makes the memo, the next ones change it at the revision last saved); `m` puts the
 * cursor in it. The list is read when the card is drawn and again when the stream says this session's memos changed.
 * @param {{d:object, now:number, offline:boolean, opener?:{current:Function|null}, news?:{scope:string, n:number}|null}} props
 *   news: the last "notes" frame of the stream (which memos changed)
 */
export function NotesCard({ d, now, offline, opener, news = null }) {
  const [memos, setMemos] = useState(null);
  const [text, setText] = useDraft(`${d.id}/memo.text`, '');
  const [bound, setBound] = useDraft(`${d.id}/memo.bound`, null);     // the memo the field writes to: {id, rev}
  const [state, setState] = useState('idle');                         // idle · typing · saving · saved · failed · stale
  const [error, setError] = useState('');
  const field = useRef(null);
  const timer = useRef(null);
  // What the field writes to is a slot: {bound} — the memo, once it has one. Choosing another memo or a new one gives the
  // field a new slot; a save carries the slot its words were typed in, so a save that comes back after the human moved
  // on still writes to that memo and never binds the field again. Saves go one at a time; the words of each slot that
  // were typed meanwhile wait (`waiting`) and go after it.
  const live = useRef(null);
  if (!live.current) live.current = { text, slot: { bound }, saving: false, waiting: [] };
  live.current.text = text;
  const load = () => { if (!isSnapshot) api.memos(d.id).then((r) => setMemos(Array.isArray(r) ? r : r?.memos ?? []), () => setMemos((m) => m ?? [])); };
  useEffect(load, [d.id]);
  useEffect(() => { if (news && news.scope === d.id) load(); }, [news?.n]);
  useEffect(() => {
    if (!opener) return undefined;
    opener.current = () => field.current?.focus();
    return () => { opener.current = null; };
  });
  /** Writes one slot's words to its memo: the first save makes the memo, the next ones change it at the revision last saved. */
  const write = async ({ body, slot }) => {
    const here = () => live.current.slot === slot;          // the field still writes to this memo
    if (slot.dropped) return undefined;                     // the human deleted that memo: its words go nowhere
    if (here()) setState('saving');
    try {
      const at = slot.bound;
      const m = at ? await api.editMemo(d.id, at.id, { text: body, rev: at.rev }) : await api.memo(d.id, body);
      slot.bound = { id: m.id, rev: m.rev };
      if (here()) { setBound(slot.bound); setState(live.current.text === body ? 'saved' : 'typing'); setError(''); }
    } catch (e) {
      // Deleted elsewhere: the words become a memo of their own.
      if (e.status === 404 && slot.bound && !slot.dropped) { slot.bound = null; if (here()) setBound(null); return write({ body, slot }); }
      if (!here()) setError(t('nt.memo.left', { why: explain(e) }));
      else if (e.code === 'stale') setState('stale');
      else { setState('failed'); setError(explain(e)); }
    }
    return load();
  };
  /** Saves what the field holds, to the memo the field writes to now. */
  const save = async () => {
    clearTimeout(timer.current); timer.current = null;
    const l = live.current;
    const job = { body: l.text, slot: l.slot };
    if (!job.body.trim()) { if (!l.saving) setState('idle'); return; }
    l.waiting = [...l.waiting.filter((w) => w.slot !== job.slot), job];
    if (l.saving) return;
    l.saving = true;
    try { while (l.waiting.length) await write(l.waiting.shift()); } finally { l.saving = false; }
  };
  // Leaving the card (another session, the card folded) saves what was still waiting for its moment.
  useEffect(() => () => { if (timer.current) save(); }, [d.id]);
  if (isSnapshot) return html`<p class="muted">${t('pg.notes.snapshot')}</p>`;
  const onInput = (e) => {
    setText(e.target.value);
    live.current.text = e.target.value;
    if (state === 'stale') return;           // the human decides first: theirs or the changed one
    setState('typing');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, MEMO_SAVE_MS);
  };
  /** The field writes to another memo (or a new one: null) from now on, holding `words`. What waited for its moment is saved first, to the memo it was typed for. */
  const bindTo = (b, words, now) => {
    if (timer.current) save();
    live.current.slot = { bound: b }; setBound(b);
    live.current.text = words; setText(words); setState(now); setError('');
  };
  const fresh = (memos ?? []).find((m) => m.id === bound?.id) ?? null;
  // The same memo at its changed revision: the field stays where it is.
  const mine = () => { const f = fresh; if (!f) return; const b = { id: f.id, rev: f.rev }; live.current.slot.bound = b; setBound(b); setState('typing'); save(); };
  const theirs = () => { const f = fresh; if (!f) return; const b = { id: f.id, rev: f.rev }; live.current.slot.bound = b; setBound(b); live.current.text = f.text; setText(f.text); setState('saved'); };
  const begin = () => { bindTo(null, '', 'idle'); field.current?.focus(); };
  const edit = (m) => {
    if (m.text.length > MEMO_MAX) { setError(t('nt.memo.clipped')); return; }
    bindTo({ id: m.id, rev: m.rev }, m.text, 'saved');
    field.current?.focus();
  };
  const act = async (work) => { setError(''); try { await work(); } catch (e) { setError(explain(e)); } finally { load(); } };
  // Deleting the memo the field writes to: what waited to be saved to it is let go with it.
  const drop = (m) => act(async () => {
    const slot = live.current.slot;
    const mineToo = slot.bound?.id === m.id;
    if (mineToo) { clearTimeout(timer.current); timer.current = null; slot.dropped = true; live.current.waiting = live.current.waiting.filter((w) => w.slot !== slot); }
    try { await api.dropMemo(d.id, m.id, m.rev); } catch (e) { if (mineToo) { slot.dropped = false; save(); } throw e; }
    if (mineToo && live.current.slot === slot) bindTo(null, '', 'idle');
  });
  const confirm = (m) => act(() => api.editMemo(d.id, m.id, { rev: m.rev }));
  const toPool = (m) => act(() => api.poolAdd(m.text.slice(0, DIRECTIVE_MAX), { origin: 'memo' }));
  const list = (memos ?? []).slice(-MEMOS_SHOWN);
  const words = { typing: t('nt.memo.typing'), saving: t('nt.memo.saving'), saved: t('nt.memo.saved'), failed: t('nt.memo.failed', { why: error }), stale: t('nt.memo.stale') };
  return html`<div class="notes">
    <p class="memo-label"><b>${t('memo.label')}</b></p>
    <textarea ref=${field} class="memo-field" rows="3" placeholder=${t('pg.notes.ph')} aria-label=${t('memo.label')} value=${text} maxlength=${MEMO_MAX} onInput=${onInput}></textarea>
    <${HiddenNote} text=${text} cls="memo-hidden" />
    <div class="row memo-row">
      <span class=${cx('memo-state', state === 'failed' || state === 'stale' ? 'form-error' : 'muted')} data-state=${state} role=${state === 'failed' || state === 'stale' ? 'alert' : 'status'}>${words[state] ?? ''}</span>
      ${state === 'stale' && fresh && html`<button class="linkish" data-act="mine" onClick=${mine}>${t('nt.memo.mine')}</button><button class="linkish" data-act="theirs" onClick=${theirs}>${t('nt.memo.theirs')}</button>`}
      ${bound && html`<button class="linkish memo-new" onClick=${begin}>${t('nt.memo.new')}</button>`}
    </div>
    ${error && state !== 'failed' && html`<p class="form-error">${error}</p>`}
    ${memos && memos.length > 0 && html`<ul class="memo-list">${list.map((m) => html`<li key=${m.id} data-memo=${m.id} class=${cx(bound?.id === m.id && 'is-bound')}>
      <span class="body" translate=${false}>${marked(m.text)}</span>
      <span class="muted">${ago(m.at, now)}</span>
      ${m.fromDisk && html`<span class="muted from-disk">${t('item.fromDisk')}</span><button class="linkish" disabled=${offline} onClick=${() => confirm(m)}>${t('nt.memo.confirm')}</button>`}
      ${bound?.id !== m.id && html`<button class="linkish" data-act="edit" disabled=${offline} onClick=${() => edit(m)}>${t('act.edit')}</button>`}
      <button class="linkish" data-act="compose" onClick=${() => seedCompose(d.id, m.text.slice(0, DIRECTIVE_MAX), 'memo')}>${t('nt.memo.toCompose')}</button>
      <button class="linkish" data-act="pool" disabled=${offline} onClick=${() => toPool(m)}>${t('nt.memo.toPool')}</button>
      <button class="linkish" data-act="drop" disabled=${offline} onClick=${() => drop(m)}>${t('pg.notes.drop')}</button></li>`)}</ul>`}
    ${memos && memos.length === 0 && html`<p class="muted">${t('memo.empty')}</p>`}
  </div>`;
}

/** One draft of the pool, as a line: its words, where it came from, whether it is a snippet. */
function PoolText({ p }) {
  return html`<span class="body" translate=${false}>${marked(p.text)}</span>
    ${p.snippet && html`<span class="flag pool-snip" title=${t('pool.snippet')}>${t('nt.pool.snippetMark')}</span>`}
    ${p.origin && p.origin !== 'typed' && html`<span class="muted">${tOr(`item.origin.${p.origin}`, '')}</span>`}
    ${p.fromDisk && html`<span class="muted from-disk">${t('item.fromDisk')}</span>`}`;
}

const poolOf = (r) => (Array.isArray(r) ? r : Array.isArray(r?.pool) ? r.pool : []);

/**
 * The prompt pool in the rail, for this session: read only when asked for (the deck's reads stay what they are), then
 * again when the stream says the pool changed. A snippet goes into the composer in one click; any draft goes to this
 * session at the delivery time chosen.
 * @param {{d:object, offline:boolean, news?:number}} props news: how many "pool" frames the stream has carried
 */
export function PoolCard({ d, offline, news = 0 }) {
  const [items, setItems] = useState(null);       // null: not asked for
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.pool().then((r) => { setItems(poolOf(r)); }, (e) => { setItems((x) => x ?? []); setError(explain(e)); });
  useEffect(() => { if (items !== null) load(); }, [news]);
  if (isSnapshot || !d) return null;
  if (items === null) return html`<div class="pool-card"><button class="linkish pool-open" disabled=${offline} onClick=${load}>${t('nt.pool.open')}</button></div>`;
  const assign = async (p, when) => {
    setBusy(true); setError('');
    try { await api.poolAssign(p.id, d.id, when, p.rev); } catch (e) { setError(explain(e)); } finally { setBusy(false); load(); }
  };
  return html`<div class="pool-card">
    <p class="memo-label"><b>${t('pool.label')}</b></p>
    ${items.length === 0 && html`<p class="muted">${t('pool.empty')}</p>`}
    <ul class="pool-list">${items.slice(0, POOL_SHOWN).map((p) => html`<li key=${p.id} data-pool=${p.id}>
      <${PoolText} p=${p} />
      <span class="item-acts">
        ${p.snippet && html`<button class="linkish pool-into" onClick=${() => seedCompose(d.id, p.text, poolOrigin(p))}>${t('nt.pool.toDraft')}</button>`}
        <span class="muted">${t('pool.assign')}:</span>
        ${WHEN.map((w) => html`<button class="linkish" data-when=${w} disabled=${busy || offline} title=${t(`item.when.${w}.tip`)} onClick=${() => assign(p, w)}>${t(`item.when.${w}`)}</button>`)}
      </span></li>`)}</ul>
    ${items.length > POOL_SHOWN && html`<p class="muted">${t('nt.pool.more', { n: items.length - POOL_SHOWN })}</p>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
  </div>`;
}

/** A session's name for a list: its project, then its name or branch. */
const sessionName = (s) => `${s.project ?? ''} ${s.name || s.branch || ''}`.trim() || s.id.slice(0, 8);

/**
 * The prompt pool on the briefing: drafts for any session. A draft is added (a snippet stays in the pool when used),
 * changed, deleted, and given to a session at the delivery time chosen — never sent by itself.
 * @param {{sessions:object[], offline:boolean, news?:number}} props news: how many "pool" frames the stream has carried
 */
export function PoolBoard({ sessions, offline, news = 0 }) {
  const [items, setItems] = useState(null);
  const [text, setText] = useState('');
  const [snippet, setSnippet] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState({});              // draft id → session id
  const [when, setWhen] = useState({});          // draft id → delivery time
  // The draft being edited: {id, text, rev: the revision the human started from, from: its words then, stale: a change made
  // elsewhere refused the save}.
  const [editing, setEditing] = useState(null);
  const startEdit = (p) => setEditing({ id: p.id, text: p.text, rev: p.rev, from: p.text });
  const typed = useRef('');
  typed.current = text;
  const load = () => api.pool().then((r) => setItems(poolOf(r)), (e) => { setItems((x) => x ?? []); setError(explain(e)); });
  useEffect(() => { if (!isSnapshot) load(); }, [news]);
  if (isSnapshot) return null;
  const run = async (work, said = '') => {
    setBusy(true); setError(''); setNote('');
    try { await work(); if (said) setNote(said); return true; } catch (e) { setError(explain(e)); return false; } finally { setBusy(false); load(); }
  };
  // Typed on while it was being added: the new words stay in the field, and so does the snippet box.
  const add = async () => { const sent = text; if (await run(() => api.poolAdd(sent, { snippet })) && typed.current === sent) { setText(''); setSnippet(false); } };
  const assign = (p) => {
    const sid = to[p.id];
    const s = sessions.find((x) => x.id === sid);
    if (!s) return;
    run(() => api.poolAssign(p.id, sid, when[p.id] ?? 'now', p.rev), t('nt.pool.sent', { who: sessionName(s) }));
  };
  // A change is saved at the revision the human started from: one made elsewhere meanwhile refuses it (`stale`), the
  // words stay in the field, and the changed draft is shown beside them — keep mine (at its revision) or take it.
  const saveEdit = async (rev) => {
    const e = editing;
    setBusy(true); setError(''); setNote('');
    try { await api.poolEdit(e.id, { text: e.text, rev }); setEditing(null); } catch (err) {
      setError(explain(err));
      if (err.code === 'stale') setEditing((x) => (x && x.id === e.id ? { ...x, stale: true } : x));
    } finally { setBusy(false); load(); }
  };
  // Snippet or not. On the draft being edited, the human's own toggle does not make their save stale: when it was made at
  // the revision the edit started from and the answer holds the words the edit started from, the edit goes on at the
  // answer's revision. A change made by anyone else, or one to the words, still refuses the save as stale.
  const toggle = (p) => run(async () => {
    const at = p.rev;
    const now = await api.poolEdit(p.id, { snippet: !p.snippet, rev: at });
    setEditing((x) => (x && x.id === p.id && !x.stale && x.rev === at && now?.id === p.id && now.text === x.from && Number.isInteger(now.rev) ? { ...x, rev: now.rev } : x));
  });
  const list = items ?? [];
  return html`<section class="sheet pool-board" aria-label=${t('pool.label')}>
    <div class="section-head"><h2>${t('pool.label')}</h2><span class="muted">${t('pool.snippet')}</span></div>
    <textarea class="pool-field" rows="2" placeholder=${t('nt.pool.ph')} aria-label=${t('nt.pool.ph')} value=${text} maxlength=${DIRECTIVE_MAX} onInput=${(e) => setText(e.target.value)}></textarea>
    <${HiddenNote} text=${text} cls="pool-hidden" />
    <div class="row">
      <label class="muted"><input type="checkbox" class="pool-snippet" checked=${snippet} onChange=${(e) => setSnippet(e.target.checked)} /> ${t('pool.snippet')}</label>
      <button class="btn is-small pool-add" disabled=${busy || offline || !text.trim()} onClick=${add}>${t('nt.pool.add')}</button>
    </div>
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    ${note && html`<p class="muted" role="status">${note}</p>`}
    ${items && items.length === 0 && html`<p class="muted">${t('pool.empty')}</p>`}
    ${list.length > 0 && html`<ul class="pool-list">${list.slice(0, POOL_SHOWN).map((p) => html`<li key=${p.id} data-pool=${p.id}>
      ${editing?.id === p.id
        ? html`<textarea class="pool-edit" rows="2" aria-label=${t('act.edit')} value=${editing.text} maxlength=${DIRECTIVE_MAX} onInput=${(e) => setEditing({ ...editing, text: e.target.value })}></textarea>
          <${HiddenNote} text=${editing.text} cls="pool-hidden" />
          ${editing.stale ? html`<p class="pool-changed"><span class="muted">${t('nt.pool.changed')}</span> <span class="body" translate=${false}>${marked(p.text)}</span></p>
            <button class="linkish" data-act="mine" disabled=${busy || offline || !editing.text.trim()} onClick=${() => saveEdit(p.rev)}>${t('nt.memo.mine')}</button>
            <button class="linkish" data-act="theirs" disabled=${busy} onClick=${() => startEdit(p)}>${t('nt.memo.theirs')}</button>`
          : html`<button class="linkish" data-act="save" disabled=${busy || offline || !editing.text.trim()} onClick=${() => saveEdit(editing.rev)}>${t('nt.pool.edit.save')}</button>`}
          <button class="linkish" data-act="stop" onClick=${() => setEditing(null)}>${t('act.cancel')}</button>`
        : html`<${PoolText} p=${p} />`}
      <span class="item-acts">
        <select class="pool-to" aria-label=${t('nt.pool.to')} value=${to[p.id] ?? ''} onChange=${(e) => setTo({ ...to, [p.id]: e.target.value })}>
          <option value="">${t('nt.pool.pick')}</option>
          ${sessions.map((s) => html`<option value=${s.id} key=${s.id}>${sessionName(s)}</option>`)}
        </select>
        <select class="pool-when" aria-label=${t('nt.pool.when')} value=${when[p.id] ?? 'now'} onChange=${(e) => setWhen({ ...when, [p.id]: e.target.value })}>
          ${WHEN.map((w) => html`<option value=${w}>${t(`item.when.${w}`)}</option>`)}
        </select>
        <button class="btn is-small pool-assign" disabled=${busy || offline || !to[p.id]} onClick=${() => assign(p)}>${t('pool.assign')}</button>
        ${editing?.id !== p.id && html`<button class="linkish" data-act="edit" disabled=${busy || offline} onClick=${() => startEdit(p)}>${t('act.edit')}</button>`}
        <button class="linkish" data-act="snippet" disabled=${busy || offline} onClick=${() => toggle(p)}>${p.snippet ? `− ${t('nt.pool.snippetMark')}` : `+ ${t('nt.pool.snippetMark')}`}</button>
        <button class="linkish" disabled=${busy || offline} onClick=${() => run(() => api.poolDrop(p.id, p.rev))}>${t('nt.pool.drop')}</button>
      </span></li>`)}</ul>`}
    ${list.length > POOL_SHOWN && html`<p class="muted">${t('nt.pool.more', { n: list.length - POOL_SHOWN })}</p>`}
  </section>`;
}

/**
 * The words that ask a session to run a check again without a pipe, for a check whose exit a pipe or the like hid.
 * The command is written with each hidden character as its code point, and cut to a line's worth.
 */
export function recheckText(cmd) {
  return t('nt.recheck', { cmd: legibleText(String(cmd ?? '')).slice(0, 400) });
}
