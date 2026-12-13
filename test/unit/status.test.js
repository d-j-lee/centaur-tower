import test from 'node:test';
import assert from 'node:assert/strict';
import { T0, fake, load } from '../helpers.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { contextInfo } from '../../src/core/metrics.js';

const MIN = 60_000;
const done = () => load(fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다. 확인 부탁드립니다.'));
const running = () => load(fake().prompt('go').pending('Bash', { command: 'npm run build' }));
const at = (s, ms) => s.lastTs + ms;

test('a pending question means the human is needed, whatever else is known', () => {
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  const st = inferStatus(s, { now: at(s, 5 * MIN), registry: { alive: true, status: 'busy' } });
  assert.deepEqual([st.state, st.reason, st.basis], ['needs_you', 'question', 'observed']);
  assert.equal(inferStatus(load(fake().prompt('go').pending('ExitPlanMode', { plan: 'p' })), { now: 0 }).reason, 'plan');
});

test('the live registry is trusted over tail heuristics', () => {
  assert.deepEqual(pick(inferStatus(done(), { now: at(done(), MIN), registry: { alive: true, status: 'busy' } })), ['working', 'busy', 'observed']);
  assert.deepEqual(pick(inferStatus(running(), { now: at(running(), MIN), registry: { alive: true, status: 'waiting', waitingFor: 'permission' } })), ['needs_you', 'waiting', 'observed']);
  assert.deepEqual(pick(inferStatus(done(), { now: at(done(), MIN), registry: { alive: true, status: 'idle' } })), ['your_turn', 'turn_done', 'observed']);
});

test('a permission prompt reported by a hook means the human is needed', () => {
  const s = running();
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook: { permissionSince: s.lastTs + 1000 } })), ['needs_you', 'permission', 'observed']);
});

test('once the registry says the session is busy again, an old permission flag is not believed — but only if the registry moved after the prompt opened', () => {
  const s = running();
  const asked = s.lastTs + 1000;
  const st = (registry) => inferStatus(s, { now: at(s, 9 * MIN), hook: { permissionSince: asked }, registry: { alive: true, ...registry }, registryKnown: true });
  // The registry file is rewritten only when its status changes: written after the prompt, it knows the prompt was answered.
  assert.deepEqual(pick(st({ status: 'busy', updatedAt: asked + 1 })), ['working', 'busy', 'observed']);
  assert.deepEqual(pick(st({ status: 'idle', updatedAt: asked + 1 })), ['your_turn', 'turn_done', 'observed']);
  // Written before the prompt (or at the same instant, or with no time at all), "busy" is older news than the prompt.
  for (const updatedAt of [asked - 60_000, asked, undefined]) {
    assert.deepEqual(pick(st({ status: 'busy', updatedAt })), ['needs_you', 'permission', 'observed'], `busy, registry written at ${updatedAt}`);
    assert.deepEqual(pick(st({ status: 'idle', updatedAt })), ['needs_you', 'permission', 'observed'], `idle, registry written at ${updatedAt}`);
  }
  assert.equal(st({ status: 'busy', updatedAt: asked - 60_000 }).since, asked);
});

test('without a registry, a fresh open tail is working and a finished turn is yours', () => {
  const r = running();
  assert.deepEqual(pick(inferStatus(r, { now: at(r, 30_000) })), ['working', 'recent_activity', 'inferred']);
  const d = done();
  assert.deepEqual(pick(inferStatus(d, { now: at(d, 30 * MIN) })), ['your_turn', 'turn_done', 'inferred']);
});

test('a tool call that never returned is flagged as possibly blocked when liveness is unknown', () => {
  const r = running();
  assert.deepEqual(pick(inferStatus(r, { now: at(r, 20 * MIN) })), ['needs_you', 'maybe_blocked', 'inferred']);
});

test('an open tail whose process is known to be gone is an interrupted, idle session', () => {
  const r = running();
  assert.deepEqual(pick(inferStatus(r, { now: at(r, 20 * MIN), registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
});

test('a finished turn goes idle once reviewed with no live process, or when it is old', () => {
  const d = done();
  assert.deepEqual(pick(inferStatus(d, { now: at(d, 30 * MIN), seenTs: d.lastTs, registryKnown: true, registry: null })), ['idle', 'reviewed', 'observed']);
  assert.deepEqual(pick(inferStatus(d, { now: at(d, 30 * 60 * MIN) })), ['idle', 'parked', 'inferred']);
});

test('context usage is reported against an assumed window that widens when exceeded', () => {
  const s = done();
  s.usage.context = 150_000; s.usage.contextPeak = 150_000;
  assert.deepEqual(contextInfo(s), { tokens: 150_000, window: 200_000, pct: 75, windowInferred: true });
  s.usage.contextPeak = 420_000; s.usage.context = 420_000;
  assert.deepEqual(contextInfo(s), { tokens: 420_000, window: 1_000_000, pct: 42, windowInferred: true });
});

test('attention: a question outranks everything and carries the question text', () => {
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A안과 B안 중 무엇으로 갈까요?' }] }));
  const sig = attentionFor(s, inferStatus(s, { now: at(s, MIN) }), { now: at(s, MIN) });
  assert.deepEqual([sig[0].code, sig[0].level, sig[0].text], ['question', 3, 'A안과 B안 중 무엇으로 갈까요?']);
});

test('attention: an unseen finished turn asks for review, a seen one does not', () => {
  const s = done();
  const ctx = { now: at(s, MIN) };
  const unseen = attentionFor(s, inferStatus(s, ctx), ctx);
  assert.deepEqual(unseen.map((x) => x.code), ['review']);
  assert.equal(unseen[0].text, '끝났습니다. 확인 부탁드립니다.', 'the review excerpt keeps the whole first line');
  const seen = { ...ctx, seenTs: s.lastTs };
  assert.deepEqual(attentionFor(s, inferStatus(s, seen), seen).map((x) => x.code), []);
});

test('attention: three failures in a row on a live session is an error loop', () => {
  const f = fake().prompt('go');
  for (let i = 0; i < 3; i += 1) f.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  f.pending('Bash', { command: 'npm test' });
  const s = load(f);
  const ctx = { now: at(s, 10_000) };
  assert.ok(attentionFor(s, inferStatus(s, ctx), ctx).some((x) => x.code === 'error_loop' && x.level === 2));
});

test('attention: high context is flagged on live sessions only', () => {
  const s = running();
  s.usage.context = 170_000; s.usage.contextPeak = 170_000;
  const ctx = { now: at(s, 10_000) };
  assert.ok(attentionFor(s, inferStatus(s, ctx), ctx).some((x) => x.code === 'context_high' && x.level === 1));
  const old = { now: at(s, 40 * 60 * MIN), registryKnown: true, registry: null };
  assert.ok(!attentionFor(s, inferStatus(s, old), old).some((x) => x.code === 'context_high'));
});

test('attention: finished work with edits but no check is marked unverified', () => {
  const s = load(fake().prompt('go').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }).end('수정했습니다'));
  const ctx = { now: at(s, MIN) };
  assert.deepEqual(attentionFor(s, inferStatus(s, ctx), ctx).map((x) => x.code), ['review', 'unverified']);
});

test('a question nobody can answer any more is not waiting for you', () => {
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 20 * 24 * 60 * MIN), registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 20 * 24 * 60 * MIN) })), ['idle', 'abandoned', 'inferred']);
});

test('an idle process is your turn even if the transcript tail looks open', () => {
  const s = running();
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 3 * 60 * MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'turn_done', 'observed']);
});

test('a finished turn with background agents still running is still working', () => {
  const s = done();
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), backgroundRunning: 1 })), ['working', 'background', 'inferred']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), backgroundRunning: 1, registryKnown: true, registry: null }))[0], 'your_turn');
});

test('a bumped file mtime does not make an old open tail look blocked', () => {
  const s = running();
  const threeDays = 3 * 24 * 60 * MIN;
  assert.deepEqual(pick(inferStatus(s, { now: at(s, threeDays), mtime: s.lastTs + threeDays - MIN })), ['idle', 'abandoned', 'inferred']);
});

test('a turn that died on an API error is flagged above an ordinary report', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  const s = load(f);
  const ctx = { now: at(s, MIN) };
  const st = inferStatus(s, ctx);
  assert.deepEqual(pick(st), ['your_turn', 'turn_failed', 'inferred']);
  const [top] = attentionFor(s, st, ctx);
  assert.deepEqual([top.code, top.level, top.text], ['turn_failed', 2, 'API Error: 529 Overloaded']);
});

test('attention: a failing check outranks the report that claims success', () => {
  const s = load(fake().prompt('go').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).end('모든 작업을 완료했고 테스트도 통과합니다.'));
  const ctx = { now: at(s, MIN) };
  assert.deepEqual(attentionFor(s, inferStatus(s, ctx), ctx).map((x) => [x.code, x.level]), [['failing', 2], ['review', 1]]);
});

test('context: what another session of the same model used says nothing about this session\'s window', () => {
  const s = done();
  s.usage.context = 190_000; s.usage.contextPeak = 190_000;
  assert.equal(contextInfo(s).pct, 95);
  // Another session may have been given a larger window: this one, at 95% of 200k, must not read 19% of a million.
  assert.deepEqual(contextInfo(s, { modelPeak: 368_000 }), { tokens: 190_000, window: 200_000, pct: 95, windowInferred: true });
});

function pick(st) { return [st.state, st.reason, st.basis]; }

// ── stage 3: a rate limit, a request's own time, headless sessions ────────────────────────────────────────────────────────────
test('a turn the API stopped for a rate limit waits for the limit, not for the human to fix an error', () => {
  const resetsAt = Date.parse('2026-11-30T21:00:00.000Z');
  const s = load(fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).rateLimited('seven_day', resetsAt));
  const st = inferStatus(s, { now: at(s, MIN) });
  assert.deepEqual(st, { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: s.lastTs, until: resetsAt });
  // An idle process says the same; the transcript says why.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'rate_limited', 'observed']);
  // Any other API error is still a failed turn; a turn that went through after the limit is an ordinary one.
  const f = fake().prompt('go');
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  assert.equal(inferStatus(load(f), { now: at(load(f), MIN) }).reason, 'turn_failed');
  const later = load(fake().prompt('go').rateLimited('seven_day', resetsAt).tick(MIN).prompt('again').end('done'));
  assert.deepEqual(pick(inferStatus(later, { now: at(later, MIN) })), ['your_turn', 'turn_done', 'inferred']);
  assert.equal(inferStatus(later, { now: at(later, MIN) }).until, undefined);
});

test('a pending approval waits since the request was made, not since the main transcript last moved (CORE-1)', () => {
  const s = load(fake().prompt('go').agent({ type: 'general-purpose', description: 'work', running: true, build: (sub) => sub.say('working') }));
  const requestedAt = s.lastTs + 90 * MIN;
  const st = inferStatus(s, { now: requestedAt + 1000, approvals: 1, approvalSince: requestedAt });
  assert.deepEqual([st.state, st.reason, st.basis, st.since], ['needs_you', 'approval', 'observed', requestedAt]);
  // A caller that knows no request time keeps the transcript's.
  assert.equal(inferStatus(s, { now: requestedAt, approvals: 1 }).since, s.lastTs);
  assert.equal(inferStatus(s, { now: requestedAt, approvals: 1, approvalSince: 'soon' }).since, s.lastTs);
});

test('a claude -p session that finished and whose process is gone rests: nobody sits at it to take a turn', () => {
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().headless().prompt('run the audit').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('Audit done.'));
  assert.equal(s.headless, true);
  assert.deepEqual(inferStatus(s, { now: at(s, MIN), ...gone }), { state: 'idle', reason: 'headless_done', basis: 'observed', since: s.lastTs });
  // While its process runs, or nothing says whether it does, it is an ordinary finished turn.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'turn_done', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN) })), ['your_turn', 'turn_done', 'inferred']);
  // A hook that saw it end says so too.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook: { endedAt: s.lastTs } })), ['idle', 'headless_done', 'observed']);
  // Resumed at a terminal afterwards: somebody sits at it.
  const resumed = load(fake().headless().prompt('run the audit').end('Audit done.').headless(false).prompt('now fix what it found').end('Fixed.'));
  assert.deepEqual(pick(inferStatus(resumed, { now: at(resumed, MIN), ...gone })), ['your_turn', 'turn_done', 'observed']);
});

test('a headless session with a pending approval reads needs_you: what waits on the human never rests', () => {
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().headless().prompt('clean up').pending('Bash', { command: 'rm -rf ./build' }));
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), approvals: 1, approvalSince: s.lastTs, ...gone })), ['needs_you', 'approval', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), approvals: 1, approvalSince: s.lastTs, registry: { alive: true, status: 'busy' }, registryKnown: true })), ['needs_you', 'approval', 'observed']);
  // A permission prompt its live process waits on is needs_you as well.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'waiting' }, registryKnown: true })), ['needs_you', 'waiting', 'observed']);
});

test('a claude -p run that failed or hit a rate limit is not done: only a turn that finished cleanly rests', () => {
  const gone = { registryKnown: true, registry: null };
  // Ended on an API error, nobody there: the scripted run failed, and that is the human's to know.
  const f = fake().headless().prompt('nightly audit');
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'e', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 500' }] } });
  const failed = load(f);
  assert.equal(failed.headless, true);
  assert.deepEqual(pick(inferStatus(failed, { now: at(failed, MIN), ...gone })), ['your_turn', 'turn_failed', 'observed']);
  // Stopped by a rate limit: it waits for the limit, and says until when.
  const resetsAt = T0 + 3_600_000;
  const limited = load(fake().headless().prompt('nightly audit').rateLimited('seven_day', resetsAt));
  assert.deepEqual(inferStatus(limited, { now: at(limited, MIN), ...gone }), { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: limited.lastTs, until: resetsAt });
  // After the limit lifted it is still a run that did not finish.
  assert.deepEqual(pick(inferStatus(limited, { now: resetsAt + MIN, ...gone })), ['your_turn', 'turn_failed', 'observed']);
});

test('a rate limit that has lifted waits no more: the turn it stopped is a failed one, the human\'s to take up', () => {
  const resetsAt = T0 + 3_600_000;
  const s = load(fake().prompt('go').rateLimited('seven_day', resetsAt));
  assert.equal(inferStatus(s, { now: resetsAt - 1 }).reason, 'rate_limited');
  const lifted = inferStatus(s, { now: resetsAt });
  assert.deepEqual(pick(lifted), ['your_turn', 'turn_failed', 'inferred']);
  assert.equal(lifted.until, undefined, 'no reset time that has passed is shown');
  assert.deepEqual(pick(inferStatus(s, { now: resetsAt + 4 * 3_600_000, registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'turn_failed', 'observed']);
  // A stop that does not say when it lifts waits until a later turn says otherwise.
  const unknown = load(fake().prompt('go').rateLimited('seven_day', Number.NaN));
  assert.equal(unknown.rateLimit.resetsAt, null);
  assert.deepEqual([inferStatus(unknown, { now: at(unknown, 4 * 3_600_000) }).reason, inferStatus(unknown, { now: at(unknown, 4 * 3_600_000) }).until], ['rate_limited', null]);
});

test('a rate-limit stop rests 12 hours after its limit lifts, not after its last record: a weekly limit days away stays the human\'s', () => {
  const H = 3_600_000;
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().prompt('go').rateLimited('seven_day', T0 + 72 * H));
  const resetsAt = s.rateLimit.resetsAt;
  const waiting = { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: s.lastTs, until: resetsAt };
  assert.deepEqual(inferStatus(s, { now: at(s, 30 * H) }), waiting);
  assert.deepEqual(inferStatus(s, { now: at(s, 30 * H), ...gone }), waiting, 'with the process gone too');
  assert.deepEqual(inferStatus(s, { now: at(s, 30 * H), hook: { endedAt: s.lastTs + 1 } }), waiting, 'and with the hook having seen it end');
  assert.deepEqual(attentionFor(s, inferStatus(s, { now: at(s, 30 * H) }), { now: at(s, 30 * H) }).map((a) => a.code), ['rate_limited', 'review']);
  // Once it has lifted it is a failed turn for twelve hours, then it rests like any other.
  assert.deepEqual(pick(inferStatus(s, { now: resetsAt + H, ...gone })), ['your_turn', 'turn_failed', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: resetsAt + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
  // A stop that does not say when it lifts rests twelve hours after its record, as any finished turn does.
  const unknown = load(fake().prompt('go').rateLimited('seven_day', Number.NaN));
  assert.deepEqual(pick(inferStatus(unknown, { now: at(unknown, 12 * H) })), ['idle', 'parked', 'inferred']);
});

test('a rate-limit stop whose reset is further off than the longest period a limit covers (a monthly spend limit, 31 days) rests 12 hours after record + 31 days', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().prompt('go').rateLimited('seven_day', T0 + 365 * D));
  const month = s.rateLimit.t + 31 * D;
  assert.equal(inferStatus(s, { now: month + 12 * H - 1, ...gone }).reason, 'rate_limited');
  assert.deepEqual(pick(inferStatus(s, { now: month + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 100 * D), ...gone })), ['idle', 'parked', 'observed'], 'not still the human\'s a hundred days on');
  // A reset further off than a week, within a month (a monthly spend limit's), is waited for: still the human's after a
  // week and twelve hours, a failed turn once it lifts, at rest twelve hours after that.
  const later = load(fake().prompt('go').rateLimited('seven_day', T0 + 20 * D));
  const lifts = later.rateLimit.resetsAt;
  assert.deepEqual(inferStatus(later, { now: later.rateLimit.t + 7 * D + 12 * H, ...gone }), { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: later.lastTs, until: lifts });
  assert.deepEqual(pick(inferStatus(later, { now: lifts + H, ...gone })), ['your_turn', 'turn_failed', 'observed']);
  assert.deepEqual(pick(inferStatus(later, { now: lifts + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
});

test('the bound on a rate-limit stop\'s reset is counted from the stop, not from a later record that leaves the stop the turn\'s end', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().prompt('go').rateLimited('seven_day', T0 + 365 * D).tick(10 * D).prLink(42));
  assert.equal(s.last.kind, 'assistant', 'the stop is still where the turn ended');
  assert.ok(s.lastTs >= s.rateLimit.t + 10 * D, 'a later record moved the last activity on');
  const month = s.rateLimit.t + 31 * D;
  assert.equal(inferStatus(s, { now: month + 12 * H - 1, ...gone }).reason, 'rate_limited');
  assert.deepEqual(pick(inferStatus(s, { now: month + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
});

// ── background work (D37) ────────────────────────────────────────────────────────────────────────────────────────────────────
test('attention: a check that failed in a session that changed nothing is check_failed — below what blocks, above the report', () => {
  const s = load(fake().prompt('테스트만 돌려봐').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).end('3개가 실패합니다.'));
  const st = inferStatus(s, { now: at(s, MIN) });
  assert.deepEqual(attentionFor(s, st, { now: at(s, MIN) }).map((a) => [a.code, a.level]), [['check_failed', 2], ['review', 1]]);
  // Reviewed, it stays: the human has not acted on it yet — the report signal goes.
  assert.deepEqual(attentionFor(s, st, { now: at(s, MIN), seenTs: s.lastTs }).map((a) => a.code), ['check_failed']);
  // While the session works, nothing is told yet.
  assert.deepEqual(attentionFor(s, inferStatus(s, { now: at(s, MIN), backgroundRunning: 1 }), { now: at(s, MIN) }).map((a) => a.code), []);
});

test('delegating: a session at work only through its subagents says so — by its tail and by a busy registry — and nothing else changes (D84)', () => {
  // The main transcript waits on a foreground Agent call; its subagent is still at it.
  const s = load(fake().prompt('리뷰해줘').agent({ type: 'reviewer', description: 'review the diff', running: true, build: (sub) => sub.say('보는 중') }));
  const tail = inferStatus(s, { now: at(s, 30_000) });
  assert.deepEqual([...pick(tail), tail.delegating], ['working', 'recent_activity', 'inferred', true]);
  // Quiet in its own transcript, but its subagent wrote a moment ago: still working, still delegating.
  const quiet = inferStatus(s, { now: at(s, 10 * MIN), agentTs: at(s, 10 * MIN) - 5_000 });
  assert.deepEqual([...pick(quiet), quiet.delegating], ['working', 'recent_activity', 'inferred', true]);
  // A live registry that says busy is the better evidence of the state; what it waits on is still its subagents.
  const busy = inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'busy' } });
  assert.deepEqual([...pick(busy), busy.delegating], ['working', 'busy', 'observed', true]);
  // A shell call open beside the agent: the session is not only delegating.
  const both = load(fake().prompt('go').agent({ type: 'reviewer', description: 'review', running: true, build: (sub) => sub.say('보는 중') }).pending('Bash', { command: 'npm test' }));
  assert.equal(inferStatus(both, { now: at(both, 30_000) }).delegating, undefined);
  assert.equal(inferStatus(both, { now: at(both, MIN), registry: { alive: true, status: 'busy' } }).delegating, undefined);
  // Nothing open, or a shell call only: no flag at all, the status as it always was.
  assert.equal(Object.hasOwn(inferStatus(running(), { now: at(running(), 30_000) }), 'delegating'), false);
  assert.equal(Object.hasOwn(inferStatus(done(), { now: at(done(), MIN), registry: { alive: true, status: 'busy' } }), 'delegating'), false);
  // Its subagent quiet too, past the window: not working any more, so not delegating either.
  const stale = inferStatus(s, { now: at(s, 20 * MIN) });
  assert.deepEqual([stale.state, stale.delegating], ['needs_you', undefined]);
});
