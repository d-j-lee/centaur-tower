// The tab's icon (D82). With a pinned tab the browser shows the icon and not the title, so the icon says what the title
// counts: the tower's own icon, and while the title says `(n) Centaur Tower` — sessions that wait on the human, the same
// count (main.js) — the same icon with a badge. The badge says it by its shape first, the ⚑ flag in a disc, and by the
// needs-you colour second (dj C-021: no state said by colour alone). It carries no number: the title counts.
// The picture is made here, as a data: URI, and never fetched (CSP img-src data:). Its colours are the icon's own — the
// tower's palette, as index.html draws it — not the theme's: the tab strip is the browser's, not the page's. A snapshot
// keeps the icon it was written with (src/snapshot/snapshot.js copies index.html's), and main.js does not draw a badge
// there: a record calls nobody. Every browser API is read inside a function: the page's modules are also imported in Node.

const TILE = '#1b2226';
const AMBER = '#e59a00';     // --hold, the needs-you colour, of the tower's palette (web/styles.css)
const PAPER = '#fcfcf8';

/** The tower's icon: a strip board, its top strip in amber. index.html links it as it is (a unit test holds the two alike). */
const ICON = `<rect width='32' height='32' rx='6' fill='${TILE}'/><rect x='5' y='8' width='22' height='5' fill='${AMBER}'/>`
  + `<rect x='9' y='15' width='18' height='4' fill='${PAPER}'/><rect x='9' y='21' width='18' height='4' fill='${PAPER}' opacity='.55'/>`;
/** The badge: a disc in the needs-you colour ringed in the tile's, and in it the ⚑ — a pole and a notched cloth — in the tile's. */
const BADGE = `<circle cx='23' cy='23' r='8.5' fill='${AMBER}' stroke='${TILE}' stroke-width='2'/>`
  + `<path d='M19.8 17.2v12' stroke='${TILE}' stroke-width='1.8' stroke-linecap='round'/><path d='M20.4 17.3h8l-2.1 3.3 2.1 3.3h-8z' fill='${TILE}'/>`;

/** An SVG as a data: URI, with what a URI cannot hold raw escaped (as index.html writes it). */
const uriOf = (svg) => `data:image/svg+xml,${svg.replace(/[<>#%"]/g, (c) => encodeURIComponent(c))}`;
const svgOf = (inner) => `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>${inner}</svg>`;

/**
 * The tab's icon for this many sessions waiting on the human, as the title counts them: the tower's own with no one
 * waiting (anything that is not a whole number above 0 counts as no one), with the ⚑ badge otherwise.
 * @param {number} needs @returns {string} a data: URI
 */
export function faviconHref(needs) {
  return uriOf(svgOf(Number.isInteger(needs) && needs > 0 ? ICON + BADGE : ICON));
}

/**
 * Puts that icon on the page: the first `link[rel="icon"]`, only when it is not already that one. A page without one is
 * left as it is.
 * @param {number} needs @param {Document} [doc]
 */
export function showFavicon(needs, doc = globalThis.document) {
  const link = doc?.querySelector?.('link[rel="icon"]');
  if (!link) return;
  const href = faviconHref(needs);
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}
