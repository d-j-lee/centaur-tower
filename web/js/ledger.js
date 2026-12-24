// The words of what became of a request the tower did not decide and of a decision in the ledger, shared by the page —
// the rail and the band's trace (web/js/pending.js), the decisions ledger and a turn's decisions row (web/js/flow.js) —
// and the cockpit's flow window (src/cli/cockpit/overlays/flow.js): one account of one decision on every surface (D46). And
// what a resting session's composer says of waking it (D93, D94), which the cockpit's editor says alike (wakeNotes).
// Words only: no DOM, no I/O, so a terminal loads it as the page does. Each key comes from an explicit map or a prefix the
// strings already build (C7): nothing here names a key a check could not see.
import { t, tOr } from './i18n.js';

/**
 * A reason said the same way in every session (explicit): an answer request still waiting when its session's turn or
 * process ended (SessionEnd, a new process, StopFailure) — the desk's note 'ended' (D91, the ENDED contract).
 */
const WHY = { ended: 'f.ans.ended' };
/**
 * A reason said its own way in a headless session (explicit: no key is built). One the human sent back with "여기서 답하지
 * 않기" went to no terminal — the human did not answer it here (D91, H8); one settled because the session went on
 * (`elsewhere`) was settled by Claude Code before an answer — no terminal answered it first (K5).
 */
const HEADLESS_WHY = { handback: 'pg.gaveBack.handback.headless', elsewhere: 'f.ans.elsewhere.headless' };

/**
 * Why a request went back to the terminal, or why the tower answered none, in words; never a code. In a headless session
 * (`headless`) a reason that names a terminal is said without one.
 * @param {string|null} why @param {{headless?:boolean}} [o]
 */
export function gaveBackWhy(why, { headless = false } = {}) {
  if (Object.hasOwn(WHY, why ?? '')) return t(WHY[why]);
  if (headless === true && Object.hasOwn(HEADLESS_WHY, why ?? '')) return t(HEADLESS_WHY[why]);
  return why ? tOr(`f.ap.why.${why}`, tOr(`pg.gaveBack.${why}`, t('pg.gaveBack.other'))) : t('pg.gaveBack.other');
}

/**
 * Whether a withdrawal is one nobody answered at the tower and nothing else is known to have answered: its session's turn
 * or process ended first (ENDED), or — in a headless session — Claude Code settled it as the session went on (K5). Such a
 * request did not go back to a terminal and is not known to have been denied.
 */
export function unanswered(why, headless = false) {
  return why === 'ended' || (headless === true && why === 'elsewhere');
}

/**
 * A question or a plan the tower decided (D91): the flow core marks its entry `via: 'tower'` only where the hook applied
 * the tower's answer (review-answer 12); its words say it was decided at the tower, by its outcome (an explicit map).
 */
export const AT_TOWER = { answered: 'flow.ap.answer', approved: 'flow.ap.approve', rejected: 'flow.ap.reject' };

/**
 * A ledger entry's kind in a word: an approval request that was Claude Code's own permission check (`apKind`, D91) is
 * named as one; every other by its kind, and one this version does not know as another decision.
 */
export function kindWord(x) {
  if (x?.kind === 'approval' && x.apKind === 'permission') return t('flow.kind.d.permission');
  return tOr(`flow.kind.d.${x?.kind}`, t('flow.kind.other'));
}

/** Each way a call ended (src/core/outcome.js CALL_OUTCOMES) in words, the one whose reason is said (CAME_WHY) apart: an explicit map (C7). */
const CAME = { notRun: 'flow.came.notRun', open: 'flow.came.open', cut: 'flow.came.cut', failed: 'flow.came.failed', launched: 'flow.came.launched', ended: 'flow.came.ended' };
/** …of a call its person denied: only that it ran is said. */
const CAME_ANYWAY = { failed: 'flow.came.ran.failed', ended: 'flow.came.ran.ended' };
/** The words that carry the exit code, where the record said one. */
const CAME_EXIT = { 'flow.came.failed': 'flow.came.failed.exit', 'flow.came.ran.failed': 'flow.came.ran.failed.exit' };
/** Why nobody can tell how it ended (src/core/outcome.js UNSEEN_WHY). */
const CAME_WHY = {
  agent: 'flow.came.why.agent', no_call: 'flow.came.why.no_call', no_id: 'flow.came.why.no_id', mismatch: 'flow.came.why.mismatch',
  ambiguous: 'flow.came.why.ambiguous', no_end: 'flow.came.why.no_end',
};
const own = (map, key) => (typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : null);
const unseenWords = (why) => t('flow.came.unseen', { why: t(why) });

/**
 * How the call of a decided request ended (src/core/outcome.js callOutcome), in words: how the whole call ended, never
 * that a command in it worked. '' for nothing to say, and for a word this version does not know.
 * @param {{what?:string, basis?:string|null, why?:string, exit?:number}|null|undefined} came
 * @param {{denied?:boolean}} [o] denied: its person denied it, so only that it ran all the same is said
 */
export function cameWords(came, { denied = false } = {}) {
  const why = !denied && came?.what === 'unseen' ? own(CAME_WHY, came.why) : null;
  const key = own(denied ? CAME_ANYWAY : CAME, came?.what);
  const coded = Number.isInteger(came?.exit) ? own(CAME_EXIT, key) : null;
  const said = why ? unseenWords(why) : coded ? t(coded, { n: came.exit }) : key ? t(key) : '';
  return said && came.basis === 'inferred' ? t('flow.came.inferred', { came: said }) : said;
}

/** A call's end nobody recorded, as the ledger says it: the Commands tab says it of a command nothing waits for. */
export const noEndWords = () => unseenWords(CAME_WHY.no_end);

/** Did its person deny this approval request — by a word of their own, or by stopping the turn? */
const deniedHere = (x) => x?.outcome === 'deny' || x?.outcome === 'stopped';

/** Is this an approval request that was denied and whose call ran all the same? Said in the alarm's colour. */
export const ranAnyway = (x) => x?.kind === 'approval' && deniedHere(x) && cameWords(x.came, { denied: true }) !== '';

/**
 * What an approval request in the ledger came to (src/core/flow.js decisionsOf: the desk's decision, `stopped`, `passed`,
 * or none), in words; never a code. One nobody answered at the tower (unanswered()) says so, in any session. In a
 * headless session a request given back to the terminal had none to ask in and was denied (GROUND-TRUTH §3), one that
 * expired ended with no terminal to ask, and a permission check not answered here was denied (H8). An outcome of a shape
 * not known here claims nothing.
 */
function decidedWords(x, headless) {
  const o = x?.outcome;
  if (!o) return '';
  if (o === 'withdrawn' && unanswered(x.reason, headless)) return t('f.ans.unanswered');
  if (headless === true && o === 'withdrawn') return t('flow.ap.withdrawn.headless');
  if (headless === true && o === 'expired') return t('flow.ap.expired.headless');
  if (headless === true && o === 'handback') return t('flow.ap.handback.headless');
  return tOr(`flow.ap.${o}`, '');
}

/** A check's result after a directive (src/core/outcome.js afterDirectives) in the evidence mark's words, and its kind: explicit maps (C7). */
const CHECKED = { pass: 'ev.check.pass', fail: 'ev.check.fail', masked: 'ev.check.masked' };
const CHECK_KIND = { test: 'ev.what.test', typecheck: 'ev.what.typecheck', lint: 'ev.what.lint', build: 'ev.what.build' };
/** How the turn stands or ended, or that the human's next words came first (its `end`). */
const AFTER_END = {
  waiting: 'flow.after.waiting', interrupted: 'flow.after.interrupted', stopped: 'flow.after.stopped', limit: 'flow.after.limit',
  failed: 'flow.after.failed', cut: 'flow.after.cut',
};
/** How many checks are said by name; the rest are counted. */
const CHECKS_SAID = 2;
/** Which checks are said first: a failure, a hidden result, a pass with more work after it, a pass, one that ran in another tree only. */
const checkRank = (c) => (c.elsewhere ? 4 : c.outcome === 'fail' ? 0 : c.outcome === 'masked' ? 1 : c.later ? 2 : 3);

/** One check in words, and after it who ran it, where, and that more changes came after it, each where the record says so. */
function checkWords(c) {
  const said = t(own(CHECKED, c.outcome), { what: t(own(CHECK_KIND, c.cat)) });
  const by = c.agent ? t('flow.after.agent', { check: said }) : said;
  const where = c.elsewhere ? t('flow.after.elsewhere', { check: by }) : by;
  return c.later ? t('flow.after.later', { check: where }) : where;
}

/**
 * What stands in the record after a directive (src/core/outcome.js afterDirectives), in words: the files, the checks, the
 * subagents and the background work, how the turn ended. The order is all that is said, never that the directive
 * caused it. '' for nothing to say, and for words this version does not know.
 * @param {object|null|undefined} after
 */
export function afterWords(after) {
  if (!after) return '';
  const said = [];
  if (after.files) said.push(t(after.least ? 'flow.after.files.min' : 'flow.after.files', { n: after.files }));
  else if (after.shellOnly) said.push(t('flow.after.shell'));
  else if (after.scratchOnly) said.push(t('flow.after.scratch'));
  const checks = (after.checks ?? []).filter((c) => own(CHECKED, c.outcome) && own(CHECK_KIND, c.cat)).sort((a, b) => checkRank(a) - checkRank(b));
  said.push(...checks.slice(0, CHECKS_SAID).map(checkWords));
  if (checks.length > CHECKS_SAID) said.push(t('flow.after.more', { n: checks.length - CHECKS_SAID }));
  if (after.agents) said.push(t('flow.after.agents', { n: after.agents }));
  if (after.jobs) said.push(t('flow.after.jobs', { n: after.jobs }));
  const end = own(AFTER_END, after.end);
  if (end) said.push(t(end));
  if (after.none) said.push(t('flow.after.none'));
  if (!said.length) return '';
  const what = t('flow.after', { what: said.join(' · ') });
  return after.with ? t('flow.after.with', { what, n: after.with }) : what;
}

/** What a directive or a queued item came to by itself, in words: directiveOutcome() says the rest. '' with no outcome to say. */
function deliveredWords(x) {
  const o = x?.outcome;
  if (waking(o, x?.via)) return t('dir.waking');
  return o ? tOr(`flow.out.${o}`, tOr(`dir.${o}`, '')) : '';
}

/**
 * What followed a ledger entry, in the words its row says: how the call of an approval request ended (`came`, cameWords),
 * or what stands in the record after a directive or a queued item (`after`, afterWords). '' for nothing, and for an entry
 * whose own outcome has no word here: its row is silent, and what followed it is not said. Both surfaces ask this one
 * question before a tip, a line or a note about such words (web/js/flow.js ledgerTip, the cockpit's decisions window).
 */
export function followedWords(x) {
  if (x?.kind === 'approval') return decidedWords(x) && cameWords(x.came, { denied: deniedHere(x) });
  return (x?.kind === 'directive' || x?.kind === 'queued') && deliveredWords(x) ? afterWords(x.after) : '';
}
/**
 * Do the words of what followed an entry rest on what was not seen: no edit and no check, none before the human's next
 * words, or edit tools that changed no project file? Then more may have been done than they say, and what may not show
 * is said beside them (flow.after.unseen.tip): in the page's tip and at the foot of the cockpit's decisions window.
 */
export const restsOnUnseen = (x) => followedWords(x) !== '' && !!(x.after?.none || x.after?.scratchOnly || x.after?.end === 'cut');
/**
 * Do the words of an approval request say only that its call started work in the background? They say nothing of an end:
 * the page's tip and the foot of the cockpit's decisions window say that, and where how the work went stands if it is
 * listed (a subagent's may not be: src/core/jobs.js reads the session's own).
 */
export const onlyLaunched = (x) => x?.kind === 'approval' && x.came?.what === 'launched' && followedWords(x) !== '';
/** The words said of an entry, and after them what followed it. */
const followedBy = (said, followed) => (followed ? t('flow.came', { said, came: followed }) : said);

/**
 * What became of an approval request in the ledger, in words: what it came to (decidedWords) and then how its call ended
 * (followedWords), each where there is something to say; '' with no decision to say.
 * @param {{outcome?:string|null, reason?:string|null, came?:object}} x @param {boolean} [headless]
 */
export function approvalOutcome(x, headless = false) {
  return followedBy(decidedWords(x, headless), followedWords(x));
}

/** What a question or a plan the session asked came to: decided at the tower where the hook applied it (AT_TOWER), else as the transcript says. */
export function askOutcome(x) {
  const o = x?.outcome;
  if (x?.via === 'tower' && Object.hasOwn(AT_TOWER, o ?? '')) return t(AT_TOWER[o]);
  return o ? tOr(`flow.out.${o}`, '') : '';
}

/**
 * Whether a desk item (its status) or a ledger entry (its outcome) is a wake in flight: claimed by a wake waiter (via
 * 'Wake', D93; src/core/flow.js decisionsOf keeps the via for it). Every surface calls it the same: waking.
 * @param {unknown} status @param {unknown} via @returns {boolean}
 */
export function waking(status, via) {
  return status === 'claimed' && via === 'Wake';
}

/**
 * What a directive or a queued item in the ledger came to, in words: one a wake waiter holds is waking — the word the
 * composer's item, the watch and the rail say (dir.waking, the status word beside the other outcomes; D46) —, any other
 * by its outcome, and then what followed it (followedWords) where there is something to say. '' with no outcome to say.
 * @param {{kind?:string, outcome?:string|null, via?:string|null, after?:object}} x
 */
export function directiveOutcome(x) {
  return followedBy(deliveredWords(x), followedWords(x));
}

/**
 * Why, in words: the reason an approval request went back to the terminal or was answered by none (gaveBackWhy, headless
 * said as such), or why a queued item waits. '' for anything else.
 * @param {{kind?:string, reason?:string|null}} x @param {boolean} [headless]
 */
export function reasonWords(x, headless = false) {
  if (!x?.reason) return '';
  if (x.kind === 'approval') return gaveBackWhy(x.reason, { headless });
  if (x.kind === 'directive' || x.kind === 'queued') return tOr(`item.held.${x.reason}`, '');
  return '';
}

/**
 * All a ledger row says of its entry, the same on the page and in the cockpit (D46): what it came to, its reason beside
 * that (reasonWords), and what followed it after both (followedWords) — said before its reason, the reason would read as
 * that of what followed. A reason with nothing before it keeps its dash.
 * @param {object} x the entry · @param {(x:object, headless:boolean) => string} outcomeOf what an entry came to, in the
 *   words of the surface that asks (web/js/flow.js ledgerOutcome, the cockpit's outcomeWords) · @param {boolean} [headless]
 */
export function ledgerWords(x, outcomeOf, headless = false) {
  const said = outcomeOf(x.came || x.after ? { ...x, came: null, after: null } : x, headless);
  const why = reasonWords(x, headless);
  return followedBy(why ? `${said} — ${why}` : said, followedWords(x));
}

/**
 * Each reason a session cannot be woken (src/core/wake.js WAKE_WHY, the server's one judgement: D46) with its words: an
 * explicit map (C7), no key built from the word. A reason this version does not know says nothing.
 */
export const WAKE_WHY_WORDS = {
  off: 'wake.why.off', nohook: 'wake.why.nohook', old_claude: 'wake.why.old_claude', unknown_claude: 'wake.why.unknown_claude',
  limited: 'wake.why.limited', limit: 'wake.why.limit', interrupted: 'wake.why.interrupted', failed: 'wake.why.failed',
  unknown_process: 'wake.why.unknown_process', stopping: 'wake.why.stopping', expired: 'wake.why.expired', lost: 'wake.why.lost',
  evicted: 'wake.why.evicted', moved: 'wake.why.moved', not_armed: 'wake.why.not_armed',
  handed: 'wake.why.handed',
};

/** The reasons whose words carry a figure of the row's (src/core/wake.js wakeState vars: {v} {min} {n}). */
const WAKE_WHY_FIGURE = { old_claude: 'v', expired: 'min', evicted: 'n' };
/**
 * A wake the tower would not take now (409 wake_not_ready), in the words the composer's line has for the reason it gave
 * (`why`, I3) — never the list of guesses its code alone allows (lesson 8). The page and the cockpit say it alike (D46).
 * A reason whose words carry a figure takes the row's (`rowWake`, the session's `wake` as the screen has it) where the
 * row says the same reason. Null where the answer names no reason these words know, or a figure neither carries: the
 * tower's code says it then.
 * @param {string|null|undefined} code @param {unknown} why @param {{why?:string, vars?:object}|null|undefined} rowWake
 * @returns {string|null}
 */
export function wakeRefusal(code, why, rowWake) {
  if (code !== 'wake_not_ready' || typeof why !== 'string' || !Object.hasOwn(WAKE_WHY_WORDS, why)) return null;
  const vars = rowWake?.why === why && rowWake.vars && typeof rowWake.vars === 'object' ? rowWake.vars : null;
  const figure = WAKE_WHY_FIGURE[why];
  if (figure && (vars?.[figure] === undefined || vars[figure] === null)) return null;
  return t(WAKE_WHY_WORDS[why], vars ?? undefined);
}
/** From this many wakes without a prompt of the human's the composer warns (src/core/wake.js WAKE_STREAK_WARN: a test holds them equal). */
export const WAKE_STREAK_WARN = 7;
/** The rests a wake may end (src/core/wake.js resting): a test holds them equal. */
const RESTING = { your_turn: ['turn_done'], idle: ['reviewed', 'parked'], working: ['background'] };
/** The Claude Code a wake needs (src/core/version.js WAKE_MIN_CLAUDE: a test holds them equal). */
export const WAKE_MIN_CLAUDE = '2.1.345';
/** A version exactly as Claude Code writes it (src/core/version.js): major.minor.patch in plain digits, no leading zero. */
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const VERSION_MAX = 32;
/** The three numbers of a version as src/core/version.js versionParts reads them, or null: a form not seen is not known. */
function versionParts(v) {
  if (typeof v !== 'string' || v.length > VERSION_MAX) return null;
  const m = VERSION.exec(v);
  const parts = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  return parts && parts.every(Number.isSafeInteger) ? parts : null;
}
/**
 * Whether a version is known to be WAKE_MIN_CLAUDE or newer — src/core/version.js versionAtLeast(v, WAKE_MIN_CLAUDE) ===
 * true, which the page cannot import (a test holds them equal): not known is not new enough.
 */
function wakesOn(v) {
  const x = versionParts(v);
  const min = versionParts(WAKE_MIN_CLAUDE);
  if (!x) return false;
  for (let i = 0; i < 3; i += 1) if (x[i] !== min[i]) return x[i] > min[i];
  return true;
}

/**
 * Whether waking would reach a session were the policy on: hooked, not headless, its process seen alive, resting, and its
 * Claude Code known to be new enough (the row's `version`: the one wakeState judged, Index.versionOf) — what
 * src/core/wake.js wakeState asks before it looks for a waiter. Only such a session's composer says that waking is off
 * (the lead's rule for wake.why.off: not a working, a closed or a headless one — D80, D100 —, nor one turning the key on
 * would only tell it is too old, or whose version is not known: then nothing is said).
 */
function wakeApplies(s) {
  const alive = s.alive === true || (s.alive === undefined && s.live === true);
  const reasons = RESTING[s.status?.state];
  return s.hooked === true && s.headless !== true && alive && Array.isArray(reasons) && reasons.includes(s.status.reason) && wakesOn(s.version);
}

/**
 * What a session's composer adds about waking to its line on when a directive goes, adding no line (D80): the row's
 * `wake` as the tower judged it (src/core/wake.js wakeState), said, never judged again here (D46, C7).
 *   ready, woken many times without a prompt of the human's     the streak (wake.streak {n}): Claude Code may stop such wakes
 *   not ready, the policy off, a session waking would reach     that waking is off, and the key that turns it on (wake.why.off)
 *   not ready for a reason                                      "cannot be woken", the reason as its title ({v} {min} {n})
 *   anything else (no `wake`: a snapshot, an older tower)       nothing
 * @param {object|null} s the session row or detail
 * @returns {{kind:'streak'|'off'|'no', key:string, vars?:object}|null}
 */
export function wakeNotes(s) {
  const wake = s && typeof s === 'object' && s.wake && typeof s.wake === 'object' ? s.wake : null;
  if (!wake) return null;
  if (wake.ready === true) return Number.isInteger(wake.streak) && wake.streak >= WAKE_STREAK_WARN ? { kind: 'streak', key: 'wake.streak', vars: { n: wake.streak } } : null;
  if (wake.why === 'off') return wakeApplies(s) ? { kind: 'off', key: WAKE_WHY_WORDS.off } : null;
  if (typeof wake.why !== 'string' || !Object.hasOwn(WAKE_WHY_WORDS, wake.why)) return null;
  const vars = wake.vars && typeof wake.vars === 'object' ? wake.vars : null;
  return vars ? { kind: 'no', key: WAKE_WHY_WORDS[wake.why], vars } : { kind: 'no', key: WAKE_WHY_WORDS[wake.why] };
}
