// The page's own rules, as pure functions over the rows and details the tower sends (wave B, L7): one name for a session
// (UI-7), what the page says beside the state with B0's words (since, the account, meta, compaction, the hooks' log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLang } from '../../web/js/i18n.js';

/** The page's modules, loaded under stubs of the browser globals they touch as they load. */
export async function page() {
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return { ...(await import('../../web/js/rack.js')), ...(await import('../../web/js/words.js')) };
}

test('one name for a session (UI-7): the row\'s label, the project second only where the label does not already say it', async () => {
  const { nameOf } = await page();
  // A named session: its name, then the repository it works in.
  assert.deepEqual(nameOf({ label: 'release-cleanup', project: 'mobile-app', name: 'release-cleanup', branch: 'release/2.4' }), { label: 'release-cleanup', project: 'mobile-app' });
  // A worktree session: "repo ⑂worktree" already names the repository.
  assert.deepEqual(nameOf({ label: 'shop-api ⑂settlement', project: 'shop-api', name: null, branch: 'feat/settlement-export' }), { label: 'shop-api ⑂settlement', project: null });
  // A plain checkout: the label is the repository's own folder.
  assert.deepEqual(nameOf({ label: 'docs-site', project: 'docs-site' }), { label: 'docs-site', project: null });
  // A row from before the label (an older snapshot) or the fleet jobs route: its name, else its branch, the project second.
  assert.deepEqual(nameOf({ project: 'infra', name: null, branch: 'ci-flake' }), { label: 'ci-flake', project: 'infra' });
  assert.deepEqual(nameOf({ project: 'infra', name: null, branch: null }), { label: 'infra', project: null });
  assert.deepEqual(nameOf({}), { label: '', project: null });
  setLang('ko');
});

test('the deck\'s head says a worktree once: not in the facts when the name already says it, and the git branch where the facts do not', async () => {
  const { deckHead, metaWords } = { ...(await page()), ...(await import('../../web/js/deck.js')) };
  const said = (pieces) => (pieces ?? []).map((p) => p[1]).join('');
  const meta = { effort: 'high', pr: null, worktree: { name: 'settlement', branch: 'feat/settlement-export' }, version: null };
  const inTree = { label: 'shop-api ⑂settlement', project: 'settlement', branch: 'feat/settlement-export', meta };
  const head = deckHead(inTree);
  assert.equal(said(head.facts), said(metaWords({ ...meta, worktree: null })), 'the label says ⑂settlement: the facts do not again');
  assert.deepEqual([head.branch, head.tree], ['feat/settlement-export', true], 'the branch the facts left out');
  // A named session in a worktree: its name does not say the worktree, so the facts do (and the branch beside it).
  const named = deckHead({ ...inTree, label: 'export-run', name: 'export-run' });
  assert.equal(said(named.facts), said(metaWords(meta)));
  assert.equal(named.branch, 'feat/settlement-export', 'metaWords leaves a branch that holds the worktree\'s name out; the head says it');
  // No worktree: the branch as before; no meta: no facts.
  assert.deepEqual(deckHead({ label: 'refund-api', project: 'shop-api', branch: 'main', meta: null }), { facts: null, branch: 'main', tree: false });
});

test('the decisions ledger folds a run of compactions into one entry (LS-7): how many, from when to when, the last one\'s tokens', async () => {
  const { foldCompactions } = { ...(await page()), ...(await import('../../web/js/flow.js')) };
  const c = (ts, tokens) => ({ kind: 'compact', ts, tokens });
  const p = (ts, text) => ({ kind: 'prompt', ts, text });
  const got = foldCompactions([p(1, 'a'), c(2, 100), c(3, 200), c(4, 300), p(5, 'b'), c(6, 400), p(7, 'c')]);
  assert.deepEqual(got.map((x) => [x.kind, x.ts, x.n ?? 1, x.to ?? null, x.tokens ?? null]), [
    ['prompt', 1, 1, null, null], ['compact', 2, 3, 4, 300], ['prompt', 5, 1, null, null], ['compact', 6, 1, null, 400], ['prompt', 7, 1, null, null],
  ]);
  assert.deepEqual(foldCompactions([]), []);
});
