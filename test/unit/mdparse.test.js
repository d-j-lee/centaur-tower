// Markdown to a plain tree (web/js/mdparse.js): what Claude Code sessions and their projects write, parsed to nodes that
// hold text and nothing a browser would run; links judged before they are links; headings that fold; and no input
// that makes the parser slow.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { growth } from '../helpers.js';
import { inline, linkOf, outline, parse } from '../../web/js/mdparse.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Inline nodes as a short string: what a test can read at a glance. */
const show = (ns) => ns.map((n) => (n.t === 'text' ? JSON.stringify(n.v) : n.t === 'code' ? `code(${JSON.stringify(n.v)})` : n.t === 'br' ? 'br'
  : n.t === 'link' ? `${n.image ? 'img' : 'link'}<${n.href}>(${show(n.c)})` : `${n.t}(${show(n.c)})`)).join(' ');
const refs = new Map([['r', { href: 'https://ref.example', title: '' }]]);

test('inline: emphasis, code, links, autolinks, escapes, entities, breaks', () => {
  const cases = [
    ['plain text', '"plain text"'],
    ['*em* and **strong** and ***both***', 'em("em") " and " strong("strong") " and " em(strong("both"))'],
    ['_em_ snake_case_word __strong__', 'em("em") " snake_case_word " strong("strong")'],
    ['~~gone~~ and ~single~', 'del("gone") " and ~single~"'],
    ['a `code *not em*` b', '"a " code("code *not em*") " b"'],
    ['``a ` b``', 'code("a ` b")'],
    ['`unclosed', '"`unclosed"'],
    ['[link](https://x.y "t") after', 'link<https://x.y>("link") " after"'],
    ['[ref link][r]', 'link<https://ref.example>("ref link")'],
    ['[r]', 'link<https://ref.example>("r")'],
    ['![alt *x*](img.png)', 'img<img.png>("alt " em("x"))'],
    ['<https://a.b/c?d=1>', 'link<https://a.b/c?d=1>("https://a.b/c?d=1")'],
    ['see https://example.com/path). end', '"see " link<https://example.com/path>("https://example.com/path") "). end"'],
    ['www.example.com.', 'link<https://www.example.com>("www.example.com") "."'],
    ['[a [b](c) d](e)', '"[a " link<c>("b") " d](e)"'],
    ['**bold [link](u) bold**', 'strong("bold " link<u>("link") " bold")'],
    ['escape \\*not\\* em', '"escape *not* em"'],
    ['line one  \nline two', '"line one" br "line two"'],
    ['a\\\nb', '"a" br "b"'],
    ['a &amp; b &lt;c&gt; &#x41; &#0;', '"a & b <c> A \ufffd"'],
    ['*a **b** c*', 'em("a " strong("b") " c")'],
    ['x*y*z', '"x" em("y") "z"'],
    ['파일 `docs/A.md`를 **고쳤다**', '"파일 " code("docs/A.md") "를 " strong("고쳤다")'],
    ['[`code` link](./docs/X.md#알려진-한계)', 'link<./docs/X.md#알려진-한계>(code("code") " link")'],
    ['<script>alert(1)</script>', '"<script>alert(1)</script>"'],
    ['[x](&#106;avascript:alert(1))', 'link<javascript:alert(1)>("x")'],          // CommonMark decodes entities in a destination: judged as decoded
  ];
  for (const [src, want] of cases) assert.equal(show(inline(src, refs)), want, src);
});

test('parse: headings (ATX and setext), sections that fold, slugs that start md- and keep Korean', () => {
  const tree = parse('intro\n\n# Title\n\npara\n\n## Part A\n\ntext\n\nSetext\n---\n\n### 알려진 한계\n\n## Part A\n\n# Second ##\n');
  assert.deepEqual(tree.body.map((b) => b.t), ['p']);
  assert.deepEqual(outline(tree), [
    { level: 1, text: 'Title', slug: 'md-title', line: 2 },
    { level: 2, text: 'Part A', slug: 'md-part-a', line: 6 },
    { level: 2, text: 'Setext', slug: 'md-setext', line: 10 },
    { level: 3, text: '알려진 한계', slug: 'md-알려진-한계', line: 13 },
    { level: 2, text: 'Part A', slug: 'md-part-a-1', line: 15 },
    { level: 1, text: 'Second', slug: 'md-second', line: 17 },
  ]);
  const [title, second] = tree.sections;
  assert.deepEqual(title.sections.map((s) => s.slug), ['md-part-a', 'md-setext', 'md-part-a-1']);
  assert.deepEqual(title.sections[1].sections.map((s) => s.slug), ['md-알려진-한계']);
  assert.equal(second.sections.length, 0);
  assert.deepEqual(tree.sections.flatMap(function all(s) { return [s.n, ...s.sections.flatMap(all)]; }), [0, 1, 2, 3, 4, 5]);
  // A slug from hostile text is still only md- and letters, digits, - and _.
  const evil = outline(parse('# __proto__ <img src=x>\n# app\n# "><script>\n'));
  assert.deepEqual(evil.map((h) => h.slug), ['md-proto-img-srcx', 'md-app', 'md-script']);      // __proto__ is strong emphasis
  for (const h of evil) assert.match(h.slug, /^md-[\p{L}\p{M}\p{N}_-]*$/u);
});

test('parse: lists — nested, ordered, task items, loose and tight, fences inside items', () => {
  const tree = parse(['- [ ] task', '- [x] done', '  - nested', '    1. deep', '', '3. three', '4. four', '', '- item', '', '  ```sh', '  npm test', '  ```', ''].join('\n'));
  const [tasks, ordered, loose] = tree.body;
  assert.equal(tasks.t, 'list');
  assert.deepEqual(tasks.items.map((i) => i.task), [false, true]);
  assert.equal(tasks.items[1].children[1].t, 'list');
  assert.equal(tasks.items[1].children[1].items[0].children[1].ordered, true);
  assert.deepEqual([ordered.ordered, ordered.start, ordered.items.length], [true, 3, 2]);
  assert.equal(loose.items[0].children[1].t, 'code');
  assert.equal(loose.items[0].children[1].text, 'npm test');
  assert.equal(loose.items[0].children[1].lang, 'sh');
});

test('parse: GFM tables with alignment and escaped pipes, quotes with lazy lines, code, rules, HTML kept as text', () => {
  const tree = parse(['| a | b \\| c | d |', '|:-|-:|:-:|', '| 1 | `x\\|y` | |', '', '> quote', 'lazy', '> > nested', '', '```js', 'const a = 1;', '```', '',
    '    indented code', '', '***', '', '<details>', '<summary>x</summary>', '', '[r]: https://ref "Title"', '', '~~~', 'unclosed fence'].join('\n'));
  const [table, quote, fenced, indented, hr, htmlBlock, tilde] = tree.body;
  assert.equal(table.t, 'table');
  assert.deepEqual(table.align, ['left', 'right', 'center']);
  assert.deepEqual(table.head.map(show), ['"a"', '"b | c"', '"d"']);
  assert.deepEqual(table.rows.map((r) => r.map(show)), [['"1"', 'code("x|y")', '']]);
  assert.equal(quote.t, 'quote');
  assert.equal(show(quote.children[0].c), JSON.stringify('quote\nlazy'));
  assert.equal(quote.children[1].t, 'quote');
  assert.deepEqual([fenced.t, fenced.lang, fenced.text, fenced.closed], ['code', 'js', 'const a = 1;', true]);
  assert.deepEqual([indented.t, indented.text], ['code', 'indented code']);
  assert.equal(hr.t, 'hr');
  assert.deepEqual([htmlBlock.t, htmlBlock.text], ['html', '<details>\n<summary>x</summary>']);
  assert.deepEqual([tilde.t, tilde.text, tilde.closed], ['code', 'unclosed fence', false]);
  assert.deepEqual(tree.refs.get('r'), { href: 'https://ref', title: 'Title' });
});

test('parse: no node carries an attribute from content — every key is one the parser names', () => {
  const text = fs.readFileSync(path.join(root, 'test', 'e2e', 'fixtures', 'evil.md'), 'utf8');
  const tree = parse(text);
  const KEYS = new Set(['t', 'v', 'c', 'href', 'title', 'image', 'text', 'lang', 'closed', 'line', 'children', 'items', 'task', 'ordered', 'start', 'loose',
    'head', 'rows', 'align', 'level', 'heading', 'slug', 'body', 'sections', 'n', 'refs', 'lines']);
  const seen = new Set();
  const walk = (x) => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x instanceof Map || x === null || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x)) { seen.add(k); assert.ok(KEYS.has(k), `a node key "${k}"`); walk(v); }
  };
  walk(tree);
  assert.ok(seen.has('href') && seen.has('lang'));
  // Raw HTML is a block of text, never anything else.
  const blocksOf = (s) => [...s.body, ...s.sections.flatMap(blocksOf)];
  assert.ok(blocksOf(tree).some((b) => b.t === 'html' && b.text.includes('<script>')));
  // Nesting stops at 24: 5,000 nested quotes are 24 levels and then text.
  let depth = 0;
  for (let q = blocksOf(tree).find((b) => b.t === 'quote'); q && q.t === 'quote'; q = q.children[0]) depth += 1;
  assert.ok(depth <= 24 && depth >= 20, `depth ${depth}`);
});

test('parse: a paragraph over 40,000 characters is kept as text, unparsed', () => {
  const long = `${'**a** '.repeat(8000)}`;
  const tree = parse(long);
  assert.equal(tree.body[0].t, 'raw');
  assert.equal(tree.body[0].text, long.trim());
});

// ── links ───────────────────────────────────────────────────────────────────────────────────────
test('linkOf: only http, https and mailto leave the page; scripts, data, files, other hosts and paths out of the root are blocked', () => {
  const TAB = '\t';
  const NUL = String.fromCharCode(0);
  const ZW = String.fromCodePoint(0x200b);
  const blocked = [
    'javascript:alert(1)', 'JaVaScRiPt:alert(2)', `java${TAB}script:alert(3)`, `java${NUL}script:x`, ` javascript:x`, `java${ZW}script:x`, 'javascript&colon;x',
    'data:text/html,<script>alert(5)</script>', 'DATA:image/png;base64,xx', 'vbscript:x', 'file:///etc/passwd', 'FILE:x',
    '//evil.example/x', '\\\\evil\\share', '/\\evil.example', 'https://example.com"onmouseover="alert(6)', 'https://e.com/<x>', 'https://e.com/`x`',
    `https://e${ZW}.com`, 'C:\\Users\\x\\.ssh\\id_rsa', 'c:/x', '../../etc/passwd', '../../x.md', 'docs/../../../x', 'ftp://x', 'chrome://settings', 'about:blank', '',
  ];
  for (const href of blocked) assert.equal(linkOf(href, { base: 'docs/A.md', inRoot: true }).kind, 'blocked', JSON.stringify(href));
  assert.deepEqual(linkOf('https://example.com/a?b=1', {}), { kind: 'external', href: 'https://example.com/a?b=1', path: null, why: null });
  assert.equal(linkOf('HTTP://EXAMPLE.COM', {}).kind, 'external');
  assert.deepEqual(linkOf('mailto:a@b.c', {}), { kind: 'external', href: 'mailto:a@b.c', path: null, why: null });
  assert.deepEqual(linkOf('#Some-Heading', {}), { kind: 'anchor', href: '#md-some-heading', path: null, why: null });
  assert.deepEqual(linkOf('#알려진-한계', {}), { kind: 'anchor', href: '#md-알려진-한계', path: null, why: null });
  assert.deepEqual(linkOf('./other.md#Some-Heading', { base: 'docs/A.md', inRoot: true }), { kind: 'doc', href: '#md-some-heading', path: 'docs/other.md', why: null });
  assert.deepEqual(linkOf('../README.md', { base: 'docs/A.md', inRoot: true }), { kind: 'doc', href: null, path: 'README.md', why: null });
  assert.deepEqual(linkOf('/docs/X%20Y.md', { base: 'a/b/c.md', inRoot: true }), { kind: 'doc', href: null, path: 'docs/X Y.md', why: null });
  assert.deepEqual(linkOf('docs\\B.md', { base: 'A.md', inRoot: true }), { kind: 'doc', href: null, path: 'docs/B.md', why: null });
  // Outside a workspace (a report from a transcript), a relative link has nothing to resolve against.
  assert.deepEqual(linkOf('docs/A.md', {}), { kind: 'blocked', href: 'docs/A.md', path: null, why: 'no_root' });
  assert.equal(linkOf('javascript:x', {}).why, 'scheme');
  assert.equal(linkOf('//evil.example/x', {}).why, 'host');
  assert.equal(linkOf('../../x', { base: 'A.md', inRoot: true }).why, 'outside');
  assert.equal(linkOf('x'.repeat(3000), { inRoot: true }).why, 'too_long');
});

// ── speed ───────────────────────────────────────────────────────────────────────────────────────
test('parse and inline: no pathological input grows faster than linear (17 inline and 9 block cases)', () => {
  const inlineCases = {
    '[ only': (n) => '['.repeat(n), '[a]( unclosed': (n) => '[a]('.repeat(n / 4), '*a stars': (n) => '*a '.repeat(n / 3), '_a* mixed': (n) => '_a* **b_ '.repeat(n / 9),
    'nested [[[x]]]': (n) => `${'['.repeat(n / 2)}x${']'.repeat(n / 2)}`, 'backtick runs': (n) => Array.from({ length: n / 22 }, (_, i) => `${'`'.repeat((i % 40) + 1)}x`).join(' '),
    '](x) closers': (n) => '](x) '.repeat(n / 5), '![ images': (n) => '![a'.repeat(n / 3), 'links ok': (n) => '[a](b) '.repeat(n / 7), 'emph ok': (n) => '**a** _b_ '.repeat(n / 10),
    '<auto': (n) => '<http://a '.repeat(n / 10), 'url-ish': (n) => 'http://x( '.repeat(n / 10), '~~ runs': (n) => '~~a '.repeat(n / 4), 'escapes': (n) => '\\*\\_\\['.repeat(n / 6),
    'brackets then links': (n) => `${'['.repeat(n / 2)}${'[a](b)'.repeat(n / 12)}`, 'rule of three': (n) => '*a **a ***a '.repeat(n / 12), 'openers never closed': (n) => `${'**a '.repeat(n / 8)}${'a* '.repeat(n / 6)}`,
  };
  for (const [name, make] of Object.entries(inlineCases)) {
    const g = growth(make(39_000), make(9_750), (s) => inline(s, refs));
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
  const blockCases = {
    'nested quotes': (n) => '> '.repeat(n / 2), 'nested lists': (n) => Array.from({ length: n / 40 }, (_, i) => `${' '.repeat((i % 30) * 2)}- item`).join('\n'),
    'table rows': (n) => `| a | b |\n|---|---|\n${'| 1 | 2 |\n'.repeat(n / 10)}`, 'unclosed fences': (n) => '```\n'.repeat(n / 4), 'html lines': (n) => '<div>\n'.repeat(n / 6),
    'lazy quote': (n) => `> a\n${'b\n'.repeat(n / 2)}`, 'many refs': (n) => Array.from({ length: n / 20 }, (_, i) => `[r${i}]: https://x/${i}`).join('\n'),
    'setext': (n) => 'a\n=\n'.repeat(n / 4), 'list markers': (n) => '- - - - - - - - - - x\n'.repeat(n / 22),
  };
  for (const [name, make] of Object.entries(blockCases)) {
    const g = growth(make(160_000), make(40_000), parse);
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});

test('parse: the inputs found slow grow linearly — a wide table, runs of spaces in headings, rules, definitions, paragraphs and hard breaks', () => {
  // A table whose header has k columns over k rows of one "|": k*k cells if every row were padded to the header.
  const table = (k) => `${'|a'.repeat(k)}|\n${'|-'.repeat(k)}|\n${'|\n'.repeat(k)}`;
  const g = growth(table(4000), table(1000), parse);
  assert.ok(g.ok, `wide table: ${g.detail}`);
  // A row keeps the cells it has: the tree holds no more cells than the document has pipes.
  const tb = parse(table(4000)).body[0];
  assert.equal(tb.t, 'table');
  assert.ok(tb.rows.reduce((n, r) => n + r.length, 0) <= 4000 * 2, 'no padded cells');
  const spaces = {
    'ATX heading with a long run of spaces inside': (n) => `# a${' '.repeat(n)}b\n`,
    'ATX heading, spaces, then a # that does not close it': (n) => `# a${' '.repeat(n)}#b\n`,
    'table rule candidate, spaces, then x': (n) => `a | b\n|-${' '.repeat(n)}x\n`,
    'reference definition, spaces, then a word': (n) => `[a]: x${' '.repeat(n)}y\n`,
    'paragraph with a run of spaces inside': (n) => `a${' '.repeat(n)}b\n`,
    'hard break after a run of spaces': (n) => `a${' '.repeat(n)}b  \nc\n`,
  };
  for (const [name, make] of Object.entries(spaces)) {
    const r = growth(make(80_000), make(20_000), parse);
    assert.ok(r.ok, `${name}: ${r.detail}`);
  }
  // What these lines mean is unchanged by how they are now read.
  assert.deepEqual(outline(parse('# a   b   #\n## c ##   \n### #\n#nope\n####### seven\n')).map((h) => [h.level, h.text]), [[1, 'a   b'], [2, 'c'], [3, '']]);
  assert.deepEqual(parse('[a]: https://x.y  "T"\n[b]: <https://z>\n[c]: q r\n').refs, new Map([['a', { href: 'https://x.y', title: 'T' }], ['b', { href: 'https://z', title: '' }]]));
  assert.equal(parse('a | b\n|:-|-:|\n').body[0].t, 'table');
  assert.equal(parse('a | b\n|-  x\n').body[0].t, 'p');
});

test('inline: a bare URL ending in a run of ")" costs its length, not its square', () => {
  // The run is capped by the URL length (2,048), so the cost per URL is what grows: many URLs, each 4x longer.
  const urls = (len) => Array.from({ length: 80 }, () => `http://a${')'.repeat(len)} `).join('\n\n');
  const g = growth(urls(2000), urls(500), parse);
  assert.ok(g.ok, g.detail);
  assert.equal(show(inline('see http://a.b/c(d)) and (http://e.f/g))', refs)), '"see " link<http://a.b/c(d)>("http://a.b/c(d)") ") and (" link<http://e.f/g>("http://e.f/g") "))"');
});

test('parse: README and every docs/*.md parse, with an outline', () => {
  const files = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];
  for (const f of files) {
    const tree = parse(fs.readFileSync(path.join(root, f), 'utf8'));
    assert.ok(outline(tree).length >= 1, f);
  }
});
