// What the documents step of check.js reads in a markdown document: the centaur commands it names, the release
// versions it names, and the anchors GitHub gives its headings, so that a link to `#section` that leads nowhere is
// told. GitHub (github-slugger) lower-cases the heading's text, drops punctuation and symbols except `-` and `_`,
// and turns each space into a hyphen; a heading seen before gets `-1`, `-2`, … in turn.

/** The anchor of one heading's text. */
export function slugOf(text) {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** The anchors of a markdown document, in order: headings outside fenced code. */
export function anchorsOf(markdown) {
  const out = new Set();
  const seen = new Map();
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
    if (!m) continue;
    const base = slugOf(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

/**
 * The centaur commands a markdown document names that the CLI does not have, as {line, cmd}: `centaur X`,
 * bin/centaur.js X and centaur.js X, in code spans, JSON strings and code blocks. `commands` is the set of names the CLI's help lists.
 * A name glued to the next word (`centaur cockpit은`) is not read: a miss, never a false failure.
 */
export function unknownCommands(markdown, commands) {
  const out = [];
  markdown.split(/\r?\n/).forEach((text, i) => {
    // `centaur X` only where code starts: a line, a backtick or a JSON quote (prose says "the centaur plugin"); centaur.js X
    // after any separator, slash or backslash. The name ends at a space, a quote, punctuation or a hyphen.
    for (const m of text.matchAll(/(?:(?:^|[`"])centaur|(?:^|[\s`"/\\])centaur\.js) ([a-z]+)(?=[\s`".,;:)*-]|$)/g)) if (!commands.has(m[1])) out.push({ line: i + 1, cmd: m[1] });
  });
  return out;
}

/**
 * The versions a markdown document names as this project's releases, as {line, version}, in this project's places only.
 * Anywhere, code blocks too: centaur-tower#v<version> and centaur-tower@v<version> (a marketplace or a package pinned to a
 * tag; also after .git, as a git URL writes it), centaur-tower/releases/(tag|download)/v<version>, and the first path
 * segment that is v<x.y.z> under centaur-tower/, within its first seven (archive/refs/tags/v<x.y.z>.zip or .tar.gz, the
 * Source code a release carries; tree/ or blob/ at the tag; a bound, so that a line costs no more than its length). In
 * the text — inline code included, fenced code not — v<x.y.z> outside a URL and a link target (NOT_TEXT, which costs a
 * line its length too). Another project's version
 * is not read: in a URL (nodejs.org/dist/v22.12.0/…), after `/`, `@`, `#`, `=` or `:` (actions/checkout@v4.2.2,
 * tag/v2.47.1.windows.1, (#v2-계획), node:v22.1.0, --branch=v1.2.3 — which may be this project's too: nothing in the
 * words says, so it is not read either), or glued to a letter, digit, dot or hyphen (`dev1.2.3`, `node-v22.12.0`). Neither is a Node major (`v22`), a bare version (`2.1.335`), a segment that only starts
 * with a version (`compare/v0.4.0...v0.5.0`) or another repository whose name starts with centaur-tower. The version ends
 * before a word after a hyphen (`v0.5.1-only` is 0.5.1) unless it is a pre-release: a number or alpha, beta, rc, pre,
 * preview, next, canary, dev or nightly, with numbers or dotted parts after (`-rc.1`, `-beta`, `-0`) — not an archive's
 * extension (`.zip`, `.tar.gz`). Fenced code is what CommonMark fences (fenceOf).
 */
const PRE_RELEASE = String.raw`(?:-(?:\d[0-9A-Za-z]*|(?:alpha|beta|rc|pre|preview|next|canary|dev|nightly)\d*)(?![A-Za-z])(?:\.(?!(?:zip|tar|tgz|gz)(?![0-9A-Za-z]))[0-9A-Za-z]+)*)?`;
const REF = String.raw`\d+(?:\.\d+)*${PRE_RELEASE}`;
const FULL = String.raw`\d+\.\d+\.\d+(?:\.\d+)*${PRE_RELEASE}`;
// Where a path segment ends: the address does, or the next segment, query or fragment starts, or an archive's extension,
// or a full stop that ends the sentence, or the run of marks GitHub leaves off an address's end (cmark-gfm's autolink_delim:
// trailing `?` `!` `.` `,` `:` `*` `_` `~` `'` `"` and `;`, and every `)` more than the `(` the address holds — a segment holds
// none) before the end of the line, a blank, `<` or a `|` (a table cell ends there; one outside a table is taken as an end
// too, so the check fails rather than misses there). An entity's `&name;` is not left off. A mark a letter follows stays in.
const SEGMENT_END = String.raw`(?=$|[/?#\s)\]>"'\x60<,;!|*]|\.(?:zip|tar\.gz|tgz)(?![\p{L}\p{N}])|\.(?=$|[\s)\]>"'\x60<,;!|*])|[.:_~?!,;*)'"]+(?=$|[\s<|]))`;
const OWN_PIN = new RegExp(String.raw`(?<![\p{L}\p{N}_-])centaur-tower(?:(?:\.git)?[#@]v(${REF})|/releases/(?:tag|download)/v(${REF})|(?:/[^\s/?#()<>\[\]"'\x60]+){0,6}?/v(${FULL})${SEGMENT_END})`, 'gu');
const TEXT_PIN = new RegExp(String.raw`(?<![\p{L}\p{N}_.\-/@#=:\\+~%&?$])v(${FULL})`, 'gu');
// What is not the text: a URL and a link's target, to the first `)`. A URL is looked for once in each run of letters,
// digits and + . -, from the run's start, and blanked with the digits and + . - before its scheme's first letter, which
// hold no version (a scheme looked for at every letter costs a run its square). A `](` that no `)` follows takes the rest
// of the line, where only URLs are then blanked: no link target can start there, and one looked for at each `](` costs
// the square too.
const ADDRESS = String.raw`(?<![a-z0-9+.-])[0-9+.-]*[a-z][a-z0-9+.-]*:\/\/\S*`;
const NOT_TEXT = new RegExp(String.raw`${ADDRESS}|\]\([^)]*(?:\)|$)`, 'gi');
const AN_ADDRESS = new RegExp(ADDRESS, 'gi');
const blank = (m) => ' '.repeat(m.length);
/** A line of text with what is not the text blanked. */
const textOf = (line) => line.replace(NOT_TEXT, (m) => (m[0] === ']' && !m.endsWith(')') ? m.replace(AN_ADDRESS, blank) : blank(m)));
// A fence (CommonMark 0.31, Fenced code blocks): three or more backticks or tildes, at any indentation here, since list
// items are not followed; a backtick fence's info string has no backtick. It closes on the same character, at least as
// many, with nothing after them but spaces, and one that never closes runs to the end of the document.
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
/** The fence a line opens, as {char, length}, or null. */
function fenceOf(text) {
  const m = FENCE.exec(text);
  return m === null || (m[1][0] === '`' && m[2].includes('`')) ? null : { char: m[1][0], length: m[1].length };
}
const closes = (text, open) => { const m = FENCE.exec(text); return m !== null && m[1][0] === open.char && m[1].length >= open.length && m[2].trim() === ''; };
export function versionPins(markdown) {
  const out = [];
  let open = null;
  markdown.split(/\r?\n/).forEach((text, i) => {
    let fence = false;
    if (open) { if (closes(text, open)) { open = null; fence = true; } } else if ((open = fenceOf(text))) fence = true;
    const found = [...text.matchAll(OWN_PIN)];
    if (!fence && !open) found.push(...textOf(text).matchAll(TEXT_PIN));
    for (const m of found.sort((a, b) => a.index - b.index)) out.push({ line: i + 1, version: m[1] ?? m[2] ?? m[3] });
  });
  return out;
}
