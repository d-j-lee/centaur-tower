// One account: every surface that says the account's band is the one 0.6.0 printed, byte for byte. The glance file has one
// key more: the config folders the tower reads (`folders`).
// Recorded on the v0.6.0 tree, never again on a later one: CENTAUR_GOLDEN=write node --test test/unit/one-account.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { writeGlance } from '../../src/store/glance.js';
import { useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import { glanceFileOf, runGlance } from '../../src/cli/glance.js';
import { runStatusline } from '../../src/cli/statusline.js';
import { accountWords } from '../../web/js/words.js';
import { setLang } from '../../web/js/i18n.js';

process.env.TZ = 'UTC';
const GOLDEN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'one-account.json');
const NOW = T0 + 10 * 60_000;
const H = 3600_000;
const LIMITS = { five_hour: { used_percentage: 100, resets_at: (NOW + 2 * H) / 1000 }, seven_day: { used_percentage: 62, resets_at: (NOW + 9 * H) / 1000 } };
test.before(() => useManagedSettingsDir(tmpDir('centaur-managed-')));
test.after(() => { useManagedSettingsDir(null); setLang('ko'); });

/** What the surfaces say of one config folder: two sessions stopped by its limit, one at work, one waiting at the gate. */
async function said() {
  const id = (n) => `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`;
  const api = fake({ id: id(1), cwd: '/work/shop-api' }).prompt('리팩터링해줘').rateLimited('five_hour', NOW + 2 * H);
  const web = fake({ id: id(2), cwd: '/work/shop-web' }).prompt('화면을 고쳐줘').rateLimited('five_hour', NOW + 2 * H);
  const docs = fake({ id: id(3), cwd: '/work/docs' }).prompt('문서 고쳐줘').say('고치는 중입니다.').live('busy');
  const app = fake({ id: id(4), cwd: '/work/mobile-app' }).prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' }).live('busy');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [api, web, docs, app]);
  const home = tmpDir('centaur-home-');
  const clock = () => NOW;
  const state = new State(home, clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots: [root], state, desk, now: clock, isAlive: () => true });
  const input = statusLineInput(docs, { rate_limits: LIMITS });
  assert.equal(writeIntake(state, docs.id, intakeOf(JSON.stringify(input), { at: NOW - 5000 }).record, { now: NOW - 5000 }), 'written');
  await index.scan();
  const overview = index.overview();
  const { file } = glanceFileOf({ index, desk, state, now: NOW, writer: { pid: process.pid, kind: 'tower' } });
  assert.equal(writeGlance(home, file, { now: NOW }), 'written');
  const got = { overview, glance: { ...file, writer: null }, text: {} };
  for (const lang of ['ko', 'en']) {
    let text = '';
    await runGlance({ home, plain: true, lang }, { out: { write: (s) => { text += s; }, columns: 120 }, env: { CENTAUR_LANG: lang }, now: clock, isAlive: () => true });
    got.text[`${lang} glance`] = text;
    for (const [name, o] of [['own', input], ['stopped', statusLineInput(api, {})], ['stranger', statusLineInput(fake({ id: id(9), cwd: '/work/other' }), { transcriptPath: path.join(root, 'projects', '-work-other', `${id(9)}.jsonl`) })]]) {
      let line = '';
      await runStatusline({ home, rows: '2' }, { stdin: Readable.from([Buffer.from(JSON.stringify(o))]), out: { write: (x) => { line += x; } }, env: { COLUMNS: '120', CENTAUR_LANG: lang }, now: clock });
      got.text[`${lang} status line, ${name}`] = line;
    }
    setLang(lang);
    got.text[`${lang} head`] = accountWords(overview.account, NOW, { head: true, unknown: false });
  }
  return JSON.parse(JSON.stringify(got).split(JSON.stringify(root).slice(1, -1)).join('<root>').split(JSON.stringify(home).slice(1, -1)).join('<home>'));
}

test('one account: the glance file but for its folders, `centaur glance`, the status line and the band are what 0.6.0 made', async () => {
  const got = await said();
  if (process.env.CENTAUR_GOLDEN === 'write') { fs.writeFileSync(GOLDEN, `${JSON.stringify(got, null, 1)}\n`); return; }
  const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const { folders, ...glance } = got.glance;
  assert.deepEqual(folders, ['<root>']);
  assert.deepEqual(glance, want.glance, 'glance.json');
  for (const k of Object.keys(want.text)) assert.deepEqual(got.text[k], want.text[k], k);
});

test('one account: the overview differs from 0.6.0\'s by new keys in counts, the rows\' since and the fleet\'s since only', async () => {
  if (process.env.CENTAUR_GOLDEN === 'write') return;
  const { overview: got } = await said();
  const { overview: want } = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const known = (now, was) => (now && was && typeof now === 'object' ? Object.fromEntries(Object.entries(now).filter(([k]) => Object.hasOwn(was, k))) : now);
  got.fleetSince = known(got.fleetSince, want.fleetSince);
  got.sessions = got.sessions.map((r, i) => ({ ...r, counts: known(r.counts, want.sessions[i]?.counts), since: known(r.since, want.sessions[i]?.since) }));
  assert.deepEqual(got, want);
});
