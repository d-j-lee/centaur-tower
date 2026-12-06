// The page's link to the tower (web/js/api.js), CLIWEB-1: a stream that stays open but carries nothing — a tower stopped
// (SIGSTOP), a half-open tunnel — is a tower that does not answer. The page says so and asks again; presence that gets no
// answer counts as none. Fake fetches; the quiet span is the test's own, so nothing here waits 40 s.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.localStorage ??= { getItem: () => null, setItem: noop };
globalThis.document ??= { addEventListener: noop, activeElement: null };
const { subscribe, api, STREAM_QUIET_MS, PRESENCE_TIMEOUT_MS } = await import('../../web/js/api.js');

/** A response whose body yields `frames` (each after `gap` ms) and then nothing, ever — until the request is aborted. */
function stalled(frames = [], gap = 0) {
  return (url, init) => {
    let i = 0;
    const read = () => new Promise((resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init.signal?.aborted) return abort();
      init.signal?.addEventListener('abort', abort);
      if (i < frames.length) setTimeout(() => resolve({ value: new TextEncoder().encode(frames[i++]), done: false }), gap);
    });
    return Promise.resolve({ ok: true, status: 200, body: { getReader: () => ({ read }) } });
  };
}

test('a stream that stays open and carries nothing for the quiet span is a tower that does not answer: down, and asked again', async () => {
  const was = globalThis.fetch;
  globalThis.fetch = stalled();
  try {
    const links = [];
    let stop;
    await new Promise((resolve) => { stop = subscribe(noop, (l) => { links.push(l); if (l === 'down') resolve(); }, { quietMs: 60 }); });
    stop();
    assert.deepEqual(links, ['live', 'down']);
  } finally { globalThis.fetch = was; }
  assert.ok(STREAM_QUIET_MS >= 30_000 && STREAM_QUIET_MS <= 60_000, `more than two of the tower's 15 s ticks: ${STREAM_QUIET_MS}`);
});

test('every frame that comes resets the quiet span: a stream that keeps ticking stays live', async () => {
  const was = globalThis.fetch;
  // Five ticks, each 0.3 of the quiet span after the last: 1.5 spans in all, never one span without a frame.
  globalThis.fetch = stalled(Array.from({ length: 5 }, () => 'event: tick\ndata: {}\n\n'), 300);
  try {
    const links = [];
    const events = [];
    let stop;
    await new Promise((resolve) => { stop = subscribe((e) => events.push(e.type), (l) => { links.push(l); if (l === 'down') resolve(); }, { quietMs: 1000 }); });
    stop();
    assert.deepEqual(events, ['tick', 'tick', 'tick', 'tick', 'tick'], 'every tick came before the stream was given up');
    assert.deepEqual(links, ['live', 'down'], 'given up only after the ticks stopped');
  } finally { globalThis.fetch = was; }
});

test('presence that gets no answer within its time is a request the tower did not answer (status 0)', async () => {
  const was = globalThis.fetch;
  let asked = null;
  globalThis.fetch = (url, init) => { asked = init; return new Promise((resolve, reject) => { init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))); }); };
  try {
    await assert.rejects(api.presence(50), (e) => e.status === 0);
    assert.ok(asked?.signal, 'the request carries a signal that ends it');
  } finally { globalThis.fetch = was; }
  assert.equal(PRESENCE_TIMEOUT_MS, 10_000);
});

// ── what the page holds of a long session (SCALE-5, SCALE-6: the page halves of D68) ─────────────────────────

test('a lite read since a revision: rows that changed replace theirs by number, new ones are added, the rest are kept; the newest page only', async () => {
  const { mergeLite, LITE_PAGE } = await import('../../web/js/api.js');
  const row = (n, v = 'old') => ({ n, v });
  const was = { id: 's', rev: 'a.1.10', story: { index: [row(1), row(2), row(3)], folds: [], total: 3, more: false }, title: 'old' };
  const next = { id: 's', rev: 'a.1.12', story: { index: [row(3, 'new'), row(4, 'new')], since: 'a.1.10', folds: [{ from: 3, to: 4 }], total: 4, more: false }, title: 'new' };
  const got = mergeLite(was, next, 'a.1.10');
  assert.deepEqual(got.story.index.map((r) => [r.n, r.v]), [[1, 'old'], [2, 'old'], [3, 'new'], [4, 'new']]);
  assert.deepEqual([got.title, got.rev, got.story.total, got.story.folds], ['new', 'a.1.12', 4, [{ from: 3, to: 4 }]], 'everything else is the reply\'s');
  assert.equal(got.commandsEpoch ?? 0, was.commandsEpoch ?? 0, 'the Commands list goes on');
  // The newest page only: a row the window moved past is let go, as a whole read would not carry it.
  const full = { id: 's', rev: 'a.1.20', story: { index: Array.from({ length: LITE_PAGE }, (_, i) => row(i + 1)), total: LITE_PAGE } };
  const moved = mergeLite(full, { id: 's', rev: 'a.1.21', story: { index: [row(LITE_PAGE + 1, 'new')], since: 'a.1.20', total: LITE_PAGE + 1 } }, 'a.1.20');
  assert.equal(moved.story.index.length, LITE_PAGE);
  assert.deepEqual([moved.story.index[0].n, moved.story.index.at(-1).n], [2, LITE_PAGE + 1]);
});

test('a lite read the tower could not answer from the revision (no story.since): taken whole, and the Commands list starts again from its newest page', async () => {
  const { mergeLite } = await import('../../web/js/api.js');
  const was = { id: 's', rev: 'a.1.10', commandsEpoch: 2, story: { index: [{ n: 1 }, { n: 2 }] } };
  const whole = { id: 's', rev: 'b.1.3', story: { index: [{ n: 1, again: true }] } };
  const got = mergeLite(was, whole, 'a.1.10');
  assert.deepEqual(got.story.index, [{ n: 1, again: true }], 'replaced wholesale: line numbers may have started again');
  assert.equal(got.commandsEpoch, 3, 'the Commands list is told to start again');
  // Nothing asked from a revision (the first read, another session): whole, and nothing to start again.
  assert.equal(mergeLite(null, whole, undefined).commandsEpoch ?? 0, 0);
  assert.equal(mergeLite({ ...was, id: 'other' }, whole, undefined).commandsEpoch ?? 0, 0);
  // A reply that echoes another revision than the one asked is not merged.
  assert.deepEqual(mergeLite(was, { ...whole, story: { index: [{ n: 9 }], since: 'a.1.9' } }, 'a.1.10').story.index, [{ n: 9 }]);
});

test('the Commands tab\'s pages: the newest, older ones before it, and what came after it merged by id — an ended command replaces its running row', async () => {
  const { mergeCommands } = await import('../../web/js/api.js');
  const c = (id, line, ok = true) => ({ id, line, ok });
  const newest = { commands: [c('c3', 30), c('c4', 40, null)], total: 4, older: 2, newer: 0, through: 41 };
  let held = mergeCommands(null, newest, 'newest');
  assert.deepEqual([held.commands.map((x) => x.id), held.older, held.newer, held.through, held.total], [['c3', 'c4'], 2, 0, 41, 4]);
  held = mergeCommands(held, { commands: [c('c1', 10), c('c2', 20)], total: 4, older: 0, newer: 2, through: 41 }, 'before');
  assert.deepEqual([held.commands.map((x) => x.id), held.older, held.newer, held.through], [['c1', 'c2', 'c3', 'c4'], 0, 0, 41], 'an older page goes before; the newest end stays held');
  // After line 41: c4 ended (it leads the page), c5 and c6 are new.
  held = mergeCommands(held, { commands: [c('c4', 40, false), c('c5', 50), c('c6', 60)], total: 6, older: 4, newer: 0, through: 61 }, 'after');
  assert.deepEqual(held.commands.map((x) => [x.id, x.ok]), [['c1', true], ['c2', true], ['c3', true], ['c4', false], ['c5', true], ['c6', true]]);
  assert.deepEqual([held.total, held.newer, held.through], [6, 0, 61]);
  // An after-page that could not carry all that came (newer > 0) leaves the list without its newest end: start again.
  assert.equal(mergeCommands(held, { commands: [c('c7', 70)], total: 9, older: 6, newer: 2, through: 99 }, 'after'), null);
  // A tower that answers with the whole list (an array): that is the list, newest end held.
  assert.deepEqual(mergeCommands(null, [c('a', 1), c('b', 2)], 'newest'), { commands: [c('a', 1), c('b', 2)], total: 2, older: 0, newer: 0, through: null });
});
