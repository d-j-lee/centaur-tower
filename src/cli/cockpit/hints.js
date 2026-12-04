// Key-hint rows that fit by whole items. A hint row is items (`key word`) joined by " · "; when it does not fit, items give
// way whole, never cut mid-word, so what a row still names is a key that still works as named. The footer's row D and
// every window's key row fit this way; the approval window's (src/cli/tty/approve.js) can too, since this module imports
// nothing of the cockpit's.
import { cells, steady } from '../term.js';

/**
 * Row D of the footer: the newer window keys (p, h, g) give way first, then the others from the right, then s; the keys a
 * new user needs most (? help, q quit) and the ones a row is about (A to attach, Ctrl+S and Esc in the editor) stay.
 */
export const FOOTER_HINTS = Object.freeze({ firstOut: Object.freeze(['p', 'h', 'g']), lastOut: Object.freeze(['s']), kept: new Set(['?', 'q', 'A', 'Ctrl+S', 'Esc']) });
/** A window's key row: the items give way from the right; the keys that close it (Esc, q) stay. */
export const WINDOW_HINTS = Object.freeze({ firstOut: Object.freeze([]), lastOut: Object.freeze([]), kept: new Set(['Esc', 'q']) });

/**
 * The hints of `text` that fit in `max` cells, whole items only, in their order. Cells are counted as the caller draws
 * them (`measure`; by default the steady alphabet's, as the cockpit draws). What gives way: `firstOut` by key, then the
 * items from the right that are neither kept nor in `lastOut`, then `lastOut` by key. The kept items stay; what still
 * does not fit is the caller's to cut.
 * @param {string} text @param {number} max
 * @param {{firstOut?:string[], lastOut?:string[], kept?:Set<string>, measure?:(s:string)=>number}} [order]
 */
export function fitHints(text, max, { firstOut = [], lastOut = [], kept = WINDOW_HINTS.kept, measure = (s) => cells(steady(s)) } = {}) {
  let items = String(text ?? '').split(' · ');
  const keyOf = (item) => item.split(' ')[0];
  const fits = () => measure(items.join(' · ')) <= max;
  const drop = (k) => { const at = items.findLastIndex((item) => keyOf(item) === k); if (at !== -1) items.splice(at, 1); };
  for (const k of firstOut) { if (fits()) return items.join(' · '); drop(k); }
  for (let i = items.length - 1; i >= 0 && !fits(); i -= 1) {
    const k = keyOf(items[i]);
    if (!kept.has(k) && !lastOut.includes(k)) items.splice(i, 1);
  }
  for (const k of lastOut) { if (fits()) break; drop(k); }
  items = items.length ? items : [String(text ?? '')];
  return items.join(' · ');
}
