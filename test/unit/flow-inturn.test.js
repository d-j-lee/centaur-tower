// The in-turn section of a turn in the deck's flow tab (web/js/flow.js InThisTurn), drawn without a browser: htm is
// stubbed to keep what each template was given, so the words the section shows can be read back.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const keep = (strings, ...values) => ({ strings: [...strings], values });
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => keep },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { InThisTurn } = await import('../../web/js/flow.js');
const { setLang, t } = await import('../../web/js/i18n.js');

/** Every piece of text a kept template tree holds, in order. */
const textOf = (node) => {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (Array.isArray(node.strings)) return node.strings.map((s, i) => s + (i < node.values.length ? textOf(node.values[i]) : '')).join('');
  return '';
};

test('the in-turn section passes the session\'s headlessness to its decisions row: one given back reads as denied in a headless session (D84)', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const decisions = [{ kind: 'approval', outcome: 'withdrawn' }];
    const headless = textOf(InThisTurn({ row: null, decisions, headless: true }));
    assert.ok(headless.includes(t('flow.ap.withdrawn.headless')), `${lang}: ${headless}`);
    assert.ok(!headless.includes(t('flow.ap.withdrawn')), `${lang}: never "back to the terminal" — ${headless}`);
    const seated = textOf(InThisTurn({ row: null, decisions }));
    assert.ok(seated.includes(t('flow.ap.withdrawn')), `${lang}: ${seated}`);
    assert.ok(!seated.includes(t('flow.ap.withdrawn.headless')), `${lang}: ${seated}`);
  }
});
