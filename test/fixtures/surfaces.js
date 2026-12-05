// The coherence fixtures (D46): one Claude Code tree per fixture, every surface that tells where a session stands run over
// it, and the facts each one says read back out of what it prints. A fact is said with a label — an i18n key and, where
// the label counts something, its number — so the comparison is of labels, never of whole lines: a line may leave a fact
// out (a designed omission, listed with its reason in test/unit/coherence.test.js) but never say it with other words or
// another number than the core decided.
//
// The facts: the state, its basis (observed or inferred), the evidence and the edits after the check it rests on, the
// signal a line tells, the context in use, the subagents running and failed, the background jobs running and unknown.
// Ages, the intention, the tool and the cost are left to each surface (they are measured from different instants or
// worded for a different reader by design) and are not compared.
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
import { liveLine, toldSignal, STATE_GLYPH } from '../../web/js/words.js';
import { t, setLang } from '../../web/js/i18n.js';
import { tmpDir } from '../helpers.js';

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
 * exact window). `approval`: a request waiting in the tower's desk — a reader sees it in the glance file the tower writes (D30).
 * `seen`: the human has read the session's report.
 * @type {{name:string, make:(s:FakeSession, now:number)=>FakeSession, intake?:{window:number, usedPct:number}, approval?:object, context?:number, seen?:boolean}[]}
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
  // The same failure three times running at 93 % of an exact window: the loop is the signal, with its count, and the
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
    .pending('Read', { file_path: `${s.cwd}/같은 실패 4회 Same failure ×4.md` }).live('busy', alive(now)) },
  { name: 'words-asked', make: (s, now) => s.prompt('봐줘').pending('AskUserQuestion', { questions: [{ question: `실패 중인 검사를 고칠까요? 에이전트 3 · 작업 2 · ${LABEL_WORDS.narration}` }] }).live('waiting', alive(now, { waitingFor: 'question' })) },
];

/**
 * The name a fixture's session goes by on every surface ("fx07"): its project folder's. Never a word a label could
 * contain, so reading the facts back cannot take the name for one.
 */
export const labelOf = (fixture) => `fx${String(FIXTURES.indexOf(fixture) + 1).padStart(2, '0')}`;

/** A fixture's session, its records ending at `now`, ten minutes after it started (unless the fixture moves them). */
export function sessionOf(fixture, now) {
  const at = FIXTURES.indexOf(fixture) + 1;
  const s = new FakeSession({ id: idOf(at), cwd: `${P}/${labelOf(fixture)}`, start: now - 10 * MIN, ...(fixture.context ? { context: fixture.context } : {}) });
  return fixture.make(s, now);
}

/** What Claude Code's status line gives the command for this fixture: its intake's numbers, or no context and cost at all. */
export function statusInputOf(fixture, s) {
  return fixture.intake
    ? statusLineInput(s, { window: fixture.intake.window, usedPct: fixture.intake.usedPct, usd: 0.5 })
    : statusLineInput(s, { context_window: undefined, cost: undefined });
}

/**
 * Writes into the state directory what the tower keeps of a fixture besides its transcript: the intake its status line
 * reported two seconds before `now`, and, for `seen`, the human having read its report.
 */
export function writeStateOf(fixture, s, state, now) {
  if (fixture.seen) state.markSeen(s.id, now);
  if (!fixture.intake) return;
  const at = now - 2000;
  const info = intakeOf(JSON.stringify(statusInputOf(fixture, s)), { at });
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
 * @returns {Promise<{fixture:object, id:string, row:object, entry:object, snapshot:object, detail:object, lines:Record<string,string|null>, statusPieces:any[]}>}
 *   lines: what each surface printed for this session; null for a surface that does not run for this fixture.
 *   statusPieces: the status line's first row as styled pieces, for the colour its warnings take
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
  const row = index.overview().sessions.find((r) => r.id === s.id);
  const { file } = glanceFileOf({ index, desk, state, now });
  writeGlance(home, file, { now });
  const entry = file.sessions.find((e) => e.id === s.id);
  const snap = await buildSnapshot(index);
  const snapshot = snap.overview.sessions.find((r) => r.id === s.id);
  const detail = await index.detail(s.id);
  index.stop?.();
  const live = liveOf(viewOf(detail));

  const lines = {};
  // 1. words.liveLine over the core's live view of the session (what watch and the cockpit put after the state).
  lines.liveLine = textOf(liveLine(live, now));
  // 2. The status line, given what Claude Code would give it (the same numbers as the intake the tower read).
  setLang(lang);
  const statusPieces = statusRows({ text: JSON.stringify(statusInputOf(fixture, s)), home, now, cols: 400, write: false }).rows[0];
  lines.statusline = textOf(statusPieces);
  // 3. `centaur glance --plain`: the line that names this session.
  let g = '';
  await runGlance({ home, root: [root], plain: true, all: true, lang }, { out: { write: (x) => { g += x; }, columns: 400 }, env: {}, now: clock, uptime: UPTIME });
  lines.glance = strip(g).split(/\r?\n/).find((l) => l.includes(` ${labelOf(fixture)} `)) ?? null;
  // Readers build their own index with a read-only desk: a waiting request lives only in the tower's, and they read it
  // from the glance file written above (D30).
  if (!NOT_RUN.some((n) => n.when(fixture))) {
    // 4. `centaur watch --once`: its last line is the session's live line.
    let w = '';
    const out = { isTTY: false, write: (x, cb) => { w += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, session: s.id, once: true, lang, color: false, now: clock, uptime: UPTIME, out });
    lines.watch = lastLine(w);
    // 5. `centaur cockpit --frame`: the footer's last row (C) is the focused session's live line, and the row above it
    // (B) the fleet, this session's badge alone in it.
    const pipe = new EventEmitter();
    Object.assign(pipe, { isTTY: false, columns: 400, rows: 24, text: '', write(x, cb) { pipe.text += x; if (cb) setImmediate(cb); return true; } });
    await runCockpit({ root: [root], home, out: pipe, inp: pipe, frame: true, color: false, lang, env: {}, session: s.id, now: clock, uptime: UPTIME });
    lines.cockpit = lastLine(pipe.text);
    lines.cockpitFleet = fleetRowOf(pipe.text);
  } else {
    lines.watch = null;
    lines.cockpit = null;
    lines.cockpitFleet = null;
  }
  setLang('ko');
  return { fixture, id: s.id, row, entry, snapshot, detail, live, lines, statusPieces, mask: sessionTextOf(row, entry, live, detail) };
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
export const SIGNAL_CODES = ['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked', 'error_loop', 'context_high', 'review',
  'failing', 'check_failed', 'turn_failed', 'rate_limited', 'unverified', 'unclear', 'interrupted', 'drift'];

/**
 * Every label a surface may say a fact with. The context's figure and the context signal are one label ("컨텍스트 93%"):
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
    { key: 'wd.agents', fact: 'agents' }, { key: 'w.agents', fact: 'agents' }, { key: 'wd.agentsFailed', fact: 'agentsFailed' },
    { key: 'wd.jobs', fact: 'jobs' }, { key: 'wd.jobsUnknown', fact: 'jobsUnknown' },
  ];
}

/** A label's text as a pattern: its words as they are, each `{n}` a number. */
function patternOf(key) {
  const raw = t(key);
  if (raw === key) return null;
  const parts = raw.split(/\{(\w+)\}/);
  const src = parts.map((p, i) => (i % 2 ? '(\\d+)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(src, 'g');
}

export const FACTS = ['state', 'basis', 'evidence', 'editsAfter', 'signal', 'context', 'agents', 'agentsFailed', 'jobs', 'jobsUnknown'];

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
 * context in use; the subagents and the jobs where a line counts them.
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
  return {
    state: { key: `state.${state}` },
    basis: { key: basis },
    evidence: evidence && evidence !== 'na' ? { key: `ev.${evidence}` } : null,
    editsAfter: (evidence === 'stale' || evidence === 'none') && editsAfter > 0 ? { key: 'ev.editsAfter', n: editsAfter } : null,
    signal: told && told.code !== 'context_high' ? { key: `sig.${told.code}`, ...sigN } : null,
    context: typeof pct === 'number' && pct > 0 ? { key: 'sig.context_high', n: pct } : null,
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
  ...['editsAfter', ...COUNTS].map((fact) => ({ surface: 'rack', fact, why: 'a strip has room for marks, not counts: the deck counts them, the edits after the check and the running subagents and jobs in its chips, the failed subagents and the unknown jobs in its jobs tab' })),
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
  ...['editsAfter', 'context', 'agents', 'jobs'].map((fact) => ({ surface: 'deck', fact, why: 'the deck\'s status line says the state, its basis and the now-line; the context and the running counts are the chips\' under it' })),
  ...['agentsFailed', 'jobsUnknown'].map((fact) => ({ surface: 'deck', fact, why: 'the deck\'s chips count what runs and the jobs that failed; a failed subagent and a job nobody can say still runs are rows of its jobs tab, each with its status' })),
  { surface: 'deck', fact: 'evidence', when: (truth, fx, row) => !(row?.status?.state === 'your_turn' && row.evidence === 'failing'), why: 'the deck\'s status line names failing checks; any other evidence is the verification chip\'s' },
  // The cockpit's row B: a badge per session — its glyph (the state), its number, its name, "(추정)" for an inferred
  // state, and one tag: the alarm a line tells of a finished turn, else failing checks, else whether its report is read.
  ...['editsAfter', 'context', ...COUNTS].map((fact) => ({ surface: 'cockpitFleet', fact, why: 'a badge has room for its state, its basis and one tag; the context and the counts are row C\'s beside it' })),
  {
    surface: 'cockpitFleet', fact: 'evidence', when: (truth, fx, row) => !(row?.status?.state === 'your_turn' && row.evidence === 'failing' && !truth.signal),
    why: 'a badge\'s one tag names failing checks of a finished turn when no alarm takes it; any other evidence is row C\'s',
  },
  {
    surface: 'cockpitFleet', fact: 'signal', when: (truth) => NEEDS_YOU_SIGNALS.has(truth.signal?.key) || truth.signal?.key === 'sig.error_loop',
    why: 'a badge says a session waiting on the human by its ⚑ and how long it has waited, and marks a loop with ⚠ and its count; row C beside it names either',
  },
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
