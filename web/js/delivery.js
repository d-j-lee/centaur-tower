// Where and when a directive actually goes, decided in one place (D84): the composer's lines and send buttons, the
// items under it, the rail, the cockpit's row B — and the strip and the stop button as they come — all ask here, so
// every surface says the same of one session (D46, "the same computation, the same words"). Pure: it reads the session
// row or detail it is given and the clock it is handed, and names interface keys. Every key is picked from an explicit
// map — none is built at run time, so no prefix needs listing in scripts/string-use.js.
import { t, tOr } from './i18n.js';

/** A pending item that waits longer than this, on the human (a prompt, a reopening, an answer), says how long. */
export const LONG_WAIT_MS = 10 * 60_000;
/** The furthest a usage limit may lift for Claude Code still to wait for it on its own (Claude Code's interactive-mode documents, D87). */
const AUTO_WAIT_MS = 24 * 3_600_000;

/** The reasons of needs_you that are answered where the session runs (a question, a plan, a prompt, an input). */
const ASKED = new Set(['question', 'plan', 'permission', 'waiting', 'elicitation']);
/** The paths on which an item waits for the human to do something, and so says how long it has waited. */
const WAITS_ON_HUMAN = new Set(['prompt', 'reopen', 'nextTurn', 'answer']);
/** Each path's short words, for the closed composer, the items and the rail. */
const SHORT = {
  point: 'dl.s.point', agent: 'dl.s.agent', answer: 'dl.s.answer', prompt: 'dl.s.prompt', reopen: 'dl.s.reopen',
  turnEnd: 'dl.s.turnEnd', nextTurn: 'dl.s.nextTurn', wake: 'dl.s.wake', none: 'dl.s.nohook', hold: 'dl.s.hold',
};
/** The words of waking, by what the human has to read first (the waiter's last Stop: a question, or not known). */
const WAKE_KEY = { question: 'dl.now.wake.question', unknown: 'dl.now.wake.unknown' };
const WAKE_LABEL = { question: 'nt.send.wakeAck.question', unknown: 'nt.send.wakeAck.unknown' };

/**
 * Whether the session's process lives: the row's three-way `alive` — true, false, or null when the tower could
 * not tell. An older tower's row has only `live`, which is false whenever the registry could not be read: true stays
 * true, and anything else is not known — never "closed".
 */
function aliveOf(s) {
  if (s.alive === true || s.alive === false || s.alive === null) return s.alive;
  return s.live === true ? true : null;
}

/** "11:00", or "12/14 11:00" when it is another day than `now`'s. */
function clockAt(ts, now) {
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (!Number.isFinite(now)) return hm;
  const n = new Date(now);
  return d.toDateString() === n.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** How long, in the interface's short words: "11분", "3시간", "2일". */
function waited(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return t('t.m', { n: m });
  if (m < 24 * 60) return t('t.h', { n: Math.round(m / 60) });
  return t('t.d', { n: Math.round(m / (24 * 60)) });
}

/**
 * Whether Claude Code continues by itself after this usage limit: the status says so (`auto`, src/core/status.js) and
 * none of the exceptions its documents name rules it out — a session in the cloud app, a headless run, a limit that
 * lifts more than a day away (D87). A doubt reads as not continuing: the words then promise nothing. So both clocks
 * must be known — when the limit lifts (a record may not say: `until` null) and the caller's now — or there is no time
 * to name and no telling how far off it is.
 */
function continuesAlone(s, status, now) {
  if (status.auto !== true || s.entrypoint === 'remote' || s.headless === true) return false;
  return Number.isFinite(status.until) && Number.isFinite(now) && status.until - now <= AUTO_WAIT_MS;
}

/**
 * Where a directive written now goes, and when (D84). The first row that matches wins; the
 * turn-end column has its own words where a turn is already over or ended with no Stop hook.
 * @param {object|null} s a session row or detail: status {state, reason, delegating?, auto?, until?}, hooked, headless,
 *   entrypoint, alive (or an older tower's live), wake? {ready, until, ask}, answering? {kind}
 * @param {'now'|'turnEnd'|'hold'} when an unknown one reads as now
 * @param {{now?:number, item?:object}} [o] now: the caller's clock (the minutes left to wake, the time a limit lifts) ·
 *   item: the desk item asked about — one left before the wait began (no `wakeAt`) does not wake the session
 * @returns {{path:string, key:string, short:string, alarm:boolean, vars?:object}} path: none · hold · wake · agent ·
 *   prompt · point · answer · reopen · turnEnd · nextTurn. key: the sentence; short: its few words; vars: what fills both
 */
export function deliveryOf(s, when, { now = NaN, item = null } = {}) {
  const row = s && typeof s === 'object' ? s : {};
  const status = row.status && typeof row.status === 'object' ? row.status : {};
  const { state, reason } = status;
  const turnEnd = when === 'turnEnd';
  const out = (path, key, short = SHORT[path], vars) => ({ path, key, short, alarm: path === 'none', ...(vars ? { vars } : {}) });
  // 1 · 2: no hook seen means nothing goes, whatever the state; on hold, no hook puts it in.
  if (row.hooked !== true) return out('none', 'dl.nohook');
  if (when === 'hold') return out('hold', 'dl.hold');
  // 3: waking, before the states — background work only is a turn already over. Only what the human sent by waking.
  const wake = row.wake && typeof row.wake === 'object' ? row.wake : null;
  if (!turnEnd && wake?.ready === true && (!item || item.wakeAt)) {
    const min = Number.isFinite(wake.until) && Number.isFinite(now) ? Math.max(1, Math.ceil((wake.until - now) / 60_000)) : 1;
    return out('wake', WAKE_KEY[wake.ask] ?? 'dl.now.wake', 'dl.s.wake', { min });
  }
  if (state === 'working') {
    if (status.delegating === true) return turnEnd ? out('turnEnd', 'dl.turnEnd.working') : out('agent', 'dl.now.agent');
    if (reason === 'background') return turnEnd ? out('nextTurn', 'dl.turnEnd.background') : out('prompt', 'dl.now.background');
    // The next hook point (src/core/hookpoints.js: a call our PreToolUse runs for), or the turn's end: a read or an edit
    // passes none, so a stretch of them carries nothing in (D85 → 보충, 0.5.3).
    return turnEnd ? out('turnEnd', 'dl.turnEnd.working') : out('point', 'dl.now.working');
  }
  if (state === 'needs_you') {
    if (reason === 'approval' || reason === 'maybe_blocked') return turnEnd ? out('turnEnd', 'dl.turnEnd.working') : out('point', reason === 'approval' ? 'dl.now.approval' : 'dl.now.maybe');
    // 10: Enter sends a prompt that goes on from the limit: a directive goes with it, not after an answer.
    if (reason === 'quota_enter') return turnEnd ? out('nextTurn', 'dl.turnEnd.quotaEnter') : out('prompt', 'dl.now.quotaEnter');
    // 8 · 9: a question, a plan, a prompt, an input — and a wait this page does not know, answered where the session runs.
    const band = row.answering && typeof row.answering === 'object';
    if (turnEnd) return out('answer', band ? 'dl.turnEnd.answer.band' : 'dl.turnEnd.answer', 'dl.s.answerTurn');
    return out('answer', band ? 'dl.now.answer.band' : 'dl.now.answer');
  }
  // Resting (your_turn, idle, or a state not known): a turn already over.
  if (state === 'your_turn' && reason === 'rate_limited') {
    if (continuesAlone(row, status, now)) {
      return turnEnd ? out('nextTurn', 'dl.turnEnd.quota.auto') : out('prompt', 'dl.now.quota.auto', 'dl.s.quotaAuto', { at: clockAt(status.until, now) });
    }
    return turnEnd ? out('nextTurn', 'dl.turnEnd.nostop.quota') : out('prompt', 'dl.now.quota');
  }
  if (turnEnd) {
    if (state === 'your_turn' && reason === 'limit_lifted') return out('nextTurn', 'dl.turnEnd.nostop.quota');
    if (state === 'your_turn' && reason === 'turn_failed') return out('nextTurn', 'dl.turnEnd.nostop.failed');
    if (state === 'your_turn' && reason === 'interrupted') return out('nextTurn', 'dl.turnEnd.nostop.interrupted');
    return out('nextTurn', 'dl.turnEnd.resting');
  }
  // 13–16: with the next prompt — where it is typed, or once the session is opened again.
  if (row.headless === true) return out('reopen', 'dl.now.headless');
  // Can be woken, but this item does not wake it (row 3 took the ones that do): it goes at the next hook point — the
  // next prompt, or the first hook point of a turn another wake opens (src/store/desk.js gives every waiting now item to
  // that point) — not only with a prompt the human types (review-wake 17).
  if (wake?.ready === true) return out('prompt', 'dl.now.noWake', 'dl.s.noWake');
  const alive = aliveOf(row);
  if (alive === true) return out('prompt', row.entrypoint === 'remote' ? 'dl.now.app' : 'dl.now.open');
  if (alive === null) return out('prompt', 'dl.now.unknown');
  return out('reopen', 'dl.now.closed');
}

/**
 * What a resting session's composer offers beside the line on when it goes : its terminal still open — type there
 * ('open'; a second terminal on the same session can lose messages); closed, headless or not known — the resume command
 * ('resume'); open in the Claude app, waking it is the one way, or it does not rest — nothing (null).
 */
export function resumeAid(s) {
  const state = s?.status?.state;
  if (state !== 'your_turn' && state !== 'idle') return null;
  if (s.hooked === true && s.wake?.ready === true) return null;
  if (s.headless === true || aliveOf(s) !== true) return 'resume';
  return s.entrypoint === 'remote' ? null : 'open';
}

/**
 * How a waiting item of the queue stands (the composer's items): "⧗ 대기 중 · {short}", and how long it has waited
 * once that is over ten minutes on a path that waits for the human. Its title is the whole sentence.
 * @param {object} s the session · @param {{when:string, queuedAt?:number}} x the item · @param {number} now
 * @returns {{text:string, title:string, alarm:boolean}}
 */
export function waitingWords(s, x, now) {
  const dl = deliveryOf(s, x?.when, { now, item: x });
  let text = t('dl.waiting', { short: t(dl.short, dl.vars) });
  const age = now - (x?.queuedAt ?? now);
  if (WAITS_ON_HUMAN.has(dl.path) && age > LONG_WAIT_MS) text += ` · ${t('dl.waited', { t: waited(age) })}`;
  return { text, title: t(dl.key, dl.vars), alarm: dl.alarm };
}

/**
 * A stop's words in a ledger by what became of it — the flow core's outcome (src/core/flow.js stopOutcome, D85) —, the
 * reading the deck's stop place says the same record with (deck.js stopView, D46); the page's Flow tab and the cockpit's
 * decisions say it with this one function. What a hook took is not a stopped turn (review-truth 2): "■ 관제탑에서 멈춤" is
 * only for a stop the index saw stopping one. Taken and stopped name the hook point (`via`, the stop's appliedVia) where
 * the entry has it; an open stop not reaching the session is the alarm's; an outcome of a shape not known here claims
 * nothing.
 * @param {{outcome?:string, via?:string|null, unreached?:boolean}} x a ledger entry of kind 'stop'
 */
const STOP_LEDGER = { requested: 'stop.armed', agent: 'stop.applied.agent', first: 'stop.ended.first', agentFirst: 'stop.ended.agentFirst', failed: 'stop.ended.failed',
  unconfirmed: 'stop.ended.unconfirmed', cancelled: 'flow.stop.cancelled', expired: 'stop.expired', agentExpired: 'stop.expired.agent', deniedExpired: 'stop.expired.denied' };
export function stopWords(x) {
  const via = typeof x?.via === 'string' && x.via ? tOr(`f.via.${x.via}`, x.via) : '';
  const open = x?.outcome === 'requested' || x?.outcome === 'agent' || x?.outcome === 'applied';
  if (open && x.unreached === true) return t('stop.unreached');
  if (x?.outcome === 'applied') return via ? t('flow.stop.applied', { via }) : t('stop.applied.row');
  if (x?.outcome === 'stopped') return via ? t('flow.stopped', { via }) : t('flow.stopped.plain');
  return typeof x?.outcome === 'string' && Object.hasOwn(STOP_LEDGER, x.outcome) ? t(STOP_LEDGER[x.outcome]) : '';
}

/**
 * Whether the human can still take this stop back: exactly when the desk would (src/store/desk.js cancelStop, D85, A5) —
 * armed, and gone nowhere: no hook of the main turn took it (`appliedAt`), no subagent's hook obeyed it (`agentHits`),
 * and it denied no waiting approval request (`settled`); each of those has gone to the session, and the desk refuses
 * the take-back as already applied. Every surface that offers to take a stop back asks this one predicate (D46), so none
 * offers what the tower would refuse; it reads the record as the desk does (no `appliedAt` of null: taken).
 * @param {object|null} stop the detail's `stop` (the desk's record)
 */
export function stopTakesBack(stop) {
  if (!stop || typeof stop !== 'object' || stop.status !== 'armed') return false;
  return stop.appliedAt === null && !(stop.agentHits > 0) && !(stop.settled > 0);
}

/**
 * What the stop button would do for this session, and in which words — the same conditions its routes refuse on
 * (D85): no hook seen; a question, a plan or a prompt answered where the session runs has no hook
 * point before it is answered — unless the hook holds it at the tower's band (`answering`), which can be stopped.
 * @returns {{can:boolean, key:string}|null} null: no button (nothing runs that a stop would reach)
 */
export function stopOf(s) {
  if (!s || typeof s !== 'object') return null;
  const status = s.status ?? {};
  if (s.hooked !== true) return { can: false, key: 'stop.nohook' };
  if (status.state === 'working') {
    if (status.reason === 'background') return null;
    return { can: true, key: status.delegating === true ? 'stop.where.agent' : 'stop.where.working' };
  }
  if (status.state !== 'needs_you') return null;
  if (status.reason === 'approval') return { can: true, key: 'stop.where.approval' };
  if (status.reason === 'maybe_blocked') return { can: true, key: 'stop.where.working' };
  if (status.reason === 'quota_enter') return null;
  if (s.answering && typeof s.answering === 'object') return { can: true, key: 'stop.where.band' };
  return { can: false, key: 'stop.where.answer' };
}

/** Whether the composer's main way for this session is to wake it (what can be woken, and is hooked). */
const wakes = (s) => s?.hooked === true && s.wake?.ready === true;
/** Whether the session waits on a question, a plan or a prompt answered where it runs (not the tower's approval). */
const asked = (s) => s?.hooked === true && s.status?.state === 'needs_you' && !['approval', 'maybe_blocked', 'quota_enter'].includes(s.status.reason);

/**
 * The composer's send row, the main button first (D84): default [now, at turn end, on hold] · a question
 * waiting [on hold, as a directive after the answer, at turn end] — what is written then is seldom the answer, so the
 * main button keeps it · can be woken [wake and send, leave without waking, at turn end, on hold] · can be woken
 * once the question is read [read it · wake and send, …]. Each button says what it sends and carries the sentence of
 * where that goes as its title.
 * @param {object} s the session row or detail
 * @param {{now?:number}} [o]
 * @returns {Array<{id:string, when:'now'|'turnEnd'|'hold', wake:boolean, ack:boolean, label:string, title:string, vars?:object, primary:boolean}>}
 */
export function composeActions(s, { now = NaN } = {}) {
  const button = (id, when, label, dl, extra = {}) => ({ id, when, wake: false, ack: false, label, title: dl.key, ...(dl.vars ? { vars: dl.vars } : {}), primary: false, ...extra });
  const nowDl = deliveryOf(s, 'now', { now });
  const later = button('turnEnd', 'turnEnd', 'nt.send.turnEnd', deliveryOf(s, 'turnEnd', { now }));
  const hold = button('hold', 'hold', 'nt.send.hold', deliveryOf(s, 'hold', { now }));
  let row;
  if (wakes(s)) {
    const ask = s.wake.ask === 'question' || s.wake.ask === 'unknown' ? s.wake.ask : null;
    const first = ask ? button('wakeAck', 'now', WAKE_LABEL[ask], nowDl, { wake: true, ack: true }) : button('wake', 'now', 'nt.send.wake', nowDl, { wake: true });
    row = [first, button('nowNoWake', 'now', 'nt.send.nowNoWake', deliveryOf(s, 'now', { now, item: {} })), later, hold];
  } else if (asked(s)) {
    row = [hold, button('afterAnswer', 'now', 'nt.send.afterAnswer', nowDl), later];
  } else {
    row = [button('now', 'now', 'act.send', nowDl), later, hold];
  }
  return row.map((b, i) => ({ ...b, primary: i === 0 }));
}

/**
 * What Ctrl+Enter does in the composer, and the hint beside the buttons that says it. It means now in every state; where
 * waking is the way to send now it wakes, and where a question has to be read first it sends nothing and puts the focus
 * on the button that says it was read (a question is not passed with one key). Alt+Enter is at the turn end everywhere.
 * @returns {{send:string|null, focus:string|null, hint:string}} send/focus: a composeActions() id
 */
export function ctrlEnterOf(s) {
  if (wakes(s)) {
    if (s.wake.ask === 'question' || s.wake.ask === 'unknown') return { send: null, focus: 'wakeAck', hint: 'nt.send.keys.ack' };
    return { send: 'wake', focus: null, hint: 'nt.send.keys.wake' };
  }
  if (asked(s)) return { send: 'afterAnswer', focus: null, hint: 'nt.send.keys.answer' };
  return { send: 'now', focus: null, hint: 'nt.send.keys' };
}
