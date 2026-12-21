// The page's autopilot, without a browser (web/js/pilot.js): when the chip's status changed, what a row of the popover
// says of an account and which buttons it holds, what the account sheet sends and how long "personal" waits (D19), and
// the words a row gives the level's reason and the account's journal — a broken chain among them, which the banner alone
// can miss (an alarm raised as the tower starts is sent before any page is there to hear it). And the timeline's
// decisions view (web/js/timeline.js): which journal lines it lists and what one line says (D113). The browser globals
// the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.window.innerWidth ??= 1440;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { chipChanged, SETTLE_MS, partRow, sheetPlan, whyKey, journalKey, refilled } = await import('../../web/js/pilot.js');
const { decisionRows, decisionLine } = await import('../../web/js/timeline.js');

test('chipChanged: a level, who set it, why or when, in any account, is a change; the same status read again is not; the first status is not', () => {
  const s = { enabled: true, levels: [0], parts: [{ id: 'a', level: 0, by: 'tower', why: 'restart', at: 1 }] };
  assert.equal(chipChanged(null, s), false);
  assert.equal(chipChanged(s, structuredClone(s)), false);
  assert.equal(chipChanged(s, { ...s, parts: [{ ...s.parts[0], by: 'human', why: 'off', at: 2 }] }), true);
  assert.equal(chipChanged(s, { enabled: false, levels: [], parts: [] }), true);
  assert.equal(SETTLE_MS, 800);
});

test('chipChanged: the time the status was read is no change, nor is what a row says beside the gauge; another account, one more or one fewer is', () => {
  const a = { id: 'a', level: 0, by: 'tower', why: 'restart', at: 1, head8: 'aaaaaaaa', rev: 1 };
  const s = { enabled: true, at: 10, levels: [0], parts: [a] };
  assert.equal(chipChanged(s, { ...s, at: 20, parts: [{ ...a, head8: 'bbbbbbbb', rev: 2 }] }), false, 'read again later, a line written and a revision later: the chip says the same');
  assert.equal(chipChanged(s, { ...s, parts: [{ ...a, id: 'b' }] }), true);
  assert.equal(chipChanged(s, { ...s, parts: [a, { ...a, id: 'b' }] }), true);
  assert.equal(chipChanged({ ...s, parts: [a, { ...a, id: 'b' }] }, s), true);
  assert.equal(chipChanged(s, { ...s, parts: [{ ...a, level: 1 }] }), true);
});

test('partRow: an account in the popover — its kind\'s word, a note while undeclared or only shown from disk, and 확인… only beside a declaration read from disk', () => {
  assert.deepEqual(partRow({ kind: 'work', declared: null, confirmed: false, fromDisk: false }), { kind: 'ap.part.work', note: 'ap.part.undeclared', actions: ['declare'] });
  assert.deepEqual(partRow({ kind: 'work', declared: 'personal', confirmed: false, fromDisk: true }), { kind: 'ap.part.work', note: 'ap.part.fromDisk', actions: ['declare', 'confirm'] });
  assert.deepEqual(partRow({ kind: 'work', declared: null, confirmed: false, fromDisk: true }), { kind: 'ap.part.work', note: 'ap.part.undeclared', actions: ['declare'] }, 'a name from disk alone is nothing to confirm');
  assert.deepEqual(partRow({ kind: 'personal', declared: 'personal', confirmed: true, fromDisk: false }), { kind: 'ap.part.personal', note: null, actions: ['declare'] });
});

test('sheetPlan: a declaration from disk is confirmed as it is or saved as a new one once changed; personal waits SETTLE_MS either way; the sheet marks what differs from the last confirmed record (D19)', () => {
  const disk = { id: 'a', name: '개인', declared: 'personal', fromDisk: true, confirmed: false, diskCheck: { kind: 'changed', name: 'same' } };
  assert.deepEqual(sheetPlan(disk, { name: ' 개인 ', kind: 'personal' }, { confirming: true }), { send: 'confirm', settle: true, marks: { name: null, kind: 'changed' } });
  assert.deepEqual(sheetPlan(disk, { name: '개인', kind: 'work' }, { confirming: true }), { send: 'declare', settle: false, marks: { name: null, kind: 'changed' } });
  assert.deepEqual(sheetPlan({ ...disk, diskCheck: { kind: 'unrecorded', name: 'unrecorded' } }, { name: '개인', kind: 'personal' }, { confirming: true }).marks, { name: 'unrecorded', kind: 'unrecorded' });
  assert.deepEqual(sheetPlan({ id: 'b', name: null, declared: null, fromDisk: false, confirmed: false, diskCheck: null }, { name: '', kind: 'personal' }), { send: 'declare', settle: true, marks: { name: null, kind: null } });
  assert.deepEqual(sheetPlan({ id: 'b', name: null, declared: null, fromDisk: false, confirmed: false, diskCheck: null }, { name: '', kind: 'work' }).settle, false);
});

test('sheetPlan: a name changed in the sheet is a new declaration; a name left empty is the same as none on disk', () => {
  const disk = { id: 'a', name: '개인', declared: 'personal', fromDisk: true, confirmed: false, diskCheck: { kind: 'same', name: 'same' } };
  assert.equal(sheetPlan(disk, { name: '집', kind: 'personal' }, { confirming: true }).send, 'declare');
  assert.equal(sheetPlan({ ...disk, name: null }, { name: '   ', kind: 'personal' }, { confirming: true }).send, 'confirm');
  assert.deepEqual(sheetPlan(disk, { name: '개인', kind: 'personal' }).send, 'declare', 'not confirming, the same words are a declaration');
  assert.deepEqual(sheetPlan(disk, { name: '개인', kind: 'personal' }).marks, { name: null, kind: null }, 'marks only while confirming');
});

test('whyKey: why an account is at its level, by an explicit map — a restart, a broken chain (its line), a journal that could not be read, a person\'s off or setting — and nothing for a reason it does not know', () => {
  const at = Date.parse('2026-12-21T09:05:00Z');
  assert.equal(whyKey({ why: 'restart', by: 'tower', at }).key, 'ap.down.restart');
  assert.deepEqual(whyKey({ why: 'chain', by: 'tower', at, brokenAt: 2, brokenWhy: 'hash' }), { key: 'ap.down.chain', vars: { line: 2 } });
  assert.equal(whyKey({ why: 'chain', by: 'tower', at, brokenAt: 0, brokenWhy: 'unreadable' }).key, 'ap.down.unreadable');
  assert.equal(whyKey({ why: 'off', by: 'human', at }).key, 'ap.by.off');
  assert.equal(whyKey({ why: 'set', by: 'human', at }).key, 'ap.by.set');
  assert.equal(typeof whyKey({ why: 'off', by: 'human', at }).vars.at, 'string');
  assert.equal(whyKey({ why: 'toString', by: 'tower', at }), null, 'a reason is looked up as the map\'s own key');
  assert.equal(whyKey({ why: 'later', by: 'tower', at }), null);
});

test('journalKey: an account\'s journal in its row — the line its chain broke at, or that it could not be read, whatever the level\'s reason says now; else its head\'s first 8 digits, or none yet', () => {
  assert.deepEqual(journalKey({ head8: 'a3f9c2e1', brokenAt: 2, brokenWhy: 'hash', why: 'off' }), { key: 'ap.journal.broken', vars: { line: 2 } }, 'turned off after the break, the row still says the chain broke');
  assert.deepEqual(journalKey({ head8: null, brokenAt: 0, brokenWhy: 'unreadable', why: 'chain' }), { key: 'ap.journal.unreadable', vars: {} });
  assert.deepEqual(journalKey({ head8: 'a3f9c2e1', brokenAt: null, brokenWhy: null }), { key: 'ap.journal', vars: { h: 'a3f9c2e1' } });
  assert.deepEqual(journalKey({ head8: null, brokenAt: null, brokenWhy: null }), { key: 'ap.journal.none', vars: {} });
});

test('refilled: after a refusal as stale, the sheet holds the account as the health has it now, the refusal\'s words kept and its round the next; it confirms only while that account still has a declaration from disk; an account the health no longer holds closes it', () => {
  const opened = { id: 'a', name: null, declared: null, fromDisk: false, confirmed: false, rev: 1, diskCheck: null };
  const now = { ...opened, name: '다른 탭', declared: 'personal', kind: 'personal', confirmed: true, rev: 2 };
  const status = { enabled: true, levels: [0], parts: [{ id: 'b', rev: 7 }, now] };
  assert.deepEqual(refilled({ part: opened, confirming: false }, status, '바뀜'), { part: now, confirming: false, said: '바뀜', round: 1 });
  assert.equal(refilled({ part: opened, confirming: false, round: 3 }, status, '바뀜').round, 4);
  const disk = { id: 'a', name: '개인', declared: 'personal', fromDisk: true, confirmed: false, rev: 1, diskCheck: { kind: 'changed', name: 'same' } };
  assert.equal(refilled({ part: disk, confirming: true }, { ...status, parts: [{ ...disk, rev: 2 }] }, '바뀜').confirming, true, 'still a declaration from disk to confirm');
  assert.equal(refilled({ part: disk, confirming: true }, status, '바뀜').confirming, false, 'confirmed elsewhere meanwhile: nothing from disk is left to confirm');
  assert.equal(refilled({ part: opened, confirming: false }, { ...status, parts: [{ id: 'b', rev: 7 }] }, '바뀜'), null);
  assert.equal(refilled({ part: opened, confirming: false }, { enabled: false, at: 1, parts: [], levels: [] }, '바뀜'), null);
  assert.equal(refilled({ part: opened, confirming: false }, null, '바뀜'), null);
});

test('decisionRows: people\'s lines only when asked, one session\'s, one action\'s — the order kept', () => {
  const l = (seq, kind, sessionId, action) => ({ seq, actor: { kind }, trigger: { sessionId }, choice: { action } });
  const lines = [l(3, 'human', 's1', 'deny'), l(2, 'pilot', 's2', 'note'), l(1, 'human', 's2', 'queue')];
  assert.deepEqual(decisionRows(lines).map((x) => x.seq), [3, 2, 1]);
  assert.deepEqual(decisionRows(lines, { who: 'human' }).map((x) => x.seq), [3, 1]);
  assert.deepEqual(decisionRows(lines, { sessionId: 's2' }).map((x) => x.seq), [2, 1]);
  assert.deepEqual(decisionRows(lines, { action: 'deny' }).map((x) => x.seq), [3]);
});

test('decisionLine: what one line says — a denied gate with its rule, its wait and nobody\'s recommendation; a line with no session leaves the session empty and still stands', () => {
  const deny = { actor: { kind: 'human' }, trigger: { kind: 'approval', sessionId: 'abcdef1234', ref: 'a' }, choice: { action: 'deny' }, situation: { facts: { kind: 'gate', rule: 'force-push', waitedMs: 1200, watching: true }, gauge: { level: 0, cls: 'irreversible' } }, seen: { recommendation: false, followed: null } };
  assert.deepEqual(decisionLine(deny, [{ id: 'abcdef1234', label: 'shop-api 결제' }]), { who: 'ap.dec.human', session: 'shop-api 결제', action: 'ap.act.deny', cls: 'ap.class.irreversible', rule: 'force-push', waited: 2, watching: true, seen: 'ap.dec.seen.none' });
  assert.equal(decisionLine(deny, []).session, 'abcdef12', 'no row: the id\'s first eight');
  const off = { actor: { kind: 'human' }, trigger: { kind: 'gauge', sessionId: null, ref: null }, choice: { action: 'off' }, situation: { facts: {}, gauge: { level: 0, cls: 'scope' } }, seen: { recommendation: false, followed: null } };
  assert.deepEqual([decisionLine(off).session, decisionLine(off).action, decisionLine(off).rule, decisionLine(off).waited], ['', 'ap.act.off', null, null]);
});
