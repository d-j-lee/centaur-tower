// A directive handed to a wake waiter (D93) on the surfaces off the page: the watch's stream (src/core/feed.js beats,
// src/cli/lines.js words) and the cockpit's away recap (src/core/fleet.js awayDigest, lines.js awayRows). What the desk
// says of it is the one account (D46); these surfaces say it, and say an inferred delivery as inferred (C25, CHARTER P4):
//   claimed via Wake  → waking       the tower handed it to the session's waiter
//   woken             → woken (추정)  a turn opened after the hand-over, its marker not seen in the record yet
//   delivered via Wake→ delivered    its marker is in the record: "delivered (by waking)"
//   unconfirmed       → unconfirmed  no sign of either: the human's to send again, never sent again by itself
// The statuses and fields are the W4 seam I1's (P9a builds them in the same wave): assumed here, as fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { contextInfo } from '../../src/core/metrics.js';
import { newMemory, observe } from '../../src/core/feed.js';
import { awayDigest } from '../../src/core/fleet.js';
import { linesOf, awayRows } from '../../src/cli/lines.js';
import { paint } from '../../src/cli/term.js';
import { setLang, t } from '../../web/js/i18n.js';

const SEC = 1000;
setLang('ko');

function view(f, extra = {}) {
  const s = load(f);
  const now = s.lastTs + SEC;
  const status = inferStatus(s, { now, registry: null });
  const evidence = evidenceFor(s);
  return {
    id: s.id, title: '결제 버그', project: 'shop-api', branch: 'main', northStar: null,
    status, attention: attentionFor(s, status, { now, evidence }), story: buildStory(s), evidence,
    activity: { tool: null, task: null }, context: contextInfo(s), ...extra,
  };
}
const draw = (beat) => linesOf(beat).map((pieces) => paint(pieces)).join('\n');
const rest = () => fake().prompt('go').say('원장을 맞춥니다.').end('맞췄습니다.');
const item = (status, o = {}) => ({ id: 'dw1', sessionId: 'x', text: '세금은 따로 계산해\n반올림은 버림', status, when: 'now', origin: 'typed', by: '관제탑', queuedAt: 1_000, claimedAt: 2_000, via: 'Wake', wakeAt: 2_000, ...o });

test('feed: a directive a wake handed over is told as it goes — waking, woken, then delivered — each step once, and an unconfirmed one too', () => {
  const f = rest();
  const mem = newMemory();
  observe(mem, view(f, { directives: [] }));
  const steps = (status, o) => observe(mem, view(f, { directives: [item(status, o)] })).filter((b) => b.kind === 'directive').map((b) => [b.step, b.via]);
  assert.deepEqual(steps('claimed'), [['waking', 'Wake']], 'handed to the waiter: the tower is waking it');
  assert.deepEqual(steps('claimed'), [], 'told once');
  assert.deepEqual(steps('woken'), [['woken', 'Wake']]);
  assert.deepEqual(steps('woken'), []);
  assert.deepEqual(steps('delivered', { deliveredAt: 3_000 }), [['delivered', 'Wake']]);
  // One the desk could not confirm, from waking straight on.
  const m2 = newMemory();
  observe(m2, view(f, { directives: [item('claimed')] }));
  const un = observe(m2, view(f, { directives: [item('unconfirmed')] })).filter((b) => b.kind === 'directive');
  assert.deepEqual(un.map((b) => b.step), ['unconfirmed']);
  // A directive claimed at any other hook point is still queued, as it was: nothing new to tell.
  const m3 = newMemory();
  observe(m3, view(f, { directives: [item('pending', { via: null, claimedAt: null, wakeAt: null })] }));
  assert.deepEqual(observe(m3, view(f, { directives: [item('claimed', { via: 'PostToolBatch', wakeAt: null })] })), []);
});

test('feed: on a first look, a wake in flight and one left unconfirmed are still in the human\'s hands and told; a woken or delivered one is history', () => {
  const f = rest();
  const told = (status, o) => observe(newMemory(), view(f, { directives: [item(status, o)] })).filter((b) => b.kind === 'directive').map((b) => b.step);
  assert.deepEqual(told('claimed'), ['waking']);
  assert.deepEqual(told('unconfirmed'), ['unconfirmed']);
  assert.deepEqual(told('woken'), []);
  assert.deepEqual(told('delivered', { deliveredAt: 3_000 }), []);
});

test('lines: woken says the session was woken and a turn opened, inferred — never "delivered"; delivered by waking says so; unconfirmed says it is not sent again — in both languages', () => {
  const beat = (step, o = {}) => ({ kind: 'directive', sid: 'x', did: 'dw1', when: 'now', origin: 'typed', step, via: 'Wake', text: '세금은 따로 계산해', ts: 2_000, at: Number.MAX_SAFE_INTEGER, ...o });
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const woken = draw(beat('woken'));
      assert.ok(woken.includes(t('f.dir.woken')) && woken.includes(t('wd.inferred')), `${lang}: ${woken}`);
      assert.ok(!woken.includes(t('f.dir.delivered')), `${lang}: woken is not delivered — ${woken}`);
      assert.ok(woken.includes('⇢'), `${lang}: led by the glyph of a turn the tower woke — ${woken}`);
      assert.ok(woken.includes('세금은 따로 계산해'), woken);
      const delivered = draw(beat('delivered'));
      assert.ok(delivered.includes(t('f.dir.delivered')) && delivered.includes(`(${t('f.via.Wake')})`), `${lang}: ${delivered}`);
      assert.ok(!delivered.includes(t('wd.inferred')), `${lang}: seen in the record is not inferred — ${delivered}`);
      assert.notEqual(woken, delivered);
      const un = draw(beat('unconfirmed'));
      assert.ok(un.includes(t('f.dir.unconfirmed')), `${lang}: ${un}`);
      assert.ok(!un.includes(t('f.dir.delivered')) && !un.includes(t('wd.inferred')), `${lang}: ${un}`);
      const waking = draw(beat('waking'));
      assert.ok(waking.includes(t('f.dir.waking')), `${lang}: ${waking}`);
      assert.ok(!waking.includes(t('f.dir.queued')), `${lang}: handed to the waiter, not waiting for a hook point — ${waking}`);
      // Each is its own words, in both languages.
      assert.equal(new Set([t('f.dir.waking'), t('f.dir.woken'), t('f.dir.unconfirmed'), t('f.dir.delivered'), t('f.dir.queued')]).size, 5, lang);
    }
  } finally { setLang('ko'); }
});

test('away recap: a woken directive is counted apart from the delivered ones, with its inference said; an unconfirmed one apart again', () => {
  const since = 1_000;
  // Six directives, each its own id (a directive's steps count once, by its last: rest-screens.test.js B3).
  let n = 0;
  const b = (step, o = {}) => ({ kind: 'directive', sid: 'x', did: `dw${(n += 1)}`, step, via: 'Wake', ts: 5_000, ...o });
  const d = awayDigest([b('woken'), b('woken'), b('delivered'), b('delivered', { via: 'PostToolBatch' }), b('unconfirmed'), b('waking')], { since });
  assert.deepEqual([d.delivered, d.woken, d.unconfirmed], [2, 2, 1]);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const rows = awayRows(d, 60_000).map((r) => paint(r)).join('\n');
      assert.ok(rows.includes(t('ck.away.woken', { n: 2 })) && t('ck.away.woken', { n: 2 }).includes(t('wd.inferred')), `${lang}: ${rows}`);
      assert.ok(rows.includes(t('ck.away.unconfirmed', { n: 1 })), `${lang}: ${rows}`);
      assert.ok(rows.includes(t('ck.away.delivered', { n: 2 })), `${lang}: ${rows}`);
    }
  } finally { setLang('ko'); }
});

test('feed: a turn the tower woke is told in full — led by its own glyph and words, the human\'s directive in their words — never folded into a line, however little it did', async () => {
  const { wakeText } = await import('../../src/core/wake.js');
  const f = fake().prompt('go').say('원장을 맞춥니다.').end('맞췄습니다.');
  const mem = newMemory();
  observe(mem, view(f));
  f.tick(60 * SEC).promptRaw(wakeText([{ id: 'dw1', text: '세금은 따로 계산해' }], null)).end('세금은 따로 두었습니다.');
  const beats = observe(mem, view(f));
  assert.deepEqual(beats.filter((b) => b.kind !== 'signal').map((b) => [b.kind, b.src ?? b.wake ?? null]), [['turn', 'tower'], ['phase', 'directive'], ['end', null]], JSON.stringify(beats));
  assert.equal(beats.some((b) => b.kind === 'wake'), false, 'not folded: the turn carries the human\'s words');
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const head = draw(beats[0]);
      assert.ok(head.includes(`⇢ ${t('turn.wake.tower')}`), `${lang}: ${head}`);
      assert.ok(!head.includes(t('w.you')) && !head.includes(t('turn.wake.other')), `${lang}: not the human's turn, not a notification's — ${head}`);
      const said = draw(beats[1]);
      assert.ok(said.includes(t('f.directive')) && said.includes('세금은 따로 계산해'), `${lang}: ${said}`);
    }
  } finally { setLang('ko'); }
});

test('feed: a wake\'s steps are timed by the wake — the hand-over the desk stamped (claimedAt) — for the desk names no time of its own for woken or unconfirmed', () => {
  // The watch prints this time beside the line: when the tower woke the session, which a woken turn followed and an
  // unconfirmed one did not. The cockpit's away recap does not count by it: the cockpit stamps each beat with when it saw
  // it (src/cli/cockpit/app.js, `told`), so a step that comes while the human is away is counted however early the wake.
  const f = rest();
  const mem = newMemory();
  observe(mem, view(f, { directives: [] }));
  const at = (status, o) => observe(mem, view(f, { directives: [item(status, { claimedAt: 7_000, ...o })] })).filter((b) => b.kind === 'directive').map((b) => [b.step, b.ts]);
  assert.deepEqual(at('claimed'), [['waking', 7_000]]);
  assert.deepEqual(at('woken'), [['woken', 7_000]]);
  assert.deepEqual(at('unconfirmed'), [['unconfirmed', 7_000]]);
  assert.deepEqual(at('delivered', { deliveredAt: 9_000 }), [['delivered', 9_000]], 'delivered keeps the desk\'s own time of it');
  // A first look that finds one unconfirmed tells the same time.
  assert.deepEqual(observe(newMemory(), view(f, { directives: [item('unconfirmed', { claimedAt: 7_000 })] })).filter((b) => b.kind === 'directive').map((b) => b.ts), [7_000]);
});
