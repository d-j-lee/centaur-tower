// What the page and the terminals promise about when a stop or a directive reaches a working session, with the hook
// points 0.5.3 leaves (no PostToolBatch, D85 → 보충): the next hook point — a shell or PowerShell command, an MCP call, a
// subagent start (and for a stop, a permission prompt) — or the turn's end. Never "right after the next tool batch" or
// "after a tool call": a read or an edit passes no hook of Centaur's. A directive's hook points are every call the
// PreToolUse matcher hands the hook that passes (src/hooks/hook.js passCheck): workflow starts too, and the question and
// plan tools while answering them from the tower is off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { langKeys, setLang, t } from '../../web/js/i18n.js';
import { deliveryOf, stopOf } from '../../web/js/delivery.js';

const S = (state, reason, extra = {}) => ({ hooked: true, status: { state, reason, ...extra } });
const PROMISES = ['stop.where.working', 'dl.now.working', 'dl.now.agent', 'dl.now.approval', 'dl.now.maybe', 'dl.now.answer', 'dl.now.answer.band',
  'dl.now.noWake', 'dl.s.point', 'compose.p', 'item.when.now.tip', 'ans.q.queued'];
/** Every promise that names the hook points a directive sent now goes in at. */
const DIRECTIVE_POINTS = ['dl.now.working', 'dl.now.agent', 'dl.now.approval', 'dl.now.maybe', 'dl.now.answer', 'dl.now.answer.band', 'dl.now.noWake',
  'compose.p', 'item.when.now.tip'];
/** Those hook points in words, one per tool the PreToolUse matcher names (WORDS_OF). */
const POINTS = {
  ko: '셸이나 PowerShell 명령, MCP 호출, 서브에이전트 · 워크플로 시작, 답하기를 끈 질문 · 계획',
  en: 'a shell or PowerShell command, an MCP call, a subagent or workflow start, a question or plan while answering is off',
};
/** The word each tool of the PreToolUse matcher is named by in POINTS: a tool added to the matcher fails until it is named. */
const WORDS_OF = {
  Bash: ['셸', 'shell'], PowerShell: ['PowerShell', 'PowerShell'], Agent: ['서브에이전트', 'subagent'], Workflow: ['워크플로', 'workflow'],
  AskUserQuestion: ['질문', 'question'], ExitPlanMode: ['계획', 'plan'], mcp__: ['MCP', 'MCP'],
};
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

test('a directive sent now names every hook point it goes in at — each tool the PreToolUse matcher hands the hook, workflows and questions and plans too — in both languages', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'hooks', 'hooks.json'), 'utf8'));
  const matcher = manifest.hooks.PreToolUse.map((g) => g.matcher).join('|');
  const tools = [...matcher.matchAll(/[A-Za-z_]+/g)].map((m) => m[0]).filter((w) => w !== 'mcp__' ? /^[A-Z]/.test(w) : true);
  assert.deepEqual([...new Set(tools)].sort(), Object.keys(WORDS_OF).sort(), `the matcher ${matcher}`);
  for (const [tool, [ko, en]] of Object.entries(WORDS_OF)) {
    assert.ok(POINTS.ko.includes(ko), `ko names ${tool}`);
    assert.ok(POINTS.en.includes(en), `en names ${tool}`);
  }
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const key of DIRECTIVE_POINTS) assert.ok(t(key, { min: 5 }).includes(POINTS[lang]), `${lang} ${key}: ${t(key, { min: 5 })}`);
    }
  } finally { setLang('ko'); }
});

test('a question card\'s waiting now-items go at the next hook point after the answer or at the turn\'s end, never "right after" it: the answered call carries none', () => {
  try {
    setLang('ko');
    const ko = t('ans.q.queued', { n: 1 });
    assert.doesNotMatch(ko, /바로 뒤/);
    for (const w of ['다음 훅 지점', '턴 끝']) assert.ok(ko.includes(w), `${w}: ${ko}`);
    setLang('en');
    const en = t('ans.q.queued', { n: 1 });
    assert.doesNotMatch(en, /right after/);
    for (const w of ['next hook point', 'turn\'s end']) assert.ok(en.includes(w), `${w}: ${en}`);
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

test('a stop asked of a working session names every hook point it is taken at — each tool the PreToolUse matcher hands the hook (a question or a plan whether or not answering is on) and a permission prompt — in both languages', () => {
  try {
    for (const [lang, i, prompt] of [['ko', 0, '권한 프롬프트'], ['en', 1, 'permission prompt']]) {
      setLang(lang);
      const words = t(stopOf(S('working', 'busy')).key);
      for (const [tool, pair] of Object.entries(WORDS_OF)) assert.ok(words.includes(pair[i]), `${lang} ${tool} (${pair[i]}): ${words}`);
      assert.ok(words.includes(prompt), `${lang}: ${words}`);
    }
  } finally { setLang('ko'); }
});

test('the path a directive sent now takes into a working session is the next hook point, in its few words too', () => {
  const d = deliveryOf(S('working', 'busy'), 'now');
  assert.deepEqual([d.path, d.key, d.short], ['point', 'dl.now.working', 'dl.s.point']);
  for (const reason of ['approval', 'maybe_blocked']) assert.equal(deliveryOf(S('needs_you', reason), 'now').path, 'point', reason);
});
