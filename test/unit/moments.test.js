// The human's moments on the page that add no height to the first screen (D80), without a browser: what the briefing's
// subtitle says when the human comes back (the fleet's since, in sinceWords' words, by groups the line can drop from the
// right). The browser globals the modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { groupsOf, sinceWords } = await import('../../web/js/words.js');
const { briefSub } = await import('../../web/js/briefing.js');
const { setLang } = await import('../../web/js/i18n.js');

const text = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
/** A fleet's since (src/core/flow.js fleetSince): every count at none but those given. */
const fleet = (over = {}) => ({
  sessions: 0, turns: { human: 0, auto: { ci_review: 0, monitor: 0, restart: 0, task_done: 0, peer: 0, schedule: 0, other: 0 } }, compactions: 0,
  runsEnded: { completed: 0, failed: 0, killed: 0, lost: 0 }, filesChanged: 0, outbound: { push: 0, pr: 0 }, rateLimited: 0, ...over,
});
const busy = () => fleet({ sessions: 3, runsEnded: { completed: 2, failed: 1, killed: 0, lost: 0 }, outbound: { push: 2, pr: 1 }, filesChanged: 17,
  turns: { human: 0, auto: { ci_review: 1, monitor: 0, restart: 0, task_done: 2, peer: 0, schedule: 0, other: 0 } }, compactions: 1 });

test('groupsOf: words.js\'s words are parted at their separators only, whole groups that join back into the same words', () => {
  setLang('ko');
  const words = sinceWords(busy());
  const groups = groupsOf(words);
  assert.deepEqual(groups.map(text), ['세션 3개에서', '끝난 워크플로 3 (실패 1)', '푸시 2', 'PR 1', '바뀐 파일 17', '자동 턴 3 (✓1 ⚙2)', '압축 1']);
  assert.ok(groups.every((g) => !g.some((p) => p[0] === 'dim' && p[1] === ' · ')), 'no group holds a separator');
  assert.equal(text(groups.flatMap((g, i) => (i ? [['dim', ' · '], ...g] : g))), text(words), 'joined again, they are the same words');
  assert.deepEqual(groupsOf(null), []);
  assert.deepEqual(groupsOf([]), []);
});

test('briefSub: the fleet\'s since, in sinceWords\' groups, replaces the fixed subtitle when anything happened; none says the subtitle', () => {
  setLang('ko');
  assert.deepEqual(briefSub({ fleetSince: busy() }, false), { since: groupsOf(sinceWords(busy())) });
  assert.deepEqual(briefSub({ fleetSince: busy() }, true), { since: groupsOf(sinceWords(busy())) }, 'calm or not: what happened is what the human came back for');
  assert.deepEqual(briefSub({ fleetSince: fleet() }, false), { key: 'brief.sub' }, 'nothing happened: no words that say nothing did');
  assert.deepEqual(briefSub({ fleetSince: fleet() }, true), { key: 'brief.sub.calm' });
  assert.deepEqual(briefSub({}, false), { key: 'brief.sub' }, 'an overview without the fleet\'s since (an older tower) says the subtitle');
  assert.deepEqual(briefSub({ fleetSince: fleet({ filesChanged: 4, sessions: 1 }) }, false).since.map(text), ['세션 1개에서', '바뀐 파일 4']);
});
