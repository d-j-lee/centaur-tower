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
