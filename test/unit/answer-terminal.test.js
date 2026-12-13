// The terminal's surfaces for answering from the tower (D91) outside the band: the watch's lines of an answer request's end
// (src/cli/lines.js) — nobody watching a question or a plan means no page watched (F4), a withdrawal named after the hook
// that made it (F5), a headless session's request settled as the session went on (K5), one whose session's turn or process
// ended first (note 'ended', the ENDED contract) —; the away recap's counts of them (K4); the glance's kind of a waiting
// request as the read-only cockpit, the watch and the status line word it (K9); and the attached cockpit's approval window
// for a headless request and a request settled elsewhere (F8, K2). Words come from the interface's strings; the beats and
// records are shaped as the feed and the desk make them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesOf, awayRows } from '../../src/cli/lines.js';
import { newMemory, observe } from '../../src/core/feed.js';
import { awayDigest } from '../../src/core/fleet.js';
import { setLang, t } from '../../web/js/i18n.js';

const T = Date.parse('2026-12-13T09:30:00.000Z');
/** The lines as a person reads them. */
const text = (lines) => lines.map((l) => l.map((p) => (Array.isArray(p) ? p[1] : p)).join('')).join('\n');
/** An answer request's beat as the feed tells it (src/core/feed.js tellApprovals, tellUnwatched). */
const ap = (step, extra = {}) => ({ kind: 'approval', sid: 'x', aid: 'ans_1', step, by: null, reason: null, rule: null, head: 'Which colour?', ts: T, at: 0, apKind: 'question', ...extra });
/** The contract's words for note 'ended' (ENDED). */
const ENDED_WORDS = { ko: '답보다 먼저 세션의 턴이나 프로세스가 끝났습니다', en: 'the session\'s turn or process ended before an answer' };

for (const lang of ['ko', 'en']) {
  test(`unwatched: a question or a plan went to the terminal because no page watched — not because nobody watched the tower; a permission check keeps the plain words (${lang}, F4)`, () => {
    setLang(lang);
    for (const apKind of ['question', 'plan']) {
      const said = text(linesOf(ap('unwatched', { apKind, aid: null, head: null })));
      assert.ok(said.includes(t('f.ans.unwatched.page')) && !said.includes(t('f.ans.unwatched')), `${apKind}: ${said}`);
      const headless = text(linesOf(ap('unwatched', { apKind, aid: null, head: null, headless: true })));
      assert.ok(headless.includes(t('f.ans.unwatched.page.headless')) && !/terminal asks|터미널에서 묻습니다/.test(headless), `${apKind}, headless: ${headless}`);
    }
    assert.ok(/page|페이지/.test(t('f.ans.unwatched.page')), 'the words say it was the page nobody watched');
    const perm = text(linesOf(ap('unwatched', { apKind: 'permission', aid: null, head: null })));
    assert.ok(perm.includes(t('f.ans.unwatched')), `any watcher counts for a permission check: ${perm}`);
  });

  test(`a withdrawal is named after the hook that made it, never the tower; its reason is not said twice (${lang}, F5)`, () => {
    setLang(lang);
    for (const [step, apKind] of [['askWithdrawn', 'question'], ['askWithdrawn', 'plan'], ['withdrawn', 'permission']]) {
      for (const reason of ['timeout', 'error']) {
        const said = text(linesOf(ap(step, { apKind, reason })));
        assert.ok(said.includes(t('f.ans.withdrawn')), `${step} ${apKind} ${reason}: ${said}`);
        assert.ok(!/by the tower|관제탑이 거둠/.test(said), `the tower withdrew nothing: ${said}`);
        assert.ok(said.split(t('f.ap.why.timeout')).length - 1 <= 1, `the hook's stopping is said once: ${said}`);
        if (reason === 'error') assert.ok(said.includes(t('f.ap.why.error')), `an error is said: ${said}`);
      }
    }
    for (const apKind of ['question', 'plan']) {
      const said = text(linesOf(ap('askWithdrawn', { apKind, reason: 'timeout', headless: true })));
      assert.ok(said.includes(t('f.ans.withdrawn.headless')) && !/by the tower|관제탑이 거둠/.test(said), said);
    }
    assert.ok(!/tower|관제탑/.test(t('f.ans.withdrawn')) && !/tower|관제탑/.test(t('f.ans.withdrawn.headless')));
  });

  test(`a headless session's request settled as the session went on names no terminal (${lang}, K5)`, () => {
    setLang(lang);
    for (const apKind of ['question', 'plan', 'permission']) {
      const said = text(linesOf(ap('terminal', { apKind, headless: true })));
      assert.ok(said.includes(t('f.ans.elsewhere.headless')), `${apKind}: ${said}`);
      assert.ok(!said.includes(t('f.ans.terminal')) && !said.includes(t('flow.ap.withdrawn.headless')), `${apKind}: no terminal, no denial: ${said}`);
    }
    assert.ok(text(linesOf(ap('terminal'))).includes(t('f.ans.terminal')), 'not headless: answered in the terminal first');
  });

  test(`an answer request whose session's turn or process ended first: the watch says so, the same in a headless session, never that the terminal asks or that it was denied (${lang}, ENDED)`, () => {
    setLang(lang);
    for (const headless of [false, true]) {
      for (const [step, apKind] of [['askWithdrawn', 'question'], ['askWithdrawn', 'plan'], ['withdrawn', 'permission']]) {
        const said = text(linesOf(ap(step, { apKind, reason: 'ended', headless })));
        const tag = `${apKind}${headless ? ', headless' : ''}: ${said}`;
        assert.ok(said.includes(ENDED_WORDS[lang]), tag);
        for (const not of [t('f.ans.withdrawn'), t('f.ans.withdrawn.headless'), t('flow.ap.withdrawn.headless')]) assert.ok(!said.includes(not), `${tag} — not "${not}"`);
      }
    }
  });
}

test('the feed tells a request the desk settled with note \'ended\' as that, and the watch words it so (ENDED, from the record to the line)', () => {
  setLang('en');
  const rec = (o) => ({ id: 'ans_1', sessionId: 's1', kind: 'question', tool: 'AskUserQuestion', requestedAt: T, decision: null, note: null, decidedAt: null, decidedBy: null, head: 'Which colour?', ...o });
  for (const [kind, headless] of [['question', false], ['plan', true], ['permission', false], ['permission', true]]) {
    const mem = newMemory();
    const view = (extra) => ({ id: 's1', status: { state: 'needs_you', reason: kind, basis: 'observed' }, attention: [], story: { turns: [] }, headless, ...extra });
    observe(mem, view({ approvals: [rec({ kind })] }));
    const beats = observe(mem, view({ approvals: [], approvalsDecided: [rec({ kind, decision: 'withdrawn', note: 'ended', decidedAt: T + 5_000, decidedBy: 'hook' })] })).filter((b) => b.kind === 'approval');
    assert.equal(beats.length, 1, kind);
    assert.equal(beats[0].reason, 'ended');
    const said = text(linesOf(beats[0]));
    assert.ok(said.includes(ENDED_WORDS.en), `${kind}${headless ? ', headless' : ''}: ${said}`);
  }
});

test('the away recap counts every way an answer request ended, as what it was: to the terminal, denied in a headless session, ended with no terminal, or ended before an answer (K4, P7b N1, ENDED)', () => {
  const at = (step, o = {}) => ap(step, { ts: T + 1_000, ...o });
  const count = (beats) => { const d = awayDigest(beats, { since: T }); return { withdrawn: d.withdrawn, denied: d.denied, ended: d.ended, gone: d.gone }; };
  const none = { withdrawn: 0, denied: 0, ended: 0, gone: 0 };
  const cases = [
    // A question's or a plan's withdrawal by the hook: the terminal asked it; headless, it ended with no terminal to ask.
    [at('askWithdrawn', { reason: 'timeout' }), { withdrawn: 1 }],
    [at('askWithdrawn', { apKind: 'plan', reason: 'error', headless: true }), { ended: 1 }],
    // Sent back, or gone to the terminal unwatched: the terminal asks; headless, a permission check was denied (-p denies
    // what nobody answers, H8), a question or a plan ended with no terminal to ask.
    [at('handback'), { withdrawn: 1 }],
    [at('handback', { apKind: 'permission', headless: true }), { denied: 1 }],
    [at('handback', { apKind: 'plan', headless: true }), { ended: 1 }],
    [at('unwatched', { aid: null }), { withdrawn: 1 }],
    [at('unwatched', { apKind: 'permission', aid: null, headless: true }), { denied: 1 }],
    [at('unwatched', { apKind: 'question', aid: null, headless: true }), { ended: 1 }],
    // Answered in the terminal first; headless, Claude Code settled it before an answer — not known as a denial (K5).
    [at('terminal'), { withdrawn: 1 }],
    [at('terminal', { apKind: 'permission', headless: true }), { ended: 1 }],
    // A permission check withdrawn, as before.
    [at('withdrawn', { apKind: 'permission', reason: 'timeout' }), { withdrawn: 1 }],
    [at('withdrawn', { apKind: 'permission', reason: 'timeout', headless: true }), { denied: 1 }],
    // Its session's turn or process ended first: none of those, in any session.
    [at('askWithdrawn', { reason: 'ended' }), { gone: 1 }],
    [at('askWithdrawn', { apKind: 'plan', reason: 'ended', headless: true }), { gone: 1 }],
    [at('withdrawn', { apKind: 'permission', reason: 'ended' }), { gone: 1 }],
    [at('withdrawn', { apKind: 'permission', reason: 'ended', headless: true }), { gone: 1 }],
  ];
  for (const [beat, want] of cases) assert.deepEqual(count([beat]), { ...none, ...want }, `${beat.step} ${beat.apKind} ${beat.reason ?? ''}${beat.headless ? ' headless' : ''}`);
  // The gate's, as before.
  assert.deepEqual(count([{ kind: 'approval', sid: 'x', step: 'withdrawn', ts: T + 1, headless: true }]), { ...none, denied: 1 });
  assert.deepEqual(count([{ kind: 'approval', sid: 'x', step: 'withdrawn', ts: T + 1 }]), { ...none, withdrawn: 1 });
  // The away line says the new count in its own words, ko and en.
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const rows = awayRows(awayDigest([at('askWithdrawn', { reason: 'ended' }), at('askWithdrawn', { reason: 'ended', apKind: 'plan' })], { since: T }), 60_000);
    assert.ok(text(rows).includes(t('ck.away.gone', { n: 2 })), text(rows));
    assert.notEqual(t('ck.away.gone', { n: 2 }), 'ck.away.gone');
  }
});
