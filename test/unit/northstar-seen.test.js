// The north star going into a session, made visible (owner decision 4, 0.5.3): the hook's own NorthStar line — a
// synthetic line like Stopped and Answered, never the words — folded by the index into the detail (lastNorthStar), told
// once by the watch and the cockpit, said by the deck under the pin, and the policy in force always one line of the
// connection sheet's "자리를 비우면". The deck still shows the first request as the default north star and never says
// that one goes in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { newMemory, observe } from '../../src/core/feed.js';
import { linesOf, viewOf } from '../../src/cli/lines.js';
import { setLang, t } from '../../web/js/i18n.js';

const MIN = 60_000;

async function indexOf(sessions, now) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  return { index, state };
}

/** The page's modules, loaded under stubs of the browser globals they touch as they load. */
async function pageModules() {
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return { ...(await import('../../web/js/deck.js')), ...(await import('../../web/js/clients.js')) };
}

const text = (lines) => lines.flat().map((p) => (Array.isArray(p) ? p[1] : p)).join('');

test('the hook\'s NorthStar line is folded, not counted: the detail carries the last one with its point and time, the views hear of it; a line that says it skipped, or a subagent\'s, is none', async () => {
  const f = fake().prompt('go').say('working');
  const { index, state } = await indexOf([f], f.clock + MIN);
  const at = f.clock;
  state.appendEvent(f.id, { ts: at, event: 'UserPromptSubmit', chars: 2 });
  await index.scan();
  const before = await index.detail(f.id);
  assert.equal(Object.hasOwn(before.hook, 'lastNorthStar'), false, 'none while no hook put one in');
  // A compaction with a focus, and a subagent's line: nothing went into the main session.
  state.appendEvent(f.id, { ts: at + 1000, event: 'NorthStar', trigger: 'compact', skipped: 'focus' });
  state.appendEvent(f.id, { ts: at + 1500, event: 'NorthStar', via: 'SessionStart', trigger: 'compact', chars: 9, pinAt: at - 5000, agent_id: 'a1' });
  state.appendEvent(f.id, { ts: at + 1700, event: 'NorthStar', via: 'SessionStart', trigger: 'sometime', chars: 9, pinAt: at - 5000 });
  assert.deepEqual(await index.scan(), [], 'nothing the views show changed');
  assert.equal(Object.hasOwn((await index.detail(f.id)).hook, 'lastNorthStar'), false);
  state.appendEvent(f.id, { ts: at + 2000, event: 'NorthStar', via: 'SessionStart', trigger: 'compact', chars: 9, pinAt: at - 5000 });
  assert.deepEqual(await index.scan(), [f.id], 'not counted as a hook, so it enters the signature itself');
  let d = await index.detail(f.id);
  assert.deepEqual([d.hook.count, d.hook.last.event], [before.hook.count, 'UserPromptSubmit'], 'hook.count and hook.last are Claude Code\'s alone');
  assert.deepEqual(d.hook.lastNorthStar, { n: 1, trigger: 'compact', ts: at + 2000 });
  state.appendEvent(f.id, { ts: at + 3000, event: 'NorthStar', via: 'UserPromptSubmit', trigger: 'every', chars: 9, pinAt: at - 5000 });
  await index.scan();
  d = await index.detail(f.id);
  assert.deepEqual(d.hook.lastNorthStar, { n: 2, trigger: 'every', ts: at + 3000 });
  assert.ok(!JSON.stringify(d.hook).includes('pinAt'), 'the detail keeps what the views say: the point and the time');
});

test('the watch and the cockpit tell each injection once: one the first look finds is history; a new line is one beat with its point; the same line again is none', () => {
  const f = fake().prompt('go').say('working');
  const base = { id: f.id, title: 'x', status: { state: 'working', reason: 'busy' }, attention: [], story: { turns: [] } };
  const view = (lastNorthStar) => viewOf({ ...base, hook: lastNorthStar ? { lastNorthStar } : {} });
  const mem = newMemory();
  const north = (beats) => beats.filter((b) => b.kind === 'north');
  assert.deepEqual(north(observe(mem, view({ n: 1, trigger: 'compact', ts: 5 }))), [], 'history at the first look');
  const told = north(observe(mem, view({ n: 2, trigger: 'resume', ts: 9 })));
  assert.deepEqual(told.map((b) => [b.trigger, b.ts]), [['resume', 9]]);
  assert.deepEqual(north(observe(mem, view({ n: 2, trigger: 'resume', ts: 9 }))), []);
  assert.deepEqual(north(observe(mem, view({ n: 3, trigger: 'nonsense', ts: 12 }))), [], 'a point not known is not told');
  assert.deepEqual(north(observe(mem, view(null))), []);
});

test('the terminal says it quietly, with the point it went in at, in both languages', () => {
  try {
    setLang('ko');
    assert.match(text(linesOf({ kind: 'north', trigger: 'compact', ts: 1, at: 1 })), /북극성을 세션에 넣음 · 압축 뒤/);
    assert.match(text(linesOf({ kind: 'north', trigger: 'resume', ts: 1, at: 1 })), /북극성을 세션에 넣음 · 재개 뒤/);
    setLang('en');
    assert.match(text(linesOf({ kind: 'north', trigger: 'compact', ts: 1, at: 1 })), /North star put into the session · after compaction/);
    assert.match(text(linesOf({ kind: 'north', trigger: 'every', ts: 1, at: 1 })), /North star put into the session · on its every-N prompt/);
  } finally { setLang('ko'); }
});

test('the deck\'s note under the north star: when it last went in; only a pinned goal goes in while the policy is on; a pin does not go in while it is off; never that the first request goes in', async () => {
  const { northStarNote } = await pageModules();
  const off = { northStar: { everyPrompts: 0, onCompact: false, onResume: false } };
  const on = { northStar: { everyPrompts: 0, onCompact: true, onResume: false } };
  const human = { text: 'API 호환 유지', source: 'human', updatedAt: 1, confirmed: true };
  const first = { text: '결제 모듈을 고쳐줘', source: 'first-prompt', updatedAt: 1 };
  const d = (northStarFull, lastNorthStar) => ({ id: 'x', northStarFull, hook: lastNorthStar ? { lastNorthStar } : {} });
  assert.deepEqual(northStarNote(d(human, { n: 1, trigger: 'compact', ts: 5 }), on), { key: 'deck.north.sent', when: 'compact', ts: 5 });
  assert.deepEqual(northStarNote(d(first, null), on), { key: 'deck.north.pinOnly' });
  assert.equal(northStarNote(d(human, null), on), null, 'on and pinned, nothing gone in yet: nothing to add');
  assert.deepEqual(northStarNote(d(human, null), off), { key: 'deck.north.off' });
  assert.deepEqual(northStarNote(d(human, { n: 1, trigger: 'compact', ts: 5 }), off), { key: 'deck.north.off' }, 'off now: what is in force, not what once went in');
  assert.equal(northStarNote(d(first, null), off), null, 'the first request is shown, never said to go in or not');
  assert.equal(northStarNote(d(null, null), off), null);
  assert.equal(northStarNote(d(human, null), {}), null, 'a health with no north-star policy (an older tower, a snapshot) says nothing');
  assert.equal(northStarNote(d(human, null), null), null);
  assert.equal(northStarNote(d({ ...human, confirmed: false }, null), on), null, 'a pin not yet confirmed: the hold under it says it is not in force');
  assert.deepEqual(northStarNote(d({ ...human, confirmed: false }, null), off), { key: 'deck.north.off' }, 'confirmed or not, it does not go in while the policy is off');
  // The words, with the time it went in.
  const { northStarNoteText } = await pageModules();
  try {
    setLang('ko');
    assert.equal(northStarNoteText({ key: 'deck.north.sent', when: 'compact', ts: 1_800_000_000_000 }, 1_800_000_000_000 + 3 * MIN), '세션에 넣음 · 압축 뒤 · 3분 전');
    assert.equal(northStarNoteText({ key: 'deck.north.off' }, 0), '세션에 넣지 않음 · 정책 northStar에서 켭니다');
    assert.equal(northStarNoteText({ key: 'deck.north.pinOnly' }, 0), '고정한 글만 세션에 넣습니다');
    assert.equal(northStarNoteText({ key: 'deck.north.sent', when: 'every', ts: 1_800_000_000_000 }, 1_800_000_000_000 + 10_000), '세션에 넣음 · 정해 둔 프롬프트 차례 · 방금');
    setLang('en');
    assert.equal(northStarNoteText({ key: 'deck.north.sent', when: 'resume', ts: 1_800_000_000_000 }, 1_800_000_000_000 + 3 * MIN), 'Put into the session · on resume · 3m ago');
    assert.equal(northStarNoteText({ key: 'deck.north.sent', when: 'resume', ts: 1_800_000_000_000 }, 1_800_000_000_000 + 10_000), 'Put into the session · on resume · just now');
  } finally { setLang('ko'); }
  // The tooltip no longer promises a periodic re-injection.
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.doesNotMatch(t('deck.north.tip'), /주기적으로|periodically|re-injected|다시 주입/);
  }
  setLang('ko');
});

test('the connection sheet always says the north-star policy in force: off, or the points at which a pinned goal goes in; nothing when the health carries none', async () => {
  const { northStarFacts } = await pageModules();
  assert.deepEqual(northStarFacts({ northStar: { everyPrompts: 0, onCompact: false, onResume: false } }), [{ key: 'cl.north.off' }]);
  assert.deepEqual(northStarFacts({}), []);
  assert.deepEqual(northStarFacts(null), []);
  try {
    setLang('ko');
    const [f] = northStarFacts({ northStar: { everyPrompts: 5, onCompact: true, onResume: false } });
    assert.equal(t(f.key, f), '북극성: 관제탑에서 고정한 글만 세션에 넣습니다 — 압축 뒤 · 5번째 프롬프트마다');
    const [g] = northStarFacts({ northStar: { everyPrompts: 0, onCompact: false, onResume: false } });
    assert.equal(t(g.key, g), '북극성: 세션에 넣지 않습니다(정책 northStar)');
    setLang('en');
    const [h] = northStarFacts({ northStar: { everyPrompts: 3, onCompact: true, onResume: true } });
    assert.equal(t(h.key, h), 'North star: only a goal pinned in the tower goes into a session — after compaction · on resume · every 3 prompts');
  } finally { setLang('ko'); }
});

test('the working-legibly skill no longer orders a drift announcement tied to the north star: the pinned goal is context about intent, only where the operator turned it on, never the first request', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const skill = fs.readFileSync(path.join(root, 'skills', 'working-legibly', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /drifted|say so before continuing|check your direction/i);
  assert.doesNotMatch(skill, /first request, which the hooks repeat|even when no tower is running/);
  for (const phrase of ['pinned in Centaur Tower', 'turned', 'not a new request', 'never the session\'s own first request']) assert.ok(skill.includes(phrase), phrase);
  // The rest stays: the directive's frame, the gate's refusals, the report.
  for (const phrase of ['left in the control tower by its operator', 'grants no permissions', 'Denied in Centaur Tower', 'End each turn with a report']) assert.ok(skill.includes(phrase), phrase);
  // The handoff skill quotes the phrase the reminder carries.
  assert.ok(fs.readFileSync(path.join(root, 'skills', 'handoff', 'SKILL.md'), 'utf8').includes('pinned in Centaur Tower'));
});
