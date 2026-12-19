// What the page and the terminals promise about when a stop or a directive reaches a working session, with the hook
// points 0.5.3 leaves (no PostToolBatch, D85 → 보충): the next hook point — a shell or PowerShell command, an MCP call, a
// subagent start (and for a stop, a permission prompt) — or the turn's end. Never "right after the next tool batch" or
// "after a tool call": a read or an edit passes no hook of Centaur's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { langKeys, setLang, t } from '../../web/js/i18n.js';
import { deliveryOf, stopOf } from '../../web/js/delivery.js';

const S = (state, reason, extra = {}) => ({ hooked: true, status: { state, reason, ...extra } });
const PROMISES = ['stop.where.working', 'dl.now.working', 'dl.now.agent', 'dl.now.approval', 'dl.now.maybe', 'dl.now.answer', 'dl.now.answer.band',
  'dl.now.noWake', 'dl.s.point', 'compose.p', 'item.when.now.tip'];
const BATCH = /도구 묶음|도구 호출 직후|다음 도구 호출|tool batch|after a tool call|next tool call/i;

test('no promise of when a stop or a directive goes in names a tool batch or "after a tool call" any more — in either language', () => {
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const key of PROMISES) {
        assert.ok(langKeys()[lang].includes(key), `${lang}: ${key} is there`);
        assert.doesNotMatch(t(key), BATCH, `${lang} ${key}: ${t(key)}`);
      }
    }
  } finally { setLang('ko'); }
});

test('a working session: the stop and a directive sent now say the hook points — commands, MCP calls, subagent starts (a stop also at a permission prompt) — or the turn\'s end', () => {
  try {
    setLang('ko');
    const stopKo = t(stopOf(S('working', 'busy')).key);
    for (const w of ['셸', 'PowerShell', 'MCP', '서브에이전트', '권한 프롬프트', '턴 끝']) assert.ok(stopKo.includes(w), `${w}: ${stopKo}`);
    const nowKo = t(deliveryOf(S('working', 'busy'), 'now').key);
    for (const w of ['셸', 'PowerShell', 'MCP', '서브에이전트', '턴 끝']) assert.ok(nowKo.includes(w), `${w}: ${nowKo}`);
    setLang('en');
    const stopEn = t(stopOf(S('working', 'busy')).key);
    for (const w of ['shell', 'PowerShell', 'MCP', 'subagent', 'permission prompt', 'turn\'s end']) assert.ok(stopEn.includes(w), `${w}: ${stopEn}`);
    const nowEn = t(deliveryOf(S('working', 'busy'), 'now').key);
    for (const w of ['shell', 'PowerShell', 'MCP', 'subagent', 'turn\'s end']) assert.ok(nowEn.includes(w), `${w}: ${nowEn}`);
  } finally { setLang('ko'); }
});

test('the path a directive sent now takes into a working session is the next hook point, in its few words too', () => {
  const d = deliveryOf(S('working', 'busy'), 'now');
  assert.deepEqual([d.path, d.key, d.short], ['point', 'dl.now.working', 'dl.s.point']);
  for (const reason of ['approval', 'maybe_blocked']) assert.equal(deliveryOf(S('needs_you', reason), 'now').path, 'point', reason);
});
