// The page's CSS custom properties are a contract with dj-assets: its bridge for this tower
// (dist/bridges/centaur-tower/<theme>.css, vendored as web/dj/theme.css by scripts/dj-sync.js) sets the colour tokens by
// these names, and its tower_check fails ("tower-vars-bridged") on a name it does not know. That check runs in the
// dj-assets repository, not here, so a new variable would break the bridge without a sound in this one. The names are
// pinned: adding or removing one is a change to the dj-assets bridge (src/bridges/centaur-tower.json, or its contract's
// ignoreVars) made with this list. A value is set in place, or with a variable already here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
// What dj-assets vendors here is not the tower's own CSS (its tower_check skips these folders too).
const VENDORED = new Set(['dj', 'cast', 'vendor']);

/** The tower's own stylesheets: every .css under web/ outside the vendored folders, by path from web/. */
function sheets(dir = WEB) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return dir === WEB && VENDORED.has(d.name) ? [] : sheets(p);
    return d.name.endsWith('.css') ? [path.relative(WEB, p).split(path.sep).join('/')] : [];
  }).sort();
}

/** The custom properties a stylesheet defines (a declaration `--name:`, comments left out). */
function definedVars(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return new Set([...text.matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:/g)].map((m) => m[1]));
}

const PINNED = [
  // the colour tokens the dj-assets bridge sets (three blocks of web/styles.css: light, dark by the system, dark by choice)
  '--board', '--rail', '--paper', '--inset', '--ink', '--pencil', '--faint', '--rule',
  '--hold', '--hold-ink', '--hold-wash', '--air', '--air-ink', '--air-wash', '--land', '--land-ink', '--land-wash',
  '--park', '--park-ink', '--alarm', '--alarm-ink', '--alarm-wash', '--tab-ink', '--tab-ink-strong',
  // the accent's place (D98): the tower's own value is its ink, so without the bridge's accent the ring and the outline of
  // what is chosen are drawn as in 0.4.0; a link's underline, and a markdown link's letters in pencil text, are now the
  // ink (0.4.0: the text's own colour)
  '--accent', '--accent-ink',
  // the tower's own, which the bridge leaves alone (its contract's ignoreVars)
  '--font', '--mono', '--state', '--state-ink', '--state-wash', '--rack-top', '--rail-top', '--top-gap',
].sort();

test('the custom properties the tower\'s stylesheets define are the pinned list: a new one is a change to the dj-assets bridge too', () => {
  const found = new Map();
  for (const rel of sheets()) for (const name of definedVars(fs.readFileSync(path.join(WEB, rel), 'utf8'))) found.set(name, [...(found.get(name) ?? []), rel]);
  const added = [...found.keys()].filter((n) => !PINNED.includes(n)).sort();
  const gone = PINNED.filter((n) => !found.has(n));
  assert.ok(sheets().includes('styles.css'), 'web/styles.css is read');
  assert.deepEqual({ added: added.map((n) => `${n} (${found.get(n).join(', ')})`), gone }, { added: [], gone: [] },
    'web/styles.css and web/css/*.css define other custom properties than the pinned list. The dj-assets bridge must change too: '
    + 'add the name to its src/bridges/centaur-tower.json (a colour it themes) or to adapters/centaur-tower/contract.json ignoreVars '
    + '(one it leaves alone), or its tower_check fails tower-vars-bridged; then change PINNED here. Or set the value in place, '
    + 'or with a variable already in the list');
});

test('definedVars reads declarations, not uses: var(--x) and comments name nothing', () => {
  assert.deepEqual([...definedVars(':root { --a: #fff; --b-c:var(--a); }\n.x{--d :1px;color:var(--e)} /* --f: 1 */')].sort(), ['--a', '--b-c', '--d']);
});

/**
 * Every declaration of the tower's own stylesheets: its rule's selectors (a selector list split at its top-level commas),
 * its property and its value, comments left out. A rule inside @media is read as its own rule.
 */
function declarations() {
  const out = [];
  for (const rel of sheets()) {
    const css = fs.readFileSync(path.join(WEB, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const head = m[1].trim();
      if (head.startsWith('@')) continue;
      const selectors = head.split(/,(?![^()[\]]*[)\]])/).map((x) => x.trim()).filter(Boolean);
      for (const d of m[2].split(';')) {
        const at = d.indexOf(':');
        if (at < 0) continue;
        out.push({ file: rel, selectors, property: d.slice(0, at).trim(), value: d.slice(at + 1).trim() });
      }
    }
  }
  return out;
}

/**
 * Where the accent is drawn (D98): the focus ring, the underline of a link, a markdown link's letters on paper, and the
 * outline of what is chosen — a strip, a turn row, a tab. Never a fill, a band, a wash or a state's mark: those are the
 * states' colours, which nothing else borrows (D78).
 */
const ACCENT_PLACES = [
  [':focus-visible', 'outline', '--accent'],
  ['a', 'text-decoration-color', '--accent'],
  ['.linkish', 'text-decoration-color', '--accent'],
  ['.md a', 'color', '--accent-ink'],
  ['.strip.is-selected', 'box-shadow', '--accent'],
  ['.touch .touch-card[aria-pressed="true"]', 'box-shadow', '--accent'],
  ['.touch .touch-key[aria-pressed="true"]', 'box-shadow', '--accent'],
  ['.trow.is-selected', 'box-shadow', '--accent'],
  ['.tab[aria-selected="true"]', 'border-bottom-color', '--accent'],
];

test('the accent is drawn only in its places (D98): each declaration that uses it, for every selector of its rule', () => {
  const wrong = [];
  const used = new Set();
  for (const d of declarations()) {
    for (const name of ['--accent', '--accent-ink']) {
      if (!new RegExp(`var\\(${name}\\)`).test(d.value)) continue;
      for (const sel of d.selectors) {
        const place = ACCENT_PLACES.find(([s, p, v]) => s === sel && p === d.property && v === name);
        if (place) used.add(place.join(' ')); else wrong.push(`${d.file}: ${sel} { ${d.property}: ${d.value} }`);
      }
    }
  }
  assert.deepEqual(wrong, [], 'the accent outside its places');
  assert.deepEqual(ACCENT_PLACES.map((p) => p.join(' ')).filter((p) => !used.has(p)), [], 'each place draws the accent');
});

test('an alarm\'s letters are --alarm-ink (D98): `color: var(--alarm)` only on an icon — every selector of its rule ends in svg', () => {
  const wrong = [];
  for (const d of declarations()) {
    if (d.property !== 'color' || !/var\(--alarm\)/.test(d.value)) continue;
    for (const sel of d.selectors) if (!/(^|[\s>])svg$/.test(sel)) wrong.push(`${d.file}: ${sel} { color: ${d.value} }`);
  }
  assert.deepEqual(wrong, []);
  // The flag's frame is its letters' colour (currentColor): an alarm's flag sets its frame to the alarm itself.
  const flag = declarations().filter((d) => d.selectors.includes('.flag.is-alarm'));
  assert.deepEqual(flag.map((d) => `${d.property}: ${d.value}`).sort(), ['border-color: var(--alarm)', 'color: var(--alarm-ink)']);
});

test('declarations() reads each declaration with every selector of its rule, inside @media too', () => {
  const css = declarations();
  assert.ok(css.some((d) => d.selectors.includes(':focus-visible') && d.property === 'outline'), 'the focus ring');
  assert.ok(css.length > 1000, `${css.length} declarations`);
});
