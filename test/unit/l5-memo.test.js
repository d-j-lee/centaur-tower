// D68: what the index builds from a session that the clock does not change — its story, its subagents' work, its
// evidence, its sorted file list — is built once per revision of the transcripts it reads, and handed out again until one
// moves. What reads the clock (the status, the attention, the jobs, the desk) is worked out on every look. Counted by
// the index's own build counts and by identity, never by milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index, STORIES_KEPT } from '../../src/store/index.js';
import { FOLLOW_MAX } from '../../src/cli/cockpit/app.js';

const MIN = 60_000;

async function indexOf(sessions, clock) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'), clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  return { index, root };
}
const fileOf = (root, f) => path.join(root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
const agentFileOf = (root, f, a) => path.join(root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${a.agentId}.jsonl`);
const progress = (f, t) => `${JSON.stringify({ type: 'progress', timestamp: new Date(t).toISOString(), sessionId: f.id })}\n`;

function working() {
  return fake().prompt('결제 고쳐줘').tool('Edit', { file_path: '/work/shop-api/pay.js', old_string: 'a', new_string: 'b' })
    .tool('Edit', { file_path: '/work/shop-api/ledger.js', old_string: 'a', new_string: 'b' })
    .agent({ type: 'general-purpose', description: 'test it', build: (a) => a.tool('Bash', { command: 'npm test' }, { text: '3 passing' }).end('통과') })
    .say('이어서 고칩니다.');
}

test('two details with nothing new share one story, one evidence and one file list; the overview builds nothing again', async () => {
  const f = working();
  let t = f.clock + MIN;
  const { index } = await indexOf([f], () => t);
  const d1 = await index.detail(f.id);
  const d2 = await index.detail(f.id);
  assert.equal(d2.story, d1.story, 'the same story');
  assert.equal(d2.evidenceDetail, d1.evidenceDetail, 'the same evidence');
  assert.equal(d2.files, d1.files, 'the same sorted files');
  for (let i = 0; i < 5; i += 1) index.overview();
  assert.deepEqual(index.builds, { story: 1, work: 1, evidence: 1, files: 1, since: 1 });
  t += 10 * MIN;
  await index.detail(f.id);
  assert.deepEqual(index.builds, { story: 1, work: 1, evidence: 1, files: 1, since: 1 }, 'the clock moving builds nothing');
});

test('a new line in the transcript builds the story again; a subagent\'s new line builds its work and the evidence, not the story', async () => {
  const f = working();
  const t = f.clock + MIN;
  const { index, root } = await indexOf([f], () => t);
  const d1 = await index.detail(f.id);
  fs.appendFileSync(fileOf(root, f), progress(f, f.clock + 1000));
  await index.scan();
  const d2 = await index.detail(f.id);
  assert.notEqual(d2.story, d1.story);
  assert.deepEqual(index.builds, { story: 2, work: 2, evidence: 2, files: 2, since: 2 });
  fs.appendFileSync(agentFileOf(root, f, f.agents[0]), progress(f, f.clock + 2000));
  await index.scan();
  const d3 = await index.detail(f.id);
  assert.equal(d3.story, d2.story, 'the main transcript did not move');
  assert.notEqual(d3.evidenceDetail, d2.evidenceDetail);
  assert.deepEqual(index.builds, { story: 2, work: 3, evidence: 3, files: 2, since: 3 });
});

test('the status and the attention follow the clock while nothing is built again', async () => {
  const f = fake().prompt('go').say('running').pending('Bash', { command: 'sleep 1000' });
  let t = f.clock + MIN;
  const { index } = await indexOf([f], () => t);
  const before = index.overview().sessions[0];
  t = f.clock + 20 * MIN;
  const after = index.overview().sessions[0];
  assert.deepEqual([before.status.state, after.status.state, after.status.reason], ['working', 'needs_you', 'maybe_blocked']);
  assert.deepEqual(index.builds, { story: 0, work: 0, evidence: 1, files: 0, since: 1 }, 'the row reads no story and no file list; one evidence and one since for both looks');
});

test('a transcript read again from its start is a new session: nothing of the old one is handed out, whatever its revision', async () => {
  const f = fake().prompt('아주 길게 적어 둔 첫 작업의 설명입니다').say('하는 중');
  const t = f.clock + MIN;
  const { index, root } = await indexOf([f], () => t);
  const d1 = await index.detail(f.id);
  // The same number of records, fewer words: the file shrank, so it is read from the start.
  const g = fake({ id: f.id }).prompt('다른 작업').say('하는 중');
  fs.writeFileSync(fileOf(root, f), g.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  await index.scan();
  const d2 = await index.detail(f.id);
  assert.notEqual(d2.story, d1.story);
  assert.equal(d2.story.turns[0].prompt, '다른 작업');
});

// ── what is kept is bounded (A2 review): the stories and file lists of the last sessions looked at ───────────────────
test('the stories and file lists are kept for the last sessions looked at, not for every one; the timeline keeps none', async () => {
  const fleet = Array.from({ length: STORIES_KEPT + 1 }, (_, i) => fake().prompt(`작업 ${i}`).tool('Edit', { file_path: `/work/shop-api/f${i}.js`, old_string: 'a', new_string: 'b' }).end('끝'));
  const t = fleet[0].clock + MIN;
  const { index } = await indexOf(fleet, () => t);
  for (const f of fleet) await index.detail(f.id);
  assert.deepEqual([index.builds.story, index.builds.files], [STORIES_KEPT + 1, STORIES_KEPT + 1]);
  await index.detail(fleet.at(-1).id);
  assert.deepEqual([index.builds.story, index.builds.files], [STORIES_KEPT + 1, STORIES_KEPT + 1], 'the last one looked at is kept');
  await index.detail(fleet[0].id);
  assert.deepEqual([index.builds.story, index.builds.files], [STORIES_KEPT + 2, STORIES_KEPT + 2], 'the first one was let go, and is built again');
  // fleet[1] is the one let go now. The timeline reads every story: it builds that one and keeps it not, nor lets go another.
  index.timeline(0);
  assert.equal(index.builds.story, STORIES_KEPT + 3);
  await index.detail(fleet[0].id);
  assert.equal(index.builds.story, STORIES_KEPT + 3, 'what a detail kept stays kept');
  await index.detail(fleet[1].id);
  assert.equal(index.builds.story, STORIES_KEPT + 4, 'what the timeline built was not kept');
});

test('a cockpit that follows its most sessions and the page that shows one more look again and build no story again (A2 confirm)', async () => {
  // The in-process cockpit shares the tower's index: FOLLOW_MAX sessions and the focused one, each detail read again when
  // its row changes or while a subagent in it works; the page looks at a session of its own. Kept for fewer, a round of
  // the cockpit's reads let the page's story go.
  const fleet = Array.from({ length: FOLLOW_MAX + 2 }, (_, i) => fake().prompt(`작업 ${i}`).end('끝'));
  const t = fleet[0].clock + MIN;
  const { index } = await indexOf(fleet, () => t);
  for (const f of fleet) await index.detail(f.id);
  const built = index.builds.story;
  assert.equal(built, FOLLOW_MAX + 2);
  for (let look = 0; look < 3; look += 1) for (const f of fleet) await index.detail(f.id);
  assert.equal(index.builds.story, built, 'three more looks at all of them build none');
});

// ── the row's since (A2 review): the evidence then is worked out once per revision and baseline, not on every look ───
test('the row\'s since is worked out once per revision, baseline and run ending: the overview and the detail share it, the clock alone moves none', async () => {
  const f = working();
  let t = f.clock + MIN;
  const { index } = await indexOf([f], () => t);
  for (let i = 0; i < 3; i += 1) index.overview();
  const d = await index.detail(f.id);
  assert.equal(index.builds.since, 1);
  assert.equal(d.since, index.overview().sessions[0].since, 'one since for the row and the detail');
  t += 10 * MIN;
  index.overview();
  assert.equal(index.builds.since, 1, 'the clock moving builds nothing');
  index.markSeen(f.id);
  index.overview();
  assert.equal(index.builds.since, 2, 'the human looked: a new baseline, worked out again');
});
