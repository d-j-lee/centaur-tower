// The six wrong relations 0.7.0 puts right: one test for each, each of which 0.6.0 fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { buildStory } from '../../src/core/story.js';
import { decisionsOf, sinceOf } from '../../src/core/flow.js';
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
import { setLang } from '../../web/js/i18n.js';
import * as words from '../../web/js/words.js';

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
