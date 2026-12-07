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
