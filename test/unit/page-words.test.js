// The page's words where a reader stumbled on them (0.5.1): how long the deck's status line says a state has held, the
// English name of what is pending on a session, the agents in the Jobs chip, the deny-reason field that must fit its
// place and still name the deny, and why a state is "(추정)" on Windows and macOS. The browser globals the page's modules
// bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { heldFor } = await import('../../web/js/format.js');
const { setLang, t } = await import('../../web/js/i18n.js');

const NOW = Date.parse('2026-12-14T10:00:00Z');

test('the deck\'s status line: how long a state has held, and plain 방금 / just now for its first 45 seconds, never "방금째" or "for now"', () => {
  const said = {
    ko: { fresh: '방금', held: '7분째', idle: '7분 전', day: '2일째' },
    en: { fresh: 'just now', held: 'for 7m', idle: '7m ago', day: 'for 2d' },
  };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const s = said[lang];
    for (const ms of [0, 5_000, 44_000]) {
      assert.equal(heldFor(NOW - ms, NOW), s.fresh, `${lang} ${ms} ms`);
      assert.equal(heldFor(NOW - ms, NOW, { idle: true }), s.fresh, `${lang} ${ms} ms, at rest`);
    }
    assert.equal(heldFor(NOW - 7 * 60_000, NOW), s.held, lang);
    assert.equal(heldFor(NOW - 7 * 60_000, NOW, { idle: true }), s.idle, `${lang}: a session at rest says how long ago`);
    assert.equal(heldFor(NOW - 2 * 86_400_000, NOW), s.day, lang);
    assert.equal(heldFor(null, NOW), '', `${lang}: no time, no words`);
    assert.equal(heldFor(0, NOW), '', `${lang}: no time, no words`);
    assert.ok(![heldFor(NOW - 1_000, NOW), heldFor(NOW - 1_000, NOW, { idle: true })].some((w) => /방금째|for now|now ago/.test(w)), lang);
  }
});

test('the words a reader did not understand: what is pending on a session (English), the agents in the Jobs chip, a deny reason that fits its field and names the deny', () => {
  setLang('en');
  assert.deepEqual([t('pg.card.pending'), t('pg.pending.none'), t('pg.rail')], ['Pending', 'Nothing pending.', 'Pending · jobs · memos']);
  // The Jobs chip counts the jobs and then the subagents: the second count names what it counts.
  assert.equal(t('g.agents.v', { run: 1, total: 2 }), 'agents 1 of 2 running');
  setLang('ko');
  assert.equal(t('g.agents.v', { run: 1, total: 2 }), '에이전트 1/2 실행 중');
  assert.equal(t('pg.card.pending'), '걸려 있는 것', 'the Korean reads fine as it is');
  // The compact band gives the field about 16 characters: the English placeholder fits whole, and still names the deny —
  // the reason reaches the session only with a deny (src/hooks/hook.js drops it from an allow). The field's accessible
  // name (aria-label) is never cut, so it says whole what the field is for, in both languages.
  setLang('en');
  assert.ok(t('approval.note').length <= 17, t('approval.note'));
  assert.equal(t('approval.note'), 'Deny reason');
  assert.equal(t('approval.note.label'), 'Reason for denying (optional): sent to the session only with a deny');
  setLang('ko');
  assert.equal(t('approval.note'), '거부 사유(선택)');
  assert.equal(t('approval.note.label'), '거부 사유(선택): 거부할 때만 세션에 전해집니다');
});

test('why a state is "(추정)": the transcript\'s end, or a registry whose process cannot be tied to the session — always so on Windows and macOS', () => {
  setLang('ko');
  assert.match(t('basis.inferred.tip'), /트랜스크립트 꼬리와 경과 시간/);
  assert.match(t('basis.inferred.tip'), /레지스트리/);
  assert.match(t('basis.inferred.tip'), /Windows와 macOS/);
  setLang('en');
  assert.match(t('basis.inferred.tip'), /end of the transcript and elapsed time/);
  assert.match(t('basis.inferred.tip'), /session registry/);
  assert.match(t('basis.inferred.tip'), /Windows and macOS/);
});

test('the header\'s live word says what makes the gate wait in the tower: this tab in view, or a cockpit in use', () => {
  setLang('ko');
  assert.match(t('watch.tip'), /이 탭이 보이거나 관제 터미널을 쓰는 동안에만/);
  setLang('en');
  assert.match(t('watch.tip'), /only while this tab is visible or a cockpit is in use/);
});
