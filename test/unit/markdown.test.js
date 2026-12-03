// The markdown view (web/js/markdown.js), in Node: toVnodes() is run with a recording `h`, and every element it would
// make is read. Nothing may be set as HTML, no style and no handler come from it, every id starts with md-, every href
// is a vetted outside link or the page's own address, and code is drawn through legible() (D26).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// lib.js binds to the vendored Preact and htm, which a page loads as classic scripts. Here `h` records instead, and htm
// is the vendored one, so the templates of format.js are recorded by the same `h`.
const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== '') });
const umd = (file) => { const module = { exports: {} }; new Function('module', 'exports', fs.readFileSync(path.join(root, 'web', 'vendor', file), 'utf8'))(module, module.exports); return module.exports; };
const noop = () => {};
globalThis.window = { preact: { h, render: noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop }, htm: umd('htm.umd.js') };
const { toVnodes } = await import('../../web/js/markdown.js');
const { parse } = await import('../../web/js/mdparse.js');

/** Every element of a vnode tree. */
function elements(vnodes) {
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!x || typeof x !== 'object') return;
    out.push(x);
    walk(x.children);
  };
  walk(vnodes);
  return out;
}
const textOf = (x) => (Array.isArray(x) ? x.map(textOf).join('') : typeof x === 'string' ? x : x && typeof x === 'object' ? textOf(x.children) : '');

const evil = fs.readFileSync(path.join(root, 'test', 'e2e', 'fixtures', 'evil.md'), 'utf8');

test('toVnodes: no innerHTML, no style, no handler, no attribute a document could choose — on the hostile document', () => {
  const links = [];
  const codes = [];
  const all = elements(toVnodes(parse(evil), h, { links, codes, inRoot: true, base: 'docs/evil.md', self: '#/s/x/f/docs%2Fevil.md' }));
  assert.ok(all.length > 50);
  const ALLOWED = new Set(['class', 'id', 'href', 'target', 'rel', 'referrerpolicy', 'title', 'translate', 'type', 'aria-expanded', 'aria-hidden', 'start',
    'data-md-fold', 'data-md-link', 'data-md-copy', 'data-md-code', 'dir']);
  for (const el of all) {
    assert.equal(typeof el.type, 'string', 'only plain elements');
    assert.ok(!/^(script|style|iframe|img|svg|object|embed|link|meta|form|input|base)$/i.test(el.type), `no <${el.type}>`);
    for (const [k, v] of Object.entries(el.props)) {
      if (v === undefined) continue;
      assert.ok(ALLOWED.has(k), `<${el.type} ${k}>`);
      assert.ok(!/^on/i.test(k) && k !== 'dangerouslySetInnerHTML' && k !== 'innerHTML' && k !== 'style', `<${el.type} ${k}>`);
      if (k === 'id') assert.match(v, /^md-[\p{L}\p{M}\p{N}_-]*$/u);
      if (k === 'dir') assert.equal(v, 'ltr');
      if (k.startsWith('data-md-')) assert.match(v, /^\d+$/, 'a data attribute is a number');
      if (k === 'href') assert.ok(/^(https?:|mailto:)/i.test(v) || v === '#/s/x/f/docs%2Fevil.md', `href ${v}`);
      if (k === 'class') assert.match(v, /^[a-z0-9 _-]+$/, 'a class is the view\'s own');
      if (k === 'title') assert.ok(!/alert|javascript|onmouseover/i.test(v), `title ${v}`);
    }
    if (el.type === 'a' && /^https?:/.test(el.props.href)) {
      assert.equal(el.props.target, '_blank');
      assert.match(el.props.rel, /noopener/);
      assert.match(el.props.rel, /noreferrer/);
    }
  }
  // What a browser would follow: http(s) and mailto only, never a script, data or another host.
  const hrefs = all.filter((el) => el.type === 'a').map((el) => el.props.href);
  assert.ok(hrefs.includes('https://example.com/a?b=1') && hrefs.includes('mailto:a@b.c'));
  for (const bad of ['javascript', 'data:', 'vbscript', 'file:', 'onmouseover', '"']) assert.ok(!hrefs.some((x) => x.toLowerCase().includes(bad)), bad);
  assert.ok(!hrefs.some((x) => x.startsWith('//')), 'no link to another host without a scheme');
  // Raw HTML is shown as its text.
  const shown = textOf(all);
  assert.ok(shown.includes('<script>alert(9)</script>') && shown.includes('<img src=x onerror=alert(7)>'));
  // Blocked links show where they pointed.
  assert.ok(all.some((el) => el.props.class === 'md-blocked' && textOf(el).includes('javascript:alert(1)')));
  // Heading ids never name anything of the page.
  const ids = all.filter((el) => el.props.id).map((el) => el.props.id);
  assert.ok(ids.includes('md-centaur_snapshot') || ids.includes('md-__centaur_snapshot__') || ids.some((x) => x.startsWith('md-centaur')), ids.join());
  assert.ok(ids.includes('md-app'));
  assert.ok(!ids.includes('app') && !ids.includes('__CENTAUR_SNAPSHOT__'));
  // The links and code blocks the numbers refer to.
  assert.ok(links.length >= 2 && codes.length >= 2);
});

test('toVnodes: code through legible() — one left-to-right line each, an override shown as its code point; prose marked', () => {
  const all = elements(toVnodes(parse(evil), h, {}));
  const pre = all.find((el) => el.type === 'pre' && textOf(el).includes('rm -rf'));
  const code = pre.children.find((c) => c.type === 'code');
  const bdo = code.children.filter((c) => c.type === 'bdo');
  assert.ok(bdo.length >= 1 && bdo.every((b) => b.props.dir === 'ltr'));
  assert.ok(textOf(code).includes('⟨U+202E⟩') && textOf(code).includes('⟨U+2066⟩'));
  assert.ok(!textOf(code).includes(String.fromCodePoint(0x202e)));
  const prose = all.find((el) => el.type === 'p' && textOf(el).includes('Prose with an override'));
  assert.ok(textOf(prose).includes('⟨U+202E⟩'));
  assert.ok(elements(prose).some((el) => el.props.class === 'bidi'));
  // Inline code too.
  const inlineCode = elements(toVnodes(parse('run `a‮b` now'), h, {})).find((el) => el.props.class === 'md-code');
  assert.ok(inlineCode.children.some((c) => c.type === 'bdo'));
});

test('toVnodes: a folded section shows its heading and how much it hides; a long code block its head', () => {
  const tree = parse(['# One', 'a', '## Two', 'b', '### Three', 'c', '# Four', '```', ...Array.from({ length: 60 }, (_, i) => `line ${i}`), '```'].join('\n'));
  const open = elements(toVnodes(tree, h, {}));
  assert.deepEqual(open.filter((el) => /^h\d$/.test(el.type)).map((el) => [el.type, el.props.id]), [['h1', 'md-one'], ['h2', 'md-two'], ['h3', 'md-three'], ['h1', 'md-four']]);
  const folds = open.filter((el) => el.props['data-md-fold'] !== undefined);
  assert.deepEqual(folds.map((el) => [el.props['data-md-fold'], el.props['aria-expanded']]), [['0', 'true'], ['1', 'true'], ['2', 'true'], ['3', 'true']]);
  const closed = elements(toVnodes(tree, h, { folded: new Set([1]) }));
  assert.ok(!closed.some((el) => el.props.id === 'md-three'), 'what a folded section holds is not drawn');
  assert.ok(closed.some((el) => el.props.class === 'muted md-count' && textOf(el).includes('2')));
  const two = closed.find((el) => el.props['data-md-fold'] === '1');
  assert.equal(two.props['aria-expanded'], 'false');
  // 60 lines: 24 shown, and a button to show all; opened, all of them.
  const head = textOf(closed.find((el) => el.type === 'pre'));
  assert.ok(head.includes('line 23') && !head.includes('line 24'));
  const whole = textOf(elements(toVnodes(tree, h, { codeOpen: new Set([0]) })).find((el) => el.type === 'pre'));
  assert.ok(whole.includes('line 59'));
});

test('toVnodes: links inside the workspace and the document go through the page, by number', () => {
  const links = [];
  const all = elements(toVnodes(parse('[A](docs/A.md#Part) [up](#top) [out](https://x.y) [far](../../x)'), h, { links, inRoot: true, base: 'README.md', self: '#/self', hrefOf: (p) => `#/f/${encodeURIComponent(p)}` }));
  const a = all.filter((el) => el.type === 'a');
  assert.deepEqual(a.map((el) => [el.props.class, el.props.href, el.props['data-md-link']]), [
    ['md-link', '#/f/docs%2FA.md', '0'], ['md-anchor', '#/self', '1'], ['md-ext', 'https://x.y', undefined],
  ]);
  assert.deepEqual(links, [{ kind: 'doc', href: '#md-part', path: 'docs/A.md', why: null }, { kind: 'anchor', href: '#md-top', path: null, why: null }]);
  assert.ok(all.some((el) => el.props.class === 'md-blocked' && textOf(el).includes('../../x')));
  // Outside a workspace a relative link is not followed.
  const report = elements(toVnodes(parse('[A](docs/A.md)'), h, {}));
  assert.ok(!report.some((el) => el.type === 'a'));
});

test('toVnodes: an address hrefOf() gives is taken only when it stays in the page — "#…" or one "/" — else the link is this document\'s own', () => {
  const hrefs = (hrefOf) => elements(toVnodes(parse('[A](docs/a.md)'), h, { inRoot: true, base: 'README.md', self: '#/self', hrefOf })).filter((el) => el.type === 'a').map((el) => el.props.href);
  assert.deepEqual(hrefs((p) => `#/f/${encodeURIComponent(p)}`), ['#/f/docs%2Fa.md']);
  assert.deepEqual(hrefs((p) => `/files/${p}`), ['/files/docs/a.md']);
  // A consumer that does not encode: the path is the document's, and a link must not become one the document chose.
  for (const bad of ['javascript:alert(1)//docs/a.md', '//evil.example/docs/a.md', '/\\evil.example/x', 'https://evil.example/', 'data:text/html,x', ' #x', '#a b', null, undefined, 7]) {
    assert.deepEqual(hrefs(() => bad), ['#/self'], String(bad));
  }
  // An ordered list's start is a number the document gives, and only ever a number.
  const ol = elements(toVnodes(parse('7. seven\n8. eight\n'), h, {})).find((el) => el.type === 'ol');
  assert.equal(ol.props.start, 7);
});
