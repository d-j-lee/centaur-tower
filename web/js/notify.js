// Desktop notifications: off until the human turns them on — in the connection sheet, or with the briefing's button
// while a session waits and the browser was never asked (D80; the human can close that line in this browser): the only
// places the browser is asked for permission, each on the human's click. Then, while this tab is hidden, a session that starts waiting for the human — a
// level-3 signal of the board — is told once, with its name and the signal's words only (no prompt, command or answer
// text), and where a need the tower cannot answer is answered (notifyBody). A notification is not presence: a hidden tab does not tell the tower it watches, notified or not.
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
 * The needs of the board that were not there before: every level-3 signal of every session, by session and signal.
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
    for (const a of Array.isArray(s?.attention) ? s.attention : []) {
      if (!a || a.level < 3) continue;
      const key = `${s.id}:${a.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (prev && !prev.has(key)) fresh.push({ s, a });
    }
  }
  return { seen: seen.size > SEEN_MAX ? new Set([...seen].slice(-SEEN_MAX)) : seen, fresh };
}

/** The needs the tower cannot answer (D2): the session's own question, plan, permission or wait for input. */
const ANSWERED_THERE = new Set(['question', 'plan', 'permission', 'waiting']);

/**
 * A notification's words: the signal's (no prompt, command or answer text) and, for a need only the session can take, a
 * constant tail that says it is answered there — not on the page the notification opens (D80) —, or, for a headless
 * session (`claude -p`), that there is nowhere to answer it, as its composer says (notes.js waitingKey). The tower's own
 * approval is decided on that page.
 * @param {{code:string}} a @param {{headless?:boolean}|null} [s] the session's row
 * @returns {string}
 */
export function notifyBody(a, s = null) {
  const words = t(`sig.${a.code}`, a);
  if (!ANSWERED_THERE.has(a.code)) return words;
  return `${words} · ${s?.headless === true ? t('nf.answer.headless') : t('nf.answer')}`;
}

/**
 * Tells the fresh needs, one notification each (a session's newer one replaces its older: the tag), when the human
 * turned notifications on, the browser allows them and this tab is hidden. @returns {number} how many were shown
 */
export function notify(fresh) {
  if (!fresh.length || !notifySettings().enabled || notifyAvailability() !== 'granted' || document.visibilityState !== 'hidden') return 0;
  let shown = 0;
  for (const { s, a } of fresh) {
    const who = nameText(s) || String(s.id).slice(0, 8);
    try {
      const n = new window.Notification(t('nf.title', { who }), { body: notifyBody(a, s), tag: `centaur:${s.id}` });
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
