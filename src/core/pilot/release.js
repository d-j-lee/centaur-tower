// Whether a pilot item (origin `pilot`, D111) may go out at this hook point.
//
// At a `Stop` it is the D35 guard itself (releaseFor). Mid-turn (`PreToolUse`, `PostToolBatch`) the turn has not
// ended, so nobody knows yet whether it ends on a question, and releaseFor would hold every item there (as
// `unknown_end`, unless off, the chain or a stop said so first): mid-turn only what was settled since the human last
// prompted is asked — a stop, a refusal (a deny, a plan rejected), a request that went back to the terminal
// (withdrawn, expired, handed back). An approval not yet decided holds nothing: a pilot item goes while one waits.
// The chain counts turn-end items and is a turn end's too. Anywhere else (a prompt, a session start, a wake) a pilot
// item does not go.
//
// Pure: the caller feeds it the same facts it feeds releaseFor, and it reads no clock. Not in the hook closure.
import { releaseFor } from '../release.js';

/** Every hook point a pilot item may go out at. */
export const PILOT_POINTS = Object.freeze(['PreToolUse', 'PostToolBatch', 'Stop']);

/**
 * Whether a pilot item may go out now. `why` is always one of HELD_WHY (src/core/release.js). In this order: a point
 * not in PILOT_POINTS is `off`; at a `Stop` the answer is releaseFor's for the same facts; mid-turn stopped, denied,
 * withdrawn.
 * @param {{via?:string, chain?:number, chainUsed?:number, stoppedSince?:boolean, endsOnQuestion?:boolean|null, deniedSince?:boolean, withdrawnSince?:boolean, passedOnly?:boolean}} [facts]
 *   via: the hook point asking; the rest as releaseFor reads them — mid-turn stoppedSince: only `true` holds;
 *   deniedSince and withdrawnSince: only `false` says "no", anything else holds; passedOnly: only `true` words a
 *   withdrawal hold as `passed`
 * @returns {{ok:true} | {ok:false, why:'off'|'chain'|'stopped'|'question'|'unknown_end'|'denied'|'withdrawn'|'passed'}}
 */
export function pilotRelease({ via, chain, chainUsed, stoppedSince, endsOnQuestion, deniedSince, withdrawnSince, passedOnly } = {}) {
  if (!PILOT_POINTS.includes(via)) return { ok: false, why: 'off' };
  if (via === 'Stop') return releaseFor({ chain, chainUsed, stoppedSince, endsOnQuestion, deniedSince, withdrawnSince, passedOnly });
  if (stoppedSince === true) return { ok: false, why: 'stopped' };
  if (deniedSince !== false) return { ok: false, why: 'denied' };
  if (withdrawnSince !== false) return { ok: false, why: passedOnly === true ? 'passed' : 'withdrawn' };
  return { ok: true };
}
