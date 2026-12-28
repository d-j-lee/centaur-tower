// Requests waiting at the gate. A session is held while one waits, so they are the one thing on
// the board with a clock running against the human: they sit in a band above the board on every
// regular route. On the tablet the fleet and request counts stay in view instead. The same
// band there draws only the request the human chose, even if another one takes its place.
//
// The board carries each request's head (D41): the first characters of the command, its length and its lines. The
// card asks for the whole command and draws it; Allow and Deny wait until it is on screen, and then a moment more
// (D19). A decision says how much of the command was shown: all of it for an allow, what was drawn for a deny.
// With the whole command comes the session's north star, which the card says with where it came from (D81): what the
// session is for, beside a decision on what it is about to do. Allow and Deny are of one weight there.
//
// The band arrives unasked, on top of whatever the human was about to do. So it takes nothing from
// them: not the click or the key that was already on its way somewhere else, not the keyboard, and
// not what they did to the band itself — how they folded it, what they were typing on a card.
//
// Answering from the tower (D91) adds three kinds of request beside the gate's: a question (AskUserQuestion), a plan
// (ExitPlanMode) and Claude Code's own permission check. Each has its card (GateCard, QuestionCard, PlanCard,
// PermissionCard); the four stand at one weight — one padding, one title, one row of outlined buttons of one size —, and
// every decision button of every card waits as the gate's does (useSettle: the whole record first, then the moment after
// the card came or moved, D19, D41). Choosing an option is not a decision and waits for nothing. A question is answered
// with the options it offers, in the shape it has (one choice or any); a plan is drawn as written, never as markdown; a
// permission check as its whole request. "터미널에서 답하기" sends a request back to the terminal (a headless session has
// none, and its words say so). With answering off no request of these kinds is filed, and the band is as it was.
import { html, cx, store, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { sameRequest, sameTarget } from './pad-model.js';
import { t, tOr } from './i18n.js';
import { ago, count, explain, legible, legibleText, marked } from './format.js';
import { api, isSnapshot } from './api.js';
import { sessionHash } from './route.js';
import { gaveBackWhy, gaveBackHead } from './pending.js';
import { nameText } from './rack.js';
import { unfoundWords } from './words.js';

// Up to this many requests are shown as cards right away where there is room; more than that, or a
// small window, starts as one bar that opens on request.
const FEW = 2;
const ROOMY = '(min-width: 981px) and (min-height: 621px)';
// The one-line row of a gate request starts at this width (K12). Narrower, the session's north star after the command has
// next to no room: measured with the fonts CI has, the English north star of the demo's request showed 0 of 37 characters
// at 1200 px, 5 at 1240 and 12 at 1280 (Korean 2, 8, 14). Below it the request is the card, where the north star has a
// line's room — as it already was below 1200 (test/e2e/band.test.js prints the counts).
const ROW_FROM = '(min-width: 1280px)';
// Beyond this many waiting requests, the rest are one row each, which opens the card (bandPlaces).
const CARDS_SHOWN = 5;
const NOTE_MAX = 500;      // what the tower keeps of a note
const PLAN_NOTE_MAX = 4000; // what the tower keeps of a plan's feedback (design-answer §5.1)
const OTHER_MAX = 2000;     // what a question's own answer may hold (src/core/answer.js MAX_OTHER)
// Allow and Deny do nothing for this long after their card comes on screen or moves there by anything but the human's own
// scrolling, after what lay over the band was closed, or after a press decided another card: a press that was aimed at
// whatever was there a moment ago must not become a decision.
const SETTLE_MS = 800;
// A request the gate gave back to the terminal stays in the band of its session this long (ARCHITECTURE, the approvals area).
const GIVEN_BACK_MS = 10 * 60_000;
const OPEN_KEY = 'centaur.band';

// What the human did to the band, for as long as the page lives (memory only): the reason they were typing for each
// request, the requests they opened from the list, those whose trace they put away. Neither belongs to the card that
// happened to be on screen, so neither goes when cards are re-drawn, folded away or joined by others. Kept with them,
// so that re-drawing the whole page (a change of language) is not taken for news: how the band started this time it
// appeared, and which requests have been on this page before. Their own fold or unfold is kept in the browser.
// `decided`: the decision each card delivered, by request — the card stays closed as decided until its request leaves the
// list (V3C-5), and that request leaving is not taken for one that left without the human's decision (V3C-4). `left`: the
// requests that did leave so while the human had written or picked something on their card, kept until closed (V3C-4),
// and the gate's requests that left while drawn as a card, kept while the tower is asked whether the wait ran out
// (`how: 'timeout'`) and then, if it did, until closed or for ten minutes. `dismissed`: what the human put away, which no
// trace brings back.
const kept = { notes: new Map(), picks: new Map(), interrupt: new Map(), decided: new Map(), sending: new Set(), left: new Map(), start: null, seen: new Set(), opened: new Set(), dismissed: new Set() };
/** Whole commands as the tower gave them, by request: asked for once. */
const wholes = new Map();
/** Requests whose command did not fit one line of the compact row: they keep the card. */
const tooWide = new Set();

/** Why the gate stopped this: the interface's words for a built-in rule, the user's own for a rule they wrote. */
export const builtInReason = (a) => tOr(`gate.why.${a.rule}`, null);
/** The exact part that matched, when it is not the whole command anyway. */
const matchedPart = (command, segment) => (segment && segment.trim() !== command.trim() ? segment : '');
/** The session's one name: its label, the project second. */
const who = (session) => (session ? nameText(session) : '');
/** Whether the head is the whole command: one line, no longer than the head. */
const headIsWhole = (a) => typeof a.head === 'string' && Number.isInteger(a.length) && a.head.length >= a.length;
/** A request that may take the compact row: the gate's, one line, short enough that the head is all of it. */
const oneLine = (a) => kindOf(a) === 'gate' && headIsWhole(a) && (a.lines ?? 1) <= 1 && !tooWide.has(a.id);

/** The kinds of request the band has a card for (D91): the gate's, and the three answered from the tower. */
const KINDS = new Set(['gate', 'question', 'plan', 'permission']);
/**
 * A request's kind as the tower names it (design-answer §5.1): question, plan, permission or gate — and gate for a head
 * that names none (an older tower's). A kind this page does not know is none of the four (null): no card decides it.
 */
export function kindOf(a) {
  if (!a || typeof a !== 'object') return null;
  if (a.kind === undefined || a.kind === null) return 'gate';
  return KINDS.has(a.kind) ? a.kind : null;
}
/** Each new kind in a word: a row past five, a folded first request, an alarm, a notification (explicit: no key is built). */
export const KIND_WORD = { question: 'ans.kind.question', plan: 'ans.kind.plan', permission: 'ans.kind.permission' };

/**
 * Whether a whole record the tower gave is one of its kind (GET /api/approvals/:id): the command of a gate request; the
 * text of a plan or a permission check; the text and the questions of a question.
 */
export function wholeOf(x, kind) {
  if (!x || typeof x !== 'object') return false;
  if (kind === 'gate') return typeof x.command === 'string';
  if (typeof x.text !== 'string') return false;
  return kind !== 'question' || Array.isArray(x.questions);
}

/**
 * What a request that stopped waiting had come to, by its kind (C10): an explicit map from each kind's outcomes to the
 * key under approval.was. that says it — an outcome a kind does not have, or one not listed, has none. (The keys are
 * built from the map's words, never from the outcome itself.)
 */
const WAS = {
  gate: { allow: 'allow', deny: 'deny', withdrawn: 'withdrawn' },
  question: { answer: 'answer', handback: 'handback', withdrawn: 'withdrawn.question' },
  plan: { approve: 'approve', reject: 'reject', handback: 'handback', withdrawn: 'withdrawn.plan' },
  permission: { allow: 'allow', deny: 'deny', handback: 'handback', withdrawn: 'withdrawn' },
};
/** The kinds answered from the tower (D91): the desk settles their withdrawals with a note of why (the 409 contract). */
const ANSWERED = new Set(['question', 'plan', 'permission']);
/**
 * A withdrawal of a request answered from the tower, by its note (explicit, C7): answered in the terminal first
 * ('elsewhere': a question's or a plan's tool result came, a permission check's scope went on), or the session's turn or
 * process ended before an answer ('ended': SessionEnd, a SessionStart that is not a compaction, StopFailure — the ENDED
 * contract). Any other note (timeout, error) keeps the kind's own words: the hook stopped waiting and it went back.
 */
const WITHDRAWN_BY_NOTE = { elsewhere: 'approval.was.elsewhere', ended: 'approval.was.ended' };
/**
 * The same in a headless session (`claude -p`), which has no terminal: nothing went back to one. Answered "elsewhere" there
 * is Claude Code settling it; an ended turn or process is said as everywhere else (the same words, headless or not).
 */
const HEADLESS_BY_NOTE = { elsewhere: 'approval.was.headless.elsewhere', ended: 'approval.was.ended' };
/**
 * A headless session's outcomes that name a terminal elsewhere, by kind (explicit, C10): a question or a plan the tower did
 * not answer went unanswered here — never called a denial (review-answer 8); a permission check, and a gate request whose
 * ask had nobody to ask, ended as a denial (GROUND-TRUTH §3). Outcomes not listed keep the kind's words (WAS).
 */
const HEADLESS_WAS = {
  gate: { withdrawn: 'approval.was.headless.denied' },
  question: { handback: 'approval.was.headless.handback', withdrawn: 'approval.was.headless.unanswered' },
  plan: { handback: 'approval.was.headless.handback', withdrawn: 'approval.was.headless.unanswered' },
  permission: { handback: 'approval.was.headless.handbackDenied', withdrawn: 'approval.was.headless.denied' },
};
/**
 * What a card says after "더 이상 기다리지 않음" of a request that stopped waiting under the human's hand: what it had come
 * to, in its kind's words, and by whom. A denial a stop settled (C4: `stopped`, never the note) is the stop's — said as a
 * stop, naming nobody: the stop's actor did not deny it (D85, W2 words F9). A withdrawal is said by its note where the
 * note changes what happened (WITHDRAWN_BY_NOTE), and a headless session's request without a terminal (HEADLESS_WAS) —
 * the note and `headless` as the tower's 409 or its record carries them (C5: one shape). '' when there is nothing more.
 * @param {string} kind kindOf()
 * @param {{outcome:string|null, by?:string|null, stopped?:boolean, note?:string|null, headless?:boolean}|null} settled
 */
export function settledWords(kind, settled) {
  if (!settled) return '';
  if (settled.stopped === true) return t('approval.was.stopped');
  const outcome = settled.outcome ?? '';
  const headless = settled.headless === true;
  const note = typeof settled.note === 'string' ? settled.note : '';
  const byNote = headless ? HEADLESS_BY_NOTE : WITHDRAWN_BY_NOTE;
  let key = null;
  if (outcome === 'withdrawn' && ANSWERED.has(kind) && Object.hasOwn(byNote, note)) key = byNote[note];
  else if (headless && Object.hasOwn(HEADLESS_WAS, kind) && Object.hasOwn(HEADLESS_WAS[kind], outcome)) key = HEADLESS_WAS[kind][outcome];
  else if (Object.hasOwn(WAS, kind) && Object.hasOwn(WAS[kind], outcome)) key = `approval.was.${WAS[kind][outcome]}`;
  return [key ? t(key) : '', settled.by ? t('pg.ap.by', { by: settled.by }) : ''].filter(Boolean).join(' ');
}

/**
 * How a card that stopped waiting begins, by how it came to (explicit): a decision pressed that met a request already
 * settled (409 not_pending) was not delivered; one that met the very decision it sent was — said as decided the same way,
 * never as not delivered (V3C-5); a request that left the band without the human's decision while they had written or
 * picked something on its card is kept to copy from, until they close it (V3C-4); and a gate request whose wait ran out
 * says it was not decided here within the wait ({s}: its seconds, waitedSec).
 */
const GONE_HEAD = { pressed: 'approval.gone', same: 'ans.gone.same', left: 'ans.gone.left', timeout: 'approval.left' };
export const goneHead = (how) => GONE_HEAD[how] ?? GONE_HEAD.pressed;

/**
 * Whether a request's record (GET /api/approvals' decided) says the gate's wait ran out: the hook stopped waiting and
 * withdrew it with the note "timeout" (src/hooks/hook.js gate). Nothing else is: an error, an ended turn, nobody watching, a
 * request the desk gave up on (expired) or anybody's decision leaves the band as before.
 */
export const afterWait = (was) => !!was && typeof was === 'object' && kindOf(was) === 'gate' && was.decision === 'withdrawn' && was.note === 'timeout';
/** How long the gate waited, in whole seconds: the record's timeoutSec, else its deadline less its request; null if neither. */
export function waitedSec(a) {
  if (Number.isFinite(a?.timeoutSec) && a.timeoutSec >= 1) return Math.round(a.timeoutSec);
  const ms = Number(a?.deadline) - Number(a?.requestedAt);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : null;
}
/** Whether a card kept after the gate's wait (its `since`: when it left the list, by this page's clock) is still shown. */
export const waitedStays = (l, now) => Number.isFinite(l?.since) && now - l.since < GIVEN_BACK_MS;

/**
 * Where each card of the band stands (V2-1). The requests still waiting take the card places first, in the order they came:
 * the first CARDS_SHOWN of them are cards, and any the human opened from the list; the rest are one row each. A card that
 * stopped waiting takes none of their places. One that stopped under the human's hand, or whose wait the band is still
 * asking about (not in `waited`), stays a card where it is. Of the gate's cards kept after their wait (`waited`: when each
 * left the list), the one that left last stays a card — the one the human may have been reaching for —, and any they
 * unfolded; the rest are one line that says how many, so that waits running out while nobody watched do not grow the band.
 * The one the human's focus is in (`focused`) does not fold either (C4): it would take the focus with it, into another
 * request's card, under their hand (D19). `held` names it when the focus is all that keeps it a card, for the band to keep
 * it one after the focus moves on, as one they unfolded. The focus in a waiting request's card changes no place.
 * Every list keeps the order the cards came in, so a card that stays does not move past another.
 * @param {string[]} order ids as they came on screen
 * @param {{live:Set<string>, waited:Map<string, number>, opened:Set<string>, focused?:string|null}} where
 * @returns {{asCard:string[], asRow:string[], folded:string[], held:string|null}}
 */
export function bandPlaces(order, { live, waited, opened, focused = null }) {
  let last = null;
  for (const id of order) if (waited.has(id) && (last === null || waited.get(id) >= waited.get(last))) last = id;
  const places = { asCard: [], asRow: [], folded: [], held: null };
  let n = 0;
  for (const id of order) {
    if (live.has(id)) places[n++ < CARDS_SHOWN || opened.has(id) ? 'asCard' : 'asRow'].push(id);
    else if (!waited.has(id) || id === last || opened.has(id)) places.asCard.push(id);
    else if (id === focused) { places.asCard.push(id); places.held = id; }
    else places.folded.push(id);
  }
  return places;
}

/**
 * Whether the countdown is in the alarm colour: in the last half of the wait, and at most in its last 30 s — a colour
 * that stayed for a whole 20 s wait would say nothing (D98). A head with no time it was asked: the last 30 s.
 */
export function shortClock(deadline, requestedAt, now) {
  if (!Number.isFinite(deadline)) return false;
  const half = Number.isFinite(requestedAt) ? (deadline - requestedAt) / 2 : Infinity;
  return deadline - now < Math.min(30_000, half);
}

/**
 * How long hooks skip a tower that did not answer in time (src/store/unanswered.js SKIP_MS): the banner says it.
 */
export const SKIP_SEC = 15;
/** A time of day with its seconds, as the page's clock reads it: 14:05:09. */
export const hms = (ts) => { const d = new Date(ts); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };
/**
 * The banner's words while the tower's health says hooks skipped it (health.hooks.unanswered: {at, cause}), by what timed
 * out (explicit): the gate's wait for its answer — gated commands asked in the terminal meanwhile —, or a stop check or a
 * directive's request ('control'), after which the gate is not said to have asked anything. Null when the health says
 * nothing (null) or nothing this page can read.
 * @returns {{key:string, at:number, vars:{s:number, at:string}}|null}
 */
const SKIPPED = { approval: 'pg.hooks.skipped', control: 'pg.hooks.skipped.control' };
export function skippedWords(unanswered) {
  if (!unanswered || typeof unanswered !== 'object' || Array.isArray(unanswered)) return null;
  const at = unanswered.at;
  if (!Number.isFinite(at) || at <= 0) return null;
  return { key: Object.hasOwn(SKIPPED, unanswered.cause) ? SKIPPED[unanswered.cause] : SKIPPED.approval, at, vars: { s: SKIP_SEC, at: hms(at) } };
}
/**
 * The page's banner while hooks skipped the tower (skippedWords), under the header with the others; Close puts away this
 * one, and a later skip (another `at`) is said again.
 * @param {{unanswered:object|null}} props the health's hooks.unanswered
 */
export function SkippedBanner({ unanswered }) {
  const said = skippedWords(unanswered);
  const [closed, setClosed] = useState(null);
  useLayoutEffect(() => { lookAtBand(); }, [closed]);          // put away, it draws nothing but itself: the band moves up
  if (!said || closed === said.at) return null;
  return html`<div class="banner is-skipped" role="status">${t(said.key, said.vars)}
    <button class="linkish" onClick=${() => setClosed(said.at)}>${t('act.close')}</button></div>`;
}

/**
 * The page's alarm while hooks cannot find this tower (health.state.found), under the header in every view: what that
 * means, and why tower.json was not written. It stands until the tower says it is found, so it has no Close.
 * @param {{state:object|null|undefined}} props the health's state
 */
export function UnfoundBanner({ state }) {
  const said = unfoundWords(state);
  if (!said) return null;
  return html`<div class="banner is-alarm is-unfound" role="alert">${said.map((p) => p[1]).join('')}${state.foundError && html` <span class="mono" translate=${false}>${state.foundError}</span>`}</div>`;
}

/**
 * The decisions that are their word alone (explicit): what Claude gets from them is the word. An answer's picks, a plan's
 * rejection with its feedback and a denial with its reason or its stopped turn carry more, and the 409 says only the word
 * (NF1): a matching word there may be another surface's different decision, so it is never said to be this one.
 */
const WORD_ALONE = new Set(['allow', 'approve', 'handback']);
/** Whether a 409's settled request (`e`: its decision, `stopped`) came to the very decision this press sent (V3C-5, NF1). */
export const sameDecision = (pressed, e) => WORD_ALONE.has(pressed) && e?.stopped !== true && e?.decision === pressed;

/**
 * What the countdown's title says comes when it runs out, by kind and headless (explicit, F2): a permission check, and the
 * gate's request, go back to the terminal's permission prompt; a question to the question there, a plan to the plan
 * approval. A headless session has no terminal: a question or a plan goes unanswered here and Claude Code goes its usual way;
 * a permission check, or the gate's ask, is a denial (GROUND-TRUTH §3). The timer sits in the card's heading, and this title
 * is part of the heading's name: it is kept true rather than taken out of it.
 */
const CLOCK_TITLE = { gate: 'pg.ap.deadline', permission: 'pg.ap.deadline', question: 'ans.deadline.question', plan: 'ans.deadline.plan' };
const CLOCK_TITLE_HEADLESS = { gate: 'ans.deadline.headlessDenied', permission: 'ans.deadline.headlessDenied', question: 'ans.deadline.headless', plan: 'ans.deadline.headless' };
export const clockTitle = (kind, headless) => (headless === true ? CLOCK_TITLE_HEADLESS : CLOCK_TITLE)[kind] ?? 'pg.ap.deadline';

/**
 * What a card says while its whole record is on its way, and when it could not be had, by kind (explicit, V3C-2): the gate
 * cannot be allowed before its command is here and can then only be denied; a question cannot be answered, and meanwhile
 * only "터미널에서 답하기" (in a headless session "여기서 답하지 않기") takes a press; a plan cannot be approved, and can be
 * rejected or sent back; a permission check cannot be allowed, and can be denied or sent back.
 */
const WAITING = {
  gate: { loading: 'pg.ap.loading', failed: 'pg.ap.failed' },
  question: { loading: 'ans.wait.question', failed: 'ans.fail.question' },
  plan: { loading: 'ans.wait.plan', failed: 'ans.fail.plan' },
  permission: { loading: 'ans.wait.permission', failed: 'ans.fail.permission' },
};
export const waitKey = (kind, failed) => (WAITING[kind] ?? WAITING.gate)[failed ? 'failed' : 'loading'];

/** What a question card says it sends, headless or not (explicit, F6): a headless session has no terminal question to replace. */
const QUESTION_DOES = { terminal: 'ans.q.does', headless: 'ans.q.does.headless' };
export const questionDoes = (headless) => QUESTION_DOES[headless === true ? 'headless' : 'terminal'];

/**
 * What a question card says of the now-items that wait for its session (K11): the row's `directivesNow` — now-items no hook
 * has taken yet, never the turn-end ones. A hook point that takes now-items comes after the answer: the next tool call that
 * passes (PreToolUse, 0.5.3 hooks; the call the answer is given at takes none) or, with 0.5.2 hooks, the tool batch the
 * answer ends. Null when none waits.
 * @param {{directivesNow?:number}|null|undefined} row @returns {{key:string, n:number}|null}
 */
export function queuedLine(row) {
  const n = row?.directivesNow;
  return Number.isInteger(n) && n > 0 ? { key: 'ans.q.queued', n } : null;
}

/** The refusal of an allow, an answer or an approval made on less than the whole (409 not_shown), in its kind's words (C10). */
const NOT_SHOWN = { gate: 'err.code.not_shown', question: 'err.code.not_shown.question', plan: 'err.code.not_shown.plan', permission: 'err.code.not_shown.permission' };
export const notShownKey = (kind) => NOT_SHOWN[kind] ?? 'err.code.not_shown';
/** A refused decision in words: the kind's for not_shown, else as every refusal is said. */
const refused = (kind, e) => t('approval.err', { why: e?.code === 'not_shown' ? t(notShownKey(kind)) : explain(e) });

/**
 * The band's title, what a screen reader hears, and the band's name as a landmark: the gate's words while only its requests
 * wait, else those for a mixed band (V3C-8: the landmark too).
 */
export function dockWords(approvals) {
  const mixed = (Array.isArray(approvals) ? approvals : []).some((a) => { const k = kindOf(a); return k !== null && k !== 'gate'; });
  return mixed ? { title: 'dock.h.mixed', live: 'dock.live.mixed', label: 'dock.label.mixed' } : { title: 'dock.h', live: 'dock.live', label: 'dock.label' };
}

/**
 * What a folded band says of its first request, beside its session: a question by its card's title and its head, a plan
 * by its title and its head, a permission check by its tool and its head drawn as a command, the gate's command as before
 * (its reason is said by the band). `command`: drawn as a command (legible()), else as someone's words (marked()).
 * @returns {{label:string|null, text:string, command:boolean}}
 */
export function headWords(a) {
  const kind = kindOf(a);
  const text = a?.head ?? a?.command ?? '';
  if (kind === 'question') return { label: t('ans.q.h'), text, command: false };
  if (kind === 'plan') return { label: t('ans.plan.h'), text, command: false };
  if (kind === 'permission') return { label: a.tool ?? null, text, command: true };
  return { label: null, text, command: true };
}

/**
 * A question card's answer as the tower takes it (design-answer §4 `picks`), or null while any question has none: in the
 * questions' order, each its options in their own order (not the order pressed) and its own words (`other`, trimmed). A
 * single question takes one answer — an option or its own words —, a multiple one any. An "other" chosen with nothing
 * written, an option that is not there, own words over OTHER_MAX: no answer.
 * @param {Array<{multiSelect?:boolean, options?:object[]}>} questions
 * @param {Array<{options?:number[], other?:string|null}>} choices
 * @returns {Array<{options:number[], other:string|null}>|null}
 */
export function picksOf(questions, choices) {
  if (!Array.isArray(questions) || !questions.length || !Array.isArray(choices)) return null;
  const out = [];
  for (const [i, q] of questions.entries()) {
    const c = choices[i] ?? {};
    const n = Array.isArray(q?.options) ? q.options.length : 0;
    const options = [...new Set(Array.isArray(c.options) ? c.options : [])].sort((x, y) => x - y);
    if (options.some((o) => !Number.isInteger(o) || o < 0 || o >= n)) return null;
    let other = null;
    if (typeof c.other === 'string') {
      other = c.other.trim();
      if (!other || other.length > OTHER_MAX) return null;
    }
    const given = options.length + (other ? 1 : 0);
    if (q?.multiSelect === true ? given < 1 : given !== 1) return null;
    out.push({ options, other });
  }
  return out;
}

/**
 * What the allow of a request says it does (D7, D81, D84): its name is the act — without gate.approveGrants it only lifts
 * the tower's brake, and Claude Code's own check may still ask. In a headless session that second ask has no terminal
 * and is a denial (GROUND-TRUTH §3), which the card's existing line says at its end; no line is added.
 * @param {{grants:boolean, headless:boolean}} o
 * @returns {{label:string, ask:string|null}} interface keys: the allow button's words, and the headless tail or null
 */
export function allowWords({ grants, headless }) {
  return { label: grants ? 'act.allow' : 'act.allow.brake', ask: headless === true && !grants ? 'approval.headless.ask' : null };
}

/** The words that say where a north star came from, by the source the tower gave (deck.js says them alike). */
const NORTH_FROM = { human: 'deck.north.human', 'first-prompt': 'deck.north.first' };
/** The same in short, for the one-line row, where every word it takes is the text's (the line's title says them in full). */
const NORTH_FROM_SHORT = { human: 'pg.ap.north.human', 'first-prompt': 'pg.ap.north.first' };

/**
 * The session's north star as the tower gave it with the whole command (Index.approvalNorthStar, D81): a pin the human
 * confirmed in this run, else the first prompt that states the work of a session somebody sits at — always with where it
 * came from; nothing when the tower gave none or a source it has no words for. It is what came with this request's
 * command, kept with it (`wholes`): a pin changed while the request waits does not change the words on the card.
 * It takes no line of its own: it comes after the card is drawn, and a line of its own would move the buttons it came
 * over (D19) — or, under them, push the first screen down by its height. It takes the room left on a line the card already
 * has, beside the command it is to be weighed against: on the card the line that names the whole command, after its
 * label; in the one-line row the command's own line, after the command, where it says where it came from in short words
 * (`short`) so that the text has room. It gives way first (never the label or the command). The whole line carries its
 * title, so that the pointer anywhere on it shows it: the label, where it came from in full, and the whole headline.
 * Drawn as the briefing draws a prompt: a character that would reorder the words or hide among them is shown as its mark,
 * in the text (marked()) and in the title (legibleText()); the words keep the direction they are written in.
 * @param {{star?:{text:string, source:string}|null, short?:boolean}} props
 */
function NorthLine({ star, short = false }) {
  const from = star && typeof star.text === 'string' && star.text ? NORTH_FROM[star.source] : null;
  if (!from) return null;
  // The title holds the session's words, so the line is not for translating (translate="no"); the label and where it came
  // from, the interface's words, are again (translate="yes").
  const title = `${t('deck.north')} · ${t(from)} · ${legibleText(star.text)}`;
  return html`<span class="approval-north" title=${title} translate=${false}><span translate=${true}><b>${t('deck.north')}</b> · ${t(short ? NORTH_FROM_SHORT[star.source] : from)} · </span><span class="approval-north-text">${marked(star.text)}</span></span>`;
}

/** m:ss to the deadline (h:mm:ss from an hour), or '' when there is none. */
export function countdown(deadline, now) {
  if (!Number.isFinite(deadline)) return '';
  const left = Math.max(0, Math.ceil((deadline - now) / 1000));
  const two = (v) => String(v).padStart(2, '0');
  if (left >= 3600) return `${Math.floor(left / 3600)}:${two(Math.floor(left / 60) % 60)}:${two(left % 60)}`;
  return `${Math.floor(left / 60)}:${two(left % 60)}`;
}

/**
 * Where a card's Allow and Deny are, in numbers that scrolling does not change: where the band
 * belongs in the page (the end of whatever is above it), and where the buttons are inside the band.
 * @param {Element} card
 * @returns {number[]|null} null when there is nothing to press
 */
function controlsAt(card) {
  const band = card.closest('.dock');
  const buttons = [...card.querySelectorAll('.approval-act .btn')];
  if (!band || !buttons.length) return null;
  const above = band.previousElementSibling;
  const flow = (above ? above.getBoundingClientRect().bottom : band.parentElement.getBoundingClientRect().top) + window.scrollY;
  const frame = band.getBoundingClientRect();
  const inner = card.parentElement.scrollTop;
  return [flow, ...buttons.flatMap((button) => { const r = button.getBoundingClientRect(); return [r.left - frame.left, r.top - frame.top + inner]; })];
}
const moved = (a, b) => a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > 1);

/**
 * What starts every card's moment again at once (useSettle's hold, by the card), beside each card's look at its own place:
 * a press that decided one of them (useCard) closes the others, and the cards moved on the screen together (lookAtBand).
 */
const holds = new Map();
const holdCards = (but = null) => { for (const [card, hold] of holds) if (card !== but) hold(); };

/** What every useSettle on the page does as something that lay over it goes: the cards' and the other confirmations'. */
const settles = new Set();
/**
 * What lay over the page is being closed — a sheet or the raw records (modal.js), a popover of the page's head (pilot.js,
 * view.js), a select list an option was chosen in (ApprovalDock) —: every button that keeps useSettle's moment, a card's or
 * another confirmation's, waits it again, for any of them may be what is uncovered, or what the focus goes back to.
 * @param {Element|null} [pressed] what the press that closes it is on: where that is such a button itself, in sight beside
 *   what lay over the page, the press was meant for it, and it (with its card) does not wait
 */
export function holdConfirms(pressed = null) { for (const uncovered of settles) uncovered(pressed); }

/** Where the band's cards stood on the screen when last looked at: their box and the scroll places that move it; null while none is drawn. */
let stood = null;
/**
 * The cards moved on the screen together, each where it was in the band (controlsAt sees no change), and the human did not
 * scroll them: a card left and the band or the page, shorter now, went back to its new end; the browser held its scroll
 * place by something else; the page scrolled itself for a strip pressed, for j or k (main.js), for a turn chosen (flow.js),
 * for the restart banner (pilot.js), or to a field it put the cursor in; a banner above was put away. Then every card waits
 * its moment again: another card's Allow may have come under a hand that is still pressing.
 * The human's own scrolling is not that. The browser tells of it (`scrolled`) before anything is drawn in its place, so a
 * place that changed untold is not theirs; one told of is, unless what is scrolled got too short for the place it was at.
 * Looked at after every drawing of the band, at every scroll of the band or the page, and as the focus moves below or above it.
 * @param {boolean} [scrolled]
 */
export function lookAtBand(scrolled = false) {
  const was = stood;
  const body = document.querySelector('.dock-body');
  const page = document.documentElement;
  stood = body && { body, at: [body.getBoundingClientRect().top, body.scrollTop], places: [body.scrollTop, window.scrollY], ends: [body.scrollHeight - body.clientHeight, page.scrollHeight - page.clientHeight] };
  if (!stood || was?.body !== body || !moved(was.at, stood.at)) return;
  if (!scrolled || stood.ends.some((end, i) => end < was.ends[i] && was.places[i] > end + 1)) holdCards();
}

/** How long a card waits before it asks again for a command it could not have: 1 s, twice as long each time, up to 30 s. */
const RETRY_MS = 1000;
const RETRY_MAX_MS = 30_000;
export const retryAfter = (tries) => Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, tries - 1));

/**
 * The whole record of a request: { whole } once it came, { failed } while it has not (gone: 404). A failure that may
 * pass (the tower restarting, an answer lost) is asked again, later each time, for as long as the card is there; until
 * the whole record is here the card stays closed to an allow, an answer or an approval. Only "gone" and a page the tower
 * no longer knows stop it. A record is whole as its kind is (wholeOf): a command for the gate, a text — and the questions —
 * for the kinds answered from the tower.
 */
function useWhole(a, kind = 'gate') {
  const [got, setGot] = useState(() => wholes.get(a.id) ?? null);
  useEffect(() => {
    if (got?.whole || isSnapshot) return undefined;
    let live = true;
    let timer = null;
    let tries = 0;
    const askAgain = () => { timer = setTimeout(fetchWhole, retryAfter(tries)); };
    const fetchWhole = () => {
      tries += 1;
      api.approval(a.id).then((x) => {
        if (!live) return;
        if (wholeOf(x, kind)) { const value = { whole: x }; wholes.set(a.id, value); setGot(value); return; }
        setGot({ failed: 'shape' });
        askAgain();
      }, (e) => {
        if (!live) return;
        if (e.status === 404) { setGot({ failed: 'gone', error: e }); return; }
        setGot({ failed: 'error', error: e });
        if (e.status !== 401) askAgain();
      });
    };
    fetchWhole();
    return () => { live = false; clearTimeout(timer); };
  }, [a.id]);
  return got;
}

/**
 * The seconds left, ticking: a fixed-width clock, so its ticking moves nothing beside it. Its title says what comes when it
 * runs out, by the request's kind and whether its session is headless (clockTitle).
 */
function Clock({ deadline, requestedAt, kind = 'gate', headless = false }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!Number.isFinite(deadline)) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  const left = countdown(deadline, now);
  if (!left) return null;
  return html`<span class=${cx('approval-clock', shortClock(deadline, requestedAt, now) && 'is-short')} title=${t(clockTitle(kind, headless))} role="timer">${t('pg.ap.left', { t: left })}</span>`;
}

/**
 * The moment a card's decision buttons wait (D19, D41), the one rule every card of the band keeps: after every drawing,
 * where its buttons are is looked at (controlsAt) — new here, or not where they were, they wait SETTLE_MS; what lay over
 * the page going (holdConfirms) and the whole record arriving (hold(), the card's to call) start the moment again; a card
 * drawn or moved while the page was hidden waits from when it is shown. A press counts from where it begins: one that
 * began before the buttons were ready decides nothing, however late it is let go, and a key held down from elsewhere never
 * began here. Not ready is said with aria-disabled, never the disabled attribute, which would drop the keyboard's
 * focus. Only decisions take guard(): choosing an option is not a decision and waits for nothing. The page's other
 * confirmations keep the same rule (web/js/pilot.js DirectionHold), each saying where its buttons are (`at`).
 * @param {{current:Element|null}} card the card's element
 * @param {{at?:(card:Element) => number[]|null}} [o] where the buttons are, as numbers that change when they move; none
 *   while there are none. The band's cards by default (controlsAt)
 * @returns {{ready:boolean, hold:()=>void, guard:(can:boolean)=>object, take:(event:MouseEvent)=>boolean}} take: whether the press ending
 *   now may decide — called once by the click it ends, it lets the press go either way
 */
export function useSettle(card, { at: placeOf = controlsAt } = {}) {
  const [ready, setReady] = useState(false);     // how the buttons look; readyAt is what they go by
  const place = useRef(null);                    // where the buttons were when last looked at
  const readyAt = useRef(Infinity);
  const unseen = useRef(false);                  // drawn or moved while the page was in the background: not on screen yet
  const pointers = useRef(new WeakMap());       // one primary press per button, forgotten on the next hold
  const pressOn = useRef(null);                 // the button that may have closed a popover
  const space = useRef(null);
  const interrupted = useRef(null);
  const timer = useRef(null);
  const clearPresses = () => {
    pointers.current = new WeakMap();
    pressOn.current = space.current = null;
  };
  const hold = () => {
    clearPresses();
    unseen.current = document.visibilityState !== 'visible';
    readyAt.current = performance.now() + SETTLE_MS;
    setReady(false);
    clearTimeout(timer.current);
    // A timer can fire a little before its time by the page's clock: the buttons never look ready before they are.
    const settle = () => {
      const left = readyAt.current - performance.now();
      if (left > 0) timer.current = setTimeout(settle, Math.ceil(left));
      else setReady(true);
    };
    timer.current = setTimeout(settle, SETTLE_MS);
  };
  // The press that closed what lay over the page began on one of these buttons: it is theirs (onPointerDown heard it first). One
  // let go elsewhere is still remembered, so the button is asked for, not whether there was a press.
  const uncovered = (pressed) => { if (!(pressed && pressOn.current?.contains(pressed))) hold(); };
  useLayoutEffect(() => { settles.add(uncovered); return () => { settles.delete(uncovered); }; }, []);
  // After every drawing — the band draws its cards again whenever it was laid out anew — look where the buttons are.
  useLayoutEffect(() => {
    const at = card.current ? placeOf(card.current) : null;
    const before = place.current;
    place.current = at;
    if (at && (!before || moved(before, at))) hold();
  });
  useEffect(() => {
    // A card drawn or moved while the page was in the background has not been on screen there yet: its moment starts
    // when the page is shown. One the human has already seen in its place does not wait again.
    const seen = () => {
      if (document.visibilityState !== 'visible') clearPresses();
      else if (unseen.current) hold();
    };
    document.addEventListener('visibilitychange', seen);
    return () => { document.removeEventListener('visibilitychange', seen); clearTimeout(timer.current); };
  }, []);
  const canStart = (button) => !document.hidden && performance.now() >= readyAt.current &&
    button.getAttribute('aria-disabled') !== 'true';
  const onPointerDown = (e) => {
    const button = e.currentTarget;
    pressOn.current = button;
    if (!e.isPrimary || e.button !== 0) return;
    // A touch on Allow can outlast a mouse press on Deny, in either order.
    // A second press must never supply a valid start for the first one.
    if (canStart(button)) pointers.current.set(button, { id: e.pointerId, type: e.pointerType });
    else pointers.current.delete(button);
  };
  const onPointerCancel = (e) => {
    if (pointers.current.get(e.currentTarget)?.id === e.pointerId) pointers.current.delete(e.currentTarget);
  };
  const onKeyDown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.repeat || e.isComposing || e.keyCode === 229 || !canStart(e.currentTarget)) {
      e.preventDefault();
      return;
    }
    // Enter can arrive before a cancelled Space's cleanup timer.
    interrupted.current = null;
    if (e.key === ' ') space.current = e.currentTarget;
  };
  const onKeyUp = (e) => {
    if (e.key !== ' ') return;
    // Let Space release the button's active state. Suppress only its native
    // click if the button was held through a move or the press began elsewhere.
    if (space.current !== e.currentTarget || e.isComposing || e.keyCode === 229) {
      interrupted.current = e.currentTarget;
      setTimeout(() => { interrupted.current = null; }, 0);
    }
    space.current = null;
  };
  const take = (e) => {
    const button = e.currentTarget;
    if (document.hidden || performance.now() < readyAt.current) return false;
    // A keyboard or assistive click has no pointer. Older MouseEvent clicks
    // have a click count but no pointerId; still require a start on this button.
    if (!e.pointerType && !e.detail) return !e.isTrusted || interrupted.current !== button;
    const p = pointers.current.get(button);
    if (!p || (e.pointerType && (e.pointerId !== p.id || e.pointerType !== p.type))) return false;
    pointers.current.delete(button);
    return true;
  };
  const guard = (can) => ({ 'aria-disabled': ready && can ? undefined : 'true', onPointerDown, onPointerCancel, onKeyDown, onKeyUp });
  return { ready, hold, guard, take };
}

/**
 * What every card does with its whole record and its outcome: asks for the record (useWhole), starts the moment again when
 * it comes, tells the band when the request was gone before it could be asked for, and sends a decision — refused with the
 * kind's words (C10), or, a 409 not_pending, told to the band, which says what had become of it (the band asks the tower
 * before it says so: onSettled resolves once it knows). A decision delivered closes the card as decided until its request
 * leaves the list (V3C-5): a second press decides nothing and asks nothing. `guard` is useSettle's, closed so.
 */
function useCard(a, kind, { settled, onDecide, onSettled, onDismiss }) {
  const got = useWhole(a, kind);
  const card = useRef(null);
  const settle = useSettle(card);
  useLayoutEffect(() => { holds.set(card, settle.hold); return () => { holds.delete(card); }; }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(() => kept.decided.has(a.id));
  const whole = got?.whole ?? null;
  const gone = got?.failed === 'gone';
  // The whole record arriving is the card coming on screen as it will be decided on: its moment starts again.
  useEffect(() => { if (whole) settle.hold(); }, [!!whole]);
  // Gone before the whole record could be asked for: nothing on the card can count, and the human is told.
  useEffect(() => { if (gone && onSettled && !settled) onSettled(a, got.error); }, [gone]);
  /** Sends `decision` when the press may decide and `can` holds; `shown` is how much of the record was on the card. */
  const send = async (event, decision, can, shown, note = '', extra = undefined) => {
    if (!settle.take(event) || !can || kept.decided.has(a.id) || kept.sending.has(a.id)) return;
    holdCards(card);
    setBusy(true); setError('');
    // Being decided from this card from the moment it is sent: a board read served before the decision's answer, which no
    // longer lists the request, must not yet say it left without the human's decision (V3C-4, NF2) — the band keeps the
    // card, silent, until the answer says which it was (N1).
    kept.sending.add(a.id);
    try {
      await onDecide(a.id, decision, note, shown, extra);
      kept.decided.set(a.id, decision);
      setDone(true);
      // Delivered, while the band held the card because its request had left the list meanwhile (N1): it left by this
      // decision — the card goes, saying nothing.
      if (kept.left.has(a.id)) onDismiss?.(a.id);
    } catch (e) {
      // 409: the hook stopped waiting, or another tab decided first. This click decided nothing, and the human must be told —
      // unless what the request had come to is this very decision (not a stop's): then it was not "not delivered" (V3C-5) —
      // known only for a decision that is its word alone (NF1). Any other failure, once the request has left the list
      // meanwhile, says what it had come to from the tower's record — under a head that claims nothing of delivery: a lost
      // answer does not say whether the tower took the decision (N1, N3).
      if (e.status === 409 && e.code === 'not_pending' && onSettled) await onSettled(a, e, { same: sameDecision(decision, e) });
      else if (kept.left.has(a.id) && onSettled) await onSettled(a, e, { how: 'left' });
      else setError(refused(kind, e));
    } finally { kept.sending.delete(a.id); setBusy(false); }
  };
  const guard = (can) => settle.guard(can && !done);
  return { got, whole, gone, card, settle, guard, busy, error, send };
}

/**
 * The line a card says when its request stopped waiting before the human's decision arrived, and the button that puts it
 * away: how it came to (goneHead), then what it had come to (settledWords) — for a headless session's request (the
 * tower's word, or the session's) without a terminal.
 */
const Gone = ({ kind, settled, headless = false, onDismiss, id }) => {
  const said = settled ? { ...settled, headless: settled.headless === true || headless === true } : settled;
  // Decided the same way: what it came to is what was pressed; only who decided it is said.
  const more = settled?.how === 'same' ? (settled.by ? t('pg.ap.by', { by: settled.by }) : '') : settledWords(kind, said);
  return html`<div class="approval-gone" role="alert"><p>${t(goneHead(settled?.how), { s: settled?.waited ?? '' })}${more ? ` ${more}` : ''}</p><button class="btn is-small" onClick=${() => onDismiss(id)}>${t('act.close')}</button></div>`;
};

/** How many of its lines a command's or a plan's box keeps in view, however little height the window leaves its card. */
const LINES_SEEN = 3;
/**
 * What a card asks, above its buttons. The band's first card holds it to the height the band has over them
 * (.approval-ask in styles.css), and its boxes give the height up: the command or the plan down to three of the lines it
 * is drawn in, or to all it has. Where that is not enough — a low window, a reason of many lines — this part is as tall as
 * that takes, and the buttons are reached by scrolling the band past it: no button is on screen while a line above it is
 * hidden and nothing says so. Looked at after every drawing, before it is painted (the band draws its cards again when
 * the window or a card changes size), from what does not depend on what was set the last time.
 */
function AskPart({ children }) {
  const part = useRef(null);
  useLayoutEffect(() => {
    const el = part.current;
    const px = (box, what) => parseFloat(getComputedStyle(box)[what]) || 0;
    const height = (box) => box.getBoundingClientRect().height;
    const text = el.querySelector(':scope > :is(.cmd, .plan)');
    if (text) {
      const words = document.createRange();
      words.selectNodeContents(text);
      const lines = Math.max(1, Math.round(height(words) / (1.5 * px(text, 'fontSize'))));
      text.style.minHeight = `calc(${1.5 * Math.min(lines, LINES_SEEN)}em + 14px)`;
    }
    const all = el.lastElementChild.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop + px(el, 'paddingBottom');
    const least = [...el.children].reduce((sum, box) => sum - (px(box, 'minHeight') ? height(box) - px(box, 'minHeight') : 0), all);
    el.style.minHeight = least > parseFloat(getComputedStyle(el).maxHeight) ? `${least}px` : '';
  });
  return html`<div class="approval-ask" ref=${part}>${children}</div>`;
}

/**
 * A box of a card that may hold more than it shows, and whether it does: looked at after every drawing, for its height is
 * what the window leaves it (.approval-ask) and the band draws its cards again when that changes. Its label then says so.
 * @returns {[{current:Element|null}, boolean]}
 */
function useScrolls() {
  const box = useRef(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => { const el = box.current; setScrolls(!!el && el.scrollHeight > el.clientHeight + 1); });
  return [box, scrolls];
}
const scrollNote = (scrolls) => (scrolls ? ` — ${t('approval.scroll')}` : '');

/** A card's head: its title, the session it asks for, the clock to the deadline (its title by the kind, F2). */
const CardHead = ({ title, a, session, kind = 'gate', headless = false, clock = true }) => html`<h2>${title}${session && html` <a class="approval-who" href=${sessionHash(a.sessionId)} translate=${false}>${marked(who(session))}</a>`}${clock && html`<${Clock} deadline=${a.deadline} requestedAt=${a.requestedAt} kind=${kind} headless=${headless} />`}</h2>`;

/**
 * What a card of a kind answered from the tower says while its whole record is on its way, or could not be had (then it is
 * asked for again), in its kind's words (waitKey, V3C-2); `back` names its "터미널에서 답하기" as the card does.
 */
const Waiting = ({ got, kind, back }) => {
  const failed = got?.failed === 'error';
  return html`<p><span class="muted approval-wait" role="status">${failed ? t(waitKey(kind, true), { why: explain(got.error), back: t(back) }) : t(waitKey(kind, false))}</span></p>`;
};

/** Where and for whom: the tool, a subagent's ask, the working directory, when it was asked. */
const metaOf = (a, whole, now, { tool = true } = {}) => {
  const cwd = whole?.cwd ?? a.cwd;
  return html`${ago(a.requestedAt, now)}${a.agentId ? ` · ${t('approval.agent')}` : ''}${tool && a.tool ? html` · <span translate=${false}>${a.tool}</span>` : ''}${cwd ? html` · <span class="mono" translate=${false}>${legible(cwd)}</span>` : ''}`;
};

/**
 * "터미널에서 답하기": sends a request back to the terminal, which then asks. A headless session (`claude -p`) has no
 * terminal: there the button says it does not answer here, and its title what Claude Code then does (H8).
 */
const handbackWords = (headless) => (headless ? { label: 'ans.handback.headless', tip: 'ans.handback.headlessTip' } : { label: 'ans.handback', tip: 'ans.handback.tip' });

/**
 * One command waiting at the gate. The human decides on exactly what the card shows: the part that matched the rule
 * first, then the whole command — long ones scroll inside their box, with their length stated. Both read in the order
 * they run, and a character that would reorder the text is shown as its code point (legible()). Allow and Deny take a
 * press only once the whole command is on the card and the card has been where it is for a moment (useSettle).
 * `compact`: one row, for a command that fits one line; the card goes back to its full form if it does not fit.
 * What Allow does is said as the hook filed the request (its `grants`): that is what the hook will do with an allow.
 * @param {{a:object, session?:object, now:number, offline?:boolean, compact?:boolean, approveGrants?:boolean, settled?:{outcome:string|null, by?:string|null, stopped?:boolean}|null,
 *          onDecide:(id:string, decision:string, note:string, shownLength:number, extra?:object)=>Promise<void>, onSettled?:(a:object, e?:any)=>Promise<void>,
 *          onDismiss?:(id:string)=>void, onWide?:()=>void}} props
 *   a: the request's head (id, sessionId, rule, why, tool, cwd, agentId, requestedAt, deadline, head, length, lines, grants) ·
 *   approveGrants: gate.approveGrants as the page last read the policy, for a request that does not say (an older hook's) ·
 *   settled: the request stopped waiting before the human's decision arrived; the card says so instead of offering buttons
 */
function GateCard({ a, session, now, offline, compact = false, approveGrants = false, settled, onDecide, onSettled, onDismiss, onWide }) {
  const [note, setNoteText] = useState(() => kept.notes.get(a.id) ?? '');
  const { got, whole, gone, card, guard, busy, error, send } = useCard(a, 'gate', { settled, onDecide, onSettled, onDismiss });
  const [box, scrolls] = useScrolls();
  const [partBox, partScrolls] = useScrolls();
  // Left the list while drawn: closed to a decision while the band asks the tower whether the wait ran out. The card stays
  // where it is meanwhile (D19): after the wait it says so there; any other way it went, it goes.
  const asking = settled?.how === 'timeout' && !settled.outcome;
  const waited = settled?.how === 'timeout';
  // What is on the card: the whole command once it came; until then the head (the whole of a short one).
  const command = whole ? whole.command : a.command ?? a.head ?? '';
  const complete = !!whole || (isSnapshot && headIsWhole(a));
  const setNote = (text) => { kept.notes.set(a.id, text); setNoteText(text); };
  // A compact row whose command runs past its end is not one line on screen: it becomes the card.
  useLayoutEffect(() => {
    if (compact && box.current && box.current.scrollWidth > box.current.clientWidth + 1) { tooWide.add(a.id); onWide?.(); }
  });
  // An allow needs the whole command on the card; a deny can be made on the part that was drawn, when the rest
  // could not be had (the tower did not answer).
  const canAllow = complete;
  const canDeny = complete || got?.failed === 'error';
  // How much of the command was on the card: all of it for an allow; for a deny, what was drawn. The reason typed goes
  // with either, as it always did (the desk keeps it with the decision; the hook reads a deny's).
  const decide = (event, decision) => send(event, decision, decision === 'allow' ? canAllow : canDeny,
    decision === 'allow' ? command.length : Math.min(command.length, Number.isInteger(a.length) ? a.length : command.length), note);
  const part = matchedPart(command, whole?.segment ?? a.segment ?? '');
  const at = part ? command.indexOf(part) : -1;
  const shownCommand = at < 0 ? legible(command) : [legible(command.slice(0, at)), html`<mark>${legible(part)}</mark>`, legible(command.slice(at + part.length))];
  const builtIn = builtInReason(a);
  const label = `approval-cmd-${a.id}`;
  const cwd = whole?.cwd ?? a.cwd;
  // What an allow does here: under gate.approveGrants it also skips Claude Code's own check, otherwise it only lifts the brake.
  const grants = [a.grants, whole?.grants].find((v) => typeof v === 'boolean') ?? approveGrants === true;
  const allowSays = t(grants ? 'arm.grants' : 'approval.restrict');
  const allow = allowWords({ grants, headless: session?.headless === true });
  const asksAgain = allow.ask ? ` · ${t(allow.ask)}` : '';
  const reason = builtIn ? html`<span class="approval-why">${builtIn}</span>` : a.why && html`<span class="approval-why" translate=${false}>${a.why}</span>`;
  const meta = html`${t('approval.rule')} <code translate=${false}>${a.rule}</code> · ${ago(a.requestedAt, now)}${a.agentId ? ` · ${t('approval.agent')}` : ''}${a.tool && html` · <span translate=${false}>${a.tool}</span>`}${cwd && html` · <span class="mono" translate=${false}>${legible(cwd)}</span>`}${compact ? asksAgain : ''}`;
  const waiting = !complete && !gone && html`<span class="muted approval-wait" role="status">${got?.failed === 'error' ? t('pg.ap.failed', { why: explain(got.error) }) : t('pg.ap.loading')}</span>`;
  const controls = settled && !asking
    ? html`<${Gone} kind="gate" settled=${settled} headless=${session?.headless === true} onDismiss=${onDismiss} id=${a.id} />`
    : !isSnapshot && html`<div class="row approval-act">
        <button class="btn is-primary" disabled=${busy || offline} ...${guard(canAllow && !asking)} title=${compact ? allowSays : undefined} onClick=${(e) => decide(e, 'allow')}>${t(allow.label)}</button>
        <button class="btn is-deny" disabled=${busy || offline} ...${guard(canDeny && !asking)} onClick=${(e) => decide(e, 'deny')}>${t('act.deny')}</button>
        <input class="search approval-note" placeholder=${t('approval.note')} aria-label=${t('approval.note.label')} maxlength=${NOTE_MAX} value=${note} onInput=${(e) => setNote(e.target.value)} />
      </div>`;
  if (compact) {
    return html`<div class="sheet approval is-compact st-needs_you" data-approval=${a.id} data-kind="gate" ref=${card}>
      <div class="approval-line" key="line">
        <p class="approval-meta">${session && html`<a class="approval-who" href=${sessionHash(a.sessionId)} translate=${false}>${marked(who(session))}</a> · `}${reason}${reason && ' · '}${meta}</p>
        <div class="approval-cmdline">
          <code class="cmd" ref=${box} tabindex="0" aria-label=${t('approval.full', { n: count(command.length) })} translate=${false}>${shownCommand}</code>
          ${!settled && html`<${NorthLine} star=${whole?.northStar} short=${true} />`}
        </div>
      </div>
      <${Clock} deadline=${a.deadline} requestedAt=${a.requestedAt} kind="gate" headless=${session?.headless === true} />
      ${controls}
      ${(offline || error || (waiting && got?.failed)) && html`<div class="approval-notes">${waiting}${offline && html`<span class="form-error">${t('offline.held')}</span>`}${error && html`<span class="form-error" role="alert">${error}</span>`}</div>`}
      ${waiting && !got?.failed && html`<span class="sr" role="status">${t('pg.ap.loading')}</span>`}
    </div>`;
  }
  // The row's line and the card's part above the buttons are two things, each with its key: without one Preact makes the
  // one of the other, and throws on a card with no reason (its paragraph falls on the row's). The buttons' row is kept.
  return html`<div class="sheet approval st-needs_you" data-approval=${a.id} data-kind="gate" ref=${card}>
    <${AskPart} key="ask">
    <${CardHead} title=${t('approval.h')} a=${a} session=${session} kind="gate" headless=${session?.headless === true} clock=${!waited} />
    ${builtIn ? html`<p class="approval-why">${builtIn}</p>` : a.why && html`<p class="approval-why" translate=${false}>${a.why}</p>`}
    <p class="approval-meta">${meta}</p>
    ${part && html`<div class="approval-label">${t('approval.part')}${scrollNote(partScrolls)}</div><code class="approval-segment" ref=${partBox} translate=${false}>${legible(part)}</code>`}
    <div class="approval-label approval-labelline">
      <span class="approval-labeltext" id=${label}>${t('approval.full', { n: count(Number.isInteger(a.length) ? a.length : command.length) })}${scrollNote(scrolls)}</span>
      ${!settled && html`<${NorthLine} star=${whole?.northStar} />`}
    </div>
    <pre class="cmd" ref=${box} tabindex="0" role="group" aria-labelledby=${label} translate=${false}>${shownCommand}${!complete && command.length < (a.length ?? 0) ? '…' : ''}</pre>
    ${waiting && html`<p>${waiting}</p>`}
    </${AskPart}>
    ${controls}
    ${(!settled || asking) && !isSnapshot && html`${offline && html`<p class="form-error">${t('offline.held')}</p>`}
      ${error && html`<p class="form-error" role="alert">${error}</p>`}
      <p class="approval-restrict">${allowSays}${asksAgain}</p>`}
  </div>`;
}

/** The notes under a card's buttons: offline, a refusal, then the lines that say what the decision does — always there. */
const CardNotes = ({ offline, error, says }) => html`${offline && html`<p class="form-error">${t('offline.held')}</p>`}
  ${error && html`<p class="form-error" role="alert">${error}</p>`}
  ${says.filter(Boolean).map((line) => html`<p class="approval-restrict">${line}</p>`)}`;

/**
 * A question the session asked (AskUserQuestion, D91): every question with its header, its options with their
 * descriptions — someone's words, each hidden character shown as its mark (marked()) —, and an option for the human's own
 * words. Nothing is chosen at first. A single question takes one answer (radio buttons: the arrows move and choose), a
 * multiple one any (check boxes: Space). "답 보내기" takes a press only once every question has an answer, the whole
 * record is on the card and the card has been where it is for its moment; it sends the picks (picksOf) with the length
 * of the question text the card drew — all of it. "터미널에서 답하기" sends it back.
 */
function QuestionCard({ a, session, now, offline, settled, onDecide, onSettled, onDismiss }) {
  const { got, whole, gone, card, guard, busy, error, send } = useCard(a, 'question', { settled, onDecide, onSettled, onDismiss });
  const [choices, setChoicesState] = useState(() => kept.picks.get(a.id) ?? []);
  const [box, scrolls] = useScrolls();
  const setChoice = (i, c) => { const next = [...choices]; next[i] = c; kept.picks.set(a.id, next); setChoicesState(next); };
  const questions = whole?.questions ?? [];
  const length = Number.isInteger(whole?.length) ? whole.length : Number.isInteger(a.length) ? a.length : 0;
  const choiceOf = (i) => choices[i] ?? { options: [], otherOn: false, text: '' };
  const picks = whole ? picksOf(questions, questions.map((_, i) => { const c = choiceOf(i); return { options: c.options, other: c.otherOn ? c.text : null }; })) : null;
  const headless = session?.headless === true || a.headless === true;
  const back = handbackWords(headless);
  // The now-items waiting for this session go at the next hook point after this answer, or at the turn's end (K11): said
  // only while some wait.
  const queued = queuedLine(session);
  const head = a.head ?? '';
  const label = `approval-q-${a.id}`;
  // Choosing is not a decision: offline, only the decision buttons wait (V3C-1). Switched off, a field under the focus
  // would drop it to the page, whose next keys would run its shortcuts — as the gate's, plan's and permission's notes
  // never are. While a decision is out (busy) and in a snapshot they are off, as before.
  const off = busy || isSnapshot;
  // Stopped waiting: what was picked stays as it was, and the own words in their field, read-only, to copy (V3C-4).
  const frozen = !!settled;
  const pick = (i, q, j) => {
    const c = choiceOf(i);
    if (q.multiSelect === true) setChoice(i, { ...c, options: c.options.includes(j) ? c.options.filter((x) => x !== j) : [...c.options, j] });
    else setChoice(i, { ...c, options: [j], otherOn: false });
  };
  const pickOther = (i, q) => {
    const c = choiceOf(i);
    setChoice(i, q.multiSelect === true ? { ...c, otherOn: !c.otherOn } : { ...c, options: [], otherOn: true });
  };
  const controls = settled
    ? html`<${Gone} kind="question" settled=${settled} headless=${headless} onDismiss=${onDismiss} id=${a.id} />`
    : !isSnapshot && html`<div class="row approval-act">
        <button class="btn is-primary" disabled=${busy || offline} ...${guard(picks !== null)} title=${picks === null ? t('ans.q.need') : undefined}
          onClick=${(e) => send(e, 'answer', picks !== null, length, '', { picks })}>${t('ans.q.send')}</button>
        <button class="btn ans-back" disabled=${busy || offline} ...${guard(!!whole || got?.failed === 'error')} title=${t(back.tip)}
          onClick=${(e) => send(e, 'handback', !!whole || got?.failed === 'error', whole ? length : Math.min(head.length, length))}>${t(back.label)}</button>
      </div>`;
  return html`<div class="sheet approval is-question st-needs_you" data-approval=${a.id} data-kind="question" ref=${card}>
    <${AskPart}>
    <${CardHead} title=${t('ans.q.h')} a=${a} session=${session} kind="question" headless=${headless} />
    <p class="approval-meta">${metaOf(a, whole, now, { tool: false })}</p>
    <div class="approval-label approval-labelline">
      <span class="approval-labeltext" id=${label}>${t('ans.q.full', { n: whole ? questions.length : a.questions ?? '…', chars: count(length) })}${scrollNote(scrolls)}</span>
      ${!settled && html`<${NorthLine} star=${whole?.northStar} />`}
    </div>
    ${whole ? html`<div class="ans-questions" ref=${box} role="group" aria-labelledby=${label}>${questions.map((q, i) => {
      const c = choiceOf(i);
      const multi = q.multiSelect === true;
      const type = multi ? 'checkbox' : 'radio';
      const name = `ans-${a.id}-${i}`;
      return html`<fieldset class="ans-q" key=${i} disabled=${off}>
        <legend><span translate=${false}>${q.header ? html`[${marked(q.header)}] ` : ''}${marked(q.question)}</span>${multi && html` <span class="muted ans-multi">${t('ans.q.multi')}</span>`}</legend>
        <ul class="ans-options">
          ${(q.options ?? []).map((o, j) => html`<li key=${j}><label><input type=${type} name=${name} checked=${c.options.includes(j)} disabled=${frozen} onChange=${() => pick(i, q, j)} />
            <span translate=${false}>${marked(o.label)}${o.description ? html`<span class="muted"> — ${marked(o.description)}</span>` : ''}</span></label></li>`)}
          <li><label><input type=${type} name=${name} checked=${c.otherOn} disabled=${frozen} onChange=${() => pickOther(i, q)} /> <span>${t('ans.q.other')}</span></label>
            ${c.otherOn && html`<input class="search ans-other" type="text" maxlength=${OTHER_MAX} placeholder=${t('ans.q.otherPh')} aria-label=${t('ans.q.otherPh')}
              readOnly=${frozen} value=${c.text} onInput=${(e) => setChoice(i, { ...choiceOf(i), text: e.target.value })} />`}</li>
        </ul>
      </fieldset>`;
    })}</div>` : html`<p class="ans-preview" translate=${false}>${marked(head)}${head.length < length ? '…' : ''}</p>`}
    ${!whole && !gone && html`<${Waiting} got=${got} kind="question" back=${back.label} />`}
    </${AskPart}>
    ${controls}
    ${!settled && !isSnapshot && html`<${CardNotes} offline=${offline} error=${error} says=${[queued && t(queued.key, { n: queued.n }), t(questionDoes(headless)), !headless && t('ans.held')]} />`}
  </div>`;
}

/**
 * A plan the session asks to start on (ExitPlanMode, D91): the whole plan as written — never drawn as markdown, which
 * could hide a link's address or a comment —, with its length, scrolling in its box; the plan file where it lies. Approve
 * takes a press only once the whole plan is on the card and the card has been where it is for its moment; Reject and
 * "터미널에서 답하기" on what was drawn. What approving does is said always — and the permission mode the tower saw before
 * the plan, since the mode after an approval is not documented (review-answer 3).
 */
function PlanCard({ a, session, now, offline, settled, onDecide, onSettled, onDismiss }) {
  const { got, whole, gone, card, guard, busy, error, send } = useCard(a, 'plan', { settled, onDecide, onSettled, onDismiss });
  const [box, scrolls] = useScrolls();
  const [note, setNoteText] = useState(() => kept.notes.get(a.id) ?? '');
  const setNote = (text) => { kept.notes.set(a.id, text); setNoteText(text); };
  const text = whole ? whole.text : a.head ?? '';
  const length = Number.isInteger(whole?.length) ? whole.length : Number.isInteger(a.length) ? a.length : text.length;
  const drawn = whole ? text.length : Math.min(text.length, length);
  const headless = session?.headless === true || a.headless === true;
  const back = handbackWords(headless);
  const file = whole?.planFile ?? null;
  const before = typeof whole?.priorMode === 'string' && whole.priorMode && whole.priorMode !== 'plan' ? whole.priorMode : null;
  const mode = before ? t('ans.plan.mode', { mode: tOr(`mode.${before}`, before) }) : t('ans.plan.mode.unknown');
  const label = `approval-plan-${a.id}`;
  const canBack = !!whole || got?.failed === 'error';
  const controls = settled
    ? html`<${Gone} kind="plan" settled=${settled} headless=${headless} onDismiss=${onDismiss} id=${a.id} />`
    : !isSnapshot && html`<div class="row approval-act">
        <button class="btn is-primary" disabled=${busy || offline} ...${guard(!!whole)} onClick=${(e) => send(e, 'approve', !!whole, length)}>${t('ans.plan.approve')}</button>
        <button class="btn is-deny" disabled=${busy || offline} ...${guard(canBack)} onClick=${(e) => send(e, 'reject', canBack, drawn, note)}>${t('ans.plan.reject')}</button>
        <button class="btn ans-back" disabled=${busy || offline} ...${guard(canBack)} title=${t(back.tip)} onClick=${(e) => send(e, 'handback', canBack, drawn)}>${t(back.label)}</button>
      </div>`;
  // The feedback stays where it is when the request stops waiting — the same field, read-only, its text there to copy and
  // the focus where it was (V3C-4) — and goes only when nothing was written in it.
  const field = !isSnapshot && (!settled || note) && html`<textarea class="ans-note" maxlength=${PLAN_NOTE_MAX} placeholder=${t('ans.plan.notePh')} aria-label=${t('ans.plan.notePh')}
    readOnly=${!!settled} value=${note} onInput=${(e) => setNote(e.target.value)}></textarea>`;
  return html`<div class="sheet approval is-plan st-needs_you" data-approval=${a.id} data-kind="plan" ref=${card}>
    <${AskPart}>
    <${CardHead} title=${t('ans.plan.h')} a=${a} session=${session} kind="plan" headless=${headless} />
    <p class="approval-meta">${metaOf(a, whole, now, { tool: false })}${file ? html` · ${t('ans.plan.file')} <span class="mono" translate=${false}>${legible(file)}</span>` : ''}</p>
    <div class="approval-label approval-labelline">
      <span class="approval-labeltext" id=${label}>${t('ans.plan.full', { n: count(length) })}${scrollNote(scrolls)}</span>
      ${!settled && html`<${NorthLine} star=${whole?.northStar} />`}
    </div>
    <pre class="plan" ref=${box} tabindex="0" role="group" aria-labelledby=${label} translate=${false}>${marked(text)}${!whole && text.length < length ? '…' : ''}</pre>
    ${!whole && !gone && html`<${Waiting} got=${got} kind="plan" back=${back.label} />`}
    </${AskPart}>
    ${controls}
    ${field}
    ${!settled && !isSnapshot && html`<${CardNotes} offline=${offline} error=${error} says=${[t('ans.plan.does'), whole && mode, !headless && t('ans.plan.held')]} />`}
  </div>`;
}

/**
 * Claude Code's own permission check, at the band (D91): the whole request as Claude Code would run it — a shell command
 * as itself, anything else as its JSON, every field the hook gave (src/core/answer.js permissionText) — drawn as it runs
 * (legible()). Allow takes a press only once the whole request is on the card and the card has been where it is; Deny and
 * "터미널에서 답하기" on what was drawn. Deny can stop the turn too (the check box, off at first). The card says when the
 * same call was just allowed at the gate (`again`, H4), and in a headless session that no answer here is a denial.
 */
function PermissionCard({ a, session, now, offline, settled, onDecide, onSettled, onDismiss }) {
  const { got, whole, gone, card, guard, busy, error, send } = useCard(a, 'permission', { settled, onDecide, onSettled, onDismiss });
  const [box, scrolls] = useScrolls();
  const [note, setNoteText] = useState(() => kept.notes.get(a.id) ?? '');
  const [interrupt, setInterruptState] = useState(() => kept.interrupt.get(a.id) === true);
  const setNote = (text) => { kept.notes.set(a.id, text); setNoteText(text); };
  const setInterrupt = (on) => { kept.interrupt.set(a.id, on); setInterruptState(on); };
  const text = whole ? whole.text : a.head ?? '';
  const length = Number.isInteger(whole?.length) ? whole.length : Number.isInteger(a.length) ? a.length : text.length;
  const drawn = whole ? text.length : Math.min(text.length, length);
  const headless = session?.headless === true || a.headless === true || whole?.headless === true;
  const back = handbackWords(headless);
  const again = a.again === true || whole?.again === true;
  const label = `approval-perm-${a.id}`;
  const canBack = !!whole || got?.failed === 'error';
  // When the request stops waiting, the reason written and the box ticked stay where they are — the reason in the same
  // field, read-only, to copy, the focus where it was (V3C-4) — and the buttons give way to the line that says so.
  const goneLine = settled && html`<${Gone} kind="permission" settled=${settled} headless=${headless} onDismiss=${onDismiss} id=${a.id} />`;
  const controls = !isSnapshot && (!settled || note) && html`<div class="row approval-act">
        ${!settled && html`<button class="btn is-primary" disabled=${busy || offline} ...${guard(!!whole)} onClick=${(e) => send(e, 'allow', !!whole, length)}>${t('act.allow')}</button>`}
        ${!settled && html`<button class="btn is-deny" disabled=${busy || offline} ...${guard(canBack)} onClick=${(e) => send(e, 'deny', canBack, drawn, note, interrupt ? { interrupt: true } : undefined)}>${t('act.deny')}</button>`}
        ${!settled && html`<button class="btn ans-back" disabled=${busy || offline} ...${guard(canBack)} title=${t(back.tip)} onClick=${(e) => send(e, 'handback', canBack, drawn)}>${t(back.label)}</button>`}
        <input class="search approval-note" placeholder=${t('approval.note')} aria-label=${t('approval.note.label')} maxlength=${NOTE_MAX} readOnly=${!!settled} value=${note} onInput=${(e) => setNote(e.target.value)} />
      </div>`;
  const stop = !isSnapshot && (!settled || interrupt) && html`<label class="ans-interrupt"><input type="checkbox" checked=${interrupt} disabled=${busy || !!settled} onChange=${(e) => setInterrupt(e.target.checked)} /> ${t('ans.perm.interrupt')}</label>`;
  return html`<div class="sheet approval is-permission st-needs_you" data-approval=${a.id} data-kind="permission" ref=${card}>
    <${AskPart}>
    <${CardHead} title=${t('ans.perm.h')} a=${a} session=${session} kind="permission" headless=${headless} />
    <p class="approval-meta">${metaOf(a, whole, now)}</p>
    ${again && html`<p class="approval-why ans-again">${t('ans.perm.again')}</p>`}
    <div class="approval-label approval-labelline">
      <span class="approval-labeltext" id=${label}>${t('ans.perm.full', { n: count(length) })}${scrollNote(scrolls)}</span>
      ${!settled && html`<${NorthLine} star=${whole?.northStar} />`}
    </div>
    <pre class="cmd" ref=${box} tabindex="0" role="group" aria-labelledby=${label} translate=${false}>${legible(text)}${!whole && text.length < length ? '…' : ''}</pre>
    ${!whole && !gone && html`<${Waiting} got=${got} kind="permission" back=${back.label} />`}
    </${AskPart}>
    ${goneLine}
    ${controls}
    ${stop}
    ${!settled && !isSnapshot && html`<${CardNotes} offline=${offline} error=${error} says=${[t('ans.perm.does'), headless && t('ans.perm.headless')]} />`}
  </div>`;
}

/** Each kind's card. */
const CARD = { gate: GateCard, question: QuestionCard, plan: PlanCard, permission: PermissionCard };

/** A request beyond the first five: one row, which opens its card — a new kind's says which it is first. */
const ListRow = ({ a, session, now, onOpen }) => {
  const kind = kindOf(a);
  const said = headWords(a);
  const headless = session?.headless === true || a.headless === true;
  return html`<li class="approval-row" data-approval=${a.id}>
    <button class="linkish" onClick=${() => onOpen(a.id)}>
      ${KIND_WORD[kind] && html`<span class="muted">${t(KIND_WORD[kind])}</span> `}${session && html`<b translate=${false}>${marked(who(session))}</b> `}${said.command
        ? html`<code translate=${false}>${legible(said.text)}${headIsWhole(a) ? '' : '…'}</code>`
        : html`<span translate=${false}>${marked(said.text)}${headIsWhole(a) ? '' : '…'}</span>`}
      <span class="muted"> · ${ago(a.requestedAt, now)}</span></button><${Clock} deadline=${a.deadline} requestedAt=${a.requestedAt} kind=${kind} headless=${headless} /></li>`;
};

/** Why a request did not wait for the tower's decision, from its record: handed back, withdrawn (its note), or expired. */
const whyBack = (x) => (x.decision === 'handback' ? 'handback' : x.decision === 'withdrawn' ? x.note : 'expired');

/**
 * The trace of a request of the open session the tower did not decide — given back to its terminal (by the hook, or by
 * the human: "터미널에서 답하기"), or stepped aside from because nobody watched: what it was, by its kind, why, and when —
 * for ten minutes, or until the human puts it away. A command or a permission check is drawn as it runs; a question or a
 * plan as someone's words.
 */
function GaveBack({ x, now, onDismiss }) {
  const why = whyBack(x);
  const kind = kindOf(x) ?? 'gate';
  const head = x.head ?? '';
  const more = (x.length ?? 0) > head.length ? '…' : '';
  return html`<div class="dock-back" role="status" data-gave-back=${x.id}>
    <b>${gaveBackHead({ why, kind, headless: x.headless === true })}</b>
    ${kind === 'gate' || kind === 'permission' ? html`<code translate=${false}>${legible(head)}${more}</code>` : html`<code translate=${false}>${marked(head)}${more}</code>`}
    <span>${gaveBackWhy(why, { headless: x.headless === true })}</span>
    <span class="muted">${ago(x.decidedAt, now)}</span>
    <button class="linkish" onClick=${() => onDismiss(x.id)}>${t('act.close')}</button>
  </div>`;
}

/** The decisions by which a request went back to the terminal undecided by the tower: withdrawn, expired, handed back. */
const GAVE_BACK = new Set(['withdrawn', 'expired', 'handback']);

/**
 * The requests of the open session that went back to its terminal within the last ten minutes: the latest one, with
 * whether the session is headless — where one given back was a denial.
 * @param {object|null} d the open session's lite detail
 */
export function gaveBackOf(d, now) {
  const list = Array.isArray(d?.approvalsDecided) ? d.approvalsDecided : [];
  const back = list.filter((x) => x && GAVE_BACK.has(x.decision) && now - (x.decidedAt ?? 0) < GIVEN_BACK_MS && !kept.dismissed.has(x.id));
  return back.slice(-1).map((x) => ({ ...x, headless: d?.headless === true }));
}

/**
 * Whether the human wrote or picked something on a request's card (V3C-4): a question's choice or own words, a plan's
 * feedback, a permission check's reason or its "stop this turn too". The gate's card is as it was (answering off, the band
 * is as it was): its request leaves with its note, as before.
 */
function touched(a) {
  const kind = kindOf(a);
  const wrote = (kept.notes.get(a.id) ?? '').trim() !== '';
  if (kind === 'question') return (kept.picks.get(a.id) ?? []).some((c) => !!c && ((c.options?.length ?? 0) > 0 || c.otherOn === true || (c.text ?? '').trim() !== ''));
  if (kind === 'plan') return wrote;
  if (kind === 'permission') return wrote || kept.interrupt.get(a.id) === true;
  return false;
}

/** A card's first control, where the focus goes when it is given the card (V3C-6): what is to be read first, else what is to be pressed. */
const FIRST_CONTROL = 'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex="0"]';
const firstControl = (card) => card?.querySelector(FIRST_CONTROL) ?? null;

/** The pane the band stands above (main.js), focusable from script only, as the page's own keys make it (NF3). */
const paneBelow = () => { const pane = document.querySelector('main.deck-pane'); if (pane) pane.tabIndex = -1; return pane; };

/** What a settled request had come to, from the tower's record of it (GET /api/approvals' decided). */
const settledFrom = (was) => ({ outcome: was.decision, by: was.decidedBy ?? null, stopped: was.stopped === true, note: typeof was.note === 'string' ? was.note : null, headless: was.headless === true });

/**
 * Every pending request, above the pane: a bar with the count and what the first one asks for,
 * opening to the cards — or the cards at once when they are few and the window has room. How it
 * starts is settled when the band appears; after that only the human folds or unfolds it (remembered here).
 * @param {{approvals:object[], sessions:object[], now:number, offline:boolean, wide?:boolean, gaveBack?:object[],
 *   approveGrants?:boolean, onDecide:(id:string, decision:string, note:string, shownLength:number, extra?:object)=>Promise<void>}} props
 *   approvals: heads · wide: the window is wide enough for one-row requests · gaveBack: gaveBackOf() the open session ·
 *   approveGrants: the policy as the page last read it, for the requests that do not say what their allow does
 */
export function ApprovalDock({ approvals: all, sessions, now, offline, wide = false, gaveBack = [], approveGrants = false, onDecide, target = undefined }) {
  // A request of a kind this page has no card for is not drawn as one that decides (kindOf).
  const approvals = (Array.isArray(all) ? all : []).filter((a) => kindOf(a) !== null);
  const [choice, setChoice] = useState(() => { const v = store(OPEN_KEY); return v === '1' ? true : v === '0' ? false : null; });
  const [settled, setSettled] = useState([]);       // requests that stopped waiting under the human's hand: {a, outcome, by, stopped}
  const [news, setNews] = useState(0);              // counts up with every arrival the folded bar has not been opened for
  const [, laidOut] = useState(0);
  const [, putAway] = useState(0);
  const band = useRef(null);
  const order = useRef([]);                         // ids as they came on screen
  const heads = useRef(new Map());                  // the requests on the list at the last drawing, by id
  const drawn = useRef([]);                         // the cards on screen at the last drawing, in order
  const focusFrom = useRef(null);                   // the request whose card last took the focus, while it has gone nowhere else
  const focusTo = useRef(null);                     // a request opened from the list: its card takes the focus once drawn
  const none = approvals.length === 0;
  const ids = approvals.map((a) => a.id).join(' ');
  const present = new Set(approvals.map((a) => a.id));
  // A request that left the list without the human's decision — withdrawn, answered first in the terminal, settled by a
  // stop, ended — while they had written or picked something on its card stays, as no longer waiting, with what they wrote
  // there to copy, until they close it (V3C-4). Seen as it leaves, in this very drawing, so that its card is the same card
  // — the field the focus is in stays where it is. An untouched card leaves as before; one the human decided too.
  for (const id of kept.left.keys()) if (present.has(id)) kept.left.delete(id);
  // A gate request kept after its wait goes after ten minutes, as a trace of the open session does, and stays put away.
  for (const [id, l] of kept.left) if (l.how === 'timeout' && !waitedStays(l, now)) { kept.left.delete(id); kept.dismissed.add(id); }
  for (const [id, a] of heads.current) {
    if (present.has(id) || kept.left.has(id) || kept.decided.has(id) || settled.some((s) => s.a.id === id)) continue;
    // A gate request that left while drawn as a card is kept, closed, while the tower is asked whether its wait ran out:
    // the human may have been reaching for it. One that left while the band was folded leaves as before.
    if (kindOf(a) === 'gate' && !isSnapshot && drawn.current.includes(id)) {
      kept.left.set(id, { a, outcome: null, by: null, stopped: false, note: null, headless: a.headless === true, how: 'timeout', asked: false, since: Date.now() });
      continue;
    }
    if (!touched(a)) continue;
    kept.left.set(id, { a, outcome: null, by: null, stopped: false, note: null, headless: a.headless === true, how: 'left', asked: false });
  }
  heads.current = new Map(approvals.map((a) => [a.id, a]));
  const left = [...kept.left.values()].filter((l) => !settled.some((s) => s.a.id === l.a.id));
  // A card whose decision is still out stays where it is and says nothing of having left (NF2, N1): delivered, it goes
  // quietly; refused or failed, it says how its request ended — what was written on it there all along (useCard).
  const settledAll = [...settled, ...left.filter((l) => !kept.sending.has(l.a.id))];
  const gone = [...settled, ...left].filter((s) => !present.has(s.a.id));
  // The card after the gate's wait says what the open session's trace would: the trace waits while it is there.
  const back = gaveBack.filter((x) => !kept.dismissed.has(x.id) && kept.left.get(x.id)?.how !== 'timeout');
  const shown = !none || gone.length > 0 || back.length > 0;
  // How the band starts depends on the room and on how many are waiting, and is settled once, when it
  // appears. A request that arrives later changes neither that nor what the human chose since: a
  // band that opened or folded by itself would move the page under their pointer.
  // (A snapshot starts folded: there the requests are a record of what was waiting, with nothing to press.)
  if (none) kept.start = null;
  else if (kept.start === null) kept.start = !isSnapshot && approvals.length <= FEW && (!window.matchMedia || window.matchMedia(ROOMY).matches);
  const open = target === undefined ? none || (choice ?? kept.start) : !!target;
  // Cards stay in the order they came on screen and a new one goes below them, so none of those already there moves.
  const cards = new Map([...approvals.map((a) => [a.id, a]), ...gone.map((s) => [s.a.id, s.a])]);
  order.current = [...order.current.filter((id) => cards.has(id)), ...[...cards.keys()].filter((id) => !order.current.includes(id))];
  // The first five waiting are cards, and any the human opened; the rest are one row each. Closed cards take no place of
  // theirs, and those kept after the gate's wait are one card and a line — but not the one the focus is in (bandPlaces).
  // One kept a card for the focus alone stays one once the focus moves on, as one unfolded: a card the human just left
  // does not fold behind them, moving the cards below it under their hand (C4).
  const waited = new Map(left.filter((l) => l.how === 'timeout' && l.outcome && !present.has(l.a.id)).map((l) => [l.a.id, l.since]));
  const { asCard, asRow, folded, held } = bandPlaces(order.current, { live: present, waited, opened: kept.opened, focused: focusFrom.current });
  if (held) kept.opened.add(held);
  const listed = `${asCard.join(' ')}|${asRow.join(' ')}|${folded.length}`;
  // `wide` (the page's width class, from 1200 px) and room for the row's north star (ROW_FROM): the one-line row.
  const rowWide = wide && (!window.matchMedia || window.matchMedia(ROW_FROM).matches);
  const row = open && asCard.length === 1 && !asRow.length && rowWide && oneLine(cards.get(asCard[0])) && !gone.length;

  useEffect(() => {
    const fresh = approvals.some((a) => !kept.seen.has(a.id));
    kept.seen = new Set(approvals.map((a) => a.id));
    // A folded bar stays folded when a request arrives. It says so where it is: the count, and a mark that draws the eye.
    if (none) setNews(0);
    else if (fresh && !open) setNews((n) => n + 1);
    for (const map of [kept.notes, kept.picks, kept.interrupt, kept.decided]) for (const id of map.keys()) if (!cards.has(id)) map.delete(id);
    for (const id of kept.opened) if (!cards.has(id)) kept.opened.delete(id);
  }, [ids]);
  // The band stays at the top of the window while the page scrolls under it. The page is told how
  // tall it is (scroll-padding), so a field the browser scrolls into view — on focus, say — stops below it, not under it.
  // Whenever the band or a card changes size the cards are drawn again, so each can see whether its controls moved.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = band.current;
    if (!el) return undefined;
    const measure = () => root.style.setProperty('--dock-h', `${Math.ceil(el.getBoundingClientRect().height) + 8}px`);
    const relaid = () => { measure(); laidOut((n) => n + 1); };
    measure();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(relaid) : null;
    watch?.observe(el);
    for (const each of el.querySelectorAll('.approval')) watch?.observe(each);
    window.addEventListener('resize', relaid);
    return () => { watch?.disconnect(); window.removeEventListener('resize', relaid); root.style.removeProperty('--dock-h'); };
  }, [shown, open, listed, row, target?.id]);
  useLayoutEffect(() => { lookAtBand(); });
  useEffect(() => {
    const onScroll = (e) => { if (stood && (e.target === document || e.target === stood.body)) lookAtBand(true); };
    // A field the page puts the cursor in (`/`, `n`) is scrolled to right after this event, before the microtask. A focus
    // that goes to a button of the band (Tab) is the human going there: that scroll is theirs, and told of as such.
    const onFocus = (e) => { if (!e.target.closest?.('.dock')) queueMicrotask(() => lookAtBand()); };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('focusin', onFocus);
    // The browser draws an open select list over the page, upwards where there is no room below: choosing uncovers the band.
    // A list closed without a choice says nothing to the page.
    const onChoice = (e) => { if (e.target.tagName === 'SELECT') holdConfirms(); };
    document.addEventListener('change', onChoice, true);
    return () => { document.removeEventListener('scroll', onScroll, { capture: true }); document.removeEventListener('focusin', onFocus); document.removeEventListener('change', onChoice, true); };
  }, []);
  // Why a request that left so did: the tower's record of it, asked once (its note, a stop's, headless — C5: one shape). A
  // gate request kept while asked stays only if its wait ran out (afterWait), saying for how long (waitedSec); any other
  // way it went — or no record to say — it goes, as it always did.
  useEffect(() => {
    const ask = [...kept.left.values()].filter((l) => !l.asked);
    if (!ask.length || isSnapshot) return;
    for (const l of ask) l.asked = true;
    const unknown = () => {
      let more = false;
      for (const l of ask) if (l.how === 'timeout' && !l.outcome && kept.left.get(l.a.id) === l) { kept.left.delete(l.a.id); more = true; }
      if (more) putAway((n) => n + 1);
    };
    api.approvals().then((r) => {
      let more = false;
      for (const l of ask) {
        if (kept.left.get(l.a.id) !== l) continue;
        const was = (r.decided ?? []).find((d) => d.id === l.a.id);
        if (l.how === 'timeout') {
          if (afterWait(was)) kept.left.set(l.a.id, { ...l, ...settledFrom(was), waited: waitedSec(was) ?? waitedSec(l.a) });
          else kept.left.delete(l.a.id);
          more = true;
        } else if (was?.decision) { kept.left.set(l.a.id, { ...l, ...settledFrom(was) }); more = true; }
      }
      if (more) putAway((n) => n + 1);
    }, unknown);
  });
  // Where the focus was, for when the card that held it leaves (V3C-6). Kept while the focus has gone nowhere else since:
  // a control switched off under it (busy, offline) drops it to the page, which is not "elsewhere" — and there it stays
  // while the card does, so that the page's keys are the page's (as a switched-off control always left them).
  useEffect(() => {
    const onFocus = (e) => { const c = e.target?.closest?.('.dock .approval[data-approval]'); focusFrom.current = c ? c.dataset.approval : null; };
    const onPress = (e) => { if (!e.target?.closest?.('.dock')) focusFrom.current = null; };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onPress, true);
    return () => { document.removeEventListener('focusin', onFocus); document.removeEventListener('pointerdown', onPress, true); };
  }, []);
  // After every drawing: a card opened from the list takes the focus; a card the focus was in that now says it stopped
  // waiting gives it to its Close; one that left gives it to the card that took its place (else the one above it), to its
  // first control, or to the band's head when no card is left — and when the band went with it, or has no head (only a
  // trace left), to the pane the band stands above (NF3): never to nothing (V3C-6).
  useLayoutEffect(() => {
    const el = band.current;
    const before = drawn.current;
    const onScreen = el ? [...el.querySelectorAll('.approval[data-approval]')].map((c) => c.dataset.approval) : [];
    drawn.current = onScreen;
    const cardOf = (id) => (el ? [...el.querySelectorAll('.approval[data-approval]')].find((c) => c.dataset.approval === id) ?? null : null);
    if (focusTo.current) {
      const opened = cardOf(focusTo.current);
      if (opened) { focusTo.current = null; firstControl(opened)?.focus({ preventScroll: true }); }
      // One whose request is no longer in the band will not be drawn: it holds the focus's other moves no longer.
      else if (!cards.has(focusTo.current)) focusTo.current = null;
      return;
    }
    const id = focusFrom.current;
    const active = document.activeElement;
    if (!id || (active && active !== document.body && active.isConnected)) return;
    const still = cardOf(id);
    if (still) { still.querySelector('.approval-gone .btn')?.focus({ preventScroll: true }); return; }
    const at = before.indexOf(id);
    const next = onScreen.length ? onScreen[Math.min(Math.max(at, 0), onScreen.length - 1)] : null;
    focusFrom.current = null;
    (next ? firstControl(cardOf(next)) : el?.querySelector('.dock-head') ?? paneBelow())?.focus({ preventScroll: true });
  });
  if (!shown) return null;

  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const first = approvals[0];
  const toggle = () => { store(OPEN_KEY, open ? '0' : '1'); setChoice(!open); setNews(0); };
  /** What the band keeps of how a request was settled: the outcome, by whom, a stop's (C4), a withdrawal's note and headless (the 409 contract). */
  const settledOf = (said) => ({ outcome: said.outcome ?? null, by: said.by ?? null, stopped: said.stopped === true, note: typeof said.note === 'string' ? said.note : null, headless: said.headless === true });
  const put = (a, said, how = 'pressed') => setSettled((list) => [...list.filter((s) => s.a.id !== a.id), { a, ...settledOf(said), how }]);
  /** The same for a card the band already says stopped waiting, while it is still there (one put away stays away). */
  const fill = (a, said, how) => setSettled((list) => list.map((s) => (s.a.id === a.id ? { ...s, ...settledOf(said), how } : s)));
  /**
   * The request stopped waiting under the human's hand (a 409 not_pending, or gone before its record came): the card says
   * so at once, where it is — kept among the cards, so that it neither leaves the band when the board no longer lists it
   * nor comes back below the others —, and what had become of it and by whom as the tower knows it. A denial is not said
   * until the tower's record says whose it was: a stop's (C4: `stopped`) is never shown, even for a moment, as a person's
   * (W2 words F9); until then, and when that record cannot be had, the card says only that the request stopped waiting.
   * A refusal that says nothing is said the same way. `same`: what it had come to is the decision this press sent (not a
   * stop's) — said as decided the same way, never as not delivered (V3C-5). `how`: the head to say instead — 'left' for a
   * failure that does not say whether the decision arrived (N3). Resolves once the record was asked.
   */
  const onSettled = (a, e, { same = false, how: given = null } = {}) => {
    const said = e && typeof e.decision === 'string' ? { outcome: e.decision, by: e.decidedBy ?? null, stopped: e.stopped === true, note: e.note ?? null, headless: e.headless === true } : null;
    const how = given ?? (same ? 'same' : 'pressed');
    if (said && (said.stopped || said.outcome !== 'deny')) { put(a, said, how); return Promise.resolve(); }
    // A card the band held as left already asked the tower's record of it (V3C-4): said at once, not after another round (T1).
    const known = given ? kept.left.get(a.id) : null;
    put(a, known?.outcome ? known : { outcome: null, by: null }, how);
    return api.approvals().then((r) => (r.decided ?? []).find((d) => d.id === a.id) ?? null, () => null).then((was) => {
      if (was?.decision) fill(a, settledFrom(was), given ?? (same && was.stopped !== true ? 'same' : 'pressed'));
    });
  };
  const dismiss = (id) => {
    if (kept.left.get(id)?.how === 'timeout') kept.dismissed.add(id);
    kept.left.delete(id); setSettled((list) => list.filter((s) => s.a.id !== id)); putAway((n) => n + 1);
  };
  const openCard = (id) => { kept.opened.add(id); focusTo.current = id; laidOut((n) => n + 1); };
  // The line of closed cards: Show makes them cards again, the focus going to the first of them; Close puts them away as
  // each card's Close does, the focus going to the closed card that stays (V3C-6: never to nothing).
  const unfold = () => { for (const id of folded) kept.opened.add(id); focusTo.current = folded[0]; laidOut((n) => n + 1); };
  const putAwayFolded = () => {
    for (const id of folded) { kept.dismissed.add(id); kept.left.delete(id); }
    focusTo.current = asCard.find((id) => waited.has(id)) ?? null;
    putAway((n) => n + 1);
  };
  const card = (a, compact) => {
    const Card = CARD[kindOf(a)] ?? GateCard;
    return html`<${Card} key=${a.id} a=${a} session=${byId[a.sessionId]} now=${now} offline=${offline} compact=${compact} approveGrants=${approveGrants}
      settled=${settledAll.find((s) => s.a.id === a.id) ?? null} onDecide=${onDecide} onSettled=${onSettled} onDismiss=${dismiss} onWide=${() => laidOut((n) => n + 1)} />`;
  };
  // Do not filter the incoming list: other requests still own their notes,
  // picks and in-flight decisions. Only the last drawing step is selective.
  if (target !== undefined) {
    const a = target && cards.get(target.id);
    // Feedback already written on a question, plan or permission stays
    // readable when someone answers elsewhere. Only a settled card can
    // show it, without decision controls. An expired live request stays out.
    if (!a) return null;
    const ended = !present.has(a.id) && kindOf(a) !== 'gate' && settledAll.some((s) => s.a.id === a.id);
    if (ended ? !sameRequest(target, a) : !present.has(a.id) || !sameTarget(target, a, Date.now())) return null;
    return html`<section ref=${band} class="dock pad-dock st-needs_you is-open" aria-label=${t('pad.review')}>
      <div class="dock-body">${card(a, false)}</div>
    </section>`;
  }
  const flagged = !open && news > 0;
  const words = dockWords(approvals);
  // The band's name as a landmark: a mixed band's while any card on it is of a kind answered from the tower (V3C-8).
  const label = dockWords([...approvals, ...gone.map((s) => s.a)]).label;
  const firstKind = first ? kindOf(first) : null;
  const firstSaid = first ? headWords(first) : null;
  return html`<section ref=${band} class=${cx('dock st-needs_you', open && 'is-open', row && 'is-row')} aria-label=${t(label)}>
    <span class="sr" role="status">${first ? t(words.live, { n: approvals.length }) : ''}</span>
    ${first && html`<button class=${cx('dock-head', flagged && 'is-news')} aria-expanded=${open} onClick=${toggle}>
      ${flagged && html`<i class="dock-pulse" key=${news} aria-hidden="true"></i>`}
      <b class="dock-count">${approvals.length}</b>
      <span class="dock-title">${t(words.title)}</span>
      ${!open && html`<span class="dock-first">
        ${byId[first.sessionId] && html`<b translate=${false}>${marked(who(byId[first.sessionId]))}</b>${' '}`}
        ${firstKind === 'gate'
          ? html`${builtInReason(first) ? html`<span>${builtInReason(first)}</span>${' '}` : first.why && html`<span translate=${false}>${first.why}</span>${' '}`}`
          : firstSaid.label && html`<span translate=${firstKind === 'permission' ? false : undefined}>${firstSaid.label}</span>${' '}`}
        ${firstSaid.command
          ? html`<code translate=${false}>${legible(firstSaid.text)}${headIsWhole(first) ? '' : '…'}</code>`
          : html`<span translate=${false}>${marked(firstSaid.text)}${headIsWhole(first) ? '' : '…'}</span>`}
        ${approvals.length > 1 && html`${' '}<span>${t('items.more', { n: approvals.length - 1 })}</span>`}
      </span>`}
      ${!row && html`<span class="hint">${open ? t('bay.hide') : t('dock.show')}</span>`}
    </button>`}
    ${open && (asCard.length > 0 || asRow.length > 0) && html`<div class="dock-body">
      ${asCard.map((id) => card(cards.get(id), rowWide && oneLine(cards.get(id)) && !gone.some((s) => s.a.id === id)))}
      ${asRow.length > 0 && html`<ul class="approval-rows" aria-label=${t('pg.ap.more', { n: asRow.length })}>${asRow.map((id) => html`<${ListRow} key=${id} a=${cards.get(id)} session=${byId[cards.get(id).sessionId]} now=${now} onOpen=${openCard} />`)}</ul>`}
      ${folded.length > 0 && html`<p class="approval-waited" role="status">${t('approval.waited.more', { n: folded.length })}<button class="linkish" onClick=${unfold}>${t('bay.show')}</button><button class="linkish" onClick=${putAwayFolded}>${t('act.close')}</button></p>`}
    </div>`}
    ${back.map((x) => html`<${GaveBack} key=${x.id} x=${x} now=${now} onDismiss=${(id) => { kept.dismissed.add(id); putAway((n) => n + 1); }} />`)}
  </section>`;
}
