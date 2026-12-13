// The terminal's words for what 0.5.0 adds to the feed (src/cli/lines.js): a stop's steps (D85), an approval a stop
// denied, a headless session's requests handed back (H8), a lifted usage limit and a limit Claude Code continues past
// (D87), the away recap's count of a headless session's denials, and an answer request's steps (D91). Words come from
// the interface's strings, in the language set; the beats are the feed's (src/core/feed.js), built by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linesOf, viewOf, awayRows } from '../../src/cli/lines.js';
import { setLang, t } from '../../web/js/i18n.js';
import { clockAt } from '../../web/js/words.js';

const T = Date.parse('2026-11-30T09:30:00.000Z');
/** The lines as a person reads them, and the pieces' styles. */
const text = (lines) => lines.map((l) => l.map((p) => (Array.isArray(p) ? p[1] : p)).join('')).join('\n');
const styles = (lines) => lines.flat().filter(Array.isArray).map((p) => p[0]);

for (const lang of ['ko', 'en']) {
  test(`a stop's steps in the terminal, each in its own words (${lang}, D85)`, () => {
    setLang(lang);
    const beat = (step, extra = {}) => ({ kind: 'stop', sid: 'x', id: 'stp_1', step, via: null, by: 'human', ts: T, at: 0, ...extra });
    const words = { requested: 'f.stop.requested', agent: 'f.stop.agent', applied: 'f.stop.applied', stopped: 'f.stop.stopped', first: 'f.stop.first',
      agentFirst: 'f.stop.agentFirst', failed: 'f.stop.failed', unconfirmed: 'f.stop.unconfirmed', cancelled: 'f.stop.cancelled', expired: 'f.stop.expired',
      unreached: 'f.stop.unreached' };
    for (const [step, key] of Object.entries(words)) assert.ok(text(linesOf(beat(step))).includes(t(key)), `${step}: ${text(linesOf(beat(step)))}`);
    // The hook point a hook took it at, in the words the flow window says it with (f.via.*); one not known, as it is.
    assert.ok(text(linesOf(beat('applied', { via: 'PostToolBatch' }))).includes(t('f.via.PostToolBatch')));
    assert.ok(text(linesOf(beat('applied', { via: 'SomethingNew' }))).includes('SomethingNew'));
    // Not reaching the session is an alarm; that it stopped is no alarm.
    assert.ok(styles(linesOf(beat('unreached'))).includes('red'));
    assert.ok(!styles(linesOf(beat('stopped'))).includes('red'));
    assert.deepEqual(linesOf(beat('teleported')), [], 'a step not known says nothing');
    // A subagent's taking, then the main turn's end without it, is not the turn ending before the stop reached it (D46).
    assert.ok(!text(linesOf(beat('agentFirst'))).includes(t('f.stop.first')));
  });

  test(`an approval a stop denied, and a headless session's request handed back, as the page's ledger says them (${lang}, D85, H8)`, () => {
    setLang(lang);
    const ap = (step, extra = {}) => ({ kind: 'approval', sid: 'x', aid: 'a', step, by: 'human', reason: null, rule: 'rm-rf', head: 'rm -rf ./build', ts: T, at: 0, ...extra });
    assert.ok(text(linesOf(ap('stopped'))).includes(t('f.ap.stopped')));
    const headless = text(linesOf(ap('withdrawn', { reason: 'unwatched', headless: true })));
    assert.ok(headless.includes(t('flow.ap.withdrawn.headless')), headless);
    assert.ok(!headless.includes(t('f.ap.withdrawn')), 'no terminal was asked');
    assert.ok(text(linesOf(ap('withdrawn', { reason: 'unwatched' }))).includes(t('f.ap.withdrawn')));
    // One that expired in a headless session ended with no terminal to ask, as the cockpit's away recap counts it
    // (ck.away.ended) and the band names it (pg.gaveBack.h.headlessEnded): never "handed on", nor a denial.
    const ended = text(linesOf(ap('expired', { headless: true })));
    assert.ok(ended.includes(t('f.ap.expired.headless')), ended);
    assert.ok(!ended.includes(t('f.ap.expired')), ended);
    assert.ok(!ended.includes(t('flow.ap.withdrawn.headless')), 'whether it ended as a denial is not known');
    assert.doesNotMatch(t('f.ap.expired.headless'), lang === 'ko' ? /넘어감|거부/ : /handed|denied/);
    assert.ok(text(linesOf(ap('expired'))).includes(t('f.ap.expired')), 'an interactive session\'s, as before');
  });

  test(`a turn's end: a lifted usage limit, and a limit Claude Code continues past at its time (${lang}, D87)`, () => {
    setLang(lang);
    const end = (extra) => ({ kind: 'end', sid: 'x', turn: 1, ts: T, state: 'done', report: null, failed: false, yourTurn: true, stats: {}, ms: null, evidence: null, at: 0, ...extra });
    const lifted = linesOf(end({ lifted: true }));
    assert.ok(text(lifted).includes(t('sig.limit_lifted')), text(lifted));
    assert.ok(!text(lifted).includes(t('w.failed')), 'not a failed turn');
    assert.ok(styles(lifted).includes('red'), 'at the level a failed turn was told');
    const until = T + 2 * 3_600_000;
    const auto = text(linesOf(end({ until, auto: true })));
    assert.ok(auto.includes(t('sig.rate_limited.auto', { at: clockAt(until, T) })), auto);
    assert.ok(text(linesOf(end({ until }))).includes(t('sig.rate_limited.until', { at: clockAt(until, T) })), 'without auto, as before');
  });

  test(`the away recap counts a headless session's denials apart, after what went to the terminal (${lang}, H8)`, () => {
    setLang(lang);
    const digest = { waiting: 0, reports: 0, withdrawn: 1, denied: 2, passed: 0, agentsEnded: 0, agentsFailed: 0, delivered: 0, held: 0, health: 0 };
    const said = text(awayRows(digest, 600_000));
    const back = said.indexOf(t('ck.away.withdrawn', { n: 1 }));
    const denied = said.indexOf(t('ck.away.denied', { n: 2 }));
    assert.ok(back >= 0 && denied > back, said);
    assert.ok(!text(awayRows({ ...digest, denied: 0 }, 600_000)).includes(t('ck.away.denied', { n: 0 })));
    // A headless session's request that expired ended with no terminal to ask: counted after the denials, never as one
    // handed to the terminal.
    const ended = text(awayRows({ ...digest, withdrawn: 0, ended: 1 }, 600_000));
    assert.ok(ended.indexOf(t('ck.away.ended', { n: 1 })) > ended.indexOf(t('ck.away.denied', { n: 2 })), ended);
    assert.ok(!ended.includes(t('ck.away.withdrawn', { n: 1 })), ended);
    assert.doesNotMatch(t('ck.away.ended', { n: 1 }), lang === 'ko' ? /터미널로|거부/ : /handed|denied/);
  });

  test(`an answer request in the terminal: waiting with its kind, answered at the tower, in the terminal, sent back, withdrawn, gone to the terminal unwatched (${lang}, D91)`, () => {
    setLang(lang);
    const ap = (step, extra = {}) => ({ kind: 'approval', sid: 'x', aid: 'ans_1', step, by: 'page', reason: null, rule: null, head: 'Which colour?', ts: T, at: 0, apKind: 'question', ...extra });
    const kinds = { question: 'f.ans.kind.question', plan: 'f.ans.kind.plan', permission: 'f.ans.kind.permission' };
    for (const [apKind, key] of Object.entries(kinds)) {
      const waiting = text(linesOf(ap('requested', { apKind })));
      assert.ok(waiting.includes(t('f.ap.requested')) && waiting.includes(t(key)) && waiting.includes('Which colour?'), waiting);
    }
    // A text of several lines waits on one line: its first, and how many more.
    const long = text(linesOf(ap('requested', { head: 'Colour\nWhich colour?\n1. Red' })));
    assert.ok(long.includes('Colour') && !long.includes('\n'), long);
    // The tower's decision, applied: in the words of each kind's decision.
    const decided = { answer: ['question', 'f.ans.answer'], approve: ['plan', 'f.ans.approve'], reject: ['plan', 'f.ans.reject'], allow: ['permission', 'f.ans.allow'], deny: ['permission', 'f.ans.deny'] };
    for (const [decision, [apKind, key]] of Object.entries(decided)) {
      const said = text(linesOf(ap('tower', { apKind, decision })));
      assert.ok(said.includes(t(key)) && said.includes('page'), `${decision}: ${said}`);
    }
    assert.ok(text(linesOf(ap('tower', { apKind: 'plan', decision: 'reject', reason: 'BRAVO too' }))).includes('BRAVO too'), 'the human\'s feedback, quoted');
    assert.ok(styles(linesOf(ap('tower', { apKind: 'permission', decision: 'deny' }))).includes('red'));
    assert.ok(styles(linesOf(ap('tower', { decision: 'answer' }))).includes('green'));
    assert.deepEqual(linesOf(ap('tower', { decision: 'teleport' })), [], 'a decision not known says nothing');
    assert.ok(text(linesOf(ap('terminal'))).includes(t('f.ans.terminal')));
    assert.ok(text(linesOf(ap('handback'))).includes(t('f.ans.handback')));
    const timeout = text(linesOf(ap('withdrawn', { reason: 'timeout' })));
    assert.ok(timeout.includes(t('f.ans.withdrawn')) && timeout.includes(t('f.ap.why.timeout')), timeout);
    // A headless session has no terminal to ask: a permission check handed back there ended as a denial (H8), a question
    // or a plan withdrawn is said so, without saying the terminal asks.
    const deniedHeadless = text(linesOf(ap('withdrawn', { apKind: 'permission', headless: true })));
    assert.ok(deniedHeadless.includes(t('flow.ap.withdrawn.headless')) && !deniedHeadless.includes(t('f.ans.withdrawn')), deniedHeadless);
    const questionHeadless = text(linesOf(ap('withdrawn', { headless: true })));
    assert.ok(questionHeadless.includes(t('f.ans.withdrawn.headless')) && !questionHeadless.includes(t('f.ans.withdrawn')), questionHeadless);
    assert.ok(text(linesOf(ap('handback', { apKind: 'permission', headless: true }))).includes(t('flow.ap.withdrawn.headless')));
    const settledHeadless = text(linesOf(ap('terminal', { apKind: 'permission', headless: true })));
    assert.ok(settledHeadless.includes(t('f.ans.withdrawn.headless')) && !settledHeadless.includes(t('f.ans.terminal')), 'no terminal answered it');
    const unwatched = text(linesOf(ap('unwatched', { apKind: 'plan', aid: null, head: null, by: null })));
    assert.ok(unwatched.includes(t('f.ans.unwatched')) && unwatched.includes(t('f.ans.kind.plan')), unwatched);
    assert.ok(text(linesOf(ap('stopped'))).includes(t('f.ap.stopped')), 'a stop\'s denial, as a gate request\'s');
    assert.deepEqual(linesOf(ap('teleported')), []);
  });

  test(`a limit Claude Code was to continue past, lifted with nobody continuing: a warning in the lifted limit's words (${lang}, D87)`, () => {
    setLang(lang);
    const lines = linesOf({ kind: 'signal', sid: 'x', ts: T, code: 'limit_lifted', level: 2, text: '', n: null, since: T, needsYou: false, at: 0 });
    assert.ok(text(lines).includes(t('sig.limit_lifted')), text(lines));
    assert.ok(styles(lines).includes('red'), 'at the level a failed turn was told');
  });
}

test('viewOf hands the feed the stop and whether the session is headless, as the detail has them', () => {
  const stop = { id: 'stp_1', status: 'armed', requestedAt: T };
  const v = viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] }, stop, headless: true });
  assert.deepEqual([v.stop, v.headless], [stop, true]);
  const bare = viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] } });
  assert.deepEqual([bare.stop, bare.headless], [null, false]);
  setLang('ko');
});

test('viewOf hands the feed the hook\'s last Answered line, as the index folded it (D91); none when there is none', () => {
  const answered = { id: null, kind: 'question', outcome: 'unwatched', ts: T };
  assert.deepEqual(viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] }, hook: { count: 3, answered } }).answered, answered);
  for (const hook of [undefined, null, { count: 3 }]) assert.equal(viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] }, hook }).answered, null);
});
