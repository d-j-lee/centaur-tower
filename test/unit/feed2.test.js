// Feed v2 (D36): prompts on one line, checks that prove nothing counted rather than told, small wake turns
// folded, subagents, runs, directives and approvals as news, the live line in the session's own words.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, growth, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { contextInfo } from '../../src/core/metrics.js';
import { createSession, ingestLine } from '../../src/core/session.js';
import { newMemory, observe, liveOf, labelOf, recap, liveCountsKey, CATCH_UP_PHASES } from '../../src/core/feed.js';
import { HELD_WHY } from '../../src/core/release.js';
import { linesOf, viewOf, awayRows } from '../../src/cli/lines.js';
import { cells, paint } from '../../src/cli/term.js';
import { setLang, t } from '../../web/js/i18n.js';
import { liveLine, signalWords, STATE_STYLE, STATE_GLYPH } from '../../web/js/words.js';

const P = '/work/shop-api/';
const SEC = 1000;
setLang('ko');

/** What the index hands the feed for one session (src/cli/lines.js viewOf), built from the same core functions. */
function view(f, { after = SEC, registry = null, session = null, ...extra } = {}) {
  const s = session ?? load(f);
  const now = s.lastTs + after;
  const status = inferStatus(s, { now, registry });
  const evidence = evidenceFor(s);
  return {
    id: s.id, title: '결제 버그', project: 'shop-api', branch: 'main', northStar: null,
    status, attention: attentionFor(s, status, { now, evidence }), story: buildStory(s), evidence,
    activity: { tool: null, task: null }, context: contextInfo(s), ...extra,
  };
}
const kinds = (beats) => beats.map((b) => b.kind);
const read = (f, name) => f.tool('Read', { file_path: `${P}${name}` }, { text: 'x' });
const edit = (f, name = 'a.js') => f.tool('Edit', { file_path: `${P}${name}`, old_string: 'a', new_string: 'b' });
const draw = (beat) => linesOf(beat).map((pieces) => paint(pieces)).join('\n');

test('a prompt of three lines is told as its first line and ↵+2; CR, ESC and U+2028 are marked, a newline never shows as a code point', () => {
  const f = fake().prompt(`결제 모듈을 리팩터링하고\r 부분 환불 API를 추가해줘.${String.fromCharCode(0x1b)}[2J${String.fromCharCode(0x2028)}\n기존 /charge 응답 형식은 유지해.\n테스트도.`);
  read(f.say('살펴봅니다.'), 'a.js');
  const turn = observe(newMemory(), view(f)).find((b) => b.kind === 'turn');
  const out = draw(turn);
  assert.match(out, /▍나 {2}결제 모듈을 리팩터링하고⟨U\+000D⟩ 부분 환불 API를 추가해줘\.⟨U\+001B⟩\[2J⟨U\+2028⟩ ↵\+2$/);
  assert.ok(!out.includes('⟨U+000A⟩'), out);
});

test('checks that prove nothing are counted in their phase, not told; a pass or a fail here is still told; checks: all tells every one', () => {
  const build = () => {
    const f = fake().prompt('고쳐줘').say('수정하고 확인합니다.');
    edit(f).tool('Bash', { command: 'npm test 2>&1 | tail -5' }, { text: 'ok' })
      .tool('Bash', { command: 'env -C ../other npm test' }, { text: 'ok' })
      .tool('Bash', { command: 'npx tsc --noEmit' }, { text: '' })
      .end('고쳤습니다.');
    return f;
  };
  const beats = observe(newMemory(), view(build()));
  const checks = beats.filter((b) => b.kind === 'check');
  assert.deepEqual(checks.map((c) => [c.cmd, c.outcome]), [['npx tsc --noEmit', 'pass']]);
  const done = beats.find((b) => b.kind === 'done');
  assert.deepEqual(done.quiet, { masked: 1, elsewhere: 1 });
  assert.match(draw(done), /가려진 검사 1 · 다른 트리의 검사 1/);
  const all = observe(newMemory(), view(build()), { checks: 'all' }).filter((b) => b.kind === 'check');
  assert.deepEqual(all.map((c) => [c.outcome, c.elsewhere]), [['masked', false], ['pass', true], ['pass', false]]);
  // a failure is told as it was
  const f = fake().prompt('go').say('돌립니다.');
  edit(f).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n1 failing' }).end('실패합니다.');
  assert.deepEqual(observe(newMemory(), view(f)).filter((b) => b.kind === 'check').map((c) => c.outcome), ['fail']);
});

test('a check\'s beat carries the exit code the record says, and none where it says none: the failure\'s 1 is filled in, not read', () => {
  const f = fake().prompt('go').say('돌립니다.');
  edit(f).tool('Bash', { command: 'npm test' }, { error: 'Exit code 2\n1 failing' }).tool('Bash', { command: 'npm run lint' }, { error: 'spawn failed' })
    .tool('Bash', { command: 'npx tsc --noEmit' }, { text: '' }).end('실패합니다.');
  assert.deepEqual(observe(newMemory(), view(f)).filter((b) => b.kind === 'check').map((c) => [c.cmd, c.outcome, c.exit]),
    [['npm test', 'fail', 2], ['npm run lint', 'fail', null], ['npx tsc --noEmit', 'pass', 0]]);
});

test('a small wake turn is one wake beat when it closes; one that edits is told in full', () => {
  const mem = newMemory();
  const f = fake().prompt('빌드 돌려 둬').say('백그라운드로 돌립니다.');
  read(f, 'a.js').end('돌려 두었습니다.');
  observe(mem, view(f));
  f.wake('task', { taskId: 'b0001', status: 'completed' });
  read(f, 'dist/out.log');
  // still open: nothing is said yet, it may still grow
  assert.deepEqual(observe(mem, view(f, { registry: { alive: true, status: 'busy' } })), []);
  f.end('빌드 산출물을 정리했습니다.');
  const beats = observe(mem, view(f));
  assert.deepEqual(kinds(beats), ['wake']);
  assert.deepEqual([beats[0].wake, beats[0].report], ['task_done', '빌드 산출물을 정리했습니다.']);
  assert.match(draw(beats[0]), /^\d\d:\d\d ⚙ 백그라운드 작업이 끝나 이어진 턴 {2}빌드 산출물을 정리했습니다\./, 'led by the glyph of what woke it (words.js WAKE_GLYPH) and its words, the ones every surface says (wakeLabel)');
  assert.deepEqual(observe(mem, view(f)), []);

  const g = fake().prompt('go').end('네.');
  const gm = newMemory();
  observe(gm, view(g));
  g.wake('task', { taskId: 'b0002' }).say('산출물을 고칩니다.');
  edit(g).end('고쳤습니다.');
  assert.deepEqual(kinds(observe(gm, view(g))), ['turn', 'phase', 'done', 'end']);

  // Compacted before the next look: its line still says the report, at the report's place, and hands the turn back.
  for (const [what, then] of [['at rest', (h) => h], ['the next prompt already in', (h) => h.prompt('다음')]]) {
    const h = fake().prompt('go').end('네.');
    const hm = newMemory();
    observe(hm, view(h));
    h.wake('task', { taskId: 'b0003', status: 'completed' }).end('빌드가 끝났습니다.');
    const at = view(h).story.turns.at(-1).final.line;
    then(h.compact());
    const [wake] = observe(hm, view(h));
    assert.deepEqual([wake.kind, wake.report, Math.floor(wake.at), wake.yourTurn], ['wake', '빌드가 끝났습니다.', at, what === 'at rest'], what);
    assert.ok(!observe(hm, view(h)).some((b) => b.kind === 'wake' || b.kind === 'end'), `${what}: once`);
  }
});

test('a wake turn that grows past the fold is told from its first settled phase', () => {
  const mem = newMemory();
  const f = fake().prompt('go').end('네.');
  observe(mem, view(f));
  f.wake('peer', { text: '리뷰 결과를 보냅니다.' }).say('리뷰를 반영합니다.');
  read(f, 'a.js');
  assert.deepEqual(observe(mem, view(f, { registry: { alive: true, status: 'busy' } })), []);
  read(f, 'b.js');
  read(f, 'c.js');
  const beats = observe(mem, view(f, { registry: { alive: true, status: 'busy' } }));
  assert.deepEqual(kinds(beats), ['turn', 'phase']);
  assert.equal(beats[1].title, '리뷰를 반영합니다.');
});

/** The view as `centaur watch` builds it from the index's detail: with the session's commands, as shell.js judged them. */
const watched = (f, extra = {}) => { const s = load(f); return view(f, { session: s, commands: s.commands, ...extra }); };
/** A turn the human opened and that is over, then a turn a background task's notice opened. */
const woken = (prompt = '검증 끝나면 병합하고 푸시해 둬') => {
  const f = fake().prompt(prompt).say('검증을 기다립니다.');
  read(f, 'a.js').end('검증이 끝나면 병합하겠습니다.');
  return f;
};

test('a wake turn is folded only when it changed nothing and failed nothing: a command that changes the tree, a failed call or a change of evidence is told in full', () => {
  // A command shell.js says changes the tree (merge, rm -rf): the turn, its work, its report, the evidence and the turn handed back.
  const f = woken();
  const mem = newMemory();
  observe(mem, watched(f));
  f.wake('task', { taskId: 'b0001', status: 'completed' });
  f.tool('Bash', { command: 'git merge --no-ff p2/P1 && git push --force origin main' }, { text: 'ok' })
    .tool('Bash', { command: 'rm -rf src/legacy' }, { text: '' }).end('병합하고 푸시했습니다.');
  const beats = observe(mem, watched(f));
  assert.ok(!kinds(beats).includes('wake'), kinds(beats).join());
  const end = beats.find((b) => b.kind === 'end');
  assert.ok(end, kinds(beats).join());
  const told = beats.map(draw).join('\n');
  assert.match(told, /실행 2/);
  assert.match(told, /◆ 보고 {2}병합하고 푸시했습니다\./);
  assert.match(told, /검사 없음 · 이후 수정 2건/);
  assert.match(told, /──── 내 차례 ────/);

  // The same on a first look, when the feed has no earlier evidence to compare with: the command alone decides.
  assert.ok(!kinds(observe(newMemory(), watched(f))).includes('wake'));
  // And with a view that does not carry the commands (as the verifier built it): a shell command nobody vouched for, and evidence that moved.
  const bare = newMemory();
  const g = woken();
  observe(bare, view(g));
  g.wake('task', { taskId: 'b0001' });
  g.tool('Bash', { command: 'printf x >> .git/info/exclude' }, { text: '' }).end('제외 목록에 넣었습니다.');
  assert.ok(!kinds(observe(bare, view(g))).includes('wake'));

  // Two calls that failed: told in full, with the errors.
  const h = woken();
  const hm = newMemory();
  observe(hm, watched(h));
  h.wake('task', { taskId: 'b0001' });
  h.tool('Bash', { command: 'git push origin main' }, { error: 'Exit code 1\n! [rejected] main -> main (fetch first)' })
    .tool('Bash', { command: 'git push origin main' }, { error: 'Exit code 1\n! [rejected]' }).end('푸시가 거부되어 멈춥니다.');
  const failed = observe(hm, watched(h));
  assert.ok(!kinds(failed).includes('wake'), kinds(failed).join());
  assert.match(failed.map(draw).join('\n'), /실행 2 \(오류 2\)/);

  // A call that was denied is no error of the turn, and still something the human is told in full.
  const d = woken();
  const dm = newMemory();
  observe(dm, watched(d));
  d.wake('task', { taskId: 'b0001' });
  d.tool('mcp__github__get_me', {}, { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' }).end('거부되어 멈춥니다.');
  const refused = observe(dm, watched(d));
  assert.ok(!kinds(refused).includes('wake'), kinds(refused).join());
  assert.doesNotMatch(refused.map(draw).join('\n'), /오류/);

  // Evidence that changed while it ran (a subagent's change the feed sees only as evidence): told in full.
  const k = woken();
  const km = newMemory();
  const before = watched(k);
  observe(km, before);
  k.wake('task', { taskId: 'b0001' });
  read(k, 'dist/out.log').end('산출물을 확인했습니다.');
  const moved = watched(k);
  moved.evidence = { ...moved.evidence, state: 'none', editsAfter: 1 };
  assert.ok(!kinds(observe(km, moved)).includes('wake'));

  // A turn that failed on an API error is told in full, as a failure.
  const p = woken();
  const pm = newMemory();
  observe(pm, watched(p));
  p.wake('task', { taskId: 'b0001' });
  read(p, 'dist/out.log').end('API Error: 500');
  p.records.at(-1).isApiErrorMessage = true;
  const died = observe(pm, watched(p));
  assert.equal(died.find((b) => b.kind === 'end')?.failed, true, kinds(died).join());

  // What still folds: a look at a log and a command that only reads, with the commands in the view.
  const q = woken();
  const qm = newMemory();
  observe(qm, watched(q));
  q.wake('task', { taskId: 'b0001' });
  q.tool('Bash', { command: 'git log --oneline -3' }, { text: 'abc' });
  read(q, 'dist/out.log').end('로그를 확인했습니다.');
  assert.deepEqual(kinds(observe(qm, watched(q))), ['wake']);
});

test('a turn a usage limit stopped ends in the alarm with the time the limit lifts, as a failed turn does; a woken one is not folded; the live line says it (C1)', () => {
  setLang('ko');
  const f = woken();
  const mem = newMemory();
  observe(mem, watched(f));
  f.wake('task', { taskId: 'b0001' });
  const lifts = f.clock + 3 * 3_600_000;
  read(f, 'dist/out.log').rateLimited('five_hour', lifts);
  const v = watched(f);
  assert.equal(v.status.reason, 'rate_limited');
  const beats = observe(mem, v);
  assert.ok(!kinds(beats).includes('wake'), kinds(beats).join());
  const end = beats.find((b) => b.kind === 'end');
  const until = Math.floor(lifts / 1000) * 1000;
  assert.deepEqual([end?.failed, end?.until], [false, until], JSON.stringify(end));
  // The ◆ is your turn's, in its colour (D78); the words beside it are the alarm's.
  const line = linesOf(end)[0];
  const at = line.findIndex((p) => Array.isArray(p) && p[1] === STATE_GLYPH.your_turn);
  assert.deepEqual(line.slice(at, at + 2), [[STATE_STYLE.your_turn, STATE_GLYPH.your_turn], ['red', ` ${signalWords({ code: 'rate_limited', until }, end.ts)}`]]);
  assert.match(line[at + 1][1], /^ 사용 한도로 멈춤 · .*\d\d:\d\d에 풀림$/);
  // The live line, from the live view: the time it lifts comes with the reason.
  const live = liveOf(v);
  assert.equal(live.until, until);
  assert.ok(paint(liveLine(live, until - 3_600_000)).includes(signalWords({ code: 'rate_limited', until }, until - 3_600_000)), paint(liveLine(live, until - 3_600_000)));
  // A first look tells it in full too.
  assert.ok(!kinds(observe(newMemory(), watched(f))).includes('wake'));
});

test('a wake turn with a command the gate asks about is told in full, though it leaves the tree as it was', () => {
  // A force push, a publish, a merged pull request, a deleted namespace: none changes a file here, each is what the
  // human most needs to see from a turn nobody started.
  for (const command of ['git push --force origin main', 'npm publish', 'gh pr merge 3 --squash', 'kubectl delete ns prod']) {
    const f = woken();
    const mem = newMemory();
    observe(mem, watched(f));
    f.wake('task', { taskId: 'b0001' });
    f.tool('Bash', { command }, { text: 'ok' }).end('끝냈습니다.');
    const beats = observe(mem, watched(f));
    assert.ok(!kinds(beats).includes('wake'), `${command}: ${kinds(beats).join()}`);
    assert.match(beats.map(draw).join('\n'), /──── 내 차례 ────/, command);
  }
  // The same in PowerShell.
  const ps = woken();
  const pm = newMemory();
  observe(pm, watched(ps));
  ps.wake('task', { taskId: 'b0001' });
  ps.tool('PowerShell', { command: 'git push --force origin main' }, { text: 'ok' }).end('끝냈습니다.');
  assert.ok(!kinds(observe(pm, watched(ps))).includes('wake'));
  // A command longer than the session keeps is not vouched for: what was cut off may be anything.
  const g = woken();
  const gm = newMemory();
  observe(gm, watched(g));
  g.wake('task', { taskId: 'b0001' });
  g.tool('Bash', { command: `git log --oneline ${'-- a.js '.repeat(90)}&& git push --force origin main` }, { text: 'ok' }).end('끝냈습니다.');
  assert.ok(!kinds(observe(gm, watched(g))).includes('wake'));
  // A plain push asks nothing of the gate, and still folds (a limit: it is outward, and only the gate's rules are read).
  const h = woken();
  const hm = newMemory();
  observe(hm, watched(h));
  h.wake('task', { taskId: 'b0001' });
  h.tool('Bash', { command: 'git push origin main' }, { text: 'ok' }).end('푸시했습니다.');
  assert.deepEqual(kinds(observe(hm, watched(h))), ['wake']);
});

test('a wake turn that called a tool the gate asks about by its name, or one a policy rule names, is told in full', () => {
  const wakeWith = (tool, input, extraRules) => {
    const f = woken();
    const mem = newMemory();
    observe(mem, watched(f), { extraRules });
    f.wake('task', { taskId: 'b0001' });
    f.tool(tool, input, { text: 'ok' }).end('끝냈습니다.');
    return kinds(observe(mem, watched(f), { extraRules }));
  };
  // An MCP tool named for what it deletes, merges, publishes or deploys: the gate judges it by its name, and so does the fold.
  assert.ok(!wakeWith('mcp__github__delete_repository', { repo: 'old-api' }).includes('wake'));
  assert.ok(!wakeWith('mcp__github__merge_pull_request', { pullNumber: 3 }).includes('wake'));
  assert.deepEqual(wakeWith('mcp__github__get_me', {}), ['wake'], 'a tool that only reads still folds');
  // A rule the human added to the policy: on a shell command it is read as the gate reads it.
  const prod = [{ id: 'no-prod', tool: 'Bash', pattern: '--env=prod' }];
  assert.deepEqual(wakeWith('Bash', { command: 'make smoke --env=prod' }), ['wake'], 'without the rule the command asks nothing');
  assert.ok(!wakeWith('Bash', { command: 'make smoke --env=prod' }, prod).includes('wake'));
  assert.deepEqual(wakeWith('Bash', { command: 'make smoke --env=dev' }, prod), ['wake'], 'the rule reads the command, not just its tool');
  // On any other tool the session does not keep the input, so the rule cannot be read: that it names the tool is enough.
  const jira = [{ id: 'jira-write', tool: 'mcp__jira__.*', pattern: 'transition' }];
  assert.deepEqual(wakeWith('mcp__jira__get_issue', { key: 'OPS-1' }), ['wake']);
  assert.ok(!wakeWith('mcp__jira__get_issue', { key: 'OPS-1' }, jira).includes('wake'));
  // A malformed rule is ignored, as the gate ignores it.
  assert.deepEqual(wakeWith('mcp__jira__get_issue', { key: 'OPS-1' }, [{ id: 'bad', tool: '(', pattern: 'x' }, null, 'x']), ['wake']);
});

test('a first look never folds the latest turn: a wake turn whose subagent changed files is told in full, with the change count', () => {
  // The latest turn when the human opens watch: a task notice woke the session, it handed the fix to a subagent, read a
  // log and reported. The subagent's three edits reach the feed only as the index's evidence.
  const f = fake().prompt('끝나면 알려줘').say('기다립니다.');
  read(f, 'a.js').end('기다리겠습니다.');
  f.wake('task', { taskId: 'b0001' });
  f.tool('Agent', { subagent_type: 'general-purpose', description: '고치기', prompt: '고쳐' }, { text: '고쳤습니다' });
  read(f, 'out.log').end('서브에이전트가 고쳤습니다.');
  for (const depth of ['phase', 'turn']) {
    const v = watched(f, { after: 60 * SEC });
    v.evidence = { ...v.evidence, state: 'none', editsAfter: 3 };
    const beats = observe(newMemory(), v, { depth });
    assert.ok(!kinds(beats).includes('wake'), `${depth}: ${kinds(beats).join()}`);
    assert.deepEqual([kinds(beats)[0], kinds(beats)[1], kinds(beats).at(-1)], ['hello', 'turn', 'end'], depth);
    const told = beats.map(draw).join('\n');
    assert.match(told, /▍⚙ 백그라운드 작업이 끝나 이어진 턴/, told);
    assert.match(told, /◆ 보고 {2}서브에이전트가 고쳤습니다\./, told);
    assert.match(told, /검사 없음 · 이후 수정 3건/, told);
    assert.match(told, /──── 내 차례 ────/, told);
  }
  // Even one that changed nothing: a first look tells the turn the human comes to, not a fold of it.
  const g = woken();
  g.wake('task', { taskId: 'b0001' });
  read(g, 'dist/out.log').end('로그를 확인했습니다.');
  const first = observe(newMemory(), watched(g));
  assert.deepEqual([kinds(first).includes('wake'), kinds(first).at(-1)], [false, 'end'], kinds(first).join());
});

test('a first look that lands on a wake turn keeps the evidence it saw: a later wake turn that moves it is told in full', () => {
  // The latest turn when the human opens watch is a small wake turn: a first look tells it in full, as any latest turn.
  const build = () => {
    const f = woken();
    f.wake('task', { taskId: 'b0000' });
    read(f, 'dist/out0.log').end('아직입니다.');
    return f;
  };
  const f = build();
  const mem = newMemory();
  assert.deepEqual(kinds(observe(mem, watched(f))), ['hello', 'turn', 'done', 'end']);
  // The next wake turn hands work to a subagent, whose edits reach the feed only as the index's evidence.
  f.wake('task', { taskId: 'b0001' });
  f.tool('Agent', { subagent_type: 'general-purpose', description: '고치기', prompt: '고쳐' }, { text: '고쳤습니다' });
  read(f, 'dist/out.log').end('서브에이전트가 고쳤습니다.');
  const moved = watched(f);
  moved.evidence = { ...moved.evidence, state: 'none', editsAfter: 3 };
  const beats = observe(mem, moved);
  assert.ok(!kinds(beats).includes('wake'), kinds(beats).join());
  const told = beats.map(draw).join('\n');
  assert.match(told, /◆ 보고 {2}서브에이전트가 고쳤습니다\./);
  assert.match(told, /검사 없음 · 이후 수정 3건/);

  // The same next turn, with the evidence as the first look saw it, still folds.
  const g = build();
  const gm = newMemory();
  observe(gm, watched(g));
  g.wake('task', { taskId: 'b0001' });
  read(g, 'dist/out.log').end('로그를 확인했습니다.');
  assert.deepEqual(kinds(observe(gm, watched(g))), ['wake']);
});

test('the view watch builds carries the session\'s commands as shell.js judged them, so a wake turn that only read can fold', () => {
  const viewed = (g) => {
    const s = load(g);
    return { s, v: viewOf({ ...view(g, { session: s }), evidenceDetail: evidenceFor(s), commands: s.commands, agents: [], background: [] }) };
  };
  const f = woken();
  const mem = newMemory();
  observe(mem, viewed(f).v);
  f.wake('task', { taskId: 'b0001' });
  f.tool('Bash', { command: 'git log --oneline -3' }, { text: 'abc' }).end('확인했습니다.');
  const { s, v } = viewed(f);
  assert.equal(v.commands, s.commands);
  assert.deepEqual(v.commands.map((c) => [c.cmd, c.mutating]), [['git log --oneline -3', false]]);
  assert.deepEqual(kinds(observe(mem, v)).filter((k) => k === 'wake' || k === 'end'), ['wake']);
});

test('a folded wake turn that hands the turn back says so: yourTurn, the 내 차례 rule', () => {
  const f = fake().prompt('빌드 돌려 두고 끝나면 알려줘').say('백그라운드로 돌립니다.');
  read(f, 'a.js').end('돌려 두었습니다. 끝나면 알려 드리겠습니다.');
  const mem = newMemory();
  observe(mem, watched(f));
  f.wake('task', { taskId: 'b0001', status: 'failed' });
  read(f, 'dist/out.log').end('빌드가 실패했습니다. 로그를 보면 결제 모듈의 타입 오류입니다. 어떻게 할까요');
  const v = watched(f);
  assert.equal(v.status.state, 'your_turn');
  const beats = observe(mem, v);
  assert.deepEqual(kinds(beats), ['wake']);
  assert.equal(beats[0].yourTurn, true);
  const lines = draw(beats[0]).split('\n');
  // The task failed: the line says so, in the words every surface says it with (words.js wakeLabel, D46).
  assert.equal(beats[0].status, 'failed');
  assert.match(lines[0], /⚙ 백그라운드 작업이 실패해 이어진 턴 {2}빌드가 실패했습니다\./);
  assert.equal(lines.at(-1), '──── 내 차례 ────');
  // A wake turn that is not the latest one hands nothing back.
  const g = woken();
  const gm = newMemory();
  observe(gm, watched(g));
  g.wake('task', { taskId: 'b0001' });
  read(g, 'dist/out.log').end('확인했습니다.');
  g.prompt('다음 것도 해줘');
  const later = observe(gm, watched(g, { registry: { alive: true, status: 'busy' } })).find((b) => b.kind === 'wake');
  assert.equal(later?.yourTurn, false);
  assert.ok(!draw(later).includes('내 차례'));
});

const agent = (o) => ({ agentId: o.id, toolUseId: `tu-${o.id}`, line: o.line ?? null, type: o.type ?? 'general-purpose', description: o.name, background: o.background ?? false,
  status: o.status ?? 'running', startTs: o.startTs ?? 0, endTs: o.endTs ?? null, model: null, tools: o.tools ?? 0, errors: o.errors ?? 0, said: o.said ?? null, workflow: o.run ?? null, phase: o.phase });

test('subagents: starts batched per look at phase depth, quiet once, ends with how they went; inferred until a completion', () => {
  const f = fake().prompt('검토해줘').say('나눠서 맡깁니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f, { agents: [] }));
  const two = [agent({ id: 'a1', name: '결제 회귀', type: 'test-runner', line: 9, startTs: 1 }), agent({ id: 'a2', name: '어댑터 검토', type: 'code-reviewer', line: 9, startTs: 1 })];
  const start = observe(mem, view(f, { agents: two }));
  assert.deepEqual(kinds(start), ['agent']);
  assert.deepEqual([start[0].step, start[0].basis, start[0].agents.map((a) => a.name)], ['start', 'inferred', ['결제 회귀', '어댑터 검토']]);
  // A start is inferred (its transcript moving), and says so, as a quiet agent and an inferred run do (I9).
  assert.match(draw(start[0]), /◇ 서브에이전트 2 시작 \(추정\) {2}test-runner "결제 회귀" · code-reviewer "어댑터 검토"/);
  assert.deepEqual(observe(mem, view(f, { agents: two })), []);
  const quiet = [{ ...two[0], status: 'quiet' }, two[1]];
  const q = observe(mem, view(f, { agents: quiet }));
  assert.deepEqual([kinds(q), q[0].step, q[0].basis], [['agent'], 'quiet', 'inferred']);
  assert.deepEqual(observe(mem, view(f, { agents: quiet })), [], 'quiet is said once');
  const ended = [{ ...two[0], status: 'completed', endTs: 61_000, tools: 14 }, { ...two[1], status: 'failed', endTs: 30_000, errors: 2 }];
  const end = observe(mem, view(f, { agents: ended }));
  assert.deepEqual([kinds(end), end[0].step, end[0].basis, end[0].agents.map((a) => a.status)], [['agent'], 'end', 'observed', ['completed', 'failed']]);
  const words = draw(end[0]);
  assert.match(words, /서브에이전트 1 끝남/);
  assert.match(words, /서브에이전트 1 실패/);
  assert.deepEqual(observe(mem, view(f, { agents: ended })), []);
});

test('at turn depth only background agents and runs are told', () => {
  const f = fake().prompt('go').say('맡깁니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f, { agents: [] }), { depth: 'turn' });
  const fg = agent({ id: 'f1', name: '탐색', line: 8 });
  const bg = agent({ id: 'b1', name: '긴 빌드', background: true, line: 8 });
  const start = observe(mem, view(f, { agents: [fg, bg] }), { depth: 'turn' });
  assert.deepEqual(start.map((b) => [b.kind, b.step, b.agents.map((a) => a.id)]), [['agent', 'start', ['b1']]]);
  const end = observe(mem, view(f, { agents: [{ ...fg, status: 'completed' }, { ...bg, status: 'completed', endTs: 5000 }] }), { depth: 'turn' });
  assert.deepEqual(end.map((b) => [b.kind, b.step, b.agents.map((a) => a.id)]), [['agent', 'end', ['b1']]]);
});

/** A subagent's beats as [step, statuses], and the words every surface draws them with (watch and the cockpit: linesOf). */
const agentBeats = (beats) => beats.filter((b) => b.kind === 'agent').map((b) => [b.step, b.agents.map((a) => a.status)]);

test('a subagent that goes from running to unknown is told so once, at both depths, as a run is — never as running (R3-9)', () => {
  // statusCtx makes a background subagent with no transcript of its own "unknown" once nothing vouches for it (no
  // notice, no live process): the feed tells that change as tellRuns tells a run's, and never says it runs.
  for (const depth of ['phase', 'turn']) {
    const f = fake().prompt('go').say('맡깁니다.');
    read(f, 'a.js');
    const mem = newMemory();
    observe(mem, view(f, { agents: [] }), { depth });
    const bg = agent({ id: 'b1', name: '긴 빌드', background: true, line: 8, startTs: 1 });
    assert.deepEqual(agentBeats(observe(mem, view(f, { agents: [bg] }), { depth })), [['start', ['running']]], depth);
    const gone = observe(mem, view(f, { agents: [{ ...bg, status: 'unknown' }] }), { depth });
    assert.deepEqual(agentBeats(gone), [['unknown', ['unknown']]], `${depth}: running → unknown makes a beat`);
    const beat = gone.find((b) => b.kind === 'agent');
    // No record says when it stopped being vouched for, and nothing was observed: the beat has no time and is not observed.
    assert.deepEqual([beat.basis, beat.ts], ['inferred', null], depth);
    assert.deepEqual(observe(mem, view(f, { agents: [{ ...bg, status: 'unknown' }] }), { depth }), [], `${depth}: told once`);
    // Its notice arrives later: the end is told, as a run's is after unknown.
    const done = observe(mem, view(f, { agents: [{ ...bg, status: 'completed', endTs: 9000 }] }), { depth });
    assert.deepEqual(agentBeats(done), [['end', ['completed']]], depth);
  }
  // A quiet subagent is still at work, as a running one is: nobody vouching for it any more is told the same way.
  const f = fake().prompt('go').say('맡깁니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f, { agents: [] }));
  const bg = agent({ id: 'b1', name: '긴 빌드', background: true, line: 8, startTs: 1 });
  observe(mem, view(f, { agents: [bg] }));
  assert.deepEqual(agentBeats(observe(mem, view(f, { agents: [{ ...bg, status: 'quiet' }] }))), [['quiet', ['quiet']]]);
  assert.deepEqual(agentBeats(observe(mem, view(f, { agents: [{ ...bg, status: 'unknown' }] }))), [['unknown', ['unknown']]]);
  // Back to running (its transcript showed up, a live process vouches again): nothing to tell, as for a run; unknown again is told again.
  assert.deepEqual(observe(mem, view(f, { agents: [bg] })), []);
  assert.deepEqual(agentBeats(observe(mem, view(f, { agents: [{ ...bg, status: 'unknown' }] }))), [['unknown', ['unknown']]]);
  // A foreground subagent is part of the turn that waits for it: at turn depth it is not told, unknown or not.
  const g = fake().prompt('go').say('맡깁니다.');
  read(g, 'a.js');
  const gm = newMemory();
  observe(gm, view(g, { agents: [] }), { depth: 'turn' });
  const fg = agent({ id: 'f1', name: '탐색', line: 8 });
  observe(gm, view(g, { agents: [fg] }), { depth: 'turn' });
  assert.deepEqual(observe(gm, view(g, { agents: [{ ...fg, status: 'unknown' }] }), { depth: 'turn' }), []);
});

test('a subagent first seen as unknown is told as unknown, never as started — on a later look and on a first look; one from before the first look is history (R3-9)', () => {
  const f = fake().prompt('먼저 봐줘').say('봅니다.');
  read(f, 'a.js').end('봤습니다.');
  f.prompt('go').say('맡깁니다.');
  read(f, 'b.js');
  const now = agent({ id: 'b2', name: '정리', background: true, line: 7, startTs: 4000, status: 'unknown' });
  // A later look: it arrives unknown.
  const mem = newMemory();
  observe(mem, view(f, { agents: [] }));
  assert.deepEqual(agentBeats(observe(mem, view(f, { agents: [now] }))), [['unknown', ['unknown']]]);
  // A first look tells the latest turn: one launched in it and unknown is told so; one launched in an earlier turn is history.
  const old = agent({ id: 'b1', name: '빌드', background: true, line: 2, startTs: 1000, status: 'unknown' });
  for (const depth of ['phase', 'turn']) {
    assert.deepEqual(agentBeats(observe(newMemory(), view(f, { agents: [old, now] }), { depth })), [['unknown', ['unknown']]], depth);
  }
  // A status the feed does not know (another version's word, or none) is unknown too, as a run's is: never "started".
  for (const status of ['teammate_spawned', '', undefined]) {
    const m = newMemory();
    observe(m, view(f, { agents: [] }));
    const beats = observe(m, view(f, { agents: [{ ...now, status }] }));
    assert.deepEqual(agentBeats(beats), [['unknown', ['unknown']]], String(status));
  }
});

test('a subagent nobody vouches for says so in words, in both languages: "state unknown" and why, never "started" or "running" (R3-9)', () => {
  const unknown = { kind: 'agent', sid: 'x', step: 'unknown', basis: 'inferred', ts: null, at: 1,
    agents: [{ id: 'b1', name: '긴 빌드', type: 'general-purpose', background: true, status: 'unknown', ms: null, tools: 0, errors: 0 }] };
  try {
    setLang('ko');
    const ko = draw(unknown);
    assert.match(ko, /◇ 서브에이전트 1 상태 모름 {2}general-purpose "긴 빌드" — 끝난 기록도, 도는 프로세스도 없음$/);
    assert.ok(!/시작|실행 중|추정/.test(ko), ko);
    setLang('en');
    const en = draw(unknown);
    assert.match(en, /◇ 1 subagent\(s\) state unknown {2}general-purpose "긴 빌드" — no end record and no process running it$/);
    assert.ok(!/started|running|inferred/.test(en.replace('no process running it', '')), en);
  } finally { setLang('ko'); }
});

test('through the index: a background subagent with no transcript here is told started while its process lives, then unknown once it is gone; first seen gone, never started (R3-9)', async () => {
  const f = fake().prompt('뒤에서 정리해').agent({ type: 'general-purpose', description: 'tidy up', background: true, build: (sub) => sub.say('정리를 시작합니다.') }).end('맡겼습니다.').live('idle');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  // The launch is in the session's transcript; the subagent's own file is not here (another machine's, or not yet written).
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
  for (const p of walk(root).filter((x) => path.basename(x).startsWith('agent-'))) fs.rmSync(p);
  const at = f.clock + 5 * 60 * SEC;
  // What watch and the cockpit hand the feed: the index's detail, through viewOf.
  const viewAt = async (alive) => {
    const state = new State(tmpDir('centaur-home-'), () => at);
    const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => alive });
    await index.scan();
    return viewOf(await index.detail(f.id));
  };
  const lives = await viewAt(true);
  const gone = await viewAt(false);
  assert.deepEqual([lives.agents.map((a) => a.status), gone.agents.map((a) => a.status)], [['running'], ['unknown']]);
  const told = (beats) => beats.filter((b) => b.kind === 'agent').map((b) => [b.step, linesOf(b).map((pieces) => paint(pieces)).join('\n')]);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      // watch and the cockpit's focused session follow at phase depth; watch --all and the cockpit's other sessions at turn depth.
      for (const depth of ['phase', 'turn']) {
        const mem = newMemory();
        observe(mem, { ...lives, agents: [] }, { depth });
        assert.deepEqual(told(observe(mem, lives, { depth })).map(([step]) => step), ['start'], `${lang} ${depth}`);
        const later = told(observe(mem, gone, { depth }));
        assert.deepEqual(later.map(([s]) => s), ['unknown'], `${lang} ${depth}: running → unknown`);
        assert.ok(later[0][1].includes(t('f.agent.unknown', { n: 1 })) && later[0][1].includes('tidy up'), later[0][1]);
        assert.deepEqual(observe(mem, gone, { depth }), [], `${lang} ${depth}: once`);
        // Opened after the process went away: the latest turn launched it, and it is told unknown, not started.
        const first = told(observe(newMemory(), gone, { depth }));
        assert.deepEqual(first.map(([s]) => s), ['unknown'], `${lang} ${depth}: first look`);
        assert.ok(!first[0][1].includes(t('f.agent.start.bg', { n: 1 })), first[0][1]);
      }
    }
  } finally { setLang('ko'); }
});

test('runs follow jobs.runs: start, a phase finished, the end; a run nobody can vouch for is unknown, never running', () => {
  const f = fake().prompt('go').say('워크플로를 돌립니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f));
  const run = (status, basis, agents) => ({ jobs: { runs: [{ runId: 'wf1', label: '리뷰', status, basis, startTs: 1, endTs: null, totals: {}, phases: [{ title: 'Explore', agents }] }] } });
  const s1 = observe(mem, view(f, run('running', 'inferred', [{ state: 'done' }, { state: 'running' }])));
  assert.deepEqual(s1.map((b) => [b.kind, b.step, b.status, b.basis]), [['run', 'start', 'running', 'inferred']]);
  assert.deepEqual(s1[0].phases, [{ name: 'Explore', done: 1, running: 1, total: 2 }]);
  const s2 = observe(mem, view(f, run('running', 'journal', [{ state: 'done' }, { state: 'done' }])));
  assert.deepEqual(s2.map((b) => [b.kind, b.step]), [['run', 'phase']]);
  const s3 = observe(mem, view(f, run('completed', 'record', [{ state: 'done' }, { state: 'done' }])));
  assert.deepEqual(s3.map((b) => [b.kind, b.step, b.status, b.basis]), [['run', 'end', 'completed', 'observed']]);
  assert.deepEqual(observe(mem, view(f, run('completed', 'record', [{ state: 'done' }, { state: 'done' }]))), []);

  const m2 = newMemory();
  observe(m2, view(f));
  const lost = observe(m2, view(f, run('unknown', 'inferred', [{ state: 'queued' }])));
  assert.deepEqual(lost.map((b) => [b.step, b.status]), [['start', 'unknown']]);
  assert.ok(!draw(lost[0]).includes('실행 중'), draw(lost[0]));
  const m3 = newMemory();
  observe(m3, view(f));
  observe(m3, view(f, run('running', 'inferred', [{ state: 'running' }])));
  const gone = observe(m3, view(f, run('unknown', 'inferred', [{ state: 'running' }])));
  assert.deepEqual(gone.map((b) => [b.step, b.status]), [['end', 'unknown']]);
  assert.match(draw(gone[0]), /상태 모름/);
});

test('a run a container restart named is lost: its end is told once, observed, at the restart\'s time, in its own words — never as a run nobody can vouch for (LS-4)', () => {
  const f = fake().prompt('go').say('워크플로를 돌립니다.');
  read(f, 'a.js');
  const at = 1_000_000;
  const run = (status, basis, endTs = null) => ({ jobs: { runs: [{ runId: 'wf1', taskId: 't1', label: '야간 감사', status, basis, startTs: 1, endTs, totals: {}, phases: [{ title: 'Audit', agents: [{ state: status === 'lost' ? 'killed' : 'running' }] }] }] } });
  const mem = newMemory();
  observe(mem, view(f));
  assert.deepEqual(observe(mem, view(f, run('running', 'journal'))).map((b) => [b.step, b.status]), [['start', 'running']]);
  const end = observe(mem, view(f, run('lost', 'restart', at)));
  assert.deepEqual(end.map((b) => [b.kind, b.step, b.status, b.basis, b.ts]), [['run', 'end', 'lost', 'observed', at]]);
  assert.deepEqual(observe(mem, view(f, run('lost', 'restart', at))), [], 'told once');
  // First seen lost: ended work, told as its end, not as a start.
  const m2 = newMemory();
  observe(m2, view(f));
  assert.deepEqual(observe(m2, view(f, run('lost', 'restart', at))).map((b) => [b.step, b.status, b.basis]), [['end', 'lost', 'observed']]);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const line = draw(end[0]);
      assert.ok(line.includes(t('f.run.lost')) && line.includes('야간 감사') && line.includes(t('f.run.lost.why')), `${lang}: ${line}`);
      assert.ok(!line.includes(t('f.run.unknown')) && !line.includes(t('f.run.killed')), `${lang}: lost is its own word: ${line}`);
      assert.ok(linesOf(end[0])[0].some((p) => Array.isArray(p) && p[0] === 'yellow' && p[1].includes(t('f.run.lost'))), `${lang}: yellow, as a stopped run is`);
    }
  } finally { setLang('ko'); }
});

test('a resumed run is two launches under one run id (D37): each is followed as its own, so an old end is told neither on a first look nor on every look', () => {
  // Measured on this repository's own lead session: a design run interrupted at 22:08 and resumed at 00:54 was told as
  // "워크플로 끝남" at 13:41, between that turn's lines, because both launches were remembered under the one run id.
  const f = fake().prompt('go').say('워크플로를 이어 돌립니다.');
  read(f, 'a.js');
  const launch = (taskId, status, startTs, endTs = null) => ({ runId: 'wf1', taskId, label: '설계', status, basis: status === 'completed' ? 'record' : status === 'running' ? 'journal' : 'inferred', startTs, endTs, totals: {}, phases: [] });
  const runs = (...list) => ({ jobs: { runs: list } });
  const told = (beats) => beats.filter((b) => b.kind === 'run').map((b) => [b.step, b.status]);

  const mem = newMemory();
  const before = runs(launch('t1', 'unknown', 1), launch('t2', 'completed', 2, 3));
  assert.deepEqual(told(observe(mem, view(f, before))), [], 'both launches ended before the first look');
  assert.deepEqual(told(observe(mem, view(f, before))), [], 'and nothing is told again');
  assert.deepEqual(told(observe(mem, view(f, before))), []);

  const m2 = newMemory();
  observe(m2, view(f));
  assert.deepEqual(told(observe(m2, view(f, runs(launch('t1', 'running', 1))))), [['start', 'running']]);
  assert.deepEqual(told(observe(m2, view(f, runs(launch('t1', 'unknown', 1), launch('t2', 'running', 2))))), [['end', 'unknown'], ['start', 'running']], 'resumed');
  assert.deepEqual(told(observe(m2, view(f, runs(launch('t1', 'unknown', 1), launch('t2', 'completed', 2, 3))))), [['end', 'completed']]);
  assert.deepEqual(told(observe(m2, view(f, runs(launch('t1', 'unknown', 1), launch('t2', 'completed', 2, 3))))), [], 'told once');
});

test('a held directive and a withdrawn approval say why in words in both languages: every held reason, and the hook\'s timeout, error, unwatched and passed', () => {
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const why of HELD_WHY) {
        const line = draw({ kind: 'directive', sid: 'x', step: 'held', why, when: 'turnEnd', text: '다음엔 문서도', ts: 1, at: 1 });
        assert.ok(!line.includes(`: ${why}`), `${lang} ${why}: ${line}`);
      }
      for (const reason of ['timeout', 'error', 'unwatched', 'passed']) {
        const line = draw({ kind: 'approval', sid: 'x', step: 'withdrawn', reason, ts: 1, at: 1 });
        assert.ok(!line.includes(`(${reason})`), `${lang} ${reason}: ${line}`);
      }
      // A reason the hook did not send through these three words is still shown, as written.
      assert.match(draw({ kind: 'approval', sid: 'x', step: 'withdrawn', reason: 'other', ts: 1, at: 1 }), /\(other\)/);
    }
  } finally { setLang('ko'); }
});

test('directives: queued and delivered are each told once, a held one with why, a draft from disk says so', () => {
  const f = fake().prompt('go').say('원장을 맞춥니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f, { directives: [] }));
  const d = { id: 'd1', sessionId: 'x', text: '반올림은 원 단위 버림으로 해\n세금은 따로', status: 'pending', when: 'now', origin: 'typed', by: '관제 터미널', queuedAt: 1, attempts: 0, via: null };
  const q = observe(mem, view(f, { directives: [d] }));
  assert.deepEqual(q.map((b) => [b.kind, b.step, b.when, b.by]), [['directive', 'queued', 'now', '관제 터미널']]);
  assert.match(draw(q[0]), /⧗ 지시 대기 \(지금\) — 반올림은 원 단위 버림으로 해 ↵\+1/);
  assert.deepEqual(observe(mem, view(f, { directives: [{ ...d, status: 'claimed', via: 'PostToolBatch' }] })), []);
  const del = observe(mem, view(f, { directives: [{ ...d, status: 'delivered', via: 'PostToolBatch' }] }));
  assert.deepEqual(del.map((b) => [b.step, b.via]), [['delivered', 'PostToolBatch']]);
  assert.match(draw(del[0]), /→ 지시 전달됨 \(도구 묶음 직후\)/);
  assert.deepEqual(observe(mem, view(f, { directives: [{ ...d, status: 'delivered', via: 'PostToolBatch' }] })), []);
  const held = { id: 'd2', text: '다음엔 문서도 고쳐', status: 'held', when: 'turnEnd', heldWhy: 'question', queuedAt: 2 };
  const h = observe(mem, view(f, { directives: [held] }));
  assert.deepEqual(h.map((b) => [b.step, b.why]), [['held', 'question']]);
  assert.match(draw(h[0]), /⏸ 보류: 질문으로 끝남/);
  const turnEnd = observe(mem, view(f, { directives: [{ ...held, status: 'delivered', via: 'Stop' }] }));
  assert.match(draw(turnEnd[0]), /⏎ 턴 끝에 들어감/);
  // the first look: what was delivered before is history; what still waits is told; a draft from disk says where it came from
  const first = observe(newMemory(), view(f, { directives: [{ ...d, status: 'delivered' }, { id: 'd3', text: '이어서 배포', status: 'draft', fromDisk: true, when: 'turnEnd', queuedAt: 3 }] }));
  const told = first.filter((b) => b.kind === 'directive');
  assert.deepEqual(told.map((b) => [b.did, b.step, b.fromDisk]), [['d3', 'draft', true]]);
  assert.match(draw(told[0]), /관제탑 재시작으로 대기열에서 빠짐/);
});

test('approvals: a request with its rule and head, a withdrawal once with its reason, an allow with who decided', () => {
  const f = fake().prompt('배포해').say('배포합니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f, { approvals: [], approvalsDecided: [] }));
  const a = { id: 'ap1', sessionId: 'x', tool: 'Bash', command: 'git push --force-with-lease origin release/2.4', rule: 'force-push', why: '', requestedAt: 5, deadline: 120_005, decision: null };
  const needs = { code: 'approval', level: 3, since: 5, text: 'Bash: git push' };
  const r = observe(mem, view(f, { approvals: [a], approvalsDecided: [], attention: [needs] }));
  assert.deepEqual(r.map((b) => [b.kind, b.step, b.rule, b.head]), [['approval', 'requested', 'force-push', 'git push --force-with-lease origin release/2.4']], 'the request, not a second signal line for it');
  assert.match(draw(r[0]), /⚑ 승인 대기 · force-push — git push --force-with-lease origin release\/2\.4/);
  const w = observe(mem, view(f, { approvals: [], approvalsDecided: [{ ...a, decision: 'withdrawn', note: 'unwatched', decidedAt: 9 }] }));
  assert.deepEqual(w.map((b) => [b.step, b.reason]), [['withdrawn', 'unwatched']]);
  assert.match(draw(w[0]), /⤳ 터미널 질문으로 넘어감 \(관제탑을 보는 사람이 없음\)/);
  assert.deepEqual(observe(mem, view(f, { approvals: [], approvalsDecided: [{ ...a, decision: 'withdrawn', note: 'unwatched', decidedAt: 9 }] })), []);
  const b = { ...a, id: 'ap2', decision: 'allow', decidedBy: '관제 터미널', decidedAt: 12 };
  const al = observe(mem, view(f, { approvalsDecided: [{ ...a, decision: 'withdrawn', note: 'unwatched' }, b] }));
  assert.deepEqual(al.map((x) => [x.step, x.by]), [['allowed', '관제 터미널']]);
  assert.match(draw(al[0]), /✓ 허용함 · force-push \(관제 터미널\)/);
  // a first look does not retell decisions made before it
  assert.ok(!observe(newMemory(), view(f, { approvalsDecided: [b] })).some((x) => x.kind === 'approval'));
});

test('approvals: how an allowed call ended is told once, when its end is first seen, and a denied one that ran is told in red; a call still open, launched, unknown or handed back is not', () => {
  const f = fake().prompt('배포해').say('배포합니다.');
  const ap = (id, decision, came, extra = {}) => ({ id, sessionId: 'x', tool: 'Bash', command: 'git push -f', rule: 'force-push', requestedAt: 5, decidedAt: 6, decision, ...(came ? { came } : {}), ...extra });
  const ENDED = { what: 'ended', basis: 'observed', line: 3 };
  const mem = newMemory();
  const look = (...list) => observe(mem, view(f, { approvals: [], approvalsDecided: list }));
  // What ended before the first look is history: told neither then nor later.
  assert.equal(look(ap('a0', 'allow', ENDED)).some((b) => b.kind === 'approval'), false);
  const open = look(ap('a0', 'allow', ENDED), ap('a1', 'allow', { what: 'open', basis: 'observed', line: 5 }), ap('a2', 'allow', { what: 'unseen', basis: null, why: 'no_end', line: 6 }), ap('a3', 'withdrawn', ENDED), ap('b1', 'allow', { what: 'launched', basis: 'observed', line: 7 }));
  assert.deepEqual(open.map((b) => [b.aid, b.step]), [['a1', 'allowed'], ['a2', 'allowed'], ['a3', 'withdrawn'], ['b1', 'allowed']], 'the launch and the end of a run have lines of their own');
  const seen = [ap('a0', 'allow', ENDED), ap('a1', 'allow', ENDED), ap('a2', 'allow', { what: 'failed', basis: 'observed', exit: 128, line: 6 }), ap('a3', 'withdrawn', ENDED),
    ap('a4', 'deny', ENDED), ap('a5', 'deny', { what: 'failed', basis: 'observed', exit: 1, line: 8 }), ap('a6', 'allow', { ...ENDED, basis: 'inferred' }, { kind: 'permission', rule: '', text: 'Bash: x', applied: true }),
    ap('a7', 'allow', { what: 'notRun', basis: 'observed', line: 9 }), ap('a8', 'allow', { what: 'cut', basis: 'observed', line: 10 }), ap('a9', 'allow', { what: 'failed', basis: 'observed', line: 11 })];
  const told = look(...seen).filter((b) => b.step === 'came' || b.step === 'ran');
  assert.deepEqual(told.map((b) => [b.aid, b.step]), [['a1', 'came'], ['a2', 'came'], ['a4', 'ran'], ['a5', 'ran'], ['a6', 'came'], ['a7', 'came'], ['a8', 'came'], ['a9', 'came']]);
  assert.deepEqual(look(...seen), [], 'each once');
  look();
  assert.equal(mem.came.size, 0, 'a request the detail no longer carries is forgotten');
  const RED = [false, false, true, true, false, false, false, false];
  const SAID = {
    ko: ['   ↳ 허용한 호출이 끝남(오류 기록 없음) · 걸린 규칙 force-push', '   ↳ 허용한 호출이 오류로 끝남(종료 코드 128) · 걸린 규칙 force-push', '   ↳ 거부한 호출이 그래도 실행됨(오류 기록 없음) · 걸린 규칙 force-push',
      '   ↳ 거부한 호출이 그래도 실행됨(오류로 끝남, 종료 코드 1) · 걸린 규칙 force-push', '   ↳ (추정) 허용한 호출이 끝남(오류 기록 없음) · Claude Code의 권한 확인',
      '   ↳ 허용한 호출이 실행되지 않음 · 걸린 규칙 force-push', '   ↳ 허용한 호출이 중간에 끊김 · 걸린 규칙 force-push', '   ↳ 허용한 호출이 오류로 끝남 · 걸린 규칙 force-push'],
    en: ['   ↳ the allowed call ended (no error recorded) · rule force-push', '   ↳ the allowed call ended with an error (exit code 128) · rule force-push', '   ↳ the denied call ran anyway (no error recorded) · rule force-push',
      '   ↳ the denied call ran anyway (ended with an error, exit code 1) · rule force-push', '   ↳ (inferred) the allowed call ended (no error recorded) · Claude Code\'s permission check',
      '   ↳ the allowed call did not run · rule force-push', '   ↳ the allowed call was cut off · rule force-push', '   ↳ the allowed call ended with an error · rule force-push'],
  };
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      told.forEach((b, i) => assert.ok(draw(b).endsWith(SAID[lang][i]), `${lang}: ${draw(b)}`));
      assert.deepEqual(told.map((b) => linesOf(b).flat().some((p) => Array.isArray(p) && p[0] === 'red')), RED, lang);
      // Cut at a row's end, never inside the words that say how it ended: "(오류 기록…" would read as an error recorded.
      const cutAt = (b, end) => paint(linesOf(b)[0], { cols: cells(end) });
      told.forEach((b, i) => {
        const line = draw(b);
        const at = line.indexOf('(');
        if (at < 0) return;
        for (let to = at + 1; to < line.indexOf(')'); to += 1) assert.equal(cutAt(b, `${line.slice(0, to)}…`), `${line.slice(0, at).trimEnd()}…`, `${lang}: ${SAID[lang][i]} at ${to}`);
      });
      // Nor inside "실행되지 않음", which has no parentheses: "실행되…" would read as run.
      const line = draw(told[5]);
      const [said, before] = lang === 'ko' ? ['실행되지 않음', '허용한 호출이'] : ['did not run', 'the allowed call'];
      const at = line.indexOf(said);
      assert.ok(at > 0, line);
      for (let to = at + 1; to < at + said.length; to += 1) {
        const drawn = cutAt(told[5], `${line.slice(0, to)}…`);
        assert.ok(drawn.endsWith(`${before}…`) || drawn.endsWith(said), `${lang}: ${drawn}`);
      }
    }
  } finally { setLang('ko'); }
});

test('how a decided call ended, at every width: a guess is never read without its grade, and a call that failed never says what one that ended does', () => {
  const beat = (step, what, basis, exit) => ({ kind: 'approval', sid: 'x', aid: 'a', step, came: { what, basis, line: 1, ...(exit ? { exit } : {}) }, rule: 'force-push', ts: null, at: 1 });
  const WORDS = { ko: { grade: '(추정)', call: '허용한 호출이', failed: '오류로 끝남', ran: '거부한 호출이 그래도 실행됨' }, en: { grade: '(inferred)', call: 'the allowed call', failed: 'ended with an error', ran: 'the denied call ran anyway' } };
  try {
    for (const [lang, w] of Object.entries(WORDS)) {
      setLang(lang);
      for (const steady of [false, true]) for (const basis of ['observed', 'inferred']) {
        const lead = (words) => `↳ ${basis === 'inferred' ? `${w.grade} ` : ''}${words}`;
        const drawn = (b, cols) => paint(linesOf(b)[0], { cols, steady });
        const from = drawn(beat('came', 'ended', basis), 200).indexOf('↳');
        /** What a row says without its time and its "…": some of the words before the end, and nothing of the end. */
        const saysNoEnd = (line, words) => lead(words).startsWith(line.slice(from).replace(/ ?…$/, ''));
        for (let cols = 1; cols <= 90; cols += 1) {
          const at = `${lang} ${basis} ${cols} cells, steady ${steady}`;
          const clean = drawn(beat('came', 'ended', basis), cols);
          for (const exit of [undefined, 1, 128]) {
            const failed = drawn(beat('came', 'failed', basis, exit), cols);
            assert.ok(failed.includes(w.failed) || saysNoEnd(failed, w.call), `${at}: ${failed}`);
            assert.ok(failed !== clean || saysNoEnd(clean, w.call), `${at}: ${failed}`);
          }
          // A denied call that ran: how it ended is in parentheses, there whole or not at all. That it ran is the alarm, and stays.
          for (const what of ['ended', 'failed']) {
            const ran = drawn(beat('ran', what, basis, what === 'failed' ? 1 : undefined), cols);
            assert.ok(saysNoEnd(ran, w.ran) || new RegExp(`${w.ran} ?\\([^()]+\\)`).test(ran), `${at}: ${ran}`);
          }
          for (const line of basis === 'inferred' ? [clean, drawn(beat('came', 'failed', basis, 1), cols), drawn(beat('ran', 'ended', basis), cols)] : []) {
            assert.ok(line.includes(w.grade) || line.slice(from).replace(/ ?…$/, '').length <= 1, `${at}: ${line}`);
          }
        }
      }
    }
  } finally { setLang('ko'); }
});

test('a start, a quiet, a wake and a wait the feed infers, at every width: the line never says it without its grade', () => {
  const agents = (step, background) => ({ kind: 'agent', sid: 'x', step, basis: 'inferred', ts: null, at: 1, agents: [{ id: 'a1', name: '대비 측정', type: 'general-purpose', background, status: 'running' }] });
  const run = (basis) => ({ kind: 'run', sid: 'x', step: 'start', status: 'running', basis, label: 'ci-failure-triage', ts: null, at: 1, phases: [{ name: 'a', done: 0, total: 1 }, { name: 'b', done: 0, total: 1 }] });
  const woken = { kind: 'directive', sid: 'x', step: 'woken', via: 'Wake', when: 'now', text: '세금은 따로 계산해', ts: null, at: 1 };
  const waits = { kind: 'signal', sid: 'x', code: 'maybe_blocked', level: 3, needsYou: true, text: 'Bash: npm test', ts: null, at: 1 };
  const until = new Date(2026, 6, 24, 14, 20).getTime();
  const limited = { kind: 'end', sid: 'x', state: 'done', report: '여기까지 했습니다.', stats: {}, until, auto: true, ts: until - 3_600_000, at: 1 };
  // Each beat: what its line says after the time, and the words that may stand without the grade (what is not a guess).
  const TOLD = {
    ko: [
      [run('inferred'), '⧉ 워크플로 시작 (추정) · ci-failure-triage  단계 2 · 에이전트 2', '⧉ 워크플로'],
      [agents('start', true), '◇ 백그라운드 에이전트 1 시작 (추정)  general-purpose "대비 측정"', '◇ 백그라운드 에이전트 1'],
      [agents('start', false), '◇ 서브에이전트 1 시작 (추정)  general-purpose "대비 측정"', '◇ 서브에이전트 1'],
      [agents('quiet', false), '◇ 서브에이전트 1 조용함 (추정)  general-purpose "대비 측정"', '◇ 서브에이전트 1'],
      [woken, '⇢ (추정) 깨움 · 새 턴이 열림 — 세금은 따로 계산해', '⇢'],
      [waits, '⚑ 나를 기다림 · 응답 없음(추정) — Bash: npm test', '⚑'],
      [limited, '◆ 사용 한도로 멈춤 · 14:20에 스스로 이어 감(추정)  여기까지 했습니다.', '◆ 사용 한도로 멈춤'],
    ],
    en: [
      [run('inferred'), '⧉ Workflow started (inferred) · ci-failure-triage  2 phase(s) · 2 agent(s)', '⧉ Workflow'],
      [agents('start', true), '◇ 1 background agent(s) started (inferred)  general-purpose "대비 측정"', '◇ 1 background agent(s)'],
      [agents('start', false), '◇ 1 subagent(s) started (inferred)  general-purpose "대비 측정"', '◇ 1 subagent(s)'],
      [agents('quiet', false), '◇ 1 subagent(s) quiet (inferred)  general-purpose "대비 측정"', '◇ 1 subagent(s)'],
      [woken, '⇢ (inferred) Woken · a new turn opened — 세금은 따로 계산해', '⇢'],
      [waits, '⚑ Needs you · No response (inferred) — Bash: npm test', '⚑'],
      [limited, '◆ Stopped by a usage limit · continues on its own at 14:20 (estimate)  여기까지 했습니다.', '◆ Stopped by a usage limit'],
    ],
  };
  const GRADE = /\((?:추정|inferred|estimate)\)/;
  const tag = [['cyan', '5 ci-flake    │ ']];
  try {
    for (const [lang, told] of Object.entries(TOLD)) {
      setLang(lang);
      for (const [b, whole, unguessed] of told) {
        assert.ok(paint(linesOf(b)[0]).endsWith(whole), `${lang}: ${paint(linesOf(b)[0])}`);
        for (const steady of [false, true]) {
          const drawn = (cols) => paint(linesOf(b)[0], { cols, steady });
          const plain = paint([unguessed], { steady });
          for (let cols = 1; cols <= 90; cols += 1) {
            const line = drawn(cols);
            // The time's five cells, then what the line says of the beat, without the "…" of a cut.
            const said = line.replace(/…$/, '').slice(5).trim();
            assert.ok(GRADE.test(line) || plain.startsWith(said), `${lang} ${cols} cells, steady ${steady}: ${line}`);
          }
        }
      }
      // With a session's tag, at 80 columns, a run's start says its grade; at 50, a wake does.
      assert.match(paint(linesOf(run('inferred'), { tag })[0], { cols: 79 }), GRADE, lang);
      assert.match(paint(linesOf(woken, { tag })[0], { cols: 49 }), GRADE, lang);
      assert.doesNotMatch(paint(linesOf(run('observed'))[0]), GRADE, `${lang}: a start the record says`);
    }
  } finally { setLang('ko'); }
});

test('a wake or a hand-over nobody saw confirmed, at every width: its line is never cut to the words that say it was', () => {
  const beat = (step) => ({ kind: 'directive', sid: 'x', step, when: 'now', text: '세금은 따로 계산해', ts: null, at: 1 });
  const TOLD = {
    ko: [['unconfirmed', '⚠ 깨움이 확인되지 않음'], ['undelivered', '✗ 전달 확인 실패']],
    en: [['unconfirmed', '⚠ Wake not confirmed'], ['undelivered', '✗ delivery not confirmed']],
  };
  try {
    for (const [lang, told] of Object.entries(TOLD)) {
      setLang(lang);
      for (const [step, words] of told) {
        for (const steady of [false, true]) {
          const own = paint([words], { steady });
          const glyph = paint([words.split(' ')[0]], { steady });
          for (let cols = 1; cols <= 90; cols += 1) {
            const line = paint(linesOf(beat(step))[0], { cols, steady });
            const said = line.replace(/…$/, '').slice(5).trim();
            assert.ok(said.startsWith(own) || glyph.startsWith(said), `${lang} ${step} ${cols} cells, steady ${steady}: ${line}`);
          }
          assert.ok(paint(linesOf(beat(step))[0], { steady }).includes(own), `${lang} ${step}: said where the line has room`);
        }
      }
    }
  } finally { setLang('ko'); }
});

test('a session\'s head says whether its state is a guess, and never says a guessed one without its grade at any width', () => {
  const GRADE = { ko: '(추정)', en: '(inferred)' };
  const v = view(fake().prompt('정산 스크립트 고쳐줘').say('수정합니다.'), { title: '정산 스크립트 고쳐줘' });
  const head = (basis) => {
    const [hello] = observe(newMemory(), { ...v, status: { ...v.status, state: 'working', basis } });
    assert.deepEqual([hello.kind, hello.state, hello.basis], ['hello', 'working', basis]);
    return linesOf(hello)[0];
  };
  try {
    for (const [lang, state] of [['ko', '작업 중'], ['en', 'Working']]) {
      setLang(lang);
      const known = '━━ 정산 스크립트 고쳐줘  shop-api · main ·';
      assert.equal(paint(head('observed')), `${known} ${state}`);
      assert.equal(paint(head('inferred')), `${known} ${state} ${GRADE[lang]}`);
      for (const steady of [false, true]) {
        for (let cols = 1; cols <= 90; cols += 1) {
          const line = paint(head('inferred'), { cols, steady });
          assert.ok(line.includes(GRADE[lang]) || paint([known], { steady }).startsWith(line.replace(/…$/, '').trimEnd()), `${lang} ${cols} cells, steady ${steady}: ${line}`);
        }
      }
    }
  } finally { setLang('ko'); }
});

test('the away recap at every width: each count is whole or not there, so a wake is never counted without its grade', () => {
  const some = { waiting: 1, reports: 2, withdrawn: 1, delivered: 3, woken: 2 };
  const every = { waiting: 1, reports: 12, withdrawn: 1, denied: 1, ended: 1, asks: 2, asksEnded: 1, gone: 1, passed: 1, agentsEnded: 14, agentsFailed: 1, delivered: 3, woken: 2, unconfirmed: 1, held: 1, health: 10 };
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      assert.match(t('ck.away.woken', { n: 2 }), /\((?:추정|inferred)\)$/);
      for (const digest of [{ woken: 2 }, some, every]) {
        const [, row] = awayRows(digest, 40 * 60_000);
        for (const steady of [false, true]) {
          const counts = Object.keys(every).filter((k) => digest[k]).map((k) => paint([t(`ck.away.${k}`, { n: digest[k] })], { steady }));
          const whole = paint(row, { steady });
          assert.equal(whole, `   ${counts.join(' · ')}`, lang);
          for (let cols = 1; cols <= cells(whole); cols += 1) {
            const line = paint(row, { cols, steady });
            const said = line.replace(/…$/, '').split(' · ').map((x) => x.trim()).filter((x) => x && x !== '·');
            assert.deepEqual(said, counts.slice(0, said.length), `${lang} ${cols} cells, steady ${steady}: ${line}`);
          }
        }
      }
    }
  } finally { setLang('ko'); }
});

test('an approval the gate stepped aside from (gate.whenUnwatched "pass") is told as not decided at the tower, never as handed to the terminal; ask\'s words stay', () => {
  const f = fake().prompt('배포해').say('배포합니다.');
  const mem = newMemory();
  observe(mem, view(f, { approvals: [], approvalsDecided: [] }));
  const a = { id: 'ap1', sessionId: 'x', tool: 'Bash', command: 'git push -f', head: 'git push -f', rule: 'force-push', requestedAt: 5, decision: 'withdrawn', note: 'passed', decidedAt: 5 };
  const p = observe(mem, view(f, { approvals: [], approvalsDecided: [a] }));
  assert.deepEqual(p.map((b) => [b.step, b.reason]), [['passed', 'passed']], 'its own step, with the reason the tower wrote');
  assert.deepEqual(observe(mem, view(f, { approvals: [], approvalsDecided: [a] })), [], 'told once');
  const unwatched = { kind: 'approval', sid: 'x', step: 'withdrawn', reason: 'unwatched', rule: 'force-push', ts: 1, at: 1 };
  try {
    for (const [lang, said, before, terminal] of [
      ['ko', '⤳ 관제탑이 결정하지 않음 (보는 사람이 없어 게이트가 비켜섬: Claude Code가 제 권한 규칙대로 묻거나 돌림) · force-push', '⤳ 터미널 질문으로 넘어감 (관제탑을 보는 사람이 없음) · force-push', /터미널/],
      ['en', '⤳ not decided at the tower (nobody was watching, so the gate stepped aside: Claude Code asks or runs it by its own permission rules) · force-push', '⤳ handed to the terminal prompt (nobody was watching the tower) · force-push', /terminal/],
    ]) {
      setLang(lang);
      assert.ok(draw(p[0]).endsWith(said), `${lang}: ${draw(p[0])}`);
      assert.doesNotMatch(draw(p[0]), terminal, lang);
      assert.ok(draw(unwatched).endsWith(before), `${lang}: ask's words are unchanged: ${draw(unwatched)}`);
      // The away recap counts it apart from the requests handed to the terminal, in words that do not say it went there.
      const [, row] = awayRows({ waiting: 0, reports: 0, withdrawn: 1, passed: 2, agentsEnded: 0, agentsFailed: 0, delivered: 0, held: 0, health: 0 }, 11 * 60_000);
      const words = row.map((x) => x[1]).join('');
      assert.ok(words.includes(t('ck.away.withdrawn', { n: 1 })) && words.includes(t('ck.away.passed', { n: 2 })), `${lang}: ${words}`);
      assert.doesNotMatch(t('ck.away.passed', { n: 2 }), terminal, lang);
      // A directive held after such a request says why in the same words: never that the approval went to the terminal.
      const held = draw({ kind: 'directive', sid: 'x', step: 'held', why: 'passed', text: '다음엔 문서도', ts: 1, at: 1 });
      assert.ok(held.includes(t('f.held.passed')), `${lang}: ${held}`);
      assert.doesNotMatch(held, terminal, `${lang}: ${held}`);
    }
  } finally { setLang('ko'); }
});

test('a wait for an approval is told once whichever the feed sees first — the request or the needs-you state — in one look or across looks; its end is told either way (C1)', () => {
  const f = fake().prompt('배포해').say('배포합니다.');
  read(f, 'a.js');
  const a = { id: 'ap1', sessionId: 'x', tool: 'Bash', command: 'git push --force origin main', rule: 'force-push', why: '', requestedAt: 5, deadline: 120_005, decision: null };
  const needs = (since) => ({ code: 'approval', level: 3, since, text: 'Bash: git push' });
  const waits = (beats) => beats.filter((b) => (b.kind === 'approval' && b.step === 'requested') || (b.kind === 'signal' && b.code === 'approval')).map((b) => b.kind);
  const look = (mem, extra) => observe(mem, view(f, { approvalsDecided: [], ...extra }));
  // The request first, the needs-you state a look later — and again from a later record (its `since` moves while the
  // session writes on, as when a background subagent's command is the one that waits).
  let mem = newMemory();
  look(mem, { approvals: [] });
  assert.deepEqual(waits(look(mem, { approvals: [a] })), ['approval']);
  assert.deepEqual(waits(look(mem, { approvals: [a], attention: [needs(5)] })), [], 'the needs-you state of the wait the request told');
  assert.deepEqual(waits(look(mem, { approvals: [a], attention: [needs(7)] })), [], 'nor from a later record');
  // A second request while the first still waits is a request of its own.
  const b = { ...a, id: 'ap2', command: 'npm publish', rule: 'publish', requestedAt: 8 };
  assert.deepEqual(waits(look(mem, { approvals: [a, b], attention: [needs(8)] })), ['approval']);
  // The needs-you state first (the request not yet in view), the request a look later: told once, by the state.
  mem = newMemory();
  look(mem, { approvals: [] });
  const first = look(mem, { approvals: [], attention: [needs(5)] });
  assert.deepEqual(waits(first), ['signal']);
  assert.match(draw(first.find((x) => x.kind === 'signal')), /⚑ 나를 기다림 · 승인 대기 — Bash: git push/);
  assert.deepEqual(waits(look(mem, { approvals: [], attention: [needs(6)] })), [], 'nor again from a later record while no request is in view');
  assert.deepEqual(waits(look(mem, { approvals: [a], attention: [needs(5)] })), [], 'the request of the wait already told');
  assert.deepEqual(waits(look(mem, { approvals: [a], attention: [needs(7)] })), []);
  // Its end is told; a new request after it is told by its own line.
  const end = look(mem, { approvals: [], approvalsDecided: [{ ...a, decision: 'allow', decidedBy: '관제 터미널', decidedAt: 9 }] });
  assert.deepEqual(end.filter((x) => x.kind === 'approval').map((x) => x.step), ['allowed']);
  assert.deepEqual(waits(look(mem, { approvals: [b], approvalsDecided: [{ ...a, decision: 'allow' }], attention: [needs(10)] })), ['approval']);
  // Both in one look, either way round in the lists: the request.
  assert.deepEqual(waits(look(newMemory(), { approvals: [a], attention: [needs(5)] })), ['approval']);
  // The state told while no request could be seen stands for the requests seen next, and only those.
  mem = newMemory();
  look(mem, { approvals: [] });
  look(mem, { approvals: [], attention: [needs(5)] });
  look(mem, { approvals: [a], attention: [needs(5)] });
  assert.deepEqual(waits(look(mem, { approvals: [a, b], attention: [needs(8)] })), ['approval'], 'a later request is its own');
  // A state that went away before any request was seen leaves nothing standing.
  mem = newMemory();
  look(mem, { approvals: [] });
  look(mem, { approvals: [], attention: [needs(5)] });
  look(mem, { approvals: [] });
  assert.deepEqual(waits(look(mem, { approvals: [a], attention: [needs(6)] })), ['approval']);
});

test('the live line is the session\'s own intention: never the human\'s steer, a delivered directive or a compaction', () => {
  const f = fake().prompt('CSV 내보내기 만들어줘').say('내보내기 모듈을 만듭니다.');
  read(f, 'a.js');
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: 'CSV만 지원하면 돼', origin: { kind: 'human' } } });
  assert.equal(liveOf(view(f)).phase, '내보내기 모듈을 만듭니다.');
  f.compact({ preTokens: 150_000 });
  assert.equal(liveOf(view(f)).phase, '내보내기 모듈을 만듭니다.');
  const v = view(f);
  v.story.turns.at(-1).phases.push({ title: '세금은 따로 계산해', src: 'directive', line: 999, start: 1, end: 1, steps: [], tools: 0, errors: 0 });
  assert.equal(liveOf(v).phase, '내보내기 모듈을 만듭니다.');
  // What the session says in answer to the human is its intention again.
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: '엑셀은 빼', origin: { kind: 'human' } } });
  read(f.say('CSV 내보내기만 남깁니다.'), 'b.js');
  assert.equal(liveOf(view(f)).phase, 'CSV 내보내기만 남깁니다.');
});

test('a label is what the human named the session, else a title with letters, else the latest prompt, else project#id', () => {
  const f = fake().prompt('첫 요청').end('네.').prompt('결제 모듈의 부분 환불을 고쳐줘. 테스트도.');
  const v = view(f);
  assert.equal(labelOf({ ...v, name: '환불 작업', nameSource: 'user' }), '환불 작업');
  assert.equal(labelOf({ ...v, title: '결제 버그 수정' }), '결제 버그 수정');
  assert.equal(labelOf({ ...v, title: '?' }), '결제 모듈의 부분 환불을 고쳐줘.');
  assert.equal(labelOf({ ...v, title: v.id.slice(0, 8) }), '결제 모듈의 부분 환불을 고쳐줘.');
  assert.equal(labelOf({ ...v, title: '?', story: { turns: [] } }), `shop-api#${v.id.slice(0, 4)}`);
  const hello = observe(newMemory(), { ...v, title: '?', northStar: '?' })[0];
  assert.equal(hello.label, '결제 모듈의 부분 환불을 고쳐줘.');
  assert.equal(hello.northStar, null, 'a north star of no words is not told');
  assert.equal(observe(newMemory(), { ...v, northStar: '결제 모듈 전체를 정리한다' })[0].northStar, '결제 모듈 전체를 정리한다');
  assert.match(draw(hello), /^━━ 결제 모듈의 부분 환불을 고쳐줘\. {2}shop-api · main/);
});

test('a label skips a slash command: it names what to run, not the work ("/autocompact auto all" is not a session\'s name)', () => {
  const slash = (name, args = '') => `<command-name>${name}</command-name><command-message>${name.slice(1)}</command-message><command-args>${args}</command-args>`;
  const f = fake().prompt('결제 모듈의 부분 환불을 고쳐줘').end('네.').prompt(slash('/autocompact', 'auto all')).end('자동 압축을 켰습니다.');
  assert.equal(labelOf(view(f, { title: '?' })), '결제 모듈의 부분 환불을 고쳐줘');
  // The turn it opened is still told, in the human's words.
  assert.ok(observe(newMemory(), view(f, { title: '?' })).some((b) => b.kind === 'turn' && b.prompt === '/autocompact auto all'));
  // Only slash commands: the project and the start of the id.
  const g = fake().prompt(slash('/review', 'src/pay')).end('검토했습니다.');
  const w = view(g, { title: '?' });
  assert.equal(labelOf(w), `shop-api#${w.id.slice(0, 4)}`);
  // A prompt that only starts with a path is the human's words.
  assert.equal(labelOf(view(fake().prompt('/work/shop-api/pay.js 의 반올림을 고쳐줘').end('네.'), { title: '?' })), '/work/shop-api/pay.js 의 반올림을 고쳐줘');
});

test('a label skips a prompt of fewer than two letters ("?" included) and walks back to an earlier one; with none left, project#id', () => {
  const f = fake().prompt('결제 모듈의 부분 환불을 고쳐줘').end('네.').prompt('?').end('무엇을 도와드릴까요?').prompt(' ㅇ \n').end('네.');
  const v = view(f, { title: '?' });
  assert.equal(labelOf(v), '결제 모듈의 부분 환불을 고쳐줘');
  const hello = observe(newMemory(), v)[0];
  assert.match(draw(hello), /^━━ 결제 모듈의 부분 환불을 고쳐줘 {2}shop-api/);
  assert.ok(!draw(hello).startsWith('━━ ?'));
  // Two letters are enough to say something.
  assert.equal(labelOf(view(fake().prompt('?').end('네.').prompt('ok').end('네.'), { title: '?' })), 'ok');
  // Nothing but marks and single letters: the project and the start of the id.
  const g = fake().prompt('?').end('네.').prompt('!!').end('네.').prompt('ㅇ').end('네.');
  const w = view(g, { title: '?' });
  assert.equal(labelOf(w), `shop-api#${w.id.slice(0, 4)}`);
});

test('an intention said again in the same turn is not told again: its summary says how many times', () => {
  const f = fake().prompt('go');
  for (let i = 0; i < 3; i += 1) f.say('테스트를 돌립니다.').tool('Bash', { command: 'ls' }, { text: 'x' });
  f.end('끝.');
  const beats = observe(newMemory(), view(f));
  assert.deepEqual(beats.filter((b) => b.kind === 'phase').map((b) => b.title), ['테스트를 돌립니다.']);
  assert.deepEqual(beats.filter((b) => b.kind === 'done').map((b) => b.times ?? null), [null, 2, 3]);
  assert.match(draw(beats.filter((b) => b.kind === 'done')[2]), /3번째/);
});

test('recap: at most max phases since a time, without touching any memory', () => {
  const f = fake().prompt('전부 정리해줘');
  for (let i = 1; i <= 9; i += 1) read(f.say(`${i}번째 묶음을 정리합니다.`), `f${i}.js`);
  const v = view(f);
  const before = JSON.stringify(v);
  const mem = newMemory();
  observe(mem, v);
  const memBefore = JSON.stringify([...mem.turns]);
  const since = v.story.turns[0].phases[2].start;
  const r = recap(v, { since, max: 4 });
  assert.deepEqual(r.filter((b) => b.kind === 'phase').map((b) => b.title), [6, 7, 8, 9].map((i) => `${i}번째 묶음을 정리합니다.`));
  assert.equal(r.find((b) => b.kind === 'skipped').n, 3);
  assert.equal(JSON.stringify(v), before);
  assert.equal(JSON.stringify([...mem.turns]), memBefore);
  assert.ok(recap(v, { since: Infinity }).length === 0);
  assert.ok(recap(v, {}).filter((b) => b.kind === 'phase').length <= CATCH_UP_PHASES);
});

test('check_failed (a failing check with no edit) is a signal the feed tells', () => {
  const f = fake().prompt('go');
  read(f, 'a.js');
  const v = view(f, { attention: [{ code: 'check_failed', level: 2, since: 1, text: 'npm test' }] });
  const beats = observe(newMemory(), v);
  assert.deepEqual(beats.filter((b) => b.kind === 'signal').map((b) => b.code), ['check_failed']);
});

test('a turn whose evidence is "nothing changed" but whose last check failed says so at its end', () => {
  const f = fake().prompt('테스트만 돌려줘');
  f.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n2 failing' }).end('두 개가 실패합니다.');
  const end = observe(newMemory(), view(f)).find((b) => b.kind === 'end');
  assert.equal(end.evidence.state, 'na');
  assert.match(draw(end), /검사 실패 · 변경 없음 \(테스트: npm test\)/);
});

test('observe stays linear as a watched session grows: every turn told, every hidden check counted', () => {
  // The shape a transcript gives (checked here on a small one), then the same shape built directly, at 1,000 and 8,000
  // turns: work per phase times every hidden check (16,000 phases × 48,000 checks) costs a second there and fails this
  // (measured: 1,084 ms against 21 ms); the binary search costs tens of milliseconds.
  const f = fake().prompt('시작').end('네.').prompt('고쳐줘').say('고칩니다.');
  edit(f).tool('Bash', { command: 'npm test 2>&1 | tail -3' }, { text: 'ok' }).say('확인합니다.');
  read(f, 'a.js').end('끝.');
  const real = view(f);
  const [phase] = real.story.turns[1].phases;
  const [run] = real.evidence.runs;
  assert.deepEqual([phase.src, phase.steps.length > 0, run.outcome, typeof run.line], ['narration', true, 'masked', 'number']);
  const build = (turns) => {
    const story = { turns: [{ ...real.story.turns[0] }] };
    const runs = [];
    let line = 100;
    let ts = 1;
    for (let i = 0; i < turns; i += 1) {
      const turnLine = line++;
      const phases = [];
      for (let p = 0; p < 2; p += 1) {
        const at = line++;
        for (let k = 0; k < 3; k += 1) runs.push({ ...run, line: line++, ts: ts++ });
        phases.push({ ...phase, title: `${i}-${p}`, line: at, start: ts, end: ts, steps: [{ ...phase.steps[0], from: at + 1, to: line - 1 }] });
      }
      const final = { line: line++, text: `${i} 끝.` };
      story.turns.push({ ...real.story.turns[1], n: i + 2, line: turnLine, ts, start: ts, end: ts, phases, final });
    }
    const v = { ...real, story, evidence: { ...real.evidence, runs } };
    return { key: 'x'.repeat(turns), first: { ...v, story: { turns: story.turns.slice(0, 1) }, evidence: { ...v.evidence, runs: [] } }, full: v };
  };
  const small = build(1000);
  const large = build(8000);
  const by = new Map([[small.key, small], [large.key, large]]);
  const r = growth(large.key, small.key, (key) => {
    const { first, full } = by.get(key);
    const mem = newMemory();
    observe(mem, first);
    const beats = observe(mem, full);
    assert.equal(beats.filter((b) => b.kind === 'done').length, full.story.turns.length * 2 - 2);
  });
  assert.ok(r.ok, r.detail);
});

test('a quick path\'s change key holds every count the live line shows: a job that turns unknown with the clock alone is read again', () => {
  // watch and the cockpit rebuild the live line from a cached view while their change key holds; the row's counts move
  // with the clock (a run with no new journal turns unknown) when nothing else in the key does.
  const live = liveOf(view(fake().prompt('배포 스크립트를 돌려줘').say('돌립니다.')));
  const groups = { agents: Object.keys(live.agents), jobs: Object.keys(live.jobs) };
  assert.deepEqual(groups, { agents: ['running', 'failed'], jobs: ['running', 'unknown'] });
  const row = { agents: { total: 2, running: 1, failed: 0 }, jobs: { running: 1, failed: 0, unknown: 0 } };
  for (const [group, keys] of Object.entries(groups)) {
    for (const k of keys) {
      const moved = { ...row, [group]: { ...row[group], [k]: row[group][k] + 1 } };
      assert.notEqual(liveCountsKey(moved), liveCountsKey(row), `${group}.${k}`);
    }
  }
  assert.equal(liveCountsKey({}), liveCountsKey({ agents: null, jobs: undefined }));
});
