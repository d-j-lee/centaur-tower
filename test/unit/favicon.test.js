// The tab's icon (D82): the tower's own, and while the tab's title counts sessions that wait on the human — `(n) Centaur
// Tower`, the same count — the same icon with a badge that carries the ⚑ shape first and the needs-you colour second
// (dj C-021: no state said by colour alone). Built in the page as a data: URI from one pure function, never fetched; the
// snapshot keeps the icon index.html links (src/snapshot/snapshot.js copies it as it is).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { faviconHref, showFavicon } from '../../web/js/favicon.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const linked = () => /<link rel="icon" href="([^"]+)">/.exec(fs.readFileSync(path.join(WEB, 'index.html'), 'utf8'))?.[1];
const PREFIX = 'data:image/svg+xml,';
const svgOf = (href) => decodeURIComponent(href.slice(PREFIX.length));
/** The elements of an SVG text, in order: [name, attributes]. */
const elements = (svg) => [...svg.matchAll(/<(\w+)((?:\s+[\w:-]+='[^']*')*)\s*\/?>/g)].map((m) => [m[1], Object.fromEntries([...m[2].matchAll(/([\w:-]+)='([^']*)'/g)].map((a) => [a[1], a[2]]))]);
/** The needs-you colour of the tower's own palette: styles.css's first --hold (the light block). */
const HOLD = /--hold:\s*(#[0-9a-f]{6})/i.exec(fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8'))[1].toLowerCase();

test('nobody waiting: the icon index.html links, the one picture kept in one place', () => {
  assert.equal(faviconHref(0), linked(), 'index.html links what the page draws with no one waiting');
  for (const odd of [undefined, null, NaN, -1, 0.5, '3', Infinity, {}]) assert.equal(faviconHref(odd), linked(), String(odd));
});

test('someone waiting: the same icon, and a badge — a disc ringed in the tile\'s colour with the ⚑ flag drawn in it, in the needs-you colour', () => {
  const plain = elements(svgOf(faviconHref(0)));
  const one = faviconHref(1);
  assert.ok(one.startsWith(PREFIX), 'a data: URI the page can set without a request (CSP img-src data:)');
  assert.equal(faviconHref(7), one, 'no number: the title counts, the icon only marks');
  const badged = elements(svgOf(one));
  assert.deepEqual(badged.slice(0, plain.length - 0), plain, 'the tower\'s own icon first, as it is');
  const added = badged.slice(plain.length);
  const tile = plain.find(([n]) => n === 'rect')[1].fill;
  const disc = added.find(([n]) => n === 'circle')?.[1];
  const flag = added.filter(([n]) => n === 'path').map(([, a]) => a);
  assert.ok(disc, 'a disc');
  assert.equal(disc.fill.toLowerCase(), HOLD, 'in the needs-you colour of the tower\'s palette');
  assert.equal(disc.stroke, tile, 'ringed in the tile\'s colour, apart from the bars under it');
  assert.ok(flag.length >= 1, 'the flag\'s shape');
  // The shape says it without the colour: the flag is drawn in the tile's colour, the disc's opposite.
  for (const f of flag) assert.ok([f.fill, f.stroke].includes(tile), JSON.stringify(f));
  assert.ok(Number(disc.r) >= 7, `a badge one can see at 16 px: r ${disc.r} of 32`);
});

test('the icon is a picture only: no text, no reference to fetch, nothing a browser would run', () => {
  for (const href of [faviconHref(0), faviconHref(2)]) {
    const svg = svgOf(href);
    assert.doesNotMatch(svg, /<text|<script|<image|<use|<foreignObject|href=|url\(|on\w+=/i);
    assert.match(svg, /^<svg xmlns='http:\/\/www\.w3\.org\/2000\/svg' viewBox='0 0 32 32'>[\s\S]*<\/svg>$/);
    // Every element is closed: the tags that open and those that close pair up.
    const open = (svg.match(/<(?!\/)\w+[^>]*[^/]>/g) ?? []).length;
    const close = (svg.match(/<\/\w+>/g) ?? []).length;
    assert.equal(open, close, svg);
    assert.doesNotMatch(href.slice(PREFIX.length), /[<>#"]/, 'what a URI cannot hold raw is escaped');
  }
});

test('showFavicon sets the page\'s icon to that picture, only when it changes; a page without one is left as it is', () => {
  const sets = [];
  const link = { href: faviconHref(0), getAttribute: () => link.href, setAttribute: (name, value) => { sets.push([name, value]); link.href = value; } };
  const doc = { querySelector: (sel) => (sel === 'link[rel="icon"]' ? link : null) };
  showFavicon(0, doc);
  assert.deepEqual(sets, [], 'already the plain icon');
  showFavicon(3, doc);
  assert.deepEqual(sets, [['href', faviconHref(3)]]);
  showFavicon(4, doc);
  assert.equal(sets.length, 1, 'the same badge: nothing to set');
  showFavicon(0, doc);
  assert.deepEqual(sets.at(-1), ['href', faviconHref(0)]);
  assert.doesNotThrow(() => showFavicon(2, { querySelector: () => null }));
  assert.doesNotThrow(() => showFavicon(2, undefined));
});
