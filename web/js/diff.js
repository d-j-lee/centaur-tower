// A line diff, for "what this session did to this file" in the workspace viewer: the old and the new text of one Edit,
// or two writes of one file, as the lines removed, added and kept. It imports nothing (the tests and the page take it
// as it is) and touches no document.
//
// - The lines both sides share at the start and at the end are set aside first: an edit of a long file is one short
//   middle, and the work is linear in the rest.
// - The middle is compared by its longest common subsequence. That work grows with the product of the two lengths, so a
//   middle longer than `max` lines on either side is not compared line by line: it is shown removed, then added, and
//   the answer says so (`capped`).
// - A text is split at its line breaks (\n, or \r\n); a last line break does not make an empty last line.

/** The longest middle (on either side) compared line by line. */
export const MAX_LINES = 1500;

/** @param {string} text @returns {string[]} */
export function splitLines(text) {
  const s = String(text ?? '');
  if (!s) return [];
  const lines = s.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * @param {string} before @param {string} after
 * @param {{max?:number}} [o] max: the longest middle compared line by line
 * @returns {{rows:{op:'='|'-'|'+', a:number|null, b:number|null, text:string}[], added:number, removed:number, capped:boolean}}
 *   rows in reading order; a and b: the line's number (from 1) in before and in after
 */
export function diffLines(before, after, { max = MAX_LINES } = {}) {
  const a = splitLines(before);
  const b = splitLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const rows = [];
  for (let i = 0; i < head; i += 1) rows.push({ op: '=', a: i + 1, b: i + 1, text: a[i] });
  const n = endA - head;
  const m = endB - head;
  const capped = n > max || m > max;
  let added = 0;
  let removed = 0;
  if (capped || n === 0 || m === 0) {
    for (let i = head; i < endA; i += 1) { rows.push({ op: '-', a: i + 1, b: null, text: a[i] }); removed += 1; }
    for (let j = head; j < endB; j += 1) { rows.push({ op: '+', a: null, b: j + 1, text: b[j] }); added += 1; }
  } else {
    // lcs[i * w + j]: the longest common subsequence of a[head + i ..] and b[head + j ..].
    const w = m + 1;
    const lcs = new (Math.min(n, m) > 0xffff ? Uint32Array : Uint16Array)((n + 1) * w);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        lcs[i * w + j] = a[head + i] === b[head + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[head + i] === b[head + j]) { rows.push({ op: '=', a: head + i + 1, b: head + j + 1, text: a[head + i] }); i += 1; j += 1; }
      // Removals before additions where either would do: "old, then new" reads as a change.
      else if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) { rows.push({ op: '-', a: head + i + 1, b: null, text: a[head + i] }); removed += 1; i += 1; }
      else { rows.push({ op: '+', a: null, b: head + j + 1, text: b[head + j] }); added += 1; j += 1; }
    }
  }
  const shift = endB - endA;
  for (let i = endA; i < a.length; i += 1) rows.push({ op: '=', a: i + 1, b: i + 1 + shift, text: a[i] });
  return { rows, added, removed, capped };
}

/**
 * The rows to show: every change with `context` kept lines around it; each longer run of kept lines is one fold.
 * @param {{op:string}[]} rows from diffLines() @param {number} [context]
 * @returns {({op:'='|'-'|'+', a:number|null, b:number|null, text:string}|{op:'skip', n:number})[]}
 */
export function foldRows(rows, context = 3) {
  const out = [];
  let run = [];
  const flush = (first, last) => {
    // A run between two changes keeps `context` lines on each side; at the start or the end, only next to the change.
    const keepHead = first ? 0 : context;
    const keepTail = last ? 0 : context;
    if (run.length <= keepHead + keepTail + 1) { out.push(...run); run = []; return; }
    out.push(...run.slice(0, keepHead));
    out.push({ op: 'skip', n: run.length - keepHead - keepTail });
    out.push(...run.slice(run.length - keepTail));
    run = [];
  };
  let seenChange = false;
  for (const r of rows) {
    if (r.op === '=') { run.push(r); continue; }
    if (run.length) flush(!seenChange, false);
    seenChange = true;
    out.push(r);
  }
  if (run.length) {
    if (seenChange) flush(false, true);
    else out.push(...run);
  }
  return out;
}
