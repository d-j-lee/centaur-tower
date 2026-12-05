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

test('a session\'s jobs in the fleet view: running, failed, unknown, lost and stopped first, newest first in each; the finished folded by what they are (UI-12)', async () => {
  const { fleetOrder, doneWords } = await page();
  const shell = (taskId, status, exit, endTs, desc = 'e2e 실행') => ({ taskId, desc, cmd: 'npm run e2e', status, exit, startTs: endTs - 60_000, endTs });
  const s = {
    runs: [{ runId: 'r1', taskId: 't1', label: 'export-review', status: 'completed', endTs: 50 }, { runId: 'r2', taskId: 't2', label: 'nightly-audit', status: 'lost', endTs: 40 },
      { runId: 'r3', taskId: 't3', label: 'load-review', status: 'killed', endTs: 30 }],
    shells: [...Array.from({ length: 8 }, (_, i) => shell(`s${i}`, 'completed', 0, 100 + i)), shell('s9', 'failed', 144, 20, '부하 테스트'),
      { taskId: 's10', desc: '', cmd: 'npm run dev', status: 'running', startTs: 10 }, { taskId: 's11', desc: 'watch', cmd: 'x', status: 'unknown', startTs: 5 }],
    monitors: [{ taskId: 'm1', desc: 'CI', status: 'completed', events: 3, endTs: 60 }],
  };
  const { first, done, groups } = fleetOrder(s);
  assert.deepEqual(first.map(({ kind, job }) => `${kind}:${job.taskId}`), ['shell:s10', 'shell:s9', 'shell:s11', 'run:t2', 'run:t3'],
    'running, then failed, unknown, lost, stopped');
  assert.equal(done.length, 10, 'eight finished shells, a finished run, a finished monitor');
  assert.deepEqual(done.slice(0, 3).map(({ job }) => job.taskId), ['s7', 's6', 's5'], 'the finished ones newest first');
  assert.deepEqual(groups.map((g) => [g.kind, g.what, g.n, g.exit]), [['shell', 'e2e 실행', 8, 0], ['monitor', null, 1, null], ['run', 'export-review', 1, null]]);
  for (const [lang, want] of [['ko', '끝남 10: e2e 실행 ×8 (모두 0) · 모니터 1 · export-review'], ['en', 'finished 10: e2e 실행 ×8 (all exit 0) · monitors 1 · export-review']]) {
    setLang(lang);
    assert.equal(doneWords(done.length, groups).map(([, text]) => text).join(''), want, lang);
  }
  setLang('ko');
  // A shell group whose exits differ says no exit; one without a description is named by its command.
  const mixed = fleetOrder({ shells: [shell('a', 'completed', 0, 2), shell('b', 'completed', 1, 3), { taskId: 'c', desc: '', cmd: 'make', status: 'completed', exit: 0, endTs: 1 }] });
  assert.deepEqual(mixed.groups.map((g) => [g.what, g.n, g.exit]), [['e2e 실행', 2, null], ['make', 1, 0]]);
  assert.deepEqual(fleetOrder({}), { first: [], done: [], groups: [] });
});

test('the deck\'s Agents·jobs tab lists shells and monitors in the fleet view\'s order: what wants a look first, then the newest (UI-12)', async () => {
  const { inOrder } = await page();
  const jobs = [{ taskId: 'a', status: 'completed', endTs: 9 }, { taskId: 'b', status: 'failed', endTs: 1 }, { taskId: 'c', status: 'running', startTs: 2 },
    { taskId: 'd', status: 'completed', endTs: 10 }, { taskId: 'e', status: 'unknown', startTs: 3 }];
  assert.deepEqual(inOrder(jobs).map((j) => j.taskId), ['c', 'b', 'e', 'd', 'a']);
  assert.deepEqual(inOrder(null), []);
});
