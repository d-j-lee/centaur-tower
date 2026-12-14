// The view popover's rules (D97, D95), without a browser: faces are on unless this browser keeps '0' (a new browser, one
// that never touched the switch and one whose storage refuses all get faces); the brightness is the stored choice, or the
// system's when none is stored; choosing "follow the system" takes the page's data-theme away and forgets the stored
// choice (boot.js then applies none, and the system's scheme decides), and storage that refuses never throws. The browser
// globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const view = await import('../../web/js/view.js');
const { FACES_KEY, THEME_KEY, THEME_CHOICES, facesOnFrom, themeChoiceFrom, forget, applyTheme } = view;

/** A storage like localStorage, holding `kept`; `refuse` makes every call throw, as a private window's can. */
function storage(kept = {}, refuse = false) {
  const map = new Map(Object.entries(kept));
  const no = () => { throw new Error('storage refused'); };
  return {
    map,
    getItem: refuse ? no : (k) => (map.has(k) ? map.get(k) : null),
    setItem: refuse ? no : (k, v) => { map.set(k, String(v)); },
    removeItem: refuse ? no : (k) => { map.delete(k); },
  };
}

test('the keys this browser keeps the view in are the 0.4.0 ones: a choice made then is still read', () => {
  assert.equal(FACES_KEY, 'centaur.faces');
  assert.equal(THEME_KEY, 'centaur.theme');
  assert.deepEqual(THEME_CHOICES, ['system', 'light', 'dark']);
});

test('faces are on unless this browser keeps \'0\' (D95): nothing stored, \'1\' or anything else is on', () => {
  for (const stored of [undefined, null, '1', '', 'yes']) assert.equal(facesOnFrom(stored), true, JSON.stringify(stored));
  assert.equal(facesOnFrom('0'), false, 'turned off — in 0.4.0 or in 0.5.0 — stays off');
});

test('the brightness is the stored choice, else the system\'s', () => {
  assert.equal(themeChoiceFrom('light'), 'light');
  assert.equal(themeChoiceFrom('dark'), 'dark');
  for (const stored of [undefined, null, '', 'system', 'sepia']) assert.equal(themeChoiceFrom(stored), 'system', JSON.stringify(stored));
});

test('forget takes a key out, and says nothing where storage refuses', () => {
  const s = storage({ [THEME_KEY]: 'dark', other: 'x' });
  forget(THEME_KEY, s);
  assert.deepEqual([...s.map.keys()], ['other']);
  assert.doesNotThrow(() => forget(THEME_KEY, storage({}, true)));
  assert.doesNotThrow(() => forget(THEME_KEY, null));
});

test('light and dark set the page\'s data-theme and keep the choice; "follow the system" takes data-theme away and forgets the choice', () => {
  const root = { dataset: {} };
  const s = storage();
  assert.equal(applyTheme('dark', root, s), 'dark');
  assert.deepEqual([root.dataset.theme, s.map.get(THEME_KEY)], ['dark', 'dark']);
  assert.equal(applyTheme('light', root, s), 'light');
  assert.deepEqual([root.dataset.theme, s.map.get(THEME_KEY)], ['light', 'light']);
  assert.equal(applyTheme('system', root, s), 'system');
  assert.equal('theme' in root.dataset, false, 'no data-theme: the stylesheet follows prefers-color-scheme');
  assert.equal(s.map.has(THEME_KEY), false, 'nothing stored: boot.js applies no theme on the next load');
  // A choice the page does not know is the system's.
  root.dataset.theme = 'dark';
  s.map.set(THEME_KEY, 'dark');
  assert.equal(applyTheme('sepia', root, s), 'system');
  assert.deepEqual(['theme' in root.dataset, s.map.has(THEME_KEY)], [false, false]);
});

test('a brightness chosen where storage refuses still takes effect on the page, and nothing throws', () => {
  const root = { dataset: {} };
  assert.doesNotThrow(() => applyTheme('dark', root, storage({}, true)));
  assert.equal(root.dataset.theme, 'dark');
  assert.doesNotThrow(() => applyTheme('system', root, storage({}, true)));
  assert.equal('theme' in root.dataset, false);
});

test('the view module exports what the snapshot bundler knows: function and const exports only, one-line imports', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'js', 'view.js'), 'utf8');
  assert.ok(!/export\s+default|export\s*\{/.test(src), 'no default export, no export { }');
  for (const line of src.split('\n').filter((l) => /^import\b/.test(l))) assert.match(line, /^import \{ [^}]+ \} from '\.\/[\w/-]+\.js';$/, line);
  assert.equal(typeof view.ViewMenu, 'function');
});

test('the terminal links\' switch is off unless this browser keeps \'1\' (D89, D97): a link opens on the computer it is clicked on', () => {
  const { SAME_COMPUTER_KEY, sameComputerFrom, keepSameComputer } = view;
  assert.equal(SAME_COMPUTER_KEY, 'centaur.sameComputer');
  assert.equal(sameComputerFrom('1'), true);
  for (const stored of [undefined, null, '', '0', 'yes', 'true']) assert.equal(sameComputerFrom(stored), false, JSON.stringify(stored));
  // On keeps '1'; off forgets the key (nothing stored reads as off); storage that refuses still answers what was chosen.
  const s = storage({});
  assert.equal(keepSameComputer(true, s), true);
  assert.equal(s.map.get(SAME_COMPUTER_KEY), '1');
  assert.equal(keepSameComputer(false, s), false);
  assert.equal(s.map.has(SAME_COMPUTER_KEY), false);
  assert.equal(keepSameComputer(true, storage({}, true)), true);
});
