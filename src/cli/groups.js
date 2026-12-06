// How a terminal lays out the words of wave B (web/js/words.js sinceWords, accountWords, metaWords, compactionWords):
// pieces in the order a narrow row keeps them, their groups parted by one separator piece ['dim', ' · ']. A row with no
// room drops groups from the right (fitGroups); the stream wraps whole groups onto more lines (wrapGroups). A group is
// never re-worded here (D46): only kept, cut when it alone is wider than the row, or moved to the next line.
import { cells as termCells, fit } from './term.js';

const textOf = (p) => String((Array.isArray(p) ? p[1] : p) ?? '');
const isSep = (p) => Array.isArray(p) && p[0] === 'dim' && p[1] === ' · ';
const sep = () => ['dim', ' · '];
const widthOf = (pieces, cells) => pieces.reduce((n, p) => n + cells(textOf(p)), 0);
const join = (groups) => groups.flatMap((g, i) => (i ? [sep(), ...g] : g));

/** The groups of the words: what lies between their separator pieces. */
export function groupsOf(pieces) {
  const out = [[]];
  for (const p of Array.isArray(pieces) ? pieces : []) { if (isSep(p)) out.push([]); else out.at(-1).push(p); }
  return out.filter((g) => g.length);
}

/** Pieces cut to `max` cells, the one that does not fit ending in "…". */
function clip(pieces, max, cells) {
  const out = [];
  let used = 0;
  for (const p of pieces) {
    const text = textOf(p);
    const w = cells(text);
    if (used + w <= max) { out.push(p); used += w; continue; }
    const cut = fit(text, max - used);
    if (cut) out.push(Array.isArray(p) ? [p[0], cut] : cut);
    break;
  }
  return out;
}

/**
 * The words on one row of `max` cells: whole groups from the left while they fit; the first group alone is cut to the
 * row when it is wider than it — or, with `whole`, nothing is said rather than part of a group.
 * @param {any[]|null} pieces @param {number} max @param {{cells?:(text:string)=>number, whole?:boolean}} [o]
 */
export function fitGroups(pieces, max, { cells = termCells, whole = false } = {}) {
  const groups = groupsOf(pieces);
  if (!groups.length || !(max > 0)) return [];
  const kept = [];
  for (const g of groups) {
    if (widthOf(join([...kept, g]), cells) > max) break;
    kept.push(g);
  }
  if (kept.length) return join(kept);
  return whole ? [] : clip(groups[0], max, cells);
}

/**
 * The words on as many lines of `max` cells as they take, whole groups on each: `first` before the first line's (a head
 * word and its separator), `indent` before every other. A group wider than a line alone is cut to it.
 * @param {any[]|null} pieces @param {number} max @param {{first?:any[], indent?:string, cells?:(text:string)=>number}} [o]
 * @returns {any[][]}
 */
export function wrapGroups(pieces, max, { first = [], indent = '   ', cells = termCells } = {}) {
  const groups = groupsOf(pieces);
  if (!groups.length) return [];
  const lines = [];
  let line = [...first];
  let filled = false;            // whether the line holds a group yet (the first line may hold only the head)
  for (const g of groups) {
    const next = filled ? [...line, sep(), ...g] : [...line, ...g];
    if (widthOf(next, cells) <= max) { line = next; filled = true; continue; }
    // No room on this line: it goes as it is (a head alone without its separator), and the group starts the next one.
    const bare = !filled && !line.length;
    if (!bare) lines.push(filled ? line : line.filter((p, i) => !(i === line.length - 1 && isSep(p))));
    const lead = bare ? [] : [['', indent]];
    const fresh = [...lead, ...g];
    line = widthOf(fresh, cells) <= max ? fresh : [...lead, ...clip(g, Math.max(1, max - widthOf(lead, cells)), cells)];
    filled = true;
  }
  lines.push(line);
  return lines;
}
