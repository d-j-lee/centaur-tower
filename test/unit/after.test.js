// What stands in the record after a directive (docs/ARCHITECTURE.md): files, checks and the turn's end, in the order the
// record holds them, never as the directive's doing. The last words' checks say what the evidence mark says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, growth, load, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus } from '../../src/core/status.js';
import { WAKE_HEADER } from '../../src/core/wake.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { afterDirectives } from '../../src/core/outcome.js';

const at = (f) => new Date(f.clock).toISOString();
const edit = (f, name, res) => f.tool('Edit', { file_path: name.startsWith('/') ? name : `/work/shop-api/${name}`, old_string: 'a', new_string: 'b' }, res);
const run = (f, command, res) => f.tool('Bash', { command }, res);
const steer = (f, text) => f.raw({ type: 'attachment', timestamp: at(f), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } } });
const esc = (f) => f.raw({ type: 'user', timestamp: at(f), message: { role: 'user', content: '[Request interrupted by user]' } });
const apiError = (f) => f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: at(f), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
/** A session at work when a directive reaches it, at a call it makes. */
const told = (ids = ['d1']) => fake().prompt('결제 정리해줘').tool('Read', { file_path: '/work/shop-api/src/pay.js' }, { text: 'x' }).directivesIn(ids.map((id) => ({ id, text: `README도 (${id})` })), 'Read');
/** The human's next words, read before the turn ends. */
const more = (f) => f.tool('Read', { file_path: '/work/shop-api/x' }, { text: 'x' }).directivesIn([{ id: 'd2', text: '하나 더' }], 'Read').say('네.');

/** One transcript alone, its process running or gone. */
function alone(f, { alive = true, stop = null, story = buildStory } = {}) {
  const session = load(f);
  const status = inferStatus(session, { now: f.clock + 1000, registryKnown: true, registry: alive ? { alive: true, status: session.pending.size ? 'waiting' : 'idle', updatedAt: f.clock } : null });
  return afterDirectives({ session, story: story(session), evidenceDetail: evidenceFor(session), stop, status });
}

/** The same as the index's detail of the session has it: the index reads the subagents. `atDesk`: what was done at the tower before it looked. */
async function indexed(f, atDesk = () => {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => f.clock);
  const desk = new Desk({ state, clock: () => f.clock });
  atDesk(desk);
  const index = new Index({ roots: [root], state, desk, now: () => f.clock, isAlive: () => true });
  await index.scan();
  const { agents, evidenceDetail: evidence, directivesAfter } = await index.detail(f.id);
  const { work } = index.workOf(index.entries.get(f.id));
  return { agents, evidence, work, after: new Map(directivesAfter.map(({ id, after }) => [id, after])) };
}

const PASS = { cat: 'test', outcome: 'pass' };
const FAIL = { error: 'Exit code 1\n1 failing' };

test('afterDirectives: what the record holds after the words were read, to the end of the turn', () => {
  for (const [name, build, expected, o] of [
    ['two files, one of them twice, and a check', (f) => run(edit(edit(edit(f, 'a.js'), 'b.js'), 'a.js'), 'npm test').end('됐습니다.'), { files: 2, checks: [PASS] }],
    ['one file on a Windows drive, spelled two ways', (f) => { f.cwd = 'C:\\work\\shop-api'; return edit(edit(f, '/c/work/shop-api/a.js'), '/C/work/shop-api/A.js').end('됐습니다.'); }, { files: 1 }],
    ['a pass, then another edit', (f) => edit(run(edit(f, 'a.js'), 'npm test'), 'b.js').end('됐습니다.'), { files: 2, checks: [{ ...PASS, later: true }] }],
    ['a check and a change after it on one line', (f) => run(f, 'npm test && npx prettier --write .').end('됐습니다.'), { shellOnly: true, checks: [{ ...PASS, later: true }] }],
    ['a pass, then a command that changes files and was denied', (f) => run(run(f, 'npm test'), 'npx prettier --write .', { error: 'no', denial: 'user-rejected' }).end('됐습니다.'), { checks: [{ ...PASS, later: true }] }],
    ['a failure, then an edit', (f) => edit(run(f, 'npm test', FAIL), 'a.js').end('못 했습니다.'), { files: 1, checks: [{ cat: 'test', outcome: 'fail' }] }],
    ['a failure, then a pass', (f) => run(run(f, 'npm test', FAIL), 'npm test').end('됐습니다.'), { checks: [PASS] }],
    ['a result hidden by a pipe', (f) => run(edit(f, 'a.js'), 'npm test | tail -3').end('됐습니다.'), { files: 1, checks: [{ cat: 'test', outcome: 'masked' }] }],
    ['each kind of check, its last', (f) => run(run(run(f, 'npm run lint', FAIL), 'npm test'), 'npm run build').end('끝'), { checks: [PASS, { cat: 'lint', outcome: 'fail' }, { cat: 'build', outcome: 'pass' }] }],
    ['a check in another folder only', (f) => run(f, 'cd ../other && npm test').end('끝'), { checks: [{ ...PASS, elsewhere: true }] }],
    ['a check here, then one in another folder', (f) => run(run(f, 'npm test', FAIL), 'cd ../other && npm test').end('끝'), { checks: [{ cat: 'test', outcome: 'fail' }] }],
    ['a check in another folder, where the mark rests on one made before the words', () => run(run(fake().prompt('시작'), 'npm test').directivesIn([{ id: 'd1', text: 'README도' }]), 'cd ../other && npm test').end('끝'), { checks: [{ ...PASS, elsewhere: true }] }],
    ['a file edited and a command that changes files', (f) => run(edit(f, 'a.js'), 'npx prettier --write .').end('끝'), { files: 1, least: true }],
    ['only a command that changes files, though it failed', (f) => run(f, 'npx prettier --write .', FAIL).end('끝'), { shellOnly: true }],
    ['only files outside the project', (f) => edit(edit(f, '/tmp/n.txt'), '.claude/notes.md').end('끝'), { scratchOnly: true }],
    ['a command and a workflow run left in the background', (f) => f.background('npm run dev').workflow({ name: 'audit', agents: [] }).end('끝'), { jobs: 2 }],
    ['talk and reading only', (f) => run(f, 'git status', { text: 'clean' }).end('끝'), { none: true }],
    ['an edit that failed and one that was denied', (f) => edit(edit(f, 'a.js', { error: 'String to replace not found' }), 'b.js', { error: 'no', denial: 'user-rejected' }).end('끝'), { none: true }],
    ['a command that changes files, denied', (f) => run(f, 'npx prettier --write .', { error: 'no', denial: 'user-rejected' }).end('끝'), { none: true }],
    ['an edit waiting for its permission', (f) => edit(f, 'a.js', { pending: true }), undefined],
    ['a file outside the project, and an edit waiting for its permission', (f) => edit(edit(f, '/tmp/n.txt'), 'a.js', { pending: true }), undefined],
    ['nothing written yet', (f) => f, undefined],
    ['at work, nothing visible yet', (f) => f.say('보겠습니다.'), undefined],
    ['a question the session waits on', (f) => f.pending('AskUserQuestion', { questions: [{ question: '어느 쪽?', options: [{ label: 'A' }] }] }), { end: 'waiting' }],
    ['a question whose process is gone', (f) => f.pending('AskUserQuestion', { questions: [{ question: '어느 쪽?', options: [{ label: 'A' }] }] }), { end: 'interrupted' }, { alive: false }],
    ['a report that ends in a question mark', (f) => f.end('어느 쪽으로 할까요?'), { none: true }],
    ['a usage limit', (f) => edit(f, 'a.js').rateLimited(), { files: 1, end: 'limit' }],
    ['an API error', (f) => apiError(edit(f, 'a.js')), { files: 1, end: 'failed' }],
    ['the human\'s Esc', (f) => esc(edit(f, 'a.js')), { files: 1, end: 'interrupted' }],
    ['a stop asked for at the tower', (f) => edit(f, 'a.js'), { files: 1, end: 'stopped' }, { stop: { outcome: 'stopped', requestedAt: Infinity } }],
    ['a stop asked for, and a call still waiting', (f) => edit(edit(f, 'a.js'), 'b.js', { pending: true }), { files: 1 }, { stop: { outcome: 'stopped', requestedAt: Infinity } }],
    ['a stop asked for before this turn', (f) => edit(f, 'a.js'), { files: 1 }, { stop: { outcome: 'stopped', requestedAt: 0 } }],
  ]) assert.deepEqual(alone(build(told()), o).get('d1'), expected, name);
});

test('afterDirectives: a call of the message being written when the words landed is not after them', () => {
  const f = fake().prompt('고쳐줘').say('둘을 고칩니다.');
  const message = f.openMsg;
  edit(f, 'a.js').directivesIn([{ id: 'd1', text: 'README도' }], 'Edit');
  f.openMsg = message;
  edit(f, 'b.js');
  edit(f, 'README.md').end('됐습니다.');
  assert.deepEqual(alone(f).get('d1'), { files: 1 });
});

test('afterDirectives: the human\'s next words end it, once they are read; words read together share it', () => {
  const f = told(['d1', 'd2']);
  edit(f, 'a.js').directivesIn([{ id: 'd3', text: '멈추지 말고' }], 'Edit');
  f.say('네.').tool('Read', { file_path: '/work/shop-api/x' }, { text: 'x' });
  steer(f, 'CSV만');
  run(f, 'npm test');
  const open = alone(f);
  assert.deepEqual([...open], [['d1', { files: 1, with: 1 }], ['d2', { files: 1, with: 1 }], ['d3', { end: 'cut' }]]);
  steer(f, '잠깐');
  assert.deepEqual(alone(f).get('d3'), { end: 'cut' }, 'words not read yet end nothing');
  // `cut` is said where there was only talk and reading before the next words, not where something was or may have been done that cannot be said.
  for (const [name, build, expected] of [
    ['talk', (f) => f.say('보겠습니다.'), { end: 'cut' }],
    ['a command that changes files, denied', (f) => run(f, 'npx prettier --write .', { error: 'no', denial: 'user-rejected' }), { end: 'cut' }],
    ['an edit with no result', (f) => edit(f, 'a.js', { pending: true }), undefined],
    ['the same beside a finished one of a temporary file', (f) => edit(edit(f, '/tmp/n.txt'), 'a.js', { pending: true }), undefined],
    ['a check with no result', (f) => run(f, 'npm test', { pending: true }), undefined],
    ['a check that was cut off', (f) => run(f, 'npm test', { text: '', interrupted: true }), undefined],
  ]) assert.deepEqual(alone(more(build(told()))).get('d1'), expected, `then the next words: ${name}`);
  // How the turn ended is said of the last words read in it alone: the words before them had their window closed by then.
  const e = edit(edit(told(), 'a.js').directivesIn([{ id: 'd2', text: '하나 더' }], 'Edit'), 'b.js');
  assert.deepEqual([...alone(esc(e))], [['d1', { files: 1 }], ['d2', { files: 1, end: 'interrupted' }]]);
  // Nor does what came after the later words make a check before them old.
  const c = edit(run(told(), 'npm test').directivesIn([{ id: 'd2', text: '하나 더' }], 'Bash'), 'b.js').end('끝');
  assert.deepEqual([...alone(c)], [['d1', { checks: [PASS] }], ['d2', { files: 1 }]]);
  // The same directive handed over twice is told where it first came.
  const twice = edit(edit(told(), 'a.js'), 'b.js').directivesIn([{ id: 'd1', text: 'README도' }], 'Edit').end('끝');
  assert.deepEqual([...alone(twice)], [['d1', { files: 2 }]]);
  // Its second copy is not other words of the human: read later it ends no window, read at the same place it stands beside nothing.
  const again = (f, ids = ['d1']) => f.tool('Read', { file_path: '/work/shop-api/x' }, { text: 'x' }).directivesIn(ids.map((id) => ({ id, text: `README도 (${id})` })), 'Read');
  assert.deepEqual([...alone(edit(again(told()), 'README.md').end('끝'))], [['d1', { files: 1 }]], 'read in a later message');
  const b = fake().prompt('고쳐줘').say('둘을 읽습니다.');
  const message = b.openMsg;
  again(b).openMsg = message;
  assert.deepEqual([...alone(edit(again(b), 'README.md').end('끝'))], [['d1', { files: 1 }]], 'read at the same place');
  assert.deepEqual([...alone(edit(again(edit(again(told().end('네.').prompt('다음'), ['d2']), 'a.js')), 'b.js').end('끝'))], [['d1', { none: true }], ['d2', { files: 2 }]], 'told in an earlier turn');
  // Handed over with new words, the new ones keep their place.
  const mixed = edit(again(edit(told(), 'a.js'), ['d1', 'd2']), 'b.js').end('끝');
  assert.deepEqual([...alone(mixed)], [['d1', { files: 1 }], ['d2', { files: 1 }]]);
  const inOnePhase = (s) => {                          // a story gives each its own phase; the rule is of whatever a phase holds
    const story = buildStory(s);
    const { phases } = story.turns[0];
    const [copy, fresh] = phases.filter((p) => p.directives).slice(-2);
    copy.directives.push(...fresh.directives);
    phases.splice(phases.indexOf(fresh), 1);
    return story;
  };
  assert.deepEqual([...alone(mixed, { story: inOnePhase })], [['d1', { files: 1 }], ['d2', { files: 1 }]], 'in one phase');
  // The conversation compacted right after the words: the turn goes on, and what is read after them is still after them.
  assert.deepEqual(alone(edit(told().compact(), 'a.js').end('끝')).get('d1'), { files: 1 });
  // Handed over with the prompt that opened the turn: read with it.
  const g = fake().prompt('이어서').directivesIn([{ id: 'd1', text: 'README도' }]);
  g.records.at(-1).attachment.hookEvent = 'UserPromptSubmit';
  assert.deepEqual(alone(edit(g, 'README.md').end('끝')).get('d1'), { files: 1, with: 1 });
  // A wake opens the tower's own turn with it.
  const w = fake().prompt('고쳐줘').end('됐습니다.').promptRaw(`${WAKE_HEADER}x\n\n[centaur:directive:d1]\nREADME도`);
  assert.deepEqual(alone(edit(w, 'README.md').end('됐습니다.')).get('d1'), { files: 1 });
  // Handed over at the turn's end: alone, and the turn goes on.
  const h = fake().prompt('고쳐줘').end('됐습니다.').stopFeedback('d1', 'README도');
  assert.equal(alone(h).get('d1'), undefined);
  assert.deepEqual(alone(edit(h, 'README.md').end('됐습니다.')).get('d1'), { files: 1 });
});

test('afterDirectives: the work of a later turn is not after it; how its own turn ended stays', () => {
  const next = (f) => edit(f.prompt('다음'), 'later.js').end('끝');
  assert.deepEqual(alone(next(told().end('네.'))).get('d1'), { none: true });
  assert.deepEqual(alone(next(edit(told(), 'a.js').rateLimited())).get('d1'), { files: 1, end: 'limit' });
  assert.deepEqual(alone(next(apiError(told()))).get('d1'), { end: 'failed' });
  assert.deepEqual(alone(next(esc(edit(told(), 'a.js')))).get('d1'), { files: 1, end: 'interrupted' });
  assert.deepEqual(alone(next(edit(run(told(), 'npm test'), 'a.js').end('네.'))).get('d1'), { files: 1, checks: [{ ...PASS, later: true }] });
  assert.deepEqual(alone(edit(edit(told(), 'a.js').prompt('다음'), 'b.js'), { stop: { outcome: 'stopped', requestedAt: Infinity } }).get('d1'), { files: 1 }, 'the stop ended the later turn');
  assert.equal(alone(next(edit(told(), 'a.js', { pending: true }))).get('d1'), undefined, 'an edit the next prompt cut may have been made');
  assert.equal(alone(next(edit(edit(told(), '/tmp/n.txt'), 'a.js', { pending: true }))).get('d1'), undefined, 'so not only the file outside the project was changed');
  assert.deepEqual(alone(next(run(edit(told(), 'a.js'), 'npm test').end('네.'))).get('d1'), { files: 1, checks: [PASS] }, 'an edit of the next turn does not make its check old');
  assert.equal(alone(next(run(told(), 'npm test', { pending: true }))).get('d1'), undefined, 'a check the next prompt cut was asked for');
  assert.equal(alone(next(told())).get('d1'), undefined, 'words nobody read before the next prompt: what was done after them is that turn\'s');
});

const sub = (build, o = {}) => ({ type: 'general-purpose', description: 'w', build, ...o });
const d1 = async (f) => (await indexed(f)).after.get('d1');
/** The directive handed over beside the call that launched a subagent: what that one does is not after it. */
const launchedBefore = (build) => fake().prompt('나눠서').agent(sub((s) => build(s).end('끝'), { background: true })).directivesIn([{ id: 'd1', text: 'README도' }], 'Agent');

test('afterDirectives: how the last turn stands comes from the index\'s own status of the session and its stop', async () => {
  const asking = told().pending('AskUserQuestion', { questions: [{ question: '어느 쪽?', options: [{ label: 'A' }] }] }).live('waiting');
  assert.deepEqual(await d1(asking), { end: 'waiting' });
  const resting = edit(told(), 'a.js').live('idle');
  const stop = (desk) => { desk.armStop(resting.id); desk.stopFor(resting.id, { via: 'PreToolUse' }); desk.turnEnded(resting.id, { via: 'Stop' }); };
  assert.deepEqual([await d1(resting), (await indexed(resting, stop)).after.get('d1')], [{ files: 1 }, { files: 1, end: 'stopped' }]);
});

const DENIED = { error: 'no', denial: 'user-rejected' };
const FORMAT = 'npx prettier --write .';
const WORKTREE = '/work/shop-api/.claude/worktrees/w';
const inWorktree = (s) => { s.cwd = WORKTREE; return s; };
const nextDoor = (s) => { s.cwd = '/work/other'; return s; };

test('afterDirectives: a subagent launched after it is part of it, one launched before is not', async () => {
  const slow = (f, name, ms) => f.agent(sub((s) => edit(s.tick(ms), name).end('끝'), { background: true }));
  const before = (more = (s) => s) => launchedBefore((s) => more(edit(s.tick(5000), 'before.js')));

  assert.deepEqual(await d1(edit(before(), 'after.js').agent(sub((s) => run(edit(s.tick(60_000), 'sub.js'), 'npm test').end('끝'))).end('됐습니다.')), { files: 2, checks: [{ ...PASS, agent: true }] });
  assert.deepEqual(await d1(told().agent(sub((s) => edit(s, 'a.js'), { running: true }))), { files: 1, least: true, agents: 1 }, 'it may change more');
  assert.deepEqual(await d1(told().agent(sub((s) => edit(s, 'a.js', { pending: true }), { running: true }))), { agents: 1 }, 'an edit waiting for its permission changed nothing');
  assert.deepEqual(await d1(edit(told(), '/tmp/n.txt').agent(sub((s) => edit(s, 'a.js', { pending: true }), { running: true }))), { agents: 1 }, 'and may yet be made: not only the file outside the project');
  assert.deepEqual(await d1(edit(told(), '/tmp/n.txt').agent(sub((s) => { s.cwd = '/work/shop-api/.claude/worktrees/w'; edit(s, '/work/shop-api/.claude/worktrees/w/a.js', { pending: true }); }, { running: true }))), { agents: 1 }, 'in a worktree of its own too');
  assert.deepEqual(await d1(told().agent(sub((s) => run(s, 'npx prettier --write .').end('끝'))).end('끝')), { shellOnly: true });
  assert.deepEqual(await d1(told().agent(sub((s) => run(edit(s, 'a.js'), 'npx prettier --write .').end('끝'))).end('끝')), { files: 1, least: true });
  assert.deepEqual(await d1(told().agent(sub((s) => run(s, 'git log').end('끝'))).end('끝')), { none: true });
  assert.equal(await d1(told().agent(sub((s) => { s.cwd = '/work/shop-api/.claude/worktrees/w'; edit(s, '/work/shop-api/.claude/worktrees/w/a.js').end('끝'); })).end('끝')), undefined, 'a file of another checkout: neither counted nor called none');
  assert.deepEqual(await d1(before((s) => run(s, 'npm test')).end('끝')), { checks: [{ ...PASS, agent: true }] }, 'a check is said whoever ran it; the file is another\'s');
  const checked = (f, res) => run(f.agent(sub((s) => run(s, 'npm test').end('끝'))), 'npm test', res).end('끝');
  assert.deepEqual(await d1(checked(told(), FAIL)), { checks: [{ cat: 'test', outcome: 'fail' }] }, 'the last of the session\'s and the subagent\'s');
  // In a turn that is over: what was launched in it counts whenever it was done, and what another subagent changed in the
  // meantime is only a reason for a check to be old.
  const over = (f) => f.tick(60_000).end('네.').prompt('다음').end('끝');
  assert.deepEqual(await d1(over(run(slow(told(), 'slow.js', 120_000), 'npm test'))), { files: 1, checks: [{ ...PASS, later: true }] });
  assert.deepEqual(await d1(over(run(before(), 'npm test'))), { checks: [{ ...PASS, later: true }] });
  assert.equal(await d1(over(before().say('보겠습니다.'))), undefined, 'something changed meanwhile, though not by it');
  assert.deepEqual(await d1(over(launchedBefore((s) => edit(s.tick(120_000), 'before.js')).say('보겠습니다.'))), { none: true }, 'what another changed after the turn is not after it');
});

test('afterDirectives: a subagent\'s work is read as the session\'s own is, and one nobody can read may have done anything', async () => {
  for (const [name, build, expected] of [
    ['an edit that failed', (s) => edit(s, 'a.js', { error: 'String to replace not found' }), { none: true }],
    ['an edit, denied', (s) => edit(s, 'a.js', DENIED), { none: true }],
    ['an edit with no result', (s) => edit(s, 'a.js', { pending: true }), undefined],
    ['an edit of a file outside the project', (s) => edit(s, '/tmp/n.txt'), undefined],
    ['such an edit with no result', (s) => edit(s, '/tmp/n.txt', { pending: true }), undefined],
    ['an edit in its own worktree', (s) => edit(inWorktree(s), `${WORKTREE}/a.js`), undefined],
    ['an edit in its own worktree with no result', (s) => edit(inWorktree(s), `${WORKTREE}/a.js`, { pending: true }), undefined],
    ['a command that changes files, denied', (s) => run(s, FORMAT, DENIED), { none: true }],
    ['a command that changes files of another checkout', (s) => run(inWorktree(s), FORMAT), undefined],
    ['a check, denied', (s) => run(s, 'npm test', DENIED), { none: true }],
    ['a check and a change after it on one line, denied', (s) => run(s, `npm test && ${FORMAT}`, DENIED), { none: true }],
    ['the same, denied at once', (s) => run(s, `npm test && ${FORMAT}`, { ...DENIED, ms: 0 }), { none: true }],
    ['a command that changes files, denied in a folder beside the project', (s) => run(nextDoor(s), FORMAT, DENIED), { none: true }],
    ['a check and a change after it on one line, denied there', (s) => run(nextDoor(s), `npm test && ${FORMAT}`, DENIED), { none: true }],
    ['a check with no result', (s) => run(s, 'npm test', { pending: true }), undefined],
    ['a check left in the background', (s) => s.background('npm test'), undefined],
    ['a check that was cut off', (s) => run(s, 'npm test', { text: '', interrupted: true }), undefined],
    ['a check in a folder beside the project', (s) => run(nextDoor(s), 'npm test'), undefined],
  ]) {
    const beside = (f) => f.agent(sub((s) => build(s).end('끝')));
    assert.deepEqual(await d1(beside(told()).end('끝')), expected, `launched after the words, it did only this: ${name}`);
    assert.deepEqual(await d1(more(beside(told()))), expected && { end: 'cut' }, `the same, then the human's next words: ${name}`);
    // Beside a finished edit of a file outside the project, the same is asked before that is called the only change.
    const scratch = expected && { scratchOnly: true };
    assert.deepEqual(await d1(beside(edit(told(), '/tmp/brief.md')).end('끝')), scratch, `beside the session's temporary file: ${name}`);
    assert.deepEqual(await d1(more(beside(edit(told(), '/tmp/brief.md')))), scratch, `beside it, then the human's next words: ${name}`);
  }

  const denied = (s) => run(s.tick(5000), FORMAT, DENIED);
  for (const next of [(f) => f, (f) => f.prompt('다음').end('끝')]) {
    assert.deepEqual(await d1(next(run(told(), 'npm test').agent(sub((s) => denied(s).end('끝'))).end('끝'))), { checks: [{ ...PASS, later: true }] }, 'a denied change makes a pass old all the same, as the evidence has it');
  }
  assert.deepEqual(await d1(edit(launchedBefore((s) => run(s.tick(5000), 'npm test')), '/tmp/brief.md').tick(60_000).end('끝')), { checks: [{ ...PASS, agent: true }] }, 'a check another ran meanwhile is said, and that only a temporary file was changed is not');
  assert.deepEqual(await d1(edit(launchedBefore((s) => edit(s.tick(120_000), 'before.js')), '/tmp/brief.md').tick(60_000).end('끝').prompt('다음').end('끝')), { scratchOnly: true }, 'what it changed after the turn is not after the words');
  assert.equal(await d1(launchedBefore((s) => edit(s.tick(5000), 'before.js')).agent(sub((s) => denied(s).end('끝'))).end('끝')), undefined, 'what another changed meanwhile is still something');
  for (const file of ['before.js', `${WORKTREE}/a.js`]) for (const command of [FORMAT, 'npm test', `npm test && ${FORMAT}`]) {
    const atOnce = (s) => { const { clock } = s.tick(5000); run(s, command, DENIED).clock = clock; return edit(s, file); };
    assert.equal(await d1(launchedBefore(atOnce).tick(60_000).end('끝')), undefined, `and so is a change of ${file} at the very time of a denied ${command}`);
  }

  // Its transcript is not here, or its call's result does not name it.
  const called = (f, res) => f.tool('Agent', { description: 'w', subagent_type: 'general-purpose', prompt: 'w' }, res);
  const unread = (f, res) => called(f, res).end('끝');
  const gone = await indexed(unread(told(), { text: 'done\nagentId: abc123' }));
  assert.deepEqual(gone.agents.map((a) => [a.agentId, a.status, a.atWork, a.hasTranscript]), [['abc123', 'completed', false, false]]);
  assert.equal(gone.after.get('d1'), undefined);
  assert.equal(await d1(unread(told(), { text: 'done' })), undefined);
  for (const text of ['done\nagentId: abc123', 'done']) {
    assert.equal(await d1(more(called(told(), { text }))), undefined, 'nor is it told that nothing came before the next words');
    for (const next of [(f) => f.end('끝'), more]) assert.equal(await d1(next(called(edit(told(), '/tmp/brief.md'), { text }))), undefined, 'nor that only a temporary file was changed');
  }
  assert.equal(await d1(unread(told().agent(sub((s) => run(s, 'git log').end('끝'))), { text: 'done' })), undefined, 'beside one that only read');
  assert.deepEqual(await d1(unread(edit(told(), 'a.js'), { text: 'done\nagentId: abc123' })), { files: 1 }, 'where something is seen, it is said as it is');
  assert.deepEqual(await d1(unread(told(), DENIED)), { none: true }, 'a denied call started none');
});

/** The windows whose answer turns on what the subagents did, each about a minute long and over: what is said of one in which they did nothing. */
const SILENT = [
  ['the turn ended', (f) => f.tick(60_000).end('끝').prompt('다음').end('끝'), { none: true }],
  ['the human\'s next words came', (f) => more(f.tick(60_000)), { end: 'cut' }],
  ['the session changed a temporary file and the turn ended', (f) => edit(f, '/tmp/brief.md').tick(60_000).end('끝').prompt('다음').end('끝'), { scratchOnly: true }],
  ['the session changed a temporary file and the next words came', (f) => more(edit(f, '/tmp/brief.md').tick(60_000)), { scratchOnly: true }],
];
const words = (f) => f.directivesIn([{ id: 'd1', text: 'README도' }], 'Agent');

test('afterDirectives: a subagent launched before the words, or by no call here, is asked the same of the time between them and the next', async () => {
  const launches = [
    ['launched before the words', (f, build) => f.agent(sub((s) => build(s).end('끝'), { background: true }))],
    ['a workflow\'s', (f, build) => f.workflow({ agents: [{ label: 'w', build }] })],
  ];
  // When it did it, by its own clock, and when the words came after its launch.
  const times = [['between the words and the next', 5000, 0, true], ['before the words', 5000, 60_000, false], ['after the window', 120_000, 0, false]];
  for (const [name, build, something] of [
    ['an edit of a file of the project', (s) => edit(s, 'before.js'), true],
    ['such an edit with no result', (s) => edit(s, 'before.js', { pending: true }), true],
    ['such an edit from another checkout, the file named from there', (s) => inWorktree(s).tool('Edit', { file_path: '../../../before.js', old_string: 'a', new_string: 'b' }), true],
    ['an edit from here of a file of another checkout', (s) => edit(s, `${WORKTREE}/a.js`), true],
    ['a command that changes files', (s) => run(s, FORMAT), true],
    ['an edit in its own worktree', (s) => edit(inWorktree(s), `${WORKTREE}/a.js`), true],
    ['a command that changes files there', (s) => run(inWorktree(s), FORMAT), true],
    ['an edit of a temporary file', (s) => edit(s, '/tmp/n.txt'), true],
    ['a check with no result', (s) => run(s, 'npm test', { pending: true }), true],
    ['a check left in the background', (s) => s.background('npm test'), true],
    ['a check that was cut off', (s) => run(s, 'npm test', { text: '', interrupted: true }), true],
    ['a check in a folder beside the project', (s) => run(nextDoor(s), 'npm test'), true],
    ['reading', (s) => run(s, 'git log'), false],
    ['an edit that failed', (s) => edit(s, 'before.js', { error: 'String to replace not found' }), false],
    ['an edit, denied', (s) => edit(s, 'before.js', DENIED), false],
    ['a command that changes files, denied', (s) => run(s, FORMAT, DENIED), false],
    ['the same in a folder beside the project', (s) => run(nextDoor(s), FORMAT, DENIED), false],
    ['a check and a change after it on one line, denied', (s) => run(s, `npm test && ${FORMAT}`, DENIED), false],
  ]) for (const [whose, launch] of launches) for (const [when, does, wait, inside] of times) for (const [window, close, silent] of SILENT) {
    const f = close(words(launch(fake().prompt('나눠서'), (s) => build(s.tick(does))).tick(wait)));
    assert.deepEqual(await d1(f), something && inside ? undefined : silent, `${name}, ${whose}, done ${when}; ${window}`);
  }
});

test('afterDirectives: what an earlier subagent did is where its call ran, and one nobody can read is unknown until its row says it ended', async () => {
  const launched = (build) => fake().prompt('나눠서').agent(sub((s) => build(s).end('끝'), { background: true }));
  const slow = (ms) => (s) => edit(inWorktree(s), `${WORKTREE}/a.js`, { ms });
  const undated = (f) => { for (const r of f.agents[0].records) delete r.timestamp; return f; };
  // Its edit and what came before it say no time: when it made it is not known, when its later records were written is.
  const lateDated = (s) => {
    edit(inWorktree(s), `${WORKTREE}/a.js`);
    for (const r of s.records.slice(0, -1)) delete r.timestamp;
    return s;
  };
  const here = (s) => edit(inWorktree(s.tick(20_000)), `${WORKTREE}/a.js`);
  const reported = (f) => f.notify(f.agents[0].agentId);
  // No transcript of it is here.
  const unread = (f = fake().prompt('나눠서')) => f.tool('Agent', { description: 'w', subagent_type: 'general-purpose', prompt: 'w', run_in_background: true }, { text: 'Async agent launched successfully.', structured: { agentId: 'abc123', status: 'async_launched', isAsync: true, description: 'w' } });
  for (const [window, close, silent] of SILENT) {
    for (const [name, build, expected] of [
      ['a call made before the words, its result after them', () => words(launched(slow(30_000)).tick(10_000)), undefined],
      ['a call that ran through the whole window', () => words(launched(slow(600_000)).tick(10_000)), undefined],
      ['a call whose time nobody wrote', () => words(undated(launched(slow(900))).tick(10_000)), undefined],
      ['the same, its report in before the words', () => words(reported(undated(launched(slow(900)))).tick(5000)), undefined],
      ['a call whose time nobody wrote, by one whose last record is from before the words', () => words(launched(lateDated).tick(10_000)), silent],
      ['no record of it says a time, its report was in before the words, and it only read', () => words(reported(undated(launched((s) => run(s, 'git log')))).tick(5000)), silent],
      ['its report was in before the words, and it went on', () => words(reported(launched(here)).tick(5000)), undefined],
      ['no transcript, and nothing says it ended', () => words(unread().tick(5000)), undefined],
      ['no transcript, and it ended before the words', () => words(unread().tick(5000).notify('abc123')), silent],
      ['no transcript, and it ended after them', () => words(unread().tick(5000)).tick(5000).notify('abc123'), undefined],
      ['no transcript, and it answered before the words', () => words(fake().prompt('나눠서').tool('Agent', { description: 'w', subagent_type: 'general-purpose', prompt: 'w' }, { text: 'done' })), silent],
    ]) assert.deepEqual(await d1(close(build())), expected, `${name}; ${window}`);
    assert.deepEqual(await d1(unread(close(words(launched((s) => run(s, 'git log')))))), silent, `launched after the window, with no transcript; ${window}`);
    assert.deepEqual(await d1(close(told()).workflow({ agents: [{ label: 'w', build: lateDated }] })), silent, `a call whose time nobody wrote, by a workflow's whose first time is after the window; ${window}`);
    assert.equal(await d1(close(told().agent(sub((s) => edit(inWorktree(s.tick(120_000)), `${WORKTREE}/a.js`).end('끝'), { background: true })))), undefined, `launched in the window, it did it after it; ${window}`);
  }
});

test('afterDirectives: a subagent\'s model is read only where an answer turns on it and it was at work, and once', () => {
  const session = (each) => {
    const f = fake().prompt('시작').tick(60_000);
    for (let i = 0; i < 50; i += 1) each(f.tool('Read', { file_path: '/work/shop-api/x' }, { text: 'x' }).directivesIn([{ id: `d${i}`, text: 'x' }], 'Read')).end('네.').prompt('다음');
    return load(f);
  };
  const asked = (s, row, { did = [], runs = [] } = {}) => {
    const reads = [];
    const agents = Array.from({ length: 1000 }, (_, i) => ({ agentId: `a${i}`, line: null, startTs: s.firstTs, endTs: null, atWork: false, hasTranscript: true, ...row }));
    const work = { last: agents.map((a) => ({ agentId: a.agentId, t: a.endTs ?? s.lastTs })) };
    const after = afterDirectives({ session: s, story: buildStory(s), agents, work, evidenceDetail: evidenceFor(s, { changes: [], runs }), acts: (id) => { reads.push(id); return did; } });
    return [reads.length, new Set(reads).size, [...after.values()].filter((x) => x.none).length];
  };
  const talk = session((f) => f);
  assert.deepEqual(asked(talk, {}), [1000, 1000, 50], 'at work all the time, and it did nothing');
  assert.deepEqual(asked(talk, { endTs: talk.firstTs + 1000 }), [0, 0, 50], 'over before the first words');
  assert.deepEqual(asked(talk, { startTs: talk.lastTs + 1000 }), [0, 0, 50], 'begun after the last');
  assert.deepEqual(asked(talk, {}, { did: [[talk.firstTs, talk.lastTs], [talk.firstTs + 1, talk.firstTs + 2]] }), [1, 1, 0], 'one call of the first ran all the time, beside a short one');
  assert.deepEqual(asked(session((f) => run(f, 'npm test')), {}), [0, 0, 0], 'the session itself ran a check each time');
  assert.deepEqual(asked(session((f) => run(f, 'npm test', { pending: true })), {}), [0, 0, 0], 'the same, with no result');
  const runs = [];
  const scratch = session((f) => { runs.push({ ts: f.clock, cmd: 'npm test', check: 'npm test', category: 'test', ok: true, masked: false, background: false, denied: false, interrupted: false, elsewhere: false, agentId: 'a0' }); return edit(f, '/tmp/a.md'); });
  assert.deepEqual(asked(scratch, {}, { runs }), [0, 0, 0], 'the evidence already has a check of a subagent there');
});

test('afterDirectives: many windows that ask a subagent of many calls cost what they are', () => {
  const session = (n) => {
    const f = fake().prompt('시작');
    for (let i = 0; i < n; i += 1) f.tool('Read', { file_path: '/work/shop-api/x' }, { text: 'x' }).directivesIn([{ id: `d${i}`, text: 'x' }], 'Read').end('네.').prompt('다음');
    const s = load(f);
    return { length: n, s, story: buildStory(s), calls: Array.from({ length: n * 10 }, (_, i) => [i, i + 1]) };
  };
  const g = growth(session(4000), session(1000), ({ s, story, calls }) => {
    const after = afterDirectives({ session: s, story, agents: [{ agentId: 'a1', line: null, startTs: null, endTs: null, atWork: false, hasTranscript: true }], acts: () => calls });
    assert.ok(after.size === story.turns.length - 1 && after.get('d0').none, 'all its calls were before the words');
  });
  assert.ok(g.ok, g.detail);
});

test('afterDirectives: a subagent whose clock is behind the session\'s stands where the evidence places it', async () => {
  const behind = (f, res) => f.agent({ type: 'general-purpose', description: 'w', build: (s) => run(s.tick(-600_000), 'npm test', res).end('끝') }).end('끝');
  const words = (f) => f.directivesIn([{ id: 'd1', text: 'README도' }]);
  const old = await indexed(behind(words(edit(fake().prompt('시작'), 'a.js'))));
  assert.deepEqual([old.after.get('d1'), old.evidence.passed], [{ checks: [{ ...PASS, later: true, agent: true }] }, []], 'the edit before the words reads as after its check: the mark says so too');
  const hidden = await indexed(behind(words(run(fake().prompt('시작'), 'npm test')), FAIL));
  assert.deepEqual([hidden.after.get('d1'), hidden.evidence.checks], [undefined, { test: 'pass' }], 'the mark rests on the check before the words: the row says nothing of that kind, and not that none ran');
});

/** A small deterministic generator: the sessions are the same in every run. */
const dice = (seed) => { let s = seed; return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); }; };

test('afterDirectives: the checks after the last words read say what the evidence mark says, whatever came in what order', async () => {
  const seen = { pass: 0, later: 0, fail: 0, masked: 0, agent: 0, none: 0 };
  for (let seed = 1; seed <= 120; seed += 1) {
    const roll = dice(seed);
    const f = fake().prompt('시작');
    const step = (s, name) => [
      () => edit(s, `${name}.js`), () => run(s, 'npm test'), () => run(s, 'npm test', FAIL), () => run(s, 'npm test | tail -3'), () => run(s, 'npm run lint'),
      () => run(s, 'npm test && npx prettier --write .'), () => run(s, 'cd ../other && npm test', FAIL), () => run(s, 'npx prettier --write .', { error: 'no', denial: 'user-rejected' }),
      () => edit(s, '/tmp/n.txt'), () => edit(s, `${name}.js`, { error: 'String to replace not found' }), () => run(s, 'npm run lint', FAIL),
      () => run(s, 'git status'), () => run(s, 'git log'),
    ][roll(13)]();
    const act = (i) => {
      const k = roll(12);
      if (k === 0) f.agent({ type: 'general-purpose', description: `w${i}`, background: roll(2) === 0, build: (sub) => { sub.tick(roll(9000)); for (let j = roll(3); j >= 0; j -= 1) step(sub.tick(roll(8000) - 4000), `s${i}${j}`); if (roll(3)) sub.end('끝'); } });
      else if (k === 1) f.end('네.').prompt('다음');
      else step(f, `m${i}`);
    };
    for (let i = roll(6); i >= 0; i -= 1) act(i);
    f.tool('Read', { file_path: '/work/shop-api/x' }, { text: 'x' }).directivesIn([{ id: 'last', text: 'README도' }], 'Read');
    const landed = { line: f.records.length - 1, ts: f.clock - 200 };
    for (let i = roll(6); i >= 0; i -= 1) {
      step(f.tick(roll(4) ? 0 : -3000), `d${i}`);          // a clock can step back
      if (roll(4) === 0) f.agent({ type: 'general-purpose', description: `d${i}`, background: true, build: (sub) => { step(sub.tick(roll(9000)), `t${i}`); step(sub.tick(-roll(4000)), `u${i}`); } });
    }
    if (roll(3)) f.end('됐습니다.');
    const { evidence, work, after } = await indexed(f);
    const got = after.get('last');
    for (const c of got?.checks ?? []) {
      if (c.elsewhere) continue;
      assert.equal(c.outcome, evidence.checks[c.cat], `seed ${seed}: ${c.cat}`);
      assert.equal(c.outcome === 'pass' && !c.later, evidence.passed.includes(c.cat), `seed ${seed}: ${c.cat} after the last change`);
      seen[c.later ? 'later' : c.outcome] += 1;
      if (c.agent) seen.agent += 1;
    }
    if (got?.none) {
      const checked = evidence.runs.filter((r) => (r.agentId === null ? r.line > landed.line : r.ts >= landed.ts) && !r.elsewhere);
      assert.deepEqual([checked, (work?.changes ?? []).filter((t) => t >= landed.ts)], [[], []], `seed ${seed}: nothing seen, and the evidence holds something`);
      seen.none += 1;
    }
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 0, `no session showed ${what}`);
});

test('afterDirectives: many directives, or one in each of many turns, cost what they are', () => {
  const session = (n, turns) => {
    const f = fake().prompt('시작');
    for (let i = 0; i < n; i += 1) {
      edit(f, `a${i}.js`).directivesIn([{ id: `d${i}`, text: 'x' }], 'Edit');
      run(f, 'npm test');
      if (turns) f.end('네.').prompt('다음');
    }
    const s = load(f);
    return { length: n, s, story: buildStory(s), evidenceDetail: evidenceFor(s) };
  };
  for (const turns of [false, true]) {
    const g = growth(session(4000, turns), session(1000, turns), ({ s, story, evidenceDetail }) => afterDirectives({ session: s, story, evidenceDetail }));
    assert.ok(g.ok, `${turns ? 'turns' : 'one turn'}: ${g.detail}`);
  }
});

test('only the turns that were given a directive are read for their words: a long session with one directive costs no more for its other turns', () => {
  const f = fake();
  for (let n = 0; n < 5; n += 1) edit(f.prompt(`${n}번째`), `src/${n}.js`).end('끝.');
  more(edit(f.directivesIn([{ id: 'd1', text: 'README도' }]), 'README.md'));
  edit(f, 'src/more.js').end('끝.');
  for (let n = 5; n < 9; n += 1) edit(f.prompt(`${n}번째`), `src/${n}.js`).end('끝.');
  const session = load(f);
  const story = buildStory(session);
  const whole = afterDirectives({ session, story });
  assert.deepEqual([...whole.keys()], ['d1', 'd2']);
  const given = (turn) => turn.phases.some((p) => p.directives?.length);
  assert.equal(story.turns.filter(given).length, 1);
  // Whose words a turn opened with is what its windows are built from: asked of a turn with no directive, it throws.
  const turns = story.turns.map((turn) => (given(turn) ? turn : Object.defineProperty({ ...turn }, 'human', { get() { throw new Error(`turn ${turn.n} was read for its words`); } })));
  assert.deepEqual(afterDirectives({ session, story: { ...story, turns } }), whole);
});
