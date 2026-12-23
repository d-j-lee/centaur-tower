// A line diff, for "what this session did to this file" in the workspace viewer: the old and the new text of one Edit,
// or two writes of one file, as the lines removed, added and kept. It imports nothing (the tests and the page take it
// as it is) and touches no document.
//
// - The lines both sides share at the start and at the end are set aside first: an edit of a long file is one short
//   middle, and the work is linear in the rest.
// - The middle is compared by its longest common subsequence. That work grows with the product of the two lengths, so a
//   middle longer than `max` lines on either side is not compared line by line: it is shown removed, then added, and
//   the answer says so (`capped`).
// - A text is split at its line breaks (\n, or \r\n); a last line break does not make an empty last line. What the line
//   diff cannot see — the line endings, the final line break — is said by quietChanges().
// - The text of the file before each call is rebuilt from the calls themselves (rebuild()): never past REBUILD_MAX
//   characters, which a replace all can multiply a small answer into, and never past REBUILD_WORK of work, which a few
//   KB of replace-alls over such a text would otherwise ask for.
// - What the page draws of an answer is planned here too (drawPlan()): DRAW_ROWS rows and DRAW_CHARS characters at
//   first (a hidden character drawn as a mark counts MARK_COST more), the newest calls first, LINE_CHARS of a line, and
//   a bounded page more on each ask, so neither the drawing nor the comparing grows with the calls past it, nor the
//   drawing with how long a rebuilt text's lines are or what they hold.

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

/**
 * The longest text rebuild() builds, in characters. A real file is not this long; a replace all of one character by a
 * long text, on a long text, is (the answer is small, the text it builds is their product). Past it the rebuilding stops.
 */
export const REBUILD_MAX = 4 * 1024 * 1024;

/**
 * The work rebuild() may do for one answer, and have the page do comparing what it built, counted in characters: each
 * character an edit scans or builds is 1, each match of a replace all MATCH_COST, each line of a text a whole write is
 * compared with LINE_COST (each takes about that many characters' time). What is drawn of it is not counted here:
 * drawPlan() bounds that apart, in rows and in characters. REBUILD_MAX bounds how long a text gets; this bounds how
 * often a long one is gone over: a few KB of replace-alls can each go over 4 M characters. A real file's last fifty
 * calls stay far below it. Past it the rebuilding stops for the rest of the answer.
 */
export const REBUILD_WORK = 32 * REBUILD_MAX;
export const MATCH_COST = 32;
export const LINE_COST = 256;

const CELL_TOOL = 'NotebookEdit';
const KNOWN = (before) => ({ before, tooLarge: false, tooMuch: false });

/** How many lines a text has (its line breaks, and one), counted no further than one past `most`. */
function linesUpTo(text, most) {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && n <= most; i = text.indexOf('\n', i + 1)) n += 1;
  return n;
}

/**
 * The text of the file before each call, as far as the calls themselves say: a whole write says it all, an edit changes
 * it where its old text is found once (or everywhere, for replace all). A cut or failed call, or an old text not found,
 * leaves it unknown until the next whole write. A notebook cell's edit is not the file: it is passed over, so the next
 * write or edit is compared with the last text known without it. When a text would pass `max`, it is not built: that
 * call says so (`tooLarge`) and the text is unknown until the next whole write. The size of a replace all is counted
 * before it is applied. The work has a budget (`work`, see REBUILD_WORK), spent before each piece is done: the call that
 * would pass it says so (`tooMuch`), and it and every call after it are shown with their own text.
 * @param {{content?:string|null, edits?:{old:string, new:string, all?:boolean}[]|null, cell?:object, failed?:boolean, pending?:boolean, cut?:boolean, tool?:string}[]} calls
 * @param {{max?:number, work?:number}} [o]
 * @returns {{before:string|null, tooLarge:boolean, tooMuch:boolean}[]} before: the text before the call, null when not
 *   known or not to be compared
 */
export function rebuild(calls, { max = REBUILD_MAX, work = REBUILD_WORK } = {}) {
  let known = null;
  let left = work;
  let spent = false;
  const stop = (before) => { spent = true; known = null; return { before, tooLarge: false, tooMuch: true }; };
  return (Array.isArray(calls) ? calls : []).map((c) => {
    if (spent) return KNOWN(null);
    const before = known;
    if (!c || typeof c !== 'object') return KNOWN(before);
    if (c.cell || c.tool === CELL_TOOL) return KNOWN(null);
    // A whole write is drawn compared with the text before it — failed, pending or cut too: its characters and its lines.
    if (typeof c.content === 'string' && before !== null) {
      if (before.length + LINE_COST > left) return stop(null);
      const cost = before.length + LINE_COST * linesUpTo(before, Math.floor((left - before.length) / LINE_COST));
      if (cost > left) return stop(null);
      left -= cost;
    }
    if (c.failed || c.pending) return KNOWN(before);
    if (typeof c.content === 'string') {
      known = c.cut || c.content.length > max ? null : c.content;
      return KNOWN(before);
    }
    let tooLarge = false;
    if (Array.isArray(c.edits) && known !== null) {
      for (const e of c.edits) {
        if (known === null || typeof e?.old !== 'string' || typeof e?.new !== 'string' || !e.old) { known = null; break; }
        // Finding the old text scans the text: that is the least an edit costs.
        if (known.length + MATCH_COST > left) return stop(before);
        const at = known.indexOf(e.old);
        if (at < 0 || (!e.all && known.indexOf(e.old, at + 1) >= 0)) { known = null; break; }
        // The matches of a replace all are counted before anything is built, and no further than the text's bound and
        // the budget allow.
        const grow = e.new.length - e.old.length;
        const most = Math.floor((left - known.length) / MATCH_COST);
        let times = 1;
        if (e.all) {
          for (let i = known.indexOf(e.old, at + e.old.length); i >= 0 && times <= most && known.length + times * grow <= max; i = known.indexOf(e.old, i + e.old.length)) times += 1;
        }
        const size = known.length + times * grow;
        if (size > max) { known = null; tooLarge = true; break; }
        const cost = known.length + size + times * MATCH_COST;
        if (times > most || cost > left) return stop(before);
        left -= cost;
        known = e.all ? known.split(e.old).join(e.new) : known.slice(0, at) + e.new + known.slice(at + e.old.length);
      }
      if (c.cut) known = null;
    }
    return { before, tooLarge, tooMuch: false };
  });
}

/** Diff rows the edits panel draws at first, across all of an answer's calls: the newest calls first. */
export const DRAW_ROWS = 2000;
/** Rows one diff draws at first, at most. */
export const FIRST_ROWS = 120;
/** Rows each ask of the human adds: more of a diff, a diff past the budget, a folded call. */
export const PAGE_ROWS = 500;
/**
 * Characters of one line drawn at first; each ask for more of it draws this many more. A line of prose is shorter (the
 * longest of this project's documents is about 7,000); a rebuilt text can hold a line of REBUILD_MAX characters.
 */
export const LINE_CHARS = 10_000;
/**
 * Characters the panel draws at first, across all of an answer's calls, the newest first: a line counts what is drawn
 * of it. DRAW_ROWS bounds the rows, this what they hold: a row takes about as long to lay out as its characters.
 */
export const DRAW_CHARS = 400_000;
/** Characters each ask of the human adds at most: a page is PAGE_ROWS rows and no more than this. */
export const PAGE_CHARS = 100_000;

/**
 * The characters the page draws as a mark of their own (format.js HIDDEN, by the same class: a unit test holds them
 * equal): the bidi controls, the paragraph and line ends that are not a line feed, the invisible characters that
 * ordinary text has no use for (a BOM, a zero-width space, a word joiner), and the tag characters, one mark each for
 * their two UTF-16 units. Counted for the budgets, the tags of the three subdivision flags the page draws as they are
 * (format.js EMOJI_TAGS) count as marks too: a drawing that costs less than counted, never more.
 */
export const MARKS = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\r\u001C-\u001E\u0085\u2028\u2029\u{E0000}-\u{E007F}]/u;
const MARKS_ALL = new RegExp(MARKS.source, 'gu');
const BREAKS_ALL = /\n/g;
/**
 * What a mark costs the drawing budgets, in characters: it is an element of its own ("⟨U+202E⟩", with its tooltip),
 * and takes the page about as long to draw as this many characters of text.
 */
export const MARK_COST = 32;

/** Where a line drawn `width` characters wide is cut: at `width`, or one before when that would split a surrogate pair. */
export function cutAt(text, width) {
  const s = String(text ?? '');
  if (s.length <= width) return s.length;
  const c = s.charCodeAt(width - 1);
  return c >= 0xd800 && c <= 0xdbff ? width - 1 : width;
}

/** How many characters of row `k` of a piece of drawPlan() are drawn at most: LINE_CHARS, and as many more as were asked. */
export function rowWidth(piece, k) {
  return LINE_CHARS + (piece?.wide?.get(k) ?? 0);
}

/**
 * The space separators other than the space: every one of Unicode's Zs but U+0020 — a no-break space (U+00A0), a
 * narrow one (U+202F), a figure space (U+2007), the en, em and other spaces (U+2000–U+200A), an ideographic space
 * (U+3000), the Ogham space mark (U+1680) and the rest. One that ends a changed line is in its trailing run (trailOf())
 * and drawn as ⍽ (trailDrawn()), the ISO 9995-7 symbol for a no-break space: unlike a space's "·" and a tab's "→". All
 * of them are one UTF-16 unit.
 */
const AS_SPACE = /[^\P{Zs} ]/u;
const AS_SPACE_ALL = /[^\P{Zs} ]/gu;

/**
 * The characters seen as a space inside a line (seenAs()): those of AS_SPACE drawn blank, which is all of them but U+1680
 * OGHAM SPACE MARK, drawn there as a dash one sees. A line where that dash replaced a space does not read the same. In
 * the trailing run every one of them is drawn ⍽ (trailDrawn()), U+1680 too, and is seen as a space.
 */
const SEEN_SPACE_ALL = /[^\P{Zs}  ]/gu;

/**
 * A line as it is seen: a space separator drawn blank (SEEN_SPACE_ALL), or drawn ⍽ in the trailing run (trailOf()), is
 * a space, and the format characters (Unicode's Cf: zero-width spaces and joiners, a BOM, a soft hyphen, the bidi
 * controls, the tag characters) are not there.
 */
const seenAs = (text) => {
  const body = text.length - trailOf(text);
  return `${text.slice(0, body).replace(SEEN_SPACE_ALL, ' ')}${text.slice(body).replace(AS_SPACE_ALL, ' ')}`.replace(/\p{Cf}/gu, '');
};

/**
 * The rows with each added line marked `unseen` when the line it replaces reads the same: in each run of changed lines,
 * the removed lines and the added ones are paired in order, and a pair whose texts are equal as seen (seenAs()) differs
 * only in characters nobody sees. The page says so on that line: drawn, the two would look the same.
 */
function markUnseen(rows) {
  const out = rows.slice();
  for (let i = 0; i < out.length;) {
    if (out[i].op === '=') { i += 1; continue; }
    let end = i;
    while (end < out.length && out[end].op !== '=') end += 1;
    const removed = [];
    const added = [];
    for (let k = i; k < end; k += 1) (out[k].op === '-' ? removed : added).push(k);
    for (let k = 0; k < Math.min(removed.length, added.length); k += 1) {
      const a = out[removed[k]];
      const b = out[added[k]];
      if (a.text !== b.text && seenAs(a.text) === seenAs(b.text)) out[added[k]] = { ...b, unseen: true };
    }
    i = end;
  }
  return out;
}

/**
 * One diff as the panel draws it: its rows, folded, an added line that differs from the one it replaces only in
 * characters nobody sees marked `unseen`; how many lines it added and removed; what changed when no line did.
 */
export function drawnDiff(before, after) {
  const got = diffLines(before, after);
  return { rows: foldRows(markUnseen(got.rows), 3), added: got.added, removed: got.removed, capped: got.capped, quiet: got.added + got.removed === 0 ? quietChanges(before, after) : null };
}

/** A text drawn as it is (a notebook cell's source), in drawnDiff()'s shape: one row, kept, of all of it. */
const asIs = (text) => ({ rows: [{ op: '=', a: null, b: null, text }], added: 0, removed: 0, capped: false, quiet: null });

/**
 * What of one call is drawn: a whole write against the text before it (all of it added when nothing is known before
 * it, and nothing at all when it is empty too), each edit's old text against its new. A notebook cell is not diffed:
 * its source is drawn as it is, one piece of one row (none when the cell is deleted or its source empty).
 */
function piecesOf(c, before) {
  if (!c || typeof c !== 'object') return [];
  if (c.cell) return c.cell.mode !== 'delete' && typeof c.cell.source === 'string' && c.cell.source ? [{ id: 'c', cell: true, text: c.cell.source }] : [];
  if (typeof c.content === 'string') return before === null && !c.content ? [] : [{ id: 'w', before: before ?? '', after: c.content, numbered: true }];
  return (Array.isArray(c.edits) ? c.edits : []).map((e, i) => ({ id: `e${i}`, before: String(e?.old ?? ''), after: String(e?.new ?? ''), numbered: false }));
}

// What each row of a diff costs to draw at first, found once for each diff (and line width) and kept with it.
const COSTS = new WeakMap();
/**
 * What row `i` of a diff costs the characters of a budget: the characters drawn of it at first (no more than `line`),
 * and MARK_COST more for each of them that is drawn as a mark, or that ends a line — a notebook cell's source is one row
 * of many lines, and legible() draws each line as an element of its own. A fold is a few words: nothing.
 */
function costOf(diff, i, line) {
  let kept = COSTS.get(diff);
  if (!kept || kept.line !== line) { kept = { line, at: new Map() }; COSTS.set(diff, kept); }
  let c = kept.at.get(i);
  if (c === undefined) {
    const r = diff.rows[i];
    const drawn = r.op === 'skip' ? '' : r.text.slice(0, cutAt(r.text, line));
    c = drawn.length + MARK_COST * ((drawn.match(MARKS_ALL)?.length ?? 0) + (drawn.match(BREAKS_ALL)?.length ?? 0));
    kept.at.set(i, c);
  }
  return c;
}

/**
 * The rows of `diff` from `from` on, no more than `most`, that budget `b` ({rows, chars}) holds, each taken from it: a
 * row costs one row and costOf() characters. The first row the characters left do not hold ends the budget: what is
 * older gets none of it. A page (`page`) takes its first row whatever it costs, so that every ask draws something.
 */
function take(diff, from, most, b, line, page = false) {
  let k = 0;
  while (k < most && from + k < diff.rows.length && b.rows > 0) {
    const c = costOf(diff, from + k, line);
    if (c > b.chars && !(page && k === 0)) { b.rows = 0; break; }
    b.rows -= 1;
    b.chars -= c;
    k += 1;
  }
  return k;
}

/**
 * What the edits panel draws of one answer: at most `rows` diff rows (DRAW_ROWS) and `chars` characters (DRAW_CHARS,
 * a mark counting MARK_COST more: costOf()) in all, given to the newest calls first, no more than `first` rows
 * (FIRST_ROWS) to each diff, and no more than `line` characters (LINE_CHARS) of each line. A diff past the budget is its counts alone; a call none of whose diffs got any
 * of it is folded to one line, and none of its diffs is compared — so what the first draw costs grows neither with the
 * calls past the budget nor with how long their lines are. What the human asked for comes on top: a call opened
 * (`opened`, by its key) draws a page of its own (`page` rows, `pageChars` characters); each diff asked for more
 * (`more`, its key → rows) draws that many more, and `next` says how many its next ask adds (a page); each line asked
 * for more (`wide`, a diff's key → the line's row → characters) draws that many more characters of it. A page draws a
 * row at least, whatever it costs.
 * @param {object[]} calls the answer's calls, oldest first @param {{before:string|null}[]} built rebuild(calls)
 * @param {{keys?:string[], rows?:number, chars?:number, first?:number, page?:number, pageChars?:number, line?:number, opened?:Set<string>, more?:Map<string, number>, wide?:Map<string, Map<number, number>>, cache?:Map<string, object>}} [o]
 *   keys: each call's key (its index when not given); cache: the diffs compared so far for this answer, by piece key
 * @returns {{key:string, folded:boolean, edits:number, pieces:{id:string, key:string, numbered:boolean, cell:boolean, diff:object, shown:number, next:number, wide:Map<number, number>|null, chars:number}[]}[]}
 *   edits: how many pieces the call has; pieces: each with its drawnDiff() (a cell's source: one row of it as it is),
 *   how many of its rows are drawn (none when folded), how many rows its next ask adds, the characters asked for its
 *   lines, and the characters it draws in all
 */
export function drawPlan(calls, built, { keys = null, rows = DRAW_ROWS, chars = DRAW_CHARS, first = FIRST_ROWS, page = PAGE_ROWS, pageChars = PAGE_CHARS, line = LINE_CHARS,
  opened = new Set(), more = new Map(), wide = new Map(), cache = new Map() } = {}) {
  const list = Array.isArray(calls) ? calls : [];
  const out = new Array(list.length);
  const shared = { rows, chars };
  for (let k = list.length - 1; k >= 0; k -= 1) {
    const key = keys?.[k] ?? String(k);
    const pieces = piecesOf(list[k], built?.[k]?.before ?? null).map((p) => ({ ...p, key: `${key}/${p.id}` }));
    const own = opened.has(key);
    const asked = pieces.some((p) => (more.get(p.key) ?? 0) > 0);
    if (pieces.length && shared.rows <= 0 && !own && !asked) { out[k] = { key, folded: true, edits: pieces.length, pieces: [] }; continue; }
    const budget = own ? { rows: page, chars: pageChars } : shared;
    // A call opened is a page of its own: it draws a row at least, whatever that row costs.
    let bare = own;
    out[k] = {
      key, folded: false, edits: pieces.length, pieces: pieces.map((p) => {
        let diff = cache.get(p.key);
        if (!diff) { diff = p.cell ? asIs(p.text) : drawnDiff(p.before, p.after); cache.set(p.key, diff); }
        const given = take(diff, 0, first, budget, line, bare);
        if (given > 0) bare = false;
        const shown = Math.min(diff.rows.length, given + (more.get(p.key) ?? 0));
        const next = take(diff, shown, page, { rows: page, chars: pageChars }, line, true);
        const w = wide.get(p.key) ?? null;
        let drawn = 0;
        for (let i = 0; i < shown; i += 1) if (diff.rows[i].op !== 'skip') drawn += cutAt(diff.rows[i].text, line + (w?.get(i) ?? 0));
        return { id: p.id, key: p.key, numbered: !!p.numbered, cell: !!p.cell, diff, shown, next, wide: w, chars: drawn };
      }),
    };
  }
  return out;
}

/**
 * How many spaces, tabs and other space separators (AS_SPACE) a line ends with, counted from its end: one look at each
 * of them. (A pattern anchored at the end, /[ \t]+$/, is tried from every start, and goes over a long run of spaces
 * that does not end the line again from each of its spaces.)
 */
export function trailOf(text) {
  const s = String(text ?? '');
  let i = s.length;
  while (i > 0 && (s[i - 1] === ' ' || s[i - 1] === '\t' || AS_SPACE.test(s[i - 1]))) i -= 1;
  return s.length - i;
}

/**
 * A trailing run (trailOf()) as the page draws it, each kind unlike the others: a space "·", a tab "→", every other
 * space separator "⍽". Two lines that differ only there would otherwise look the same.
 */
export function trailDrawn(trail) {
  return String(trail ?? '').replace(/ /g, '·').replace(/\t/g, '→').replace(AS_SPACE_ALL, '⍽');
}

/** How many of a trailing run (trailOf()) are other space separators, drawn "⍽" (trailDrawn()). */
export function trailAsSpace(trail) {
  return String(trail ?? '').match(AS_SPACE_ALL)?.length ?? 0;
}

/** Which other space separators a trailing run holds (those drawn "⍽"), each once, in code point order: for its tooltip. */
export function trailSpaces(trail) {
  return [...new Set(String(trail ?? '').match(AS_SPACE_ALL) ?? [])].sort();
}

const endsOf = (text) => {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  return crlf && lf ? 'mixed' : crlf ? 'crlf' : lf ? 'lf' : 'none';
};

/**
 * What differs between two texts that the line diff does not show, when no line differs: their line endings (each
 * 'crlf', 'lf', 'mixed' or 'none') and the final line break ('added' or 'removed'). Null when the texts are the same.
 * @param {string} before @param {string} after
 * @returns {null|{eol:[string, string]|null, finalNewline:'added'|'removed'|null}}
 */
export function quietChanges(before, after) {
  const a = String(before ?? '');
  const b = String(after ?? '');
  if (a === b) return null;
  const ea = endsOf(a);
  const eb = endsOf(b);
  const na = /\n$/.test(a);
  const nb = /\n$/.test(b);
  return { eol: ea !== eb && ea !== 'none' && eb !== 'none' ? [ea, eb] : null, finalNewline: na === nb ? null : nb ? 'added' : 'removed' };
}
