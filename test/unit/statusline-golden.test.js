// The status line's bytes, pinned: what `centaur statusline` prints for this session known to the tower or not, with a
// glance or none, with --rows 2, --face and --then, in both languages; what --setup prints; and what a wrong option
// prints. Its run cost is cut by loading less (D_NEW_statusline), and none of that may change a byte it prints. When
// the line's words or layout change on purpose, write the file again and read the diff before committing it:
//   CENTAUR_GOLDEN=write node --test test/unit/statusline-golden.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { statusLineInput } from '../../src/demo/fabricate.js';
import { runStatusline, refuseStatusline } from '../../src/cli/statusline.js';
import { parseArgs, OPTIONS as COMMAND_OPTIONS } from '../../src/cli/args.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { setLang } from '../../web/js/i18n.js';

// The rate limits are said with the clock time they reset at, in the machine's time zone: one zone for every machine.
process.env.TZ = 'UTC';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GOLDEN = path.join(ROOT, 'test', 'fixtures', 'statusline-golden.json');
const WRITE = process.env.CENTAUR_GOLDEN === 'write';
const NOW = T0 + 1000;
const SID = '44444444-aaaa-4bbb-8ccc-000000000004';
const STRANGER = '66666666-aaaa-4bbb-8ccc-000000000006';

const entry = (o = {}) => ({
  id: SID, label: 'shop-api', title: null, state: 'working', basis: 'observed', reason: 'busy', since: T0 - 60_000, signal: null,
  intent: '원장 반올림 규칙을 맞춥니다', tool: { name: 'Edit', since: T0 - 4000 }, evidence: 'stale', editsAfter: 2,
  context: { pct: 41, window: 200_000, exact: false }, agents: { running: 1, failed: 0 }, jobs: { running: 0, unknown: 0 }, approvals: [],
  queued: 0, memos: 0, cost: { usd: null, live: false }, mode: null, unread: false, score: 0, rank: 1, badge: 1,
  face: { kind: 'build', character: 'dudeo' }, ...o,
});
/** A fleet with a tower approval waiting in another session (⑂ is the worktree mark), an unread report and one at rest. */
const SESSIONS = [
  entry({ id: '55555555-aaaa-4bbb-8ccc-000000000005', label: 'mobile-app ⑂결제', state: 'needs_you', reason: 'approval', since: T0 - 18_000, signal: { code: 'approval', level: 3 },
    intent: null, tool: null, evidence: 'na', badge: 2, approvals: [{ rule: 'force-push', since: T0 - 18_000, deadline: T0 + 43_000 }] }),
  entry(),
  entry({ id: '77777777-aaaa-4bbb-8ccc-000000000007', label: '문서-사이트', state: 'your_turn', reason: 'done', unread: true, since: T0 - 300_000, intent: null, tool: null, evidence: 'verified', badge: 3 }),
  entry({ id: '88888888-aaaa-4bbb-8ccc-000000000008', label: 'infra ☁️ 플랫폼', state: 'idle', reason: 'done', since: T0 - 3600_000, intent: null, tool: null, evidence: 'na', badge: 4 }),
];
const RATE_LIMITS = { five_hour: { used_percentage: 23.5, resets_at: (T0 + 2 * 3600_000) / 1000 }, seven_day: { used_percentage: 41.2, resets_at: (T0 + 3 * 86_400_000) / 1000 } };

function homeOf(glance) {
  const home = tmpDir('centaur-golden-');
  if (glance) {
    writeGlance(home, {
      schema: GLANCE_SCHEMA, at: T0, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' },
      fleet: { needs_you: 1, working: 1, your_turn: 1, idle: 1, approvals: 1, queued: 0 }, rate: { fiveHourPct: 23.5, sevenDayPct: 41.2 }, sessions: SESSIONS,
    }, { now: T0 });
  }
  return home;
}

/** What --then's command printed: a line for one that works, nothing for one that fails (runThen's contract). */
const runThen = (command) => Promise.resolve(command === 'their-line' ? ['their line ┃ main'] : []);

async function line({ session, glance, opts, lang }) {
  let out = '';
  const stdin = Readable.from([Buffer.from(JSON.stringify(statusLineInput(fake({ id: session === 'own' ? SID : STRANGER, cwd: '/work/shop-api' }), { rate_limits: RATE_LIMITS })))]);
  await runStatusline({ home: homeOf(glance), ...opts }, { stdin, out: { write: (s) => { out += s; } }, env: { COLUMNS: '120', CENTAUR_LANG: lang }, now: () => NOW, runThen });
  return out;
}

const OPTIONS = {
  plain: {}, rows2: { rows: '2' }, face: { face: true }, rows2face: { rows: '2', face: true }, then: { then: 'their-line' }, thenFails: { then: 'failing' },
};

/** The settings files --setup reads, by file name: nothing else of this machine is read. */
const CONFIG = '/cfg/claude';
const USER_FILE = path.join(CONFIG, 'settings.json');
const SETTINGS = {
  none: null,
  own052: { statusLine: { type: 'command', command: 'centaur statusline --rows 2', refreshInterval: 5 } },
  theirs: { statusLine: { type: 'command', command: '~/.claude/line.sh' } },
};

async function setup(settings, lang) {
  let out = '';
  const bin = tmpDir('centaur-golden-path-');
  fs.writeFileSync(path.join(bin, 'centaur'), '');
  const read = (file) => (file === USER_FILE ? SETTINGS[settings] : null);
  await runStatusline({ setup: true }, { out: { write: (s) => { out += s; } }, env: { PATH: bin, CLAUDE_CONFIG_DIR: CONFIG, CENTAUR_LANG: lang }, platform: 'linux', read, list: () => [] });
  return out.split(USER_FILE).join('<user settings>');
}

/** The status line run as Claude Code runs it, with a wrong option: its stdout, stderr and exit code. */
function badOption(args) {
  const env = { PATH: process.env.PATH ?? '', COLUMNS: '120', CENTAUR_LANG: 'ko', ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}) };
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'statusline', ...args], { env, input: '', encoding: 'utf8', timeout: 20_000 });
  return JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr.split(ROOT).join('<root>') });
}

/**
 * A wrong option typed beside --setup, as bin/centaur.js meets it: a usage error on stderr, exit 2. In this process (a
 * child given --setup could read this machine's settings: test/unit/integrations.test.js keeps tests from that).
 */
function badOptionTyped() {
  let stderr = '';
  try { parseArgs(['--setup', '--nope'], COMMAND_OPTIONS.statusline); } catch (err) {
    const status = refuseStatusline(err.message, { typed: true, err: { write: (s) => { stderr += s; } } });
    return JSON.stringify({ status, stdout: '', stderr });
  }
  return 'accepted';
}

async function everything() {
  const got = {};
  for (const lang of ['ko', 'en']) {
    for (const session of ['own', 'unknown']) {
      for (const glance of [true, false]) {
        for (const [name, opts] of Object.entries(OPTIONS)) got[`${lang} ${session} ${glance ? 'glance' : 'none'} ${name}`] = await line({ session, glance, opts, lang });
      }
    }
    for (const settings of Object.keys(SETTINGS)) got[`${lang} setup ${settings}`] = await setup(settings, lang);
  }
  got['bad option'] = badOption(['--rows']);
  got['bad option typed with --setup'] = badOptionTyped();
  setLang('ko');
  return got;
}

test('the status line prints the same bytes: own and unknown session, with a glance and without, --rows 2, --face, --then, --setup and a wrong option', async () => {
  const got = await everything();
  if (WRITE) { fs.writeFileSync(GOLDEN, `${JSON.stringify(got, null, 1)}\n`); return; }
  const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  assert.deepEqual(Object.keys(got), Object.keys(want), 'the same cases');
  for (const key of Object.keys(want)) assert.equal(got[key], want[key], key);
});
