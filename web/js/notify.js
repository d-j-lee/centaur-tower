// Desktop notifications: off until the human turns them on — in the connection sheet, or with the briefing's button
// while a session waits and the browser was never asked (D80; the human can close that line in this browser): the only
// places the browser is asked for permission, each on the human's click. Then, while this tab is hidden, a session that starts waiting for the human — a
// level-3 signal of the board — is told once, with its name and the signal's words only (no prompt, command or answer
// text), and where a need the tower cannot answer is answered (notifyBody), with the face of the session that calls where
// faces are on (D96, notifyOptions). A notification is not presence: a hidden tab does not tell the tower it watches —
// unless the policy counts a hidden tab with notifications on as watching (gate.waitForNotified, D90: presenceOf), and
// then an approval request says the time it waits in the tower — as a request waiting at the band does (D91, C6).
// Every browser API is read inside a function: the page's modules are also imported in Node (test/unit).
import { html, store, useState } from './lib.js';
import { t } from './i18n.js';
import { sessionHash } from './route.js';
import { nameText } from './rack.js';

const KEY = 'centaur.notify';
/** The briefing's line that says notifications are off, closed by the human in this browser (D80). */
const LINE_KEY = 'centaur.notify.line';
/** The most needs this page remembers having seen (a key per session and signal). */
const SEEN_MAX = 500;

/** The human's choice, as this browser keeps it. */
function notifySettings() {
  return { enabled: store(KEY) === '1' };
}

/**
 * What this browser allows: 'none' (no Notification API), 'insecure' (not a secure context), 'denied' (blocked for this
 * address), 'default' (not asked yet) or 'granted'.
 */
export function notifyAvailability() {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return 'none';
  if (window.isSecureContext === false) return 'insecure';
  const p = window.Notification.permission;
  return p === 'granted' || p === 'denied' ? p : 'default';
}

/** Whether notifications are on — the human's choice in this browser, and the browser allows them — and what it allows. */
export function notifyState() {
  const can = notifyAvailability();
  return { on: notifySettings().enabled && can === 'granted', can };
}

/** Whether the human closed, in this browser, the briefing's line that says notifications are off: it stays closed here. */
export function notifyLineClosed() {
  return store(LINE_KEY) === 'closed';
}

/** Closes that line in this browser (where storage is refused, store() says nothing and the page closes it for now). */
export function closeNotifyLine() {
  store(LINE_KEY, 'closed');
}

/**
 * Turns notifications on or off. Turning them on asks the browser for permission if it was never asked: this is the
 * only place that asks. @returns {Promise<string>} the availability afterwards
 */
export async function setNotify(on) {
  if (!on) { store(KEY, '0'); return notifyAvailability(); }
  let now = notifyAvailability();
  if (now === 'default') {
    try { await window.Notification.requestPermission(); } catch { /* the browser said nothing */ }
    now = notifyAvailability();
  }
  store(KEY, now === 'granted' ? '1' : '0');
  return now;
}

/**
 * The needs of the board that were not there before: every level-3 signal of every session, by session and signal — and
 * by the request the hook holds at the tower's band (the row's `answering`, D91), when there is one: a question the board
 * shows before the desk's record of it reached the board is told again once that record comes, in the words of a request
 * waiting in the tower (notifyBody, C6); its notification replaces the older under the session's tag. With nothing at the
 * band the key is as it always was. A need told with a band request also counts as seen without it, so the request ending
 * while the need stays (answered at the band before the transcript says so) tells nothing stale again (K6).
 * Pure. With no earlier set (the first board this page reads) nothing is new: only what starts while the page is open
 * is told.
 * @param {Set<string>|null} prev the keys seen so far
 * @param {object[]} sessions the overview's rows
 * @returns {{seen:Set<string>, fresh:Array<{s:object, a:object}>}}
 */
export function freshNeeds(prev, sessions) {
  const seen = new Set();
  const fresh = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const band = s?.answering && typeof s.answering === 'object' && typeof s.answering.id === 'string' && s.answering.id ? `:${s.answering.id}` : '';
    for (const a of Array.isArray(s?.attention) ? s.attention : []) {
      if (!a || a.level < 3) continue;
      const key = `${s.id}:${a.code}${band}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // The need itself is seen too: when the band request ends with the need unchanged, its plain key is not new (K6).
      if (band) seen.add(`${s.id}:${a.code}`);
      if (prev && !prev.has(key)) fresh.push({ s, a });
    }
  }
  return { seen: seen.size > SEEN_MAX ? new Set([...seen].slice(-SEEN_MAX)) : seen, fresh };
}

/** The needs the tower cannot answer (D2): the session's own question, plan, permission, wait for input or MCP input (D86). */
const ANSWERED_THERE = new Set(['question', 'plan', 'permission', 'waiting', 'elicitation']);
/**
 * A permission prompt that started this close to the moment the tower gave an approval request back to the terminal because
 * nobody watched (the row's `gaveBackAt`) is that request, asked there (H9).
 */
const GAVE_BACK_MS = 10_000;
/** How often, at most, a hidden tab with notifications on tells the tower it watches (D90; its timers are slowed besides). */
export const HIDDEN_PRESENCE_MS = 30_000;
/** The kinds a request waits at the band in (the row's `answering`, D91), each in a word (explicit: no key is built). */
const AT_BAND = { question: 'ans.kind.question', plan: 'ans.kind.plan', permission: 'ans.kind.permission' };
/** The needs a request at the band can be raised as: the session's own, or the tower's approval while the desk holds it. */
const BAND_NEEDS = new Set([...ANSWERED_THERE, 'approval']);

/**
 * A notification's words: the signal's (no prompt, command or answer text) and, for a need only the session can take, a
 * constant tail that says it is answered there — not on the page the notification opens (D80) —: for a headless session
 * (`claude -p`), that there is nowhere to answer it, as its composer says (notes.js waitingKey); for a permission prompt
 * that is the approval the tower gave back because nobody watched it (its row's `gaveBackAt` within GAVE_BACK_MS of the
 * wait's start), that nobody watched and the answer is in that session (H9). The tower's own approval is decided on that
 * page: while a hidden tab with notifications counts as watching (`gate.waitForNotified`, D90) it waits there for the
 * gate's time, and the words say so and how long. A question, a plan or a permission check the hook holds at the tower's
 * band (the row's `answering`, D91) is answered there too: its words say it waits in the tower, its kind and for how long
 * (`answer.timeoutSec`, C6) — and only the signal's words when the time is not known, never a tail that says elsewhere.
 * @param {{code:string}} a @param {{headless?:boolean, gaveBackAt?:number|null, status?:{since?:number}, answering?:{kind?:string}|null}|null} [s] the session's row
 * @param {{gate?:{waitForNotified?:boolean, timeoutSec?:number}|null, answer?:{timeoutSec?:number}|null}} [o] gate, answer: the
 *   policies as the tower's health says them
 * @returns {string}
 */
export function notifyBody(a, s = null, { gate = null, answer = null } = {}) {
  const band = s?.answering && typeof s.answering === 'object' && Object.hasOwn(AT_BAND, s.answering.kind ?? '') ? s.answering.kind : null;
  if (band && BAND_NEEDS.has(a.code)) {
    if (!Number.isFinite(answer?.timeoutSec)) return t(`sig.${a.code}`, a);
    return t('nf.answer.request', { who: nameText(s) || String(s?.id ?? '').slice(0, 8), what: t(AT_BAND[band]), s: Math.round(answer.timeoutSec) });
  }
  if (a.code === 'approval' && gate?.waitForNotified === true && Number.isFinite(gate.timeoutSec)) {
    return t('nf.approval', { who: nameText(s) || String(s?.id ?? '').slice(0, 8), s: Math.round(gate.timeoutSec) });
  }
  const words = t(`sig.${a.code}`, a);
  if (!ANSWERED_THERE.has(a.code)) return words;
  if (s?.headless === true) return `${words} · ${t('nf.answer.headless')}`;
  const back = s?.gaveBackAt;
  const since = s?.status?.since;
  if (a.code === 'permission' && Number.isFinite(back) && Number.isFinite(since) && Math.abs(since - back) <= GAVE_BACK_MS) return `${words} · ${t('nf.answer.unwatched')}`;
  return `${words} · ${t('nf.answer')}`;
}

/**
 * What this tab tells the tower about itself at a beat (D90): a visible tab, that the human watches (`{}`); a hidden one,
 * nothing — unless the policy counts a hidden tab with notifications on as watching (`gate.waitForNotified`, from the
 * health) and this tab has them on (notifyState().on): then `{hidden:true, notify:true}`, at most every HIDDEN_PRESENCE_MS
 * after the last time it said so (`lastHidden`). Null: say nothing now.
 * @param {{visible:boolean, gate?:{waitForNotified?:boolean}|null, notifyOn:boolean, now:number, lastHidden?:number}} o
 * @returns {{}|{hidden:true, notify:true}|null}
 */
export function presenceOf({ visible, gate = null, notifyOn, now, lastHidden = -Infinity }) {
  if (visible) return {};
  if (gate?.waitForNotified !== true || notifyOn !== true) return null;
  return now - lastHidden >= HIDDEN_PRESENCE_MS ? { hidden: true, notify: true } : null;
}

/**
 * Whether a face's picture is in the form faces.js gives it — four plain segments: the kit's folder, a character, its still
 * pictures, a state's PNG — and nothing else (no scheme, host, root or climbing). Read by its parts: this module is in the
 * page's boot graph and in a snapshot, which name no picture of the kit (test/unit/faces.test.js).
 */
function isFacePicture(src) {
  const parts = typeof src === 'string' ? src.split('/') : [];
  const file = (parts[3] ?? '').split('.');
  return parts.length === 4 && parts[0] === 'cast' && parts[2] === 'bust' && file.length === 2 && file[1] === 'png'
    && [parts[1], file[0]].every((p) => /^[\w-]+$/.test(p));
}

/**
 * A notification's options: its words (notifyBody, untouched: C22) and its tag, and — where faces are on and the kit has
 * come — the face of the session that calls (D96), its strip's picture as an absolute address on the tower's own origin (a
 * static file, served without the token). Without a face, or with a path that is not the kit's own form, no icon.
 * @param {{code:string}} a @param {{id:string, headless?:boolean}} s @param {{src?:string}|null} [face] faces.of()'s
 * @param {string} [base] the page's address, to resolve the picture against
 * @param {{gate?:object|null, answer?:object|null}} [words] what notifyBody reads besides the signal and the row (the policies)
 * @returns {{body:string, tag:string, icon?:string}}
 */
export function notifyOptions(a, s, face = null, base = globalThis.document?.baseURI, words = {}) {
  const o = { body: notifyBody(a, s, words), tag: `centaur:${s.id}` };
  if (isFacePicture(face?.src) && base) {
    try { o.icon = new URL(face.src, base).href; } catch { /* no address to resolve against: no icon */ }
  }
  return o;
}

/**
 * Tells the fresh needs, one notification each (a session's newer one replaces its older: the tag), when the human
 * turned notifications on, the browser allows them and this tab is hidden. Each carries its session's face where `faces`
 * gives one (main.js: the board's faces, null when they are off): the expression of its row's state. A face that fails
 * leaves the notification as it was. `gate`, `answer`: the policies (the health's), for an approval's or a band request's
 * words. @returns {number} how many were shown
 * @param {Array<{s:object, a:object}>} fresh @param {{faces?:{of:Function}|null, gate?:object|null, answer?:object|null}} [o]
 */
export function notify(fresh, { faces = null, gate = null, answer = null } = {}) {
  if (!fresh.length || !notifySettings().enabled || notifyAvailability() !== 'granted' || document.visibilityState !== 'hidden') return 0;
  let shown = 0;
  for (const { s, a } of fresh) {
    const who = nameText(s) || String(s.id).slice(0, 8);
    let face = null;
    try { face = faces?.of?.(s, false) ?? null; } catch { /* a decoration never stops a notification */ }
    try {
      const n = new window.Notification(t('nf.title', { who }), notifyOptions(a, s, face, undefined, { gate, answer }));
      n.onclick = () => { window.focus(); location.hash = sessionHash(s.id); n.close?.(); };
      shown += 1;
    } catch { /* a browser that refuses at this moment: nothing is told */ }
  }
  return shown;
}

/** The toggle in the connection sheet, with what the browser allows in words. */
export function NotifyToggle() {
  const [on, setOn] = useState(() => notifySettings().enabled && notifyAvailability() === 'granted');
  const [can, setCan] = useState(() => notifyAvailability());
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try { const now = await setNotify(!on); setCan(now); setOn(!on && now === 'granted'); } finally { setBusy(false); }
  };
  const blocked = can === 'none' || can === 'insecure';
  return html`<div class="nf">
    <p>${t('nf.p')}</p>
    <div class="row"><button class="btn is-small nf-toggle" aria-pressed=${on} disabled=${busy || blocked} onClick=${flip}>${on ? t('nf.off') : t('nf.on')}</button>
      <span class="muted">${on ? t('nf.state.on') : t('nf.state.off')}</span></div>
    ${can === 'none' && html`<p class="muted">${t('nf.none')}</p>`}
    ${can === 'insecure' && html`<p class="muted">${t('nf.insecure')}</p>`}
    ${can === 'denied' && html`<p class="form-error">${t('nf.denied')}</p>`}
  </div>`;
}
