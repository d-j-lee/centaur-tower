// src/core/flow.js: what happened since the human last looked (LS-3) and the ledger of what left the machine (LS-9) —
// counts only, computed once in core (sinceOf, sinceBaseline, fleetSince, decisionsOf). The session model's new fields
// (prs, rateLimit, a command's outbound, the six wake kinds) are the field contract's: the tests set them by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, growth, load, T0 } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { changedFilesOf, sinceOf, sinceBaseline, fleetSince, decisionsOf, liteOf } from '../../src/core/flow.js';
import { evidenceFor } from '../../src/core/evidence.js';

const P = '/work/shop-api/';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DENIED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const AUTO = { ci_review: 0, monitor: 0, restart: 0, task_done: 0, peer: 0, tower: 0, other: 0 };
const edit = (file) => ({ file_path: `${P}${file}`, old_string: 'a', new_string: 'b' });
/** A command the session ran, found by the start of its text. */
const command = (s, head) => s.commands.find((c) => c.cmd.startsWith(head));
/** The wake events in order, given the field contract's kinds (normalize.js wakeKind after LS-6). */
const wakes = (s, kinds) => s.events.filter((e) => e.k === 'W').forEach((e, i) => { e.wake = kinds[i]; });

/**
 * A human turn that edits and passes its test, the human looks, then an hour of automatic work: a task reports back and
 * the session edits two files and pushes, CI wakes it and the test fails, it compacts, another agent writes, a workflow
 * run fails, and a rate limit stops it.
 */
function awayStretch() {
  const f = fake().prompt('결제 고쳐줘').tool('Edit', edit('pay.js')).tool('Bash', { command: 'npm test' }, { text: '12 passing' }).end('고쳤습니다.');
  const seenAt = f.clock + MIN;
  f.tick(HOUR).wake('task', { taskId: 'b1' }).tool('Edit', edit('pay.js')).tool('Edit', edit('ledger.js')).tool('Edit', edit('ledger.js'))
    .tool('Edit', edit('gone.js'), { error: 'File has not been read yet.' })
    .tool('Bash', { command: 'git push origin feat/pay' }, { text: '' }).end('푸시했습니다.');
  f.wake('remote').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n1 failing' }).end('CI가 실패했습니다.');
  f.compact({ preTokens: 368_000 });
  f.wake('peer').workflow({ name: 'audit' }).end('감사를 띄웠습니다.');
  f.tick(10 * MIN).notify(f.workflows[0].taskId, { status: 'failed' });
  const s = load(f);
  wakes(s, ['task_done', 'ci_review', 'peer']);
  command(s, 'git push').outbound = [{ kind: 'push', remote: 'origin', branch: 'feat/pay', force: false }];
  s.prs = [{ number: 3, url: 'https://github.com/o/r/pull/3', t: T0 }, { number: 7, url: 'https://github.com/o/r/pull/7', t: seenAt + 30 * MIN }];
  s.rateLimit = { type: 'seven_day', status: 'rejected', resetsAt: f.clock + 11 * HOUR, t: f.clock };
  return { f, s, seenAt };
}

test('sinceBaseline: the later of when the human last looked and when they last prompted', () => {
  const s = load(fake().prompt('go').end('ok'));
  assert.equal(sinceBaseline(s.lastPromptTs + HOUR, s), s.lastPromptTs + HOUR);
  assert.equal(sinceBaseline(s.lastPromptTs - HOUR, s), s.lastPromptTs, 'a look before the last prompt: the prompt');
  assert.equal(sinceBaseline(null, s), s.lastPromptTs);
  assert.equal(sinceBaseline(0, s), s.lastPromptTs, 'never looked');
  assert.equal(sinceBaseline(T0, { lastPromptTs: null }), T0);
  assert.equal(sinceBaseline(null, {}), null);
});

test('sinceOf: counts of what happened since then — turns by what woke them, compactions, runs ended, checks before and now, files, pushes and PRs, a rate-limit stop', () => {
  const { s, seenAt } = awayStretch();
  const from = sinceBaseline(seenAt, s);
  assert.equal(from, seenAt);
  assert.deepEqual(sinceOf(s, from), {
    from,
    turns: { human: 0, auto: { ...AUTO, task_done: 1, ci_review: 1, peer: 1 } },
    compactions: 1,
    runsEnded: { completed: 0, failed: 1, killed: 0, lost: 0 },
    checks: { before: 'verified', now: 'failing' },
    filesChanged: 2,
    filesAtLeast: false,
    outbound: { push: 1, pr: 1 },
    rateLimited: 1,
  });
  // From before the first prompt, the human's turn and its file count too, and nothing was checked before it.
  const all = sinceOf(s, T0 - 1);
  assert.deepEqual([all.turns.human, all.filesChanged, all.checks.before, all.outbound.pr], [1, 2, 'na', 2]);
  // The evidence the caller already has (the index's, with its subagents' work) is the state now.
  assert.equal(sinceOf(s, from, { evidence: { ...evidenceFor(s), state: 'unclear' } }).checks.now, 'unclear');
});

test('sinceOf: nothing since — zeros, not sentences', () => {
  const { s, f } = awayStretch();
  assert.deepEqual(sinceOf(s, f.clock + HOUR), {
    from: f.clock + HOUR, turns: { human: 0, auto: AUTO }, compactions: 0, runsEnded: { completed: 0, failed: 0, killed: 0, lost: 0 },
    checks: { before: 'failing', now: 'failing' }, filesChanged: 0, filesAtLeast: false, outbound: { push: 0, pr: 0 }, rateLimited: 0,
  });
  const empty = sinceOf(null, null);
  assert.deepEqual([empty.from, empty.compactions, empty.checks], [null, 0, { before: null, now: null }]);
});

test('sinceOf: a failed push left nothing; a merge is a PR event; without pull-request links a PR the session created counts', () => {
  const f = fake().prompt('go').end('ok');
  const from = f.clock;
  f.tick(MIN).wake('remote').tool('Bash', { command: 'git push --force origin main' }, { error: 'rejected' })
    .tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://github.com/o/r/pull/9' })
    .tool('Bash', { command: 'gh pr merge 9 --squash' }, { text: 'merged' })
    .tool('mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pullNumber: 8 }, { text: 'merged' }).end('합쳤습니다.');
  const s = load(f);
  command(s, 'git push').outbound = [{ kind: 'push', remote: 'origin', branch: 'main', force: true }];
  command(s, 'gh pr create').outbound = [{ kind: 'pr_create' }];
  command(s, 'gh pr merge').outbound = [{ kind: 'pr_merge', number: 9 }];
  assert.deepEqual(sinceOf(s, from).outbound, { push: 0, pr: 3 }, 'created, merged by gh, merged through the MCP tool');
  s.prs = [{ number: 9, url: 'https://github.com/o/r/pull/9', t: from + 2 * MIN }];
  assert.deepEqual(sinceOf(s, from).outbound, { push: 0, pr: 3 }, 'with the links, the link is the PR opened: the create command is not counted twice');
});

test('sinceOf counts a push, a pull request and a merge whose call was cut off as it counts any other; the ledger tells them apart', () => {
  const cut = { text: 'half of it', interrupted: true };
  const f = fake().prompt('go').end('ok');
  const from = f.clock;
  f.tick(MIN).wake('remote').tool('Bash', { command: 'git push origin main' }, cut).tool('Bash', { command: 'git push origin main' }, { text: '' })
    .tool('Bash', { command: 'gh pr create --fill' }, cut).tool('Bash', { command: 'gh pr merge 9' }, cut).end('ok');
  const s = load(f);
  assert.deepEqual(sinceOf(s, from).outbound, { push: 2, pr: 2 });
  const rows = decisionsOf({ intents: s.intents, story: buildStory(s), commands: s.commands }).filter((d) => d.kind === 'push' || d.kind === 'pr');
  assert.deepEqual(rows.map((d) => [d.kind, d.outcome, d.cut ?? null]), [['push', null, true], ['push', null, null], ['pr', 'opened', true], ['pr', 'merged', true]]);
});

test('sinceOf: the wake kinds before the field contract read as the nearest of its six; a run a restart named counts as lost when the restart came', () => {
  const f = fake().prompt('go').end('ok');
  const from = f.clock;
  f.tick(MIN).wake('task', { taskId: 'b1' }).end('a').wake('remote').end('b').wake('peer').end('c').workflow({ name: 'nightly', lost: true }).end('d');
  f.tick(MIN).restart([{ desc: 'nightly', taskId: f.workflows[0].taskId }]);
  const s = load(f);
  wakes(s, ['task', 'schedule', 'something-new']);
  assert.deepEqual(sinceOf(s, from).turns.auto, { ...AUTO, task_done: 1, other: 2 });
  // The session model keeps, for each task its restarts named, the time of the restart that named it.
  assert.deepEqual(sinceOf(s, from).runsEnded, { completed: 0, failed: 0, killed: 0, lost: 1 }, 'work a restart killed is in the count');
  assert.equal(sinceOf(s, s.restart.t).runsEnded.lost, 0, 'lost before the look');
  const timed = { ...s, restartLost: new Map([[f.workflows[0].taskId, from - 1]]) };
  assert.equal(sinceOf(timed, from).runsEnded.lost, 0, 'a time kept for the task says when');
  // The jobs the caller read (with the run records on disk) decide over the session's notices.
  const jobs = { runs: [{ status: 'completed', endTs: from + 30_000 }, { status: 'killed', endTs: from - 1 }, { status: 'running', endTs: null }] };
  assert.deepEqual(sinceOf(s, from, { jobs }).runsEnded, { completed: 1, failed: 0, killed: 0, lost: 0 });
});

test('sinceOf: the files changed are the project\'s, as the session counts its changes — no scratch file, one file once wherever the session stood', () => {
  const f = fake().prompt('go').end('ok');
  const from = f.clock;
  f.tick(MIN).wake('remote')
    .tool('Write', { file_path: '/root/.claude/plans/plan.md', content: 'x' })
    .tool('Write', { file_path: '/tmp/notes.txt', content: 'x' })
    .tool('Edit', edit('src/a/index.js'))
    .tool('Edit', edit('src/b/index.js'));
  f.cwd = `${P}src`;
  f.tool('Edit', edit('src/a/index.js')).end('ok');
  const s = load(f);
  const named = new Set(s.changes.filter((c) => c.t > from && c.p).map((c) => c.p));
  assert.deepEqual([...named], [`${P}src/a/index.js`, `${P}src/b/index.js`], 'the session\'s own changes');
  assert.equal(sinceOf(s, from).filesChanged, 2);
});

test('sinceOf reads the events after the baseline, not the whole session', () => {
  const f = fake().prompt('go');
  for (let i = 0; i < 300; i += 1) f.tool('Read', { file_path: `${P}f${i}.js` }, { text: 'x' });
  f.end('read them');
  const from = f.clock;
  f.tick(MIN).wake('remote').tool('Edit', edit('a.js')).end('ok');
  const s = load(f);
  const events = s.events;
  let older = 0;
  const firstNew = events.findIndex((e) => e.t > from);
  s.events = new Proxy(events, { get(target, key) { if (typeof key === 'string' && /^\d+$/.test(key) && Number(key) < firstNew) older += 1; return Reflect.get(target, key); } });
  const since = sinceOf(s, from);
  assert.deepEqual([since.filesChanged, since.turns.auto.other + since.turns.auto.ci_review], [1, 1]);
  assert.ok(firstNew > 300 && older <= 1, `${older} reads of events before the baseline, of ${firstNew}`);
});

test('fleetSince: the counters summed over the rows, and how many sessions had anything', () => {
  const { s, seenAt } = awayStretch();
  const one = sinceOf(s, seenAt);
  const quiet = sinceOf(s, s.lastTs + HOUR);
  const rows = [{ id: 'a', since: one }, { id: 'b', since: one }, { id: 'c', since: quiet }, { id: 'd' }];
  assert.deepEqual(fleetSince(rows), {
    sessions: 2,
    turns: { human: 0, auto: { ...AUTO, task_done: 2, ci_review: 2, peer: 2 } },
    compactions: 2, runsEnded: { completed: 0, failed: 2, killed: 0, lost: 0 }, filesChanged: 4, filesAtLeast: false, outbound: { push: 2, pr: 2 }, rateLimited: 2,
  });
  assert.equal(fleetSince(null).sessions, 0);
});

// ── LS-9: what left the machine, in the ledger ───────────────────────────────────────────────────────────────────────
test('decisionsOf: pushes, one per turn and branch with how many, and PRs — opened at their first link, merged by gh or the MCP tool', () => {
  const f = fake().prompt('배포 준비').tool('Bash', { command: 'git push origin feat/pay' }, { text: '' }).tool('Bash', { command: 'git push origin feat/pay' }, { text: '' })
    .tool('Bash', { command: 'git push -f origin main' }, { text: '' }).tool('Bash', { command: 'git push origin nope' }, { error: 'rejected' }).end('푸시했습니다.');
  f.prompt('PR 합쳐').tool('Bash', { command: 'git push origin feat/pay' }, { text: '' }).tool('Bash', { command: 'gh pr merge 7 --squash' }, { text: 'merged' })
    .tool('mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pullNumber: 8 }, { text: 'merged' }).end('합쳤습니다.');
  const s = load(f);
  const pushes = s.commands.filter((c) => c.cmd.startsWith('git push'));
  const branch = (c) => c.cmd.split(' ').at(-1);
  for (const c of pushes) c.outbound = [{ kind: 'push', remote: 'origin', branch: branch(c), force: c.cmd.includes(' -f ') }];
  command(s, 'gh pr merge').outbound = [{ kind: 'pr_merge', number: 7 }];
  const story = buildStory(s);
  const linkAt = story.turns[1].start + 1;
  const prs = [{ number: 7, url: 'https://github.com/o/r/pull/7', t: linkAt }];
  const out = decisionsOf({ intents: s.intents, story, commands: s.commands, prs });
  const outward = out.filter((d) => d.kind === 'push' || d.kind === 'pr').map((d) => [d.kind, d.ref, d.text ?? null, d.n ?? null, d.force ?? false, d.outcome ?? null, d.number ?? null]);
  assert.deepEqual(outward, [
    ['push', 1, 'feat/pay', 2, false, null, null],
    ['push', 1, 'main', 1, true, null, null],
    ['pr', 2, null, null, false, 'opened', 7],      // linked as the second turn began, before its push
    ['push', 2, 'feat/pay', 1, false, null, null],
    ['pr', 2, null, null, false, 'merged', 7],
    ['pr', 2, null, null, false, 'merged', 8],
  ]);
  const opened = out.find((d) => d.kind === 'pr' && d.outcome === 'opened');
  assert.deepEqual([opened.ts, opened.url], [linkAt, 'https://github.com/o/r/pull/7']);
  // Without commands and links (a caller that has neither), only what the story shows: the MCP tool's merge.
  assert.deepEqual(decisionsOf({ intents: s.intents, story }).filter((d) => d.kind === 'push' || d.kind === 'pr').map((d) => [d.kind, d.outcome]), [['pr', 'merged']]);
});

test('a PR opened through the MCP tool is in the ledger and the count where the session has no pull-request links; one that failed is not', () => {
  const create = { owner: 'o', repo: 'r', title: 't', head: 'feat', base: 'main' };
  const f = fake().prompt('PR 올려').tool('mcp__github__create_pull_request', create, { error: 'Validation Failed' })
    .tool('mcp__github__create_pull_request', create, { text: '{"number":12}' })
    .tool('mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pullNumber: 12 }, { text: 'merged' }).end('합쳤습니다.');
  const s = load(f);
  const story = buildStory(s);
  const rows = (prs) => decisionsOf({ intents: s.intents, story, commands: s.commands, prs }).filter((d) => d.kind === 'pr').map((d) => [d.outcome, d.number ?? null]);
  assert.deepEqual(rows([]), [['opened', null], ['merged', 12]]);
  assert.deepEqual(sinceOf(s, null).outbound, { push: 0, pr: 2 });
  // Where Claude Code linked the session's PRs, its link is the PR opened: the tool's call is not counted again.
  const prs = [{ number: 12, url: 'https://github.com/o/r/pull/12', t: f.clock + 1 }];
  assert.deepEqual(rows(prs), [['merged', 12], ['opened', 12]]);
  assert.deepEqual(sinceOf({ ...s, prs }, null).outbound, { push: 0, pr: 2 });
});

test('a pull request row carries its repository, a link says it is one, and the repositories show only when the ledger holds two', () => {
  const f = fake().prompt('go').prLink(7, { repo: 'acme/web' })
    .tool('Bash', { command: 'gh pr merge 7 -R Acme/Web --squash' }, { text: 'merged' })
    .tool('Bash', { command: 'gh pr merge 7 --squash' }, { text: 'merged' })
    .tool('mcp__github__merge_pull_request', { owner: 'acme', repo: 'web', pullNumber: 8 }, { text: 'merged' }).end('ok');
  const ledger = (x) => { const s = load(x); return decisionsOf({ intents: s.intents, story: buildStory(s), commands: s.commands, prs: s.prs }).filter((d) => d.kind === 'pr'); };
  const facts = (d) => [d.outcome, d.number, d.repo, d.linked ?? false, d.showRepo ?? false];
  // One repository, however it is written: nothing more to say. A merge that names none stays without one (no guess).
  assert.deepEqual(ledger(f).map(facts), [
    ['opened', 7, 'acme/web', true, false], ['merged', 7, 'Acme/Web', false, false], ['merged', 7, null, false, false], ['merged', 8, 'acme/web', false, false],
  ]);
  const two = ledger(f.prompt('more').tool('mcp__github__merge_pull_request', { owner: 'acme', repo: 'api', pullNumber: 7 }, { text: 'merged' }).end('ok'));
  assert.deepEqual(two.map(facts), [
    ['opened', 7, 'acme/web', true, true], ['merged', 7, 'Acme/Web', false, true], ['merged', 7, null, false, true], ['merged', 8, 'acme/web', false, true], ['merged', 7, 'acme/api', false, true],
  ]);
  assert.ok(ledger(fake().prompt('go').tool('Bash', { command: 'gh pr merge 3' }, { text: 'ok' }).end('ok')).every((d) => d.repo === null && !('showRepo' in d) && !('linked' in d)));
});

test('links of one pull request are one row, whatever the case of its repository or whether the record names it; an unknown repository joins none', () => {
  const at = (min) => T0 + min * MIN;
  const url = (repo) => `https://github.com/${repo}/pull/7`;
  const prs = [
    { number: 7, url: url('acme/web'), repo: 'acme/web', t: at(1) }, { number: 7, url: url('Acme/Web'), repo: 'Acme/Web', t: at(2) },
    { number: 7, url: url('acme/web'), repo: null, t: at(3) },
    { number: 7, url: null, repo: null, t: at(4) }, { number: 7, url: null, repo: null, t: at(5) },
  ];
  const rows = decisionsOf({ prs }).filter((d) => d.kind === 'pr');
  assert.deepEqual(rows.map((d) => [d.ts, d.number, d.repo]), [[at(1), 7, 'acme/web'], [at(4), 7, null]]);
  assert.deepEqual(sinceOf({ prs }, null).outbound, { push: 0, pr: 2 });
});

test('liteOf carries the pushes and the PRs in its ledger, from the detail\'s commands and links', () => {
  const f = fake().prompt('go').tool('Bash', { command: 'git push origin feat/pay' }, { text: '' }).end('ok');
  const s = load(f);
  command(s, 'git push').outbound = [{ kind: 'push', remote: 'origin', branch: 'feat/pay', force: false }];
  const lite = liteOf({ story: buildStory(s), intents: s.intents, commands: s.commands, prs: [{ number: 4, url: 'https://github.com/o/r/pull/4', t: f.clock }] });
  assert.deepEqual(lite.decisions.filter((d) => d.kind !== 'prompt').map((d) => [d.kind, d.text ?? d.number]), [['push', 'feat/pay'], ['pr', 4]]);
  assert.equal(lite.commands, undefined, 'the commands stay out of the lite detail');
});

test('changedFilesOf: one file however it is spelled; its lines are added up; scratch, failed and read files are not in it', () => {
  const f = fake({ cwd: 'C:\\Repo' }).prompt('go')
    .tool('Edit', { file_path: 'C:\\Repo\\src\\A.ts', old_string: 'a', new_string: 'b\nc' })
    .tool('Edit', { file_path: '/c/Repo/src/a.ts', old_string: 'a', new_string: 'b' })
    .tool('Write', { file_path: 'c:/repo/src/A.ts', content: 'x\ny\nz' })
    .tool('Write', { file_path: 'C:\\Repo\\README.md', content: 'x' })
    .tool('Write', { file_path: 'C:\\Users\\me\\AppData\\Local\\Temp\\plan.md', content: 'x' })
    .tool('Edit', { file_path: 'C:\\Repo\\gone.ts', old_string: 'a', new_string: 'b' }, { error: 'File has not been read yet.' })
    .tool('Read', { file_path: 'C:\\Repo\\only-read.ts' }, { text: 'x' }).end('ok');
  assert.deepEqual(changedFilesOf(load(f)), { n: 2, added: 7, removed: 2, atLeast: false });
  const posix = fake().prompt('go').tool('Edit', edit('a.js')).tool('Edit', edit('A.js')).end('ok');
  assert.equal(changedFilesOf(load(posix)).n, 2, 'on a POSIX path the case tells two files apart');
  const relative = (file) => ({ ...edit(file), file_path: file });
  const moved = fake().prompt('go').tool('Edit', relative('src/a.js'));
  moved.cwd = `${P}src`;
  moved.tool('Edit', relative('a.js')).tool('Edit', edit('src/a.js')).end('ok');
  // One file only that way: read from where the session started, or from where it is now, one of the two is another file.
  assert.equal(changedFilesOf(load(moved)).n, 1, 'a relative path is read from where the session stood when it wrote it');
  const home = fake().prompt('go').tool('Edit', relative('~/notes.md'));
  home.cwd = `${P}src`;
  home.tool('Edit', relative('~/notes.md')).end('ok');
  assert.equal(changedFilesOf(load(home)).n, 1, 'a path under "~" is one file from either directory');
  assert.deepEqual(changedFilesOf(null), { n: 0, added: 0, removed: 0, atLeast: false });
});

test('changedFilesOf: "at least" when a command that changes files ran in the window and was not denied — ended, failed or still running', () => {
  const sed = { command: "sed -i 's/a/b/' src/x.js" };
  const count = (build, from = null) => { const s = load(build(fake().prompt('go').tool('Edit', edit('a.js')))); const c = changedFilesOf(s, from); return [c.n, c.atLeast]; };
  assert.deepEqual(count((f) => f.tool('Bash', { command: 'npm test' }, { text: 'ok' })), [1, false], 'a test changes no file');
  assert.deepEqual(count((f) => f.tool('Bash', sed, { text: '' })), [1, true]);
  assert.deepEqual(count((f) => f.tool('Bash', sed, { error: 'Exit code 1\nsed: no such file' })), [1, true], 'it may have written before it stopped');
  assert.deepEqual(count((f) => f.pending('Bash', sed)), [1, true], 'still running');
  assert.deepEqual(count((f) => f.tool('Bash', sed, { error: DENIED })), [1, false], 'denied: it never ran');
  assert.deepEqual(count((f) => f.tool('Bash', sed, { text: '' }).tick(MIN).tool('Edit', edit('b.js')), T0 + MIN), [1, false], 'it ran before the baseline');
});

test('changedFilesOf: the files of its subagents (extra.touched) count once with its own, and only those after the baseline', () => {
  const s = load(fake().prompt('go').tool('Edit', edit('a.js')).end('ok'));
  const key = (file) => `${P}${file}`;
  const by = (t, file, o = {}) => ({ t, key: file && key(file), path: file && key(file), added: 2, removed: 1, agentId: 'x', ...o });
  const touched = [by(T0 + MIN, 'a.js'), by(T0 + MIN, 'b.js'), by(T0 + 3 * MIN, 'b.js'), by(T0 + 3 * MIN, 'c.js', { open: true })];
  assert.deepEqual(changedFilesOf(s, null, { touched }), { n: 3, added: 9, removed: 5, atLeast: false }, 'a file whose edit has no result yet counts');
  assert.deepEqual(changedFilesOf(s, T0 + 2 * MIN, { touched }), { n: 2, added: 4, removed: 2, atLeast: false });
  assert.deepEqual(changedFilesOf(s, T0 + 2 * MIN, { touched: [by(T0 + MIN, null), by(T0 + 3 * MIN, null, { added: 0, removed: 0 })] }), { n: 0, added: 0, removed: 0, atLeast: true }, 'a subagent\'s shell command names no file');
  assert.equal(changedFilesOf(s, T0 + 4 * MIN, { touched: [by(T0 + MIN, null)] }).atLeast, false);
});

test('sinceOf and fleetSince say when the count of files is a floor', () => {
  const f = fake().prompt('go').end('ok');
  const from = f.clock;
  f.tick(MIN).wake('remote').tool('Edit', edit('a.js')).tool('Bash', { command: "sed -i 's/a/b/' src/x.js" }, { text: '' }).end('ok');
  const since = sinceOf(load(f), from);
  assert.deepEqual([since.filesChanged, since.filesAtLeast], [1, true]);
  const touched = [{ t: from + MIN, key: `${P}b.js`, path: `${P}b.js`, added: 1, removed: 0 }];
  assert.equal(sinceOf(load(f), from, { extra: { touched } }).filesChanged, 2, 'with the files its subagents changed');
  const exact = { filesChanged: 2, filesAtLeast: false };
  assert.deepEqual([fleetSince([{ since }, { since: exact }]), fleetSince([{ since: exact }])].map((x) => [x.filesChanged, x.filesAtLeast]), [[3, true], [2, false]]);
});

test('changedFilesOf grows with the session\'s changes, not with their square', () => {
  const session = (n) => load(Array.from({ length: n }, (_, i) => i).reduce((f, i) => f.tool('Edit', edit(`src/f${i % (n / 2)}.js`)), fake().prompt('go')));
  const small = 'x'.repeat(500);
  const large = 'x'.repeat(2000);
  const sessions = new Map([[small, session(500)], [large, session(2000)]]);
  assert.equal(changedFilesOf(sessions.get(large)).n, 1000);
  const g = growth(large, small, (x) => changedFilesOf(sessions.get(x)));
  assert.ok(g.ok, g.detail);
});
