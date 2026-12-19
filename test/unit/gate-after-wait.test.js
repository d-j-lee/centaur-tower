// The gate's card after its wait runs out, without a browser. When the hook stops waiting (its record: withdrawn, note
// "timeout"), the card stays in the band, closed, and says so with the wait's real length: "No decision here within 20s."
// and what became of the request — back to the terminal's permission prompt, or, in a headless session with no terminal,
// denied. It goes on Close or ten minutes after it left. The countdown turns to the alarm colour only in the last half of
// the wait, and at most in its last 30 s (D98: a colour red for a whole 20 s wait says nothing). While the tower's health
// says hooks skipped it (health.hooks.unanswered, produced by the tower), the page says when and why in a banner. The
// browser globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKIP_MS } from '../../src/store/unanswered.js';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { shortClock, goneHead, settledWords, afterWait, waitedSec, waitedStays, skippedWords, SKIP_SEC, hms } = await import('../../web/js/approvals.js');
const { setLang, t } = await import('../../web/js/i18n.js');

const LANGS = ['ko', 'en'];
const has = (key) => t(key) !== key;
const R = 1_000_000;

test.afterEach(() => setLang('ko'));

test('the countdown is in the alarm colour only in the last half of the wait, and at most in its last 30 s', () => {
  // A 20 s wait: the last 10 s.
  assert.equal(shortClock(R + 20_000, R, R + 5_000), false, '15 s of 20 left');
  assert.equal(shortClock(R + 20_000, R, R + 9_000), false, '11 s of 20 left');
  assert.equal(shortClock(R + 20_000, R, R + 11_000), true, '9 s of 20 left');
  // A 120 s wait: the last 30 s.
  assert.equal(shortClock(R + 120_000, R, R + 80_000), false, '40 s of 120 left');
  assert.equal(shortClock(R + 120_000, R, R + 91_000), true, '29 s of 120 left');
  // A 30 s wait: the last 15 s.
  assert.equal(shortClock(R + 30_000, R, R + 14_000), false);
  assert.equal(shortClock(R + 30_000, R, R + 16_000), true);
  // Without a known start (an older head), the last 30 s as before.
  assert.equal(shortClock(R + 120_000, undefined, R + 80_000), false);
  assert.equal(shortClock(R + 120_000, undefined, R + 95_000), true);
  assert.equal(shortClock(NaN, R, R), false, 'no deadline, no alarm');
});

test('a gate request whose wait ran out is the hook\'s withdrawal with note "timeout" — nothing else', () => {
  assert.equal(afterWait({ decision: 'withdrawn', note: 'timeout' }), true);
  assert.equal(afterWait({ decision: 'withdrawn', note: 'timeout', kind: 'gate' }), true);
  for (const was of [{ decision: 'withdrawn', note: 'error' }, { decision: 'withdrawn', note: 'ended' }, { decision: 'withdrawn', note: 'unwatched' },
    { decision: 'withdrawn', note: 'passed' }, { decision: 'expired', note: '' }, { decision: 'allow' }, { decision: 'deny', stopped: true },
    { decision: 'withdrawn', note: 'timeout', kind: 'permission' }, null, undefined, 'withdrawn']) {
    assert.equal(afterWait(was), false, JSON.stringify(was));
  }
});

test('the card says the wait\'s real length: the record\'s timeoutSec, else its deadline less its request', () => {
  assert.equal(waitedSec({ timeoutSec: 20, requestedAt: R, deadline: R + 120_000 }), 20);
  assert.equal(waitedSec({ requestedAt: R, deadline: R + 45_000 }), 45);
  assert.equal(waitedSec({ timeoutSec: 0, requestedAt: R, deadline: R + 7_400 }), 7);
  assert.equal(waitedSec({ timeoutSec: 'x', requestedAt: R, deadline: R + 540_000 }), 540);
  assert.equal(waitedSec({}), null);
});

test('the card after the wait says "No decision here within <s>s." and that the session went back to its terminal\'s permission prompt — or, headless, that it was denied for want of a terminal (ko, en)', () => {
  assert.equal(goneHead('timeout'), 'approval.left');
  const said = { outcome: 'withdrawn', note: 'timeout', by: null, stopped: false };
  setLang('en');
  assert.equal(`${t(goneHead('timeout'), { s: 20 })} ${settledWords('gate', said)}`,
    'No decision here within 20s. The session stopped waiting and went back to the permission prompt in its terminal.');
  assert.equal(`${t(goneHead('timeout'), { s: 20 })} ${settledWords('gate', { ...said, headless: true })}`,
    'No decision here within 20s. The hook stopped waiting, and with no terminal to ask in (a headless session) it was denied.');
  setLang('ko');
  assert.equal(`${t(goneHead('timeout'), { s: 20 })} ${settledWords('gate', said)}`,
    '여기서 20초 안에 결정이 나지 않았습니다. 세션이 기다리기를 멈추고 터미널의 권한 프롬프트로 돌아갔습니다.');
  for (const lang of LANGS) {
    setLang(lang);
    assert.ok(has('approval.left'), `${lang}: approval.left`);
    assert.match(t('approval.left', { s: 540 }), /540/, `${lang}: the seconds are the wait's`);
  }
});

test('the card after the wait stays ten minutes from when it left, then goes', () => {
  const since = R;
  assert.equal(waitedStays({ since }, R + 60_000), true);
  assert.equal(waitedStays({ since }, R + 10 * 60_000 - 1), true);
  assert.equal(waitedStays({ since }, R + 10 * 60_000), false);
  assert.equal(waitedStays({}, R), false, 'no time it left: not kept');
});

test('while the tower\'s health says hooks skipped it, the banner says from when, why, and what that did to the gate — gone when the health says null (ko, en)', () => {
  const at = new Date(2026, 11, 19, 14, 5, 9).getTime();
  assert.equal(hms(at), '14:05:09');
  assert.equal(skippedWords(null), null);
  assert.equal(skippedWords(undefined), null);
  for (const bad of [{}, { at: 'x' }, { at: -1 }, { at: Infinity }, [], 'approval', 7]) assert.equal(skippedWords(bad), null, JSON.stringify(bad));
  const approval = skippedWords({ at, cause: 'approval' });
  assert.deepEqual(approval, { key: 'pg.hooks.skipped', at, vars: { s: SKIP_SEC, at: '14:05:09' } });
  assert.deepEqual(skippedWords({ at, cause: 'control' }).key, 'pg.hooks.skipped.control', 'a stop check or context request timed out: the gate is not said to have asked in the terminal');
  assert.equal(skippedWords({ at, cause: 'what' }).key, 'pg.hooks.skipped', 'a cause the page does not know: the gate\'s words');
  setLang('en');
  assert.equal(t(approval.key, approval.vars), 'Hooks skipped this tower for 15 s from 14:05:09: it did not answer in time; gated commands asked in the terminal, and stops and directives did not reach the sessions.', 'an approval mark skips the control checks too (src/hooks/hook.js fromTower), so the banner says both');
  for (const lang of LANGS) {
    setLang(lang);
    for (const key of ['pg.hooks.skipped', 'pg.hooks.skipped.control']) {
      assert.ok(has(key), `${lang}: ${key}`);
      assert.match(t(key, approval.vars), /14:05:09/);
      assert.match(t(key, approval.vars), /15/);
    }
  }
});

test('the banner\'s 15 s is the hooks\' own skip (src/store/unanswered.js SKIP_MS)', () => {
  assert.equal(SKIP_SEC, 15);
  assert.equal(SKIP_SEC * 1000, SKIP_MS);
});
