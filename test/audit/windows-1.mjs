// windows-1 — A tower without /proc (Windows, macOS) reading a registry written inside Linux
// (WSL, a container bind mount) must not declare the live sessions dead.
//
//   node windows-1.mjs <path-to-a-checkout>
//
// Scenario: registry entries carry pidDomain 'linux:<hash>:pid:[ns]'. The tower has no pid
// namespace of its own (pidNamespace() -> null) and the Linux pids do not exist in its process
// table (isAlive -> false). The board must still say that the session blocked on AskUserQuestion
// needs the human, and that the busy session is working — not "idle / interrupted".
//
// Differences between the trees: none in the interface used here (Index, State, Desk, FakeSession,
// writeTree and Index.overview() exist in both). The injection points are the constructor options
// pidNamespace / isAlive / procStartOf; the current tree also takes `uptime`, which is left unset.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '');
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
let tmp = null;
const done = (verdict, text) => {
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* nothing to do */ }
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/store/index.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const { FakeSession, writeTree } = await load('src/demo/fabricate.js');
  const { State } = await load('src/store/state.js');
  const { Desk } = await load('src/store/desk.js');
  const { Index } = await load('src/store/index.js');

  const T0 = Date.parse('2026-11-30T09:00:00Z');
  let n = 0;
  let dirs = 0;
  const fake = () => new FakeSession({ id: `${String(++n).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`, cwd: '/home/me/proj', start: T0 });

  /** Three sessions as Claude Code inside Linux would leave them: one asking, one busy, one that finished its turn. */
  const fleet = (domain) => {
    n = 0;
    const reg = (procStart) => (domain === undefined ? { procStart } : { pidDomain: domain, procStart });
    const asking = fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'Which DB?' }] }).live('waiting', { waitingFor: 'question', ...reg('117') });
    const busy = fake().prompt('go').pending('Bash', { command: 'npm test' }).live('busy', reg('118'));
    const idle = fake().prompt('go').end('done').live('idle', reg('119'));
    return [asking, busy, idle];
  };

  /** What the board shows for the three sessions, for a tower with the given view of processes. */
  const board = async (domain, env) => {
    const sessions = fleet(domain);
    const claude = path.join(tmp, `claude-${++dirs}`);
    const home = path.join(tmp, `home-${dirs}`);
    fs.mkdirSync(claude); fs.mkdirSync(home);
    writeTree(claude, sessions);
    const now = () => sessions[1].clock + 5000;
    const state = new State(home, now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, ...env });
    await index.scan();
    const rows = new Map(index.overview().sessions.map((r) => [r.id.slice(0, 8), r]));
    const s = (id) => { const r = rows.get(id); return r ? `${r.status.state}/${r.status.reason}` : 'missing'; };
    return { asking: s('00000001'), busy: s('00000002'), idle: s('00000003') };
  };
  const state = (v) => v.split('/')[0];
  const show = (b) => `asking=${b.asking} busy=${b.busy} idle=${b.idle}`;

  const LINUX = 'linux:abc:pid:[4026532281]';
  const noProcDead = { pidNamespace: () => null, isAlive: () => false, procStartOf: () => null };

  // Controls: must hold on every tree.
  // (a) A Linux tower in the same namespace, pids alive and start times matching: registry is believed.
  const same = await board(LINUX, { pidNamespace: () => 'pid:[4026532281]', isAlive: () => true, procStartOf: (pid) => ({ 4101: '117', 4102: '118', 4103: '119' })[pid] ?? null });
  if (same.asking !== 'needs_you/question' || state(same.busy) !== 'working' || state(same.idle) !== 'your_turn') done('UNDECIDED', `control (same namespace, alive) gave ${show(same)}`);
  // (b) A Linux tower in ANOTHER namespace: documented as "cannot be checked", never "dead".
  const other = await board(LINUX, { pidNamespace: () => 'pid:[222]', isAlive: () => false, procStartOf: () => null });
  if (state(other.asking) !== 'needs_you' || state(other.busy) !== 'working') done('UNDECIDED', `control (other Linux namespace) gave ${show(other)}`);
  // (c) A tower without /proc reading its OWN registry (no pidDomain), pid really gone: the session
  //     is over, and saying so is right. This keeps a "fix" that never declares anything dead from passing.
  const native = await board(undefined, noProcDead);
  if (state(native.asking) === 'needs_you' || state(native.busy) === 'working') done('UNDECIDED', `control (native entries, pid gone) gave ${show(native)}`);

  // The finding, and close variations of it.
  const cases = [
    ['no /proc, Linux pid absent on the host', LINUX, noProcDead],
    ['no /proc, other hash and namespace id', 'linux:9f3e77aa01:pid:[4026531836]', noProcDead],
    ['no /proc, Linux pid number happens to exist on the host', LINUX, { pidNamespace: () => null, isAlive: () => true, procStartOf: () => null }],
    ['no /proc, host pid exists and the machine booted after the session started', LINUX, { pidNamespace: () => null, isAlive: () => true, procStartOf: () => null, uptime: () => 1 }],
    ['no /proc, host pid absent, uptime known', LINUX, { pidNamespace: () => null, isAlive: () => false, procStartOf: () => null, uptime: () => 3600 }],
  ];
  const wrong = [];
  const seen = [];
  for (const [label, domain, env] of cases) {
    const b = await board(domain, env);
    seen.push(`${label}: ${show(b)}`);
    if (state(b.asking) !== 'needs_you' || state(b.busy) !== 'working') wrong.push(`${label}: ${show(b)}`);
  }
  const main = wrong.some((w) => w.startsWith(cases[0][0]));
  if (!wrong.length) done('FIXED', `a tower without a pid namespace leaves Linux-written registry entries unverified — ${seen[0]}; all ${cases.length} variations show the asking session as needs_you and the busy one as working`);
  if (main) done('OPEN', `live sessions from a Linux registry are shown as dead — ${wrong.join(' | ')}`);
  done('PARTIAL', `the finding's case is right, these still go wrong — ${wrong.join(' | ')}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
