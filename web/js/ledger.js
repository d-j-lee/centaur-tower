// The words of what became of a request the tower did not decide and of a decision in the ledger, shared by the page —
// the rail and the band's trace (web/js/pending.js), the decisions ledger and a turn's decisions row (web/js/flow.js) —
// and the cockpit's flow window (src/cli/cockpit/overlays/flow.js): one account of one decision on every surface (D46).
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

/**
 * What an approval request in the ledger came to (src/core/flow.js decisionsOf: the desk's decision, `stopped`, `passed`,
 * or none), in words; never a code. One nobody answered at the tower (unanswered()) says so, in any session. In a
 * headless session a request given back to the terminal had none to ask in and was denied (GROUND-TRUTH §3), one that
 * expired ended with no terminal to ask, and a permission check not answered here was denied (H8). An outcome of a shape
 * not known here claims nothing.
 * @param {{outcome?:string|null, reason?:string|null}} x @param {boolean} [headless]
 */
export function approvalOutcome(x, headless = false) {
  const o = x?.outcome;
  if (!o) return '';
  if (o === 'withdrawn' && unanswered(x.reason, headless)) return t('f.ans.unanswered');
  if (headless === true && o === 'withdrawn') return t('flow.ap.withdrawn.headless');
  if (headless === true && o === 'expired') return t('flow.ap.expired.headless');
  if (headless === true && o === 'handback') return t('flow.ap.handback.headless');
  return tOr(`flow.ap.${o}`, '');
}

/** What a question or a plan the session asked came to: decided at the tower where the hook applied it (AT_TOWER), else as the transcript says. */
export function askOutcome(x) {
  const o = x?.outcome;
  if (x?.via === 'tower' && Object.hasOwn(AT_TOWER, o ?? '')) return t(AT_TOWER[o]);
  return o ? tOr(`flow.out.${o}`, '') : '';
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
