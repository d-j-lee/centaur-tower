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

test('a write of the pool that gets no answer within its time is one the tower did not answer (status 0), whichever it is', async () => {
  const was = globalThis.fetch;
  const timeout = AbortSignal.timeout;
  const asked = [];
  const limits = [];          // the page's own, each made a moment here
  AbortSignal.timeout = (ms) => { limits.push(ms); return timeout.call(AbortSignal, 50); };
  globalThis.fetch = (url, init) => {
    asked.push(`${init.method} ${url}`);
    return new Promise((resolve, reject) => { init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))); });
  };
  const unanswered = async (write) => {
    let timer;
    const silent = new Promise((resolve) => { timer = setTimeout(() => resolve('still waiting'), 2000); });
    try { return await Promise.race([write.then(() => 'answered', (e) => e.status), silent]); } finally { clearTimeout(timer); }
  };
  try {
    assert.equal(await unanswered(api.poolAdd('words', { snippet: true })), 0);
    assert.equal(await unanswered(api.poolEdit('p1', { text: 'words', rev: 1 })), 0);
    assert.equal(await unanswered(api.poolDrop('p1', 1)), 0);
    assert.equal(await unanswered(api.poolAssign('p1', 's1', 'now', 1)), 0);
  } finally { globalThis.fetch = was; AbortSignal.timeout = timeout; }
  assert.deepEqual(limits, [30_000, 30_000, 30_000, 30_000]);
  assert.deepEqual(asked, ['POST api/pool', 'PATCH api/pool/p1', 'DELETE api/pool/p1?rev=1', 'POST api/pool/p1/assign']);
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

test('an after-page that ended a command the tab does not hold (it lies in an older page not read) does not add it at the newest end', async () => {
  const { mergeCommands } = await import('../../web/js/api.js');
  const c = (id, line, ok = true) => ({ id, line, ok });
  // The newest page holds c3 and c4 (lines 30, 40); c1 (line 10, a background command) is in the older page, unread.
  let held = mergeCommands(null, { commands: [c('c3', 30), c('c4', 40, null)], total: 4, older: 2, newer: 0, through: 41 }, 'newest');
  // After line 41: c1 and c4 ended (they lead the page), c5 is new.
  held = mergeCommands(held, { commands: [c('c1', 10, false), c('c4', 40, false), c('c5', 50)], total: 5, older: 4, newer: 0, through: 51 }, 'after');
  assert.deepEqual(held.commands.map((x) => [x.id, x.ok]), [['c3', true], ['c4', false], ['c5', true]], 'c1 comes with its own page, in its place');
  assert.deepEqual([held.older, held.total, held.through], [2, 5, 51]);
  // Read later, the older page puts c1 where it stands, as it is now.
  held = mergeCommands(held, { commands: [c('c1', 10, false), c('c2', 20)], total: 5, older: 0, newer: 3, through: 51 }, 'before');
  assert.deepEqual(held.commands.map((x) => [x.id, x.ok]), [['c1', false], ['c2', true], ['c3', true], ['c4', false], ['c5', true]]);
});

// ── the Commands tab's reader: one ask at a time, none lost when the session changes while a page is on its way ──

/** A fake `read` whose answers the test hands out one by one: `asked` lists the pages asked for, `answer(page)` the next. */
function pages() {
  const waiting = [];
  const asked = [];
  return {
    asked,
    read: (page) => { asked.push(page); return new Promise((resolve, reject) => waiting.push({ resolve, reject })); },
    answer: async (page) => { waiting.shift().resolve(page); for (let i = 0; i < 5; i += 1) await null; },
    fail: async (e) => { waiting.shift().reject(e); for (let i = 0; i < 5; i += 1) await null; },
    pending: () => waiting.length,
  };
}
const cmd = (id, line, ok = true) => ({ id, line, ok });

test('an after-page that comes back after the session changed again is merged, and what came after it is asked straight away', async () => {
  const { commandsReader } = await import('../../web/js/api.js');
  const p = pages();
  let held = null;
  let rev = 1;
  const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => rev, fail: (e) => { throw e; } });
  reader.ask();
  assert.deepEqual(p.asked, [{ limit: 200 }], 'the newest page first');
  await p.answer({ commands: [cmd('c3', 30), cmd('c4', 40, null)], total: 4, older: 2, newer: 0, through: 41 });
  assert.equal(p.pending(), 0, 'nothing changed while it was asked: nothing more');
  rev = 2; reader.ask();
  assert.deepEqual(p.asked.at(-1), { after: 41, limit: 200 });
  rev = 3; reader.ask();                                     // the session changed again while that page was on its way
  assert.equal(p.pending(), 1, 'one ask at a time');
  await p.answer({ commands: [cmd('c4', 40, false), cmd('c5', 50)], total: 5, older: 2, newer: 0, through: 51 });
  assert.deepEqual(held.commands.map((c) => [c.id, c.ok]), [['c3', true], ['c4', false], ['c5', true]], 'the page that came is merged, not thrown away');
  assert.deepEqual(p.asked.at(-1), { after: 51, limit: 200 }, 'and what came after it is asked at once');
  await p.answer({ commands: [cmd('c6', 60)], total: 6, older: 2, newer: 0, through: 61 });
  assert.deepEqual(held.commands.map((c) => c.id), ['c3', 'c4', 'c5', 'c6']);
  assert.equal(p.pending(), 0);
  assert.equal(p.asked.length, 3, "the newest, after 41, after 51");
});

test('a change while the newest page is on its way is not lost: once it lands, what came after its last line is asked', async () => {
  const { commandsReader } = await import('../../web/js/api.js');
  const p = pages();
  let held = null;
  let rev = 1;
  const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => rev, fail: (e) => { throw e; } });
  reader.ask();
  rev = 2; reader.ask();
  await p.answer({ commands: [cmd('c1', 10)], total: 1, older: 0, newer: 0, through: 11 });
  assert.deepEqual(p.asked, [{ limit: 200 }, { after: 11, limit: 200 }]);
  await p.answer({ commands: [cmd('c2', 20)], total: 2, older: 0, newer: 0, through: 21 });
  assert.deepEqual(held.commands.map((c) => c.id), ['c1', 'c2']);
});

test('the reader merges onto what the tab holds when the page lands: an older page read meanwhile is kept', async () => {
  const { commandsReader, mergeCommands } = await import('../../web/js/api.js');
  const p = pages();
  let held = null;
  let rev = 1;
  const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => rev, fail: (e) => { throw e; } });
  reader.ask();
  await p.answer({ commands: [cmd('c3', 30)], total: 3, older: 2, newer: 0, through: 31 });
  rev = 2; reader.ask();
  held = mergeCommands(held, { commands: [cmd('c1', 10), cmd('c2', 20)], total: 3, older: 0, newer: 1, through: 31 }, 'before');   // the human read the older page
  await p.answer({ commands: [cmd('c4', 40)], total: 4, older: 3, newer: 0, through: 41 });
  assert.deepEqual(held.commands.map((c) => c.id), ['c1', 'c2', 'c3', 'c4']);
  assert.equal(held.older, 0);
});

test('an after-page that could not carry all that came starts the list again from its newest page; a reader stopped merges nothing', async () => {
  const { commandsReader } = await import('../../web/js/api.js');
  const p = pages();
  let held = null;
  let rev = 1;
  const failed = [];
  const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => rev, fail: (e) => failed.push(e.message) });
  reader.ask();
  await p.answer({ commands: [cmd('c1', 10)], total: 1, older: 0, newer: 0, through: 11 });
  rev = 2; reader.ask();
  await p.answer({ commands: [cmd('c2', 20)], total: 500, older: 1, newer: 299, through: 999 });
  assert.deepEqual(p.asked.at(-1), { limit: 200 }, 'the newest page again');
  await p.answer({ commands: [cmd('c500', 5000)], total: 500, older: 300, newer: 0, through: 5001 });
  assert.deepEqual(held.commands.map((c) => c.id), ['c500']);
  // A refusal is said; the next change asks again.
  rev = 3; reader.ask();
  await p.fail(new Error('refused'));
  assert.deepEqual(failed, ['refused']);
  rev = 4; reader.ask();
  assert.deepEqual(p.asked.at(-1), { after: 5001, limit: 200 });
  // The tab closed, or the list started again (another epoch): what was on its way is not merged.
  reader.stop();
  await p.answer({ commands: [cmd('late', 6000)], total: 501, older: 300, newer: 0, through: 6001 });
  assert.deepEqual(held.commands.map((c) => c.id), ['c500']);
});

test('an older page is read through the same reader, one request at a time: a command of that page that ends meanwhile is shown ended, whichever lands first', async () => {
  const { commandsReader } = await import('../../web/js/api.js');
  // The race a second request made: the newest page held (through 41), the older page (c1 running) asked, c1 ends at
  // line 45, the after-page carrying that end lands before the older page and drops c1 as not held; the older page then
  // puts c1 back running and the next after-page asks after 45, so the end never comes again.
  for (const order of ['older first', 'after first']) {
    const p = pages();
    let held = null;
    let rev = 1;
    const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => rev, fail: (e) => { throw e; } });
    reader.ask();
    await p.answer({ commands: [cmd('c3', 30), cmd('c4', 40)], total: 4, older: 2, newer: 0, through: 41 });
    if (order === 'older first') {
      const done = reader.older();
      rev = 2; reader.ask();                                   // c1 ended at line 45 while the older page was on its way
      assert.equal(p.pending(), 1, `${order}: one request at a time`);
      assert.deepEqual(p.asked.at(-1), { before: 30, limit: 200 });
      await p.answer({ commands: [cmd('c1', 10, null), cmd('c2', 20)], total: 4, older: 0, newer: 2, through: 41 });
      assert.deepEqual(p.asked.at(-1), { after: 41, limit: 200 }, `${order}: what came after is asked once the older page landed`);
      await p.answer({ commands: [cmd('c1', 10, false)], total: 4, older: 0, newer: 0, through: 45 });
      await done;
    } else {
      rev = 2; reader.ask();                                   // c1 ended at line 45; that after-page is on its way
      const done = reader.older();
      assert.equal(p.pending(), 1, `${order}: one request at a time`);
      await p.answer({ commands: [cmd('c1', 10, false)], total: 4, older: 2, newer: 0, through: 45 });
      assert.deepEqual(p.asked.at(-1), { before: 30, limit: 200 }, `${order}: the older page is asked once the after-page landed`);
      await p.answer({ commands: [cmd('c1', 10, false), cmd('c2', 20)], total: 4, older: 0, newer: 1, through: 45 });
      await done;
    }
    assert.deepEqual(held.commands.map((c) => [c.id, c.ok]), [['c1', false], ['c2', true], ['c3', true], ['c4', true]], `${order}: c1 ended, in its place`);
    assert.deepEqual([held.older, held.through, p.pending()], [0, 45, 0], order);
  }
});

test('an older page asked of a list with nothing older, or of a reader that stopped, reads nothing and settles; a refused one is said', async () => {
  const { commandsReader } = await import('../../web/js/api.js');
  const p = pages();
  let held = null;
  const failed = [];
  const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => 1, fail: (e) => failed.push(e.message) });
  reader.ask();
  await p.answer({ commands: [cmd('c1', 10)], total: 1, older: 0, newer: 0, through: 11 });
  await reader.older();                                       // nothing older
  assert.equal(p.asked.length, 1);
  held = { ...held, older: 3 };
  const asked = reader.older();
  await p.fail(new Error('refused'));
  await asked;
  assert.deepEqual(failed, ['refused'], 'a refused older page is said');
  const late = reader.older();
  reader.stop();
  await p.answer({ commands: [cmd('c0', 5)], total: 4, older: 0, newer: 1, through: 11 });
  await late;
  assert.deepEqual(held.commands.map((c) => c.id), ['c1'], 'what a stopped reader asked is not merged');
  await reader.older();
  assert.equal(p.pending(), 0, 'a stopped reader asks nothing more');
});

test('a refused older page does not drop a change of the session that came while it, or the after-page before it, was on its way: what came after is still asked', async () => {
  const { commandsReader } = await import('../../web/js/api.js');
  // The tab holds the newest page through line 41 with c4 running; c4 ends at line 45 (rev 2). The older page is refused.
  for (const when of ['during the older page', 'during the after-page before it']) {
    const p = pages();
    let held = null;
    let rev = 1;
    const failed = [];
    const reader = commandsReader({ read: p.read, get: () => held, put: (h) => { held = h; }, rev: () => rev, fail: (e) => failed.push(e.message) });
    reader.ask();
    await p.answer({ commands: [cmd('c3', 30), cmd('c4', 40, null)], total: 4, older: 2, newer: 0, through: 41 });
    let done;
    if (when === 'during the older page') {
      done = reader.older();
      rev = 2; reader.ask();                                   // c4 ended while the older page was on its way
    } else {
      rev = 2; reader.ask();                                   // c3's line changed nothing yet: an after-page is on its way
      done = reader.older();
      rev = 3; reader.ask();                                   // c4 ended while that after-page was on its way
      await p.answer({ commands: [], total: 4, older: 2, newer: 0, through: 41 });
    }
    assert.deepEqual(p.asked.at(-1), { before: 30, limit: 200 }, when);
    await p.fail(new Error('refused'));
    await done;
    assert.deepEqual(failed, ['refused'], `${when}: the refusal is said`);
    assert.deepEqual(p.asked.at(-1), { after: 41, limit: 200 }, `${when}: what came after is still asked`);
    await p.answer({ commands: [cmd('c4', 40, false)], total: 4, older: 2, newer: 0, through: 45 });
    assert.deepEqual(held.commands.map((c) => [c.id, c.ok]), [['c3', true], ['c4', false]], `${when}: c4 shown ended`);
    assert.deepEqual([held.through, p.pending()], [45, 0], when);
    // Asked again, the older page comes, before what is held.
    const again = reader.older();
    assert.deepEqual(p.asked.at(-1), { before: 30, limit: 200 }, when);
    await p.answer({ commands: [cmd('c1', 10), cmd('c2', 20)], total: 4, older: 0, newer: 2, through: 45 });
    await again;
    assert.deepEqual(held.commands.map((c) => [c.id, c.ok]), [['c1', true], ['c2', true], ['c3', true], ['c4', false]], when);
    assert.deepEqual([held.older, held.through, p.pending()], [0, 45, 0], when);
  }
});
