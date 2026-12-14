// The band's contracts with the tower (D91, C4): what a decision that came too late is told — the desk's 409 not_pending
// carries, besides the decision and who made it, `stopped` when a stop settled the request, the withdrawal's `note`, and
// `headless` for a request of a headless session — through the real decide route and into the page's ApiError; and the
// overview row's count of the now-items that wait for a session (`directivesNow`), which the question card says go right
// after its answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir, fake } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk, DeskError } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { routes } from '../../src/server/routes/desk.js';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
const { ApiError } = await import('../../web/js/api.js');

const SID = 'sess-1';
const T = 7_000_000;
const QUESTIONS = [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }];

function mk() {
  const state = new State(tmpDir('centaur-band-contract-'), () => T);
  return new Desk({ state, clock: () => T });
}
const question = (desk, over = {}) => desk.requestAnswer({ sessionId: SID, kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q1', input: { questions: QUESTIONS }, cwd: '/w', timeoutSec: 60, ...over });
/** The DeskError a decision on a settled request throws: its code and what else it carries. */
const refusal = (desk, id, decision) => {
  try { desk.decideApproval(id, decision, '', { by: 'page', shownLength: 0 }); } catch (err) { assert.ok(err instanceof DeskError, err.message); return { code: err.code, ...err.extra }; }
  return null;
};

class FakeHttpError extends Error {
  constructor(status, message, { close = false, ...said } = {}) { super(message); this.status = status; this.close = close; this.said = said; }
}
/** POST /api/approvals/:aid as the tower's door answers it: the real route, its refusal as the door sends it (src/server/http.js). */
async function decideRoute(desk, aid, body) {
  const route = routes().find((r) => r.name === 'approval.decide');
  const ctx = { desk, HttpError: FakeHttpError, actor: { kind: 'page', label: 'page' }, readJson: async () => body, isSafeId: () => false, changed: async () => {} };
  try { return { status: 200, body: (await route.run(ctx, { params: { aid }, headers: {} })).body }; } catch (err) {
    assert.ok(err instanceof FakeHttpError, err.stack);
    return { status: err.status, body: { error: err.message, ...err.said } };
  }
}

test('409 not_pending says how the request was settled: the decision, who, `stopped` for a stop\'s denial (C4), the withdrawal\'s note, `headless` for a headless session\'s request', () => {
  const desk = mk();
  const stopped = question(desk);
  desk.armStop(SID, { by: 'page' });
  assert.deepEqual(refusal(desk, stopped.id, 'answer'), { code: 'not_pending', decidedBy: 'page', decision: 'deny', stopped: true });
  const desk2 = mk();
  const timedOut = question(desk2, { headless: true });
  desk2.withdrawApproval(timedOut.id, 'timeout');
  assert.deepEqual(refusal(desk2, timedOut.id, 'answer'), { code: 'not_pending', decision: 'withdrawn', note: 'timeout', headless: true });
  const ended = question(desk2, { sessionId: 'sess-2', toolUseId: 'toolu_q2' });
  desk2.withdrawApproval(ended.id, 'ended');
  assert.deepEqual(refusal(desk2, ended.id, 'handback'), { code: 'not_pending', decision: 'withdrawn', note: 'ended' }, 'not headless: no flag');
  // A person's decision elsewhere: the decision and who, nothing else (no note, no stop).
  const gate = desk2.requestApproval({ sessionId: 'sess-3', tool: 'Bash', command: 'git push --force', rule: 'force-push' });
  desk2.decideApproval(gate.id, 'deny', 'not now', { by: 'cockpit', shownLength: 0 });
  assert.deepEqual(refusal(desk2, gate.id, 'allow'), { code: 'not_pending', decidedBy: 'cockpit', decision: 'deny' });
  // A withdrawal whose note is empty still says its note (an older hook's withdraw named no reason).
  const bare = desk2.requestApproval({ sessionId: 'sess-4', tool: 'Bash', command: 'rm -rf build', rule: 'recursive-delete' });
  desk2.withdrawApproval(bare.id);
  assert.deepEqual(refusal(desk2, bare.id, 'deny'), { code: 'not_pending', decision: 'withdrawn', note: '' });
});

test('the decide route sends that refusal as 409 with the code and every field, and the page\'s ApiError reads them all', async () => {
  const desk = mk();
  const a = question(desk, { headless: true });
  desk.withdrawApproval(a.id, 'ended');
  const got = await decideRoute(desk, a.id, { decision: 'answer', shownLength: 0, picks: [{ options: [0], other: null }] });
  assert.equal(got.status, 409);
  assert.deepEqual({ ...got.body, error: undefined }, { error: undefined, code: 'not_pending', decision: 'withdrawn', note: 'ended', headless: true });
  const e = new ApiError(got.status, got.body.error, got.body);
  assert.deepEqual([e.code, e.decision, e.decidedBy, e.stopped, e.note, e.headless], ['not_pending', 'withdrawn', null, false, 'ended', true]);
  const desk2 = mk();
  const s = question(desk2);
  desk2.armStop(SID, { by: 'cockpit' });
  const said = (await decideRoute(desk2, s.id, { decision: 'handback', shownLength: 0 })).body;
  const e2 = new ApiError(409, said.error, said);
  assert.deepEqual([e2.decision, e2.decidedBy, e2.stopped, e2.note, e2.headless], ['deny', 'cockpit', true, null, false]);
  // Words that are not what the field holds are not taken.
  const odd = new ApiError(409, 'x', { code: 'not_pending', note: 3, headless: 'yes' });
  assert.deepEqual([odd.note, odd.headless], [null, false]);
});

test('the overview row counts the now-items that wait for its session (directivesNow) apart from the turn-end ones: those are what go right after an answer', async () => {
  const f = fake({ cwd: '/work/shop' }).prompt('결제 고쳐줘').pending('AskUserQuestion', { questions: QUESTIONS }).live('waiting');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => T);
  const desk = new Desk({ state, clock: () => T });
  desk.queueDirective(f.id, '테스트를 먼저 돌려');
  desk.queueDirective(f.id, '린트도');
  desk.queueDirective(f.id, '끝나면 커밋', { when: 'turnEnd' });
  desk.queueDirective(f.id, '메모만', { when: 'hold' });
  const index = new Index({ roots: [root], state, desk, now: () => T, isAlive: () => true });
  await index.scan();
  const [row] = index.overview().sessions;
  assert.deepEqual([row.directivesPending, row.directivesNow], [3, 2], 'pending counts now and turn-end items; directivesNow the now-items alone');
  // One a hook already took is on its way, not waiting.
  assert.equal(desk.claim(f.id, { via: 'PostToolBatch', budget: 1 }).length, 1);
  assert.deepEqual([desk.nowWaiting(f.id), desk.pendingCount(f.id)], [1, 3]);
  assert.equal(desk.nowWaiting('nobody'), 0);
});
