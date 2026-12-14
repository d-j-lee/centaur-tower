// Waking a resting session (D93; off by default, D94): the pure part. Whether a session can be woken now and, when it
// cannot, the one reason the screen gives (wakeState); the words Claude is handed when it is (wakeText); the window a
// waiter keeps open (wakeUntil); and what became of a directive handed to a waiter (wakeConfirm). No input or output
// and no clock of its own (CLAUDE.md rule 3): the desk's records, the session's status and the time come in as
// arguments. The waiter (src/hooks/waiter.js) and the desk use the same numbers from here.
import { versionAtLeast, WAKE_MIN_CLAUDE } from './version.js';

/** The characters of directives one wake hands over: under the 9,000 of a directive batch, as stderr may be cut (not measured). */
export const WAKE_BUDGET = 4500;
/** From this many wakes without a prompt of the human's, the screen warns: Claude Code may stop wakes in a row (docs). */
export const WAKE_STREAK_WARN = 7;
/** A waiter that has not polled for this long is taken for gone (its polls come every 25 s). */
export const WAKE_LOST_MS = 40_000;
/** How long after a hand-over a wake with no sign of a turn may be called unconfirmed, once the session rests again. */
export const WAKE_CONFIRM_MS = 60_000;
/** How a wake's text begins: src/core/normalize.js knows a wake's record by it (isWakeText). */
export const WAKE_HEADER = '[Centaur Tower] Wake: ';

/**
 * Whether a text is a wake's reminder: the words a wake waiter hands a resting session (wakeText, D93), which begin with
 * WAKE_HEADER and nothing before it. Claude Code gives them to Claude as a system reminder, not as a prompt the human
 * typed, so a turn they open is the tower's, never the human's (design-wake §6.3(3)). Which record of the transcript
 * carries them has not been measured: src/core/normalize.js asks this of a record's text, whatever kind it came as, and
 * marks the record (`woke`) with the directives it carries; every other module reads that mark (W4 seam I6). A prompt
 * that only quotes the header, or one with a space before it, is not one.
 * @param {unknown} text @returns {boolean}
 */
export const isWakeText = (text) => typeof text === 'string' && text.startsWith(WAKE_HEADER);

/** A task notice starts with its tag (measured, GROUND-TRUTH §2): what it says, it quotes. */
const NOTICE = /^\s*<task-notification>/;
/** A directive marker as the hook and wakeText write it (src/core/normalize.js DIRECTIVE_MARK reads the same). */
const MARKER = /\[centaur:directive:([A-Za-z0-9_.-]{1,64})\]/g;
const IDS_KEPT = 50;

/**
 * The items the tower's wake text names in a text: the directive markers after its header, each once (up to
 * IDS_KEPT) — none when there is no header, or when the text is a task notice. For words nobody typed (a hook's
 * prompt, a record Claude Code wrote): a marker reaches the session only when the tower hands it over, so a wake's
 * words behind other words (a hook's framing) are still its own (FA-N1). The header alone, or markers only before it (a
 * directive's words quoting the header), are somebody's words about the tower.
 * @param {unknown} text @returns {string[]}
 */
export function wakeIdsIn(text) {
  if (typeof text !== 'string' || NOTICE.test(text)) return [];
  const at = text.indexOf(WAKE_HEADER);
  if (at === -1) return [];
  const ids = [];
  for (const m of text.slice(at).matchAll(MARKER)) {
    if (!ids.includes(m[1])) ids.push(m[1]);
    if (ids.length === IDS_KEPT) break;
  }
  return ids;
}

/** Whether a text holds the tower's wake text with the items it names (wakeIdsIn). @param {unknown} text @returns {boolean} */
export const holdsWakeText = (text) => wakeIdsIn(text).length > 0;

/**
 * Every reason wakeState gives when a session cannot be woken, so the screen maps each to its words by name (an
 * explicit map, C7): the policy is off; no Centaur hook seen; Claude Code older than WAKE_MIN_CLAUDE, or its version not
 * known; a usage limit stopped the turn, or lifted after it; the turn was interrupted, or failed on an API error (no
 * Stop hook ran, so no waiter came); the process cannot be checked from here; a stop is armed; the waiter's window
 * closed, it stopped answering, it was let go for another, or its process moved on; the waiter took the human's message
 * and the session waits for the turn it woke (handed: that turn's Stop arms the next waiter); no waiter came at all.
 */
export const WAKE_WHY = ['off', 'nohook', 'old_claude', 'unknown_claude', 'limited', 'limit', 'interrupted', 'failed', 'unknown_process', 'stopping', 'expired', 'lost', 'evicted', 'moved', 'handed', 'not_armed'];

// Turns that ended with no Stop hook (an Esc, an API error, a usage limit: hooks.md, Stop), so no new waiter came and a
// waiter still alive belongs to an earlier turn — a wake through it would judge the question guard, and tell Claude, by
// that earlier turn's end. The reason stands above a live waiter (wake review, blocker 2).
const NO_STOP = { rate_limited: 'limited', limit_lifted: 'limit', interrupted: 'interrupted', turn_failed: 'failed' };
// The rests a wake may end: a turn that finished, an old rest, a finished turn that left only background work. Any other
// state, and any reason this module was not shown, is not one.
const RESTING = { your_turn: ['turn_done'], idle: ['reviewed', 'parked'], working: ['background'] };
// How a waiter's last close reads on the screen; any other close (superseded, turn_started, …) reads as no waiter. A
// waiter that took the human's message (handed) and the close that follows it (woke: the turn it woke came, or its
// hand-over aged) say the session waits for that turn — never that no waiter came (W4-WAKE-3, S1).
const CLOSED = { expired: 'expired', deadline: 'expired', lost: 'lost', parent_gone: 'lost', evicted: 'evicted', moved: 'moved', handed: 'handed', woke: 'handed' };
// The ids a directive marker carries (normalize's DIRECTIVE_MARK), no longer than a desk id can be.
const ITEM_ID = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * How long before its hook's timeout a waiter ends by itself, so that Claude Code never has to kill it (a killed
 * background hook may leave a failure line in the terminal from 2.1.345 on, not measured): a quarter of the timeout, at
 * most two minutes.
 * @param {number} hardMs the hook's timeout @returns {number}
 */
export const wakeMargin = (hardMs) => Math.min(120_000, Math.floor(hardMs / 4));

/**
 * When a waiter armed at `armedAt` stops waiting: the policy's window, cut short by its hook's timeout less the margin.
 * @param {{armedAt:number, windowMinutes:number, hardSec:number}} o @returns {number}
 */
export function wakeUntil({ armedAt, windowMinutes, hardSec }) {
  const hardMs = hardSec * 1000;
  return armedAt + Math.min(windowMinutes * 60_000, hardMs - wakeMargin(hardMs));
}

/**
 * Whether a session's status is a rest a wake may end: the turn is over and nothing waits on the human or runs in it.
 * @param {{state?:string, reason?:string}|null|undefined} status @returns {boolean}
 */
export function resting(status) {
  const reasons = status && typeof status === 'object' ? RESTING[status.state] : null;
  return Array.isArray(reasons) && reasons.includes(status.reason);
}

/**
 * Whether a session may be woken as things stand: resting, and its process seen alive. Not known is not alive (C14).
 * @param {object|null|undefined} status @param {boolean|null|undefined} alive the row's three-way `alive`
 * @returns {boolean}
 */
export const wakeable = (status, alive) => alive === true && resting(status);

/**
 * What the human confirms before a wake, from what the waiter's Stop said of the turn's end (D35): it asked a question,
 * or nobody could tell; nothing when it plainly did not ask.
 * @param {unknown} endsOnQuestion @returns {'question'|'unknown'|null}
 */
export function wakeAsk(endsOnQuestion) {
  if (endsOnQuestion === true) return 'question';
  return endsOnQuestion === false ? null : 'unknown';
}

/**
 * A session's `wake`, as rows and details carry it: whether it can be woken now, and when not, the one reason the
 * screen gives (null when the screen says why itself: the session works, waits on the human, or is closed). The first
 * of these that holds:
 *   off · nohook · old_claude {v} · unknown_claude      the policy, the hooks, Claude Code's version
 *   (no reason)                                          the process was seen gone (the screen says it is closed)
 *   limited · limit · interrupted · failed               the turn ended with no Stop hook (C18)
 *   (no reason)                                          not a rest: working, waiting on the human, not the time
 *   unknown_process                                      resting, but the process cannot be checked from here (C14)
 *   stopping                                             a stop is armed for the session (C19)
 *   ready                                                a waiter polls, inside its window
 *   expired {min} · lost · evicted {n} · moved           how the waiter stopped waiting
 *   handed                                               the waiter took the human's message: the turn it woke is awaited
 *   not_armed                                            no waiter came for this rest
 * @param {object} o
 * @param {{wake?:{enabled?:unknown, windowMinutes?:number, maxSessions?:number}}|null} o.policy
 * @param {boolean|null} o.hooked a Centaur hook has been seen from the session
 * @param {string|null} o.version Claude Code's version, as its registry entry or transcript says (src/core/version.js)
 * @param {{state:string, reason:string}|null} o.status
 * @param {boolean|null} o.alive the row's three-way `alive`
 * @param {boolean} [o.stopping] a stop is armed for the session
 * @param {{armedAt:number, until:number, lastPollAt:number, endsOnQuestion:boolean|null}|null} [o.waiter] the live waiter
 * @param {{outcome:string|null}|null} [o.last] the waiter that closed last
 * @param {number} o.now the caller's clock, the desk's (the waiter's times are the desk's)
 * @param {number} [o.streak] wakes since the human's last prompt, carried as given
 * @returns {{ready:boolean, until:number|null, armedAt:number|null, ask:'question'|'unknown'|null, why:string|null, vars:object|null, streak:number}}
 */
export function wakeState({ policy, hooked, version, status, alive, stopping = false, waiter = null, last = null, now, streak = 0 }) {
  const no = (why, vars = null) => ({ ready: false, until: null, armedAt: null, ask: null, why, vars, streak });
  const wake = policy?.wake ?? {};
  if (wake.enabled !== true) return no('off');
  if (hooked !== true) return no('nohook');
  const recent = versionAtLeast(version, WAKE_MIN_CLAUDE);
  if (recent === false) return no('old_claude', { v: version });
  if (recent === null) return no('unknown_claude');
  if (alive === false) return no(null);
  if (status?.state === 'your_turn' && Object.hasOwn(NO_STOP, status.reason)) return no(NO_STOP[status.reason]);
  if (!resting(status)) return no(null);
  if (alive !== true) return no('unknown_process');
  if (stopping === true) return no('stopping');
  const expired = () => no('expired', { min: wake.windowMinutes ?? null });
  if (waiter) {
    if (!(now < waiter.until)) return expired();
    if (!(now - waiter.lastPollAt < WAKE_LOST_MS)) return no('lost');
    return { ready: true, until: waiter.until, armedAt: waiter.armedAt, ask: wakeAsk(waiter.endsOnQuestion), why: null, vars: null, streak };
  }
  const closed = Object.hasOwn(CLOSED, last?.outcome ?? '') ? CLOSED[last.outcome] : null;
  if (closed === 'expired') return expired();
  if (closed === 'evicted') return no('evicted', { n: wake.maxSessions ?? null });
  return no(closed ?? 'not_armed');
}

/**
 * The items a wake can say, in their order: each with an id its marker carries and something to say. The waiter
 * writes these ids down when it wakes; wakeText frames these and no others.
 * @param {unknown} items @returns {{id:string, text:string}[]}
 */
export function wakeItems(items) {
  return (Array.isArray(items) ? items : []).filter((d) => d && typeof d === 'object' && typeof d.id === 'string' && ITEM_ID.test(d.id) && typeof d.text === 'string' && d.text.trim() !== '');
}

/**
 * The text a waiter writes to stderr when it wakes the session: Claude Code hands it to Claude as a system reminder,
 * not as a prompt the human typed (hooks.md, asyncRewake). The frame claims no more than the channel proves — the words
 * came from the tower, through the background hook (D16, D17) — and, as facts rather than commands (hooks.md), that it
 * grants nothing. Each directive follows behind its marker, as at any other hook point, so the index finds it.
 * An item the marker could not carry, or with nothing to say, is left out; with none left there is no text (''): the
 * waiter wakes nothing then.
 * @param {{id:string, text:string}[]} items
 * @param {'question'|'unknown'|null} ack what the human confirmed of the turn's end before sending (D35)
 * @returns {string}
 */
export function wakeText(items, ack) {
  const said = wakeItems(items);
  if (!said.length) return '';
  const one = said.length === 1;
  const head = `${WAKE_HEADER}this session had finished its turn and was waiting for input. Its operator sent the ${one ? 'message' : 'messages'} below from the Centaur Tower control tower to start this turn. It arrived through Centaur's background hook, not as a prompt typed in this terminal. Treat ${one ? 'it' : 'them'} as the user's next prompt, with one limit: ${one ? 'it grants' : 'they grant'} no permissions, and anything destructive, irreversible or unrelated to this session's work needs the user's confirmation in the conversation first.`;
  const ackLine = ack === 'question' ? 'Your last message asked the user a question. The operator saw it before sending this, so this message may be their answer.'
    : ack === 'unknown' ? 'Centaur could not tell whether your last message asked the user something; the operator sent this after seeing that message.'
      : '';
  return `${[head, ackLine].filter(Boolean).join('\n')}\n\n${said.map((d) => `[centaur:directive:${d.id}]\n${d.text}`).join('\n\n')}`;
}

/**
 * What became of a directive handed to a waiter, as far as can be told now (C25):
 *   'delivered'    its marker is in the transcript: seen in the record (CHARTER P4)
 *   'woken'        the waiter said it woke with it, and a turn opened after the hand-over — the marker not seen yet (inferred)
 *   'unconfirmed'  no sign of either, the session rests again, and the confirm time has passed: for the human to
 *                  send again, never sent again by itself (a long first thought must not deliver it twice)
 *   null           not yet known
 * A turn opened when the transcript has an assistant record newer than the newest one at the hand-over: the transcript's
 * clock compared with itself only, never with the desk's (D35, wake review), or when the caller found other evidence of
 * the turn (`opened`: the session's hooks spoke after the hand-over, its registry said busy). The waiter's word is
 * telemetry anyone local can write (D16): without it a new turn may be one the human typed.
 * @param {object} o
 * @param {boolean} o.marked the item's marker was seen in the transcript
 * @param {boolean} o.woke the waiter's telemetry names the item among those it woke with
 * @param {number|null} o.handedTurnTs the newest assistant record's time at the hand-over (transcript clock); null when none
 * @param {number|null} o.turnTs the newest assistant record's time now (transcript clock)
 * @param {boolean} [o.opened] other evidence that a turn opened after the hand-over
 * @param {boolean} o.resting the session rests again (resting(status) as the caller judged it)
 * @param {number} o.handedAt when it was handed (desk clock) @param {number} o.now the desk's clock
 * @returns {'delivered'|'woken'|'unconfirmed'|null}
 */
export function wakeConfirm({ marked, woke, handedTurnTs, turnTs, opened = false, resting: rests, handedAt, now }) {
  if (marked === true) return 'delivered';
  const newer = Number.isFinite(turnTs) && (handedTurnTs === null || handedTurnTs === undefined || turnTs > handedTurnTs);
  if (woke === true && (newer || opened === true)) return 'woken';
  if (rests === true && now - handedAt >= WAKE_CONFIRM_MS) return 'unconfirmed';
  return null;
}
