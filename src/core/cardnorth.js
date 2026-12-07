// The north star an approval card shows beside the command it is to decide on (D81). Apart from northstar.js, which the
// hook runs (its code is held to the released version, D62): the card's rule is the tower's alone.
import { northStarOf } from './northstar.js';

const isText = (v) => typeof v === 'string';

/**
 * The north star an approval card shows, with where it came from: the human's pin, unless it is one read from disk that
 * they have not confirmed in this run (it may have been planted while no tower ran, D6); else the first prompt that
 * states the work (northStarOf), unless the session is headless — its prompts came from `claude -p`, written by a script
 * or by another session (D63); else none. A confirmed pin is the human's word on any session. Pure: the index cuts and
 * masks the text as it does the row's north star (Index.approvalNorthStar).
 * @param {{pin?:{text:string, confirmed?:boolean}|null, intents?:object[], headless?:boolean}} [s]
 * @returns {{text:string, source:'human'|'first-prompt'}|null}
 */
export function cardNorthStar({ pin = null, intents = [], headless = false } = {}) {
  if (pin && isText(pin.text) && pin.text && pin.confirmed !== false) return { text: pin.text, source: 'human' };
  if (headless === true) return null;
  const first = northStarOf(intents);
  return first ? { text: first.text, source: 'first-prompt' } : null;
}
