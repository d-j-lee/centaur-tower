// The glance file and `centaur glance`. The tower makes the file from its index and its desk (glanceFileOf) and writes
// it every tick when it changed (src/store/glance.js); `centaur glance` prints it — one file read — or, when there is no
// fresh glance, reads the session files once itself and says so. For display only (D44): nothing here decides or
// delivers anything, and what a transcript put in the glance reaches the terminal made safe (src/cli/term.js).
import path from 'node:path';
import { readGlance, ACCOUNTS_MAX, FOLDERS_MAX, GLANCE_SCHEMA } from '../store/glance.js';
import { glanceStopOf, fleetOf } from '../core/fleet.js';
import { glanceEntries } from '../core/glance.js';
import { State } from '../store/state.js';
import { centaurHome, claudeRoot } from '../store/paths.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * The glance file (centaur.glance/1) from an index and a desk: every session at a glance in the fleet's order, the
 * counts, the account's band (Index#account: its rate limits as `rate`, a usage-limit stop as `account.stopped`), with
 * two accounts or more each one's own (`accounts`, the first ACCOUNTS_MAX of Index#accounts; `rate` and `account` are the
 * first one's then), the config folders it reads (`folders`: by them a status line tells whether the band is its session's,
 * comparing text, so each is written as its whole path however it was typed), and the tower's watching and gate. The sessions
 * are the index's overview through glanceEntries(), as a cockpit makes its fleet from the overview it reads
 * (src/cli/cockpit/app.js). A session the tower holds a stop for carries it as its detail has it (Index#stopDetailOf,
 * bounded by glanceStopOf; D85): stops live only in the tower's memory, and `centaur watch` beside the session's terminal
 * reads them here. A session with none has no `stop`; a reader of an older glance finds none.
 * @param {{index:import('../store/index.js').Index, desk:import('../store/desk.js').Desk, state:State, now:number,
 *   prev?:object|null, writer?:{pid:number, kind:string}, tower?:object|null, found?:boolean}} o
 *   prev: the last fleetOf() result, so badges stay with their sessions · tower: what to say of the tower (default: this
 *   desk's watching and the policy's gate) · found: whether hooks find this tower (src/cli/tower.js): while they do not,
 *   its gate asks nothing whatever the policy says, and the file says so
 * @returns {{file:object, fleet:object}}
 */
export function glanceFileOf({ index, desk, state, now, prev = null, writer = { pid: process.pid, kind: 'tower' }, tower, found = true }) {
  const { sessions, approvals } = index.overview();
  // The account's band (accountBand, D64), as the overview reads it: a usage-limit stop a session met, and the limits
  // from whichever session's status line reported last (a session's own numbers are in its row). The limits are `rate`.
  const band = index.account(now);
  const accounts = typeof index.accounts === 'function' ? index.accounts(now).slice(0, ACCOUNTS_MAX) : [];
  const stopOf = typeof index.stopDetailOf === 'function' ? (id) => glanceStopOf(index.stopDetailOf(id)) : () => null;
  const entries = glanceEntries(sessions, approvals).map((e) => { const stop = stopOf(e.id); return stop ? { ...e, stop } : e; });
  const fleet = fleetOf(entries, prev);
  let gate = 'off';
  try { gate = state.config().gate.enabled ? 'on' : 'off'; } catch { /* unreadable policy: the default is on, but nothing says so */ }
  const file = {
    schema: GLANCE_SCHEMA, at: now, writer,
    tower: tower !== undefined ? tower : { watching: desk.watching(), ...(found ? { gate } : { gate: 'off', found: false }) },
    fleet: fleet.counts, rate: band.intake, account: { stopped: band.stopped }, ...(accounts.length ? { accounts } : {}),
    ...(Array.isArray(index.roots) ? { folders: index.roots.slice(0, FOLDERS_MAX).map((root) => path.resolve(root)) } : {}), sessions: fleet.entries,
  };
  return { file, fleet };
}

/**
 * The session files read once, as the tower would: a read-only desk, so nothing of the tower's is touched. The file
 * this makes is this command's, not a tower's: its writer is `{pid, kind: 'local'}` and its `tower` is null, whether a
 * tower runs or not (a running tower that writes no glance has not said whether anyone watches). The header learns
 * the tower and its gate apart from it. It reads by `clock`, a clock that moves as the tower's does, not by the time
 * the command started: a status line writes its intake while the command loads and scans, and that intake is not from
 * the future (intakeApplies, accountRate). The file's time is when it was made.
 * @param {{opts:object, env:object, home:string, clock:()=>number}} o
 */
async function builtFile({ opts, env, home, clock, uptime }) {
  const [{ Index }, { Desk }, { autoContinueReader }] = await Promise.all([import('../store/index.js'), import('../store/desk.js'), import('../store/claudeSettings.js')]);
  const state = new State(home, clock);
  const desk = new Desk({ state, clock, readOnly: true });
  const roots = Array.isArray(opts.root) && opts.root.length ? opts.root.map((r) => path.resolve(String(r))) : [claudeRoot(env)];
  const index = new Index({ roots, state, desk, now: clock, uptime, recentDays: Number(opts.days ?? 30), autoContinue: autoContinueReader({ env }) });
  await index.scan();
  return glanceFileOf({ index, desk, state, now: clock(), writer: { pid: process.pid, kind: 'local' }, tower: null }).file;
}

const clockTime = (ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };
const inUrl = (host) => (String(host).includes(':') ? `[${host}]` : String(host));

/**
 * `centaur glance`: a header with the fleet's counts, the tower's watching and gate and the glance's time; a line for
 * each session that is not idle (each idle one too with --all); and where the deck is when a tower runs. --json prints
 * the glance file without the paths of its `folders`; --plain prints text only (for a code block); otherwise colour and
 * links go to a terminal (--color forces them). A session's link opens its page in the deck and carries no ticket: the
 * browser that holds the tower's key for that address gets in.
 * @param {{home?:string, root?:string[], days?:string|number, all?:boolean, json?:boolean, plain?:boolean, color?:boolean, lang?:string}} opts
 * @param {{out?:{write:(s:string)=>any, isTTY?:boolean, columns?:number}, env?:object, now?:()=>number, isAlive?:(pid:number)=>boolean,
 *          uptime?:(()=>number)|null}} [io] uptime: as the index takes it (src/store/index.js), for a caller whose clock is not the machine's
 *   now: the clock, read once when the command starts (what it prints is measured from then) and again wherever the
 *   session files are judged (builtFile)
 */
export async function runGlance(opts = {}, io = {}) {
  const env = io.env ?? process.env;
  const out = io.out ?? process.stdout;
  // A reader that went away (`centaur glance | head -1`) has what it wanted; it is not an error. Windows can call it EOF.
  out.on?.('error', (err) => { if (err?.code !== 'EPIPE' && err?.code !== 'EOF') throw err; });
  // What the command prints is measured from when it started; the session files are judged as they are read (builtFile).
  const clock = io.now ?? Date.now;
  const now = clock();
  const [{ setLang, t }, { glanceLine, fleetLine, accountLines, unfoundWords, ago }, { paint, cells, link }, { wrapGroups }] = await Promise.all([
    import('../../web/js/i18n.js'), import('../../web/js/words.js'), import('./term.js'), import('./groups.js'),
  ]);
  setLang(opts.lang ?? env.CENTAUR_LANG ?? 'ko');
  const home = path.resolve(opts.home ?? centaurHome(env));
  const state = new State(home, () => now);
  const tower = state.towerAlive(now);
  const read = readGlance(home, { now, isAlive: io.isAlive ?? pidAlive });
  let file;
  let note = null;
  // What the header says of the tower: the glance's own words when a tower wrote one; else, read here, whether a
  // tower runs and its policy's gate (nobody has said whether anyone watches it).
  let towerSays = null;
  // When the glance was last confirmed (the file's time: a quiet tower only touches it) and since when it said this.
  let confirmed;
  let since = null;
  if (read) {
    file = read.file;
    towerSays = file.tower && typeof file.tower === 'object' ? { ...file.tower, alone: file.writer?.kind !== 'tower' } : null;
    if (read.stale) note = t('gl.stale', { age: ago(read.age) });
    confirmed = now - read.age;
    if (finite(file.at) && file.at <= now && clockTime(file.at) !== clockTime(confirmed) && file.at < confirmed) since = file.at;
  } else {
    file = await builtFile({ opts, env, home, clock, uptime: io.uptime });
    let writes = true;
    let gate = 'off';
    try { const policy = state.config(); writes = policy.glance.write !== false; gate = policy.gate.enabled ? 'on' : 'off'; } catch { /* the default */ }
    note = !tower ? t('gl.built') : writes ? t('gl.builtNoGlance') : t('gl.builtNoWrite');
    if (tower) towerSays = { watching: null, gate, alone: true };
    confirmed = now;
  }
  if (opts.json) {
    const { folders: _folders, ...said } = file;      // the folders' paths are for a reader to compare, not to print
    out.write(`${JSON.stringify(said, null, 2)}\n`);
    return;
  }

  const plain = opts.plain === true;
  const color = !plain && (opts.color === true || (out.isTTY === true && !env.NO_COLOR));
  const cols = Math.max(20, Number(out.columns) || Number(env.COLUMNS) || 100);
  const base = tower && Number.isInteger(tower.port) ? `http://${inUrl(tower.host ?? '127.0.0.1')}:${tower.port}/` : null;
  const lines = [];
  const sep = ['dim', ' · '];
  const head = [['bold', t('gl.title')]];
  const counts = fleetLine({ counts: file.fleet ?? {} }, { now, width: Math.floor(cols / 2), cells });
  if (counts.length) head.push(sep, ...counts);
  if (towerSays) {
    if (towerSays.watching === true || towerSays.watching === false) head.push(sep, ['dim', t(towerSays.watching ? 'gl.watching' : 'gl.away')]);
    if (towerSays.alone) head.push(sep, ['dim', t('sl.towerOn')]);
    head.push(sep, ['dim', t(towerSays.gate === 'on' ? 'sl.gateOn' : 'sl.gateOff')]);
  } else head.push(sep, ['dim', t('sl.towerOff')], sep, ['dim', t('sl.gateOff')]);
  head.push(sep, ['dim', t('gl.at', { time: clockTime(confirmed) })]);
  if (since !== null) head.push(sep, ['dim', t('gl.changed', { time: clockTime(since) })]);
  lines.push(head);
  if (note) lines.push([['dim', note]]);
  const unfound = read && !read.stale ? unfoundWords(file.tower) : null;
  if (unfound) lines.push(...wrapGroups(unfound, cols));
  // The account's band (D44, D64): the glance speaks for the account, not for one session, so a stop is said as the
  // session that met it says it; then the limits with when they reset, or that their use is not known. With several
  // accounts, a line for each that anything is known of, by its name.
  for (const band of accountLines({ stopped: file.account?.stopped ?? null, intake: file.rate ?? null }, file.accounts ?? null, now, { nameMax: 24, cells })) lines.push(...wrapGroups(band, cols));
  const sessions = Array.isArray(file.sessions) ? file.sessions.filter((e) => e && typeof e === 'object') : [];
  const shown = opts.all ? sessions : sessions.filter((e) => e.state !== 'idle');
  for (const e of shown) {
    const pieces = glanceLine(e, now, { width: cols, cells });
    const url = base && typeof e.id === 'string' && e.id ? `${base}#/s/${encodeURIComponent(e.id)}` : null;
    // One link a line, on the session's name (the first bold piece: a first-level warning after it is bold too, D78), else
    // on its first piece when the name was cut away.
    const at = url ? Math.max(0, pieces.findIndex((p) => Array.isArray(p) && p[0] === 'bold')) : -1;
    lines.push(at < 0 ? pieces : pieces.map((p, i) => (i !== at ? p : Array.isArray(p) ? link(p[1], url, p[0]) : link(p, url))));
  }
  const idle = sessions.length - shown.length;
  if (idle > 0) lines.push([['dim', t('gl.idle', { n: idle })]]);
  if (!sessions.length) lines.push([['dim', t('gl.empty')]]);
  if (base) lines.push([['dim', t('gl.open', { url: base })]]);
  out.write(`${lines.map((l) => paint(l, { color, cols, links: color && !!base })).join('\n')}\n`);
}
