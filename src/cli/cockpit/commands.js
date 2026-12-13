// The cockpit's words for what a key is about to do, and the few things it does outside itself. What a key does is
// decided by the keymap (src/core/keymap.js) and carried out by app.js; this module says it — the editor's prompt, when what
// is written would arrive, the confirm line's "what" naming its target and effect. The browser is src/cli/browser.js's.
import { t, tOr } from '../../../web/js/i18n.js';
import { deliveryOf, stopOf } from '../../../web/js/delivery.js';
import { WHEN } from '../../store/desk.js';
import { safe } from '../term.js';

/** The editors the cockpit opens, and the delivery time each starts with. */
export const EDITORS = Object.freeze({
  directive: { when: 'now', send: 'directive' },
  next: { when: 'turnEnd', send: 'directive' },
  memo: { when: null, send: 'memo' },
  memoAll: { when: null, send: 'memo' },
  northStar: { when: null, send: 'pin' },
  reason: { when: null, send: null },
  ticket: { when: null, send: null },
});
/**
 * The delivery time an editor starts with for a session (its row as the tower sends it): the next-prompt editor (n) of a
 * resting session starts at now — its turn has ended, so a turn-end item would wait for the end of the turn after the
 * next prompt, and now goes with that prompt (D84). Tab still moves it.
 * @param {string} kind an EDITORS key · @param {object|null} session
 */
export function editorWhen(kind, session) {
  const state = session?.status?.state;
  if (kind === 'next' && (state === 'your_turn' || state === 'idle')) return 'now';
  return EDITORS[kind]?.when ?? null;
}
/** The command that opens each editor. */
export const EDITOR_OF = Object.freeze({ 'edit.directive': 'directive', 'edit.next': 'next', 'edit.memo': 'memo', 'edit.memoAll': 'memoAll', 'edit.northStar': 'northStar' });

/**
 * Why a text is not put on the clipboard, or null when it may be: a paste would read it as more than its words. A
 * control character other than its line breaks and tabs (which safe() draws as spaces) does that: an ESC that ends a
 * bracketed paste and makes the rest typed keys, a lone CR that is an Enter, a bidi override. The line breaks are a
 * directive's own, and copying it at the door is how a session without hooks gets it, so they stay; the files window
 * refuses them in a path, where a break is a second command. The queue's c asks here, in its words (the default),
 * and the cockpit's y h and y l in the cockpit's (`words`), which name where the cockpit shows the text.
 * @param {string} text @param {string|null} [words] @returns {string|null}
 */
export const pasteRefusal = (text, words = null) => (String(text ?? '').split(/\r?\n/).some((line) => safe(line) !== line.replace(/\t/g, ' ')) ? words ?? t('ov.q.copyControl') : null);

/** The next delivery time: 지금 → 턴 끝 → 보류 → 지금. */
export const nextWhen = (when) => WHEN[(WHEN.indexOf(when) + 1) % WHEN.length];
const whenWord = (when) => tOr(`f.when.${when}`, String(when ?? ''));

/**
 * Why an act was refused, in the cockpit's words: the port's own reason (`why`: revoked, unreachable, read-only, ...) as
 * the footer says it, else the tower's refusal by its code, else what the error says. Every refusal the cockpit shows —
 * the C row and the approval window alike — is worded here. `raw` draws text that came from outside (the error's own
 * message, an unknown code): the approval window passes its exact().
 */
export function refusalOf(err, raw = String) {
  if (err?.why) return tOr(`ck.why.${err.why}.short`, raw(err.message ?? err.why));
  if (err?.code) return tOr(`err.code.${err.code}`, raw(err.message ?? err.code));
  return raw(err?.message ?? err);
}

/** "▶2 shop-api": a session as the cockpit names it, by its badge and label. */
export const named = (entry) => (entry ? `▶${entry.badge ?? ''} ${entry.label ?? ''}`.trim() : '');

/** The editor's prompt, as pieces. */
export function promptOf(kind, when) {
  const word = when ? t(`ck.ed.${kind}`, { when: whenWord(when) }) : t(`ck.ed.${kind}`);
  return [['bold', `${word}> `]];
}

/** The general words of each delivery time, where how the session stands is not known (an explicit map: no key is built). */
const WHEN_UNKNOWN = { now: 'item.when.now.tip', turnEnd: 'item.when.turnEnd.tip', hold: 'item.when.hold.tip' };

/**
 * Row B while an editor is open: to whom, and when what is written would arrive. For a directive or a next prompt that
 * is the page's own sentence for the session (web/js/delivery.js deliveryOf, D84, D46) — from the tower's row, since the
 * fleet's entry carries no status — in the warning colour when no hook was seen and nothing would go. With no row for
 * the session (it left the tower's overview meanwhile) how it stands is not known: the general words of the delivery
 * time, never the no-hook alarm.
 * @param {string} kind an EDITORS key · @param {string|null} when · @param {object|null} entry the fleet's entry (badge, label)
 * @param {{session?:object|null, now?:number}} [o] session: the tower's row for it (status, hooked, alive, …), null when
 *   it has none; the entry when not given · now: the cockpit's clock (the minutes left to wake)
 */
export function deliverOf(kind, when, entry, { session = entry, now = NaN } = {}) {
  const who = entry?.badge || entry?.label ? [['bold', named(entry)], ['dim', ' · ']] : [];
  if (kind === 'directive' || kind === 'next') {
    if (!session || typeof session !== 'object') return [...who, ['dim', t(WHEN_UNKNOWN[when] ?? WHEN_UNKNOWN.now)]];
    const dl = deliveryOf(session, when, { now });
    return [...who, [dl.alarm ? 'yellow' : 'dim', t(dl.key, dl.vars)]];
  }
  const key = `ck.deliver.${kind}`;
  if (kind === 'memoAll') return [['dim', t(key)]];
  return [...who, ['dim', t(key)]];
}

/**
 * Why X cannot stop this session's turn, in the words the page says it with (web/js/delivery.js stopOf, D46): the tower's
 * own refusal where nothing runs that a stop would reach — stopOf()'s answer for the session as if its hook were seen,
 * as the deck draws no button there (web/js/deck.js stopRuns) —, else no hook seen, or a question or a permission prompt
 * answered in its terminal; null when a stop can be asked for. The confirm line is not opened for a session that has a reason.
 * @param {object|null} session the tower's row for it
 * @returns {string|null}
 */
export function stopRefusal(session) {
  if (!session || typeof session !== 'object' || stopOf({ ...session, hooked: true }) === null) return refusalOf({ code: 'nothing_to_stop' });
  const st = stopOf(session);
  return st.can ? null : t(st.key);
}

/**
 * What a confirm line names: the act, its target, its effect. A stop (X) names where it reaches the session — the page's
 * words for it (stopOf), from the tower's row (`session`).
 * @param {string} id the command id
 * @param {{entry?:object|null, editor?:{kind:string, when?:string}|null, host?:boolean, approvals?:number, queued?:number, session?:object|null}} ctx
 */
export function whatOf(id, { entry = null, editor = null, host = false, approvals = 0, queued = 0, session = null } = {}) {
  const label = named(entry);
  switch (id) {
    case 'edit.send': {
      const kind = editor?.kind ?? 'directive';
      if (kind === 'directive' || kind === 'next') return t(`ck.do.send.${kind}`, { label, when: whenWord(editor?.when) });
      return t(`ck.do.send.${kind}`, { label });
    }
    case 'quit':
      if (!host) return t('ck.do.quit');
      return [t('ck.do.quit.host'), approvals ? t('ck.do.quit.approvals', { n: approvals }) : '', queued ? t('ck.do.quit.queued', { n: queued }) : ''].filter(Boolean).join(' · ');
    case 'seen': return t('ck.do.seen', { label });
    case 'page': case 'approve.page': return t('ck.do.page', { label });
    case 'policy.ack': return t('ck.do.policy');
    case 'ticket': return t('ck.do.ticket');
    case 'brief': return t('ck.do.brief', { label });
    case 'session.stop': { const st = stopOf(session); return t('ck.do.stop', { label, where: st ? t(st.key) : refusalOf({ code: 'nothing_to_stop' }) }); }
    default: return tOr(`key.${id}`, id);
  }
}

/**
 * How many keys a set the cockpit or `watch` keeps per request may hold (approvals heard, problems told, waits told): a
 * request adds one, so the set is kept to the newest, as `told` is (I11).
 */
export const KNOWN_MAX = 1000;

/**
 * Adds `key` to a set that keeps at most `max` keys, the oldest going first.
 * @returns {boolean} true when the key was new
 */
export function remember(set, key, max = KNOWN_MAX) {
  if (set.has(key)) return false;
  set.add(key);
  while (set.size > max) set.delete(set.values().next().value);
  return true;
}
