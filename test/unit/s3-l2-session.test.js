// Stage 3, lane L2: the session model's title, the story's names for woken turns, and what the reducer keeps of
// the records 2.1.337 writes (the shapes themselves are pinned in measured.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { sessionTitle } from '../../src/core/session.js';
import { buildStory } from '../../src/core/story.js';

// LS-10: a 90-hour session was titled "?" while its north star named the work.
test('the title skips the prompts the north star skips: "?", "ok", a slash command', () => {
  const s = load(fake().prompt('?').end('무엇을 도와드릴까요?').prompt('/review src').end('검토했습니다.').prompt('ok').end('네.')
    .prompt('결제 모듈의 부분 환불을 고쳐줘\n자세한 내용은…').end('고쳤습니다.'));
  assert.equal(sessionTitle(s), '결제 모듈의 부분 환불을 고쳐줘');
  // With none that says what the work is, the first prompt is still better than nothing.
  assert.equal(sessionTitle(load(fake().prompt('?').end('네?').prompt('ok').end('네.'))), '?');
  // A title Claude Code or the human gave it still comes first.
  assert.equal(sessionTitle(load(fake().prompt('?').title('Refunds').prompt('결제 모듈의 부분 환불을 고쳐줘').end('ok'))), 'Refunds');
  // A message typed mid-turn is not what the session was started for.
  const f = fake().prompt('?').end('네?');
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: '결제 모듈의 부분 환불도 봐줘', origin: { kind: 'human' } } });
  assert.equal(sessionTitle(load(f)), '?');
});

test('a woken turn is named for what woke it, in the story\'s plain words', () => {
  const f = fake().prompt('go').end('ok').wake('remote').end('a').wake('task', { taskId: 'w1' }).end('b').wake('task', { taskId: 'w2', status: 'failed' }).end('c')
    .wake('peer').end('d').restartDelivered([{ desc: 'x', taskId: 'w9' }]).end('e').wake('monitor', { taskId: 'bmon1', event: 'check passed' }).end('f');
  const turns = buildStory(load(f)).turns.filter((t) => !t.human);
  assert.deepEqual(turns.map((t) => [t.wake, t.prompt]), [
    ['ci_review', 'PR or CI event'], ['task_done', 'background task finished'], ['task_done', 'background task failed'],
    ['peer', 'message from another agent'], ['restart', 'container restarted'], ['monitor', 'monitor event'],
  ]);
});

test('a remote notification turn is a scheduled check-in once its ReadNotifications result says a trigger fired', () => {
  const read = (origin) => ({ text: 'read', structured: { notifications: [{ notification_id: 'n', origin, queued_at: '2026-11-30T09:00:00.000Z', content: 'x', arrived_at: '2026-11-30T09:00:00.000Z' }], remaining: 0, read_at: '2026-11-30T09:00:00.000Z' } });
  const wakes = (origin) => buildStory(load(fake().prompt('go').end('ok').wake('remote').tool('ReadNotifications', {}, read(origin)).end('done'))).turns.filter((t) => !t.human).map((t) => t.wake);
  assert.deepEqual(wakes('trigger_fire'), ['schedule']);
  assert.deepEqual(wakes('github_webhook'), ['ci_review']);
});

test('the PRs and compactions a session keeps stay bounded however many there are', () => {
  const f = fake().prompt('go');
  for (let i = 1; i <= 200; i += 1) f.prLink(i);
  for (let i = 0; i < 600; i += 1) f.compactBoundary(370_000, 60_000);
  const s = load(f.end('ok'));
  assert.equal(s.prs.length, 64);
  assert.deepEqual([s.prs[0].number, s.prs.at(-1).number], [137, 200], 'the latest ones');
  assert.equal(s.compactions.length, 512);
  assert.equal(s.counts.compactions, 600, 'the count is every one');
});
