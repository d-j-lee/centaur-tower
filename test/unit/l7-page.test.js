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

test('the empty rack\'s demo command takes the port after the page\'s: beside the default tower 7374, beside a tower on 7374 not its own port', async () => {
  const { demoCommand } = await page();
  // A tower serves the page: the demo, typed as shown, starts beside it on the next port (the one before, at the last).
  assert.equal(demoCommand('7373'), 'node bin/centaur.js demo --port 7374');
  assert.equal(demoCommand('7374'), 'node bin/centaur.js demo --port 7375');
  assert.equal(demoCommand('8080'), 'node bin/centaur.js demo --port 8081');
  assert.equal(demoCommand('65535'), 'node bin/centaur.js demo --port 65534');
  // An address that names no port (the scheme's own, or a snapshot opened as a file) is read as the tower's default.
  assert.equal(demoCommand(''), 'node bin/centaur.js demo --port 7374');
  assert.equal(demoCommand(undefined), 'node bin/centaur.js demo --port 7374');
});

test('the deck\'s head says a worktree once: not in the facts when the name already says it, and the git branch where the facts do not', async () => {
  const { deckHead, metaWords, branchWords } = { ...(await page()), ...(await import('../../web/js/deck.js')) };
  const said = (pieces) => (pieces ?? []).map((p) => p[1]).join('');
  const meta = { effort: 'high', pr: null, worktree: { name: 'settlement', branch: 'feat/settlement-export' }, version: null };
  const inTree = { label: 'shop-api ⑂settlement', project: 'settlement', branch: 'feat/settlement-export', meta };
  const head = deckHead(inTree);
  assert.equal(said(head.facts), said(metaWords({ ...meta, worktree: null })), 'the label says ⑂settlement: the facts do not again');
  assert.deepEqual([head.branch, head.tree], ['feat/settlement-export', true], 'the branch the facts left out, right after the name\'s ⑂settlement as metaWords sets it');
  // A named session in a worktree: its name does not say the worktree, so the facts do (and the branch beside it).
  const named = deckHead({ ...inTree, label: 'export-run', name: 'export-run' });
  assert.equal(said(named.facts), said(metaWords(meta)));
  assert.equal(named.branch, branchWords('feat/settlement-export'), 'metaWords leaves a branch that holds the worktree\'s name out; the head says it, as a branch');
  // No worktree: the branch with the mark every surface names a branch with (⎇, the cockpit's sessions window's), never
  // ⑂, which names a worktree; no meta: no facts.
  assert.equal(branchWords('main'), '⎇ main');
  assert.equal(branchWords(''), null);
  assert.deepEqual(deckHead({ label: 'refund-api', project: 'shop-api', branch: 'main', meta: null }), { facts: null, branch: '⎇ main', tree: false });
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

test('the review keys (UI-9): 0 opens the session the cockpit\'s 0 focuses (fleetOf\'s top), u the next report not yet seen, in the board\'s order and round', async () => {
  const { urgentOf, nextUnseen } = await page();
  const { tmpDir, T0 } = await import('../helpers.js');
  const path = await import('node:path');
  const { State } = await import('../../src/store/state.js');
  const { Desk } = await import('../../src/store/desk.js');
  const { Index } = await import('../../src/store/index.js');
  const { writeDemo } = await import('../../src/demo/scenarios.js');
  const { fleetOf } = await import('../../src/core/fleet.js');
  const { glanceEntries } = await import('../../src/core/glance.js');
  const root = path.join(tmpDir('centaur-demo-'), 'claude');
  const state = new State(tmpDir('centaur-home-'), () => T0);
  const desk = new Desk({ state, clock: () => T0 });
  writeDemo(root, desk, state, T0);
  const index = new Index({ roots: [root], state, desk, now: () => T0, isAlive: () => true, procStartOf: () => null });
  await index.scan();
  const { sessions, approvals } = index.overview();
  assert.equal(urgentOf(sessions), fleetOf(glanceEntries(sessions, approvals), null).top, 'the page\'s 0 and the cockpit\'s 0 go to the same session');
  // Without anyone waiting: a report not yet seen comes first, as in the cockpit.
  const calm = sessions.filter((s) => s.status.state !== 'needs_you');
  assert.equal(urgentOf(calm), fleetOf(glanceEntries(calm, []), null).top);
  assert.equal(urgentOf([]), null);
  // u: the unseen reports in the board's order, the one after the open session, round to the first.
  const rows = [
    { id: 'a', status: { state: 'your_turn' }, unread: true }, { id: 'b', status: { state: 'working' }, unread: false },
    { id: 'c', status: { state: 'your_turn' }, unread: false }, { id: 'd', status: { state: 'your_turn' }, unread: true },
  ];
  assert.equal(nextUnseen(rows, null), 'a');
  assert.equal(nextUnseen(rows, 'a'), 'd');
  assert.equal(nextUnseen(rows, 'd'), 'a', 'round to the first');
  assert.equal(nextUnseen(rows, 'b'), 'd', 'from a session that is not one of them: the next one after it on the board');
  assert.equal(nextUnseen(rows.filter((r) => !r.unread), 'a'), null);
});
