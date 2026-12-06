// A markdown document as vnodes (D39): sections that fold under their headings, a table of contents, code drawn as it
// runs. Nothing is inserted as HTML: every leaf is a text child (Preact escapes it), raw HTML in the document is shown as
// text, and a link is a link only when linkOf() allows its target (rule 8, D26).
//
// toVnodes() builds the document with the `h` it is given and sets no handler, no style and no attribute from the
// document but three: a heading's id, always "md-…" (no name in the page can be clobbered), the href of an outside
// link linkOf() allowed (http, https, mailto), and an ordered list's start, an integer. A link to another file of the
// workspace gets the address the page's hrefOf() builds from its path, taken only when it stays in the page ("#…" or
// "/…"). Folding, links inside the workspace and copying go through one click handler on the container, which reads
// only numbers from `data-md-*` attributes: the section's number, the link's or the code block's place in the document.
import { html, cx, store, useEffect, useMemo, useRef, useState } from './lib.js';
import { legible, marked } from './format.js';
import { t } from './i18n.js';
import { linkOf, outline, parse } from './mdparse.js';

const CODE_FOLD = 40;          // a code block longer than this shows its first lines until asked
const CODE_HEAD = 24;
const DIAGRAMS = new Set(['mermaid', 'plantuml', 'dot', 'graphviz', 'd2']);
const LONG_DOC = 150;          // a document longer than this opens with its deeper sections folded
const FOLD_DEEP = 3;
const SHOWN_TARGET = 80;       // how much of a blocked link's target is shown

/** The words of some inline nodes, as plain text. */
const plain = (nodes) => nodes.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : x.c ? plain(x.c) : '')).join('');

/**
 * Is an address one that stays in this page — "#…" or a path from its root ("/…", never "//…" or "/\…") — with no
 * space or control in it? hrefOf() builds a doc link's address from a path the document wrote; a consumer that forgets
 * to encode it must not hand the document a link of its choosing.
 */
const inPage = (href) => typeof href === 'string' && /^(?:#|\/(?![\/\\]))[^\s\\\u0000-\u001f\u007f]*$/.test(href);

/** Every section of a tree, depth first, with the numbers of the sections it lies in. */
function eachSection(list, fn, up = []) {
  for (const s of list) { fn(s, up); eachSection(s.sections, fn, [...up, s.n]); }
}

/**
 * The vnodes of a parsed document.
 * @param {ReturnType<typeof parse>} tree
 * @param {(type:string, props:object|null, ...children:any[]) => any} h Preact's h, or any function of that shape
 * @param {{folded?:Set<number>, changed?:Set<number>, codeOpen?:Set<number>, copied?:Map<number,string>, base?:string, inRoot?:boolean,
 *   self?:string, hrefOf?:(path:string)=>string|null, links?:object[], codes?:string[], still?:boolean}} [opts]
 *   folded: numbers of the sections shown folded · changed: sections rewritten while shown · codeOpen: long code blocks
 *   shown whole · copied: a code block's copy state · base, inRoot: for linkOf() · self: this document's own address,
 *   the href of a link inside it · hrefOf: a workspace file's in-app address · links, codes: filled in document order
 *   with each link's target and each code block's text, which the `data-md-link` and `data-md-copy` numbers index ·
 *   still: a glimpse of the text (the last report's card), whose links and controls stay out of the keyboard's order
 * @returns {any[]}
 */
export function toVnodes(tree, h, opts = {}) {
  const folded = opts.folded ?? new Set();
  const changed = opts.changed ?? new Set();
  const codeOpen = opts.codeOpen ?? new Set();
  const copied = opts.copied ?? new Map();
  const links = opts.links ?? [];
  const codes = opts.codes ?? [];
  const where = { base: opts.base ?? '', inRoot: opts.inRoot === true };
  const self = opts.self ?? '#';
  const still = opts.still === true ? { tabindex: '-1' } : null;

  const inline = (nodes) => nodes.map((n) => {
    if (n.t === 'text') return marked(n.v);
    if (n.t === 'br') return h('br', null);
    if (n.t === 'code') return h('code', { class: 'md-code', translate: false }, legible(n.v));
    if (n.t === 'em' || n.t === 'strong' || n.t === 'del') return h(n.t, null, inline(n.c));
    if (n.t === 'link') return link(n);
    return null;
  });

  function link(n) {
    const to = linkOf(n.href, where);
    const label = n.image ? [h('span', { class: 'md-img', title: t('md.image') }, '▣ '), inline(n.c)] : inline(n.c);
    if (to.kind === 'blocked') {
      // Where it pointed is shown, as text — once, when the link's words are its target (<javascript:…>).
      const shown = to.href.length > SHOWN_TARGET ? `${to.href.slice(0, SHOWN_TARGET)}…` : to.href;
      const same = !n.image && plain(n.c) === to.href;
      return h('span', { class: 'md-blocked', title: t('md.link.blocked') }, same ? null : label, h('span', { class: 'md-blocked-to', translate: false }, same ? '⊘ ' : ' ⊘ ', marked(shown)));
    }
    if (to.kind === 'external') {
      return h('a', { class: 'md-ext', href: to.href, target: '_blank', rel: 'noopener noreferrer nofollow', referrerpolicy: 'no-referrer', title: t('md.link.ext'), ...still },
        label, h('span', { class: 'md-ext-mark', 'aria-hidden': 'true' }, '↗'));
    }
    links.push(to);
    const asked = to.kind === 'doc' && opts.hrefOf ? opts.hrefOf(to.path) : null;
    const href = inPage(asked) ? asked : self;
    return h('a', { class: to.kind === 'doc' ? 'md-link' : 'md-anchor', href, 'data-md-link': String(links.length - 1), title: to.kind === 'doc' ? t('md.link.doc') : undefined, ...still }, label);
  }

  function code(b) {
    const i = codes.length;
    codes.push(b.text);
    const lines = b.text.split('\n');
    const long = lines.length > CODE_FOLD;
    const whole = !long || codeOpen.has(i);
    const diagram = DIAGRAMS.has(b.lang.toLowerCase());
    const state = copied.get(i);
    return h('figure', { class: cx('md-pre', diagram && 'is-diagram') },
      h('figcaption', null,
        h('span', { class: 'md-lang', translate: false }, diagram ? t('md.diagram', { lang: b.lang }) : b.lang),
        h('button', { type: 'button', class: 'linkish', 'data-md-copy': String(i), ...still }, state === 'copied' ? t('md.copied') : state === 'failed' ? t('md.copy.failed') : t('md.copy'))),
      h('pre', { translate: false }, h('code', null, legible(whole ? b.text : lines.slice(0, CODE_HEAD).join('\n')))),
      long && h('button', { type: 'button', class: 'linkish md-code-more', 'data-md-code': String(i), ...still }, whole ? t('md.code.less') : t('md.code.all', { n: lines.length })));
  }

  function block(b) {
    switch (b.t) {
      case 'p': return h('p', null, inline(b.c));
      case 'h': return h('p', { class: 'md-hq' }, h('strong', null, inline(b.c)));       // a heading inside a quote or a list item
      case 'code': return code(b);
      case 'hr': return h('hr', null);
      case 'html': return h('figure', { class: 'md-pre is-html' }, h('figcaption', null, t('md.html')), h('pre', { class: 'md-html', translate: false }, marked(b.text)));
      case 'raw': return h('div', { class: 'md-raw' }, h('p', { class: 'muted' }, t('md.raw')), h('pre', { translate: false }, marked(b.text)));
      case 'quote': return h('blockquote', null, b.children.map(block));
      case 'table': {
        const cell = (Tag, c, k) => h(Tag, { class: b.align[k] ? `md-al-${b.align[k]}` : undefined }, inline(c));
        return h('div', { class: 'md-table' }, h('table', { class: 'table' },
          h('thead', null, h('tr', null, b.head.map((c, k) => cell('th', c, k)))),
          h('tbody', null, b.rows.map((row) => h('tr', null, row.map((c, k) => cell('td', c, k)))))));
      }
      case 'list': {
        const items = b.items.map((it) => h('li', { class: it.task !== null ? 'md-task' : undefined },
          it.task !== null && h('span', { class: cx('md-box', it.task && 'is-done'), 'aria-hidden': 'true' }, it.task ? '☑' : '☐'),
          it.children.map((c) => (c.t === 'p' && !b.loose ? inline(c.c) : block(c)))));
        return b.ordered ? h('ol', { start: b.start !== 1 && Number.isInteger(b.start) ? b.start : undefined }, items) : h('ul', null, items);
      }
      default: return null;
    }
  }

  function section(s) {
    const open = !folded.has(s.n);
    const hidden = s.body.length + s.sections.length;
    return h('section', { class: cx('md-sec', !open && 'is-folded') },
      h(`h${Math.min(6, s.level)}`, { id: s.slug, class: 'md-h' },
        h('button', { type: 'button', class: 'md-fold', 'aria-expanded': open ? 'true' : 'false', 'data-md-fold': String(s.n), title: open ? t('md.sec.fold') : t('md.sec.unfold'), ...still }, open ? '▾' : '▸'),
        h('span', { class: 'md-ht' }, inline(s.heading.c)),
        changed.has(s.n) && h('span', { class: 'flag is-hold' }, t('md.changed')),
        !open && hidden > 0 && h('span', { class: 'muted md-count' }, t('md.folded', { n: hidden }))),
      open && h('div', { class: 'md-body' }, s.body.map(block), s.sections.map(section)));
  }

  return [...tree.body.map(block), ...tree.sections.map(section)];
}

// ── the components ──────────────────────────────────────────────────────────────────────────────
/** A small, stable fingerprint of a section's own text: a section whose fingerprint changes while it is shown was rewritten. */
function fingerprint(s) {
  let x = 2166136261;
  const text = JSON.stringify([s.heading.text, s.body], (key, value) => (key === 'line' ? undefined : value));   // where it sits is not what it says
  for (let i = 0; i < text.length; i += 1) { x ^= text.charCodeAt(i); x = Math.imul(x, 16777619); }
  return x >>> 0;
}

/** The fold state a reader left on this document, by section slug (slugs outlive edits; numbers do not). */
function remembered(memoryKey) {
  if (!memoryKey) return null;
  try { const v = JSON.parse(store(`md.fold:${memoryKey}`) ?? 'null'); return Array.isArray(v) ? new Set(v.filter((x) => typeof x === 'string')) : null; } catch { return null; }
}

/**
 * The state one rendered document keeps: which sections are folded, which were rewritten, which long code blocks are
 * open, what was copied — and the one click handler that changes it.
 */
function useDoc(text, { foldFrom, memoryKey, open }) {
  const tree = useMemo(() => parse(text), [text]);
  // The sections by slug and by number. Fold state and change marks are kept by slug: a slug outlives a rewrite that
  // adds a section above it; a number does not.
  const index = useMemo(() => {
    const bySlug = new Map();
    const byN = new Map();
    const parents = new Map();
    eachSection(tree.sections, (s, up) => { bySlug.set(s.slug, s); byN.set(s.n, s); parents.set(s.slug, up.map((n) => byN.get(n).slug)); });
    return { bySlug, byN, parents };
  }, [tree]);
  const initial = () => {
    const kept = remembered(memoryKey);
    if (kept) return kept;
    const f = new Set();
    const deep = foldFrom ?? (tree.lines > LONG_DOC ? FOLD_DEEP : 0);
    if (deep) eachSection(tree.sections, (s) => { if (s.level >= deep) f.add(s.slug); });
    return f;
  };
  const [foldedSlugs, setFolded] = useState(initial);
  const [changedSlugs, setChanged] = useState(() => new Set());
  const [codeOpen, setCodeOpen] = useState(() => new Set());
  const [copied, setCopied] = useState(() => new Map());
  const prints = useRef(null);
  const root = useRef(null);

  // A document rewritten while it is shown: the sections whose text changed are marked until they are opened.
  useEffect(() => {
    const now = new Map();
    eachSection(tree.sections, (s) => now.set(s.slug, fingerprint(s)));
    if (prints.current) {
      const moved = [...now].filter(([slug, print]) => prints.current.has(slug) && prints.current.get(slug) !== print).map(([slug]) => slug);
      if (moved.length) setChanged((c) => new Set([...c, ...moved]));
    }
    prints.current = now;
  }, [tree]);

  const numbers = (slugs) => { const out = new Set(); for (const slug of slugs) { const s = index.bySlug.get(slug); if (s) out.add(s.n); } return out; };
  const setFold = (next) => {
    setFolded(next);
    if (memoryKey) store(`md.fold:${memoryKey}`, JSON.stringify([...next].slice(0, 500)));
  };
  const unmark = (slug) => setChanged((c) => { if (!c.has(slug)) return c; const next = new Set(c); next.delete(slug); return next; });
  const toggle = (slug) => { const next = new Set(foldedSlugs); if (next.has(slug)) next.delete(slug); else next.add(slug); setFold(next); unmark(slug); };
  /** Folds every section of `level` and deeper (0: none, -1: all). */
  const foldTo = (level) => {
    const next = new Set();
    if (level) eachSection(tree.sections, (s) => { if (level < 0 || s.level >= level) next.add(s.slug); });
    setFold(next);
  };
  /** Opens a section and every section it lies in, and brings its heading into view. */
  const jump = (slug) => {
    const want = index.bySlug.get(slug) ?? [...index.bySlug.values()].find((s) => s.slug.toLowerCase() === String(slug).toLowerCase());
    if (!want) return;
    const next = new Set(foldedSlugs);
    for (const up of index.parents.get(want.slug) ?? []) next.delete(up);
    next.delete(want.slug);
    setFold(next);
    unmark(want.slug);
    requestAnimationFrame(() => root.current?.querySelector(`[id="${CSS.escape(want.slug)}"]`)?.scrollIntoView({ block: 'start' }));
  };
  const links = [];
  const codes = [];
  const slugAt = (n) => index.byN.get(n)?.slug;

  const onClick = (e) => {
    const el = e.target instanceof Element ? e.target.closest('[data-md-fold],[data-md-link],[data-md-copy],[data-md-code],[data-md-toc],[data-md-level]') : null;
    if (!el || !root.current?.contains(el)) return;
    const num = (name) => Number(el.getAttribute(name));
    if (el.hasAttribute('data-md-fold')) { const slug = slugAt(num('data-md-fold')); if (slug) toggle(slug); return; }
    if (el.hasAttribute('data-md-level')) { foldTo(num('data-md-level')); return; }
    if (el.hasAttribute('data-md-toc')) { e.preventDefault(); const slug = slugAt(num('data-md-toc')); if (slug) jump(slug); return; }
    if (el.hasAttribute('data-md-code')) { const i = num('data-md-code'); setCodeOpen((c) => { const next = new Set(c); if (next.has(i)) next.delete(i); else next.add(i); return next; }); return; }
    if (el.hasAttribute('data-md-copy')) {
      const i = num('data-md-copy');
      const done = (how) => setCopied((c) => new Map(c).set(i, how));
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(codes[i] ?? '').then(() => done('copied'), () => done('failed')); else done('failed');
      return;
    }
    if (el.hasAttribute('data-md-link')) {
      const to = links[num('data-md-link')];
      if (!to) return;
      e.preventDefault();
      if (to.kind === 'anchor') jump(to.href.slice(1));
      else if (to.kind === 'doc') open?.(to.path, to.href ? to.href.slice(1) : null);
    }
  };
  return { tree, folded: numbers(foldedSlugs), changed: numbers(changedSlugs), codeOpen, copied, root, links, codes, onClick };
}

/** Preact's h, made from the bound template: lib.js stays the one place that knows where Preact is. */
const h = (type, props, ...children) => html`<${type} ...${props ?? {}}>${children}<//>`;

/**
 * A document of a workspace: a table of contents with fold-all and fold-to-level, sections that fold, links to the
 * other files of the workspace.
 * @param {{text:string, base?:string, open?:(path:string, slug:string|null)=>void, memoryKey?:string, hrefOf?:(path:string)=>string|null,
 *   self?:string, foldFrom?:number}} props
 *   base: this document's path in its workspace ("docs/A.md") · open: follow a link to another file of the workspace
 *   (without it, such links are not followed) · memoryKey: where this reader's fold state is remembered (this browser
 *   only) · hrefOf: another file's in-app address · self: this document's · foldFrom: sections of this level and deeper
 *   start folded (default: 3 for a document over 150 lines, else none). A new memoryKey (or, without one, a new base)
 *   is another document: the view starts over, with that document's remembered folds and no change marks.
 */
export function MarkdownDoc(props) {
  // Another document (another memoryKey, or another path) is another view: its own folds, no change marks from the last.
  return html`<${DocView} key=${props.memoryKey ?? props.base ?? ''} ...${props} />`;
}

function DocView({ text, base = '', open, memoryKey, hrefOf, self, foldFrom }) {
  const doc = useDoc(text, { foldFrom, memoryKey, open });
  const { tree, folded, changed } = doc;
  const toc = outline(tree);
  const levels = [...new Set(toc.map((x) => x.level))].sort().slice(0, 3);
  const body = toVnodes(tree, h, { ...doc, base, inRoot: typeof open === 'function', self, hrefOf });
  const ns = [];
  eachSection(tree.sections, (s) => ns.push(s.n));
  return html`<div class=${cx('md-doc', toc.length > 2 && 'has-toc')} ref=${doc.root} onClick=${doc.onClick}>
    ${toc.length > 2 && html`<nav class="md-toc" aria-label=${t('md.toc')}>
      <div class="md-toc-tools"><b>${t('md.toc')}</b>
        <button type="button" class="linkish" data-md-level="0">${t('md.unfold')}</button>
        ${levels.map((n) => html`<button type="button" class="linkish" data-md-level=${String(n)}>${t('md.level', { n })}</button>`)}
        <button type="button" class="linkish" data-md-level="-1">${t('md.fold')}</button></div>
      <ol>${toc.map((x, k) => html`<li class=${cx(`lv${x.level}`, folded.has(ns[k]) && 'is-folded', changed.has(ns[k]) && 'is-changed')}>
        <a href=${self ?? '#'} data-md-toc=${String(ns[k])} translate=${false}>${marked(x.text)}</a></li>`)}</ol>
    </nav>`}
    <article class="md" translate=${false}>${body}</article>
  </div>`;
}

/**
 * Markdown in a narrow place — a report, a subagent's result: sections that fold, no table of contents, and, with
 * `clamp`, at most that many lines until the reader asks for more. A new memoryKey starts the view over, as in MarkdownDoc.
 * `still`: a glimpse of the text, read whole elsewhere, whose links and controls stay out of the keyboard's order.
 * @param {{text:string, clamp?:number, memoryKey?:string, foldFrom?:number, still?:boolean}} props
 */
export function Markdown(props) {
  return html`<${CompactView} key=${props.memoryKey ?? ''} ...${props} />`;
}

function CompactView({ text, clamp, memoryKey, foldFrom, still = false }) {
  const doc = useDoc(text, { foldFrom: foldFrom ?? 0, memoryKey });
  const [more, setMore] = useState(false);
  const body = toVnodes(doc.tree, h, { ...doc, inRoot: false, still });
  const lines = Number.isInteger(clamp) && clamp > 0 ? clamp : 0;
  const long = lines > 0 && (String(text).split('\n').length > lines || String(text).length > lines * 80);
  const shut = long && !more;
  return html`<div class="md-compact">
    <div class=${cx('md-wrap', shut && 'is-clamped')} style=${shut ? `max-height: ${(lines * 1.6).toFixed(1)}em` : undefined} ref=${doc.root} onClick=${doc.onClick}>
      <article class="md" translate=${false}>${body}</article>
    </div>
    ${long && html`<button type="button" class="linkish md-more" onClick=${() => setMore(!more)}>${more ? t('md.less') : t('md.more')}</button>`}
  </div>`;
}
