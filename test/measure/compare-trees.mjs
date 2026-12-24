#!/usr/bin/env node
// Compares the speed of two trees of Centaur Tower on one machine, taking turns, and says of each row whether the newer
// one stays within its limit. Run it alone: what else the machine does meanwhile is measured too.
//
//   node test/measure/compare-trees.mjs --base <folder of the older tree> --head <folder of the newer one>
//   options: --only <group>[,<group>…] · --times <1–20> (1) · --posix · --json · --keep
//
//   group    what is timed                                                              limit
//   hook     the PreToolUse hook for a Bash call, no tower running                      +0%
//   ask      the UserPromptSubmit hook, asking a running tower                          +0%
//   status   the status line                                                            +0%
//   index    the first scan of 1,000 sessions, and their overview                       +5%
//   open     one long session's detail as the page asks for it, after a new line in it  +10%
//   watch    one look of `centaur watch --all`, after a new line in one session         +10%
//   cockpit  one refresh and draw of `centaur cockpit`, after a new line in one session +10%
//   agents   the overview of a session with 1,000 subagents, after one of them moved    +10%
//   memory   what a process holds after reading 1,000 sessions                          8.6 MB more, then ask
//
// --base is measured twice, from two copies of it: the largest difference between the two in one round is the run's
// noise. A row misses when head is slower than base by more than its limit and the noise together. Within that, a row
// whose noise is past 5% is not passed: measure it again with --times, which multiplies the calls of one sample.
// Exit 0: every row passed; 1: a row did not (or was not measured); 2: an argument or a folder was wrong.
//
// The made-up sessions work in folders of a Windows drive (C:\work\p0) and name their files as Claude Code does there,
// on any OS; with --posix they work under /work. The two do not take the same time: a path of a drive is read piece by
// piece, and nearly every path of the other kind is taken as it is. hook, ask and status tell of a session in a real
// folder of this machine: --posix changes nothing for them.
//
// A tree that fails is fast, and says so in passing at most: a hook and the status line always end with 0, an index, a
// watch and a cockpit go on without what they could not read. So what a call leaves is looked at, outside what is timed,
// and a group in which a tree did not do its work is not measured: stderr says which tree, and why.
//
// What runs is a copy of each tree in one scratch folder under the temp folder, with its homes, its state and made-up
// sessions; it is deleted at the end (--keep leaves it). claude is never started, and none of your settings, sessions or
// state is read. The report names no path.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startedItself } from '../../scripts/started.js';
import { treeOf, commitOf, machineOf, pasteBlock, scratchEnv, manifestsOf, hooksOf, casesOf } from './perf-kit.mjs';
import { FakeSession, encodeCwd, statusLineInput, writeTree } from '../../src/demo/fabricate.js';
import { stopTree } from '../../src/store/proc.js';

export const KIT = 'centaur.compare-trees/1';
/**
 * How much a run measures. The tests run a smaller one: main()'s third argument.
 *   sessions, of `turns` turns (index) or `heavyTurns` (memory) · long: sessions of `longTurns` turns (open, watch, cockpit)
 *   · agents: the subagents of the one session of `agents` · spawns, scans, overviews, opens, looks, draws, rebuilds: the
 *   calls whose median is one sample · turnsOfArms × rounds: the samples of a row (memory has one)
 */
export const FULL = {
  sessions: 1000, turns: 2, heavyTurns: 8, long: 8, longTurns: 300, agents: 1000,
  spawns: 40, turnsOfArms: 3, rounds: 2, scans: 2, overviews: 15, opens: 80, looks: 100, draws: 150, rebuilds: 15,
};
/** A row whose noise is past this is measured again, not passed. */
export const NOISY_PCT = 5;
/** More than this much more memory is a question for the owner. */
export const MEMORY_MB = 8.6;
/** What is told, in this order. `limit` in percent; null: told in megabytes, against MEMORY_MB. */
export const ROWS = [
  { id: 'hook', group: 'hook', label: 'hook, no tower (PreToolUse, Bash)', limit: 0 },
  { id: 'ask', group: 'ask', label: 'hook that asks a tower (UserPromptSubmit)', limit: 0 },
  { id: 'status', group: 'status', label: 'status line', limit: 0 },
  { id: 'scan', group: 'index', label: 'first scan, 1,000 sessions', limit: 5 },
  { id: 'overview', group: 'index', label: 'overview, 1,000 sessions', limit: 5 },
  { id: 'open', group: 'open', label: 'opening a long session', limit: 10 },
  { id: 'watch', group: 'watch', label: 'one watch look', limit: 10 },
  { id: 'cockpit', group: 'cockpit', label: 'one cockpit draw', limit: 10 },
  { id: 'agents', group: 'agents', label: 'rebuild, a session with 1,000 subagents moved', limit: 10 },
  { id: 'memory', group: 'memory', label: 'memory after reading 1,000 sessions', limit: null },
];
export const GROUPS = [...new Set(ROWS.map((r) => r.group))];

const SELF = fileURLToPath(import.meta.url);
/** What is measured against what: two copies of --base and one of --head. */
const ARMS = ['a', 'b', 'head'];
const sideOf = (arm) => (arm === 'head' ? 'head' : 'base');
/** What of a tree the measured code reads. */
const COPIED = ['.claude-plugin', 'bin', 'hooks', 'src', 'web', 'package.json'];
/** How long one started hook or status line may take, a tower to write its first glance, and a probe to finish. */
const SPAWN_MS = 30_000;
const TOWER_MS = 30_000;
const PROBE_MS = 30 * 60_000;
/** What ends a run early and still leaves no tower running and no folder behind. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

// ── arguments ────────────────────────────────────────────────────────────────────────────────────

/** @returns {{base:string|null, head:string|null, only:string[], times:number, posix:boolean, json:boolean, keep:boolean, help:boolean, problem:string|null}} */
export function parseArgs(argv) {
  const o = { base: null, head: null, only: [...GROUPS], times: 1, posix: false, json: false, keep: false, help: false, problem: null };
  const fail = (why) => ({ ...o, problem: why });
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return { ...o, help: true };
    if (a === '--json') o.json = true;
    else if (a === '--posix') o.posix = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--base' || a === '--head') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) return fail(`${a} takes the folder of a centaur-tower`);
      o[a.slice(2)] = v;
    } else if (a === '--only') {
      const asked = argv[++i]?.split(',');
      const odd = asked?.find((g) => !GROUPS.includes(g));
      if (!asked || odd !== undefined) return fail(`--only takes ${GROUPS.join(', ')}${asked ? `, not ${JSON.stringify(odd)}` : ''}`);
      o.only = GROUPS.filter((g) => asked.includes(g));
    } else if (a === '--times') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 20) return fail('--times takes a whole number from 1 to 20');
      o.times = n;
    } else return fail(`unknown argument ${JSON.stringify(a)}`);
  }
  for (const side of ['base', 'head']) if (o[side] === null) return fail(`--${side} takes the folder of a centaur-tower`);
  return o;
}

// ── numbers and verdicts ─────────────────────────────────────────────────────────────────────────

/** The middle value, or the mean of the two in the middle; null of nothing. */
export function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** The largest difference between two measurements of one tree, round by round, in percent of the smaller; null of nothing. */
export function noiseOf(a, b) {
  let most = null;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
    most = Math.max(most ?? 0, (100 * Math.abs(a[i] - b[i])) / Math.min(a[i], b[i]));
  }
  return most;
}

/**
 * What a row's samples say. `a` and `b` are the two copies of the older tree: its value is the median of both.
 * @returns {{id:string, base:number|null, head:number|null, change:number|null, noise:number|null, verdict:'pass'|'miss'|'noisy'|'ask'|'missing'}}
 *   change: in percent, or in megabytes for a row without a limit in percent (`ask` is that row's miss)
 */
export function verdictOf(row, { a, b, head: newer }) {
  const [base, head, noise] = [median([...a, ...b]), median(newer), noiseOf(a, b)];
  const said = { id: row.id, base, head, change: null, noise, verdict: 'missing' };
  if (base === null || head === null || noise === null) return said;
  const inMb = row.limit === null;
  said.change = inMb ? head - base : (100 * (head - base)) / base;
  const over = inMb ? said.change > MEMORY_MB : said.change > row.limit + noise;
  said.verdict = over ? (inMb ? 'ask' : 'miss') : noise > NOISY_PCT ? 'noisy' : 'pass';
  return said;
}

const VERDICTS = { pass: 'pass', miss: 'MISS', noisy: 'measure again with --times', ask: `over ${MEMORY_MB} MB: explain it and ask the owner`, missing: 'not measured' };

/** The results as a markdown table. */
export function tableOf(results) {
  const signed = (v) => { const n = Number(v.toFixed(1)); return `${n < 0 ? '-' : '+'}${Math.abs(n).toFixed(1)}`; };
  const lines = ['| what | base | head | change | limit | noise | |', '|---|---|---|---|---|---|---|'];
  for (const r of results) {
    const row = ROWS.find((x) => x.id === r.id);
    const inMb = row.limit === null;
    const value = (v) => (v === null ? '-' : inMb ? `${v.toFixed(1)} MB` : `${v < 100 ? v.toFixed(1) : Math.round(v)} ms`);
    const change = r.change === null ? '-' : `${signed(r.change)}${inMb ? ' MB' : '%'}`;
    const noise = r.noise === null ? '-' : `${r.noise.toFixed(1)}%`;
    lines.push(`| ${row.label} | ${value(r.base)} | ${value(r.head)} | ${change} | ${inMb ? `${MEMORY_MB} MB` : `+${row.limit}%`} | ${noise} | ${VERDICTS[r.verdict]} |`);
  }
  return lines.join('\n');
}

/** 0 only when something was measured and all of it passed. */
export const exitCodeOf = (results) => (results.length && results.every((r) => r.verdict === 'pass') ? 0 : 1);

// ── made-up sessions ─────────────────────────────────────────────────────────────────────────────

/** The time one made-up turn has: longer than any of them takes. */
const TURN_MS = 20_000;
/** Decided approvals, and delivered directives, of each long session: a desk reads back the last 50 approvals in all. */
const DECIDED = 6;
/** Ids that differ in their first characters, from which FakeSession makes the ids of a session's records and calls. */
const idOf = (i) => `${(Math.imul(i + 1, 0x9e3779b1) >>> 0).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
const fileOf = (root, s) => path.join(root, 'projects', encodeCwd(s.cwd), `${s.id}.jsonl`);
/** The folder of a made-up session: on a Windows drive, or under /work. */
const folderOf = (n, posix) => (posix ? `/work/p${n}` : `C:\\work\\p${n}`);
/** A source file of a session's project, as a tool call names it: written as the session's folder is. */
const sourceOf = (s, name) => [s.cwd, 'src', name].join(s.cwd.includes('\\') ? '\\' : '/');

/** One turn: a prompt, a read, an edit, a test run, whatever `more` adds, and a report. */
function turn(s, n, more = null) {
  const file = sourceOf(s, `retry-${n % 12}.js`);
  s.prompt(`Step ${n}: make retry ${n % 12} back off when a charge fails, and cover it with a test.`);
  s.say('I will read the code, change it and run its tests.');
  s.tool('Read', { file_path: file }, { text: 'export const wait = (n) => 100 * 2 ** n;\n'.repeat(20) });
  s.tool('Edit', { file_path: file, old_string: '100 * 2 ** n', new_string: `Math.min(${n}000, 100 * 2 ** n)` }, { text: 'The file has been updated.' });
  s.tool('Bash', { command: `npm test -- retry-${n % 12}` }, { text: 'ok\n'.repeat(40) });
  more?.(s);
  s.end(`Retry ${n % 12} backs off now, and its tests pass.`);
}

/** A subagent that reads two files and reports; `keep` receives its FakeSession, and `edits`: it changes both files too. */
function subagent(s, n, { keep = null, edits = false } = {}) {
  s.agent({ type: edits ? 'general-purpose' : 'Explore', description: `${edits ? 'Change' : 'Find'} the callers of retry ${n}`, build: (sub) => {
    keep?.(sub);
    for (const f of ['queue', 'charge']) {
      const file = sourceOf(s, `${f}-${n}.js`);
      sub.tool('Read', { file_path: file }, { text: 'retry();\n'.repeat(10) });
      if (edits) sub.tool('Edit', { file_path: file, old_string: 'retry();', new_string: `retry(${n});` }, { text: 'The file has been updated.' });
    }
    sub.end(`Two callers of retry ${n}${edits ? ' changed' : ''}.`);
  } });
}

/** `count` sessions over the last days in a hundred folders, one in ten with a subagent. */
function plantFleet(root, count, turns, posix) {
  const now = Date.now();
  for (let i = 0; i < count; i += 1) {
    const s = new FakeSession({ id: idOf(i), cwd: folderOf(i % 100, posix), start: now - (i + 1) * 300_000 - turns * TURN_MS });
    for (let n = 0; n < turns; n += 1) turn(s, n, i % 10 === 0 && n === 0 ? (x) => subagent(x, i) : null);
    writeTree(root, [s]);
  }
}

/**
 * Long sessions that are still going, and a state folder with approvals decided and directives delivered in them. The
 * older tree's own desk (`State`, `Desk`) writes that state: the form both trees read. Its approvals name no call, so a
 * tree that looks for the call an approval was about finds it by its words.
 */
function plantLong(dir, { long, longTurns, posix }, { State, Desk }) {
  const [root, home] = [path.join(dir, 'claude'), path.join(dir, 'state')];
  const now = Date.now();
  let at = now;
  const desk = new Desk({ state: new State(home, () => at), clock: () => at });
  const allowed = (n) => (s) => {
    const command = `git push --force origin retry-${n}`;
    at = s.clock + 50;
    s.pending('Bash', { command });
    const asked = desk.requestApproval({ sessionId: s.id, tool: 'Bash', command, segment: command, rule: 'force-push', why: 'It rewrites the remote history.', cwd: s.cwd, timeoutSec: 600 });
    at += 500;
    desk.decideApproval(asked.id, 'allow');
    s.result({ text: 'done' });
  };
  const directed = (n) => (s) => {
    at = s.clock;
    const { id, text } = desk.queueDirective(s.id, `Keep the cap of retry ${n} in one place.`);
    desk.claim(s.id, { via: 'PreToolUse' });
    s.tool('Bash', { command: `git diff --stat src/retry-${n % 12}.js` }, { text: '1 file changed' }).directivesIn([{ id, text }]);
    at = s.clock;
    desk.observeDelivered(s.id, new Set([id]));
  };
  const every = Math.max(1, Math.floor(longTurns / DECIDED));
  const sessions = [];
  for (let i = 0; i < long; i += 1) {
    const s = new FakeSession({ id: idOf(i), cwd: folderOf(i, posix), start: now - longTurns * TURN_MS });
    for (let n = 0; n < longTurns; n += 1) {
      s.clock = now - (longTurns - n) * TURN_MS;
      const more = n >= every * DECIDED ? null : n % every === 0 ? allowed(n) : n % every === every >> 1 ? directed(n) : null;
      turn(s, n, more);
    }
    writeTree(root, [s]);
    sessions.push(s);
  }
  return { root, home, ...growing(sessions.map((s) => [s, s.id, fileOf(root, s)])) };
}

/** One session with many subagents, each of which changed the files it read: what grows is a subagent's file, another one each time. */
function plantAgents(dir, { agents, posix }) {
  const root = path.join(dir, 'claude');
  const s = new FakeSession({ id: idOf(0), cwd: folderOf(0, posix), start: Date.now() - agents * TURN_MS });
  s.prompt('Change every caller of the retries.');
  const subs = [];
  for (let n = 0; n < agents; n += 1) subagent(s, n, { keep: (sub) => subs.push(sub), edits: true });
  s.end('Every caller is changed.');
  writeTree(root, [s]);
  const file = (sub) => path.join(fileOf(root, s).slice(0, -'.jsonl'.length), 'subagents', `agent-${sub.agentId}.jsonl`);
  return { root, home: path.join(dir, 'state'), ...growing(subs.map((sub) => [sub, s.id, file(sub)])) };
}

/** grow() adds a line to the next of these transcripts, in turn, as Claude Code writes one now, and returns its session's id. */
function growing(list) {
  for (const [s] of list) { s.records = []; s.agents = []; }        // written: what is kept is where each one stands
  let n = 0;
  return {
    grow() {
      const [s, id, file] = list[n % list.length];
      n += 1;
      s.clock = Date.now();
      s.openMsg = null;
      s.say(`Reading on: part ${n}.`);
      fs.appendFileSync(file, `${JSON.stringify(s.records.pop())}\n`);
      return id;
    },
  };
}

// ── a probe: one process that holds the three trees and calls each in turn ───────────────────────

const nextTurn = () => new Promise((r) => { setImmediate(r); });
const timed = async (fn) => { const t0 = performance.now(); await fn(); return performance.now() - t0; };
/** A terminal that keeps what is written until take() is called, and a keyboard nobody touches. */
function terminal() {
  let text = '';
  const write = (s, cb) => { text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
  return Object.assign(new EventEmitter(), { isTTY: true, columns: 120, rows: 40, write, take: () => { const was = text; text = ''; return was; } });
}
const keyboard = () => Object.assign(new EventEmitter(), { isTTY: true, setRawMode() {}, resume() {}, pause() {} });

/**
 * A round is thrown away while the code gets warm, then size.rounds are measured. In a round each measure's call goes to
 * one tree after the other, `calls` times; a tree's sample is the median of its calls. call() returns the milliseconds of
 * what it times, and throws when the tree did not do it; before() runs once ahead of the trees' calls, untimed.
 * @param {{row:string, calls:number, before?:()=>void, call:(arm:object)=>Promise<number>}[]} measures
 */
async function inRounds(arms, { size, times }, measures) {
  const samples = Object.fromEntries(measures.map((m) => [m.row, Object.fromEntries(arms.map((arm) => [arm.name, []]))]));
  for (let round = 0; round <= size.rounds; round += 1) {
    for (const m of measures) {
      const took = arms.map(() => []);
      for (let i = 0; i < m.calls * times; i += 1) {
        m.before?.();
        for (const [k, arm] of arms.entries()) took[k].push(await m.call(arm));
      }
      if (round > 0) for (const [k, arm] of arms.entries()) samples[m.row][arm.name].push(median(took[k]));
    }
  }
  return samples;
}

/** An index of a tree over made-up sessions, with a desk that only reads the state folder. */
async function indexOf(arm, root, home) {
  const [{ Index }, { State }, { Desk }] = [await arm.load('store/index.js'), await arm.load('store/state.js'), await arm.load('store/desk.js')];
  const state = new State(home);
  return new Index({ roots: [root], state, desk: new Desk({ state, readOnly: true }) });
}

/** The long sessions, written with the older tree's desk, and a state folder of its own for each tree. */
async function longFor(arms, { dir, size, posix }) {
  const older = arms.find((arm) => arm.name === 'a');
  const fleet = plantLong(dir, { ...size, posix }, { ...await older.load('store/state.js'), ...await older.load('store/desk.js') });
  for (const arm of arms) { arm.home = `${fleet.home}-${arm.name}`; fs.cpSync(fleet.home, arm.home, { recursive: true }); }
  return fleet;
}

// ── what a call left, looked at untimed

const failed = (arm, why) => new Error(`--${sideOf(arm.name)} ${why}`);

/** Throws unless the index read these `count` sessions whole and sums each of them up: it lists one it could not with an `error`. */
function readAll(arm, count, { sessions } = arm.index.overview()) {
  const odd = sessions.find((s) => s.error);
  if (odd) throw failed(arm, `could not read a session: ${odd.error}`);
  if (sessions.length !== count) throw failed(arm, `lists ${sessions.length} sessions of ${count}`);
  const { recordErrors, badLines } = arm.index.health();
  if (recordErrors + badLines) throw failed(arm, `lost ${recordErrors + badLines} records of its sessions`);
}

/** Throws unless this is the whole detail of the session that moved. */
function readWhole(arm, id, detail) {
  if (detail?.id !== id) throw failed(arm, 'gave no detail of the session that moved');
  const why = detail.error ?? detail.firstError;
  if (why) throw failed(arm, `could not read the session that moved: ${why}`);
}

/**
 * Follows what a watch or a cockpit reads and says. Returns looked(id), to be called after each look: it throws unless the
 * look read the detail of the session that moved, or when it wrote the line that says a look failed (`key`, its words).
 */
async function follow(arm, out, key) {
  const [{ Index }, { t }] = [await arm.load('store/index.js'), await arm.load('../web/js/i18n.js')];
  const said = t(key, {}).trim();
  if (said === key) throw failed(arm, `has no words for ${key}`);
  const { detail } = Index.prototype;
  const given = new Map();
  Index.prototype.detail = async function kept(id, ...more) {
    arm.index = this;
    const d = await detail.call(this, id, ...more);
    given.set(id, d);
    return d;
  };
  out.take();
  return (id) => {
    const line = out.take().split('\r\n').find((l) => l.includes(said));
    if (line) throw failed(arm, `said ${line.slice(line.indexOf(said))}`);
    readWhole(arm, id, given.get(id));
    given.clear();
  };
}

const PROBES = {
  async index(arms, job) {
    return inRounds(arms, job, [
      { row: 'scan', calls: job.size.scans, call: async (arm) => {
        arm.index = null;
        arm.index = await indexOf(arm, job.root, path.join(job.dir, 'state'));
        globalThis.gc();
        return timed(() => arm.index.scan());
      } },
      { row: 'overview', calls: job.size.overviews, call: async (arm) => {
        let given;
        const ms = await timed(() => { given = arm.index.overview(); JSON.stringify(given); });
        readAll(arm, job.size.sessions, given);
        return ms;
      } },
    ]);
  },
  async open(arms, job) {
    const fleet = await longFor(arms, job);
    for (const arm of arms) {
      arm.index = await indexOf(arm, fleet.root, arm.home);
      arm.liteOf = (await arm.load('core/flow.js')).liteOf;
      await arm.index.scan();
    }
    let id = null;
    return inRounds(arms, job, [{ row: 'open', calls: job.size.opens, before: () => { id = fleet.grow(); }, call: async (arm) => {
      await arm.index.scan();
      let given;
      const ms = await timed(async () => { given = await arm.index.detail(id); JSON.stringify(arm.liteOf(given)); });
      readWhole(arm, id, given);
      return ms;
    } }]);
  },
  async watch(arms, job) {
    const fleet = await longFor(arms, job);
    for (const arm of arms) {
      const { runWatch } = await arm.load('cli/watch.js');
      // The watch looks on a clock of its own: its callback is kept instead of set, and called by hand below. One started
      // anew for each look would be timed reading every transcript from its start.
      const clocks = [];
      const real = globalThis.setInterval;
      const out = terminal();
      globalThis.setInterval = (fn) => { clocks.push(fn); return { ref() {}, unref() {} }; };
      try { arm.watch = await runWatch({ all: true, root: [fleet.root], home: arm.home, out, bell: false }); } finally { globalThis.setInterval = real; }
      if (clocks.length !== 1) throw new Error(`runWatch set ${clocks.length} clocks, not one`);
      [arm.look] = clocks;
      arm.looked = await follow(arm, out, 'w.error');
    }
    let id = null;
    const samples = await inRounds(arms, job, [{ row: 'watch', calls: job.size.looks, before: () => { id = fleet.grow(); }, call: async (arm) => {
      // The screen draws in the next turn of the loop: waited for, or the look of the tree after this one would be timed
      // with it.
      const ms = await timed(async () => { await arm.look(); await nextTurn(); });
      arm.looked(id);
      return ms;
    } }]);
    for (const arm of arms) { readAll(arm, job.size.long); await arm.watch.stop(); }
    return samples;
  },
  async cockpit(arms, job) {
    const fleet = await longFor(arms, job);
    for (const arm of arms) {
      const { runCockpit } = await arm.load('cli/cockpit/app.js');
      const out = terminal();
      arm.cockpit = await runCockpit({ port: 0, tickMs: 0, env: {}, root: [fleet.root], home: arm.home, out, inp: keyboard() });
      arm.looked = await follow(arm, out, 'ck.error');
    }
    let id = null;
    const samples = await inRounds(arms, job, [{ row: 'cockpit', calls: job.size.draws, before: () => { id = fleet.grow(); }, call: async (arm) => {
      // A cockpit draws from its tower's index, which reads the new line on a clock of its own, once a second: read here
      // first, untimed. Without it nearly every refresh would find that no session moved, and read none.
      await arm.cockpit.tower.index.scan();
      const ms = await timed(async () => {
        await arm.cockpit.refresh();
        arm.cockpit.redraw();
        await arm.cockpit.settle();
      });
      arm.looked(id);
      return ms;
    } }]);
    for (const arm of arms) { readAll(arm, job.size.long); await arm.cockpit.stop(); }
    return samples;
  },
  async agents(arms, job) {
    const fleet = plantAgents(job.dir, { ...job.size, posix: job.posix });
    for (const arm of arms) { arm.index = await indexOf(arm, fleet.root, fleet.home); await arm.index.scan(); }
    return inRounds(arms, job, [{ row: 'agents', calls: job.size.rebuilds, before: fleet.grow, call: async (arm) => {
      await arm.index.scan();
      let given;
      const ms = await timed(() => { given = arm.index.overview(); });
      readAll(arm, 1, given);
      // Its row counts the subagents the session's own records name, whether or not their transcripts were read.
      const [{ agents }] = arm.index.entries.values();
      if (agents.size !== job.size.agents) throw failed(arm, `read ${agents.size} subagents of ${job.size.agents}`);
      return ms;
    } }]);
  },
  /** One tree alone: megabytes, not milliseconds. */
  async memory([arm], job) {
    arm.index = await indexOf(arm, job.root, path.join(job.dir, 'state'));
    await arm.index.scan();
    arm.index.overview();
    globalThis.gc();
    globalThis.gc();
    const { heapUsed, external } = process.memoryUsage();
    readAll(arm, job.size.sessions);
    return { memory: { [arm.name]: [(heapUsed + external) / 2 ** 20] } };
  },
};

/** The child's side: measures one group and prints the samples as its last line. */
async function probe(job) {
  const arms = job.arms.map(([name, tree]) => ({ name, load: (file) => import(pathToFileURL(path.join(tree, 'src', file)).href) }));
  let samples;
  try { samples = await PROBES[job.group](arms, job); } catch (err) { console.error(err?.stack ?? err); process.exit(1); }
  await new Promise((done) => { process.stdout.write(`\n${JSON.stringify(samples)}\n`, done); });
  process.exit(0);
}

// ── one run: the copies, the scratch folder and the children ─────────────────────────────────────

const sleep = (t) => new Promise((r) => { setTimeout(r, t); });
/** The arms, begun with another one each time. */
const turned = (by) => ARMS.map((_, i) => ARMS[(i + by) % ARMS.length]);
const noSamples = () => Object.fromEntries(ARMS.map((arm) => [arm, []]));

/**
 * What a program that failed said of it, in few words: the last line that names an error, from its beginning, and the two
 * after it. Node puts the source line before an error, and a long stack after it. Without such a line, the end.
 * @param {string} said its stderr
 */
export function reasonOf(said) {
  const lines = said.trim().split(/\r?\n/);
  const at = lines.findLastIndex((l) => /^(?:[\w$]*(?:Error|Exception)|FATAL ERROR)\b/.test(l));
  return at === -1 ? said.trim().slice(-600) : lines.slice(at, at + 3).join('\n').slice(0, 600);
}

class Run {
  constructor(size, { times, posix }) {
    this.size = size;
    this.times = times;
    this.posix = posix;
    this.scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-compare-'));
    this.children = new Set();
    this.over = false;
  }

  folder(...names) { const dir = path.join(this.scratch, ...names); fs.mkdirSync(dir, { recursive: true }); return dir; }

  /**
   * Each arm runs a copy of its own: from one folder two arms would share the modules one process loads. The commit of each
   * tree is read here too: its folder may move on while the copies are measured.
   */
  copy(trees) {
    this.dirs = Object.fromEntries(['home', 'appdata', 'local', 'tmp', 'claude', 'work'].map((d) => [d, this.folder(d)]));
    this.trees = {};
    for (const tree of Object.values(trees)) tree.commit = commitOf(tree.root);
    for (const arm of ARMS) {
      this.trees[arm] = this.folder('trees', arm);
      for (const name of COPIED) fs.cpSync(path.join(trees[sideOf(arm)].root, name), path.join(this.trees[arm], name), { recursive: true });
    }
  }

  /** Starts a program in the scratch environment. It is kept until its end is seen. */
  start(cmd, args, home, o = {}) {
    if (this.over) throw new Error('stopped');
    const child = spawn(cmd === 'node' ? process.execPath : cmd, args, { env: scratchEnv(this.dirs, home), cwd: this.dirs.work, windowsHide: true, ...o });
    this.children.add(child);
    child.on('error', () => this.children.delete(child));
    child.on('exit', () => this.children.delete(child));
    return child;
  }

  /** Runs a program to its end. @returns {Promise<{ms:number, out:string}>} rejects on any end but 0 */
  ran(cmd, args, home, { input = '', within = SPAWN_MS } = {}) {
    return new Promise((resolve, reject) => {
      const t0 = performance.now();
      const child = this.start(cmd, args, home, { stdio: ['pipe', 'pipe', 'pipe'] });
      const said = { out: '', err: '' };
      child.stdout.setEncoding('utf8').on('data', (d) => { said.out += d; });
      child.stderr.setEncoding('utf8').on('data', (d) => { said.err += d; });
      const timer = setTimeout(() => stopTree(child, { hard: true }), within);
      child.on('error', reject);
      child.on('close', (code, signal) => {
        const took = performance.now() - t0;
        clearTimeout(timer);
        if (code === 0) resolve({ ms: took, out: said.out });
        else reject(new Error([`it ended with ${code ?? signal}`, reasonOf(said.err)].filter(Boolean).join(': ')));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  /** Nothing more is started, and what runs is stopped: whoever waits for it fails, and the run ends as any other. */
  stop() { this.over = true; return this.stopChildren(); }

  /** Stops what still runs and waits until each end was seen: Windows deletes no file a process holds open. */
  async stopChildren() {
    for (const [hard, within] of [[false, 5000], [true, 2000]]) {
      const left = [...this.children];
      if (!left.length) return;
      const ends = left.map((child) => new Promise((r) => { child.once('exit', r); }));
      for (const child of left) stopTree(child, { hard });
      await Promise.race([Promise.all(ends), sleep(within)]);
    }
  }

  /** @returns {Promise<boolean>} whether the scratch folder is gone */
  async close({ keep }) {
    await this.stop();
    if (keep) return false;
    try { fs.rmSync(this.scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); return true; } catch { return false; }
  }

  /**
   * Samples of a started program: each a median over `spawns` starts, the arms taking turns start by start.
   * @param {(arm:string, out:string)=>void} [worked] given what each start printed: throws when it did not do its work
   */
  async spawned(row, of, worked = () => {}) {
    const samples = noSamples();
    const start = async (arm) => { const { ms, out } = await this.ran(...of(arm)); worked(arm, out); return ms; };
    for (const arm of ARMS) await start(arm);                // the first start of a copy reads it from the disk: not counted
    for (let round = 0; round < this.size.turnsOfArms * this.size.rounds; round += 1) {
      const took = noSamples();
      for (let i = 0; i < this.size.spawns * this.times; i += 1) for (const arm of turned(i)) took[arm].push(await start(arm));
      for (const arm of ARMS) samples[arm].push(median(took[arm]));
    }
    return { [row]: samples };
  }

  /** Samples of a group a probe measures: one probe after the other, each with another arm first. */
  async probed(group, { root = null } = {}) {
    const all = {};
    for (let k = 0; k < this.size.turnsOfArms; k += 1) this.gather(all, await this.probe(group, turned(k), { root, dir: this.folder(`${group}-${k}`) }));
    return all;
  }

  async probe(group, arms, job) {
    const given = JSON.stringify({ group, arms: arms.map((arm) => [arm, this.trees[arm]]), size: this.size, times: this.times, posix: this.posix, ...job });
    const { out } = await this.ran('node', ['--expose-gc', SELF, '--probe', given], this.folder('state'), { within: PROBE_MS });
    return JSON.parse(out.trimEnd().split('\n').at(-1));
  }

  gather(all, more) {
    for (const [row, arms] of Object.entries(more)) for (const [arm, values] of Object.entries(arms)) (all[row] ??= noSamples())[arm].push(...values);
  }

  /** The hook of a tree whose label starts so, as its manifest gives it, and its input. */
  hookCase(arm, label) {
    const found = casesOf(hooksOf(manifestsOf(this.trees[arm]))).find((c) => c.label.startsWith(label));
    if (!found) throw new Error(`--${sideOf(arm)} registers no "${label}"`);
    return found;
  }

  /** The session the started programs are told of. */
  session(id = idOf(0)) {
    const s = new FakeSession({ id, cwd: this.dirs.work, start: Date.now() - 10 * TURN_MS });
    for (let n = 0; n < 5; n += 1) turn(s, n);
    writeTree(this.dirs.claude, [s]);
    return { s, transcript: fileOf(this.dirs.claude, s) };
  }

  /** A hook of each tree, told of one made-up session: `start(arm, home)` is what spawned() starts. */
  hook(label) {
    const cases = Object.fromEntries(ARMS.map((arm) => [arm, this.hookCase(arm, label)]));
    const { s, transcript } = this.session(cases.a.input({}).session_id);
    const input = (arm) => JSON.stringify(cases[arm].input({ transcript, cwd: this.dirs.work }));
    return { id: s.id, start: (arm, home) => [cases[arm].cmd, cases[arm].args, home, { input: input(arm) }] };
  }

  async hooks(row, { id, start }, homeOf) {
    const samples = await this.spawned(row, (arm) => start(arm, homeOf(arm)));
    // A hook always ends with 0: what went wrong in it is in its log, and what it did first is a line of the session's events.
    for (const arm of ARMS) {
      if (fs.existsSync(path.join(homeOf(arm), 'hook-errors.log'))) throw new Error(`the hook of --${sideOf(arm)} logged an error`);
      if (!fs.existsSync(path.join(homeOf(arm), 'events', `${id}.jsonl`))) throw new Error(`the hook of --${sideOf(arm)} left no line of its session`);
    }
    return samples;
  }

  /**
   * Throws unless a tree's hook asks its tower and the tower answers it about the session: a hook that could not ask says
   * nothing of it. Seen on one more start, untimed, through a relay that stands before the tower.
   */
  async asked(arm, { start }, home) {
    const tower = JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
    let answer = null;
    const relay = http.createServer((req, res) => {
      const to = { agent: new http.Agent(), host: '127.0.0.1', port: tower.port, method: req.method, path: req.url, headers: req.headers };
      answer = new Promise((got, no) => { req.pipe(http.request(to, got).on('error', no)); }).then(async (got) => {
        let body = '';
        for await (const part of got.setEncoding('utf8')) body += part;
        res.writeHead(got.statusCode, { 'content-type': 'application/json' }).end(body);
        return { status: got.statusCode, body };
      });
      answer.catch(() => res.destroy());
    });
    await new Promise((r) => { relay.listen(0, '127.0.0.1', r); });
    try {
      const beside = this.folder(`relay-${arm}`);
      fs.writeFileSync(path.join(beside, 'tower.json'), JSON.stringify({ ...tower, port: relay.address().port }));
      await this.ran(...start(arm, beside));
      if (!answer) throw new Error(`the hook of --${sideOf(arm)} asked no tower`);
      const { status, body } = await answer;
      // A tower that does not know the session answers the short way: without `control`, which says whether to stop.
      if (status !== 200 || !JSON.parse(body).control) throw new Error(`the tower of --${sideOf(arm)} answered its hook with ${status} ${body.slice(0, 200)}`);
    } finally { relay.close(); relay.closeAllConnections(); }
    // Hooks that waited in vain leave a mark, and those after them ask nothing for a while: fast starts among the timed ones.
    const mark = path.join(home, 'tower-unanswered.json');
    if (fs.existsSync(mark) && JSON.parse(fs.readFileSync(mark, 'utf8')).cause !== 'once') throw new Error(`hooks of --${sideOf(arm)} gave up on their tower for a while: it did not answer in time`);
  }

  async tower(arm, home) {
    const args = [path.join(this.trees[arm], 'bin', 'centaur.js'), 'tower', '--port', '0', '--home', home, '--root', this.dirs.claude];
    const child = this.start('node', args, home, { stdio: 'ignore', detached: process.platform !== 'win32' });
    const until = Date.now() + TOWER_MS;
    while (!fs.existsSync(path.join(home, 'glance.json'))) {
      if (!this.children.has(child)) throw new Error(`the tower of --${sideOf(arm)} ended before it wrote its glance.json`);
      if (Date.now() > until) throw new Error(`the tower of --${sideOf(arm)} wrote no glance.json within ${TOWER_MS / 1000} s`);
      await sleep(100);
    }
    return child;
  }
}

/** How each group is measured: its rows' samples, {[row]: {a, b, head}}. */
const MEASURE = {
  hook: (run) => run.hooks('hook', run.hook('hook PreToolUse, Bash, no rule'), (arm) => run.folder(`hook-${arm}`)),
  async ask(run) {
    const homeOf = (arm) => run.folder(`ask-${arm}`);
    const towers = [];
    const hook = run.hook('hook UserPromptSubmit');            // its session is there before the towers: each knows it from its first scan
    try {
      for (const arm of ARMS) towers.push(await run.tower(arm, homeOf(arm)));
      const samples = await run.hooks('ask', hook, homeOf);
      if (!towers.every((t) => run.children.has(t))) throw new Error('a tower ended while its hooks were timed');
      for (const arm of ARMS) await run.asked(arm, hook, homeOf(arm));
      return samples;
    } finally { await run.stopChildren(); }          // also after a failure: nothing runs beside the next group
  },
  status(run) {
    const { s, transcript } = run.session();
    const given = statusLineInput(s, { transcriptPath: transcript });
    const [input, homeOf] = [JSON.stringify(given), (arm) => run.folder(`status-${arm}`)];
    return run.spawned('status', (arm) => ['node', [path.join(run.trees[arm], 'bin', 'centaur.js'), 'statusline'], homeOf(arm), { input }], (arm, out) => {
      // It always ends with 0 and prints a line: its error, when it failed. Its own line names the session.
      if (!out.includes(given.session_name)) throw new Error(`the status line of --${sideOf(arm)} does not name its session: ${out.trim()}`);
      if (!fs.existsSync(path.join(homeOf(arm), 'sessions', s.id, 'intake.json'))) throw new Error(`the status line of --${sideOf(arm)} kept nothing of what it was told`);
    });
  },
  index(run) {
    const root = run.folder('fleet');
    plantFleet(root, run.size.sessions, run.size.turns, run.posix);
    return run.probed('index', { root });
  },
  open: (run) => run.probed('open'),
  watch: (run) => run.probed('watch'),
  cockpit: (run) => run.probed('cockpit'),
  agents: (run) => run.probed('agents'),
  async memory(run) {
    const root = run.folder('heavy');
    plantFleet(root, run.size.sessions, run.size.heavyTurns, run.posix);
    const all = {};
    for (const arm of ARMS) run.gather(all, await run.probe('memory', [arm], { root, dir: run.folder('memory') }));
    return all;
  },
};

// ── main ─────────────────────────────────────────────────────────────────────────────────────────

/** The comment this file opens with, as --help prints it. */
function helpText() {
  const lines = fs.readFileSync(SELF, 'utf8').split('\n').slice(1);
  return lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '').trimEnd()).join('\n');
}

/** @returns {Promise<0|1|2>} the exit code */
export async function main(argv = process.argv.slice(2), io = { log: (s) => console.log(s), err: (s) => console.error(s) }, size = FULL) {
  const o = parseArgs(argv);
  if (o.help) { io.log(helpText()); return 0; }
  if (o.problem) { io.err(`compare-trees: ${o.problem} (see --help)`); return 2; }
  const trees = {};
  for (const side of ['base', 'head']) {
    trees[side] = treeOf(o[side]);
    const { root, problem } = trees[side];
    const missing = COPIED.filter((name) => !fs.existsSync(path.join(root, name)));
    const wrong = problem?.replace('--tree', `--${side}`) ?? (missing.length ? `--${side}: not a centaur-tower folder (it has no ${missing.join(' or ')})` : null);
    if (wrong) { io.err(`compare-trees: ${wrong}`); return 2; }
  }
  const samples = {};
  const run = new Run(size, o);
  let stopped = null;
  const onSignal = (signal) => { stopped = signal; run.stop(); };
  for (const signal of STOP_SIGNALS) process.once(signal, onSignal);
  try {
    run.copy(trees);
    for (const group of o.only) {
      const t0 = performance.now();
      try { Object.assign(samples, await MEASURE[group](run)); } catch (err) {
        if (stopped) break;
        io.err(`compare-trees: ${group} was not measured: ${String(err?.message ?? err).replaceAll(run.scratch, '<scratch>')}`);
      }
      io.err(`  ${group}: ${Math.round((performance.now() - t0) / 1000)} s`);
    }
  } finally {
    const gone = await run.close(o);
    for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
    if (!gone) io.err(`compare-trees: ${o.keep ? 'kept' : 'could not delete'} the scratch folder ${run.scratch}`);
  }
  if (stopped) process.exit(128 + os.constants.signals[stopped]);
  const results = ROWS.filter((r) => o.only.includes(r.group)).map((r) => verdictOf(r, samples[r.id] ?? { a: [], b: [], head: [] }));
  const [base, head] = [trees.base, trees.head].map((t) => ({ version: t.version, commit: t.commit }));
  const report = { kit: KIT, base, head, machine: machineOf(), posix: o.posix, results };
  if (o.json) io.log(JSON.stringify({ ...report, samples }, null, 2));
  else {
    const named = (t) => `centaur-tower ${t.version ?? '?'}${t.commit ? ` (${t.commit})` : ''}`;
    io.log(pasteBlock({ ...report, title: 'the speed of two trees', version: head.version, commit: head.commit,
      notes: [`base: ${named(base)} · head: ${named(head)} · --times ${o.times}${o.posix ? ' · --posix' : ''}`], body: tableOf(results) }));
  }
  return exitCodeOf(results);
}

if (startedItself(import.meta.url)) {
  if (process.argv[2] === '--probe') await probe(JSON.parse(process.argv[3]));
  else process.exitCode = await main();
}
