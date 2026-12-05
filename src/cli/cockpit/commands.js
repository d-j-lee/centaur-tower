// The cockpit's words for what a key is about to do, and the few things it does outside itself. What a key does is
// decided by the keymap (src/core/keymap.js) and carried out by app.js; this module says it — the editor's prompt, when what
// is written would arrive, the confirm line's "what" naming its target and effect — and opens the browser.
import { spawn } from 'node:child_process';
import { t, tOr } from '../../../web/js/i18n.js';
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
/** The command that opens each editor. */
export const EDITOR_OF = Object.freeze({ 'edit.directive': 'directive', 'edit.next': 'next', 'edit.memo': 'memo', 'edit.memoAll': 'memoAll', 'edit.northStar': 'northStar' });

/**
 * Why a text is not put on the clipboard, or null when it may be: a paste would read it as more than its words. A
 * control character other than its line breaks and tabs (which safe() draws as spaces) does that: an ESC that ends a
 * bracketed paste and makes the rest typed keys, a lone CR that is an Enter, a bidi override. The line breaks are a
 * directive's own, and copying it at the door is how a session without hooks gets it, so they stay; the files window
 * refuses them in a path, where a break is a second command (C-L7). The queue's c asks here, in its words (the default),
 * and the cockpit's y h and y l in the cockpit's (`words`), which name where the cockpit shows the text (C2-6, R3-8).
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

/**
 * Row B while an editor is open: to whom, and when what is written would arrive. A resting session gets a "now"
 * item with its next prompt (D2).
 */
export function deliverOf(kind, when, entry) {
  const who = entry ? [['bold', named(entry)], ['dim', ' · ']] : [];
  let key;
  if (kind === 'directive' || kind === 'next') key = when === 'now' ? (entry?.state === 'working' ? 'ck.deliver.now' : 'ck.deliver.nowIdle') : when === 'turnEnd' ? 'ck.deliver.turnEnd' : 'ck.deliver.hold';
  else key = `ck.deliver.${kind}`;
  if (kind === 'memoAll') return [['dim', t(key)]];
  return [...who, ['dim', t(key)]];
}

/**
 * What a confirm line names: the act, its target, its effect.
 * @param {string} id the command id
 * @param {{entry?:object|null, editor?:{kind:string, when?:string}|null, host?:boolean, approvals?:number, queued?:number}} ctx
 */
export function whatOf(id, { entry = null, editor = null, host = false, approvals = 0, queued = 0 } = {}) {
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
    default: return tOr(`key.${id}`, id);
  }
}

/**
 * Opens a link in the system's browser. The link carries a one-time ticket: it goes to the launcher's arguments and nowhere
 * else (the tower's own --open does the same). On Windows no shell reads it: cmd.exe would take its `&` for a command.
 */
export function openBrowser(url, { platform = process.platform, run = spawn } = {}) {
  const [cmd, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { run(cmd, args, { stdio: 'ignore', detached: true }).on?.('error', () => {}).unref?.(); return true; } catch { return false; }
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
