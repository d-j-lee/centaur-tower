import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safe, cells, fit, paint } from '../../src/cli/term.js';
import { linesOf } from '../../src/cli/lines.js';
import { runWatch } from '../../src/cli/watch.js';
import { liveLine } from '../../web/js/words.js';
import { setLang, t } from '../../web/js/i18n.js';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { Index } from '../../src/store/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'centaur.js');
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const RLO = String.fromCharCode(0x202e);
const draw = (beat) => linesOf(beat).map((pieces) => paint(pieces)).join('\n');

/** A terminal that records what is written to it; `columns` as a terminal of that width says. */
function fakeTTY(columns, { lag = 0 } = {}) {
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, columns, text: '', flushed: 0 });
  out.write = (s, cb) => {
    out.text += s;
    if (typeof cb === 'function') setTimeout(() => { out.flushed += 1; cb(); }, lag);
    return true;
  };
  return out;
}
/** What a person sees: every row the terminal shows, without its colour codes. */
const rows = (text) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u0007/g, '').split(/\r|\n/).filter((r) => r !== '');

test('no control character from a transcript reaches the terminal as itself', () => {
  // A prompt that would write to the clipboard (OSC 52) and recolour the screen if printed as it is.
  const prompt = `run this${ESC}]52;c;cm0gLXJmIH4=${BEL} then ${ESC}[2J${RLO}fdp.exe`;
  const out = draw({ kind: 'turn', ts: 0, human: true, prompt });
  assert.ok(!out.includes(ESC) && !out.includes(BEL) && !out.includes(RLO), JSON.stringify(out));
  assert.match(out, /⟨U\+001B⟩\]52;c;cm0gLXJmIH4=⟨U\+0007⟩ then ⟨U\+001B⟩\[2J⟨U\+202E⟩fdp\.exe/);
  assert.equal(safe('a\tb\r\nc'), 'a b⟨U+000D⟩⟨U+000A⟩c');
});

test('a turn the human opened with an image alone says its prompt had no text, not that it is work continued from an earlier conversation', () => {
  for (const prompt of ['', null]) assert.match(draw({ kind: 'turn', ts: 0, turn: 3, human: true, prompt }), /▍나 {2}\(글 없는 프롬프트\)/);
  assert.match(draw({ kind: 'turn', ts: 0, turn: 0, human: false, prompt: null, continued: true }), /▍이전 대화에서 이어진 작업/);
});

test('lines are cut by terminal cells, so Korean text does not wrap', () => {
  assert.equal(cells('한글ab'), 6);
  assert.equal(fit('한글한글', 5), '한글…');
  assert.equal(cells(fit('결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘', 20)) <= 20, true);
  const line = paint([['bold', '▍나'], '  ', '결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 응답 형식은 유지.'], { cols: 30 });
  assert.ok(cells(line) <= 30, line);
});

test('colours are codes only when asked for, and never come from the text', () => {
  assert.equal(paint([['red', 'x']]), 'x');
  assert.equal(paint([['bold red', 'x']], { color: true }), `${ESC}[1;31mx${ESC}[0m`);
});

test('a turn handed back says so, with what was verified', () => {
  setLang('ko');
  const out = draw({ kind: 'end', ts: 0, state: 'done', report: '수정했습니다.', yourTurn: true, stats: { files: 2, tools: 9, errors: 0 }, ms: 65_000,
    evidence: { state: 'stale', editsAfter: 2, last: { cmd: 'npm test', category: 'test', outcome: 'pass' } } });
  assert.match(out, /◆ 보고 {2}수정했습니다\./);
  assert.match(out, /수정 후 미검증 \(테스트: npm test\) · 이후 수정 2건 · 파일 2 · 도구 9 · 1분 5초/);
  assert.match(out, /내 차례/);
  setLang('en');
  assert.match(draw({ kind: 'check', ts: 0, cmd: 'npm test', category: 'test', outcome: 'fail', ms: 3000 }), /✗ test failed {2}npm test {2}3s/);
  setLang('ko');
});

test('the live line leads with the state and what is running now', () => {
  setLang('ko');
  const now = 1_000_000;
  const out = paint(liveLine({ state: 'working', turnStart: now - 192_000, phase: '빌드를 확인합니다.', tool: { name: 'Bash', label: 'npm run build', since: now - 12_000 }, evidence: 'stale', context: 64 }, now));
  assert.equal(out, '● 작업 중 3분 12초 · ▸ 빌드를 확인합니다. · Bash npm run build 12초 · 수정 후 미검증 · 컨텍스트 64%');
  const waiting = paint(liveLine({ state: 'needs_you', since: now - 420_000, signal: { code: 'question', level: 3, text: 'A로 갈까요?' }, phase: null, evidence: 'na' }, now));
  assert.equal(waiting, '⚑ 나를 기다림 7분 · 질문 — A로 갈까요?');
});

test('centaur watch --once prints the latest turn of the demo session and exits', () => {
  // In Korean whatever CENTAUR_LANG the developer has: the words are what this test reads.
  const res = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--lang', 'ko'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^━━ /);
  assert.ok(!res.stdout.startsWith('━━ ?') && !res.stdout.includes('⟨U+000A⟩'), res.stdout);
  assert.match(res.stdout, /▍나 {2}\S/);
  assert.match(res.stdout, /▸ /);
  assert.match(res.stdout, /✓ 타입 검사 통과/);
  assert.match(res.stdout.trim().split('\n').at(-1), /^● 작업 중/);
});

test('sessions it does not follow are not forgotten: one line says how many of them wait for the human', () => {
  const res = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--lang', 'ko'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  // The demo's other sessions that wait for the human, as following all of them shows them.
  const all = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--all', '--lang', 'ko'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.ok(!all.stdout.includes('다른 세션'), 'with --all every recent session is followed');
  const waiting = (text) => text.split('\n').filter((l) => /━━ .* · 나를 기다림$/.test(l)).length;
  const others = waiting(all.stdout) - waiting(res.stdout);
  assert.ok(others > 0, 'the demo has sessions waiting for the human besides the one followed');
  const line = res.stdout.split('\n').filter((l) => l.startsWith('⚑ 다른 세션'));
  assert.equal(line.length, 1, res.stdout);
  // Which ones, and why (UI-10): each by its name, then what it waits on.
  assert.ok(line[0].startsWith(`⚑ 다른 세션 ${others}개가 나를 기다림: `), line[0]);
  assert.equal(line[0].split(': ')[1].split(' · ').length, others, line[0]);
});

test('centaur watch refuses an option it does not have, and a --checks it does not know', () => {
  const res = spawnSync(process.execPath, [CLI, 'watch', '--follow'], { encoding: 'utf8', cwd: ROOT });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /unknown option --follow/);
  const bad = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--checks', 'some'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(bad.status, 2, 'a usage error, like any other value an option does not take');
  assert.match(bad.stderr, /^centaur watch: option --checks takes proof or all, not "some" — see centaur --help/);
  const all = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--checks', 'all'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(all.status, 0, all.stderr);
});

test('an emoji shown as an emoji takes two cells', () => {
  assert.equal(cells('✅❌🚀⚡⭐⌛'), 12);
  assert.equal(cells('●◆▸✓✗⚑⚠'), 7, 'the feed\'s own glyphs stay one cell');
  assert.equal(cells('◇⧉⧗⏎⏸↺✎⤳→↵│'), 11, 'so do the ones feed v2 added (text presentation: no VS16 follows them)');
});

/**
 * Runs `body` against a live watch and always stops it, so a failed assertion fails the test instead of leaving the
 * watch's timers to keep the run alive. `until(test)` waits for a row printed after the watch started, at most 20 s;
 * the assertions after it say what was missing.
 */
async function live(opts, body) {
  const w = await runWatch(opts);
  const before = opts.out.text.length;
  const told = () => rows(opts.out.text.slice(before));
  const until = async (test) => {
    const deadline = Date.now() + 20_000;
    while (!told().some(test) && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 50); });
  };
  try { await body({ told, until, later: () => opts.out.text.slice(before) }); } finally { await w.stop(); }
}
const MY_TURN = (r) => r === '──── 내 차례 ────';

test('a folded wake turn that hands the turn back rings and draws the 내 차례 rule, as an end does', { timeout: 60_000 }, async () => {
  const f = fake().prompt('빌드 돌려 두고 끝나면 알려줘').say('백그라운드로 돌립니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('돌려 두었습니다. 끝나면 알려 드리겠습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const out = fakeTTY(100);
  await live({ root: [root], home: tmpDir('centaur-home-'), session: f.id, out, lang: 'ko', now: () => Date.parse(f.records.at(-1).timestamp) + 60_000 }, async ({ told, until, later }) => {
    // The wake turn comes after the first look (a first look tells the latest turn in full): a later look folds it.
    f.wake('task', { taskId: 'b0001', status: 'failed' });
    f.tool('Read', { file_path: '/work/shop-api/dist/out.log' }, { text: 'ERROR' }).end('빌드가 실패했습니다. 로그를 보면 결제 모듈의 타입 오류입니다. 어떻게 할까요');
    writeTree(root, [f]);
    await until(MY_TURN);
    assert.ok(told().some(MY_TURN), told().join('\n'));
    assert.ok(told().some((r) => /⚙ 백그라운드 작업이 실패해 이어진 턴 {2}빌드가 실패했습니다\./.test(r)), told().join('\n'));
    assert.ok(!told().some((r) => /◆ 보고/.test(r)), told().join('\n'));
    assert.ok(later().includes(BEL), 'the bell rang');
  });
});

test('a live watch tells what a tower beside it queues and decides after it started: the journals are read again when they change', { timeout: 60_000 }, async () => {
  const f = fake().prompt('결제 모듈을 리팩터링해줘').say('시작합니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = fakeTTY(120);
  await live({ root: [root], home, session: f.id, out, lang: 'ko', now: () => Date.parse(f.records.at(-1).timestamp) + 10_000 }, async ({ told, until }) => {
    // The tower is another process in real use: here another desk on the same state directory, which the watch never sees.
    const tower = new Desk({ state: new State(home) });
    tower.queueDirective(f.id, 'README도 갱신해줘', { when: 'turnEnd' });
    const a = tower.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push --force origin main', rule: 'force-push' });
    tower.decideApproval(a.id, 'deny', '', { by: 'page' });
    const queued = (r) => /⧗ 지시 대기 \(턴 끝\) — README도 갱신해줘/.test(r);
    const denied = (r) => /✗ 거부함 · force-push/.test(r);
    await until(queued);
    await until(denied);
    assert.ok(told().some(queued), told().join('\n'));
    assert.ok(told().some(denied), told().join('\n'));
    assert.ok(!told().some((r) => /⚑ 승인 대기/.test(r)), 'a request still waiting lives only in the tower (D30)');
  });
});

test('a live watch tells how a call a tower beside it allowed ended, once its result is written', { timeout: 60_000 }, async () => {
  const command = 'git push --force origin main 2>&1 | tail -5';
  const f = fake().prompt('강제로 올려줘').say('올립니다.');
  f.pending('Bash', { command });
  const id = f.openedLast;
  const asked = f.clock;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = fakeTTY(120);
  await live({ root: [root], home, session: f.id, out, lang: 'ko', now: () => asked + 10_000 }, async ({ told, until }) => {
    const tower = new Desk({ state: new State(home), clock: () => asked + 100 });
    const a = tower.requestApproval({ sessionId: f.id, tool: 'Bash', command, rule: 'force-push', toolUseId: id });
    tower.decideApproval(a.id, 'allow', '', { by: 'page' });
    await until((r) => /✓ 허용함 · force-push/.test(r));
    assert.ok(!told().some((r) => r.includes('↳')), 'nothing to tell of a call still open');
    f.tick(2000).result({ text: ' ! [rejected] main -> main (fetch first)' });
    writeTree(root, [f]);
    const came = (r) => r.endsWith('   ↳ 허용한 호출이 끝남(오류 기록 없음) · 걸린 규칙 force-push');
    await until(came);
    assert.equal(told().filter(came).length, 1, told().join('\n'));
  });
});

test('a live watch tells a turn-end item the tower holds at a Stop, and its release at the next Stop as gone in at the turn end', { timeout: 60_000 }, async () => {
  const f = fake().prompt('결제 모듈을 리팩터링해줘').say('시작합니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  // Queued before the watch starts, so the watch's own desk loads it as pending, with no via.
  const tower = new Desk({ state: new State(home) });
  const item = tower.queueDirective(f.id, 'README도 갱신해줘', { when: 'turnEnd' });
  const out = fakeTTY(120);
  await live({ root: [root], home, session: f.id, out, lang: 'ko', now: () => Date.parse(f.records.at(-1).timestamp) + 10_000 }, async ({ told, until }) => {
    const held = (r) => /⏸ 보류: 질문으로 끝남 — README도 갱신해줘/.test(r);
    const wentIn = (r) => /⏎ 턴 끝에 들어감 — README도 갱신해줘/.test(r);
    tower.claim(f.id, { via: 'Stop', release: { ok: false, why: 'question' } });
    await until(held);
    assert.ok(told().some(held), told().join('\n'));
    // The human releases it; the next Stop hands it over, the hook's reason lands in the transcript and the tower sees it.
    tower.releaseDirective(f.id, item.id, { rev: tower.find(f.id, item.id).rev });
    tower.claim(f.id, { via: 'Stop', release: { ok: true } });
    f.end('리팩터링했습니다.').stopFeedback(item.id, 'README도 갱신해줘').say('README를 갱신합니다.');
    writeTree(root, [f]);
    tower.observeDelivered(f.id, new Set([item.id]));
    await until(wentIn);
    assert.ok(told().some(wentIn), told().join('\n'));
    assert.ok(!told().some((r) => /→ 지시 전달됨/.test(r)), 'a release at Stop is not told as a delivery in the turn');
  });
});

test('a policy rule the human added keeps a wake turn the rule names from folding in centaur watch', { timeout: 60_000 }, async () => {
  const f = fake().prompt('빌드 돌려 두고 끝나면 알려줘').say('백그라운드로 돌립니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('돌려 두었습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  new State(home).writeHome('config', { gate: { extraRules: [{ id: 'jira-write', tool: 'mcp__jira__.*', pattern: 'transition', why: '티켓 상태를 바꾼다' }] } });
  const out = fakeTTY(120);
  await live({ root: [root], home, session: f.id, out, lang: 'ko', now: () => Date.parse(f.records.at(-1).timestamp) + 60_000 }, async ({ told, until }) => {
    f.wake('task', { taskId: 'b0001' });
    f.tool('mcp__jira__transition_issue', { key: 'OPS-1', to: 'Done' }, { text: 'ok' }).end('티켓을 닫았습니다.');
    writeTree(root, [f]);
    await until(MY_TURN);
    assert.ok(told().some(MY_TURN), told().join('\n'));
    assert.ok(!told().some((r) => /깨어난 턴 · /.test(r)), told().join('\n'));
    assert.ok(told().some((r) => /◆ 보고 {2}티켓을 닫았습니다\./.test(r)), told().join('\n'));
  });
});

test('a request the tower waits on shows as the tower\'s glance tells it — the rule and the time, told once, never the command (D30)', { timeout: 60_000 }, async () => {
  const f = fake().prompt('배포 브랜치를 정리해줘').say('정리합니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = fakeTTY(120);
  await live({ root: [root], home, session: f.id, out, lang: 'ko' }, async ({ told, until }) => {
    const at = Date.now();
    // As the tower writes it: an entry has its label and state (readGlance drops one without them).
    writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [{ id: f.id, label: 'shop-api', state: 'working', approvals: [{ rule: 'force-push', since: at, deadline: at + 120_000 }] }] }, { now: at });
    const waits = (r) => /⚑ 관제탑이 승인을 기다립니다 · force-push — 결정은 관제탑에서 · \d+분/.test(r);
    await until(waits);
    await new Promise((resolve) => { setTimeout(resolve, 2200); });
    assert.equal(told().filter(waits).length, 1, told().join('\n'));
    assert.ok(told().some((r) => r.startsWith('⚑ 승인 1 · force-push')), 'the live line leads with it');
    assert.ok(!told().some((r) => /git push|⚑ 승인 대기/.test(r)), 'the request itself lives only in the tower');
    // One story on one row (D46): beside the approval, the session waits on the human, never "working" (footer.js waitingOf).
    const footer = told().filter((r) => r.startsWith('⚑ 승인 1 · force-push')).at(-1);
    assert.match(footer, /│ {2}⚑ 나를 기다림 /, footer);
    assert.doesNotMatch(footer, /작업 중/, footer);
  });
});

test('a stop the tower holds shows as the tower\'s glance tells it: each step once, and that it is not reaching the session — press Esc in its terminal — once (D85, D46)', { timeout: 60_000 }, async () => {
  const f = fake().prompt('결제 모듈을 리팩터링해줘').say('시작합니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = fakeTTY(160);
  // The watch reads the glance by its own clock: the machine's, as the tower writes it.
  await live({ root: [root], home, session: f.id, out, lang: 'ko' }, async ({ told, until }) => {
    const at = Date.now();
    // As the tower writes it (glanceFileOf): the detail's stop, on the session's entry. The watch's own desk never holds one.
    const stop = (o) => ({ id: 'st-1', status: 'armed', outcome: 'requested', unreached: false, awaiting: false, appliedVia: null, agentHits: 0,
      requestedAt: at, appliedAt: null, endedAt: null, endedBy: null, seenAt: null, by: '페이지', ...o });
    const glance = (s, n) => writeGlance(home, { schema: GLANCE_SCHEMA, at: at + n, writer: { pid: process.pid, kind: 'tower' }, sessions: [{ id: f.id, label: 'shop-api', state: 'working', stop: s }] }, { now: at + n });
    const asked = (r) => r.includes(t('f.stop.requested'));
    const alarm = (r) => r.includes(t('f.stop.unreached'));
    glance(stop({}), 0);
    await until(asked);
    assert.ok(told().some(asked), told().join('\n'));
    assert.ok(!told().some(alarm), 'reaching it, as far as the tower knows');
    glance(stop({ unreached: true }), 1);
    await until(alarm);
    // The tower keeps saying so: the alarm is told once.
    glance(stop({ unreached: true, agentHits: 0 }), 2);
    await new Promise((resolve) => { setTimeout(resolve, 2200); });
    assert.equal(told().filter(alarm).length, 1, told().join('\n'));
    assert.equal(told().filter(asked).length, 1, told().join('\n'));
    // A hook takes it: told, with its hook point.
    glance(stop({ status: 'applied', outcome: 'applied', appliedVia: 'PostToolBatch', appliedAt: at + 3, unreached: true }), 3);
    const taken = (r) => r.includes(t('f.stop.applied')) && r.includes(t('f.via.PostToolBatch'));
    await until(taken);
    assert.ok(told().some(taken), told().join('\n'));
    assert.equal(told().filter(alarm).length, 1, 'still once');
  });
});

test('watch --once tells a stop the tower\'s glance holds for the session it follows, and nothing of a stop without a glance (D85)', async () => {
  const f = fake().prompt('결제 모듈을 리팩터링해줘').say('시작합니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const at = Date.parse(f.records.at(-1).timestamp) + 1000;
  const home = tmpDir('centaur-home-');
  let text = '';
  const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
  const once = () => runWatch({ root: [root], home, session: f.id, once: true, lang: 'en', color: false, now: () => at, out });
  await once();
  assert.ok(!rows(text).some((r) => r.includes('■')), text);
  text = '';
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [{ id: f.id, label: 'shop', state: 'working',
    stop: { id: 'st-9', status: 'armed', outcome: 'requested', unreached: true, awaiting: false, appliedVia: null, agentHits: 0, requestedAt: at - 5000, appliedAt: null, endedAt: null, endedBy: null, seenAt: null, by: 'page' } }] }, { now: at });
  await once();
  setLang('en');
  const shown = rows(text);
  assert.equal(shown.filter((r) => r.includes(t('f.stop.requested'))).length, 1, shown.join('\n'));
  assert.equal(shown.filter((r) => r.includes(t('f.stop.unreached'))).length, 1, shown.join('\n'));
  setLang('ko');
});

test('watch at 80 columns keeps what to do in the alarm of a stop not reaching the session — Esc in its terminal — after the time, and after the session\'s tag when several are followed: the cockpit\'s row C words (D85, D46)', async () => {
  const a = fake({ cwd: '/work/shop-api' }).prompt('결제 모듈을 리팩터링해줘').say('시작합니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const b = fake({ cwd: '/work/shop-api' }).prompt('환불 API를 추가해줘').say('시작합니다.').tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [a, b]);
  const at = Math.max(...[a, b].map((f) => Date.parse(f.records.at(-1).timestamp))) + 1000;
  const unreached = { id: 'st-9', status: 'armed', outcome: 'requested', unreached: true, awaiting: false, appliedVia: null, agentHits: 0, requestedAt: at - 5000, appliedAt: null,
    endedAt: null, endedBy: null, seenAt: null, by: 'page' };
  const home = tmpDir('centaur-home-');
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [{ id: a.id, label: 'shop-api', state: 'working', stop: unreached }] }, { now: at });
  const shown = async (lang, columns, followed) => {
    let text = '';
    const out = { isTTY: true, columns, rows: 40, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, ...followed, once: true, lang, color: false, now: () => at, out });
    return rows(text);
  };
  try {
    for (const lang of ['ko', 'en']) {
      for (const [many, followed] of [[false, { session: a.id }], [true, { cwd: '/work/shop-api' }]]) {
        setLang(lang);
        const at80 = await shown(lang, 80, followed);
        const alarm = at80.filter((r) => r.includes(t('stop.unreached.row')));
        assert.equal(alarm.length, 1, `${lang} ${many ? 'several' : 'one'}: the row's short form, whole\n${at80.join('\n')}`);
        assert.ok(alarm[0].includes('Esc') && cells(alarm[0]) <= 79, `${lang}: ${alarm[0]}`);
        if (many) assert.ok(alarm[0].startsWith('shop-api'), `the session's tag first: ${alarm[0]}`);
        assert.ok(!at80.some((r) => r.includes('…') && r.includes(t('f.stop.unreached').slice(0, 8))), `no alarm cut short: ${at80.join('\n')}`);
        // Where the line has room, the whole sentence, as before.
        const at160 = await shown(lang, 160, followed);
        assert.equal(at160.filter((r) => r.includes(t('f.stop.unreached'))).length, 1, `${lang} 160:\n${at160.join('\n')}`);
      }
    }
  } finally { setLang('ko'); }
});

test('watch holds a planted glance\'s stop to the glance writer\'s rule: a hook point that is no word is not told, nor an alarm that is not true (D85, D44)', async () => {
  const f = fake().prompt('결제 모듈을 리팩터링해줘').say('시작합니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const at = Date.parse(f.records.at(-1).timestamp) + 1000;
  const home = tmpDir('centaur-home-');
  // Anyone who can write the home can write the glance: a stop with a hook point of 300 letters, a long `by`, an alarm
  // that is not true but a word.
  const planted = 'x'.repeat(300);
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [{ id: f.id, label: 'shop', state: 'working',
    stop: { id: 'st-p', status: 'applied', outcome: 'applied', unreached: 'yes', awaiting: false, appliedVia: planted, agentHits: 0, requestedAt: at - 5000, appliedAt: at - 4000, endedAt: null, endedBy: null, seenAt: null, by: 'b'.repeat(120) } }] }, { now: at });
  let text = '';
  const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
  await runWatch({ root: [root], home, session: f.id, once: true, lang: 'en', color: false, now: () => at, out });
  setLang('en');
  const shown = rows(text);
  const taken = shown.filter((r) => r.includes(t('f.stop.applied')));
  assert.equal(taken.length, 1, shown.join('\n'));
  assert.ok(!taken[0].includes('xxxxxxxx'), `the planted hook point is not told: ${taken[0]}`);
  assert.ok(!text.includes('xxxxxxxx') && !text.includes('bbbbbbbb'), text);
  assert.ok(!shown.some((r) => r.includes(t('f.stop.unreached'))), `"yes" is not true: no alarm — ${shown.join('\n')}`);
  setLang('ko');
});

test('watch --once tells a session the tower holds an approval for as waiting on the human, in its header and its live line (D46)', async () => {
  const f = fake().prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const at = Date.parse(f.records.at(-1).timestamp) + 1000;
  for (const [lang, waiting, working, signal] of [['ko', '나를 기다림', '작업 중', '승인 대기'], ['en', 'Needs you', 'Working', 'Approval']]) {
    const home = tmpDir('centaur-home-');
    let text = '';
    const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    const once = () => runWatch({ root: [root], home, session: f.id, once: true, lang, color: false, now: () => at, out });
    // Without the tower's glance the transcript alone says the session works.
    await once();
    assert.match(rows(text).at(-1), new RegExp(`^● ${working} `), text);
    // …and that is a guess: the header says so, as the live line does.
    const guess = t('wd.inferred');
    assert.ok(rows(text)[0].endsWith(` · ${working} ${guess}`) && rows(text).at(-1).startsWith(`● ${working} ${guess}`), text);
    text = '';
    writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [{ id: f.id, label: 'shop', state: 'needs_you', approvals: [{ rule: 'force-push', since: at - 5000, deadline: at + 115_000 }] }] }, { now: at });
    await once();
    const shown = rows(text);
    assert.match(shown[0], new RegExp(` · ${waiting}$`), `${lang}: the header — ${shown.join('\n')}`);
    assert.match(shown.at(-1), new RegExp(`^⚑ ${waiting} \\S+ · ${signal}`), `${lang}: the live line — ${shown.join('\n')}`);
    assert.ok(!shown.some((r) => r.includes(working)), `${lang}: never working beside the approval — ${shown.join('\n')}`);
  }
  setLang('ko');
});

test('the others line counts every session the tower\'s glance says waits, followed or not by this watch, once (W3 fix round 2, item D-4)', async () => {
  // Followed: a, which the glance also says waits. Not followed: b, whose request only the tower holds (D30), and c,
  // whose question its transcript shows and the glance lists with a request too.
  const a = fake().prompt('읽어줘').say('읽습니다.').end('읽었습니다.');
  const b = fake().prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' });
  const c = fake().prompt('대시보드').pending('AskUserQuestion', { questions: [{ question: '어느 쪽?' }] });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [a, b, c]);
  const at = Math.max(...[a, b, c].map((f) => Date.parse(f.records.at(-1).timestamp))) + 1000;
  const request = { rule: 'force-push', since: at - 5000, deadline: at + 115_000 };
  // Each named by the glance's label, with what it waits on: the tower's request, by its rule, and how long (UI-10).
  for (const [lang, line] of [['ko', '⚑ 다른 세션 2개가 나를 기다림: shop 승인 대기 force-push 5초 · web 승인 대기 force-push 5초'],
    ['en', '⚑ 2 other session(s) waiting for you: shop Approval force-push 5s · web Approval force-push 5s']]) {
    const home = tmpDir('centaur-home-');
    writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [
      { id: a.id, label: 'docs', state: 'needs_you', approvals: [request] },
      { id: b.id, label: 'shop', state: 'needs_you', approvals: [request] },
      { id: c.id, label: 'web', state: 'needs_you', approvals: [request] }] }, { now: at });
    let text = '';
    const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, session: a.id, once: true, lang, color: false, now: () => at, out });
    assert.deepEqual(rows(text).filter((r) => /^⚑ (다른 세션|\d+ other session)/.test(r)), [line], `${lang}:\n${rows(text).join('\n')}`);
  }
  setLang('ko');
});

test('the others line names each session that waits and why, the longest wait first: by its row with no tower, by the glance beside one (UI-10)', async () => {
  // In the followed session's project, named by the human (the registry's name is a row's label): its row says why.
  const a = fake({ cwd: '/work/shop-api' }).prompt('읽어줘').say('읽습니다.').end('읽었습니다.');
  const b = fake({ cwd: '/work/shop-api' }).prompt('환불').pending('AskUserQuestion', { questions: [{ question: '부분 환불 금액을 서버에서 다시 계산할까요?' }] })
    .live('busy', { pid: process.pid, name: 'refund-api' });
  const c = fake({ cwd: '/work/shop-api', start: Date.parse(b.records.at(-1).timestamp) + 60_000 }).prompt('정리').pending('ExitPlanMode', { plan: '1. 브랜치 정리' })
    .live('busy', { pid: process.pid, name: 'release-cleanup' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [a, b, c]);
  const at = Math.max(...[a, b, c].map((f) => Date.parse(f.records.at(-1).timestamp))) + 9 * 60_000;
  // The sessions are this process (process.pid, alive): with the machine's own uptime, a runner booted minutes ago would
  // judge them started before its boot by the injected clock, and so not running. The clock is not the machine's, so
  // neither is the uptime.
  const uptime = () => 30 * 86_400;
  const rowsOf = async (lang, { home = tmpDir('centaur-home-'), columns = 0 } = {}) => {
    let text = '';
    const out = { isTTY: columns > 0, columns, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, session: a.id, once: true, lang, color: false, now: () => at, uptime, out });
    return rows(text);
  };
  const ko = (await rowsOf('ko')).filter((r) => r.startsWith('⚑ 다른'));
  assert.deepEqual(ko, ['⚑ 다른 세션 2개가 나를 기다림: refund-api 질문 10분 · release-cleanup 계획 검토 9분'], ko.join('\n'));
  const en = (await rowsOf('en')).filter((r) => r.startsWith('⚑ 2'));
  assert.deepEqual(en, ['⚑ 2 other session(s) waiting for you: refund-api Question 10m · release-cleanup Plan review 9m']);
  // Narrow, the line is cut from its end and keeps its ⚑ and the count.
  const cut = (await rowsOf('ko', { columns: 41 })).find((r) => r.startsWith('⚑'));
  assert.ok(cut && cells(cut) <= 40 && cut.startsWith('⚑ 다른 세션 2개가') && cut.endsWith('…'), cut);
  // Beside a tower, a session this pane does not read (another project) is named as the glance names it, with its signal.
  const home = tmpDir('centaur-home-');
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [
    { id: 'ffffffff-0000-4000-8000-000000000001', label: 'mobile-app', state: 'needs_you', since: at - 30 * 60_000, signal: { code: 'permission', level: 3 } }] }, { now: at });
  const glanced = (await rowsOf('ko', { home })).filter((r) => r.startsWith('⚑ 다른'));
  assert.deepEqual(glanced, ['⚑ 다른 세션 3개가 나를 기다림: mobile-app 권한 요청 30분 · refund-api 질문 10분 · release-cleanup 계획 검토 9분'], glanced.join('\n'));
  // A wait that is a guess: at no width is it named without the mark that says so.
  writeGlance(home, { schema: GLANCE_SCHEMA, at, writer: { pid: process.pid, kind: 'tower' }, sessions: [
    { id: 'ffffffff-0000-4000-8000-000000000001', label: 'mobile-app', state: 'needs_you', since: at - 30 * 60_000, signal: { code: 'maybe_blocked', level: 3 } }] }, { now: at });
  for (const lang of ['ko', 'en']) {
    const why = (setLang(lang), t('sig.maybe_blocked'));
    let whole = false;
    for (let columns = 30; columns <= 90; columns += 1) {
      const line = (await rowsOf(lang, { home, columns })).find((r) => r.startsWith('⚑'));
      const said = line.split('mobile-app')[1] ?? '';
      whole ||= said.includes(why);
      assert.ok(said.includes(why) || /^…?$/.test(said.trim()), `${lang} ${columns}: ${line}`);
    }
    assert.ok(whole, `${lang}: wide enough, the wait is said`);
  }
  setLang('ko');
});

test('a watch lets go of a session that has not moved for 12 h, unless it is the folder\'s latest or the one asked for, and says so once (CLIWEB-6)', { timeout: 60_000 }, async () => {
  const old = fake({ cwd: '/work/shop-api' }).prompt('이전 작업').end('끝냈습니다.');
  const latest = fake({ cwd: '/work/shop-api', start: Date.parse(old.records.at(-1).timestamp) + 60_000 }).prompt('새 작업').end('끝냈습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [old, latest]);
  const c = { t: Date.parse(latest.records.at(-1).timestamp) + 60_000 };
  const out = fakeTTY(120);
  await live({ root: [root], home: tmpDir('centaur-home-'), cwd: '/work/shop-api', out, lang: 'ko', now: () => c.t }, async ({ told, until }) => {
    const dropped = (r) => /따라가기를 멈춤/.test(r);
    c.t += 13 * 3_600_000;
    await until(dropped);
    const lines = told().filter(dropped);
    assert.equal(lines.length, 1, told().join('\n'));
    assert.match(lines[0], /^shop-api(#\w{4})? 따라가기를 멈춤 · 12시간 넘게 움직이지 않음$/, lines[0]);
    await new Promise((resolve) => { setTimeout(resolve, 1200); });
    assert.equal(told().filter(dropped).length, 1, 'said once');
  });
  setLang('en');
  const en = fakeTTY(120);
  const c2 = { t: Date.parse(latest.records.at(-1).timestamp) + 60_000 };
  await live({ root: [root], home: tmpDir('centaur-home-'), cwd: '/work/shop-api', out: en, lang: 'en', now: () => c2.t }, async ({ told, until }) => {
    c2.t += 13 * 3_600_000;
    await until((r) => /no longer followed/.test(r));
    assert.ok(told().some((r) => /^shop-api(#\w{4})? · not moved for over 12 h: no longer followed$/.test(r)), told().join('\n'));
  });
  setLang('ko');
});

test('a background subagent that goes quiet by the clock alone is told: a session with a subagent at work is read again every few seconds', { timeout: 60_000 }, async () => {
  const f = fake({ cwd: '/work/shop-api' }).prompt('백그라운드로 조사해줘').say('조사를 맡깁니다.');
  f.agent({ description: 'bg-research', type: 'general-purpose', background: true, build: (sub) => { sub.say('찾는 중'); sub.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }); sub.say('계속 찾는 중'); } });
  f.end('맡겼습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const subLast = Math.max(...f.agents[0].records.map((r) => Date.parse(r.timestamp)).filter(Number.isFinite));
  // Its subagent last wrote 100 s ago when the watch opens: at work.
  const c = { t: subLast + 100_000 };
  const out = fakeTTY(120);
  await live({ root: [root], home: tmpDir('centaur-home-'), cwd: '/work/shop-api', out, lang: 'ko', now: () => c.t }, async ({ told, until }) => {
    const quiet = (r) => r.includes('조용함') && r.includes('bg-research');
    // A minute later, nothing written.
    c.t += 60_000;
    await until(quiet);
    assert.equal(told().filter(quiet).length, 1, told().join('\n'));
  });
});

test('a subagent whose "running" no clock ends — a foreground call with no result and no transcript — is not read again for the clock', { timeout: 60_000 }, async () => {
  const stuck = fake({ cwd: '/work/shop-api' }).prompt('조사해줘').say('맡깁니다.');
  stuck.agent({ description: 'fg-research', type: 'general-purpose', running: true, build: () => {} });
  stuck.agents.length = 0;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [stuck]);
  const c = { t: Date.parse(stuck.records.at(-1).timestamp) + 60 * 60_000 };
  const reads = [];
  const detail = Index.prototype.detail;
  Index.prototype.detail = function (id, ...rest) { reads.push(id); return detail.call(this, id, ...rest); };
  try {
    await live({ root: [root], home: tmpDir('centaur-home-'), session: stuck.id, out: fakeTTY(120), lang: 'ko', now: () => c.t }, async () => {
      assert.equal(reads.length, 1, 'the first look reads it');
      // Four ticks or more, the clock 12 s further at each: past the at-work read's 10 s every time.
      for (let i = 0; i < 18; i += 1) { c.t += 3000; await new Promise((resolve) => { setTimeout(resolve, 250); }); }
      assert.deepEqual(reads.slice(1), [], `${reads.length - 1} full reads with nothing changed`);
    });
  } finally { Index.prototype.detail = detail; }
});

test('a followed session\'s tag is its one label: a worktree session reads as its repository and ⑂ its worktree (UI-7, A2 label)', async () => {
  const a = fake({ cwd: '/work/shop-api/.claude/worktrees/settlement' }).prompt('정산').end('끝');
  const b = fake({ cwd: '/work/shop-api/.claude/worktrees/refund' }).prompt('환불').end('끝');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [a, b]);
  const at = Math.max(...[a, b].map((f) => Date.parse(f.records.at(-1).timestamp))) + 60_000;
  let text = '';
  const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
  await runWatch({ root: [root], home: tmpDir('centaur-home-'), all: true, once: true, lang: 'ko', color: false, now: () => at, out });
  const tagged = rows(text).filter((r) => r.includes(' │ '));
  assert.ok(tagged.some((r) => r.startsWith('shop-api ⑂set…')), tagged.join('\n'));
  assert.ok(tagged.some((r) => r.startsWith('shop-api ⑂ref…')), tagged.join('\n'));
});

test('as it opens, watch says of each session it follows what happened since the human last looked, its facts, and the next compaction beside its context (wave B)', async () => {
  const { sinceWords, compactionWords } = await import('../../web/js/words.js');
  const { Index } = await import('../../src/store/index.js');
  const f = fake({ cwd: '/work/shop-api/.claude/worktrees/refund' }).effort('high').prompt('환불 API를 만들어줘').say('만듭니다.');
  f.tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.compactBoundary(160_000, 30_000).say('이어서 만듭니다.').tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'x' });
  f.compactBoundary(158_000, 30_000).say('계속합니다.').tool('Edit', { file_path: '/work/shop-api/c.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('만들었습니다.');
  f.prLink(42);
  f.wake('task', { taskId: 'b0001' }).tool('Edit', { file_path: '/work/shop-api/d.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('알림을 보고 하나 더 고쳤습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const at = Date.parse(f.records.at(-1).timestamp) + 60_000;
  const home = tmpDir('centaur-home-');
  // What the index says of the session: the words every surface says it in.
  const state = new State(home);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, readOnly: true }), now: () => at });
  await index.scan();
  const row = index.overview().sessions[0];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    let text = '';
    const out = { isTTY: false, write: (x, cb) => { text += x; cb?.(); return true; }, on() {}, off() {} };
    await runWatch({ root: [root], home, session: f.id, once: true, lang, color: false, now: () => at, out });
    const shown = rows(text);
    const since = paint([['bold', t('since.h')], ['dim', ' · '], ...sinceWords(row.since)]);
    assert.ok(shown.includes(since), `${lang}: ${since}\n${shown.join('\n')}`);
    const hello = shown.findIndex((r) => r.startsWith('━━'));
    assert.match(shown[hello + 1], /^ {3}PR #42 · ⑂refund( \S+)? · effort high/, shown.join('\n'));
    assert.ok(!/refund|\bmain\b/.test(shown[hello]), `${lang}: the ━━ line leaves out the worktree the line under it says: ${shown[hello]}`);
    const words = paint(compactionWords(row.context.compaction));
    assert.ok(shown.at(-1).includes(`${t('sig.context_high', { n: row.context.pct })} · ${words}`), `${lang}: ${shown.at(-1)}`);
  }
  setLang('ko');
});

test('a live watch wraps its since and facts lines to the row the screen gives, so no group is cut with … (wave B)', { timeout: 60_000 }, async () => {
  const f = fake({ cwd: '/work/결제-서비스/.claude/worktrees/환불-기능-작업' }).effort('high').prompt('환불 API를 만들어줘').say('만듭니다.');
  f.tool('Edit', { file_path: '/work/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.compactBoundary(160_000, 30_000).say('이어서 만듭니다.').tool('Read', { file_path: '/work/b.js' }, { text: 'x' });
  f.compactBoundary(158_000, 30_000).say('계속합니다.').tool('Edit', { file_path: '/work/c.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('만들었습니다.');
  f.prLink(4242);
  f.wake('task', { taskId: 'b0001' }).tool('Edit', { file_path: '/work/d.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('하나 더 고쳤습니다.');
  f.wake('monitor', {}).tool('Bash', { command: 'git push origin HEAD' }, { text: 'ok' }).end('푸시했습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const at = Date.parse(f.records.at(-1).timestamp) + 60_000;
  const home = tmpDir('centaur-home-');
  const cut = [];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const head = t('since.h');
    for (const cols of [40, 50, 60, 70, 80]) {
      const out = fakeTTY(cols);
      const w = await runWatch({ root: [root], home, session: f.id, out, lang, color: false, now: () => at, cwd: '/work/결제-서비스' });
      try {
        const deadline = Date.now() + 20_000;
        while (!rows(out.text).some((r) => r.startsWith(head)) && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 50); });
        const said = rows(out.text);
        const at0 = said.findIndex((r) => r.startsWith(head));
        assert.ok(at0 >= 0, `${lang} ${cols}: no since line\n${said.join('\n')}`);
        // The since line and its continuations, and the facts line(s) under ━━: wrapped by whole groups (wrapGroups). The
        // live line is the screen's footer, cut by design.
        const ours = said.filter((r) => r.startsWith(head) || /^ {3}\S/.test(r));
        for (const r of ours) {
          assert.ok(cells(r) <= cols - 1, `${lang} ${cols}: ${cells(r)} cells: ${r}`);
          if (r.endsWith('…')) cut.push(`${lang} ${cols}: ${r}`);
        }
      } finally { await w.stop(); }
    }
  }
  setLang('ko');
  assert.deepEqual(cut, []);
});

test('in a narrow terminal every row is cut one cell short of its width — no floor of 40, the notices too (F2, F3)', async () => {
  const out = fakeTTY(30);
  const w = await runWatch({ demo: true, out, lang: 'ko', color: true, cwd: ROOT });
  await w.stop();
  const shown = rows(out.text);
  assert.ok(shown.some((r) => r.startsWith('── ')), 'the "live from here" notice is printed');
  for (const r of shown) assert.ok(cells(r) <= 29, `${cells(r)}: ${r}`);
});

test('a reader that goes away ends the watch without exiting the process; stop() waits for the last write (F8)', async () => {
  const exit = process.exit;
  let exited = null;
  process.exit = (code) => { exited = code ?? 0; };
  try {
    const out = fakeTTY(100, { lag: 30 });
    const w = await runWatch({ demo: true, out, lang: 'ko', cwd: ROOT });
    const flushedBefore = out.flushed;
    out.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await w.stop();
    const written = out.text.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(exited, null, 'process.exit was not called');
    assert.equal(out.text.length, written, 'nothing is written after the reader left');
    assert.ok(out.flushed >= flushedBefore);
    // A stop that erases the live line resolves only once that write is through.
    const tty = fakeTTY(100, { lag: 40 });
    const v = await runWatch({ demo: true, out: tty, lang: 'ko', cwd: ROOT });
    const before = tty.flushed;
    await v.stop();
    assert.ok(tty.flushed > before, 'stop() resolved after the terminal took its last write');
  } finally { process.exit = exit; }
});

test('Ctrl+C stops centaur watch and it exits by itself, status 0', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const child = spawn(process.execPath, [CLI, 'watch', '--demo', '--no-color'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.on('data', (b) => { text += b; });
  await new Promise((resolve) => { const poll = setInterval(() => { if (text.includes('━━')) { clearInterval(poll); resolve(); } }, 50); });
  const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  child.kill('SIGINT');
  const { code, signal } = await done;
  assert.deepEqual([code, signal], [0, null]);
});
