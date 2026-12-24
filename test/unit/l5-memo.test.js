// D68: what the index builds from a session that the clock does not change — its story, its subagents' work, its
// evidence, its sorted file list — is built once per revision of the transcripts it reads, and handed out again until one
// moves. What reads the clock (the status, the attention, the jobs, the desk) is worked out on every look. Counted by
// the index's own build counts and by identity, never by milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, growth, tmpDir, T0 } from '../helpers.js';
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
  assert.deepEqual(index.builds, { story: 1, work: 1, parts: 1, evidence: 1, files: 1, since: 1 });
  t += 10 * MIN;
  await index.detail(f.id);
  assert.deepEqual(index.builds, { story: 1, work: 1, parts: 1, evidence: 1, files: 1, since: 1 }, 'the clock moving builds nothing');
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
  assert.deepEqual(index.builds, { story: 2, work: 2, parts: 1, evidence: 2, files: 2, since: 2 });
  fs.appendFileSync(agentFileOf(root, f, f.agents[0]), progress(f, f.clock + 2000));
  await index.scan();
  const d3 = await index.detail(f.id);
  assert.equal(d3.story, d2.story, 'the main transcript did not move');
  assert.notEqual(d3.evidenceDetail, d2.evidenceDetail);
  assert.deepEqual(index.builds, { story: 2, work: 3, parts: 2, evidence: 3, files: 2, since: 3 });
});

test('the status and the attention follow the clock while nothing is built again', async () => {
  const f = fake().prompt('go').say('running').pending('Bash', { command: 'sleep 1000' });
  let t = f.clock + MIN;
  const { index } = await indexOf([f], () => t);
  const before = index.overview().sessions[0];
  t = f.clock + 20 * MIN;
  const after = index.overview().sessions[0];
  assert.deepEqual([before.status.state, after.status.state, after.status.reason], ['working', 'needs_you', 'maybe_blocked']);
  assert.deepEqual(index.builds, { story: 0, work: 0, parts: 0, evidence: 1, files: 0, since: 1 }, 'the row reads no story and no file list; one evidence and one since for both looks');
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

test('only the subagent that moved is read again; a line of the session reads none, the session in another directory reads all', async () => {
  const f = fake().prompt('go');
  const edit = (a, i) => a.tool('Edit', { file_path: `/work/shop-api/f${i}.js`, old_string: 'a', new_string: 'b' }).end('ok');
  for (let i = 0; i < 5; i += 1) f.agent({ type: 'general-purpose', description: `a${i}`, build: (a) => edit(a, i) });
  const { index, root } = await indexOf([f], () => f.clock + MIN);
  const look = async () => { await index.scan(); const { counts } = index.overview().sessions[0]; return [index.builds.parts, counts.files]; };
  assert.deepEqual(await look(), [5, 5]);
  assert.deepEqual(await look(), [5, 5], 'nothing moved');
  fs.appendFileSync(fileOf(root, f), progress(f, f.clock + 1000));
  assert.deepEqual(await look(), [5, 5], 'the session wrote a line: its subagents\' work stands');
  const more = fake({ id: f.id, agentId: f.agents[2].agentId, start: f.clock }).tool('Edit', { file_path: '/work/shop-api/more.js', old_string: 'a', new_string: 'b' });
  fs.appendFileSync(agentFileOf(root, f, f.agents[2]), more.records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  assert.deepEqual(await look(), [6, 6], 'one subagent moved: it alone');
  // Which files are the session's hangs on where it stands: from a worktree, that checkout is its own too.
  fs.appendFileSync(fileOf(root, f), `${JSON.stringify({ type: 'progress', timestamp: new Date(f.clock + 2000).toISOString(), sessionId: f.id, cwd: '/work/shop-api/.claude/worktrees/w' })}\n`);
  assert.deepEqual(await look(), [11, 6], 'the session moved: every one');
});

test('a worktree or a scratch folder the session stood in between two looks is read into its subagents\' work; any other directory, and one it knows, reads none again', async () => {
  const fix = '/work/shop-api/.claude/worktrees/fix';
  const f = fake().prompt('go');
  for (const dir of [fix, '/tmp/p']) f.agent({ type: 'general-purpose', description: 'x', build: (a) => { a.cwd = dir; edited(a, `${dir}/a.js`).end('ok'); } });
  const { index, write } = await growing(f.end('ok'));
  const look = async (...dirs) => {
    if (dirs.length) await write((s) => { for (const dir of [...dirs, '/work/shop-api']) { s.cwd = dir; s.say('here'); } });
    const { counts } = index.overview().sessions[0];
    return [index.builds.parts, counts.files];
  };
  assert.deepEqual(await look(), [2, 0], 'the session has stood in neither');
  assert.deepEqual(await look('/work/shop-web', '/work/shop-api/src'), [2, 0], 'out and back between two looks: a neighbour, and a folder of the tree');
  assert.deepEqual(await look(fix), [4, 1], 'a worktree');
  assert.deepEqual(await look('/tmp/p'), [6, 2], 'a scratch folder');
  assert.deepEqual(await look(`${fix}/src`, fix, '/tmp/p/deep', '/work/shop-web'), [6, 2], 'where it has been, and folders below');
});

test('the directories a session has stood in, however many, cost its subagents\' work no more than their number', async () => {
  // Its subagent edited one file in each, by its full path. A list of the directories walked for each file grows with their
  // square. The sizes are far apart because a step of that walk can be as short as comparing two strings (startsWith): the
  // rest of the work, which grows with their number, hides it at 1600.
  const sizes = new Map();
  for (const n of [400, 6400]) {
    const f = fake().prompt('go');
    const dirs = Array.from({ length: n }, (_, i) => (i % 2 ? `/tmp/p${i}` : `/work/shop-api/.claude/worktrees/w${i}`));
    f.agent({ type: 'general-purpose', description: 'x', build: (a) => { for (const dir of dirs) { a.cwd = dir; edited(a, `${dir}/a.js`); } a.end('ok'); } });
    for (const dir of [...dirs, '/work/shop-api']) { f.cwd = dir; f.say('here'); }
    const { index } = await indexOf([f.end('ok')], () => f.clock + MIN);
    assert.equal(index.overview().sessions[0].counts.files, n);
    sizes.set(n, { index, e: index.entries.get(f.id) });
  }
  const pass = (size) => { const { index, e } = sizes.get(size.length); e.parts = null; index.delegatedWork(e); };
  const cost = growth('.'.repeat(6400), '.'.repeat(400), pass);
  assert.ok(cost.ok, cost.detail);
});

test('a subagent whose meta comes in late is read again: the worktree it names is where it worked', async () => {
  const f = fake().prompt('go');
  f.workflow({ agents: [{ label: 'x', worktree: true, build: (a) => { a.cwd = '/work/shop-api'; a.tool('Edit', { file_path: '/work/shop-web/c.js', old_string: 'a', new_string: 'b' }); } }] });
  const [{ runId, agents: [a] }] = f.workflows;
  const { meta } = a;
  a.meta = null;
  const { index, root } = await indexOf([f], () => f.clock + MIN);
  const look = () => [index.overview().sessions[0].counts.files, index.builds.parts];
  assert.deepEqual(look(), [1, 1], 'no meta yet: it stood here, and the file is a neighbour\'s');
  fs.writeFileSync(path.join(root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', 'workflows', runId, `agent-${a.agentId}.meta.json`), JSON.stringify(meta));
  fs.appendFileSync(fileOf(root, f), progress(f, f.clock + 1000));
  await index.scan();
  assert.deepEqual(look(), [0, 2]);
});

test('a move of a session costs its subagents\' work once, however many have finished', async () => {
  const session = async (n) => {
    const f = fake().prompt('go');
    for (let i = 0; i < n; i += 1) f.agent({ type: 'general-purpose', description: `a${i}`, build: (a) => a.tool('Edit', { file_path: `/work/shop-api/f${i}.js`, old_string: 'a', new_string: 'b' }).end('ok') });
    const { index, root } = await indexOf([f], () => f.clock + MIN);
    index.overview();
    fs.appendFileSync(fileOf(root, f), progress(f, f.clock + 1000));
    await index.scan();
    index.overview();
    return [index.builds.work, index.builds.parts];
  };
  assert.deepEqual([await session(3), await session(60)], [[2, 3], [2, 60]]);
});

// ── what a new line reads again of the files changed ─────────────────────────────────────────────────────────────────
/** Counts, from now on, how often `key` is read of these records. */
function readsOf(records, key) {
  const seen = { n: 0 };
  for (const r of records) {
    if (!Object.hasOwn(r, key)) continue;
    const value = r[key];
    Object.defineProperty(r, key, { configurable: true, enumerable: true, get() { seen.n += 1; return value; } });
  }
  return seen;
}
/** A tower's index over one session that is still being written: `write` adds what `more` does to it, a new subagent too, and the index reads that. */
async function growing(f) {
  const { index, root } = await indexOf([f], () => f.clock + MIN);
  const file = fileOf(root, f);
  const write = async (more) => {
    const [had, agents] = [f.records.length, f.agents.map((a) => a.records.length)];
    more(f);
    fs.appendFileSync(file, f.records.slice(had).map((r) => `${JSON.stringify(r)}\n`).join(''));
    f.agents.forEach((a, i) => fs.appendFileSync(path.join(file.slice(0, -'.jsonl'.length), 'subagents', `agent-${a.agentId}.jsonl`), a.records.slice(agents[i] ?? 0).map((r) => `${JSON.stringify(r)}\n`).join('')));
    await index.scan();
  };
  return { index, root, write, session: index.entries.get(f.id).session };
}
/** A session's directory on each kind of path, and the path of a file in it. */
const DIRS = [['/work/shop-api', (name) => `/work/shop-api/${name}`], ['C:\\work\\shop-api', (name) => `C:\\work\\shop-api\\${name}`]];
const edited = (f, file) => f.tool('Edit', { file_path: file, old_string: 'a', new_string: 'b' });

test('a new line that changes no file reads no path of an earlier change, on a drive as on a POSIX path', async () => {
  for (const [cwd, at] of DIRS) {
    const f = fake({ cwd }).prompt('go');
    for (let i = 0; i < 40; i += 1) edited(f, at(`f${i}.js`));
    const { index, write, session } = await growing(f.end('ok').prompt('and now?'));
    const before = await index.detail(f.id);
    assert.deepEqual([session.changes.length, before.counts.files, before.filesOwn.length], [40, 40, 40], cwd);
    const reads = readsOf(session.changes, 'p');
    await write((s) => s.tool('Read', { file_path: at('f1.js') }, { text: 'x' }).tool('Bash', { command: 'npm test' }, { text: '1 passing' }));
    index.overview();
    const after = await index.detail(f.id);
    assert.equal(reads.n, 0, `${cwd}: read again`);
    assert.equal(after.filesOwn, before.filesOwn, `${cwd}: the rows are the ones made before`);
    assert.equal(after.counts.files, 40);
  }
});

test('the files an opened session changed are named once: a new line, an edit too, reads the path of no earlier change', async () => {
  for (const [cwd, at] of DIRS) {
    const f = fake({ cwd }).prompt('go');
    for (let i = 0; i < 40; i += 1) edited(f, at(`f${i % 20}.js`));
    const { index, write, session } = await growing(f);
    await index.detail(f.id);
    const reads = readsOf(session.changes, 'p');
    const line = async (more) => { await write(more); index.overview(); await index.detail(f.id); };
    await line((s) => s.tool('Read', { file_path: at('f2.js') }, { text: 'x' }));
    await line((s) => edited(s, at('new.js')));
    assert.equal(reads.n, 0, `${cwd}: read again`);
    assert.equal(index.overview().sessions[0].counts.files, 21, cwd);
  }
});

test('a line of one long turn that changes no file counts none of the turn\'s files again for the row\'s since, opened or not', async () => {
  // Counted from the human's last prompt, so every edit of the turn is in it. Most rows of the board are sessions nobody opened.
  for (const [cwd, at] of DIRS) for (const opened of [false, true]) {
    const where = `${cwd}, ${opened ? 'opened' : 'not opened'}`;
    const f = fake({ cwd }).prompt('go');
    for (let i = 0; i < 40; i += 1) edited(f, at(`f${i}.js`));
    f.agent({ type: 'general-purpose', description: 'a', build: (a) => edited(a, at('theirs.js')) });
    const { index, write, session } = await growing(f);
    const files = async () => { const { since } = index.overview().sessions[0]; if (opened) await index.detail(f.id); return since.filesChanged; };
    assert.equal(await files(), 41, where);
    const changes = [...session.changes, ...index.entries.get(f.id).memo.work.touched];
    const reads = ['p', 'added'].map((key) => readsOf(changes, key));
    await write((s) => s.tool('Read', { file_path: at('f1.js') }, { text: 'x' }).tool('Bash', { command: 'npm test' }, { text: '1 passing' }));
    assert.equal(await files(), 41, where);
    assert.deepEqual(reads.map((r) => r.n), [0, 0], `${where}: counted again`);
    index.markSeen(f.id);
    assert.equal(await files(), 0, `${where}: the human looked, so it is counted from there`);
    await write((s) => edited(s, at('f1.js')));
    assert.equal(await files(), 1, `${where}: an edit since`);
  }
});

test('a line of a subagent that changes no file makes no list of files again; one that does makes it', async () => {
  const f = fake().prompt('go');
  let a = null;
  f.agent({ type: 'general-purpose', description: 'a', build: (sub) => { a = edited(sub, '/work/shop-api/theirs.js'); } });
  const { index, write } = await growing(f);
  const first = await index.detail(f.id);
  await write(() => a.tool('Read', { file_path: '/work/shop-api/theirs.js' }, { text: 'x' }));
  const read = await index.detail(f.id);
  assert.deepEqual([read.filesByAgents === first.filesByAgents, read.counts.files], [true, 1]);
  await write(() => edited(a, '/work/shop-api/other.js'));
  const more = await index.detail(f.id);
  assert.deepEqual([more.filesByAgents.map((r) => r.path), more.counts.files], [['other.js', 'theirs.js'], 2]);
});

test('a line of a subagent that changes no file reads none of its changes again, the session opened or not', async () => {
  for (const [cwd, at] of DIRS) for (const opened of [false, true]) {
    const where = `${cwd}, ${opened ? 'opened' : 'not opened'}`;
    const f = fake({ cwd }).prompt('go');
    let a = null;
    f.agent({ type: 'general-purpose', description: 'a', build: (sub) => { a = sub; for (let i = 0; i < 40; i += 1) edited(sub, at(`f${i}.js`)); } });
    const { index, write } = await growing(f);
    const look = async () => { const [{ counts, evidence }] = index.overview().sessions; if (opened) await index.detail(f.id); return [counts.files, evidence]; };
    assert.deepEqual(await look(), [40, 'none'], where);
    const { changes } = index.entries.get(f.id).agents.get(a.agentId).session;
    const reads = ['p', 'l'].map((key) => readsOf(changes, key));
    await write(() => a.tool('Read', { file_path: at('f1.js') }, { text: 'x' }).tool('Bash', { command: 'npm test' }, { text: '1 passing' }));
    assert.deepEqual(await look(), [40, 'verified'], `${where}: its check is read`);
    assert.deepEqual(reads.map((r) => r.n), [0, 0], `${where}: read again`);
    await write(() => edited(a, at('one-more.js')));
    assert.deepEqual(await look(), [41, 'stale'], where);
  }
});

test('what stands after a directive takes the names an opened session keeps: a new line, an edit too, reads the path of no earlier change, and one that changes no file counts none of them again', async () => {
  for (const [cwd, at] of DIRS) {
    const f = fake({ cwd }).prompt('go').stopFeedback('d1', '테스트도 고쳐줘');
    for (let i = 0; i < 40; i += 1) edited(f, at(`f${i % 20}.js`));
    const { index, write, session } = await growing(f);
    const after = async () => (await index.detail(f.id)).directivesAfter.map((d) => d.after.files);
    assert.deepEqual(await after(), [20], cwd);
    const reads = readsOf(session.changes, 'p');
    const counted = readsOf(session.changes, 'open');
    await write((s) => s.tool('Read', { file_path: at('f2.js') }, { text: 'x' }));
    assert.deepEqual([await after(), reads.n, counted.n], [[20], 0, 0], `${cwd}: a line that changes no file`);
    await write((s) => edited(s, at('new.js')));
    assert.deepEqual([await after(), reads.n], [[21], 0], `${cwd}: an edit`);
  }
});

test('a session that goes to another directory reads what its subagents changed from there, and none of its own changes again', async () => {
  for (const [cwd, at] of DIRS) {
    const f = fake({ cwd }).prompt('go').stopFeedback('d1', '테스트도 고쳐줘');
    for (let i = 0; i < 40; i += 1) edited(f, at(`f${i % 20}.js`));
    const tree = at(['.claude', 'worktrees', 'w'].join(cwd.includes('\\') ? '\\' : '/'));
    f.agent({ type: 'general-purpose', description: 'a', build: (a) => { a.cwd = tree; edited(a, 'theirs.js'); } });
    const { index, write, session } = await growing(f);
    const files = async () => { const d = await index.detail(f.id); return [d.counts.files, d.directivesAfter[0].after.files]; };
    assert.deepEqual(await files(), [20, 20], `${cwd}: the subagent's file is another checkout's`);
    const reads = ['p', 'open'].map((key) => readsOf(session.changes, key));
    await write((s) => { s.cwd = tree; s.say('here'); });
    assert.deepEqual(await files(), [21, 21], `${cwd}: from there it is the session's`);
    assert.deepEqual(reads.map((r) => r.n), [0, 0], `${cwd}: its own read again`);
  }
});

test('what is kept of the files changed is what a tower started now would say, after every line', async () => {
  const DENIED = { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' };
  for (const [cwd, at] of [...DIRS, ['\\\\srv9\\share\\shop-api', (name) => `\\\\srv9\\share\\shop-api\\${name}`]]) {
    const f = fake({ cwd }).prompt('go').stopFeedback('d1', '테스트도 고쳐줘');
    let a = null;
    let b = null;                       // has a worktree of its own, and writes in the session's tree too
    f.agent({ type: 'general-purpose', description: 'a', build: (sub) => { a = edited(sub, at('theirs.js')); } });
    const [sub, tree] = ['src', '.claude/worktrees/w'].map((name) => at(cwd.includes('\\') ? name.replaceAll('/', '\\') : name));
    f.agent({ type: 'general-purpose', description: 'w', build: (own) => { b = own; b.cwd = tree; edited(edited(b, 'b.js'), at('src/w.js')); } });
    f.agents[1].meta.worktreePath = tree;
    const { index, root, write } = await growing(edited(f, at('src/a.js')));
    /** A session's other call answers first: its own result comes after `between`. */
    const late = (s, name, input, between, res) => { s.tool(name, input, { pending: true }); const { open } = s; between(s); s.open = open; s.result(res); };
    const steps = [
      ['a read', (s) => s.tool('Read', { file_path: at('src/a.js') }, { text: 'x' })],
      ['another edit of the same file', (s) => edited(s, at('src/a.js'))],
      ['a relative path', (s) => edited(s, 'rel.js')],
      ['an edit with no result yet', (s) => s.tool('Edit', { file_path: at('open.js'), old_string: 'a', new_string: 'b\nc' }, { pending: true })],
      ['its result: an error, so it is taken back', (s) => s.result({ error: 'File has not been read yet.' })],
      ['a command that changes files and is denied', (s) => s.tool('Bash', { command: 'npx prettier --write .' }, { pending: true })],
      ['its result', (s) => s.result(DENIED)],
      ['two at once, the first answered last and failed', (s) => late(s, 'Edit', { file_path: at('src/a.js'), old_string: 'a', new_string: 'b' }, (x) => edited(x, at('src/b.js')), { error: 'no' })],
      ['a record of an earlier time from another directory', (s) => { const { clock } = s; s.clock = T0 - MIN; s.cwd = sub; s.meta('a note'); s.clock = clock; }],
      ['a relative path from there', (s) => edited(s, 'a.js')],
      ['the subagent reads a file, and the session stands there', () => a.tool('Read', { file_path: at('theirs.js') }, { text: 'x' })],
      ['the subagent edits, and it has no result yet', () => a.tool('Edit', { file_path: at('src/a.js'), old_string: 'a', new_string: 'b' }, { pending: true })],
      ['the subagent\'s check meanwhile', () => { const { open } = a; a.tool('Bash', { command: 'npm test' }, { text: '1 passing' }); a.open = open; }],
      ['its result', () => a.result({ text: 'ok' })],
      ['the subagent\'s two at once, the first answered last and failed', () => late(a, 'Edit', { file_path: at('no.js'), old_string: 'a', new_string: 'b' }, (x) => edited(x, 'rel.js'), { error: 'no' })],
      ['the subagent\'s edit is denied', () => a.tool('Edit', { file_path: at('denied.js'), old_string: 'a', new_string: 'b' }, DENIED)],
      ['the subagent\'s command that changes files has no result yet', () => a.tool('Bash', { command: 'npx prettier --write .' }, { pending: true })],
      ['its result: denied', () => a.result(DENIED)],
      ['the one with a worktree reads a file', () => b.tool('Read', { file_path: at('src/w.js') }, { text: 'x' })],
      ['it edits its own checkout', () => edited(b, 'b.js')],
      ['it edits the session\'s tree', () => edited(b, at('src/w2.js'))],
      ['the session goes into that worktree', (s) => { s.cwd = tree; s.say('here'); }],
      ['the one with a worktree reads a file, and the session stands in it', () => b.tool('Read', { file_path: at('src/w.js') }, { text: 'x' })],
      ['the session goes back', (s) => { s.cwd = sub; s.say('back'); }],
      ['a second subagent comes', (s) => s.agent({ type: 'general-purpose', description: 'b', build: (x) => edited(x, at('second.js')) })],
      ['the first one\'s command that changes files', () => a.tool('Bash', { command: 'npx prettier --write .' }, { text: 'ok' })],
      ['a command that changes files after its own check', (s) => late(s, 'Bash', { command: 'npm test && npx prettier --write .' }, (x) => x.tool('Read', { file_path: at('src/a.js') }, { text: 'x' }), { text: 'ok' })],
      ['the human speaks', (s) => s.prompt('and now?')],
      ['an edit after that', (s) => edited(s, at('src/a.js'))],
      ['a command that changes files', (s) => s.tool('Bash', { command: 'npx prettier --write .' }, { text: 'ok' })],
      ['a command of an earlier time, before the human spoke', (s) => { const { clock } = s; s.clock = T0 - MIN; s.tool('Bash', { command: 'ls' }, { text: 'a.js' }); s.clock = clock; }],
      ['back where it started', (s) => { s.cwd = cwd; s.say('back'); }],
    ];
    const said = async (of) => {
      const row = of.overview().sessions[0];
      const d = await of.detail(f.id);
      return { counts: row.counts, since: row.since, filesOwn: d.filesOwn, filesByAgents: d.filesByAgents, settled: d.filesByAgentsSettled,
        work: of.workOf(of.entries.get(f.id)).work, evidence: d.evidenceDetail, after: d.directivesAfter };
    };
    await said(index);
    for (const [what, step] of steps) {
      await write(step);
      const state = new State(tmpDir('centaur-home-'), index.now);
      const now = new Index({ roots: [root], state, desk: new Desk({ state, clock: index.now }), now: index.now, isAlive: () => true });
      await now.scan();
      assert.deepEqual(await said(index), await said(now), `${cwd}: ${what}`);
    }
    const last = await said(index);
    assert.deepEqual([last.counts.files, last.counts.filesAtLeast], [7, true], `${cwd}: src/a.js, one file however it was written, src/b.js, rel.js, one of each of two subagents and two of the one with a worktree`);
  }
});

test('a transcript written anew is listed by the changes it holds now, as many as before or not', async () => {
  const f = fake().prompt('go');
  const { index, root } = await indexOf([edited(f, '/work/shop-api/a-long-name-of-a-file.js')], () => f.clock + MIN);
  const names = async () => (await index.detail(f.id)).filesOwn.map((r) => r.abs);
  assert.deepEqual(await names(), ['/work/shop-api/a-long-name-of-a-file.js']);
  const other = edited(fake({ id: f.id }).prompt('go'), '/work/shop-api/b.js');
  writeTree(root, [other]);
  await index.scan();
  assert.deepEqual(await names(), ['/work/shop-api/b.js']);
});

test('a subagent\'s transcript written anew is read by the changes it holds now, as many as before or not', async () => {
  const f = fake().prompt('go');
  const wrote = (file) => { const x = fake({ id: f.id }).prompt('go'); x.agent({ type: 'general-purpose', description: 'a', build: (sub) => edited(sub, `/work/shop-api/${file}`) }); return x; };
  const { index, root } = await indexOf([wrote('a-long-name-of-a-file.js')], () => f.clock + MIN);
  const names = async () => (await index.detail(f.id)).filesByAgents.map((r) => r.path);
  assert.deepEqual(await names(), ['a-long-name-of-a-file.js']);
  writeTree(root, [wrote('b.js')]);
  await index.scan();
  assert.deepEqual(await names(), ['b.js']);
});
