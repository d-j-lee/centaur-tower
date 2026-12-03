// Markdown to a plain tree, with no DOM and no HTML (D39): blocks hold inline nodes, and every leaf is text. The view
// (markdown.js) turns the tree into vnodes. Nothing here ever becomes markup: raw HTML in a document is kept as text,
// and a link target is judged by linkOf() before the view makes it a link. No node carries anything to be set on an
// element: the keys are the parser's own (t, v, c, href, lang …), and their values are data.
//
// A subset of CommonMark and GFM, chosen for what Claude Code sessions and their projects write: ATX and setext
// headings, paragraphs, fenced and indented code, block quotes, lists (nested, ordered, task items), GFM tables,
// thematic breaks, link reference definitions; inline code, emphasis, strong, strikethrough, links, images (as links,
// never loaded), autolinks, bare URLs, hard breaks, backslash escapes, entities.
//
// Every loop moves forward and nesting is capped (MAX_DEPTH), so a hostile document can neither exhaust the stack nor
// make the parser slow: emphasis and brackets are matched with stacks that are only ever popped (CommonMark's own
// "process emphasis" with its bottoms), and a code span's closing run is looked up, not searched for.
// This module imports nothing: it runs in Node (the tests) as it runs in the page.

const MAX_DEPTH = 24;
const MAX_INLINE = 40_000;            // a paragraph longer than this is shown as text, unparsed
const MAX_REFS = 1000;
const MAX_HREF = 2048;

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^( {0,3})(`{3,}|~{3,})[ \t]*$/;
const HR = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const BULLET = /^( {0,3})([-*+])([ \t]+|$)(.*)$/;
const ORDERED = /^( {0,3})(\d{1,9})([.)])([ \t]+|$)(.*)$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const HTML_START = /^ {0,3}<(?:!--|\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>|$))/;
const BLANK = /^[ \t]*$/;
const RULE_CELL = /^:?-+:?$/;

// Headings, table rules and reference definitions are read by hand, not by one pattern: a pattern with two runs of
// blanks side by side ("a" + spaces + "#", "|-" + spaces + "x") tries every way of sharing the run between them,
// which is the square of its length. So is a pattern anchored only at the end (/[ \t]+$/), which starts again at
// every blank of the run. These walk each line once.
const isBlankChar = (c) => c === ' ' || c === '\t';
/** The line without the spaces and tabs at its ends. */
function trimBlanks(s, from = 0, to = s.length) {
  let a = from;
  let b = to;
  while (a < b && isBlankChar(s[a])) a += 1;
  while (b > a && isBlankChar(s[b - 1])) b -= 1;
  return s.slice(a, b);
}
/** The text without the spaces at its end. */
function trimSpacesEnd(s) {
  let b = s.length;
  while (b > 0 && s[b - 1] === ' ') b -= 1;
  return s.slice(0, b);
}

/** An ATX heading: up to three spaces, one to six "#", then a blank or the end; a closing run of "#" after a blank is dropped. */
function atx(line) {
  let i = 0;
  while (i < 3 && line[i] === ' ') i += 1;
  let j = i;
  while (line[j] === '#') j += 1;
  const level = j - i;
  if (level < 1 || level > 6 || (j < line.length && !isBlankChar(line[j]))) return null;
  let text = trimBlanks(line, j);
  let k = text.length;
  while (k > 0 && text[k - 1] === '#') k -= 1;
  if (k === 0) text = '';
  else if (k < text.length && isBlankChar(text[k - 1])) text = trimBlanks(text, 0, k);
  return { level, text };
}

/** The row under a table's header: cells of dashes, each with an optional colon at either end, between pipes. */
function isTableRule(line) {
  let s = trimBlanks(line);
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  if (!s.includes('-')) return false;
  for (const cell of s.split('|')) if (!RULE_CELL.test(trimBlanks(cell))) return false;
  return true;
}

/** A link reference definition on one line: [label]: destination "optional title". @returns {{label,href,title}|null} */
function refDef(line) {
  let i = 0;
  while (i < 3 && line[i] === ' ') i += 1;
  if (line[i] !== '[') return null;
  const close = line.indexOf(']', i + 1);
  if (close === -1 || close === i + 1 || close - i - 1 > 999 || line[close + 1] !== ':') return null;
  const label = line.slice(i + 1, close);
  let k = close + 2;
  while (isBlankChar(line[k])) k += 1;
  let href;
  if (line[k] === '<') {
    const end = line.indexOf('>', k + 1);
    if (end === -1 || /\s/.test(line.slice(k + 1, end))) return null;
    href = line.slice(k + 1, end);
    k = end + 1;
  } else {
    const from = k;
    while (k < line.length && !/\s/.test(line[k]) && line[k] !== '>') k += 1;
    href = line.slice(from, k);
    if (line[k] === '>') k += 1;
  }
  const rest = trimBlanks(line, k);
  if (!rest) return { label, href, title: '' };
  if (k < line.length && !isBlankChar(line[k])) return null;       // the title is set apart by a blank
  const q = rest[0];
  const closing = q === '(' ? ')' : q;
  if ((q !== '"' && q !== "'" && q !== '(') || rest.length < 2 || rest[rest.length - 1] !== closing) return null;
  const title = rest.slice(1, -1);
  if (title.includes(closing)) return null;
  return { label, href, title };
}

/** Columns of leading white space, a tab counting to the next multiple of four. */
function indentOf(line) {
  let col = 0;
  for (const c of line) { if (c === ' ') col += 1; else if (c === '\t') col += 4 - (col % 4); else break; }
  return col;
}
/** The line without its first `n` columns of indentation. */
function dedent(line, n) {
  let col = 0;
  let i = 0;
  while (i < line.length && col < n) {
    if (line[i] === ' ') col += 1; else if (line[i] === '\t') col += 4 - (col % 4); else break;
    i += 1;
  }
  return line.slice(i);
}

const normLabel = (label) => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** Does this line start a block that ends a paragraph? (Setext underlines and tables are looked at by the paragraph itself.) */
function interrupts(line) {
  return atx(line) !== null || FENCE.test(line) || HR.test(line) || QUOTE.test(line) || HTML_START.test(line)
    || (BULLET.test(line) && !BLANK.test(BULLET.exec(line)[4])) || /^ {0,3}1[.)][ \t]+\S/.test(line);
}
const startsTable = (lines, j) => lines[j].includes('|') && j + 1 < lines.length && lines[j + 1].includes('-') && isTableRule(lines[j + 1]);

/** A table row's cells: split on "|", an escaped "\|" kept as "|". */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i += 1; } else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Blocks of some lines. Paragraph text is parsed into inline nodes later, once every reference definition is known.
 * @param {string[]} lines @param {number} at the first line's number in the document (0-based)
 * @param {Map<string,{href:string,title:string}>} refs filled with the link reference definitions found
 */
function blocks(lines, at, refs, depth) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (BLANK.test(line)) { i += 1; continue; }
    if (depth >= MAX_DEPTH) { out.push({ t: 'p', text: lines.slice(i).join('\n'), line: at + i }); break; }
    let m;
    if ((m = FENCE.exec(line)) && !(m[2][0] === '`' && m[3].includes('`'))) {
      const [, pad, fence, info] = m;
      const body = [];
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const close = FENCE_CLOSE.exec(lines[j]);
        if (close && close[2][0] === fence[0] && close[2].length >= fence.length) break;
        body.push(dedent(lines[j], pad.length));
      }
      out.push({ t: 'code', lang: info.trim().split(/\s+/)[0].slice(0, 40), text: body.join('\n'), line: at + i, closed: j < lines.length });
      i = j + 1;
      continue;
    }
    const heading = atx(line);
    if (heading) { out.push({ t: 'h', level: heading.level, text: heading.text, line: at + i }); i += 1; continue; }
    if (HR.test(line)) { out.push({ t: 'hr', line: at + i }); i += 1; continue; }
    if (indentOf(line) >= 4) {
      const body = [];
      let j = i;
      for (; j < lines.length && (BLANK.test(lines[j]) || indentOf(lines[j]) >= 4); j += 1) body.push(dedent(lines[j], 4));
      while (body.length && BLANK.test(body.at(-1))) body.pop();
      out.push({ t: 'code', lang: '', text: body.join('\n'), line: at + i, closed: true });
      i = j;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner = [];
      let j = i;
      for (; j < lines.length; j += 1) {
        const q = QUOTE.exec(lines[j]);
        if (q) inner.push(q[1]);
        else if (!BLANK.test(lines[j]) && inner.length && !BLANK.test(inner.at(-1)) && !interrupts(lines[j])) inner.push(lines[j]);   // lazy continuation
        else break;
      }
      out.push({ t: 'quote', children: blocks(inner, at + i, refs, depth + 1), line: at + i });
      i = j;
      continue;
    }
    if (BULLET.test(line) || ORDERED.test(line)) { i = list(lines, i, at, refs, depth, out); continue; }
    if (HTML_START.test(line)) {
      const body = [];
      let j = i;
      for (; j < lines.length && !BLANK.test(lines[j]); j += 1) body.push(lines[j]);
      out.push({ t: 'html', text: body.join('\n'), line: at + i });
      i = j;
      continue;
    }
    const def = refDef(line);
    if (def) {
      const key = normLabel(def.label);
      if (refs.size < MAX_REFS && !refs.has(key)) refs.set(key, { href: entities(def.href), title: def.title });
      i += 1;
      continue;
    }
    if (startsTable(lines, i)) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null));
      if (align.length === head.length) {
        const rows = [];
        let j = i + 2;
        // A row keeps the cells it has, never more than the header's: padding every row to a wide header would make
        // a short document a huge tree (n columns over n one-cell rows is n*n cells). A browser leaves the rest blank.
        for (; j < lines.length && !BLANK.test(lines[j]) && lines[j].includes('|') && !interrupts(lines[j]); j += 1) {
          const cells = splitRow(lines[j]);
          rows.push(cells.length > head.length ? cells.slice(0, head.length) : cells);
        }
        out.push({ t: 'table', head, align, rows, line: at + i });
        i = j;
        continue;
      }
    }
    // A paragraph: up to a blank line or a line that starts another block. A setext underline makes it a heading.
    const text = [line];
    let j = i + 1;
    let level = 0;
    for (; j < lines.length; j += 1) {
      const next = lines[j];
      if (BLANK.test(next)) break;
      const s = SETEXT.exec(next);
      if (s) { level = s[1][0] === '=' ? 1 : 2; j += 1; break; }
      if (interrupts(next) || startsTable(lines, j)) break;
      text.push(next);
    }
    out.push(level ? { t: 'h', level, text: text.join(' ').trim(), line: at + i } : { t: 'p', text: trimBlanks(text.map((l) => l.replace(/^[ \t]+/, '')).join('\n')), line: at + i });
    i = j;
  }
  return out;
}

/** A list starting at lines[i]: its items, each parsed as blocks of its own. Returns the index after the list. */
function list(lines, i, at, refs, depth, out) {
  const first = BULLET.exec(lines[i]);
  const ordered = !first;
  const head = ordered ? ORDERED.exec(lines[i]) : first;
  const marker = ordered ? head[3] : head[2];
  const start = ordered ? Number(head[2]) : null;
  const items = [];
  let loose = false;
  let j = i;
  while (j < lines.length) {
    const m = ordered ? ORDERED.exec(lines[j]) : BULLET.exec(lines[j]);
    if (!m || (ordered ? m[3] : m[2]) !== marker) break;
    const pad = m[1].length;
    const mark = ordered ? m[2].length + 1 : 1;
    const gap = (ordered ? m[4] : m[3]).length;
    const rest = ordered ? m[5] : m[4];
    const width = pad + mark + (gap >= 1 && gap <= 4 ? gap : 1);
    const body = [rest];
    let k = j + 1;
    let blankRun = 0;
    for (; k < lines.length; k += 1) {
      const next = lines[k];
      if (BLANK.test(next)) { blankRun += 1; body.push(''); continue; }
      if (indentOf(next) >= width) { body.push(dedent(next, width)); blankRun = 0; continue; }
      // Lazy continuation of the item's paragraph: no blank line before it and nothing that starts a block.
      if (!blankRun && !interrupts(next) && !BULLET.test(next) && !ORDERED.test(next)) { body.push(next); continue; }
      break;
    }
    while (body.length && BLANK.test(body.at(-1))) { body.pop(); blankRun -= 1; }
    let task = null;
    const box = /^\[([ xX])\][ \t]+/.exec(body[0]);
    if (box) { task = box[1] !== ' '; body[0] = body[0].slice(box[0].length); }
    const children = blocks(body, at + j, refs, depth + 1);
    if (children.length > 1 && body.some((l) => BLANK.test(l))) loose = true;
    items.push({ task, children, line: at + j });
    j = k;
    // A blank line between items makes the list loose.
    if (j < lines.length && blankRun > 0) loose = true;
    while (j < lines.length && BLANK.test(lines[j])) j += 1;
  }
  out.push({ t: 'list', ordered, start, loose, items, line: at + i });
  return j;
}

// ── inline ────────────────────────────────────────────────────────────────────────────────────
const PUNCT = /[!-/:-@[-`{-~]/;
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));/g;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', larr: '←', rarr: '→', middot: '·', times: '×', colon: ':', tab: '\t', newline: '\n' };
const isWord = (c) => !!c && /[\p{L}\p{N}_]/u.test(c);
const isSpace = (c) => !c || /\s/u.test(c);
const isPunct = (c) => !!c && /[\p{P}\p{S}]/u.test(c);
const BARE_URL = /^(?:https?:\/\/|www\.)[^\s<]+/i;
const TRAILING = new Set(['?', '!', '.', ',', ':', '*', '_', '~', "'", '"', ')', ']']);

/** One entity's character, or undefined for a name it does not know. A code point that cannot stand is U+FFFD. */
function entity(dec, hex, name) {
  if (name) return ENTITIES[name];
  const cp = dec ? Number(dec) : parseInt(hex, 16);
  return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
}
/** A link destination with its entities decoded, as CommonMark reads it — and as linkOf() must judge it. */
const entities = (s) => s.replace(ENTITY, (all, d, h, n) => entity(d, h, n) ?? all);

/** Positions of backtick runs by length, so finding the run that closes a code span never rescans the text. */
function backtickRuns(s) {
  const runs = new Map();
  for (let i = 0; i < s.length;) {
    if (s[i] !== '`' || (i > 0 && s[i - 1] === '\\' && (i < 2 || s[i - 2] !== '\\'))) { i += 1; continue; }
    let j = i;
    while (s[j] === '`') j += 1;
    const n = j - i;
    if (!runs.has(n)) runs.set(n, []);
    runs.get(n).push(i);
    i = j;
  }
  return runs;
}

/** A link destination and optional title at s[i] (just after "("). @returns {{href,title,end}|null} end: index after ")" */
function linkTail(s, i) {
  let k = i;
  while (s[k] === ' ' || s[k] === '\n') k += 1;
  let href = '';
  if (s[k] === '<') {
    const close = s.indexOf('>', k);
    if (close === -1 || close - k > MAX_HREF || s.slice(k, close).includes('\n')) return null;
    href = s.slice(k + 1, close); k = close + 1;
  } else {
    let depth = 0;
    const from = k;
    for (; k < s.length && k - from < MAX_HREF; k += 1) {
      const c = s[k];
      if (c === '\\' && PUNCT.test(s[k + 1] ?? '')) { k += 1; continue; }
      if (c === '(') { depth += 1; if (depth > 32) return null; } else if (c === ')') { if (depth === 0) break; depth -= 1; } else if (/\s/.test(c)) break;
    }
    href = s.slice(from, k).replace(/\\([!-/:-@[-`{-~])/g, '$1');
  }
  while (s[k] === ' ' || s[k] === '\n') k += 1;
  let title = '';
  const q = s[k];
  if (q === '"' || q === "'" || q === '(') {
    let end = k + 1;
    const closing = q === '(' ? ')' : q;
    for (; end < s.length && end - k <= MAX_HREF && s[end] !== closing; end += 1) if (s[end] === '\\') end += 1;
    if (s[end] !== closing) return null;
    title = s.slice(k + 1, end).replace(/\\([!-/:-@[-`{-~])/g, '$1'); k = end + 1;
    while (s[k] === ' ' || s[k] === '\n') k += 1;
  }
  return s[k] === ')' ? { href: entities(href), title, end: k + 1 } : null;
}

/**
 * Inline nodes of a text: { t:'text', v } · { t:'code', v } · { t:'em'|'strong'|'del', c:[…] } ·
 * { t:'link', href, title, c:[…], image?:true } · { t:'br' }. Linear: brackets and emphasis openers sit on stacks that
 * are only ever popped, and a code span's closing run is looked up, not searched for.
 * @param {string} s @param {Map<string,{href:string,title:string}>} [refs]
 */
export function inline(s, refs = new Map()) {
  if (s.length > MAX_INLINE) return [{ t: 'text', v: s }];
  const runs = backtickRuns(s);
  const used = new Map();
  const delims = [];        // emphasis runs: { ch, count, orig, at (index in nodes), canOpen, canClose }
  const brackets = [];      // '[' and '![': { at (index in nodes), pos (index in s), image, delimsAt }
  let inactiveBelow = 0;    // brackets below this index in the stack can no longer become links (no link inside a link)
  const nodes = [];         // a flat run of nodes; emphasis and links are folded into it as they close
  let text = '';
  const flush = () => { if (text) { nodes.push({ t: 'text', v: text }); text = ''; } };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      if (s[i + 1] === '\n') { flush(); nodes.push({ t: 'br' }); i += 2; continue; }
      if (PUNCT.test(s[i + 1])) { text += s[i + 1]; i += 2; continue; }
    }
    if (c === '`') {
      let j = i;
      while (s[j] === '`') j += 1;
      const n = j - i;
      const at = runs.get(n) ?? [];
      let p = used.get(n) ?? 0;
      while (p < at.length && at[p] <= i) p += 1;
      used.set(n, p);
      if (p < at.length) {
        let v = s.slice(j, at[p]).replace(/\n/g, ' ');
        if (v.length > 2 && v.startsWith(' ') && v.endsWith(' ') && v.trim()) v = v.slice(1, -1);
        flush(); nodes.push({ t: 'code', v });
        i = at[p] + n;
        used.set(n, p + 1);
        continue;
      }
      text += s.slice(i, j); i = j; continue;
    }
    if (c === '&') {
      const m = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));/.exec(s.slice(i, i + 12));
      const v = m && entity(m[1], m[2], m[3]);
      if (v !== undefined && v !== null) { text += v; i += m[0].length; continue; }
    }
    if (c === '<') {
      const m = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/.exec(s.slice(i, i + MAX_HREF + 40)) || /^<([^\s<>@]+@[^\s<>@]+\.[A-Za-z]{2,})>/.exec(s.slice(i, i + 300));
      if (m) { flush(); nodes.push({ t: 'link', href: m[1].includes(':') ? m[1] : `mailto:${m[1]}`, title: '', c: [{ t: 'text', v: m[1] }] }); i += m[0].length; continue; }
    }
    if ((c === 'h' || c === 'w' || c === 'H' || c === 'W') && !isWord(s[i - 1]) && brackets.length <= inactiveBelow) {
      const m = BARE_URL.exec(s.slice(i, i + MAX_HREF + 40));
      if (m) {
        // Punctuation that ends a sentence is not the URL's, nor is a ")" it does not open. The parentheses are counted
        // once and the count follows each character dropped: recounting per character is the square of the run.
        let url = m[0];
        let opened = 0;
        let closed = 0;
        for (const ch of url) { if (ch === '(') opened += 1; else if (ch === ')') closed += 1; }
        let end = url.length;
        while (end > 0 && TRAILING.has(url[end - 1])) {
          if (url[end - 1] === ')') { if (opened >= closed) break; closed -= 1; }
          end -= 1;
        }
        url = url.slice(0, end);
        if (url.length > 7) { flush(); nodes.push({ t: 'link', href: /^www\./i.test(url) ? `https://${url}` : url, title: '', c: [{ t: 'text', v: url }] }); i += url.length; continue; }
      }
    }
    if (c === '!' && s[i + 1] === '[') { flush(); brackets.push({ at: nodes.length, pos: i + 1, image: true, delimsAt: delims.length }); nodes.push({ t: 'text', v: '![' }); i += 2; continue; }
    if (c === '[') { flush(); brackets.push({ at: nodes.length, pos: i, image: false, delimsAt: delims.length }); nodes.push({ t: 'text', v: '[' }); i += 1; continue; }
    if (c === ']' && brackets.length) {
      const b = brackets.pop();
      const active = brackets.length >= inactiveBelow;
      if (brackets.length < inactiveBelow) inactiveBelow = brackets.length;
      flush();
      let target = null;
      let end = i + 1;
      if (active) {
        if (s[i + 1] === '(') { const tail = linkTail(s, i + 2); if (tail) { target = tail; end = tail.end; } }
        if (!target && refs.size) {
          // A label is at most 999 characters (CommonMark), read from the source: no rescanning what lies inside the brackets.
          const label = s[i + 1] === '[' ? /^\[([^\]]{0,999})\]/.exec(s.slice(i + 1, i + 1003)) : null;
          const raw = label && label[1] ? label[1] : i - b.pos - 1 <= 999 ? s.slice(b.pos + 1, i) : null;
          const ref = raw !== null ? refs.get(normLabel(raw)) : undefined;
          if (ref) { target = ref; if (label) end = i + 1 + label[0].length; }
        }
      }
      if (target) {
        const inner = foldEmphasis(nodes.splice(b.at + 1), delims.splice(b.delimsAt).map((d) => ({ ...d, at: d.at - b.at - 1 })));
        nodes.pop();
        nodes.push({ t: 'link', href: target.href, title: target.title ?? '', c: inner, ...(b.image ? { image: true } : {}) });
        if (!b.image) inactiveBelow = brackets.length;      // no link inside a link: every bracket still open is spent
        i = end;
        continue;
      }
      text += ']'; i += 1; continue;
    }
    if (c === '*' || c === '_' || (c === '~' && s[i + 1] === '~')) {
      let j = i;
      while (s[j] === c) j += 1;
      const run = s.slice(i, j);
      const before = s[i - 1];
      const after = s[j];
      const leftFlank = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
      const rightFlank = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
      const canOpen = c === '_' ? leftFlank && (!rightFlank || isPunct(before)) : leftFlank;
      const canClose = c === '_' ? rightFlank && (!leftFlank || isPunct(after)) : rightFlank;
      flush();
      if (c === '~' && run.length !== 2) { text += run; i = j; continue; }
      delims.push({ ch: c, count: run.length, orig: run.length, at: nodes.length, canOpen, canClose });
      nodes.push({ t: 'text', v: run, delim: true });
      i = j;
      continue;
    }
    if (c === '\n') {
      if (text.endsWith('  ')) { text = trimSpacesEnd(text); flush(); nodes.push({ t: 'br' }); } else text += '\n';
      i += 1;
      continue;
    }
    text += c;
    i += 1;
  }
  flush();
  return foldEmphasis(nodes, delims);
}

const plainOf = (nodes) => nodes.map((n) => (n.t === 'text' || n.t === 'code' ? n.v : n.c ? plainOf(n.c) : '')).join('');

/**
 * Turns matched delimiter runs into em / strong / del nodes: CommonMark's "process emphasis". The runs are a linked
 * list; a match removes the runs between its opener and closer, and a closer that finds no opener raises the bottom
 * below which closers like it never look again — so each run is passed over a bounded number of times.
 */
function foldEmphasis(nodes, delims) {
  if (!delims.length) return merge(nodes);
  const live = delims.map((d, k) => ({ ...d, prev: k - 1, next: k + 1 < delims.length ? k + 1 : -1, gone: false }));
  const unlink = (k) => {
    const d = live[k];
    d.gone = true;
    if (d.prev !== -1) live[d.prev].next = d.next;
    if (d.next !== -1) live[d.next].prev = d.prev;
  };
  const bottom = new Map();         // `${ch}${canOpen}${orig % 3}` → the index below which no opener matches such a closer
  const wraps = [];                 // [openerNodeIndex, closerNodeIndex, tag]
  let k = 0;
  while (k !== -1) {
    const closer = live[k];
    if (closer.gone || !closer.canClose || closer.count === 0) { k = closer.next; continue; }
    const key = `${closer.ch}${closer.canOpen ? 1 : 0}${closer.orig % 3}`;
    const floor = bottom.get(key) ?? -1;
    let o = closer.prev;
    for (; o !== -1 && o > floor; o = live[o].prev) {
      const opener = live[o];
      if (opener.ch !== closer.ch || !opener.canOpen || opener.count === 0) continue;
      // The rule of three: a run that can both open and close does not match one whose lengths add up to a multiple of three.
      if (closer.ch !== '~' && (opener.canClose || closer.canOpen) && (opener.orig + closer.orig) % 3 === 0 && (opener.orig % 3 || closer.orig % 3)) continue;
      break;
    }
    if (o !== -1 && o > floor) {
      const opener = live[o];
      const take = closer.ch === '~' ? 2 : opener.count >= 2 && closer.count >= 2 ? 2 : 1;
      opener.count -= take; closer.count -= take;
      wraps.push([opener.at, closer.at, closer.ch === '~' ? 'del' : take === 2 ? 'strong' : 'em']);
      for (let x = opener.next; x !== k && x !== -1;) { const nx = live[x].next; unlink(x); x = nx; }    // what lies between cannot match across
      if (opener.count === 0) unlink(o);
      if (closer.count === 0) { const nx = closer.next; unlink(k); k = nx; }
      continue;
    }
    bottom.set(key, closer.prev);
    const nx = closer.next;
    if (!closer.canOpen) unlink(k);
    k = nx;
  }
  // Rebuild as a tree: an opener node starts groups (outermost first) that its closer nodes end (innermost first).
  const opens = new Map();
  const closes = new Map();
  wraps.forEach(([a, b, tag], seq) => {
    if (!opens.has(a)) opens.set(a, []);
    opens.get(a).push({ tag, b, seq });
    closes.set(b, (closes.get(b) ?? 0) + 1);
  });
  const left = new Map(live.map((d) => [d.at, d.count]));
  const stack = [{ tag: null, c: [] }];
  nodes.forEach((n, at) => {
    if (!n.delim) { stack.at(-1).c.push(n); return; }
    for (let x = closes.get(at) ?? 0; x > 0 && stack.length > 1; x -= 1) { const g = stack.pop(); stack.at(-1).c.push({ t: g.tag, c: merge(g.c) }); }
    const rest = left.get(at) ?? 0;
    if (rest > 0) stack.at(-1).c.push({ t: 'text', v: n.v[0].repeat(rest) });
    for (const x of (opens.get(at) ?? []).sort((p, q) => q.b - p.b || q.seq - p.seq)) stack.push({ tag: x.tag, c: [] });
  });
  while (stack.length > 1) { const g = stack.pop(); stack.at(-1).c.push({ t: g.tag, c: merge(g.c) }); }
  return merge(stack[0].c);
}

/** Adjacent text nodes joined, empty ones dropped. */
function merge(list) {
  const out = [];
  for (const n of list) {
    if (n.t === 'text' && n.v === '') continue;
    if (n.t === 'text' && out.at(-1)?.t === 'text') out[out.length - 1] = { t: 'text', v: out.at(-1).v + n.v };
    else out.push(n.t === 'text' ? { t: 'text', v: n.v } : n);
  }
  return out;
}

/**
 * A heading's anchor as GitHub makes it — lower case, punctuation dropped except "-" and "_", each space a "-" — with
 * letters of any script kept (Korean headings keep their words), prefixed "md-": an id from a document can never be the
 * name of anything else in the page (DOM clobbering of `app` or `__CENTAUR_SNAPSHOT__`). A heading seen before gets
 * "-1", "-2" …; `taken` remembers, per base, where to count on from, so a thousand equal headings cost a thousand steps.
 * @param {string} text @param {Map<string, number>} [taken] the slugs given so far in this document
 */
export function slugOf(text, taken = new Map()) {
  const base = `md-${String(text).trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-')}`;
  let slug = base;
  let n = taken.get(base) ?? 0;
  while (taken.has(slug)) { n += 1; slug = `${base}-${n}`; }
  taken.set(base, Math.max(n, taken.get(base) ?? 0));
  if (slug !== base) taken.set(slug, taken.get(slug) ?? 0);
  return slug;
}

/** Inline nodes for every paragraph, cell and item text of some blocks, now that the references are known. */
function inlineAll(list, refs) {
  return list.map((b) => {
    if (b.t === 'p') return b.text.length > MAX_INLINE ? { t: 'raw', text: b.text, line: b.line } : { t: 'p', c: inline(b.text, refs), line: b.line };
    if (b.t === 'h') { const c = inline(b.text, refs); return { t: 'h', level: b.level, c, text: plainOf(c), line: b.line }; }
    if (b.t === 'quote') return { ...b, children: inlineAll(b.children, refs) };
    if (b.t === 'list') return { ...b, items: b.items.map((it) => ({ ...it, children: inlineAll(it.children, refs) })) };
    if (b.t === 'table') return { ...b, head: b.head.map((c) => inline(c, refs)), rows: b.rows.map((r) => r.map((c) => inline(c, refs))) };
    return b;
  });
}

/**
 * A document as a tree: the blocks before its first heading, and its sections — each heading with the blocks under it
 * up to the next heading of the same or a higher level, and the sections within. A section is what folds.
 * @param {string} source
 * @returns {{t:'doc', body:object[], sections:object[], refs:Map<string,{href:string,title:string}>, lines:number}}
 *   section: { level, heading: { c: inline nodes, text, line }, slug: 'md-…', body, sections, n } — n numbers the
 *   sections in document order, for the view to keep their fold state by
 */
export function parse(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '\ufffd').split('\n');
  const refs = new Map();
  const all = inlineAll(blocks(lines, 0, refs, 0), refs);
  const taken = new Map();
  const root = { level: 0, body: [], sections: [] };
  const open = [root];
  let n = 0;
  for (const b of all) {
    if (b.t !== 'h') { open.at(-1).body.push(b); continue; }
    const section = { level: b.level, heading: { c: b.c, text: b.text, line: b.line }, slug: slugOf(b.text, taken), body: [], sections: [], n };
    n += 1;
    while (open.at(-1).level >= b.level) open.pop();
    open.at(-1).sections.push(section);
    open.push(section);
  }
  return { t: 'doc', body: root.body, sections: root.sections, refs, lines: lines.length };
}

/**
 * The headings of a parsed document, in order.
 * @returns {{level:number, text:string, slug:string, line:number}[]}
 */
export function outline(tree) {
  const out = [];
  const walk = (list) => { for (const s of list) { out.push({ level: s.level, text: s.heading.text, slug: s.slug, line: s.heading.line }); walk(s.sections); } };
  walk(tree?.sections ?? []);
  return out;
}

// ── links ───────────────────────────────────────────────────────────────────────────────────────
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto']);
// Characters a browser drops from a URL or that draw as nothing: C0 and C1 controls, space, the soft hyphen, the zero-width
// and direction marks, the line and paragraph separators, the invisible operators, the BOM. Built from code points: no such
// character is written into this file.
const INVISIBLE = new RegExp(`[${[[0x00, 0x20], [0x7f, 0x9f], [0xad, 0xad], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]]
  .map(([a, b]) => `\\u${a.toString(16).padStart(4, '0')}-\\u${b.toString(16).padStart(4, '0')}`).join('')}]`, 'g');
const decodeUri = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const anchorOf = (frag) => slugOf(decodeUri(frag));
const blocked = (href, why) => ({ kind: 'blocked', href, path: null, why });

/**
 * What a link in a document may do. Browsers drop tabs and line breaks inside a URL and read the scheme in any case, so
 * the scheme is judged on the target with every control and invisible character removed; and only a target that holds
 * none of them, and none of < > " `, may leave the page.
 * @param {string} href the destination as written (entities already decoded by the parser)
 * @param {{base?:string, inRoot?:boolean}} ctx base: the document's own path in its workspace ("docs/A.md");
 *   inRoot: the document is a file of a workspace, so a relative link names another file of it
 * @returns {{kind:'external'|'doc'|'anchor'|'blocked', href:string|null, path:string|null, why:string|null}}
 *   external: href is the URL · anchor: href is "#md-…" in this document · doc: path is the file in the workspace,
 *   href its "#md-…" or null · blocked: href is the target as written, why one of scheme, host, drive, outside, no_root,
 *   too_long, empty
 */
export function linkOf(href, { base = '', inRoot = false } = {}) {
  const written = String(href ?? '');
  if (written.length > MAX_HREF) return blocked(written.slice(0, 200), 'too_long');
  // Entities are decoded once more: what a browser could read as a scheme is judged as one ("javascript&colon;"), and a
  // target that changes when decoded is not the one a browser would follow, so it does not leave the page.
  const bare = entities(written).replace(INVISIBLE, '');
  if (!bare) return blocked(written, 'empty');
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(bare);
  if (scheme) {
    if (scheme[1].length === 1) return blocked(written, 'drive');                       // C:\Users\…
    const ok = SAFE_SCHEMES.has(scheme[1].toLowerCase()) && bare === written.trim() && !/[<>"`\\]/.test(bare);
    return ok ? { kind: 'external', href: bare, path: null, why: null } : blocked(written, 'scheme');
  }
  if (/^[\\/]{2}/.test(bare) || /^\/\\/.test(bare)) return blocked(written, 'host');      // //host, \\host, /\host
  if (bare.startsWith('#')) return { kind: 'anchor', href: `#${anchorOf(bare.slice(1))}`, path: null, why: null };
  if (!inRoot) return blocked(written, 'no_root');
  const hash = bare.indexOf('#');
  const rawPath = hash === -1 ? bare : bare.slice(0, hash);
  const frag = hash === -1 ? '' : bare.slice(hash + 1);
  const from = rawPath.startsWith('/') || rawPath.startsWith('\\') ? [] : String(base).split(/[\\/]/).slice(0, -1);
  const parts = [];
  for (const part of [...from, ...decodeUri(rawPath).split(/[\\/]/)]) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length) parts.pop();
    else return blocked(written, 'outside');
  }
  if (!parts.length) return frag ? { kind: 'anchor', href: `#${anchorOf(frag)}`, path: null, why: null } : blocked(written, 'empty');
  return { kind: 'doc', href: frag ? `#${anchorOf(frag)}` : null, path: parts.join('/'), why: null };
}
