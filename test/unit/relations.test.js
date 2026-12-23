// The wrong relations 0.7.0 puts right: one test for each, each of which 0.6.0 fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { buildStory } from '../../src/core/story.js';
import { decisionsOf, liteOf, sinceOf } from '../../src/core/flow.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { writeGlance } from '../../src/store/glance.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { touched } from '../../src/store/workspace.js';
import { useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import { glanceFileOf, runGlance } from '../../src/cli/glance.js';
import { runStatusline } from '../../src/cli/statusline.js';
import { buildSnapshot } from '../../src/snapshot/snapshot.js';
import { setLang } from '../../web/js/i18n.js';
import * as words from '../../web/js/words.js';

// The page's modules ask for a browser's globals once they load: stand-ins that do nothing, but that a template keeps
// what it was given, so that the words of a drawn component can be read (textOf).
const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => (strings, ...values) => ({ strings: [...strings], values }) },
  preactHooks: { useState: (init) => [typeof init === 'function' ? init() : init, noop], useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };
const textOf = (node) => {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (Array.isArray(node?.strings)) return node.strings.map((s, i) => s + textOf(node.values[i])).join('');
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
};

test.before(() => useManagedSettingsDir(tmpDir('centaur-managed-')));
test.after(() => useManagedSettingsDir(null));

test('two accounts, one stopped: the band names the stopped account and its own limits', async () => {
  const NOW = T0 + 10 * 60_000;
  const H = 3600_000;
  const base = tmpDir('centaur-two-');
  const roots = ['.claude', '.claude-work'].map((d) => path.join(base, d));
  const mine = fake({ cwd: '/work/blog' }).prompt('글 다듬어줘').say('다듬는 중입니다.').live('busy');
  const theirs = fake({ cwd: '/work/shop-api' }).prompt('리팩터링해줘').rateLimited('five_hour', NOW + 4 * H);
  roots.forEach((r, i) => { fs.mkdirSync(r, { recursive: true }); writeTree(r, [[mine], [theirs]][i]); });
  const home = tmpDir('centaur-home-');
  const clock = () => NOW;
  const state = new State(home, clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots, state, desk, now: clock, isAlive: () => true });
  const input = statusLineInput(mine, { rate_limits: { five_hour: { used_percentage: 12, resets_at: (NOW + 3 * H) / 1000 }, seven_day: { used_percentage: 20, resets_at: (NOW + 11 * H) / 1000 } } });
  writeIntake(state, mine.id, intakeOf(JSON.stringify(input), { at: NOW - 5000 }).record, { now: NOW - 5000 });
  await index.scan();
  writeGlance(home, glanceFileOf({ index, desk, state, now: NOW }).file, { now: NOW });
  // `centaur glance`: a line for each account. 0.6.0 said one: the work account's stop beside the personal account's use.
  let out = '';
  await runGlance({ home, plain: true, lang: 'ko' }, { out: { write: (s) => { out += s; }, columns: 200 }, env: {}, now: clock, isAlive: () => true });
  const lines = out.split('\n');
  assert.match(lines[1], /^\.claude-work: 사용 한도로 멈춤 · .*\d\d:\d\d에 풀림 · 5시간 한도 · 한도 사용률 모름$/, out);
  assert.match(lines[2], /^\.claude: 5시간 12% .*초기화 · 7일 20% .*초기화$/, out);
  // The status line of the personal session says its own account only: no stop marked (추정) from the other.
  let line = '';
  await runStatusline({ home, rows: '2' }, { stdin: Readable.from([Buffer.from(JSON.stringify(input))]), out: { write: (s) => { line += s; } }, env: { COLUMNS: '200', CENTAUR_LANG: 'ko', NO_COLOR: '1' }, now: clock });
  assert.ok(!line.includes('(추정)'), line);
  assert.match(line, /5시간 12%/);
  // The page's head: the stopped account by name, the other in the title.
  const o = index.overview();
  const head = words.bandHead(words.accountLines(o.account, o.accounts, NOW, { unknown: false, others: true }));
  assert.match(head.kept.map((p) => p[1]).join(''), /^\.claude-work: 사용 한도로 멈춤 · /);
  assert.match(head.title, /\n\.claude: 5시간 12%/);
});

test('the same number in two repositories is two pull requests', () => {
  const s = load(fake().prompt('go').prLink(7, { repo: 'acme/shop-api' }).tick(1000).prLink(7, { repo: 'acme/web' }).end('ok'));
  const rows = decisionsOf({ intents: s.intents, story: buildStory(s), commands: s.commands, prs: s.prs }).filter((d) => d.kind === 'pr');
  assert.deepEqual(rows.map((d) => [d.outcome, d.repo, d.number]), [['opened', 'acme/shop-api', 7], ['opened', 'acme/web', 7]]);
  assert.deepEqual(sinceOf(s, null).outbound, { push: 0, pr: 2 });
});

test('a failed check whose line ends in git diff is not verified', () => {
  const s = load(fake().prompt('고쳐줘').tool('Edit', { file_path: '/work/shop-api/src/pay.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test && git diff --stat' }, { text: '1 failing' }).end('끝'));
  const ev = evidenceFor(s);
  assert.deepEqual([ev.state, ev.checks], ['unclear', { test: 'masked' }]);
});

test('the files a subagent changed are counted, and the list holds them', async () => {
  const edit = (file) => ({ file_path: `/work/shop-api/${file}`, old_string: 'a', new_string: 'b' });
  const f = fake().prompt('결제를 고쳐줘').tool('Edit', edit('src/own.js'))
    .agent({ type: 'general-purpose', description: '나머지', build: (a) => a.tool('Edit', edit('src/a.js')).tool('Write', { file_path: '/work/shop-api/src/b.js', content: 'x' }).tool('Bash', { command: "sed -i 's/a/b/' src/c.js" }, { text: '' }).end('끝') })
    .end('고쳤습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const clock = () => f.clock;
  const state = new State(tmpDir('centaur-home-'), clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  const row = index.overview().sessions[0];
  assert.deepEqual([row.counts.files, row.counts.filesAtLeast], [3, true]);
  const detail = await index.detail(f.id);
  assert.deepEqual(touched(detail, { home: '/home/me', tmp: '/tmp' }).filter((x) => !x.scratch).map((x) => [x.path, x.byAgents === true]).sort(),
    [['/work/shop-api/src/a.js', true], ['/work/shop-api/src/b.js', true], ['/work/shop-api/src/own.js', false]], 'the list holds the files the number counts');
  setLang('ko');
  assert.match(words.sinceWords(row.since).map(([, s]) => s).join(''), /바뀐 파일 3개 이상/);
});

test('an allowed call says how the call ended', async () => {
  const { ledgerOutcome } = await import('../../web/js/flow.js');
  const { kindWord } = await import('../../web/js/ledger.js');
  setLang('ko');
  // A force push the remote turned down, piped to tail: the call ends with no error, and nothing here may say it worked.
  const command = 'git push --force origin main 2>&1 | tail -5';
  const f = fake().prompt('강제로 올려줘').tick(60_000)
    .tool('Bash', { command }, { ms: 5000, text: 'To github.com:o/r.git\n ! [rejected] main -> main (fetch first)\nerror: failed to push some refs' }).end('올렸습니다.');
  const clock = { now: T0 + 61_000 };
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => clock.now);
  const desk = new Desk({ state, clock: () => clock.now });
  const index = new Index({ roots: [root], state, desk, now: () => clock.now, isAlive: () => true });
  const asked = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command, rule: 'force-push', toolUseId: f.openedLast });
  clock.now += 1000;
  desk.decideApproval(asked.id, 'allow', '');
  clock.now = T0 + 10 * 60_000;
  await index.scan();
  const rows = liteOf(await index.detail(f.id)).decisions.filter((d) => d.kind === 'approval' || d.kind === 'push');
  assert.deepEqual(rows.map((d) => [kindWord(d), d.kind === 'push' ? words.outboundWords(d) : ledgerOutcome(d)]).sort(), [
    ['승인 요청', '허용함 · 호출이 끝남(오류 기록 없음)'], ['푸시 명령', '→ origin · 강제'],
  ]);
});

test('a delivered directive says what followed', async () => {
  const { ledgerOutcome } = await import('../../web/js/flow.js');
  setLang('ko');
  const clock = { now: T0 };
  const state = new State(tmpDir('centaur-home-'), () => clock.now);
  const desk = new Desk({ state, clock: () => clock.now });
  const f = fake().prompt('재시도를 넣어줘').tool('Read', { file_path: '/work/shop-api/src/a.js' }, { text: 'a' });
  desk.queueDirective(f.id, '테스트부터 고쳐줘', { when: 'now' });
  const [taken] = desk.claim(f.id, { via: 'PreToolUse' });
  f.directivesIn([taken], 'Bash').tick(5000);
  for (const name of ['a', 'b']) f.tool('Edit', { file_path: `/work/shop-api/src/${name}.js`, old_string: 'a', new_string: 'b' });
  f.tool('Bash', { command: 'npm test' }, { text: '12 passing' }).end('고쳤습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  clock.now = T0 + 10 * 60_000;
  const index = new Index({ roots: [root], state, desk, now: () => clock.now, isAlive: () => true });
  await index.scan();
  const rows = liteOf(await index.detail(f.id)).decisions.filter((d) => d.kind === 'directive');
  assert.deepEqual(rows.map((d) => ledgerOutcome(d)), ['전달됨 · 그 뒤 파일 2개 변경 · 테스트 통과']);
});

test('a turn matched by a time is said to be inferred', async () => {
  const { Ledger } = await import('../../web/js/flow.js');
  setLang('ko');
  const command = 'git push origin main';
  const sub = {};
  const f = fake().prompt('재시도를 넣어줘').tool('Read', { file_path: '/work/shop-api/src/a.js' }, { text: 'a' }).end('넣었습니다.').tick(60_000)
    .prompt('올려줘').tool('Bash', { command }, { text: 'ok', ms: 5000 });
  const own = f.openedLast;
  f.agent({ type: 'general-purpose', description: '문서 올리기', build: (a) => { a.tool('Bash', { command }, { text: 'ok' }); sub.id = a.openedLast; sub.at = a.clock; a.end('올렸습니다.'); } }).end('올렸습니다.');
  const clock = { now: T0 };
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => clock.now);
  const desk = new Desk({ state, clock: () => clock.now });
  const index = new Index({ roots: [root], state, desk, now: () => clock.now, isAlive: () => true });
  await index.scan();
  const [row] = (await index.detail(f.id)).agents;
  const allow = (at, request) => {
    clock.now = at;
    const a = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command, rule: 'force-push', ...request });
    clock.now += 1000;
    desk.decideApproval(a.id, 'allow', '');
  };
  // The desk's clock runs a minute behind the session's: by the time, its own call was asked about in the first turn.
  allow(T0 + 5000, { toolUseId: own });
  allow(sub.at - 200, { toolUseId: sub.id, agentId: row.agentId });
  clock.now = T0 + 30 * 60_000;
  const detail = await index.detail(f.id);
  assert.deepEqual(detail.approvalsDecided.map((a) => ('agentId' in a ? a.agentId : 'its own')), ['its own', row.agentId]);
  const live = liteOf(detail).decisions;
  const known = (list, kind) => list.filter((d) => d.kind === kind).map((d) => [d.ref, d.refBy ?? 'line']);
  assert.deepEqual([known(live, 'approval'), known(live, 'push')], [[[2, 'line'], [2, 'time']], [[2, 'line'], [2, 'time']]]);
  // The page and a snapshot draw the one ledger: two of its four rows say that their turn is inferred.
  const frozen = (await buildSnapshot(index, { redact: true })).sessions[f.id].flow.decisions;
  const drawn = (decisions) => textOf(Ledger({ d: { decisions: decisions.filter((d) => d.kind !== 'prompt') }, rows: [], onPick: noop }));
  assert.equal(drawn(frozen), drawn(live));
  assert.deepEqual(drawn(live).match(/턴 2로[^<]*/g).sort(), ['턴 2로', '턴 2로', '턴 2로 (추정)', '턴 2로 (추정)']);
});
