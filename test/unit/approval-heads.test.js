// Approvals carry the deadline the hook really waits for, who decided, and — in the overview — only a head
// of the command; a decision names how much of the command was shown and is refused if that was not all (D41).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { Desk, DeskError } from '../../src/store/desk.js';
import { deskDoor, PAGE, CONSOLE, TERMINAL, HOOK } from '../desk-door.js';

const SID = 'sess-1';

function mk() {
  const now = { t: 1_000_000 };
  const state = new State(tmpDir('centaur-approvals-'), () => now.t);
  const desk = new Desk({ state, clock: () => now.t });
  const index = { entries: new Map([[SID, {}]]), facts: () => null };
  return { now, state, desk, ...deskDoor({ desk, state, index, clock: () => now.t }) };
}
const ask = (desk, command, extra = {}) => desk.requestApproval({ sessionId: SID, tool: 'Bash', command, segment: 'git push --force', rule: 'force-push', why: '원격 이력을 덮어씁니다', cwd: '/work/app', timeoutSec: 120, ...extra });

test('a request carries its deadline (what the hook waits for) apart from when the desk gives up on it', () => {
  const { desk, now } = mk();
  const a = ask(desk, 'git push --force origin main', { timeoutSec: 90 });
  assert.deepEqual([a.requestedAt, a.deadline, a.timeoutSec, a.decidedBy], [now.t, now.t + 90_000, 90, null]);
  assert.ok(a.expiresAt > a.deadline, 'the sweep waits a little longer than the hook does, for a hook that died');
  now.t = a.deadline + 1; desk.sweep();
  assert.equal(desk.getApproval(a.id).decision, null, 'past the deadline the hook asks the terminal itself and withdraws');
  now.t = a.expiresAt + 1; desk.sweep();
  assert.deepEqual([desk.getApproval(a.id).decision, desk.getApproval(a.id).decidedBy], ['expired', null]);
});

test('heads: the first 200 characters, the length and the line count — never the rest of the command', () => {
  const { desk } = mk();
  const command = `${'echo 안전한 앞부분 && '.repeat(20)}\n${'x'.repeat(60_000 - 400)}\ngit push --force origin main`;
  const a = ask(desk, command);
  const [head] = desk.approvalHeads();
  assert.deepEqual(Object.keys(head).sort(), ['agentId', 'cwd', 'deadline', 'grants', 'head', 'id', 'length', 'lines', 'requestedAt', 'rule', 'sessionId', 'tool', 'why'].sort());
  assert.deepEqual([head.id, head.head, head.length, head.lines, head.deadline], [a.id, command.slice(0, 200), command.length, 3, a.deadline]);
  assert.ok(JSON.stringify(desk.approvalHeads()).length < 2000, 'a 60,000-character request is a small head');
  const surrogate = ask(desk, `${'a'.repeat(199)}😀 then more`);
  assert.equal(desk.approvalHeads().find((h) => h.id === surrogate.id).head, 'a'.repeat(199), 'a head never ends on half a character');
  assert.deepEqual(desk.overviewApprovals(), desk.approvalHeads(), 'the overview carries the heads: the page fetches each command whole (D41)');
  assert.ok(desk.overviewApprovals().every((x) => !('command' in x) && !('segment' in x)), 'never the command itself');
});

test('GET /api/approvals keeps today\'s shape; GET /api/approvals/:id gives the whole record', async () => {
  const e = mk();
  const a = ask(e.desk, 'git push --force origin main');
  const list = await e.call('GET', '/api/approvals', { actor: TERMINAL });
  assert.deepEqual([list.status, list.body.pending.map((x) => x.id), list.body.decided], [200, [a.id], []]);
  const one = await e.call('GET', `/api/approvals/${a.id}`, { actor: CONSOLE });
  assert.deepEqual([one.status, one.body.command, one.body.deadline], [200, 'git push --force origin main', a.deadline]);
  const none = await e.call('GET', '/api/approvals/never-asked');
  assert.deepEqual([none.status, none.body.code], [404, 'not_pending']);
  assert.equal((await e.call('GET', `/api/approvals/${a.id}`, { actor: HOOK })).status, 403);
});

test('decide: only on what was shown — the length shown must be the command\'s; the decider is the door\'s actor', async () => {
  const e = mk();
  const command = 'git push --force origin main && rm -rf /tmp/build';
  const a = ask(e.desk, command);
  const short = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow', shownLength: 20 }, actor: CONSOLE });
  assert.deepEqual([short.status, short.body.code, e.desk.getApproval(a.id).decision], [409, 'not_shown', null]);
  const beyond = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow', shownLength: 200 }, actor: CONSOLE });
  assert.deepEqual([beyond.status, beyond.body.code, e.desk.getApproval(a.id).decision], [409, 'shown_unknown', null], 'more than the command holds is not a length that was shown');
  const missing = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow' }, actor: TERMINAL });
  assert.deepEqual([missing.status, missing.body.code], [409, 'shown_unknown'], 'a terminal must say what it showed — and is told that, not that an allow needs the whole command (verify F8)');
  const denyMissing = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'deny' }, actor: TERMINAL });
  assert.deepEqual([denyMissing.status, denyMissing.body.code], [409, 'shown_unknown']);
  assert.equal((await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow', shownLength: String(command.length) }, actor: CONSOLE })).body.code, 'shown_unknown');
  const ok = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'deny', note: '메인 브랜치입니다', shownLength: command.length, decidedBy: '사장님' }, actor: CONSOLE });
  assert.deepEqual([ok.status, ok.body.decision, ok.body.note, ok.body.decidedBy], [200, 'deny', '메인 브랜치입니다', '관제 터미널']);
  const again = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow', shownLength: command.length }, actor: PAGE });
  assert.deepEqual([again.status, again.body.code, again.body.decidedBy, again.body.decision], [409, 'not_pending', '관제 터미널', 'deny'], 'decided elsewhere, by whom and which way: the terminal\'s window says it');
  assert.equal((await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow' }, actor: HOOK })).status, 403, 'a hook never decides');
  assert.equal((await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'maybe', shownLength: 1 } })).status, 400);
});

test('decide: the page says what it showed like every other actor — without the length nothing is decided', async () => {
  const e = mk();
  const a = ask(e.desk, 'npm publish');
  const missing = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow' }, actor: PAGE });
  assert.deepEqual([missing.status, missing.body.code, e.desk.getApproval(a.id).decision], [409, 'shown_unknown', null]);
  const denyMissing = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'deny' }, actor: PAGE });
  assert.deepEqual([denyMissing.status, denyMissing.body.code, e.desk.getApproval(a.id).decision], [409, 'shown_unknown', null]);
  assert.equal(e.seen.logs.length, 0, 'no exception left to log');
  const res = await e.call('POST', `/api/approvals/${a.id}`, { body: { decision: 'allow', shownLength: 'npm publish'.length }, actor: PAGE });
  assert.deepEqual([res.status, res.body.decidedBy], [200, '페이지']);
  const b = ask(e.desk, 'npm publish --tag next');
  assert.equal((await e.call('POST', `/api/approvals/${b.id}`, { body: { decision: 'allow', shownLength: 3 }, actor: PAGE })).body.code, 'not_shown', 'a length the page does send is checked');
});

test('the desk itself refuses a decision on a length that is not the command\'s', () => {
  const { desk } = mk();
  const a = ask(desk, 'git push --force');
  assert.throws(() => desk.decideApproval(a.id, 'allow', '', { by: 'x', shownLength: 3 }), (err) => err instanceof DeskError && err.code === 'not_shown');
  assert.equal(desk.decideApproval(a.id, 'allow', '', { by: '관제 터미널', shownLength: 16 }).decidedBy, '관제 터미널');
  assert.throws(() => desk.decideApproval(a.id, 'deny'), /not pending/);
  assert.throws(() => desk.decideApproval('never', 'deny'), (err) => err instanceof DeskError && err.code === 'not_pending' && err.decidedBy === undefined);
});

test('allow needs the whole command shown; deny needs what was shown, however little — a brake is never harder to pull (I4)', () => {
  const { desk } = mk();
  const long = `echo start && ${'x'.repeat(5000)} && git push --force`;
  const a = ask(desk, long);
  for (const shownLength of [0, 1, 4000, long.length - 1]) {
    assert.throws(() => desk.decideApproval(a.id, 'allow', '', { by: '관제 터미널', shownLength }), (err) => err.code === 'not_shown', String(shownLength));
  }
  for (const shownLength of [long.length + 1, -1, 1.5, '200', null, Number.NaN]) {
    assert.throws(() => desk.decideApproval(a.id, 'deny', '', { by: '관제 터미널', shownLength }), (err) => err.code === 'shown_unknown', `deny on ${String(shownLength)}`);
    assert.throws(() => desk.decideApproval(a.id, 'allow', '', { by: '관제 터미널', shownLength }), (err) => err.code === 'shown_unknown', `allow on ${String(shownLength)}`);
  }
  const denied = desk.decideApproval(a.id, 'deny', '앞부분만 봐도 아님', { by: '관제 터미널', shownLength: 4000 });
  assert.deepEqual([denied.decision, denied.decidedBy], ['deny', '관제 터미널']);
  const b = ask(desk, long);
  assert.equal(desk.decideApproval(b.id, 'allow', '', { by: '관제 터미널', shownLength: long.length }).decision, 'allow');
});

test('the journal keeps who decided and the deadline, and gives them back after a restart', () => {
  const { desk, state, now } = mk();
  const a = ask(desk, 'git push --force');
  desk.decideApproval(a.id, 'deny', '아직 아님', { by: '페이지', shownLength: 16 });
  const after = new Desk({ state, clock: () => now.t });
  const [back] = after.recentApprovals();
  assert.deepEqual([back.id, back.decision, back.decidedBy, back.deadline, back.timeoutSec], [a.id, 'deny', '페이지', a.deadline, 120]);
});

// ── the gate's request through /hook/approval ─────────────────────────────────────────────────────
test('/hook/approval: the deadline is what the hook really waits for — requestedAt + timeoutSec, never floored (security F9, verify F7)', async () => {
  const e = mk();
  const body = (extra = {}) => ({ sessionId: SID, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force', rule: 'force-push', why: '원격 이력을 덮어씁니다', cwd: '/work/app', ...extra });
  e.desk.markWatching(PAGE);
  for (const [sent, waited] of [[3, 3], [1, 1], [9, 9], [90, 90], [540, 540], [undefined, 20], [0, 20], ['x', 20], [-5, 20], [5000, 600]]) {
    const res = await e.call('POST', '/hook/approval', { body: body({ timeoutSec: sent }), actor: HOOK });
    assert.equal(res.status, 201, String(sent));
    const a = e.desk.getApproval(res.body.id);
    assert.deepEqual([a.deadline - a.requestedAt, a.timeoutSec, res.body.deadline, res.body.watching, res.body.expiresAt], [waited * 1000, waited, a.deadline, true, a.expiresAt], `timeoutSec ${String(sent)}`);
    e.desk.withdrawApproval(a.id, 'test');
  }
  const asked = await e.call('GET', '/api/approvals', { actor: CONSOLE });
  assert.equal(asked.body.pending.length, 0);
});

test('/hook/approval: the request keeps what allow does as the hook filed it (grants) — true or false; anything else is not known (null)', async () => {
  const e = mk();
  e.desk.markWatching(PAGE);
  const body = (extra) => ({ sessionId: SID, tool: 'Bash', command: 'git push --force', rule: 'force-push', timeoutSec: 30, ...extra });
  const cases = [[true, true], [false, false], [undefined, null], ['true', null], [1, null], [0, null], [null, null], [{}, null]];
  for (const [sent, kept] of cases) {
    const res = await e.call('POST', '/hook/approval', { body: body(sent === undefined ? {} : { grants: sent }), actor: HOOK });
    assert.equal(res.status, 201, String(sent));
    const { id } = res.body;
    const whole = await e.call('GET', `/api/approvals/${id}`, { actor: CONSOLE });
    const event = e.seen.broadcasts.find((b) => b.event === 'approval' && b.data.id === id)?.data;
    assert.deepEqual([e.desk.getApproval(id).grants, e.desk.approvalHeads().find((h) => h.id === id).grants, whole.body.grants, event?.grants],
      [kept, kept, kept, kept], `grants ${JSON.stringify(sent)}`);
    e.desk.withdrawApproval(id, 'test');
    assert.equal(e.desk.recentApprovals().at(-1).grants, kept, 'a decided request keeps it');
  }
  // The journal gives it back after a restart, under the same rule.
  const after = new Desk({ state: e.state, clock: () => e.now.t });
  assert.deepEqual(after.recentApprovals().map((a) => a.grants), cases.map(([, kept]) => kept));
  e.state.appendLog('approvals', { ...e.desk.recentApprovals().at(-1), id: 'odd', grants: 'yes' });
  assert.equal(new Desk({ state: e.state, clock: () => e.now.t }).recentApprovals().find((a) => a.id === 'odd').grants, null);
});

test('/hook/approval: the request keeps which tool call it is about (toolUseId), in an id\'s own form only, and is never refused for it; the journal gives it back after a restart, and an old line has none', async () => {
  const e = mk();
  e.desk.markWatching(PAGE);
  const body = { sessionId: SID, tool: 'Bash', command: 'git push --force', rule: 'force-push', timeoutSec: 30 };
  const cases = [['toolu_01AbC-9', 'toolu_01AbC-9'], ['x'.repeat(128), 'x'.repeat(128)], ['x'.repeat(129), null], ['a b', null], ['a\nb', null], ['', null], [7, null], [null, null], [['t1'], null], [undefined, null]];
  const ids = [];
  for (const [sent, kept] of cases) {
    const res = await e.call('POST', '/hook/approval', { body: sent === undefined ? body : { ...body, toolUseId: sent }, actor: HOOK });
    assert.deepEqual([res.status, res.body.watching], [201, true], String(sent));
    assert.equal(e.desk.getApproval(res.body.id).toolUseId, kept, `toolUseId ${JSON.stringify(sent)}`);
    e.desk.decideApproval(res.body.id, 'deny', '', { by: '페이지', shownLength: body.command.length });
    ids.push(res.body.id);
  }
  // Nobody watching: the request that is handed back at once names its call as well.
  e.now.t += 60_000;
  await e.call('POST', '/hook/approval', { body: { ...body, toolUseId: 'toolu_unwatched' }, actor: HOOK });
  const { inputHash, toolUseId, ...old } = e.desk.recentApprovals()[0];
  e.state.appendLog('approvals', { ...old, id: 'old-line' });
  e.state.appendLog('approvals', { ...old, id: 'odd-line', toolUseId: 'a b' });
  const after = new Desk({ state: e.state, clock: () => e.now.t });
  const back = new Map(after.recentApprovals(50).map((a) => [a.id, a.toolUseId ?? null]));
  assert.deepEqual(ids.map((id) => back.get(id)), cases.map(([, kept]) => kept));
  assert.equal(after.recentApprovals(50).find((a) => a.note === 'unwatched').toolUseId, 'toolu_unwatched');
  assert.deepEqual([back.get('old-line'), back.get('odd-line')], [null, null]);
});

test('/hook/approval: nobody watching hands the question back at once and records it; refusals as before', async () => {
  const e = mk();
  const body = { sessionId: SID, tool: 'Bash', command: 'git push --force', rule: 'force-push', timeoutSec: 30 };
  const unwatched = await e.call('POST', '/hook/approval', { body, actor: HOOK });
  assert.deepEqual([unwatched.status, unwatched.body], [200, { id: null, watching: false }]);
  assert.deepEqual(e.desk.recentApprovals().map((a) => [a.decision, a.note]), [['withdrawn', 'unwatched']]);
  e.desk.markWatching(PAGE);
  assert.deepEqual([(await e.call('POST', '/hook/approval', { body: { ...body, sessionId: 'nobody' }, actor: HOOK })).status, (await e.call('POST', '/hook/approval', { body: { ...body, sessionId: 'nobody' }, actor: HOOK })).body.code], [404, 'unknown_session']);
  assert.equal((await e.call('POST', '/hook/approval', { body: { ...body, sessionId: '../x' }, actor: HOOK })).status, 400);
  assert.equal((await e.call('POST', '/hook/approval', { body: { ...body, command: 'x'.repeat(60_001) }, actor: HOOK })).status, 413);
  assert.equal((await e.call('POST', '/hook/approval', { body: { ...body, segment: 'x'.repeat(4001) }, actor: HOOK })).status, 413);
  assert.equal((await e.call('POST', '/hook/approval', { body, actor: PAGE })).status, 403, 'only hooks file requests');
  for (let i = 0; i < 3; i += 1) assert.equal((await e.call('POST', '/hook/approval', { body, actor: HOOK })).status, 201);
  const over = await e.call('POST', '/hook/approval', { body, actor: HOOK });
  assert.deepEqual([over.status, over.body.code], [429, 'limit']);
});
