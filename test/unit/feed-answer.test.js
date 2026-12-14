// The watch's beats for answering from the tower (D91, src/core/feed.js): a question, a plan or a permission check that
// waits at the tower's band, and what became of it — answered at the tower (only once the hook said it applied the
// tower's decision), answered in the terminal first, sent back to the terminal, withdrawn, a stop's — and a request that
// went to the terminal because nobody watched the tower, of which the desk keeps no record (design-answer §3.5): only the
// hook's `Answered` telemetry tells it. What became of a request is src/core/flow.js answerOutcome's word, the one the
// ledger says (D46).
//
// The answer requests are the desk's (design-answer §5.1) with the index's reading `applied`; the session's last
// `Answered` line is the index's (the detail's `hook.lastAnswered`: {n, id, kind, outcome, ts}, which src/cli/lines.js
// viewOf hands the feed as `answered`). Both are built by the answer server (P7a) in the same wave: the shapes are pinned
// here.
//
// A question's or a plan's withdrawal is a step of its own (`askWithdrawn`), and an expired request keeps the gate's
// `expired`: the away recap (src/core/fleet.js awayDigest) reads the gate's steps, and would count a headless question's
// withdrawal as a denial, which nothing says it was.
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

const T = Date.parse('2026-11-30T09:30:00.000Z');

function view(f, extra = {}) {
  const s = load(f);
  const now = s.lastTs + 1000;
  const status = inferStatus(s, { now });
  const evidence = evidenceFor(s);
  return { id: s.id, title: '결제 버그', project: 'shop-api', branch: 'main', northStar: null, status, attention: attentionFor(s, status, { now, evidence }),
    story: buildStory(s), evidence, activity: { tool: null, task: null }, context: contextInfo(s), ...extra };
}
const rec = (o) => ({ id: 'ans_1', sessionId: 's1', kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q', requestedAt: T, decision: null, note: null,
  decidedAt: null, decidedBy: null, head: 'Which colour?', ...o });
const answerBeats = (beats) => beats.filter((b) => b.kind === 'approval');
const session = () => fake().prompt('go').say('색을 정하겠습니다.').pending('AskUserQuestion', { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] });

test('a question waiting at the band is told with its kind; answered at the tower, it is told once the hook applied the answer — not before', () => {
  const f = session();
  const mem = newMemory();
  const [asked] = answerBeats(observe(mem, view(f, { approvals: [rec()] })));
  assert.deepEqual([asked.step, asked.apKind, asked.rule, asked.head], ['requested', 'question', null, 'Which colour?']);
  // Decided at the tower, and no hook has said it applied it: nothing to tell yet.
  const decided = rec({ decision: 'answer', decidedAt: T + 1, decidedBy: 'page' });
  assert.deepEqual(answerBeats(observe(mem, view(f, { approvals: [], approvalsDecided: [decided] }))), []);
  const [answered] = answerBeats(observe(mem, view(f, { approvals: [], approvalsDecided: [{ ...decided, applied: true }] })));
  assert.deepEqual([answered.step, answered.decision, answered.apKind, answered.by, answered.ts], ['tower', 'answer', 'question', 'page', T + 1]);
  assert.deepEqual(answerBeats(observe(mem, view(f, { approvals: [], approvalsDecided: [{ ...decided, applied: true }] }))), [], 'told once');
});

test('each way an answer request ends is its own step, the decision with it where the tower decided (D91)', () => {
  const f = session();
  const ended = (r, extra = {}) => {
    const mem = newMemory();
    observe(mem, view(f, { approvals: [rec({ kind: r.kind ?? 'question' })], ...extra }));
    return answerBeats(observe(mem, view(f, { approvals: [], approvalsDecided: [rec({ decidedAt: T + 1, decidedBy: 'page', ...r })], ...extra })));
  };
  const one = (r, extra) => { const beats = ended(r, extra); assert.equal(beats.length, 1, JSON.stringify(r)); return beats[0]; };
  assert.deepEqual([one({ kind: 'plan', decision: 'approve', applied: true }).step, one({ kind: 'plan', decision: 'approve', applied: true }).decision], ['tower', 'approve']);
  assert.equal(one({ kind: 'plan', decision: 'reject', applied: true, note: 'BRAVO too' }).decision, 'reject');
  const allow = one({ kind: 'permission', toolUseId: null, decision: 'allow', applied: true });
  assert.deepEqual([allow.step, allow.decision, allow.apKind], ['tower', 'allow', 'permission']);
  const deny = one({ kind: 'permission', toolUseId: null, decision: 'deny', applied: true, note: 'not that folder' });
  assert.deepEqual([deny.decision, deny.reason], ['deny', 'not that folder'], 'a denial carries the human\'s reason, as the gate\'s does');
  assert.equal(one({ decision: 'withdrawn', note: 'elsewhere' }).step, 'terminal');
  assert.equal(one({ decision: 'handback' }).step, 'handback');
  const timeout = one({ decision: 'withdrawn', note: 'timeout' });
  assert.deepEqual([timeout.step, timeout.reason], ['askWithdrawn', 'timeout'], 'a question\'s withdrawal: its own step');
  assert.deepEqual([one({ kind: 'plan', decision: 'withdrawn', note: 'error' }).step], ['askWithdrawn']);
  const permTimeout = one({ kind: 'permission', toolUseId: null, decision: 'withdrawn', note: 'timeout' });
  assert.deepEqual([permTimeout.step, permTimeout.reason], ['withdrawn', 'timeout'], 'a permission check\'s: the gate\'s step, as it ends the same way');
  assert.deepEqual([one({ decision: 'expired' }).step, one({ decision: 'expired' }).reason], ['expired', null], 'expired: the gate\'s step, kept apart from a withdrawal');
  assert.deepEqual([one({ decision: 'deny', note: 'stopped', stopped: true }).step, one({ decision: 'deny', note: 'stopped', stopped: true }).reason], ['stopped', null]);
  // A headless session's: it says so (a permission check handed back there ended as a denial, H8).
  assert.equal(one({ kind: 'permission', decision: 'withdrawn', note: 'timeout' }, { headless: true }).headless, true);
  assert.equal(Object.hasOwn(one({ decision: 'withdrawn', note: 'timeout' }), 'headless'), false);
  // A record of a shape not known: nothing.
  assert.deepEqual(ended({ decision: 'allow', applied: true }), []);
});

test('the away recap counts an answer request\'s end as what it was: a headless permission check withdrawn was denied, a question was not (F7)', () => {
  const f = session();
  const since = T - 60_000;
  const beatsOf = (r, headless) => {
    const mem = newMemory();
    const extra = headless ? { headless: true } : {};
    observe(mem, view(f, { approvals: [rec({ kind: r.kind ?? 'question' })], ...extra }));
    return answerBeats(observe(mem, view(f, { approvals: [], approvalsDecided: [rec({ decidedAt: T + 1, decidedBy: 'page', ...r })], ...extra })));
  };
  // [denied, ended, withdrawn] of the approvals, and [handed to the terminal, ended headless] of the questions and plans (K4).
  const away = (r, headless) => { const d = awayDigest(beatsOf(r, headless), { since }); return [d.denied, d.ended, d.withdrawn, d.asks, d.asksEnded]; };
  // A headless question or plan withdrawn: no denial is claimed; it ended with no terminal to ask — a question or a plan,
  // not an approval (K4, P7b N1).
  assert.deepEqual(away({ decision: 'withdrawn', note: 'timeout' }, true), [0, 0, 0, 0, 1], 'a headless question withdrawn: no denial is claimed');
  assert.deepEqual(away({ kind: 'plan', decision: 'withdrawn', note: 'timeout' }, true), [0, 0, 0, 0, 1]);
  assert.deepEqual(away({ decision: 'withdrawn', note: 'timeout' }, false), [0, 0, 0, 1, 0], 'not headless: the terminal asks it');
  assert.deepEqual(away({ kind: 'permission', toolUseId: null, decision: 'withdrawn', note: 'timeout' }, true), [1, 0, 0, 0, 0], 'a headless permission check unanswered is denied (-p)');
  assert.deepEqual(away({ kind: 'permission', toolUseId: null, decision: 'withdrawn', note: 'timeout' }, false), [0, 0, 1, 0, 0]);
  assert.deepEqual(away({ decision: 'expired' }, true), [0, 0, 0, 0, 1], 'a question expired headless: ended, not known whether as a denial');
  assert.deepEqual(away({ kind: 'permission', toolUseId: null, decision: 'expired' }, true), [0, 1, 0, 0, 0], 'a permission check expired headless: as the gate\'s');
});

test('a first look tells an answer request still waiting; one already settled is history', () => {
  const f = session();
  const beats = answerBeats(observe(newMemory(), view(f, { approvals: [rec({ id: 'ans_2' })], approvalsDecided: [rec({ decision: 'answer', applied: true, decidedAt: T })] })));
  assert.deepEqual(beats.map((b) => [b.aid, b.step]), [['ans_2', 'requested']]);
});

test('a request that went to the terminal because nobody watched the tower is told from the hook\'s Answered line: once, and never at a first look', () => {
  const f = session();
  const mem = newMemory();
  const line = (o) => ({ id: null, kind: 'question', outcome: 'unwatched', ts: T, ...o });
  assert.deepEqual(answerBeats(observe(mem, view(f, { answered: line() }))), [], 'what the hook said before the first look is history');
  assert.deepEqual(answerBeats(observe(mem, view(f, { answered: line() }))), []);
  const [told] = answerBeats(observe(mem, view(f, { answered: line({ kind: 'plan', ts: T + 5 }) })));
  assert.deepEqual([told.step, told.apKind, told.ts], ['unwatched', 'plan', T + 5]);
  assert.deepEqual(answerBeats(observe(mem, view(f, { answered: line({ kind: 'plan', ts: T + 5 }) }))), [], 'told once');
  // Any other word of the hook's is told by the desk's record, or not at all (the tower had no record to show).
  for (const outcome of ['answer', 'withdrawn', 'off', 'no_tower', 'mismatch', 'timeout']) {
    assert.deepEqual(answerBeats(observe(mem, view(f, { answered: line({ outcome, ts: T + 10 + outcome.length }) }))), [], outcome);
  }
  // A line of a shape not known: nothing, and no throw.
  for (const bad of [null, 'x', { outcome: 'unwatched' }, line({ kind: 'gate', ts: T + 99 })]) assert.deepEqual(answerBeats(observe(mem, view(f, { answered: bad }))), []);
  // Two lines of one millisecond, told apart by the index's count of them.
  const [first] = answerBeats(observe(mem, view(f, { answered: line({ n: 7, ts: T + 200 }) })));
  const [second] = answerBeats(observe(mem, view(f, { answered: line({ n: 8, ts: T + 200 }) })));
  assert.deepEqual([first?.step, second?.step], ['unwatched', 'unwatched']);
});

test('a request unwatched in a headless session says so: no terminal asked it (F4)', () => {
  const f = session();
  const mem = newMemory();
  const line = (o) => ({ n: 1, id: null, kind: 'permission', outcome: 'unwatched', ts: T, ...o });
  observe(mem, view(f, { headless: true }));
  const [told] = answerBeats(observe(mem, view(f, { headless: true, answered: line() })));
  assert.deepEqual([told.step, told.apKind, told.headless], ['unwatched', 'permission', true]);
  const [plain] = answerBeats(observe(mem, view(f, { answered: line({ n: 2, ts: T + 1 }) })));
  assert.equal(Object.hasOwn(plain, 'headless'), false);
});

test('with answering off nothing of it is in the view, and the feed says what it said before', () => {
  const f = session();
  const gate = { id: 'apr_1', decision: null, requestedAt: T, rule: 'rm-rf', command: 'rm -rf ./build' };
  const mem = newMemory();
  const [asked] = answerBeats(observe(mem, view(f, { approvals: [gate] })));
  assert.deepEqual(Object.keys(asked).sort(), ['aid', 'at', 'by', 'head', 'kind', 'reason', 'rule', 'sid', 'step', 'ts']);
  const [allowed] = answerBeats(observe(mem, view(f, { approvals: [], approvalsDecided: [{ ...gate, decision: 'allow', decidedAt: T + 1, decidedBy: 'human', applied: true }] })));
  assert.deepEqual(allowed.step, 'allowed');
  assert.equal(Object.hasOwn(allowed, 'apKind'), false);
});
