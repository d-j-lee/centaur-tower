// What the human leaves for a session: a directive written now (the composer) at the delivery time they choose, the
// items still at the desk under it — by delivery time, each saying where it stands —, the memos and the prompt pool.
// The desk is the authority on all of them (D6): every change says which revision of the item the human saw (`rev`),
// and a refusal is shown in the interface's words. Nothing here sends anything without the human's click or key.
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, count, explain, hiddenIn, legibleText, marked } from './format.js';
import { api, isSnapshot } from './api.js';
import { nameText } from './rack.js';
import { composeActions, ctrlEnterOf, deliveryOf, resumeAid, waitingWords } from './delivery.js';
import { wakeNotes, wakeRefusal, waking } from './ledger.js';
import { REFUSAL_WORDS, deepLinkOf, launchWhy } from './deeplink.js';
import { currentRoute } from './route.js';

// The tower's own limit (MAX_TEXT in src/store/desk.js). The memo and pool fields never hold more than a save can carry.
// The composer may: no path into it cuts words (a seed, a save that came back, the human's own paste), and it says by
// how much its field is over (overBy) — sent as it is, the desk refuses it as too long.
const DIRECTIVE_MAX = 4000;
const MEMO_MAX = 4000;
/**
 * Items the human has not let go of: each can still be withdrawn, and some sent again — and one whose wake was not
 * confirmed (C25), which waits for the human to wake it or queue it again: it is never sent again by itself.
 */
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied', 'unconfirmed']);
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
/** Each button of the send row (web/js/delivery.js composeActions) by what it sends: an explicit map, no class is built. */
const SEND_CLASS = { now: 'send-now', afterAnswer: 'send-now', nowNoWake: 'send-now', turnEnd: 'send-turnEnd', hold: 'send-hold', wake: 'send-wake', wakeAck: 'send-wake' };

// What the human was writing, per session, for as long as the page lives (memory only). A deck is drawn anew for
// every session opened, so a draft kept only in its components would be gone after one look at another session.
const drafts = new Map();
/** useState() for something of a session that must still be there when its deck is opened again. */
export function useDraft(key, initial) {
  const [value, setValue] = useState(() => (drafts.has(key) ? drafts.get(key) : initial));
  return [value, (next) => { if (next === initial) drafts.delete(key); else drafts.set(key, next); setValue(next); }];
}

/**
 * What was typed on this page and not sent, out of those drafts: a directive, with what its field held before the item
 * being edited; a memo as it was not saved yet, and the words a save could not keep (memoFields `left`); a north star whose
 * editor is open; a direction (`part`, `scope`: the account and the scope pilot.js keys it by); the pool's new draft and
 * the one being edited. Words that are still those the tower has are not among them. `id`: the session it was typed for.
 * @returns {{kind:'directive'|'memo'|'north'|'direction'|'pool', text:string, id?:string, part?:string, scope?:string}[]}
 */
function unsent() {
  const out = [];
  const add = (kind, text, had, of = {}) => { if (typeof text === 'string' && text.trim() && text !== had) out.push({ kind, text, ...of }); };
  for (const [key, value] of drafts) {
    const cut = key.lastIndexOf('/');
    const id = key.slice(0, cut);
    const what = key.slice(cut + 1);
    if (key.startsWith('ap-dir/')) {
      const [, part, scope] = /^ap-dir\/([^/]+)\/(.*)$/s.exec(key);
      add('direction', value, null, { part, scope });
    } else if (what === 'compose.text') add('directive', value, drafts.get(`${id}/compose.editing`)?.from, { id });
    else if (what === 'compose.editing') add('directive', value?.stash?.text, null, { id });
    else if (what === 'memo.text') add('memo', value, memoFields.get(id)?.slot.saved, { id });
    else if (key === 'pool.text') add('pool', value, null);
    else if (key === 'pool.editing') add('pool', value.text, value.from);
    else if (what === 'north.text' && drafts.get(`${id}/north.open`)) add('north', value, drafts.get(`${id}/north.from`), { id });
  }
  for (const [id, field] of memoFields) add('memo', field.left, null, { id });
  return out;
}

/** One text of the locked page: whose it is, its words to read, and the button that copies them. */
function UnsentText({ label, text }) {
  const [done, setDone] = useState(null);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setDone('copied'); } catch { setDone('failed'); } };
  const said = legibleText(label);
  return html`<div class="unsent-one">
    <p class="memo-label" translate=${false}><b>${marked(label)}</b></p>
    <textarea class="memo-field" rows="3" readOnly aria-label=${said} value=${text}></textarea>
    <div class="row"><button class="btn is-small" aria-label=${`${t('nt.pool.copy')} ${said}`} onClick=${copy}>${t('nt.pool.copy')}</button>
      ${done === 'copied' && html`<span class="muted" role="status">${t('nt.pool.copied')}</span>`}${done === 'failed' && html`<span class="form-error" role="alert">${t('nt.copy.failed')}</span>`}</div>
  </div>`;
}

/**
 * On the locked page (main.js): what was typed here and not sent, each text with its kind and the name of the session it
 * was for, to be copied before a new link starts the page over — the page keeps it in its memory alone. Nothing where
 * nothing was typed.
 * @param {{sessions:object[], scopeOf:(part:string, scope:string) => string, touchDraft?:string}} props sessions: the board's rows as last read,
 *   for the names · scopeOf: a direction's scope in words (pilot.js scopeWords)
 */
export function UnsentTexts({ sessions, scopeOf, touchDraft }) {
  const texts = unsent();
  if (touchDraft?.trim()) texts.push({ kind: 'touch', text: touchDraft });
  if (!texts.length) return null;
  const kinds = { touch: t('touch.draft'), directive: t('nt.unsent.directive'), memo: t('nt.unsent.memo'), north: t('deck.north'), direction: t('ap.dir.fold'), pool: t('pool.label') };
  const nameOf = (x) => { const s = sessions.find((row) => row.id === x.id); return s ? sessionName(s) : x.id.slice(0, 8); };
  const labelOf = (x) => [kinds[x.kind], x.kind === 'direction' ? scopeOf(x.part, x.scope) : x.id ? nameOf(x) : null].filter(Boolean).join(' · ');
  return html`<section class="unsent"><h3>${t('nt.unsent.h')}</h3><p>${t('nt.unsent.p')}</p>
    ${texts.map((x, i) => html`<${UnsentText} key=${i} label=${labelOf(x)} text=${x.text} />`)}</section>`;
}

/**
 * Puts `focus` in a key's opener (`n`, `m`, `b`: what puts the cursor in a field) as the render that draws the field is
 * committed — a layout effect, not after the paint. The page asks an opener for the cursor from its own effects, and
 * those of the render before can run first, at the start of the key's own render: a key that came in the moment the
 * deck was drawn found no opener and was lost. Taken back only while it is still this one's, so a field drawn
 * anew in the same render keeps its own.
 * @param {{current:Function|null}|null|undefined} opener · @param {() => void} focus
 */
export function useOpener(opener, focus) {
  useLayoutEffect(() => {
    if (!opener) return undefined;
    opener.current = focus;
    return () => { if (opener.current === focus) opener.current = null; };
  });
}

/** How human the source of a draft's words is, as on the desk: the autopilot's least, the assisting session's next, a memo's or the pool's next, the human's own typing most. */
const HUMAN = { pilot: 0, assistant: 1, memo: 2, pool: 2, typed: 3 };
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
/** The origin a pool draft carries into a field, as the desk gives it when the draft goes to a session: the autopilot's, the assisting session's and a memo's stay theirs, any other is the pool's. */
export function poolOrigin(p) {
  return p?.origin === 'pilot' || p?.origin === 'assistant' || p?.origin === 'memo' ? p.origin : 'pool';
}

// The composer of each session on screen: what puts a draft into it (a memo, a snippet, the evidence chip), and what a
// save that comes back reaches — the composer it left from may be gone, and another drawn for the same session.
const composers = new Map();
// A directive (or an edit) of each session on its way to the desk: {origin} — the least human source of the words put
// into that session's field since it left (typed while none were), which is where the words left in the field came
// from. While it is out, no composer of that session sends again.
const sending = new Map();

// A touch draft is for a new instruction only. Appending to a revision would change an existing item.
export function canSeedCompose(id) {
  return !sending.has(id) && !drafts.get(`${id}/compose.editing`);
}

/**
 * The field of a session's composer: the one on screen, or — while none is — what the Map keeps for it, which is what
 * the next one drawn shows.
 */
function fieldOf(id) {
  const on = composers.get(id);
  if (on) return on;
  const key = (k) => `${id}/compose.${k}`;
  const get = (k, none) => () => (drafts.has(key(k)) ? drafts.get(key(k)) : none);
  const put = (k, none) => (v) => { if (v === none) drafts.delete(key(k)); else drafts.set(key(k), v); };
  const quiet = () => {};
  return {
    text: get('text', ''), origin: get('origin', 'typed'), editing: get('editing', null),
    setText: put('text', ''), setOrigin: put('origin', 'typed'), setEditing: put('editing', null), fail: quiet, changed: quiet, redraw: quiet,
  };
}

/**
 * What a field holds once its words went out — only those words leave it. When the field still starts with them, what
 * came after them meanwhile stays, as human as the least human words put into it meanwhile (`meanwhile`: typed when
 * none were); otherwise the field was changed some other way. A new directive leaves such a field whole. An edit saved
 * brings back what the field held before the edit (`stash`), with what came meanwhile — or the field changed some other
 * way, whole — after it, and its origin merged (originAfter). Nothing is cut, past a directive's length too: sent as it
 * is, the desk refuses it as too long and the composer says so, as for any field that holds more.
 * @param {{text:string, origin:string}} field what the field holds now
 * @param {string} sent the words that went out · @param {string} meanwhile
 * @param {{text:string, origin:string}|null} stash null for a new directive
 * @returns {{text:string, origin:string}|null} null: leave the field as it is
 */
export function afterSent(field, sent, meanwhile, stash) {
  const rest = field.text.startsWith(sent) ? field.text.slice(sent.length) : null;
  if (!stash) return rest === null ? null : { text: rest, origin: rest.trim() ? meanwhile : 'typed' };
  const more = (rest ?? field.text).replace(/^\s+/, '');
  if (!more.trim()) return { text: stash.text, origin: stash.origin };
  return {
    text: stash.text.trim() ? `${stash.text}\n\n${more}` : more,
    origin: originAfter(stash.text, stash.origin, rest === null ? field.origin : meanwhile),
  };
}
/**
 * How many characters the composer's field holds past a directive's limit, in the desk's measure: the words the route
 * keeps (trimmed, src/server/validate.js itemText), in UTF-16 units (String.length) — 0 when the desk takes them.
 * Over it, the composer says so under the field, before Send.
 * @param {string} text
 */
export function overBy(text) {
  return Math.max(0, String(text ?? '').trim().length - DIRECTIVE_MAX);
}

/** A field's words with more put after them, both whole, a blank line between; an empty field takes the new words alone. */
const appended = (was, more) => (was.trim() ? `${was}\n\n${more}` : more);

/**
 * Puts text into a session's composer as a draft and opens it, the cursor in the field. Nothing is sent: that stays
 * the human's click. Text already in the field is kept whole and the new text goes after it whole — nothing is cut,
 * past a directive's length too: the composer then says by how much its field is over (overBy), and the desk refuses
 * it as too long if it is sent as it is. The field's origin becomes the less human of the two (originAfter).
 * @param {string} sessionId
 * @param {string} text
 * @param {'typed'|'pool'|'memo'|'assistant'|'pilot'} [origin] where the draft came from (said beside the field, and kept with the item)
 */
export function seedCompose(sessionId, text, origin = 'typed') {
  const out = sending.get(sessionId);
  if (out) out.origin = lessHuman(out.origin, origin);
  const into = composers.get(sessionId);
  if (into) { into.seed(text, origin); return; }
  const was = drafts.get(`${sessionId}/compose.text`) ?? '';
  drafts.set(`${sessionId}/compose.text`, appended(was, text));
  drafts.set(`${sessionId}/compose.origin`, originAfter(was, drafts.get(`${sessionId}/compose.origin`) ?? 'typed', origin));
  drafts.set(`${sessionId}/compose.open`, true);
}

/**
 * What the reopen link does with the composer's words in the same click (D89, design-truth §8.2): they go to the desk as
 * a held item and onto the clipboard, to be pasted and sent in the terminal the link opens — once pasted they read as
 * delivered by hand (D35). The clipboard is written first, inside the click, before anything is awaited: the link's
 * protocol dialog takes the focus next, and a write after it fails (review-truth 15). The held item is made whether the
 * clipboard took the words or not; marked copied only when it did. Only the words that went out leave the field
 * (afterSent). Nothing is done with an empty field, one being edited, or one whose words are still on their way.
 * @param {string} sessionId
 * @returns {Promise<'copied'|'unclipped'|'none'|'failed'>} unclipped: held, but the clipboard refused — the words are in the held item
 */
export function holdForReopen(sessionId) {
  const f = fieldOf(sessionId);
  const text = f.text();
  if (!text.trim() || f.editing() || sending.has(sessionId)) return Promise.resolve('none');
  let clip;
  try { clip = Promise.resolve(navigator.clipboard.writeText(text)).then(() => true, () => false); } catch { clip = Promise.resolve(false); }
  const origin = f.origin();
  const meanwhile = { origin: 'typed' };
  sending.set(sessionId, meanwhile);
  return (async () => {
    let copied = false;
    try {
      const item = await api.directive(sessionId, text, { when: 'hold', ...(origin !== 'typed' ? { origin } : {}) });
      copied = await clip;
      if (copied) await api.copied(sessionId, item.id, item.rev);
    } catch (e) {
      fieldOf(sessionId).fail(t('compose.err', { why: explain(e) }));
      return 'failed';
    } finally {
      if (sending.get(sessionId) === meanwhile) sending.delete(sessionId);
    }
    const g = fieldOf(sessionId);
    const left = afterSent({ text: g.text(), origin: g.origin() }, text, meanwhile.origin, null);
    if (left) { g.setText(left.text); g.setOrigin(left.origin); }
    g.changed(); g.redraw();
    return copied ? 'copied' : 'unclipped';
  })();
}

/** A field cannot draw the marks of hidden characters: one line under it says which it holds, when it holds any. */
function HiddenNote({ text, cls }) {
  const found = hiddenIn(text);
  return found.length > 0 && html`<p class=${cx('muted', 'field-hidden', cls)}>${t('nt.hidden', { list: found.map((c) => `⟨${c}⟩`).join(' ') })}</p>`;
}

/** The open items first (oldest first, at most OPEN_KEPT), then the last few that are done. */
function itemsShown(directives) {
  const all = (Array.isArray(directives) ? directives : []).filter((x) => x && x.status !== 'cancelled');
  const open = all.filter((x) => OPEN.has(x.status)).slice(-OPEN_KEPT);
  const closed = all.filter((x) => !OPEN.has(x.status)).slice(-CLOSED_KEPT);
  return [...closed, ...open];
}

/** The hook event an item went with, in words (never the event's name). */
const viaWords = (via) => (via ? tOr(`f.via.${via}`, '—') : '—');

/**
 * How an item stands, in the interface's words: a held one says why; a waiting one when it goes in the session's state
 * (web/js/delivery.js waitingWords, D84) — its sentence as the title, an unseen hook as an alarm.
 * @param {object} d the session · @param {object} x the item · @param {number} now
 * @returns {{text:string, title?:string, alarm?:boolean}}
 */
export function itemStanding(d, x, now) {
  if (x.status === 'held') return { text: x.heldWhy ? tOr(`item.held.${x.heldWhy}`, t('dir.held')) : t('dir.held') };
  if (x.status === 'pending') return x.when === 'hold' ? { text: t('nt.st.hold') } : waitingWords(d, x, now);
  if (x.status === 'delivered') return { text: x.via === 'hand' ? t('item.delivered.hand') : t('nt.st.delivered', { via: viaWords(x.via) }) };
  // Handed to a wake (D93, C25): to the waiter, then a turn that opened — inferred, never "delivered" until the transcript
  // shows its marker (CHARTER P4) —, or nothing seen once the session rested again: the human's to act on.
  if (waking(x.status, x.via)) return { text: t('nt.st.waking') };
  if (x.status === 'claimed') return { text: t('nt.st.claimed', { via: viaWords(x.via) }) };
  if (x.status === 'woken') return { text: t('nt.st.woken') };
  if (x.status === 'unconfirmed') return { text: t('nt.st.unconfirmed'), alarm: true };
  return { text: tOr(`dir.${x.status}`, x.status) };
}

/**
 * Why a send or a wake was refused, in words: a wake the tower would not take now by the reason it gave (web/js/ledger.js
 * wakeRefusal, I3), any other refusal by the tower's code (explain).
 * @param {Error & {code?:string|null, why?:string|null}} e @param {object|null} d the session as the page has it
 * @returns {string}
 */
export function refusalWords(e, d) {
  return wakeRefusal(e?.code, e?.why, d?.wake) ?? explain(e);
}

/** The item's wake button by what the human must have read of the turn's end first (an explicit map, C7). */
const ITEM_WAKE_ACK = { question: 'item.wake.ack.question', unknown: 'item.wake.ack.unknown' };
/**
 * The wake an item offers, or null: only what the tower would take (lesson 7) — a now item at the desk while the session
 * can be woken (its row's `wake.ready`, the tower's judgement: design-wake §6.4), hooked. One left before this rest began
 * (pending, no `wakeAt`) does not wake the session by itself (design-wake §6.3): it offers to; one whose wake was not
 * confirmed offers to wake it again — never by itself (C25). Where the waiter's Stop asked a question, or nobody could
 * tell, the button says it was read and sends `ack` (D35).
 * @param {object} d the session · @param {object} x the item
 * @returns {{label:string, ack:boolean}|null}
 */
export function itemWake(d, x) {
  const wake = d?.wake;
  if (isSnapshot || d?.hooked !== true || wake?.ready !== true || x?.when !== 'now') return null;
  const fresh = x.status === 'pending' && !x.wakeAt;
  if (!fresh && x.status !== 'unconfirmed') return null;
  const ack = Object.hasOwn(ITEM_WAKE_ACK, wake.ask ?? '') ? wake.ask : null;
  if (ack) return { label: ITEM_WAKE_ACK[ack], ack: true };
  return { label: fresh ? 'item.wake' : 'item.wake.again', ack: false };
}

/** How many folders the pool offers for a new session. */
const POOL_FOLDERS = 12;
/** How the pool's "보낼 세션" menu tells a folder for a new session from a session (a session id never holds a colon). */
const FOLDER = 'cwd:';
/**
 * What a draft's "보낼 세션" pick names now: a session, a folder offered for a new session — or nothing, once the folder it
 * named is no longer offered (the switch turned off, the handler gone): then nothing is picked, and "give to a session"
 * offers nothing it would not do (lesson 7).
 * @param {string|null|undefined} value the pick as kept @param {string[]} folders the folders offered now
 * @returns {{value:string, session:string|null, folder:string|null}} value: what the menu shows
 */
export function poolChoice(value, folders) {
  const v = typeof value === 'string' ? value : '';
  if (!v.startsWith(FOLDER)) return { value: v, session: v || null, folder: null };
  const cwd = v.slice(FOLDER.length);
  return folders.includes(cwd) ? { value: v, session: null, folder: cwd } : { value: '', session: null, folder: null };
}
/**
 * The folders the pool offers a new session in (design-truth §8.4): the fleet's, each once, the most recent first, at most
 * POOL_FOLDERS — and only one a link can carry (an absolute local path, plainly written and short enough: deep-links.md).
 * @param {object[]|null} sessions the board's rows @returns {string[]}
 */
export function poolFolders(sessions) {
  const rows = (Array.isArray(sessions) ? sessions : []).filter((s) => typeof s?.cwd === 'string' && s.cwd !== '');
  rows.sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
  const out = [];
  for (const s of rows) {
    if (out.includes(s.cwd) || deepLinkOf({ cwd: s.cwd, q: 'x' }).error) continue;
    out.push(s.cwd);
    if (out.length >= POOL_FOLDERS) break;
  }
  return out;
}

/**
 * The link that starts a new session in a folder with a draft filled in (D89), or why there is none, in words: the
 * deep link's refusal by its explicit map (web/js/deeplink.js REFUSAL_WORDS), a draft too long by how much.
 * @param {string} cwd @param {string} text @returns {{url:string}|{key:string, vars?:object}}
 */
export function newSessionLink(cwd, text) {
  const link = deepLinkOf({ cwd, q: text });
  if (link.url) return { url: link.url };
  if (link.error === 'q_too_long' || link.error === 'q_url_too_long') return Number.isInteger(link.over) ? { key: 'launch.over', vars: { over: link.over } } : { key: 'launch.cwd.long' };
  return { key: REFUSAL_WORDS[link.error] ?? 'launch.cwd.relative' };
}

/**
 * Where the page says links that open a terminal may stand (D89): the tower's health's `launch` (I4), the viewer's "same
 * computer" switch (view.js, D97) and the browser's system. main.js sets it whenever either changes; the pool reads it
 * (the briefing hands the pool no health). Null until then: no link.
 */
let launchHere = null;
/** @param {{launch:object|null, sameComputer:boolean, platform:string|null}|null} here */
export function launchIs(here) { launchHere = here && typeof here === 'object' ? here : null; }

/**
 * What moving an item to a delivery time, or that time's group under the composer, says on hover (D84): where it would
 * go in this session's state — the sentence the item's flag and the send row say (web/js/delivery.js). Moving an item
 * never wakes the session. The general words of each time (item.when.<when>.tip) stay where no session is known: the pool.
 * @param {object} d the session · @param {'now'|'turnEnd'|'hold'} w · @param {number} now
 */
export function whenTip(d, w, now) {
  const dl = deliveryOf(d, w, { now, item: {} });
  return t(dl.key, dl.vars);
}

/** A failure of the clipboard, told apart from a refusal of the desk. */
class ClipboardError extends Error {}

/**
 * One item and what can be done with it: queue a dropped one again, release a hold the human can lift, move it to
 * another delivery time, edit it in the composer's field, copy it (marked copied), withdraw it. Each says the revision
 * it was shown at.
 */
function Item({ d, x, now, off, run, onEdit, editing, adopt }) {
  const editable = EDITABLE.has(x.status);
  const releasable = x.status === 'held' && !SELF_LIFTING.has(x.heldWhy);
  const dropped = x.status === 'draft';
  const again = dropped || x.status === 'copied';
  const copy = () => !editing && run(async () => {
    try { await navigator.clipboard.writeText(x.text); } catch { throw new ClipboardError('clipboard'); }
    await api.copied(d.id, x.id, x.rev);
  });
  // Queue again, release and withdraw are links as they always were (`.directives .linkish`); moving, editing and
  // copying look the same but are named apart (`.item-act`).
  const act = (name, label, work, tip, kind = 'linkish', no = false) => html`<button class=${kind} data-act=${name} disabled=${off || no} title=${tip} onClick=${work}>${label}</button>`;
  // What would let the item's stored words go to the session — queueing it again, releasing it, moving it to now or
  // the turn end — waits while it is edited in the field: those are the words from before the edit. Moving it to
  // hold keeps them back, so it stays, and answers with the item at its new revision: the edit goes on there (adopt).
  const moved = (work) => run(async () => adopt(x, await work()));
  const move = (w) => () => moved(() => api.editDirective(d.id, x.id, { when: w, rev: x.rev }));
  const go = (work) => () => { if (!editing) work(); };
  const goTip = (tip) => (editing ? t('nt.edit.goWait') : tip);
  const back = x.when === 'hold' ? 'now' : x.when;
  const st = itemStanding(d, x, now);
  const alarm = st.alarm || x.status === 'stale' || x.status === 'undelivered';
  // Its wake, where the tower would take one (itemWake: the session can be woken now); and for one whose wake was not
  // confirmed, queueing it again as a now item — both the human's click, never done by themselves (C25) — or withdrawing
  // it, as any item the human has not let go of (the desk's EDITABLE holds it).
  const wakes = itemWake(d, x);
  const wake = go(() => run(() => api.wakeDirective(d.id, x.id, { rev: x.rev, ack: wakes.ack })));
  const unconfirmed = x.status === 'unconfirmed';
  return html`<li key=${x.id} data-item=${x.id} data-status=${x.status} data-when=${x.when} class=${cx(x.status === 'held' && 'is-held', editing && 'is-editing')}>
    <span class="when">${ago(x.queuedAt, now)}</span><span class="body" translate=${false}>${marked(x.text)}</span>
    <span class=${cx('flag', !alarm && (x.status === 'pending' || x.status === 'claimed' || x.status === 'held') && 'is-hold', alarm && 'is-alarm')} title=${st.title}>${st.text}</span>
    ${(x.origin && x.origin !== 'typed') || x.fromDisk ? html`<span class="item-notes muted">${x.origin && x.origin !== 'typed' ? tOr(`item.origin.${x.origin}`, '') : ''}${x.fromDisk ? html` <span class="from-disk">${t('item.fromDisk')}</span>` : ''}</span>` : ''}
    ${unconfirmed && html`<span class="item-acts">
      ${wakes && act('wake', t(wakes.label), wake, goTip(t('item.wake.tip')), 'linkish', editing)}
      ${act('requeue', t('item.requeue'), go(move('now')), goTip(whenTip(d, 'now', now)), 'linkish', editing)}
      ${act('cancel', t('act.cancel'), () => run(() => api.cancelDirective(d.id, x.id, x.rev)))}
    </span>`}
    ${editable && html`<span class="item-acts">
      ${wakes && act('wake', t(wakes.label), wake, goTip(t('item.wake.tip')), 'linkish', editing)}
      ${again && act('requeue', t('item.requeue'), go(move(back)), goTip(whenTip(d, back, now)), 'linkish', editing)}
      ${releasable && act('release', t('item.release'), go(() => moved(() => api.release(d.id, x.id, x.rev))), goTip(t('item.release.tip')), 'linkish', editing)}
      ${!dropped && WHEN.filter((w) => w !== x.when).map((w) => (w === 'hold'
        ? act(`move-${w}`, t(`nt.move.${w}`), move(w), whenTip(d, w, now), 'item-act')
        : act(`move-${w}`, t(`nt.move.${w}`), go(move(w)), goTip(whenTip(d, w, now)), 'item-act', editing)))}
      ${act('edit', t('act.edit'), () => onEdit(x), undefined, 'item-act')}
      ${act('copy', t('item.copy'), copy, editing ? t('nt.edit.copyWait') : t('item.when.hold.tip'), 'item-act', editing)}
      ${act('cancel', t('act.cancel'), () => run(() => api.cancelDirective(d.id, x.id, x.rev)))}
    </span>`}
  </li>`;
}

/** The items under the composer, by delivery time, and the last few that are done. */
function Queue({ shown, d, now, ...rest }) {
  const open = shown.filter((x) => OPEN.has(x.status));
  const done = shown.filter((x) => !OPEN.has(x.status));
  const group = (key, head, tip, xs) => xs.length > 0 && html`<div class="when-group" data-group=${key} key=${key}>
    <h3 class="when-head" title=${tip}>${head}</h3>
    <ul class="directives">${xs.map((x) => html`<${Item} key=${x.id} x=${x} d=${d} now=${now} editing=${rest.editingId === x.id} ...${rest} />`)}</ul>
  </div>`;
  return html`<div class="queue-by-when">
    ${WHEN.map((w) => group(w, t(`item.when.${w}`), whenTip(d, w, now), open.filter((x) => x.when === w)))}
    ${group('done', t('nt.group.done'), '', done)}
  </div>`;
}

/** Where a waiting session is answered, by where it runs (its entrypoint), said surely and as an estimate. */
const ANSWERED = {
  cli: ['compose.waiting.cli', 'compose.waiting.cli.if'],
  remote: ['compose.waiting.remote', 'compose.waiting.remote.if'],
  other: ['compose.waiting.other', 'compose.waiting.other.if'],
};
/** The same while the tower answers questions (C8): without the tail that says it answers none. */
const ANSWERED_ON = {
  cli: ['compose.waiting.cli.on', 'compose.waiting.cli.if.on'],
  remote: ['compose.waiting.remote.on', 'compose.waiting.remote.if.on'],
  other: ['compose.waiting.other.on', 'compose.waiting.other.if.on'],
};
/** A request waiting at the tower's band (the row's `answering`, D91), by its kind: answered there. */
const AT_BAND = { question: 'compose.waiting.band.question', plan: 'compose.waiting.band.plan', permission: 'compose.waiting.band.permission' };
/**
 * The same in a headless session (`claude -p`, H8): the card's button that gives a question or a plan up is 'Do not answer
 * here' (ans.handback.headless), and there is no terminal to name (D91, F1). A permission check's words name neither.
 */
const AT_BAND_HEADLESS = { question: 'compose.waiting.band.question.headless', plan: 'compose.waiting.band.plan.headless', permission: 'compose.waiting.band.permission' };

/**
 * The answer policy as the page last read the tower's health (`answer`: questions, plans, permissions, timeoutSec), for
 * the composer's line: main.js sets it whenever the health comes (the deck hands the composer only the turn-end policy).
 * Null until then, and for a tower whose health carries none: the words are then as before answering existed.
 */
let answerPolicy = null;
/** @param {{questions?:boolean, plans?:boolean, permissions?:boolean, timeoutSec?:number}|null} answer the health's `answer` */
export function answerPolicyIs(answer) { answerPolicy = answer && typeof answer === 'object' ? answer : null; }

/**
 * What the composer of a session waiting for the human says in the delivery hint's place (composeLine), adding no line
 * (D80): a request the hook holds at the tower's band (`answering`, D91) is answered there, whatever else the row says;
 * else where it is answered — its terminal, the Claude app a cloud session was opened in, else where it was opened —,
 * starting "if it is waiting" where the wait is an estimate (P4), and adding that the tower answers no question unless the
 * policy has it answer them (`answer.questions`, C8). An MCP server's input (`elicitation`, D86) is answered there as a
 * question is. A headless session (`claude -p`) has nowhere to answer; the tower's own approval is decided in the band
 * above, and a question or a plan at the band is answered there or given up with the card's own button (F1). A limit lifted while Claude Code waits for Enter in its terminal (`quota_enter`, D87) asks no answer: Enter sends
 * the prompt that goes on, and a directive sent now goes with it — the line on when it goes says that (null here). Never
 * that a directive goes after the answer: a held one, or one that waits for the next prompt, does not. Null for a session
 * that does not wait for the human.
 * @param {{status?:{state?:string, reason?:string, basis?:string}, entrypoint?:string, headless?:boolean, answering?:{kind?:string}|null}|null} d
 * @param {{answer?:{questions?:boolean}|null}} [o] answer: the health's answer policy
 * @returns {string|null}
 */
export function waitingKey(d, { answer = null } = {}) {
  const atBand = d?.headless === true ? AT_BAND_HEADLESS : AT_BAND;
  const band = d?.answering && typeof d.answering === 'object' && Object.hasOwn(atBand, d.answering.kind ?? '') ? atBand[d.answering.kind] : null;
  if (band) return band;
  const status = d?.status;
  if (status?.state !== 'needs_you') return null;
  if (status.reason === 'approval') return 'compose.waiting.approval';
  if (status.reason === 'quota_enter') return null;
  const on = answer?.questions === true;
  if (d.headless === true) return on ? 'compose.waiting.headless.on' : 'compose.waiting.headless';
  const table = on ? ANSWERED_ON : ANSWERED;
  const where = typeof d.entrypoint === 'string' && Object.hasOwn(table, d.entrypoint) ? table[d.entrypoint] : table.other;
  return where[status.basis === 'inferred' ? 1 : 0];
}

/**
 * The open composer's first line (D84): where a session that waits for the human is answered (waitingKey, under the answer
 * policy the deck hands it from the tower's health — `answer`, K8 —, else the one the page last read: answerPolicyIs); else when a
 * directive written now goes in this session's state, as every surface says it (web/js/delivery.js). With no hook seen
 * from the session it keeps the general rule (compose.p), and the line under it (compose.nohook) says that none was seen.
 * @param {object} d the session · @param {number} now
 * @param {{answer?:{questions?:boolean}|null}} [o] answer: the health's answer policy (null: a health without one); left out,
 *   the policy the page last read
 * @returns {{key:string, vars?:object}}
 */
export function composeLine(d, now, { answer } = {}) {
  const wait = waitingKey(d, { answer: answer === undefined ? answerPolicy : answer });
  if (wait) return { key: wait };
  const dl = deliveryOf(d, 'now', { now });
  if (dl.path === 'none') return { key: 'compose.p' };
  return dl.vars ? { key: dl.key, vars: dl.vars } : { key: dl.key };
}

/** The closed composer's words after its name: when a directive sent now would go, in few words (D84). */
export function closedWords(d, now) {
  const dl = deliveryOf(d, 'now', { now });
  return t('compose.short', { short: t(dl.short, dl.vars) });
}

/**
 * What the composer says when the next turn-end directive would go past the chain (`directives.chain`, the release
 * guard's: src/core/release.js), at the moment the human chooses when it goes (D80): from which one on they go after the
 * human's next prompt — the turn-end items that went out since the session's last human prompt (`claimedAt`, on the
 * tower's clock, against the transcript's `lastPromptTs`: the desk counts from when it saw that prompt) and those that
 * still wait, pending or held, ahead of it. A count the page makes itself, from the lite detail (the desk's own count is
 * not sent). With the chain at 0, that turn-end directives are off and held until the policy changes; with turn-end
 * delivery off (`directives.onStop` false: the hook asks for nothing at a turn end), that none goes until it changes,
 * whatever the chain. Null within the chain, or when the policy is not known (a tower without it in its health).
 * @param {{directives?:object[], lastPromptTs?:number|null}|null} d
 * @param {{chain?:number, onStop?:boolean}|null|undefined} policy the health's `directives`
 * The chain itself rides along (`chain`): the words say how many go per human prompt, whatever the session's state — when
 * the first one goes is the line on when it goes above (design-truth §2.6 H2).
 * @returns {{key:'compose.chain', n:number, chain:number}|{key:'compose.chain.off'}|{key:'compose.chain.onStop'}|null}
 */
export function chainNote(d, policy) {
  const chain = policy?.chain;
  if (!d || typeof policy?.onStop !== 'boolean') return null;
  if (policy.onStop === false) return { key: 'compose.chain.onStop' };
  if (!Number.isInteger(chain) || chain < 0) return null;
  if (chain === 0) return { key: 'compose.chain.off' };
  const since = typeof d.lastPromptTs === 'number' && Number.isFinite(d.lastPromptTs) ? d.lastPromptTs : 0;
  let ahead = 0;
  for (const x of Array.isArray(d.directives) ? d.directives : []) {
    if (x?.when !== 'turnEnd') continue;
    if (typeof x.claimedAt === 'number' && x.claimedAt >= since) ahead += 1;
    else if (x.status === 'pending' || x.status === 'held') ahead += 1;
  }
  return ahead >= chain ? { key: 'compose.chain', n: chain + 1, chain } : null;
}

/**
 * The composer line's words about waking (wakeNotes): that the session cannot be woken, its reason on hover; that waking
 * is off, and the policy key that turns it on, said whole; how many wakes went without a prompt, the whole warning on hover.
 */
function WakeNote({ note }) {
  if (note.kind === 'off') return html`<span class="muted wake-no wake-off"> · ${t(note.key)}</span>`;
  if (note.kind === 'streak') return html`<span class="muted wake-no wake-streak" title=${t(note.key, note.vars)}> · ${t('wake.streak.short', note.vars)}</span>`;
  return html`<span class="muted wake-no" title=${t(note.key, note.vars)}> · ${t('wake.no')}</span>`;
}

/**
 * The composer: a directive for this session — now (Send, Ctrl+Enter), at the turn end (Alt+Enter) or kept on hold —
 * and the items still at the desk under it. Closed, it is one line that opens it; `n` opens it from anywhere on the
 * deck (opener.current). Editing an item happens in this same field.
 * @param {{d:object, now:number, offline:boolean, onChanged:()=>void, opener?:{current:Function|null}, resume?:any, turnEnd?:object|null,
 *   answer?:object|null}} props
 *   resume: what to show when the session is not running (the resume line and its copy button) · turnEnd: the policy's
 *   `directives` as the tower's health says them (`{ chain, onStop }`: chainNote) · answer: the health's `answer` policy
 *   (composeLine, K8); left out, the one the page last read
 */
export function QuickCompose({ d, now, offline, onChanged, opener, resume, turnEnd = null, answer }) {
  const directives = Array.isArray(d.directives) ? d.directives : [];
  const waiting = directives.some((x) => OPEN.has(x.status));
  const [open, setOpen] = useDraft(`${d.id}/compose.open`, false);
  const [text, setText] = useDraft(`${d.id}/compose.text`, '');
  const [origin, setOrigin] = useDraft(`${d.id}/compose.origin`, 'typed');
  // The item being edited in the field: {id, rev, from: its words then, origin: the item's own, stash: what the field held before}.
  const [editing, setEditing] = useDraft(`${d.id}/compose.editing`, null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [, redraw] = useState(0);
  const field = useRef(null);
  const restored = useRef(open);       // open because a draft was waiting here, not because of a click just now
  const textRef = useRef(text);
  textRef.current = text;
  const originRef = useRef(origin);
  originRef.current = origin;
  const editRef = useRef(editing);
  editRef.current = editing;
  // Words of this session still on their way, sent from this composer or from one drawn before it (the human looked
  // at another session meanwhile): nothing is sent again until they are in.
  const out = sending.has(d.id);
  // Opened by the human's own click: what they type next belongs in the field, not to the page's shortcuts.
  // (A layout effect: focus moves with the render itself, before another key can arrive.) A composer that
  // comes back with its draft takes no focus: opening a session is not a request to type.
  useLayoutEffect(() => { if (open && !restored.current) field.current?.focus(); restored.current = false; }, [open]);
  useOpener(opener, () => { if (open) field.current?.focus(); else setOpen(true); });
  // Registered as the render that draws it is committed (a layout effect), so a save that comes back finds this field.
  useLayoutEffect(() => {
    const keep = (set, ref) => (v) => { ref.current = v; set(v); };
    const me = {
      text: () => textRef.current, origin: () => originRef.current, editing: () => editRef.current,
      setText: keep(setText, textRef), setOrigin: keep(setOrigin, originRef), setEditing: keep(setEditing, editRef),
      fail: setError, changed: onChanged, redraw: () => redraw((n) => n + 1),
      seed: (more, from) => {
        const was = textRef.current;
        me.setText(appended(was, more));
        me.setOrigin(originAfter(was, originRef.current, from));
        if (open) field.current?.focus(); else setOpen(true);
      },
    };
    composers.set(d.id, me);
    return () => { if (composers.get(d.id) === me) composers.delete(d.id); };
  });
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); onChanged(); return true; } catch (e) {
      setError(e instanceof ClipboardError ? t('nt.copy.failed') : t('compose.err', { why: refusalWords(e, d) }));
      onChanged(); return false;
    } finally { setBusy(false); }
  };
  const settle = () => { if (document.activeElement === document.body) field.current?.focus(); };
  // Send switches itself off while sending, and the focus falls to the page with it. Sent or refused, what the
  // human types next is a directive: the focus goes back to the field, unless they have put it somewhere else meanwhile.
  // Only the words that went out leave the field (afterSent), whichever composer of the session is on screen when they
  // are in: what was typed or put into it meanwhile (seedCompose: a memo, a snippet, the assisting session's answer)
  // stays.
  // The origin of the words saved in an edit goes with them: the desk keeps the less human of it and the item's own.
  // `how`: a button of the send row (composeActions) — whether it wakes the session, and with the question read (D93).
  const send = async (when, how = null) => {
    if (!text.trim() || busy || offline || sending.has(d.id)) return;
    const sent = text;
    const was = editing;
    const meanwhile = { origin: 'typed' };
    sending.set(d.id, meanwhile);
    setBusy(true); setError('');
    let done = false;
    try {
      if (was) await api.editDirective(d.id, was.id, { text: sent, rev: was.rev, ...(origin !== 'typed' ? { origin } : {}) });
      else await api.directive(d.id, sent, { when, ...(how?.wake ? { wake: true } : {}), ...(how?.ack ? { ack: true } : {}), ...(origin !== 'typed' ? { origin } : {}) });
      done = true;
    } catch (e) { fieldOf(d.id).fail(t('compose.err', { why: refusalWords(e, d) })); } finally {
      if (sending.get(d.id) === meanwhile) sending.delete(d.id);
      setBusy(false);
    }
    const f = fieldOf(d.id);
    const left = done && afterSent({ text: f.text(), origin: f.origin() }, sent, meanwhile.origin, was ? was.stash : null);
    if (left) { f.setText(left.text); f.setOrigin(left.origin); }
    if (done && was) f.setEditing(null);
    f.changed(); f.redraw();
    settle();
  };
  // The human's own move of the item being edited (to hold: the only one its line offers while it is edited, see Item)
  // is not a change made elsewhere: made at the revision the edit started from and answered with the words the edit
  // started from, the edit goes on at the answer's revision. A change made by anyone else, or one to the words, still
  // refuses the save as stale.
  const adopt = (x, now) => {
    const f = fieldOf(d.id);
    const e = f.editing();
    if (e && e.id === x.id && e.rev === x.rev && now?.id === x.id && now.text === e.from && Number.isInteger(now.rev)) f.setEditing({ ...e, rev: now.rev });
  };
  // An item edited in the field brings its own origin: words put into it are merged with that (originAfter), and the
  // line above the field says the result, as it does for a new directive.
  const onEdit = (x) => {
    setError('');
    const own = x.origin || 'typed';
    setEditing({ id: x.id, rev: x.rev, from: x.text, origin: own, stash: editing ? editing.stash : { text, origin } });
    setText(x.text); setOrigin(own);
    if (open) field.current?.focus(); else setOpen(true);
  };
  const stopEdit = () => { setText(editing.stash.text); setOrigin(editing.stash.origin); setEditing(null); field.current?.focus(); };
  // A field cleared to empty holds nothing from anywhere: what is typed into it next is the human's — or, for an item
  // being edited, as human as the item was (the desk never makes an item more human).
  const onInput = (e) => { setText(e.target.value); if (!e.target.value.trim()) setOrigin(editing ? editing.origin ?? 'typed' : 'typed'); };
  // The send row and what Ctrl+Enter does are the session's (web/js/delivery.js, D84): now, by waking where that is the
  // way; never past a question the human has to read first — the key then puts the focus on the button that says so.
  const actions = composeActions(d, { now });
  const keys = ctrlEnterOf(d);
  const onKey = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (editing) { send('now'); return; }
      if (keys.focus) { e.currentTarget.closest('.compose')?.querySelector(`.compose-send [data-act="${keys.focus}"]`)?.focus(); return; }
      const a = actions.find((x) => x.id === keys.send);
      send(a?.when ?? 'now', a);
    } else if (e.altKey && !editing) { e.preventDefault(); send('turnEnd'); }
  };
  const shown = itemsShown(directives);
  if (!open && !waiting && !editing) {
    const said = closedWords(d, now);
    return html`<button class="sheet compose-closed" title=${t('compose.h')} onClick=${() => setOpen(true)}><span>✎</span> <span class="compose-word">${t('compose.h')}</span><span class="muted"> — ${said}</span><kbd class="key-hint">n</kbd></button>`;
  }
  const off = busy || out || offline || !text.trim();
  // The field may hold more than a directive takes (a seed, a save that came back, a paste: none is cut). While it does,
  // one line under it, before Send, says by how much; Send still goes to the desk, whose refusal says it is too long.
  const over = overBy(text);
  // As the human chooses when it goes: a turn-end directive past the chain waits for their next prompt, and none goes
  // while turn-end delivery is off (not while an item is edited: its place in the queue is already its own).
  const chained = editing ? null : chainNote(d, turnEnd);
  // One line on when it goes, the same sentence every surface says (a long one is cut in the deck's strip: whole on hover).
  const line = composeLine(d, now, { answer });
  const lineText = t(line.key, line.vars);
  // What it adds about waking, at the line's end, kept whole where the line is cut (D80: no line is added; never in a
  // snapshot, whose rows carry no wake): the tower's judgement said (web/js/ledger.js wakeNotes).
  const note = isSnapshot ? null : wakeNotes(d);
  // A resting session: typed into the terminal it is open in (a second terminal on it can lose messages), or the
  // resume command when it is closed, headless or not known; nothing more when waking it is the way.
  const aid = resumeAid(d);
  return html`<section class="sheet compose">
    <h2>${t('compose.h')}</h2>
    <p title=${lineText} class=${cx(note && 'compose-line')}>${note ? html`<span class="compose-said">${lineText}</span><${WakeNote} note=${note} />` : lineText}</p>
    ${!d.hooked && html`<p style="color:var(--hold-ink)">${t('compose.nohook')}</p>`}
    ${aid === 'open' && html`<p class="compose-open">${t('compose.idle')}</p>`}
    ${aid === 'resume' && resume}
    ${editing && html`<p class="compose-editing" role="status">${t('nt.edit.h')}</p>`}
    ${origin !== 'typed' && text.trim() && html`<p class="muted compose-origin">${t('nt.draft.from', { from: tOr(`item.origin.${origin}`, origin) })}</p>`}
    <${HiddenNote} text=${text} cls="compose-hidden" />
    <div class="compose-write">
    <textarea ref=${field} placeholder=${t('compose.ph')} aria-label=${t('compose.h')} value=${text} onInput=${onInput} onKeyDown=${onKey}></textarea>
    ${over > 0 && html`<p class="compose-over" role="status" data-over=${over}>${t('nt.compose.over', { over: count(over), limit: count(DIRECTIVE_MAX) })}</p>`}
    <div class="row compose-send">
      ${editing ? html`<button class="btn is-primary" disabled=${off} onClick=${() => send('now')}>${t('nt.edit.save')}</button>
          <button class="btn compose-stop" disabled=${busy || out} onClick=${stopEdit}>${t('nt.edit.stop')}</button>`
        : html`${actions.map((a) => html`<button key=${a.id} class=${cx('btn', a.primary && 'is-primary', SEND_CLASS[a.id])} data-act=${a.id} disabled=${off} title=${t(a.title, a.vars)} onClick=${() => send(a.when, a)}>${t(a.label)}</button>`)}
          <span class="muted compose-keys">${t(keys.hint)}</span>`}
    </div>
    </div>
    ${chained && html`<p class="muted compose-chain" role="status">${t(chained.key, chained)}</p>`}
    ${(offline || error) && html`<div class="row compose-notes">${offline && html`<span class="form-error">${t('offline.held')}</span>`}${error && html`<span class="form-error" role="alert">${error}</span>`}</div>`}
    ${shown.length > 0 && html`<${Queue} shown=${shown} d=${d} now=${now} off=${busy || out || offline || isSnapshot} run=${run} onEdit=${onEdit} adopt=${adopt} editingId=${editing?.id ?? null} />`}
  </section>`;
}

// What each session's memo field writes to, for as long as the page lives (memory only): {text, slot (`saved`: the words
// of it the tower has), saving, waiting,
// ui: the card on screen, left: words a save could not keep because their memo was deleted elsewhere}. A card is drawn
// anew for every session opened, and a save still out when the human looked at another session must find, when it
// comes back, the field it was typed in — not make a second memo from the next words.
const memoFields = new Map();
function memoField(id) {
  let f = memoFields.get(id);
  if (!f) {
    f = { text: drafts.get(`${id}/memo.text`) ?? '', slot: { bound: drafts.get(`${id}/memo.bound`) ?? null }, saving: false, waiting: [], ui: null, left: null };
    memoFields.set(id, f);
  }
  return f;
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
  // What the field writes to is a slot: {bound} — the memo, once it has one. Choosing another memo or a new one gives the
  // field a new slot; a save carries the slot its words were typed in, so a save that comes back after the human moved
  // on still writes to that memo and never binds the field again. Saves go one at a time; the words of each slot that
  // were typed meanwhile wait (`waiting`) and go after it. All of it is the session's (memoField), not this card's: a
  // save that comes back after the card was drawn anew tells the card on screen (`ui`).
  const live = useRef(null);
  if (!live.current) live.current = memoField(d.id);
  live.current.text = text;
  // idle · typing · saving · saved · failed · stale · gone (the memo was deleted elsewhere: the slot says so)
  const [state, setState] = useState(() => (live.current.saving ? 'saving' : 'idle'));
  const [error, setError] = useState('');
  const [, redraw] = useState(0);
  const field = useRef(null);
  const timer = useRef(null);
  const load = () => { if (!isSnapshot) api.memos(d.id).then((r) => setMemos(Array.isArray(r) ? r : r?.memos ?? []), () => setMemos((m) => m ?? [])); };
  live.current.ui = { setState, setBound, setError, load, redraw: () => redraw((n) => n + 1) };
  useEffect(load, [d.id]);
  useEffect(() => { if (news && news.scope === d.id) load(); }, [news?.n]);
  useOpener(opener, () => field.current?.focus());
  /**
   * Writes one slot's words to its memo: the first save makes the memo, the next ones change it at the revision last
   * saved. What it says goes to the card on screen when it comes back (`ui`), which may not be the one that sent it.
   */
  const write = async ({ body, slot }) => {
    const l = live.current;
    const here = () => l.slot === slot;                     // the field still writes to this memo
    if (slot.dropped || slot.gone) return undefined;        // the human deleted that memo, or it was deleted elsewhere: its words wait for the human
    if (here()) l.ui.setState('saving');
    try {
      const at = slot.bound;
      const m = at ? await api.editMemo(d.id, at.id, { text: body, rev: at.rev }) : await api.memo(d.id, body);
      slot.bound = { id: m.id, rev: m.rev };
      slot.saved = body;
      if (here()) { l.ui.setBound(slot.bound); l.ui.setState(l.text === body ? 'saved' : 'typing'); l.ui.setError(''); }
    } catch (e) {
      // Deleted here meanwhile (drop): its words go with it, and there is nothing to say. Deleted elsewhere (404, another
      // tab or a terminal): not made again by itself. Still the field's memo: the words stay in the field, and the card
      // says so and offers to keep them as a new memo. One the field has moved on from: the card says its words were not
      // saved, and offers the same.
      if (slot.dropped) return l.ui.load();
      if (e.status === 404 && slot.bound) {
        slot.bound = null; slot.saved = null;
        if (here()) { slot.gone = true; l.ui.setBound(null); l.ui.setState('gone'); } else { l.left = body; l.ui.redraw(); }
      } else if (!here()) l.ui.setError(t('nt.memo.left', { why: explain(e) }));
      else if (e.code === 'stale') l.ui.setState('stale');
      else { l.ui.setState('failed'); l.ui.setError(explain(e)); }
    }
    return l.ui.load();
  };
  /** Saves what the field holds, to the memo the field writes to now. */
  const save = async () => {
    clearTimeout(timer.current); timer.current = null;
    const l = live.current;
    const job = { body: l.text, slot: l.slot };
    if (!job.body.trim()) { if (!l.saving) l.ui.setState('idle'); return; }
    l.waiting = [...l.waiting.filter((w) => w.slot !== job.slot), job];
    if (l.saving) return;
    l.saving = true;
    try { while (l.waiting.length) await write(l.waiting.shift()); } finally { l.saving = false; }
  };
  // Leaving the card (another session, the card folded) saves what was still waiting for its moment.
  useEffect(() => () => { if (timer.current) save(); }, [d.id]);
  if (isSnapshot) return html`<p class="muted">${t('pg.notes.snapshot')}</p>`;
  const shown = live.current.slot.gone ? 'gone' : state;
  const onInput = (e) => {
    setText(e.target.value);
    live.current.text = e.target.value;
    if (shown === 'stale' || shown === 'gone') return;           // the human decides first: theirs or the changed one, kept or not
    setState('typing');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, MEMO_SAVE_MS);
  };
  /** The field writes to another memo (or a new one: null) from now on, holding `words`. What waited for its moment is saved first, to the memo it was typed for. */
  const bindTo = (b, words, now) => {
    if (timer.current) save();
    live.current.slot = { bound: b, saved: words }; setBound(b);
    live.current.text = words; setText(words); setState(now); setError('');
  };
  // The field's memo was deleted elsewhere and the field holds words saved nowhere: nothing replaces them in the field
  // ("새 메모", another memo's "고치기") until the human keeps them as a memo of their own or lets them go.
  const held = shown === 'gone' && !!text.trim();
  const fresh = (memos ?? []).find((m) => m.id === bound?.id) ?? null;
  // The same memo at its changed revision: the field stays where it is.
  const mine = () => { const f = fresh; if (!f) return; const b = { id: f.id, rev: f.rev }; live.current.slot.bound = b; setBound(b); setState('typing'); save(); };
  const theirs = () => { const f = fresh; if (!f) return; const b = { id: f.id, rev: f.rev }; live.current.slot.bound = b; live.current.slot.saved = f.text; setBound(b); live.current.text = f.text; setText(f.text); setState('saved'); };
  const begin = () => { if (held) return; bindTo(null, '', 'idle'); field.current?.focus(); };
  // The field's memo was deleted elsewhere: what it holds becomes a memo of its own, on the human's click — or, on the
  // human's click too, it is let go and the field is a new memo.
  const keep = () => { live.current.slot.gone = false; setState('typing'); save(); field.current?.focus(); };
  const discard = () => { bindTo(null, '', 'idle'); field.current?.focus(); };
  // Words a save could not keep (their memo was deleted elsewhere after the field moved on): a memo of their own, or let go.
  const keepLeft = () => { const body = live.current.left; live.current.left = null; act(() => api.memo(d.id, body)); };
  const letGo = () => { live.current.left = null; redraw((n) => n + 1); };
  const edit = (m) => {
    if (held) return;
    if (m.text.length > MEMO_MAX) { setError(t('nt.memo.clipped')); return; }
    bindTo({ id: m.id, rev: m.rev }, m.text, 'saved');
    field.current?.focus();
  };
  const act = async (work, why = explain) => { setError(''); try { await work(); } catch (e) { setError(why(e)); } finally { load(); } };
  // Deleting the memo the field writes to: what waited to be saved to it is let go with it.
  const drop = (m) => act(async () => {
    const slot = live.current.slot;
    const mineToo = slot.bound?.id === m.id;
    if (mineToo) { clearTimeout(timer.current); timer.current = null; slot.dropped = true; live.current.waiting = live.current.waiting.filter((w) => w.slot !== slot); }
    try { await api.dropMemo(d.id, m.id, m.rev); } catch (e) { if (mineToo) { slot.dropped = false; save(); } throw e; }
    if (mineToo && live.current.slot === slot) bindTo(null, '', 'idle');
  });
  const confirm = (m) => act(() => api.editMemo(d.id, m.id, { rev: m.rev }));
  const toPool = (m) => act(() => api.poolAdd(m.text.slice(0, DIRECTIVE_MAX), { origin: 'memo' }), poolRefusal);
  const list = (memos ?? []).slice(-MEMOS_SHOWN);
  const words = { typing: t('nt.memo.typing'), saving: t('nt.memo.saving'), saved: t('nt.memo.saved'), failed: t('nt.memo.failed', { why: error }), stale: t('nt.memo.stale'), gone: t('nt.memo.gone') };
  const alarm = shown === 'failed' || shown === 'stale' || shown === 'gone';
  return html`<div class="notes">
    <p class="memo-label"><b>${t('memo.label')}</b></p>
    <textarea ref=${field} class="memo-field" rows="3" placeholder=${t('pg.notes.ph')} aria-label=${t('memo.label')} value=${text} maxlength=${MEMO_MAX} onInput=${onInput}></textarea>
    <${HiddenNote} text=${text} cls="memo-hidden" />
    <div class="row memo-row">
      <span class=${cx('memo-state', alarm ? 'form-error' : 'muted')} data-state=${shown} role=${alarm ? 'alert' : 'status'}>${words[shown] ?? ''}</span>
      ${shown === 'stale' && fresh && html`<button class="linkish" data-act="mine" onClick=${mine}>${t('nt.memo.mine')}</button><button class="linkish" data-act="theirs" onClick=${theirs}>${t('nt.memo.theirs')}</button>`}
      ${shown === 'gone' && html`<button class="linkish" data-act="keep" disabled=${offline || !text.trim()} onClick=${keep}>${t('nt.memo.keep')}</button>`}
      ${held && html`<button class="linkish" data-act="discard" onClick=${discard}>${t('nt.memo.letGo')}</button>`}
      ${(bound || shown === 'gone') && html`<button class="linkish memo-new" disabled=${held} title=${held ? t('nt.memo.goneWait') : undefined} onClick=${begin}>${t('nt.memo.new')}</button>`}
    </div>
    ${held && html`<p class="muted memo-wait">${t('nt.memo.goneWait')}</p>`}
    ${error && shown !== 'failed' && html`<p class="form-error">${error}</p>`}
    ${live.current.left && html`<p class="form-error memo-left" role="alert">${t('nt.memo.goneLeft')}
      <button class="linkish" data-act="keep-left" disabled=${offline} onClick=${keepLeft}>${t('nt.memo.keep')}</button>
      <button class="linkish" data-act="let-go" onClick=${letGo}>${t('nt.memo.letGo')}</button></p>`}
    ${memos && memos.length > 0 && html`<ul class="memo-list">${list.map((m) => html`<li key=${m.id} data-memo=${m.id} class=${cx(bound?.id === m.id && 'is-bound')}>
      <span class="body" translate=${false}>${marked(m.text)}</span>
      <span class="muted">${ago(m.at, now)}</span>
      ${m.fromDisk && html`<span class="muted from-disk">${t('item.fromDisk')}</span><button class="linkish" disabled=${offline} onClick=${() => confirm(m)}>${t('nt.memo.confirm')}</button>`}
      ${bound?.id !== m.id && html`<button class="linkish" data-act="edit" disabled=${offline || held} title=${held ? t('nt.memo.goneWait') : undefined} onClick=${() => edit(m)}>${t('act.edit')}</button>`}
      <button class="linkish" data-act="compose" onClick=${() => seedCompose(d.id, m.text, 'memo')}>${t('nt.memo.toCompose')}</button>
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
 * Why a write of the pool failed. One that got no answer may have gone through: a second press would make a second draft, or
 * give a session a snippet twice, so the words say where to look first.
 */
export const poolRefusal = (e) => (e?.status === 0 ? t('nt.pool.unanswered') : explain(e));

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
  // (A pool that could not be read does not take the place of why the write before it failed.)
  const load = () => api.pool().then((r) => { setItems(poolOf(r)); }, (e) => { setItems((x) => x ?? []); setError((x) => x || explain(e)); });
  useEffect(() => { if (items !== null) load(); }, [news]);
  if (isSnapshot || !d) return null;
  if (items === null) return html`<div class="pool-card"><button class="linkish pool-open" disabled=${offline} onClick=${load}>${t('nt.pool.open')}</button></div>`;
  const assign = async (p, when) => {
    setBusy(true); setError('');
    try { await api.poolAssign(p.id, d.id, when, p.rev); } catch (e) { setError(poolRefusal(e)); } finally { setBusy(false); load(); }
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

/** A session's name for a list: its one name, the label and the project second. */
const sessionName = (s) => nameText(s) || s.id.slice(0, 8);
/** A sentence of the interface with a session's name in it, the name drawn with its marks (`{who}` in the template). */
const naming = (key, who) => t(key).split('{who}').flatMap((piece, i) => (i ? [html`<span translate=${false}>${marked(who)}</span>`, piece] : [piece]));

// The pool's board on screen, to be drawn again when something of it in the drafts changes: there is one at a time, and it
// may not be the one a save was sent from (the human looked at a session meanwhile).
let drawPool = null;
/** Keeps something the human has on the pool's board among the drafts (nothing: it goes); `next` may be made from what is kept. */
function keepPool(key, next) {
  const value = typeof next === 'function' ? next(drafts.get(key) ?? null) : next;
  if (value) drafts.set(key, value); else drafts.delete(key);
  drawPool?.();
}

/**
 * The prompt pool on the briefing: drafts for any session. A draft is added (a snippet stays in the pool when used),
 * changed, deleted, and given to a session at the delivery time chosen — never sent by itself.
 * @param {{sessions:object[], offline:boolean, news?:number}} props news: how many "pool" frames the stream has carried
 */
export function PoolBoard({ sessions, offline, news = 0 }) {
  const [items, setItems] = useState(null);
  // What the human is writing is kept while the briefing is away, and read as the board is drawn (keepPool).
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const draw = () => redraw((n) => n + 1);
    drawPool = draw;
    return () => {
      if (drawPool === draw) drawPool = null;
      // A refusal said on this board was read here: it stays as long as the briefing does (another language draws the
      // board anew). One that comes while the human is away is kept for their return.
      if (currentRoute().view !== 'home') drafts.delete('pool.refused');
    };
  }, []);
  const text = drafts.get('pool.text') ?? '';
  const setText = (next) => keepPool('pool.text', next);
  const snippet = drafts.get('pool.snippet') === true;
  const setSnippet = (next) => keepPool('pool.snippet', next);
  // A write of this board's on its way, and what refused the last one: kept as the words are, so that the human who looked
  // at a session meanwhile does not send the same words twice, and is told.
  // (The draft's id while it is one's edit that is being saved, and true for any other.)
  const busy = !!drafts.get('pool.busy');
  const setBusy = (next) => keepPool('pool.busy', next);
  const refused = drafts.get('pool.refused') ?? null;
  const setRefused = (next) => keepPool('pool.refused', next);
  const [failed, setError] = useState('');       // the pool could not be read, or words not copied
  // (A write that got no answer is said before a pool that could not be read: it holds what to look at before another press.)
  const why = refused ? poolRefusal(refused) : '';
  const error = refused?.status === 0 ? why : failed || why;
  const [note, setNote] = useState('');
  const [to, setTo] = useState({});              // draft id → session id
  const [when, setWhen] = useState({});          // draft id → delivery time
  // The draft being edited: {id, text, rev: the revision the human started from, from: its words then, origin and snippet:
  // the draft's own, stale: a change made elsewhere refused the save, unsure: what its save was last refused with, once one
  // got no answer and may have gone in, copied: its words were copied after it was gone}.
  const editing = drafts.get('pool.editing') ?? null;
  const setEditing = (next) => keepPool('pool.editing', next);
  const startEdit = (p) => setEditing({ id: p.id, text: p.text, rev: p.rev, from: p.text, origin: p.origin, snippet: p.snippet === true });
  // An edit whose save may have gone in did so when the draft, changed since the edit started, holds the words in the field:
  // it closes, and what the save was refused with goes.
  const wentIn = (list) => {
    const e = drafts.get('pool.editing');
    if (!e?.unsure || !list.some((p) => p.id === e.id && p.rev > e.rev && p.text === e.text)) return;
    setRefused((x) => (x === e.unsure ? null : x));
    setEditing(null);
  };
  const load = () => api.pool().then((r) => { setItems(poolOf(r)); wentIn(poolOf(r)); }, (e) => { setItems((x) => x ?? []); setError(explain(e)); });
  useEffect(() => { if (!isSnapshot) load(); }, [news]);
  if (isSnapshot) return null;
  const begin = (what = true) => { setBusy(what); setRefused(null); setError(''); setNote(''); };
  const run = async (work, said = '') => {
    begin();
    try { await work(); if (said) setNote(said); return true; } catch (e) { setRefused(e); return false; } finally { setBusy(false); load(); }
  };
  // Typed on while it was being added: the new words stay in the field, and so does the snippet box.
  const add = async () => { const sent = text; if (await run(() => api.poolAdd(sent, { snippet })) && (drafts.get('pool.text') ?? '') === sent) { setText(''); setSnippet(false); } };
  // A draft being edited is not given to a session: the desk would send its stored words, not the ones in the field.
  const assign = (p) => {
    const sid = poolChoice(to[p.id], folders).session;
    const s = sessions.find((x) => x.id === sid);
    if (!s || editing?.id === p.id) return;
    run(() => api.poolAssign(p.id, sid, when[p.id] ?? 'now', p.rev), naming('nt.pool.sent', sessionName(s)));
  };
  // A change is saved at the revision the human started from: one made elsewhere meanwhile refuses it (`stale`), the
  // words stay in the field, and the changed draft is shown beside them — keep mine (at its revision) or take it. The
  // answer closes the edit it was sent from, not another draft's opened since; one typed on since goes on from what was
  // saved. Given up while its save is out, the draft is not opened again until the answer: its words on the board are the
  // ones from before the save.
  const saveEdit = async (rev) => {
    const e = editing;
    begin(e.id);
    try {
      const now = await api.poolEdit(e.id, { text: e.text, rev });
      setEditing((x) => (x === e ? null : x && x.id === e.id && x.rev === e.rev && Number.isInteger(now?.rev) ? { ...x, rev: now.rev, from: e.text, stale: false } : x));
    } catch (err) {
      setRefused(err);
      setEditing((x) => (x && x.id === e.id ? { ...x, stale: x.stale || err.code === 'stale', unsure: err.status === 0 || x.unsure ? err : null } : x));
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
  // The draft being edited is gone from the pool (deleted, or given to a session, elsewhere): the words stay in a field
  // of their own, the board says why, and the human saves them as a new draft — as the draft was: its origin and
  // whether it was a snippet — or copies them.
  const gone = editing && items !== null && !list.some((x) => x.id === editing.id);
  const readd = async () => {
    const e = editing;
    const kept = { snippet: e.snippet === true, ...(e.origin && e.origin !== 'typed' ? { origin: e.origin } : {}) };
    if (await run(() => api.poolAdd(e.text, kept))) setEditing((x) => (x === e ? null : x));
  };
  const copyGone = async () => {
    const e = editing;
    setError(''); setRefused(null);
    try { await navigator.clipboard.writeText(e.text); setEditing((x) => (x === e ? { ...x, copied: true } : x)); } catch { setError(t('nt.copy.failed')); }
  };
  // A new session in a folder of the fleet's, through a deep link with the draft filled in (D89, design-truth §8.4): offered
  // only where a link may stand — the one predicate the deck's reopen link asks (web/js/deeplink.js launchWhy) —, and
  // otherwise not at all (no line is added: D80). The draft stays in the pool; Enter is the human's, in the terminal.
  const here = launchHere;
  const folders = !isSnapshot && here && launchWhy(here.launch, { sameComputer: here.sameComputer === true, platform: here.platform ?? null }) === null ? poolFolders(sessions) : [];
  const doubt = here?.launch?.handler === 'unknown' ? ` — ${t('launch.unknown')}` : '';
  const folderOf = (p) => poolChoice(to[p.id], folders).folder;
  const launchFor = (p, cwd) => {
    const link = newSessionLink(cwd, p.text);
    return link.url ? html`<a class="btn is-small pool-launch" href=${link.url} title=${`${t('launch.new.tip')}${doubt}`}>${t('launch.new')}</a>`
      : html`<span class="muted launch-no" title=${t(link.key, link.vars)}>${t('launch.no')}</span>`;
  };
  // The row being edited stays on the board even when newer drafts push it past the ones shown.
  const shown = list.slice(0, POOL_SHOWN);
  const far = editing && !gone && !shown.some((x) => x.id === editing.id) ? list.find((x) => x.id === editing.id) : null;
  if (far) shown.push(far);
  // An empty pool with nothing being written is one line: its name, the field and the add button side by side. It
  // opens to the whole composer as soon as anything is written, edited or said.
  const empty = items !== null && !list.length && !text && !gone && !error && !note;
  return html`<section class=${cx('sheet pool-board', empty && 'is-empty')} aria-label=${t('pool.label')}>
    <div class="section-head"><h2>${t('pool.label')}</h2><span class="muted">${t('pool.snippet')}</span></div>
    <textarea class="pool-field" rows="2" placeholder=${t('nt.pool.ph')} aria-label=${t('nt.pool.ph')} value=${text} maxlength=${DIRECTIVE_MAX} onInput=${(e) => setText(e.target.value)}></textarea>
    <${HiddenNote} text=${text} cls="pool-hidden" />
    <div class="row">
      <label class="muted"><input type="checkbox" class="pool-snippet" checked=${snippet} onChange=${(e) => setSnippet(e.target.checked)} /> ${t('pool.snippet')}</label>
      <button class="btn is-small pool-add" disabled=${busy || offline || !text.trim()} onClick=${add}>${t('nt.pool.add')}</button>
    </div>
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    ${note && html`<p class="muted" role="status">${note}</p>`}
    ${gone && html`<div class="pool-gone">
      <p class="form-error" role="alert">${t('nt.pool.gone')}</p>
      <textarea class="pool-edit" rows="3" aria-label=${t('act.edit')} value=${editing.text} maxlength=${DIRECTIVE_MAX} onInput=${(e) => setEditing({ ...editing, text: e.target.value, copied: false })}></textarea>
      <${HiddenNote} text=${editing.text} cls="pool-hidden" />
      <div class="row">
        <button class="linkish" data-act="readd" disabled=${busy || offline || !editing.text.trim()} onClick=${readd}>${t('nt.pool.readd')}</button>
        <button class="linkish" data-act="copy" disabled=${!editing.text} onClick=${copyGone}>${t('nt.pool.copy')}</button>
        <button class="linkish" data-act="stop" onClick=${() => setEditing(null)}>${t('act.cancel')}</button>
        ${editing.copied && html`<span class="muted">${t('nt.pool.copied')}</span>`}
      </div>
    </div>`}
    ${items && items.length === 0 && !empty && html`<p class="muted">${t('pool.empty')}</p>`}
    ${list.length > 0 && html`<ul class="pool-list">${shown.map((p) => html`<li key=${p.id} data-pool=${p.id}>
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
        <select class="pool-to" aria-label=${t('nt.pool.to')} value=${poolChoice(to[p.id], folders).value} disabled=${editing?.id === p.id} title=${editing?.id === p.id ? t('nt.pool.editing') : undefined} onChange=${(e) => setTo({ ...to, [p.id]: e.target.value })}>
          <option value="">${t('nt.pool.pick')}</option>
          ${sessions.map((s) => html`<option value=${s.id} key=${s.id}>${legibleText(sessionName(s))}</option>`)}
          ${folders.length > 0 && html`<optgroup label=${t('launch.group')}>${folders.map((cwd) => html`<option value=${FOLDER + cwd} key=${FOLDER + cwd}>${legibleText(cwd)}</option>`)}</optgroup>`}
        </select>
        <select class="pool-when" aria-label=${t('nt.pool.when')} value=${when[p.id] ?? 'now'} disabled=${editing?.id === p.id || folderOf(p) !== null} title=${editing?.id === p.id ? t('nt.pool.editing') : undefined} onChange=${(e) => setWhen({ ...when, [p.id]: e.target.value })}>
          ${WHEN.map((w) => html`<option value=${w}>${t(`item.when.${w}`)}</option>`)}
        </select>
        ${folderOf(p) !== null && editing?.id !== p.id ? launchFor(p, folderOf(p))
          : html`<button class="btn is-small pool-assign" disabled=${busy || offline || !poolChoice(to[p.id], folders).session || editing?.id === p.id} title=${editing?.id === p.id ? t('nt.pool.editing') : undefined} onClick=${() => assign(p)}>${t('pool.assign')}</button>`}
        ${editing?.id !== p.id && html`<button class="linkish" data-act="edit" disabled=${offline || drafts.get('pool.busy') === p.id} title=${drafts.get('pool.busy') === p.id ? t('nt.memo.saving') : undefined} onClick=${() => startEdit(p)}>${t('act.edit')}</button>`}
        <button class="linkish" data-act="snippet" disabled=${busy || offline} onClick=${() => toggle(p)}>${p.snippet ? `− ${t('nt.pool.snippetMark')}` : `+ ${t('nt.pool.snippetMark')}`}</button>
        <button class="linkish" data-act="drop" disabled=${busy || offline || editing?.id === p.id} title=${editing?.id === p.id ? t('nt.pool.editing') : undefined} onClick=${() => run(() => api.poolDrop(p.id, p.rev))}>${t('nt.pool.drop')}</button>
      </span></li>`)}</ul>`}
    ${list.length > shown.length && html`<p class="muted">${t('nt.pool.more', { n: list.length - shown.length })}</p>`}
  </section>`;
}

/**
 * The words that ask a session to run a check again on its own, for a check whose result the record does not say.
 * The command is written with each hidden character as its code point, and cut to a line's worth.
 */
export function recheckText(cmd) {
  return t('nt.recheck', { cmd: legibleText(String(cmd ?? '')).slice(0, 400) });
}
