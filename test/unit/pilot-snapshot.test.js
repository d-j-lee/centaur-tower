// The page's autopilot in a snapshot (web/js/pilot.js): a snapshot carries no directions, and whatever it is given the
// restart banner draws nothing there. A file of its own, for the page's modules read whether they are a snapshot as they
// load. The browser globals they bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.__CENTAUR_SNAPSHOT__ = { generatedAt: 1 };
globalThis.window.addEventListener ??= noop;
globalThis.window.innerWidth ??= 1440;
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { RestartBanner, restartWords } = await import('../../web/js/pilot.js');
const { isSnapshot } = await import('../../web/js/api.js');
const { setLang } = await import('../../web/js/i18n.js');

test('a snapshot draws no restart banner, even given an account whose direction from disk is not confirmed', () => {
  setLang('ko');
  assert.equal(isSnapshot, true);
  const disk = { text: 'x', rev: 1, confirmed: false, fromDisk: true };
  const partitions = [{ id: 'p1', name: null, kind: 'work', root: '/home/u/.claude', all: disk, projects: [], restart: { all: { rev: 1 }, projects: 0, matches: true, chain: false, changed: [] } }];
  assert.equal(restartWords(partitions).length, 2, 'there would be words to say');
  assert.equal(RestartBanner({ partitions, onReview: noop, onClose: noop }), null);
});
