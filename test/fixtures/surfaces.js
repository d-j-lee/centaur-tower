// The coherence fixtures (D46): one Claude Code tree per fixture, every surface that tells where a session stands run over
// it, and the facts each one says read back out of what it prints. A fact is said with a label — an i18n key and, where
// the label counts something, its number — so the comparison is of labels, never of whole lines: a line may leave a fact
// out (a designed omission, listed with its reason in test/unit/coherence.test.js) but never say it with other words or
// another number than the core decided.
//
// The facts: the state, its basis (observed or inferred), the evidence and the edits after the check it rests on, the
// signal a line tells, the context in use, how far the next compaction is, the subagents running and failed, the
// background jobs running and unknown. Ages, the intention, the tool and the cost are left to each surface (they are
// measured from different instants or worded for a different reader by design) and are not compared.
//
// The facts beside the state (BESIDE, wave B) are each one function's words in web/js/words.js, said on a line or an
// element of their own: they are compared as those words, whole, where each surface says them (compareBeside).
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { FakeSession, writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index, procStartOf } from '../../src/store/index.js';
import { glanceFileOf, runGlance } from '../../src/cli/glance.js';
import { writeGlance } from '../../src/store/glance.js';
import { statusRows } from '../../src/cli/statusline.js';
import { runWatch } from '../../src/cli/watch.js';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { buildSnapshot } from '../../src/snapshot/snapshot.js';
import { viewOf } from '../../src/cli/lines.js';
import { liveOf } from '../../src/core/feed.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { createFlow } from '../../src/cli/cockpit/overlays/flow.js';
import { turnIndex, foldAuto } from '../../src/core/flow.js';
import { buildStory } from '../../src/core/story.js';
import { liveLine, toldSignal, STATE_GLYPH, WAKE_GLYPH, sinceWords, accountWords, metaWords, compactionWords, hookErrorsWords, wakeGlyph, wakeLabel } from '../../web/js/words.js';
import { t, setLang, getLang } from '../../web/js/i18n.js';
import { tmpDir, load, endWithNoText } from '../helpers.js';

const MIN = 60_000;
const P = '/work/coherence';
/** Each fixture's session id: fixed, so a failure names the same session on every run. */
const idOf = (n) => `fc${String(n).padStart(6, '0')}-c0de-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * The registry entry of a session whose process is this test's own: alive wherever the test runs. On Linux its start time
 * is read and matches, so the state is observed; elsewhere nobody can tell the pid is the session's, so it is inferred —
 * the surfaces are compared with each other and with the core, never with "observed".
 */
const alive = (now, extra = {}) => ({ pid: process.pid, startedAt: now - 5000, procStart: procStartOf(process.pid), ...extra });

/**
 * How long the machine the fixtures run on has been up, in seconds, for every index the harness builds: a day. Where no
 * start time can be read (Windows), the index rules out a process that started before the machine did. The fixtures write
 * their start times on their own clock (`now`), and the host's uptime is measured on the real one: a CI runner booted ten
 * minutes ago made a process that started twenty fixture minutes ago older than the machine, and the fixture's session
 * gone (no live process, no subagent at work), on that runner only.
 */
export const UPTIME = () => 86_400;

/** The turn's last record is the error Claude Code wrote in the model's place (isApiErrorMessage). */
const apiError = (s) => { s.records.at(-1).isApiErrorMessage = true; return s; };

/** Labels a session may say in its own words, in English (the Korean ones are in the fixtures' sentences). */
const LABEL_WORDS = {
  request: 'Verified? Failing? 2 job(s) (inferred)',
  narration: '3 agent(s) Working, Failing, Context 97%',
};

/**
 * The fixtures the coherence rules name (D46) and a few the rules below need. `make(s, now)` writes the session on a
 * FakeSession that starts ten minutes before `now`. `intake`: what Claude Code's status line reported two seconds ago (an
 * exact window, and the account's limits: statusInputOf). `approval`: a request waiting in the tower's desk — a reader
 * sees it in the glance file the tower writes (D30). `seen`: the human has read the session's report. `tree`: the session
 * works in that worktree of its repository (`<repository>/.claude/worktrees/<tree>`), on `branch`.
 * @type {{name:string, make:(s:FakeSession, now:number)=>FakeSession, intake?:{window:number, usedPct:number}, approval?:object, context?:number, seen?:boolean, tree?:string, branch?:string}[]}
 */
export const FIXTURES = [
  { name: 'working', make: (s, now) => s.prompt('결제 고쳐줘').say('원장 반올림 규칙을 맞춥니다.').pending('Bash', { command: 'npm run build' }).live('busy', alive(now)) },
  { name: 'stale-working', make: (s, now) => s.prompt('고쳐').tool('Bash', { command: 'npm test' }, { text: 'pass' }).tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).say('다음 파일을 봅니다.').pending('Read', { file_path: `${s.cwd}/b.js` }).live('busy', alive(now)) },
  { name: 'question', make: (s, now) => s.prompt('대시보드').pending('AskUserQuestion', { questions: [{ question: '차트 라이브러리는?' }] }).live('waiting', alive(now, { waitingFor: 'question' })) },
  { name: 'verified', make: (s, now) => s.prompt('고쳐').tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { text: 'pass 3' }).end('고쳤고 테스트가 통과합니다.').live('idle', alive(now)) },
  { name: 'failing', make: (s, now) => s.prompt('고쳐').tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).end('테스트가 실패합니다.').live('idle', alive(now)) },
  { name: 'masked', make: (s, now) => s.prompt('고쳐').tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test | tail -5' }, { text: 'ok' }).end('돌렸습니다.').live('idle', alive(now)) },
  { name: 'stale', make: (s, now) => s.prompt('고쳐').tool('Bash', { command: 'npm test' }, { text: 'pass' }).tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Edit', { file_path: `${s.cwd}/b.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('고쳤습니다.').live('idle', alive(now)) },
  { name: 'loop', make: (s, now) => { s.prompt('CI 고쳐'); for (let i = 0; i < 3; i += 1) s.tool('Bash', { command: 'npm run lint' }, { error: 'Exit code 1' }); return s.say('다시 봅니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now)); } },
  { name: 'approval', make: (s, now) => s.prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' }).live('busy', alive(now)),
    approval: { tool: 'Bash', command: 'git push --force origin main', rule: 'force-push', timeoutSec: 120 } },
  // Nothing changed, and the check that ran failed: not this session's failure (attention check_failed).
  { name: 'check-failed', make: (s, now) => s.prompt('테스트만 돌려').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n2 failing' }).end('테스트가 실패합니다.').live('idle', alive(now)) },
  // A turn that ended on an API error after a failing check: the failed turn is the signal every line tells, and the
  // failing checks are the evidence beside it.
  { name: 'turn-failed', make: (s, now) => apiError(s.prompt('고쳐').tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).end('API Error: 529 overloaded')).live('idle', alive(now)) },
  // A turn the API refused for a usage limit that lifts three hours from now, its process gone: it waits for the limit
  // (attention rate_limited, with the time it lifts), which every line tells as it tells a failed turn.
  { name: 'rate-limited', make: (s, now) => s.prompt('결제 고쳐').say('고칩니다.').rateLimited('five_hour', now + 3 * 60 * MIN).live('idle', { pid: 999999 }) },
  // A subagent that failed after the human last spoke.
  { name: 'agent-failed', make: (s, now) => s.prompt('나눠서').tool('Agent', { description: 'part a', subagent_type: 'general-purpose', prompt: 'part a' }, { error: 'Agent failed: tool error' }).end('하위 작업이 실패했습니다.').live('idle', alive(now)) },
  // A pid that answers with nothing to tie it to the session (its registry entry has no start time): inferred.
  { name: 'inferred', make: (s, now) => s.prompt('살펴봐').say('살펴봅니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now, { procStart: undefined })) },
  // No registry entry: alone in its tree, nothing says whether a process runs it (inferred); beside sessions that are
  // registered, none does.
  { name: 'unregistered', make: (s) => s.prompt('훑어봐').say('훑어봅니다.').tool('Read', { file_path: `${s.cwd}/a.js` }, { text: 'x' }) },
  // Three background subagents still writing: the session's last record is seconds old.
  { name: 'agents', make: (s, now) => { s.prompt('셋으로 나눠'); for (const d of ['a', 'b', 'c']) s.agent({ type: 'general-purpose', description: `part ${d}`, background: true, build: (sub) => sub.say(`part ${d}`) }); return s.say('기다립니다.').endAt(now - 3000).live('busy', alive(now)); } },
  // A turn handed back while a background subagent still writes: the session works in the background (inferred).
  { name: 'background', make: (s, now) => s.prompt('뒤에서 정리해').agent({ type: 'general-purpose', description: 'tidy up', background: true, build: (sub) => sub.say('정리를 시작합니다.') })
    .end('맡겼습니다.').endAt(now - 3000).live('idle', alive(now, { startedAt: now - 20 * MIN })) },
  // The same with the subagent gone quiet but not over: it still keeps the session working, and every line counts it.
  { name: 'quiet-agent', make: (s, now) => s.prompt('뒤에서 조사해').agent({ type: 'general-purpose', description: 'look around', background: true, build: (sub) => sub.say('조사를 시작합니다.') })
    .end('맡겼습니다.').endAt(now - 5 * MIN).live('idle', alive(now, { startedAt: now - 20 * MIN })) },
  // A background command with no notice and no process: its run is unknown, not running.
  { name: 'unknown', make: (s) => s.prompt('e2e 돌려').background('npm run e2e', { desc: 'e2e' }).end('백그라운드로 돌립니다.') },
  // A workflow run still going, with one subagent of its own still writing: one subagent and one job, never two subagents.
  { name: 'workflow', make: (s, now) => s.prompt('감사 돌려').workflow({ name: 'audit', agents: [{ label: 'find:core', phase: 'Find', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }), done: false }] })
    .say('기다립니다.').endAt(now - 3000).live('busy', alive(now, { startedAt: now - 20 * MIN })) },
  // Three failures in a row at 93 % of an exact window: the loop is the signal, with its count, and the
  // context figure stands beside it in its level's colour.
  { name: 'loop-context', context: 186_000, intake: { window: 200_000, usedPct: 93 }, make: (s, now) => { s.prompt('CI 고쳐'); for (let i = 0; i < 3; i += 1) s.tool('Bash', { command: 'npm run lint' }, { error: 'Exit code 1' }); return s.say('다시 봅니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now)); } },
  // High context, the window reported exactly by Claude Code's status line, its percentage agreeing with the transcript.
  { name: 'context', context: 186_000, intake: { window: 200_000, usedPct: 93 }, make: (s, now) => s.prompt('길게').say('계속합니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now)) },
  // Claude Code's percentage of a 1M window, which the transcript's count contradicts: the percentage decides.
  { name: 'context-cc', context: 186_000, intake: { window: 1_000_000, usedPct: 93 }, make: (s, now) => s.prompt('길게').say('이어서 합니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now)) },
  // Claude Code's own figure for a 1M window while no live process speaks for the session: the tower keeps the transcript's
  // count on the window it assumes (intakeApplies), and the session's own status line says Claude Code's figure.
  { name: 'context-unregistered', context: 186_000, intake: { window: 1_000_000, usedPct: 19 }, make: (s) => s.prompt('길게').say('계속합니다.').pending('Read', { file_path: `${s.cwd}/a.js` }) },
  // A finished turn at 93 % of an exact window: the attention rule raises no context signal for a session that is not live,
  // and its figure is still red where it is shown. The context in the other states, and at the lower level.
  { name: 'context-done', context: 186_000, intake: { window: 200_000, usedPct: 93 }, make: (s, now) => s.prompt('정리해').say('정리합니다.').end('정리했습니다.').live('idle', alive(now)) },
  { name: 'context-warn-done', context: 170_000, intake: { window: 200_000, usedPct: 85 }, make: (s, now) => s.prompt('요약해').say('요약합니다.').end('요약했습니다.').live('idle', alive(now)) },
  { name: 'context-asked', context: 186_000, intake: { window: 200_000, usedPct: 93 }, make: (s, now) => s.prompt('화면').pending('AskUserQuestion', { questions: [{ question: '어느 쪽으로 할까요?' }] }).live('waiting', alive(now, { waitingFor: 'question' })) },
  // A finished turn at the critical level exactly, of an exact window: the figure in red, not a signal.
  { name: 'context-92-done', context: 184_000, intake: { window: 200_000, usedPct: 92 }, make: (s, now) => s.prompt('줄여').say('줄입니다.').end('줄였습니다.').live('idle', alive(now)) },
  // Left thirteen hours ago at a failing check, with a failed subagent and a job nobody can say still runs: parked, idle —
  // and the evidence and the counts are still said where they are said.
  {
    name: 'parked-failing',
    make: (s, now) => s.prompt('나눠서 고쳐').tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' })
      .tool('Agent', { description: 'part a', subagent_type: 'general-purpose', prompt: 'part a' }, { error: 'Agent failed: tool error' }).background('npm run e2e', { desc: 'e2e' })
      .end('테스트가 실패합니다.').endAt(now - 13 * 60 * MIN),
  },
  // Its report read and its process gone (a registry entry whose pid no longer runs): idle, reviewed — the check before
  // the last edits still stale.
  {
    name: 'reviewed-stale', seen: true,
    make: (s) => s.prompt('고쳐').tool('Bash', { command: 'npm test' }, { text: 'pass' }).tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' })
      .tool('Edit', { file_path: `${s.cwd}/b.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('고쳤습니다.').live('idle', { pid: 999999 }),
  },
  // Left thirteen hours ago at 93 % (the transcript's count against the window the tower assumes): parked, idle.
  { name: 'context-idle', context: 186_000, make: (s, now) => s.prompt('마무리해').say('마무리합니다.').end('마무리했습니다.').endAt(now - 13 * 3_600_000) },
  // The session's own words full of labels in both languages — its request, its narration, the file it reads, the
  // question it asks: they are what it said, not a surface saying a fact (factsOf masks them out of a line).
  { name: 'words', make: (s, now) => s.prompt(`검증됨인지 봐, 작업 2 · ${LABEL_WORDS.request}`).say(`에이전트 3개가 작업 중이라 실패 중 · ${LABEL_WORDS.narration}`)
    .pending('Read', { file_path: `${s.cwd}/연속 실패 4회 4 failures in a row.md` }).live('busy', alive(now)) },
  { name: 'words-asked', make: (s, now) => s.prompt('봐줘').pending('AskUserQuestion', { questions: [{ question: `실패 중인 검사를 고칠까요? 에이전트 3 · 작업 2 · ${LABEL_WORDS.narration}` }] }).live('waiting', alive(now, { waitingFor: 'question' })) },
  // Left to work on after the human's last prompt (the facts beside the state, BESIDE): a file changed and a check that
  // came to pass, a push and a pull request, turns that woke on their own (a task's notice, another session's message, a
  // monitor's event) with an automatic compaction before each of the last two, so the next one can be told; the effort
  // its responses ran at.
  {
    name: 'away',
    make: (s, now) => s.effort('high').prompt('정산 마무리해').tool('Edit', { file_path: `${s.cwd}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' })
      .tool('Bash', { command: 'npm test' }, { text: 'pass 3' }).tool('Bash', { command: 'git push origin main' }, { text: 'ok' }).prLink(42).end('고치고 올렸습니다.')
      .wake('task', { taskId: 'w0001task', status: 'completed' }).end('작업이 끝났습니다.')
      .compactBoundary(160_000, 30_000).wake('peer', { text: '검토를 마쳤습니다.' }).end('메시지를 읽었습니다.')
      .compactBoundary(158_000, 30_000).wake('monitor', { event: 'deploy ok', desc: 'deploy' }).end('배포를 확인했습니다.')
      .live('idle', alive(now)),
  },
  // A build the session left running in the background, whose notice woke it when the build failed: a small turn nobody
  // typed, the latest, which every surface that lists it says in words.js's words for a failed task (wakeLabel), not in
  // the words of one that finished.
  {
    name: 'woke-failed',
    make: (s, now) => s.prompt('빌드 돌려 둬').background('npm run build', { desc: 'build', taskId: 'bfx35a01' }).end('백그라운드로 돌립니다.')
      .wake('task', { taskId: 'bfx35a01', status: 'failed' }).end('빌드가 실패했습니다.').live('idle', alive(now)),
  },
  // At work in a worktree of its repository, with no name of its own in the registry: its one label says the worktree
  // ("fx36 ⑂ledger"), so a surface that sets the session's facts beside its name leaves the worktree out of them
  // (BESIDE_SAID `named`); the others say it in metaWords' words, with its branch, which says more than the name. Its status
  // line reports that worktree (statusInputOf), so the status line of a session no glance knows says the branch too.
  {
    name: 'worktree', tree: 'ledger', branch: 'feat/close-books', intake: { window: 200_000, usedPct: 11 },
    make: (s, now) => s.prompt('원장 마감해').say('원장을 맞춥니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now)),
  },
  // A run the session left in the background that its time limit killed (measured 334: `<status>killed</status>`), whose
  // notice woke it: neither finished nor failed, so every surface that lists the turn says it in words.js's words for any
  // other end (turn.wake.task_done.update).
  {
    name: 'woke-killed',
    make: (s, now) => s.prompt('e2e 돌려 둬').background('npm run e2e', { desc: 'e2e', taskId: 'bfx37a01' }).end('백그라운드로 돌립니다.')
      .wake('task', { taskId: 'bfx37a01', status: 'killed' }).end('e2e가 시간 한도에 걸려 멈췄습니다.').live('idle', alive(now)),
  },
  // A subagent handed back its result, which opened a turn of its own: every surface that lists it says a subagent's
  // result, not another session's message (turn.wake.peer.handback).
  {
    name: 'woke-handback',
    make: (s, now) => s.prompt('검토 맡겨').agent({ type: 'general-purpose', description: 'review', background: true, build: (a) => a.end('이상 없음') }).end('맡겼습니다.')
      .wake('peer', { handback: true, from: s.agents[0].agentId, text: '이상 없음' }).end('검토 결과를 읽었습니다.').live('idle', alive(now)),
  },
  // A turn the human cut with Esc: theirs to look at, as a finished one is, and no report.
  {
    name: 'interrupted',
    make: (s, now) => s.prompt('원장 정리해').say('원장부터 읽습니다.').tick(1000)
      .raw({ type: 'user', timestamp: new Date(s.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } }).live('idle', alive(now)),
  },
  // A hook refuses every push: nothing failed, and the session gets nowhere (attention blocked_loop, with its count).
  {
    name: 'blocked',
    make: (s, now) => {
      s.prompt('배포해줘');
      for (let i = 0; i < 3; i += 1) s.tool('Bash', { command: 'git push origin main' }, { error: 'PreToolUse:Bash hook error: pushes are off here', denial: 'permission-rule' });
      return s.say('다시 해 봅니다.').pending('Read', { file_path: `${s.cwd}/a.js` }).live('busy', alive(now));
    },
  },
  // A turn after one that reported, ended with no text of its own: the human's to look at, and no report (the text before
  // it is the turn's before).
  {
    name: 'no-text',
    make: (s, now) => endWithNoText(s.prompt('원장 정리해').end('원장을 정리했습니다.').prompt('빈 줄도 지워').tool('Read', { file_path: `${s.cwd}/a.js` }, { text: 'x' })).live('idle', alive(now)),
  },
];

/**
 * The name a fixture's session goes by on every surface ("fx07"): its project folder's. Never a word a label could
 * contain, so reading the facts back cannot take the name for one.
 */
export const labelOf = (fixture) => `fx${String(FIXTURES.indexOf(fixture) + 1).padStart(2, '0')}`;

/**
 * A fixture's session, its records ending at `now`, ten minutes after it started (unless the fixture moves them): in its
 * project folder, or in the worktree `tree` of it.
 */
export function sessionOf(fixture, now) {
  const at = FIXTURES.indexOf(fixture) + 1;
  const cwd = fixture.tree ? `${P}/${labelOf(fixture)}/.claude/worktrees/${fixture.tree}` : `${P}/${labelOf(fixture)}`;
  const s = new FakeSession({ id: idOf(at), cwd, start: now - 10 * MIN, ...(fixture.branch ? { branch: fixture.branch } : {}), ...(fixture.context ? { context: fixture.context } : {}) });
  return fixture.make(s, now);
}

/**
 * What Claude Code's status line gives the command for this fixture at `now`: its intake's numbers, with the account's
 * limits resetting ahead of `now` (the five-hour one in two hours, the seven-day one in three days) — or no context, cost
 * and limits at all. A fixture in a worktree (`tree`) reports that worktree and its branch, as Claude Code does there.
 */
export function statusInputOf(fixture, s, now) {
  const rate = { five_hour: { used_percentage: 23.5, resets_at: Math.floor((now + 2 * 3_600_000) / 1000) }, seven_day: { used_percentage: 41.2, resets_at: Math.floor((now + 3 * 86_400_000) / 1000) } };
  const repo = fixture.tree ? s.cwd.slice(0, s.cwd.lastIndexOf('/.claude/worktrees/')) : null;
  const tree = fixture.tree ? { worktree: { name: fixture.tree, path: s.cwd, branch: fixture.branch ?? `worktree-${fixture.tree}`, original_cwd: repo, original_branch: 'main' } } : {};
  return fixture.intake
    ? statusLineInput(s, { window: fixture.intake.window, usedPct: fixture.intake.usedPct, usd: 0.5, rate_limits: rate, ...tree })
    : statusLineInput(s, { context_window: undefined, cost: undefined, rate_limits: undefined, ...tree });
}

/**
 * Writes into the state directory what the tower keeps of a fixture besides its transcript: the intake its status line
 * reported two seconds before `now`, and, for `seen`, the human having read its report.
 */
export function writeStateOf(fixture, s, state, now) {
  if (fixture.seen) state.markSeen(s.id, now);
  if (!fixture.intake) return;
  const at = now - 2000;
  const info = intakeOf(JSON.stringify(statusInputOf(fixture, s, now)), { at });
  writeIntake(state, s.id, info.record, { now: at });
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const strip = (s) => s.replaceAll(new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g'), '').replaceAll(new RegExp(`${ESC}\\][^${BEL}]*${BEL}`, 'g'), '');
const textOf = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
const linesOf = (text) => strip(text).split(/\r?\n/).filter((l) => l.trim());
const lastLine = (text) => linesOf(text).at(-1) ?? '';
/** Row B of a cockpit frame (the row above C): its fleet, without the banner set against its right edge. */
const fleetRowOf = (text) => (linesOf(text).at(-2) ?? '').split(/ {2,}/)[0].trimEnd();

/**
 * Builds one fixture's tree, the index a tower would hold over it (with the desk that holds its approval), the glance
 * file that tower writes, and runs every surface over them at `now`.
 * @returns {Promise<{fixture:object, id:string, row:object, entry:object, snapshot:object, detail:object, lines:Record<string,string|null>,
 *   statusPieces:any[], whole:Record<string,string>, account:object}>}
 *   lines: what each surface printed for this session; null for a surface that does not run for this fixture.
 *   statusPieces: the status line's first row as styled pieces, for the colour its warnings take ·
 *   whole: what each terminal printed whole, as text (besideSaid reads the facts beside the state from it; the status
 *   line's two rows, its row where no glance knows the session as `statuslineAlone` (a fixture with an intake), the
 *   cockpit's `h` window as `cockpitFlow`) · account: the overview's band
 */
export async function surfacesOf(fixture, { now, lang = 'ko' }) {
  setLang(lang);
  const dir = tmpDir('centaur-coherence-');
  const root = path.join(dir, 'claude');
  const home = path.join(dir, 'home');
  const s = sessionOf(fixture, now);
  writeTree(root, [s]);
  const clock = () => now;
  const state = new State(home, clock);
  writeStateOf(fixture, s, state, now);
  // The tower's side: a desk that can hold a request, the index over it, the glance file it writes.
  const desk = new Desk({ state, clock });
  if (fixture.approval) desk.requestApproval({ sessionId: s.id, ...fixture.approval });
  const index = new Index({ roots: [root], state, desk, now: clock, uptime: UPTIME });
  await index.scan();
  const overview = index.overview();
  const row = overview.sessions.find((r) => r.id === s.id);
  const { file } = glanceFileOf({ index, desk, state, now });
  writeGlance(home, file, { now });
  const entry = file.sessions.find((e) => e.id === s.id);
  const snap = await buildSnapshot(index);
  const snapshot = snap.overview.sessions.find((r) => r.id === s.id);
  const detail = await index.detail(s.id);
  index.stop?.();
  const live = liveOf(viewOf(detail));

  const lines = {};
  // What each surface prints whole, for the facts beside the state (BESIDE), which a surface says apart from the line above.
  const whole = {};
  // 1. words.liveLine over the core's live view of the session (what watch and the cockpit put after the state).
  lines.liveLine = textOf(liveLine(live, now));
  // 2. The status line, given what Claude Code would give it (the same numbers as the intake the tower read), on two
  // rows: the second is the fleet and the account's band.
  setLang(lang);
  const status = statusRows({ text: JSON.stringify(statusInputOf(fixture, s, now)), home, now, cols: 400, rows: 2, write: false }).rows;
  const statusPieces = status[0];
  lines.statusline = textOf(statusPieces);
  whole.statusline = status.map(textOf).join('\n');
  // 2b. The same status line where no tower's glance knows the session yet: Claude Code's own facts in its place (its
  // context, cost, limit, pull request and worktree), said where the tower's row says the same — for a fixture whose
  // intake the tower read, the very report the status line is given.
  if (fixture.intake) {
    const alone = statusRows({ text: JSON.stringify(statusInputOf(fixture, s, now)), home: tmpDir('centaur-coherence-alone-'), now, cols: 400, rows: 1, write: false }).rows;
    whole.statuslineAlone = textOf(alone[0]);
  }
  // 3. `centaur glance --plain`: the line that names this session.
  let g = '';
  await runGlance({ home, root: [root], plain: true, all: true, lang }, { out: { write: (x) => { g += x; }, columns: 400 }, env: {}, now: clock, uptime: UPTIME });
  lines.glance = strip(g).split(/\r?\n/).find((l) => l.includes(` ${labelOf(fixture)} `)) ?? null;
  whole.glance = strip(g);
  // Readers build their own index with a read-only desk: a waiting request lives only in the tower's, and they read it
  // from the glance file written above (D30).
  if (!NOT_RUN.some((n) => n.when(fixture))) {
    // 4. `centaur watch --once`: its last line is the session's live line.
    let w = '';
    const out = { isTTY: false, write: (x, cb) => { w += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, session: s.id, once: true, lang, color: false, now: clock, uptime: UPTIME, out });
    lines.watch = lastLine(w);
    whole.watch = strip(w);
    // 5. `centaur cockpit --frame`: the footer's last row (C) is the focused session's live line, and the row above it
    // (B) the fleet, this session's badge alone in it.
    const pipe = new EventEmitter();
    Object.assign(pipe, { isTTY: false, columns: 400, rows: 24, text: '', write(x, cb) { pipe.text += x; if (cb) setImmediate(cb); return true; } });
    await runCockpit({ root: [root], home, out: pipe, inp: pipe, frame: true, color: false, lang, env: {}, session: s.id, now: clock, uptime: UPTIME });
    lines.cockpit = lastLine(pipe.text);
    lines.cockpitFleet = fleetRowOf(pipe.text);
    whole.cockpit = strip(pipe.text);
    // 6. The cockpit's `h` window over the same session: its turns, one row each.
    whole.cockpitFlow = await flowWindowOf(s.id, detail, labelOf(fixture), now);
  } else {
    lines.watch = null;
    lines.cockpit = null;
    lines.cockpitFleet = null;
  }
  setLang('ko');
  return { fixture, id: s.id, row, entry, snapshot, detail, live, lines, statusPieces, whole, account: overview.account, mask: sessionTextOf(row, entry, live, detail) };
}

/** The cockpit's `h` window over a session's detail, as the cockpit draws it, as text: one line a row. */
async function flowWindowOf(id, detail, label, now) {
  let loading = null;
  const win = createFlow({ focus: () => id, port: { detail: async () => detail }, now: () => now, label: () => label, track: (p) => { loading = p; } });
  await loading;
  return win.render({ cols: 400, rows: 200 }).map((row) => (Array.isArray(row) ? textOf(row) : String(row ?? ''))).join('\n');
}

/**
 * The account's band where one tower reads several sessions (surfacesOf's tree holds one fixture): its index over the
 * fixtures' sessions written together, the glance file it writes, and for each session the status line's two rows, whose
 * band speaks for that session (BESIDE_SAID statusline `own`: a stop another session of its account met is its estimate there).
 * @param {object[]} fixtures @param {{now:number, lang?:string, folders?:string[]}} o folders: the name of the config
 *   folder each fixture's session is in; one folder by default
 * @returns {Promise<{account:object, accounts:object[]|undefined, sessions:{fixture:object, row:object, whole:{statusline:string}}[]}>}
 *   account, accounts: the overview's; `accounts` only where the sessions are of several
 */
export async function sharedBandOf(fixtures, { now, lang = 'ko', folders = fixtures.map(() => 'claude') }) {
  setLang(lang);
  const dir = tmpDir('centaur-coherence-band-');
  const home = path.join(dir, 'home');
  const sessions = fixtures.map((f) => sessionOf(f, now));
  // A process is one session's, whichever folder it is of: each folder's have numbers of their own.
  const roots = [...new Set(folders)].map((name, i) => {
    const root = path.join(dir, name);
    writeTree(root, sessions.filter((_, k) => folders[k] === name), { pid: 4100 + 100 * i });
    return root;
  });
  const clock = () => now;
  const state = new State(home, clock);
  fixtures.forEach((f, i) => writeStateOf(f, sessions[i], state, now));
  const desk = new Desk({ state, clock });
  const index = new Index({ roots, state, desk, now: clock, uptime: UPTIME });
  await index.scan();
  const overview = index.overview();
  const { file } = glanceFileOf({ index, desk, state, now });
  writeGlance(home, file, { now });
  index.stop?.();
  const out = fixtures.map((fixture, i) => {
    setLang(lang);
    const rows = statusRows({ text: JSON.stringify(statusInputOf(fixture, sessions[i], now)), home, now, cols: 400, rows: 2, write: false }).rows;
    return { fixture, row: overview.sessions.find((r) => r.id === sessions[i].id), whole: { statusline: rows.map(textOf).join('\n') } };
  });
  setLang('ko');
  return { account: overview.account, accounts: overview.accounts, sessions: out };
}

/** A terminal's output as the lines it shows: its escape sequences and bells gone, split at each line break or return. */
const shownLines = (text) => text.replace(new RegExp(`${ESC}\\][^${BEL}]*${BEL}`, 'g'), '').replace(new RegExp(`${ESC}\\[[0-9;?$]*[A-Za-z]`, 'g'), '')
  .replaceAll(BEL, '').split(/\r|\n/).filter((l) => l.trim());

/**
 * A look after the first one: a cockpit hosting its tower over the fixture's session written up to its first turn nobody
 * typed that follows one the human did (the cockpit's first look tells that turn), then over the session whole, looked at
 * again (refresh) — which tells each later turn nobody typed, a small one folded into a line (src/core/feed.js), the rest
 * in full. Null for a fixture with no such turn.
 * @returns {Promise<{whole:{cockpitLive:string}, after:number, row:object, detail:object}|null>} whole.cockpitLive: what
 *   the second look printed · after: the number of the latest turn the first look saw · row, detail: the tower's after it
 */
export async function liveLookOf(fixture, { now, lang = 'ko' }) {
  const full = sessionOf(fixture, now);
  const turns = buildStory(load(full)).turns;
  const at = turns.findIndex((x, i) => !x.human && turns.slice(0, i).some((y) => y.human));
  if (at < 0) return null;
  // The records before the record that starts that turn (load() numbers them from 0, one a line).
  const first = Object.assign(Object.create(Object.getPrototypeOf(full)), full, { records: full.records.slice(0, turns[at].line) });
  setLang(lang);
  const dir = tmpDir('centaur-coherence-live-');
  const root = path.join(dir, 'claude');
  const home = path.join(dir, 'home');
  writeTree(root, [first]);
  writeStateOf(fixture, full, new State(home, () => now), now);
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, columns: 400, rows: 60, text: '', write(x, cb) { out.text += x; if (typeof cb === 'function') setImmediate(cb); return true; } });
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp, now: () => now, tickMs: 0, lang, env: {}, uptime: UPTIME });
  try {
    await cockpit.settle();
    const before = out.text.length;
    writeTree(root, [full]);
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    const row = cockpit.tower.index.overview().sessions.find((r) => r.id === full.id);
    const detail = await cockpit.tower.index.detail(full.id);
    return { whole: { cockpitLive: shownLines(out.text.slice(before)).join('\n') }, after: turns[at - 1].n, row, detail };
  } finally {
    await cockpit.stop();
    setLang('ko');
  }
}

/**
 * What the session itself wrote that a line may show, from a row, a glance entry, a live view or a detail: its title and
 * intention, its now-line (what it said, its task, its tool's label) and its signals' texts. Its words are its own: a
 * label inside them is not a surface saying a fact, so factsOf() reads a line with them masked out.
 * @param {...object} sources
 * @returns {string[]}
 */
export function sessionTextOf(...sources) {
  const out = [];
  const add = (v) => { if (typeof v === 'string' && v.trim()) out.push(v); };
  for (const x of sources) {
    if (!x || typeof x !== 'object') continue;
    for (const v of [x.title, x.intent, x.phase, x.task, x.tool?.label, x.signal?.text, x.activity?.said, x.activity?.task, x.activity?.tool?.label]) add(v);
    for (const a of Array.isArray(x.attention) ? x.attention : []) add(a?.text);
  }
  return [...new Set(out)];
}

const BLANK = '░';

/**
 * The line with every text of `mask` blanked out, the longest first: where a surface shows it whole, line by line (a
 * text of several lines shows its first), or cut short with "…". What is left is what the surface said in its own words.
 * A session's text that is nothing but a label would blank the surface's own label too; no fixture says one.
 * @param {string} text @param {string[]} mask
 */
export function maskOut(text, mask = []) {
  let out = String(text ?? '');
  const parts = [...new Set(mask.flatMap((m) => String(m ?? '').split(/\r?\n/)).map((m) => m.trim()).filter((m) => m.length >= 2))].sort((a, b) => b.length - a.length);
  for (const m of parts) {
    out = out.replaceAll(m, BLANK.repeat(m.length));
    // Cut short where the line ran out of room: the longest prefix of at least four characters that ends in "…".
    for (let k = m.length - 1; k >= 4; k -= 1) {
      const cut = `${m.slice(0, k)}…`;
      if (out.includes(cut)) { out = out.replaceAll(cut, BLANK.repeat(cut.length)); break; }
    }
  }
  return out;
}

// ── reading the facts back ───────────────────────────────────────────────────────────────────────

export const STATES = ['needs_you', 'working', 'your_turn', 'idle'];
const EVIDENCE = ['verified', 'stale', 'none', 'failing', 'unclear'];
/** Every signal code the core raises (src/core/attention.js, and the needs-you reasons of src/core/status.js). */
export const SIGNAL_CODES = ['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked', 'error_loop', 'blocked_loop', 'context_high', 'review',
  'failing', 'check_failed', 'turn_failed', 'rate_limited', 'unverified', 'unclear', 'interrupted'];

/**
 * Every label a surface may say a fact with. The context's figure and the context signal are one label ("컨텍스트 93%"):
 * they are read as the context, which a line says once. How far the next compaction is carries its estimate's mark inside
 * its words ("다음 압축까지 128k (추정)"): read whole, the longer label, it is the compaction and not an inferred basis.
 * they are read as the context, which a line says once. A tower approval's own words (wd.approval) are the signal
 * `approval` said as the tower's (EQUIVALENT). An idle strip's tag is its reason, and "중단됨" (reason.interrupted) reads
 * as the signal `interrupted` does, a signal no line tells (level 0): it is read as the reason, which is not compared. So
 * is a strip's tag for a session at work in the background, "백그라운드 작업 중" (reason.background), one label: the
 * state's words inside it are not the state said twice.
 */
function vocabulary() {
  return [
    ...STATES.map((s) => ({ key: `state.${s}`, fact: 'state' })),
    { key: 'reason.interrupted', fact: 'reason' }, { key: 'reason.background', fact: 'reason' },
    { key: 'wd.inferred', fact: 'basis' }, { key: 'basis.observed', fact: 'basis' },
    ...EVIDENCE.map((e) => ({ key: `ev.${e}`, fact: 'evidence' })),
    { key: 'ev.editsAfter', fact: 'editsAfter' }, { key: 'ev.editsAfter.min', fact: 'editsAfter' },
    ...SIGNAL_CODES.map((c) => ({ key: `sig.${c}`, fact: c === 'context_high' ? 'context' : 'signal' })),
    { key: 'wd.approval', fact: 'signal' },
    { key: 'cmp.next', fact: 'compaction' }, { key: 'cmp.near', fact: 'compaction' },
    { key: 'wd.agents', fact: 'agents' }, { key: 'w.agents', fact: 'agents' }, { key: 'wd.agentsFailed', fact: 'agentsFailed' },
    { key: 'wd.jobs', fact: 'jobs' }, { key: 'wd.jobsUnknown', fact: 'jobsUnknown' },
  ];
}

/**
 * Labels the interface no longer has, by the key they had, so that a surface saying them again is read as the fact they
 * count and caught for the other words: the watch's old count of subagents.
 */
export const OLD_LABELS = { 'w.agents': { ko: '서브에이전트 {n}개 실행 중', en: '{n} subagent(s) running' } };

/** A label's text as a pattern: its words as they are, each `{n}` a number. */
function patternOf(key) {
  const raw = OLD_LABELS[key]?.[getLang()] ?? t(key);
  if (raw === key) return null;
  const parts = raw.split(/\{(\w+)\}/);
  const src = parts.map((p, i) => (i % 2 ? '(\\d+)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(src, 'g');
}

export const FACTS = ['state', 'basis', 'evidence', 'editsAfter', 'signal', 'context', 'compaction', 'agents', 'agentsFailed', 'jobs', 'jobsUnknown'];

/**
 * The facts a line says, each as { key, n } — read in the current language. Where two labels overlap the longer one is
 * the one said ("검사 실패 중" is not also "실패 중"); a label said twice is kept in `twice`. The session's own words
 * (`mask`, sessionTextOf()) are blanked out first: a label inside them is what the session said, not the surface.
 * @param {string} text what the surface printed for the session (no escape sequences)
 * @param {{basis?:boolean, mask?:string[], glyph?:boolean}} [o] basis: false for a surface that does not mark the basis at
 *   all (words.liveLine) · glyph: the surface says the state by its glyph alone (a fleet badge, "◆1 fx10"), read as the state
 * @returns {Record<string, {key:string, n?:number}|null> & {twice:string[]}}
 */
export function factsOf(text, { basis = true, mask = [], glyph = false } = {}) {
  const found = [];
  const line = maskOut(text, mask);
  vocabulary().forEach(({ key, fact }, order) => {
    const re = patternOf(key);
    if (!re) return;
    for (const m of line.matchAll(re)) found.push({ key, fact, order, at: m.index, end: m.index + m[0].length, n: m[1] === undefined ? undefined : Number(m[1]) });
  });
  // The longest label first, then the earlier in the vocabulary (an evidence word before a signal of the same words).
  found.sort((a, b) => (b.end - b.at) - (a.end - a.at) || a.order - b.order);
  const kept = [];
  for (const f of found) if (!kept.some((k) => f.at < k.end && k.at < f.end)) kept.push(f);
  kept.sort((a, b) => a.at - b.at);
  const out = Object.fromEntries(FACTS.map((f) => [f, null]));
  out.twice = [];
  for (const f of kept) {
    if (out[f.fact]) { if (FACTS.includes(f.fact)) out.twice.push(f.fact); continue; }
    out[f.fact] = f.n === undefined ? { key: f.key } : { key: f.key, n: f.n };
  }
  if (glyph) {
    const at = Object.entries(STATE_GLYPH).find(([, g]) => line.trimStart().startsWith(g));
    if (at) { if (out.state) out.twice.push('state'); else out.state = { key: `state.${at[0]}` }; }
  }
  // A surface that marks only an inference says "observed" by leaving the mark out.
  if (!basis) out.basis = null;
  else if (!out.basis) out.basis = { key: 'observed' };
  else if (out.basis.key === 'basis.observed') out.basis = { key: 'observed' };
  return out;
}

/**
 * The facts the core decided, from an index row (or a glance entry, or a snapshot row: the same shape where it counts),
 * as the labels a line says them with: the state; the basis; the evidence unless nothing changed, and the edits after it
 * where the evidence word counts them; the signal a line tells (words.js toldSignal) unless it is the context's; the
 * context in use; how far the next compaction is, in thousands of tokens or near (words.js compactionWords: the glance
 * file carries none); the subagents and the jobs where a line counts them.
 * @param {object} x a row ({status, attention, evidence, editsAfter, context, agents, jobs}) or a glance entry
 */
export function truthOf(x) {
  const isEntry = typeof x.state === 'string' && !x.status;
  const state = isEntry ? x.state : x.status.state;
  const basis = (isEntry ? x.basis : x.status.basis) === 'observed' ? 'observed' : 'wd.inferred';
  const reason = isEntry ? x.reason : x.status.reason;
  const signal = isEntry ? x.signal : (x.attention ?? [])[0] ?? null;
  const evidence = typeof x.evidence === 'string' ? x.evidence : x.evidence?.state;
  const editsAfter = Number(x.editsAfter ?? 0);
  const told = toldSignal({ state, reason, signal });
  const pct = x.context?.pct;
  const agents = { running: Number(x.agents?.running ?? 0), failed: Number(x.agents?.failed ?? 0) };
  const jobs = { running: Number(x.jobs?.running ?? 0), unknown: Number(x.jobs?.unknown ?? 0) };
  const sigN = told && /\{n\}/.test(t(`sig.${told.code}`)) ? { n: told.n } : {};
  const cmp = x.context?.compaction;
  const known = (v) => typeof v === 'number' && Number.isFinite(v);
  return {
    state: { key: `state.${state}` },
    basis: { key: basis },
    evidence: evidence && evidence !== 'na' ? { key: `ev.${evidence}` } : null,
    editsAfter: (evidence === 'stale' || evidence === 'none') && editsAfter > 0 ? { key: 'ev.editsAfter', n: editsAfter } : null,
    signal: told && told.code !== 'context_high' ? { key: `sig.${told.code}`, ...sigN } : null,
    context: typeof pct === 'number' && pct > 0 ? { key: 'sig.context_high', n: pct } : null,
    compaction: !known(cmp?.ceiling) || !known(cmp?.distance) ? null : cmp.distance < 1000 ? { key: 'cmp.near' } : { key: 'cmp.next', n: Math.round(cmp.distance / 1000) },
    agents: agents.running || agents.failed ? { key: 'wd.agents', n: agents.running } : null,
    agentsFailed: agents.failed ? { key: 'wd.agentsFailed', n: agents.failed } : null,
    jobs: jobs.running || jobs.unknown ? { key: 'wd.jobs', n: jobs.running } : null,
    jobsUnknown: jobs.unknown ? { key: 'wd.jobsUnknown', n: jobs.unknown } : null,
  };
}

/** Labels that say the same fact in a surface's own words, each with why: compared as the label they stand for. */
export const EQUIVALENT = {
  'wd.approval': { as: 'sig.approval', why: 'the status line and glance name a tower approval as the tower\'s ("관제탑 승인 대기") beside Claude Code\'s own permission prompt; it is the signal approval' },
};

const same = (a, b) => !!a && !!b && (EQUIVALENT[a.key]?.as ?? a.key) === (EQUIVALENT[b.key]?.as ?? b.key) && (a.n === undefined || b.n === undefined || a.n === b.n);
const show = (v) => (v ? `${v.key}${v.n !== undefined ? `=${v.n}` : ''}` : 'nothing');

const COUNTS = ['agents', 'agentsFailed', 'jobs', 'jobsUnknown'];
/** The signals of a session that waits on the human, as labels (src/core/attention.js needsYouSignal). */
const NEEDS_YOU_SIGNALS = new Set(['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked'].map((c) => `sig.${c}`));
/** Whether a strip marks this row's evidence: a report without proof behind it, or a failing one (web/js/rack.js). */
const stripMarks = (row) => row?.status?.state === 'your_turn' && ['stale', 'none', 'unclear', 'failing'].includes(row.evidence);

/**
 * The facts a surface leaves out by design, each with why: { surface, fact, when?(truth, fixture, row), own?, why }. Nothing
 * else may be missing, and the unit test fails on an entry no fixture makes, so the list stays the list of what is left
 * out today. `own(truth, fixture, row)`: the fact as a source of the surface's own gives it; where that source and the
 * core's part, the core's fact is left out only for that one — any other figure the surface says is still a defect. Ages are not facts here: each surface measures them from its own instant (a turn's start, the state's
 * since), and none is compared.
 */
export const OMISSIONS = [
  { surface: 'liveLine', fact: 'basis', why: 'words.liveLine says the state without its basis: watch and the cockpit put stateLabel() (with "(추정)") in place of its first piece' },
  { surface: 'liveLine', fact: 'compaction', why: 'words.liveLine ends at the context\'s figure: watch\'s live line and the cockpit\'s row C put compactionWords right after it' },
  ...['statusline', 'glance'].map((surface) => ({ surface, fact: 'compaction', why: 'the glance file and the status line\'s own report carry no compaction: these lines read only them' })),
  ...['editsAfter', ...COUNTS].map((fact) => ({ surface: 'rack', fact, why: 'a strip has room for marks, not counts: the deck counts them, the edits after the check and the running subagents and jobs in its chips, the failed subagents and the unknown jobs in its jobs tab' })),
  { surface: 'rack', fact: 'compaction', why: 'a strip shows the context as its fuel gauge; how far the next compaction is, the deck\'s context chip says' },
  {
    surface: 'rack', fact: 'evidence', when: (truth, fx, row) => !stripMarks(row),
    why: 'a strip marks only a report without proof behind it (stale, none, unclear) or a failing one; a verified report and a working session\'s evidence are the deck\'s',
  },
  // The status line speaks for its own session with the figures Claude Code gives it (withOwnFacts). With no live process
  // for the session the tower does not take a status line's window (intakeApplies) and keeps the transcript's count on the
  // window it assumes, so the two figures part. Which is right there is not measured: the rule stays (D-L1).
  {
    surface: 'statusline', fact: 'context', when: (truth, fx, row) => !!fx?.intake && row?.context?.windowInferred === true,
    own: (truth, fx) => ({ key: 'sig.context_high', n: fx.intake.usedPct }),
    why: 'the status line says Claude Code\'s own figure for the window it reports; with no live process for the session the tower keeps the transcript\'s count on the window it assumes, and which is right is unmeasured',
  },
  // The deck's status line: the state, its basis and what the session needs or does now. The rest is its chips' — the jobs
  // chip counts the running and the failed jobs, and the running subagents in its small print, as the e2e test reads them
  // against the row — and its jobs tab's, which lists every subagent and job with its status.
  ...['editsAfter', 'context', 'compaction', 'agents', 'jobs'].map((fact) => ({ surface: 'deck', fact, why: 'the deck\'s status line says the state, its basis and the now-line; the context, the next compaction and the running counts are the chips\' under it' })),
  ...['agentsFailed', 'jobsUnknown'].map((fact) => ({ surface: 'deck', fact, why: 'the deck\'s chips count what runs and the jobs that failed; a failed subagent and a job nobody can say still runs are rows of its jobs tab, each with its status' })),
  { surface: 'deck', fact: 'evidence', when: (truth, fx, row) => !(row?.status?.state === 'your_turn' && row.evidence === 'failing'), why: 'the deck\'s status line names failing checks; any other evidence is the verification chip\'s' },
  // The cockpit's row B: a badge per session — its glyph (the state), its number, its name, "(추정)" for an inferred
  // state, and one tag: the alarm a line tells of a finished turn, else failing checks, else whether its report is read.
  ...['editsAfter', 'context', 'compaction', ...COUNTS].map((fact) => ({ surface: 'cockpitFleet', fact, why: 'a badge has room for its state, its basis and one tag; the context, the next compaction and the counts are row C\'s beside it' })),
  {
    surface: 'cockpitFleet', fact: 'evidence', when: (truth, fx, row) => !(row?.status?.state === 'your_turn' && row.evidence === 'failing' && !truth.signal),
    why: 'a badge\'s one tag names failing checks of a finished turn when no alarm takes it; any other evidence is row C\'s',
  },
  {
    surface: 'cockpitFleet', fact: 'signal', when: (truth) => NEEDS_YOU_SIGNALS.has(truth.signal?.key) || ['sig.error_loop', 'sig.blocked_loop'].includes(truth.signal?.key),
    why: 'a badge says a session waiting on the human by its ⚑ and how long it has waited, and marks a loop of failures or of refusals with ⚠ and its count; row C beside it names either',
  },
  // The page's tab (D82): its title `(n) Centaur Tower` and its icon's ⚑ badge say one fact of the fleet, how many sessions
  // wait on the human by the core's states, and name no session. test/e2e/tab.test.js reads it over every fixture against
  // the core's count, and the facts of each session as left out here.
  ...FACTS.map((fact) => ({ surface: 'tab', fact, why: 'the tab says one number for the fleet, the sessions that wait on the human, as its title and by the same count its icon\'s ⚑ badge; it names no session, and each session\'s facts are the rack\'s, the deck\'s and the terminals\'' })),
];

/**
 * Surfaces that do not run for a fixture, and why: none today. A reader beside the tower (watch, a read-only cockpit)
 * reads a waiting tower approval from the glance file the tower writes (D30), which surfacesOf() writes as the tower does.
 * @type {{surfaces:string[], when:(fixture:object)=>boolean, why:string}[]}
 */
export const NOT_RUN = [];

/**
 * Compares what surfaces say with what the core decided. A fact said otherwise — another label, another number, said
 * twice — is a defect. A fact not said is a defect unless an omission covers it (OMISSIONS).
 * @param {object} truth truthOf()'s facts
 * @param {Record<string, object|null>} said surface → factsOf()'s facts (null: the surface does not run for this fixture)
 * @param {{fixture?:object, row?:object, omissions?:object[]}} [o] row: the index row the truth is of
 * @returns {{defects:string[], omitted:{surface:string, fact:string, why:string, omission:object}[]}}
 */
export function compare(truth, said, { fixture = null, row = null, omissions = OMISSIONS } = {}) {
  const defects = [];
  const omitted = [];
  for (const [surface, facts] of Object.entries(said)) {
    if (!facts) continue;
    for (const fact of facts.twice ?? []) defects.push(`${surface} says ${fact} twice`);
    for (const fact of FACTS) {
      const want = truth[fact];
      const got = facts[fact];
      if (got) {
        if (want && same(got, want)) continue;
        // A fact a surface says from a source of its own, where that source and the core's part (an omission marked own).
        const own = want && omissions.find((o) => o.own && o.surface === surface && o.fact === fact && (!o.when || o.when(truth, fixture, row)));
        if (own && same(got, own.own(truth, fixture, row))) omitted.push({ surface, fact, why: own.why, omission: own });
        else defects.push(`${surface} says ${fact} as ${show(got)} where the core says ${show(want)}`);
        continue;
      }
      if (!want) continue;
      // A surface that does not mark the basis says nothing of it: only an omission explains that. One marked own excuses
      // the figure the surface says from its own source, never a surface that says none.
      const why = omissions.find((o) => !o.own && o.surface === surface && o.fact === fact && (!o.when || o.when(truth, fixture, row)));
      if (why) omitted.push({ surface, fact, why: why.why, omission: why });
      else defects.push(`${surface} does not say ${fact} (${show(want)})`);
    }
  }
  return { defects, omitted };
}

// ── the marks that name a checkout ──────────────────────────────────────────────────────────────────

/** A character a worktree's, a branch's or a pull request's name is made of: a name ends where these end. */
const NAME_CHAR = /[\w./-]/;
/**
 * Whether `text` says `name` whole: somewhere it stands with no name's character right before it, and none right after
 * it either — a "." or "/" after it counts only with a name's character behind it: a letter or digit in any script, "_"
 * or "-", or a dot with a letter or digit after it (fix.js, fix/y, fix/워크트리, fix/.hidden go on; "fix." at the end of a
 * sentence, "fix/" at the end of a path and "fix..." do not).
 */
const saysName = (text, name) => {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (NAME_CHAR.test(text[at - 1] ?? '')) continue;
    if (!/^[\w-]|^[./][\p{L}\p{N}_-]|^[./]\.[\p{L}\p{N}]/u.test(text.slice(at + name.length, at + name.length + 3))) return true;
  }
  return false;
};

/**
 * What is wrong with the marks a surface names the session's checkout with, for its row: ⑂ comes before the name of the
 * worktree the session is in (its row's label, "fx36 ⑂ledger", or the worktree its status line reports, metaWords) and
 * nothing else; ⎇ before its branch (the cockpit's sessions window, the deck's head: words.js branchWords). The session's
 * own words (`mask`, sessionTextOf) are blanked out first.
 * @param {Record<string, string>} texts surface → what it shows of the session
 * @param {object} row the session's index row
 * @param {string[]} [mask]
 * @returns {{defects:string[], read:Set<string>}} read: '<surface> ⑂' and '<surface> ⎇' for each mark a surface showed
 */
export function checkoutMarks(texts, row, mask = []) {
  const defects = [];
  const read = new Set();
  const trees = [row?.meta?.worktree?.name, /⑂(\S+)/.exec(String(row?.label ?? ''))?.[1]].filter(Boolean);
  const branches = [row?.branch, row?.meta?.worktree?.branch].filter(Boolean);
  // A name right after the mark, ending where a name's characters end (a page's text runs into the next element's).
  const names = (after, known) => known.some((k) => after.startsWith(k) && !NAME_CHAR.test(after[k.length] ?? ''));
  for (const [surface, text] of Object.entries(texts)) {
    if (typeof text !== 'string') continue;
    const shown = maskOut(text, mask);
    for (const [mark, known, what] of [['⑂', trees, 'a worktree'], ['⎇', branches, 'a branch']]) {
      for (let at = shown.indexOf(mark); at >= 0; at = shown.indexOf(mark, at + 1)) {
        read.add(`${surface} ${mark}`);
        const after = shown.slice(at + mark.length).replace(/^ /, '');
        if (!names(after, known)) defects.push(`${surface} names «${after.split(/\s/)[0].slice(0, 40)}» with ${mark}, which names ${what}, where the session's is ${known.join(', ') || 'none'}`);
      }
    }
  }
  return { defects, read };
}

// ── the facts beside the state (wave B) ───────────────────────────────────────────────────────────

/**
 * The facts beside the state (wave B, D46). Each is one function's words in web/js/words.js, and every surface that shows
 * it shows those words whole: what happened since the human last looked (sinceWords, under since.h), the account's band
 * (accountWords), the session's facts — its pull request, worktree, effort, Claude Code (metaWords) —, how far the next
 * compaction is (compactionWords), a hooks' error log that grew since the tower started (hookErrorsWords), and the glyph
 * and the words of what woke a turn nobody typed (wakeGlyph, wakeLabel: a background task's by how it ended). A surface
 * says each on a line or an element of its own, or right after
 * the context's figure, and it is read from there: never as labels among the state's (since's words reuse the evidence's,
 * and its '실패 {n}' is a failed subagent's).
 */
export const BESIDE = ['since', 'account', 'meta', 'compaction', 'hookErrors', 'wake'];

/**
 * Where each surface says the facts beside the state, and how it frames words.js's words there. A fact said on a line or an
 * element of its own is those words and nothing else there (compareBeside), but where the frame says otherwise. `under`:
 * the words follow that label's (since.h) and a separator, which are not the fact's · `among`: the words share their line
 * with other facts (the live line, the status line's one row), so they are found in it, once, and nothing more of the
 * fact is said beside them (its own values: the worktree's name and branch, the pull request's number) · `head`: the band
 * starts its line (acct.unknown.head, with a capital in English) · `own`: the band speaks for the surface's own session, so
 * a stop another session met is its estimate · `first`: the first group only, the rest in the detail its chip opens · `named`: the
 * worktree is left out where the session's name already says it · `reported`: only what Claude Code's status line reports
 * of the session's facts, its pull request and its worktree (the status line of a session no glance knows yet) ·
 * `latest`: of the turns nobody typed, the latest only, which a first look tells · `after`: of the turns nobody typed,
 * those after the latest one a first look saw, which a later look tells, folded into a line or in full (liveLookOf) ·
 * `fleet`: what happened across the fleet (the overview's fleetSince, every session's since summed), not one session's. The
 * terminals' are test/unit/coherence.test.js's — the cockpit's `cockpitRecap` (what it says on turning to a session), its
 * `cockpitLive` (a look after the first) and its hooks' line after the log grew in a cockpit that hosts its tower —, the
 * page's test/e2e/coherence.test.js's: its head (`head`), a rack strip, a deck (its head, its context chip, its flow list),
 * the turn pane beside the flow list (`pane`: the words it heads each turn the list lists with, each turn picked in turn),
 * the briefing (its subtitle's place says the fleet's since when anything happened, D80).
 */
export const BESIDE_SAID = {
  watch: { since: { under: 'since.h' }, meta: {}, compaction: { among: true }, wake: { latest: true } },
  cockpit: { account: { head: true }, meta: {}, compaction: { among: true }, hookErrors: {}, wake: { latest: true } },
  cockpitRecap: { since: { under: 'since.h' } },
  cockpitLive: { wake: { after: true } },
  cockpitFlow: { wake: {} },
  glance: { account: { head: true } },
  statusline: { account: { own: true } },
  statuslineAlone: { meta: { reported: true, among: true } },
  head: { account: { head: true } },
  strip: { since: { under: 'since.h' } },
  deck: { since: { under: 'since.h' }, meta: { named: true }, compaction: { first: true }, wake: {} },
  pane: { wake: {} },
  briefing: { hookErrors: {}, since: { under: 'since.h', fleet: true } },
};

/** Pieces as the text they show; null for none. */
const plain = (pieces) => (Array.isArray(pieces) && pieces.length ? pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : null);
/** The pieces of words.js's first group: up to its first separator. */
const firstGroup = (pieces) => { const at = pieces.findIndex((p) => Array.isArray(p) && p[1] === ' · '); return at < 0 ? pieces : pieces.slice(0, at); };
/**
 * The words a turn nobody typed is listed with — words.js wakeLabel's: what woke it (turn.wake.*), a background task's by
 * how it ended — each with the key it is compared by ('task_done.failed') and the kind whose glyph leads it. Longest first.
 * @returns {[string, string, string][]} [words, key, kind]
 */
function wakeWords() {
  const kinds = Object.keys(WAKE_GLYPH);
  return [
    ...kinds.map((k) => [t(`turn.wake.${k}`), k, k]),
    [t('turn.wake.task_done.failed'), 'task_done.failed', 'task_done'], [t('turn.wake.task_done.update'), 'task_done.update', 'task_done'],
    [t('turn.wake.peer.handback'), 'peer.handback', 'peer'],
  ].sort((a, b) => b[0].length - a[0].length);
}
/** The key of what woke a turn (or an index row, or a beat), as words.js words it: other's for a turn it has no words for. */
export const wakeKeyOf = (turn) => {
  const words = wakeLabel(turn);
  return (words !== null && wakeWords().find(([w]) => w === words)?.[1]) || 'other';
};

/**
 * What the core says of the turns nobody typed that a surface lists, as the keys of their words (wakeKeyOf) in turn order:
 * every turn the turn index does not fold into a run of automatic turns (foldAuto: a fold is a row of its own, which no
 * one kind's glyph leads); with `latest` the session's latest turn when nobody typed it; with `after` (a turn's number)
 * those after it, which a look after a first one that ended there tells, each in full or folded into a line.
 */
function wakeKindsOf(detail, { latest = false, after = null } = {}) {
  const turns = Array.isArray(detail?.story?.turns) ? detail.story.turns : [];
  if (latest) { const last = turns.at(-1); return last && !last.human ? [wakeKeyOf(last)] : []; }
  if (typeof after === 'number') return turns.filter((x) => x.n > after && !x.human).map(wakeKeyOf);
  const rows = foldAuto(turnIndex(detail?.story, { commands: detail?.commands ?? [], seenAt: detail?.seenAt ?? null }));
  return rows.filter((r) => !r.human && !r.auto).map(wakeKeyOf);
}

/**
 * The words words.js gives the facts beside the state from the core's data, framed as `surface` says them (BESIDE_SAID):
 * for each fact the surface shows, its text, or null where words.js says nothing; for `wake`, the kinds of the turns
 * nobody typed that it lists.
 * @param {{row:object, detail?:object|null, account?:object|null, fleet?:object|null, hookErrorsGrew?:boolean, after?:number|null, now:number}} core
 *   row: the session's index row · account: the overview's band · fleet: the overview's fleetSince (for a frame `fleet`) ·
 *   hookErrorsGrew: whether the overview's rows say the log grew · after: the latest turn a first look saw (for a frame `after`)
 * @param {string} surface
 */
export function besideWant({ row, detail = null, account = null, fleet = null, hookErrorsGrew = row?.hookErrorsGrew === true, after = null, now }, surface) {
  const out = {};
  for (const [fact, frame] of Object.entries(BESIDE_SAID[surface] ?? {})) {
    if (fact === 'since') out.since = plain(sinceWords((frame.fleet ? fleet : row.since) ?? null));
    else if (fact === 'account') out.account = plain(accountWords(account, now, { sessionId: frame.own ? row.id : null, head: !!frame.head }));
    else if (fact === 'meta') {
      const tree = row.meta?.worktree ?? null;
      const named = !!frame.named && !!tree?.name && String(row.label ?? '').includes(`⑂${tree.name}`);
      const meta = row.meta && frame.reported ? { pr: row.meta.pr, worktree: tree } : row.meta;
      out.meta = plain(metaWords(meta ? { ...meta, worktree: named ? null : tree } : null));
    } else if (fact === 'compaction') {
      const words = compactionWords(row.context?.compaction ?? null);
      out.compaction = plain(words && frame.first ? firstGroup(words) : words);
    } else if (fact === 'hookErrors') out.hookErrors = plain(hookErrorsWords(hookErrorsGrew === true));
    else if (fact === 'wake') out.wake = wakeKindsOf(detail, { latest: !!frame.latest, after: frame.after ? after : null });
  }
  return out;
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether a text holds the words of one of these keys, whatever their placeholders hold. */
const holds = (text, keys) => keys.some((key) => new RegExp(t(key).split(/\{\w+\}/).map(escaped).join('.*?')).test(text));

/**
 * The turns nobody typed a surface lists, read line by line: the key of the words it says (wakeWords), the kind they
 * name, and the glyph right before them (a stream's turn line puts it after its bar, "▍◎"; a turn folded into one line,
 * before the words and the report: `folded`, led by no bar). With `glyph: false`, each line is a surface's words alone,
 * with no glyph before them (the page's turn pane heads a turn so): read only where a line is those words, whole — the
 * glyph is then null.
 * @param {string[]} lines @param {{glyph?:boolean}} [o]
 * @returns {{glyph:string|null, kind:string, key:string, folded:boolean}[]}
 */
export function wakesIn(lines, { glyph = true } = {}) {
  const words = wakeWords();
  const out = [];
  for (const line of lines) {
    for (const [w, key, kind] of words) {
      if (!glyph) {
        if (flat(line) === w) { out.push({ glyph: null, kind, key, folded: false }); break; }
        continue;
      }
      const m = new RegExp(`(\\S+) ${escaped(w)}`).exec(line);
      if (m) { out.push({ glyph: m[1].replace(/^▍/, ''), kind, key, folded: !m[1].startsWith('▍') }); break; }
    }
  }
  return out;
}

/** A stream's lines under its first session's head (━━): the session's facts, which metaWords' words say there. */
function metaUnder(lines) {
  const at = lines.findIndex((l) => l.trimStart().startsWith('━━'));
  if (at < 0) return '';
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith('   ') || /^\s*\d{1,2}:\d{2}/.test(l) || l.startsWith(`   ${t('deck.north')}`)) break;
    out.push(l.trim());
  }
  return out.join(' ');
}

/**
 * What a stream's head (━━, watch and the cockpit) says again of what the line under it says in metaWords' words: the
 * worktree's name, its branch, said bare or with its mark (⑂ledger, ⎇feat/close-books). Where the session is is said
 * once, in the words every surface says it with; the head keeps what the line under it does not say.
 * @param {Record<string, string>} whole surfacesOf `whole` @param {object} row the session's index row
 * @returns {{defects:string[], read:Set<string>}} read: '<surface> under' for each stream whose line under the head said them
 */
export function headRepeats(whole, row) {
  const defects = [];
  const read = new Set();
  const tree = row?.meta?.worktree ?? null;
  for (const surface of ['watch', 'cockpit']) {
    if (typeof whole[surface] !== 'string') continue;
    const lines = whole[surface].split(/\r?\n/).filter((l) => l.trim());
    const head = lines.find((l) => l.trimStart().startsWith('━━')) ?? '';
    const under = metaUnder(lines);
    // The head with its marks off: "⑂ledger" and "⎇feat/close-books" say the worktree and the branch too, and so does a
    // name against punctuation ("(⑂ledger)", "ledger,").
    const bare = head.replace(/[⑂⎇]/gu, ' ');
    for (const word of [tree?.name, tree?.branch]) {
      if (!word || !under.split(/\s+/).some((w) => w === word || w === `⑂${word}`)) continue;
      read.add(`${surface} under`);
      if (saysName(bare, word)) defects.push(`${surface} says «${word}» in its head and again under it («${head.trim()}» / «${under}»)`);
    }
  }
  return { defects, read };
}

/**
 * What each terminal says of the facts beside the state (BESIDE_SAID), read from what it printed whole (surfacesOf
 * `whole`): for each fact the text where the surface says it ('' where it says none) — the lines under since.h, the lines
 * under a session's head, the band before the stream (the cockpit), after the header (glance) or after the fleet (the
 * status line's second row), the live line when it holds the compaction's words — and for `wake`, the turns nobody typed
 * it lists.
 * @param {Record<string, string>} whole @returns {Record<string, Record<string, string|object[]>>}
 */
export function besideSaid(whole) {
  const out = {};
  const sinceH = t('since.h');
  const cmpKeys = ['cmp.next', 'cmp.near', 'cmp.every'];
  if (typeof whole.watch === 'string') {
    const lines = whole.watch.split(/\r?\n/).filter((l) => l.trim());
    const last = lines.at(-1) ?? '';
    out.watch = {
      since: lines.filter((l) => l.startsWith(sinceH)).join('\n'),
      meta: metaUnder(lines),
      compaction: holds(last, cmpKeys) ? last : '',
      wake: wakesIn(lines.slice(0, -1)),
    };
  }
  if (typeof whole.cockpit === 'string') {
    const all = whole.cockpit.split(/\r?\n/).filter((l) => l.trim());
    // The footer's two rows (B, the fleet; C, the focused session's live line) end the frame; the stream is above them.
    const stream = all.slice(0, -2);
    const rowC = all.at(-1) ?? '';
    const headEnd = stream.findIndex((l) => l.startsWith(sinceH) || l.startsWith('━━') || l.startsWith(t('hook.grew')));
    out.cockpit = {
      account: (headEnd < 0 ? stream : stream.slice(0, headEnd)).join('\n'),
      meta: metaUnder(stream),
      compaction: holds(rowC, cmpKeys) ? rowC : '',
      hookErrors: stream.filter((l) => l.startsWith(t('hook.grew'))).join('\n'),
      wake: wakesIn(stream),
    };
  }
  if (typeof whole.cockpitFlow === 'string') out.cockpitFlow = { wake: wakesIn(whole.cockpitFlow.split('\n')) };
  if (typeof whole.cockpitLive === 'string') out.cockpitLive = { wake: wakesIn(whole.cockpitLive.split('\n')) };
  if (typeof whole.glance === 'string') {
    // The header, then the band (wrapped whole where narrow), then a line a session, each led by its state's glyph.
    const lines = whole.glance.split(/\r?\n/).filter((l) => l.trim());
    const glyphs = Object.values(STATE_GLYPH);
    const end = lines.findIndex((l, i) => i > 0 && glyphs.some((g) => l.startsWith(g)));
    out.glance = { account: lines.slice(1, end < 0 ? lines.length : end).join('\n') };
  }
  if (typeof whole.statusline === 'string') out.statusline = { account: (whole.statusline.split('\n')[1] ?? '').split(' │ ').at(-1) };
  // The status line of a session no glance knows: its one row, Claude Code's facts in it among its own words.
  if (typeof whole.statuslineAlone === 'string') out.statuslineAlone = { meta: whole.statuslineAlone };
  return out;
}

/** What happened since the human last looked that a strip counts (web/js/rack.js sinceCount): the files and checks are not. */
const sinceCounted = (since) => {
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const sum = (o) => (o && typeof o === 'object' ? Object.values(o).reduce((a, v) => a + n(v), 0) : 0);
  return since && typeof since === 'object'
    ? sum(since.turns?.auto) + sum(since.runsEnded) + n(since.outbound?.push) + n(since.outbound?.pr) + n(since.compactions) + n(since.rateLimited) : 0;
};

/**
 * The facts beside the state a surface leaves out by design, each with why: { surface, fact, when?(row), why }. As with
 * OMISSIONS, an entry no fixture makes fails the test that reads that surface.
 */
export const BESIDE_OMISSIONS = [
  {
    surface: 'strip', fact: 'since', when: (row) => sinceCounted(row?.since) === 0,
    why: 'a strip counts what happened since the human last looked — turns that woke, runs that ended, pushes, pull requests, compactions, stops — and its title says the count in sinceWords\' words; files changed or checks alone are the deck head\'s',
  },
];

const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
/** A text with the label it starts with (a frame's `under`) and the separator after it taken off. */
const underOf = (text, key) => (key && text.startsWith(t(key)) ? text.slice(t(key).length).replace(/^\s*[·:]?\s*/, '') : text);
/**
 * What only one fact says, which a line that holds it among other facts must not say again beside its words: of the
 * session's facts, the worktree's name and branch and the pull request's number. Each is found as a whole name
 * (saysName): "fix" inside "checkout-fix", or "#12" inside "#1234", is another name's.
 */
const valuesOf = (fact, row) => (fact !== 'meta' ? []
  : [row?.meta?.worktree?.name, row?.meta?.worktree?.branch, Number.isSafeInteger(row?.meta?.pr?.number) ? `#${row.meta.pr.number}` : null].filter((v) => typeof v === 'string' && v));

/**
 * Compares what surfaces say beside the state (besideSaid, or the page's elements) with words.js's words for the core's
 * data (besideWant). A surface says a fact by showing those words where it says it, once and alone (after the label a
 * frame puts them `under`); a frame `among` finds them once in a line of other facts, and nothing more of the fact beside
 * them. Other words there, the words twice, or words where the core has none are defects, and words not shown are a defect
 * unless an omission covers them (BESIDE_OMISSIONS). The turns nobody typed are compared as the words a surface lists them
 * with (wakeLabel's, by their key: 'task_done.failed') and the glyph before each.
 * @param {Record<string, Record<string, any>>} want surface → besideWant()
 * @param {Record<string, Record<string, any>>} said surface → what it says, fact by fact
 * @param {{row?:object, omissions?:object[], frames?:Record<string, Record<string, object>>}} [o] frames: how each surface
 *   frames each fact (BESIDE_SAID)
 * @returns {{defects:string[], omitted:{surface:string, fact:string, why:string, omission:object}[]}}
 */
export function compareBeside(want, said, { row = null, omissions = BESIDE_OMISSIONS, frames = BESIDE_SAID } = {}) {
  const defects = [];
  const omitted = [];
  for (const [surface, facts] of Object.entries(said)) {
    if (!facts) continue;
    for (const [fact, got] of Object.entries(facts)) {
      const w = want[surface]?.[fact];
      if (fact === 'wake') {
        const keys = (got ?? []).map((x) => x.key);
        if (JSON.stringify(keys) !== JSON.stringify(w ?? [])) defects.push(`${surface} lists the turns nobody typed as [${keys.join(', ')}] where the core has [${(w ?? []).join(', ')}]`);
        for (const x of got ?? []) if (x.glyph !== null && x.glyph !== wakeGlyph(x.kind)) defects.push(`${surface} leads a turn ${x.kind} woke with ${x.glyph} where words.js draws ${wakeGlyph(x.kind)}`);
        continue;
      }
      const frame = frames[surface]?.[fact] ?? {};
      const text = flat(got);
      const words = w ? flat(w) : '';
      if (!words) {
        if (text) defects.push(`${surface} says ${fact} («${text}») where the core says nothing`);
        continue;
      }
      const body = frame.among ? text : underOf(text, frame.under);
      const n = body.split(words).length - 1;
      if (n === 1 && frame.among) {
        const rest = body.replace(words, ' ');
        const again = valuesOf(fact, row).find((v) => saysName(rest, v));
        if (again) defects.push(`${surface} says ${fact}'s «${again}» again beside its words («${text}»)`);
        continue;
      }
      if (n === 1 && body === words) continue;
      if (n > 1) defects.push(`${surface} says ${fact} twice («${text}»)`);
      else if (text) defects.push(`${surface} says ${fact} as «${text}» where words.js says «${words}»`);
      else {
        const why = omissions.find((o) => o.surface === surface && o.fact === fact && (!o.when || o.when(row)));
        if (why) omitted.push({ surface, fact, why: why.why, omission: why });
        else defects.push(`${surface} does not say ${fact} («${words}»)`);
      }
    }
  }
  return { defects, omitted };
}
