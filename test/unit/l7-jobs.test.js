// The page's words for background work (web/js/jobs.js): a status's basis in the one word every surface says it with
// (words.js jobBasisWord), and the order the fleet view and the deck's Agents·jobs tab list a session's jobs in (UI-12).
import test from 'node:test';
import assert from 'node:assert/strict';
import { t, setLang } from '../../web/js/i18n.js';

/** The page's modules, loaded under stubs of the browser globals they touch as they load. */
async function page() {
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return { ...(await import('../../web/js/jobs.js')), ...(await import('../../web/js/words.js')) };
}
const inBoth = (fn) => { const out = {}; for (const lang of ['ko', 'en']) { setLang(lang); out[lang] = fn(); } setLang('ko'); return out; };

test('a job\'s basis on the page is jobBasisWord\'s word, and a notice (a task notice or the session\'s own TaskStop) is the transcript with its tooltip', async () => {
  const { basisOf, jobBasisWord } = await page();
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const b of ['notice', 'transcript', 'record', 'restart', 'journal', 'inferred', 'odd']) assert.equal(basisOf(b).word, jobBasisWord(b), `${lang} ${b}`);
    assert.equal(basisOf('notice').tip, t('basis.transcript.tip'), `${lang}: the tooltip names the task notice and TaskStop`);
    assert.equal(basisOf('record').tip, t('jb.basis.record.tip'));
  }
  setLang('ko');
  const said = inBoth(() => basisOf('notice').word);
  assert.deepEqual(said, { ko: '대화 기록', en: 'transcript' });
  assert.equal(basisOf(null), null);
  assert.equal(basisOf(''), null);
});
