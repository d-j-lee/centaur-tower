// The terminal's words for what 0.5.0 adds to the feed (src/cli/lines.js): a stop's steps (D85), an approval a stop
// denied, a headless session's requests handed back (H8), a lifted usage limit and a limit Claude Code continues past
// (D87), the away recap's count of a headless session's denials, and an answer request's steps (D91). Words come from
// the interface's strings, in the language set; the beats are the feed's (src/core/feed.js), built by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { linesOf, viewOf, awayRows } from '../../src/cli/lines.js';
import { setLang, t } from '../../web/js/i18n.js';
import { clockAt } from '../../web/js/words.js';
import { cells } from '../../src/cli/term.js';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { newMemory, observe } from '../../src/core/feed.js';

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
      agentExpired: 'f.stop.agentExpired', deniedExpired: 'f.stop.deniedExpired', unreached: 'f.stop.unreached' };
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
    // Nor is a subagent's taking, then fifteen minutes with no hook point of the session's own, a withdrawn request (D46).
    assert.ok(!text(linesOf(beat('agentExpired'))).includes(t('f.stop.expired')));
    assert.ok(styles(linesOf(beat('agentExpired'))).includes('yellow'), 'not known to have stopped the turn: a warning, as an expired request');
    // Nor is one that denied the waiting approval request, then fifteen minutes with no hook point (D46).
    assert.ok(!text(linesOf(beat('deniedExpired'))).includes(t('f.stop.expired')));
    assert.ok(styles(linesOf(beat('deniedExpired'))).includes('yellow'));
  });

  test(`a stop not reaching the session, on a line too narrow for the whole sentence, keeps what to do — Esc in its terminal — in the cockpit's row C words (${lang}, D85, D46)`, () => {
    setLang(lang);
    const beat = { kind: 'stop', sid: 'x', id: 'stp_1', step: 'unreached', via: null, by: 'human', ts: null, at: 0 };
    const whole = text(linesOf(beat));
    assert.ok(whole.includes(t('f.stop.unreached')), 'with no width given, the whole sentence');
    assert.equal(text(linesOf(beat, { width: cells(whole) })), whole, 'room enough: the whole sentence');
    // The room the watch gives a line at 80 columns, with and without the 17-cell tag of several sessions followed.
    for (const width of [79, 62]) {
      const lines = linesOf(beat, { width });
      assert.ok(text(lines).includes(t('stop.unreached.row')), `${width}: ${text(lines)}`);
      assert.ok(text(lines).includes('Esc'));
      assert.ok(styles(lines).includes('red'), 'still the alarm');
      assert.ok(cells(text(lines)) <= width, `${width}: fits — ${cells(text(lines))}`);
    }
    // A step whose sentence fits the watch at 80 columns has no short form: it says its own words whatever the width.
    assert.ok(text(linesOf({ ...beat, step: 'requested' }, { width: 30 })).includes(t('f.stop.requested')));
  });

  test(`every stop step says what became of the stop whole in the watch at 80 columns, one session followed (79 cells) and several (62, after the 17-cell tag): a sentence with no room gives its short form, never a cut one (${lang}, D85, D46)`, () => {
    setLang(lang);
    const beat = (step) => ({ kind: 'stop', sid: 'x', id: 'stp_1', step, via: step === 'applied' ? 'PostToolBatch' : null, by: 'human', ts: T, at: 0 });
    const whole = { requested: 'f.stop.requested', agent: 'f.stop.agent', applied: 'f.stop.applied', stopped: 'f.stop.stopped', first: 'f.stop.first',
      agentFirst: 'f.stop.agentFirst', failed: 'f.stop.failed', unconfirmed: 'f.stop.unconfirmed', cancelled: 'f.stop.cancelled', expired: 'f.stop.expired',
      agentExpired: 'f.stop.agentExpired', deniedExpired: 'f.stop.deniedExpired', unreached: 'f.stop.unreached' };
    const short = { agent: 'f.stop.agent.short', agentFirst: 'f.stop.agentFirst.short', unconfirmed: 'f.stop.unconfirmed.short', expired: 'f.stop.expired.short',
      agentExpired: 'f.stop.agentExpired.short', deniedExpired: 'f.stop.deniedExpired.short', unreached: 'stop.unreached.row' };
    // The watch's tag of a session among several: its name in 14 cells, then " │ " (src/cli/watch.js tagOf).
    const tag = [['cyan', `${'shop-api'.padEnd(14)} │ `]];
    const wrong = [];
    for (const [step, key] of Object.entries(whole)) {
      for (const [width, tagged] of [[79, null], [62, tag]]) {
        const line = text(linesOf(beat(step), { tag: tagged, width }));
        const room = width + (tagged ? cells(tagged[0][1]) : 0);
        // What the screen keeps of the line (one cell short of the terminal, tty/screen.js): the words end inside it.
        const kept = (words) => line.includes(words) && cells(line.slice(0, line.indexOf(words) + words.length)) <= room;
        if (kept(t(key))) continue;
        if (Object.hasOwn(short, step) && kept(t(short[step]))) continue;
        wrong.push(`${step} at ${width}: ${line}`);
      }
    }
    assert.deepEqual(wrong, []);
    // The short forms keep what became of the stop: taken by a subagent, the turn ended without it, the tower no longer
    // waits (not withdrawn) after it denied the waiting request or after a subagent took it, withdrawn, not confirmed.
    const [took, ended, waits, denied, withdrawn, notWithdrawn, notSeen] = lang === 'ko'
      ? [/받아 감/, /끝남/, /더 기다리지 않음/, /거부/, /거둠/, /거둠|거뒀/, /확인/]
      : [/took/, /ended/, /no longer wait/, /denied/i, /withdrawn/, /withdrawn/, /not seen|not in the transcript/];
    assert.match(t('f.stop.agent.short'), took);
    assert.match(t('f.stop.agentFirst.short'), took); assert.match(t('f.stop.agentFirst.short'), ended);
    for (const k of ['f.stop.agentExpired.short', 'f.stop.deniedExpired.short']) { assert.match(t(k), waits, k); assert.match(t(k), /15/, k); assert.doesNotMatch(t(k), notWithdrawn, k); }
    assert.match(t('f.stop.agentExpired.short'), took);
    assert.match(t('f.stop.deniedExpired.short'), denied);
    assert.match(t('f.stop.expired.short'), withdrawn); assert.match(t('f.stop.expired.short'), /15/);
    assert.match(t('f.stop.unconfirmed.short'), notSeen);
    // With room enough, the whole sentence (the short form is for a narrow line only).
    for (const step of Object.keys(short)) assert.ok(text(linesOf(beat(step), { width: 200 })).includes(t(whole[step])), step);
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

  test(`the away recap counts the turns that came back to the human as ended turns: one they cut left no report (${lang})`, () => {
    setLang(lang);
    const digest = { waiting: 0, reports: 2, withdrawn: 0, denied: 0, passed: 0, agentsEnded: 0, agentsFailed: 0, delivered: 0, held: 0, health: 0 };
    assert.ok(text(awayRows(digest, 600_000)).includes(lang === 'ko' ? '◆ 끝난 턴 2' : '◆ turns ended 2'), text(awayRows(digest, 600_000)));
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
    // Withdrawn by the hook, which stopped waiting (F5): a timeout is what its words already say.
    const timeout = text(linesOf(ap('withdrawn', { reason: 'timeout' })));
    assert.ok(timeout.includes(t('f.ans.withdrawn')), timeout);
    assert.ok(text(linesOf(ap('withdrawn', { reason: 'error' }))).includes(t('f.ap.why.error')));
    // A headless session has no terminal to ask: a permission check handed back there ended as a denial (H8), a question
    // or a plan withdrawn is said so, without saying the terminal asks.
    const deniedHeadless = text(linesOf(ap('withdrawn', { apKind: 'permission', headless: true })));
    assert.ok(deniedHeadless.includes(t('flow.ap.withdrawn.headless')) && !deniedHeadless.includes(t('f.ans.withdrawn')), deniedHeadless);
    const questionHeadless = text(linesOf(ap('withdrawn', { headless: true })));
    assert.ok(questionHeadless.includes(t('f.ans.withdrawn.headless')) && !questionHeadless.includes(t('f.ans.withdrawn')), questionHeadless);
    assert.ok(text(linesOf(ap('handback', { apKind: 'permission', headless: true }))).includes(t('flow.ap.withdrawn.headless')));
    const settledHeadless = text(linesOf(ap('terminal', { apKind: 'permission', headless: true })));
    assert.ok(settledHeadless.includes(t('f.ans.elsewhere.headless')) && !settledHeadless.includes(t('f.ans.terminal')), 'no terminal answered it: Claude Code settled it (K5)');
    const unwatched = text(linesOf(ap('unwatched', { apKind: 'plan', aid: null, head: null, by: null })));
    assert.ok(unwatched.includes(t('f.ans.unwatched.page')) && unwatched.includes(t('f.ans.kind.plan')), `a plan: no page watched (F4): ${unwatched}`);
    assert.ok(text(linesOf(ap('stopped'))).includes(t('f.ap.stopped')), 'a stop\'s denial, as a gate request\'s');
    assert.deepEqual(linesOf(ap('teleported')), []);
    // A question's or a plan's withdrawal (its own step), and an expired request (the gate's step and words).
    const asked = text(linesOf(ap('askWithdrawn', { reason: 'timeout' })));
    assert.ok(asked.includes(t('f.ans.withdrawn')) && asked.includes(t('f.ans.kind.question')), asked);
    assert.ok(text(linesOf(ap('askWithdrawn', { headless: true }))).includes(t('f.ans.withdrawn.headless')));
    const expired = text(linesOf(ap('expired', { apKind: 'plan' })));
    assert.ok(expired.includes(t('f.ap.expired')) && expired.includes(t('f.ans.kind.plan')), expired);
    assert.ok(text(linesOf(ap('expired', { headless: true }))).includes(t('f.ap.expired.headless')));
  });

  test(`an answer request in a headless session never says the terminal asks (${lang}, F4, F6, H8)`, () => {
    setLang(lang);
    const ap = (step, extra = {}) => ({ kind: 'approval', sid: 'x', aid: 'ans_1', step, by: 'page', reason: null, rule: null, head: 'Which colour?', ts: T, at: 0, apKind: 'question', headless: true, ...extra });
    // Unwatched: a permission check nobody answered in -p was denied; a question or a plan names no terminal.
    const perm = text(linesOf(ap('unwatched', { apKind: 'permission', aid: null, head: null, by: null })));
    assert.ok(perm.includes(t('flow.ap.withdrawn.headless')) && perm.includes(t('f.ap.why.unwatched')) && !perm.includes(t('f.ans.unwatched')), perm);
    assert.ok(styles(linesOf(ap('unwatched', { apKind: 'permission' }))).includes('red'));
    for (const apKind of ['question', 'plan']) {
      const said = text(linesOf(ap('unwatched', { apKind, aid: null, head: null, by: null })));
      assert.ok(said.includes(t('f.ans.unwatched.page.headless')) && !said.includes(t('f.ans.unwatched')), said);
      // Sent back: to a session with no terminal to ask.
      const back = text(linesOf(ap('handback', { apKind })));
      assert.ok(back.includes(t('f.ans.handback.headless')) && back.includes('page') && !back.includes(t('f.ans.handback')), back);
    }
    // Not headless: as it was.
    assert.ok(text(linesOf(ap('handback', { headless: false }))).includes(t('f.ans.handback')));
    assert.ok(text(linesOf(ap('unwatched', { headless: false }))).includes(t('f.ans.unwatched.page')), 'a question: no page watched (F4)');
    assert.ok(text(linesOf(ap('unwatched', { apKind: 'permission', headless: false }))).includes(t('f.ans.unwatched')));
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

test('viewOf hands the feed the hook\'s last Answered line, as the index\'s detail carries it (hook.lastAnswered, D91); none when there is none', () => {
  const lastAnswered = { n: 2, id: null, kind: 'question', outcome: 'unwatched', ts: T };
  assert.deepEqual(viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] }, hook: { count: 3, lastAnswered } }).answered, lastAnswered);
  for (const hook of [undefined, null, { count: 3 }]) assert.equal(viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] }, hook }).answered, null);
  // The index's own list of the lines it folded is not this field: a list is no line.
  assert.equal(viewOf({ id: 'x', status: { state: 'working' }, story: { turns: [] }, hook: { answered: [lastAnswered] } }).answered, null);
});

test('a turn\'s end line says a report only of a turn that left one, and once that it left none', () => {
  const end = (over = {}) => ({ kind: 'end', sid: 'x', turn: 1, ts: T, state: 'done', report: null, failed: false, yourTurn: false, stats: {}, ms: null, evidence: null, at: 1, ...over });
  const says = { ko: ['◆ 보고  고쳤습니다.', '◆ 보고 없이 끝났습니다', '◆ 중단됨  보고 없이 끝났습니다'], en: ['◆ Report  고쳤습니다.', '◆ Ended without a report', '◆ interrupted  Ended without a report'] };
  for (const [lang, want] of Object.entries(says)) {
    setLang(lang);
    const said = [end({ report: '고쳤습니다.' }), end(), end({ state: 'interrupted' })].map((beat) => text(linesOf(beat)).split('\n')[0].replace(/^\S+ /, ''));
    assert.deepEqual(said, want);
  }
  setLang('ko');
});

// The seam with the answer server (P7a, same wave), through the index's detail rather than a detail built by hand: the
// hook writes an `Answered` line `unwatched` when nobody watched the tower, the desk keeps no record of it (design-answer
// §3.5), and the watch says it went to the terminal only if the detail carries the line. Once the answer server is in
// the tree this needs its detail's `hook.lastAnswered` ({n, id, kind, outcome, ts}: the last line the index folded) —
// and the detail's signature to move with it, so a look sees the change.
test('the watch tells a request that went to the terminal unwatched from the index\'s detail (hook.lastAnswered, D91)', async (t) => {
  if (typeof Desk.prototype.settleElsewhere !== 'function') { t.skip('the answer server (P7a) is not in this tree'); return; }
  const SID = '66666666-aaaa-4bbb-8ccc-000000000006';
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.writeFileSync(state.configFile(), JSON.stringify({ answer: { questions: true, plans: true, permissions: true, timeoutSec: 30 } }));
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app', start: Date.now() - 10_000 }).prompt('go').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  const index = new Index({ roots: [root], state, desk: new Desk({ state }), isAlive: () => true });
  await index.scan();
  const mem = newMemory();
  observe(mem, viewOf(await index.detail(SID)));
  const sig = index.signature(index.entries.get(SID));
  state.appendEvent(SID, { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id: null, outcome: 'unwatched', towerPid: null, towerPort: null, towerHost: null, towerNonce: null });
  await index.touch(SID);
  const d = await index.detail(SID);
  assert.deepEqual([d.hook?.lastAnswered?.kind, d.hook?.lastAnswered?.outcome, d.hook?.lastAnswered?.id], ['permission', 'unwatched', null], 'the detail carries the hook\'s last Answered line');
  assert.notEqual(index.signature(index.entries.get(SID)), sig, 'and a look sees it change');
  const beats = observe(mem, viewOf(d)).filter((b) => b.kind === 'approval');
  assert.deepEqual(beats.map((b) => [b.step, b.apKind]), [['unwatched', 'permission']]);
});
