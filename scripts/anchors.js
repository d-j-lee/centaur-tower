// The anchors GitHub gives a markdown document's headings, so that check.js can tell a link to `#section` that leads
// nowhere. GitHub (github-slugger) lower-cases the heading's text, drops punctuation and symbols except `-` and `_`,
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

