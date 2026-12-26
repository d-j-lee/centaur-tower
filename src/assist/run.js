// One run of the assisting session (D43): what it is sent, how it is started, and how it ends.
//
// What it is sent is a digest (src/core/digest.js) of a session read through an index of its own that masks the text
// it keeps before it cuts it — as the snapshot reads one (I7) — and the human previews exactly those bytes. It is
// started as `claude -p` with a fixed argument list (assistArgv): no tools, no MCP servers, no slash commands, one
// turn, a budget, no transcript, a session id of its own, and the system prompt in a file in a directory of its own.
// Everything a transcript or a person wrote goes on stdin, never on the command line. It ends in one of a few ways,
// each named, and leaves nothing behind: its directory, the state a hook made for its session id, and the process
// itself. A stop of the tower or of `centaur brief` (killAll) does that at once, synchronously, and keeps a "stopped"
// record; what a process killed outright could not remove, the next run removes (its owner's pid file says it is gone,
// judged as the run lock judges its holder: a reused pid is not the owner, and an owner in another pid namespace is
// never taken for gone).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn as nodeSpawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Index, pidAlive, procStartOf as startOfPid, pidNamespace as namespaceHere } from '../store/index.js';
import { readOwnFile, decodeText } from '../store/state.js';
import { claudeRoot } from '../store/paths.js';
import { ownerHere, judgeOwner } from '../store/assistlog.js';
import { stopTree } from '../store/proc.js';
import { redact, redactDeep } from '../core/redact.js';
import { digestOf, ASK_MAX } from '../core/digest.js';
import { folderNames } from '../core/partition.js';
import { credentialNames } from '../core/pilot/env.js';

const PROMPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prompts');
const SETTING_SOURCES = Object.freeze(['user', 'user,project', 'local']);
const MODEL = /^[A-Za-z0-9.[\]_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** After SIGTERM, this long before SIGKILL. */
export const GRACE_MS = 5000;
/** How long a run given `timeoutSec` lasts at most, however it ends: its limit, then the grace before it is killed. */
export const runLastsMs = (timeoutSec) => timeoutSec * 1000 + GRACE_MS;
const OUT_MAX = 4 * 1024 * 1024;
const ERR_KEEP = 4096;
const HEAD_MAX = 300;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * The command line, and nothing else ever goes on it: constants and three values the policy reader already checked,
 * checked again here. A value that is not what it should be stops the run before anything starts.
 * @param {{policy:{model:string, maxUsdPerRun:number, settingSources:string}, sessionUuid:string}} o
 */
export function assistArgv({ policy, sessionUuid }) {
  const usd = policy?.maxUsdPerRun;
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0.01 || usd > 10) throw new TypeError('assist.maxUsdPerRun must be a number from 0.01 to 10');
  if (!SETTING_SOURCES.includes(policy?.settingSources)) throw new TypeError(`assist.settingSources must be one of ${SETTING_SOURCES.join(', ')}`);
  const model = policy?.model ?? '';
  if (typeof model !== 'string' || (model !== '' && !MODEL.test(model))) throw new TypeError('assist.model must be empty or up to 64 letters, digits and . [ ] _ -');
  if (typeof sessionUuid !== 'string' || !UUID.test(sessionUuid)) throw new TypeError('the session id of a run must be a lowercase UUID');
  return [
    '-p', '--output-format', 'json', '--no-session-persistence', '--max-turns', '1', '--tools', '', '--strict-mcp-config', '--disable-slash-commands',
    '--permission-prompts', 'none', '--setting-sources', policy.settingSources, '--max-budget-usd', String(Math.round(usd * 100) / 100),
    '--session-id', sessionUuid, '--system-prompt-file', 'system.md',
    ...(model ? ['--model', model] : []),
  ];
}

/**
 * How a located `claude` is started. A Windows .cmd runs only through cmd.exe (Node refuses it otherwise since 20.12.2),
 * which reads one command line: an empty argument would vanish and one with a comma would split, so each such argument
 * is quoted. No argument holds a quote or a percent sign (assistArgv), so nothing in one is read by cmd.exe. The line
 * is built here, whole, and goes to the shell with no argument list (Node 24 deprecates the list with shell: true, DEP0190).
 * @returns {{file:string, args?:string[], shell:boolean}} file: the program, or the whole line when shell is true
 */
export function commandFor(claude, argv) {
  if (claude.kind === 'cmd') return { file: [`"${claude.file}"`, ...argv.map((a) => (a === '' || /[\s,;=&|<>^()]/.test(a) ? `"${a}"` : a))].join(' '), shell: true };
  return { file: claude.file, args: argv, shell: false };
}

// The children going now, and the runs (assistOnce) they belong to. A stop ends them all at once, however the tower
// or `centaur brief` ends; the 'exit' hook covers a process.exit nobody stopped them before.
const live = new Set();
const onces = new Set();
let hooked = false;
const hookExit = () => { if (!hooked) { hooked = true; process.once('exit', killAll); } };
/** How many runs are going. */
export const liveRuns = () => live.size;
/**
 * Ends every run at once (the tower or `centaur brief` is stopping), synchronously: each child is killed, then each
 * run's directory, its pid file and the state a hook made under its id are removed, and its "stopped" record is kept.
 */
export function killAll() {
  for (const r of [...live]) r.end('stopped');
  for (const o of [...onces]) o.abandon();
}
/** What AbortController.abort(STOPPED) means to a run: it was stopped from outside (a signal), not by the human's key. */
export const STOPPED = 'stopped';

// The whole tree: on Windows cmd.exe, the shim's node and anything it started; elsewhere the process group the run
// was started in, the shell a .cmd-style start used and its child alike.
const terminate = (child, platform, hard) => stopTree(child, { platform, hard });

const fail = (error, stderrHead = '') => ({ ok: false, text: '', costUsd: null, model: null, error, stderrHead });
// What stderr says, as it may be shown: masked before it is cut, no escape sequence and no control character left.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
function safeHead(text) {
  const plain = redact(String(text ?? '')).replace(ANSI, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return plain.length > HEAD_MAX ? `${plain.slice(0, HEAD_MAX - 1)}…` : plain;
}
/** The model id the answer came from: of those its usage lists, the one that cost most. */
function modelOf(j) {
  const usage = j?.modelUsage && typeof j.modelUsage === 'object' ? Object.entries(j.modelUsage) : [];
  const cost = (v) => (typeof v?.costUSD === 'number' ? v.costUSD : 0);
  const best = usage.sort((a, b) => cost(b[1]) - cost(a[1]))[0]?.[0] ?? (typeof j?.model === 'string' ? j.model : null);
  return typeof best === 'string' && best.length <= 80 ? redact(best) : null;
}

/** What the JSON on stdout says, of which only result, total_cost_usd, is_error (and subtype) and the model id are read. */
function interpret(code, stdout, stderr) {
  const stderrHead = safeHead(stderr);
  let j = null;
  try { j = JSON.parse(stdout.trim()); } catch { j = null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return fail(code === 0 ? 'parse' : 'exit', stderrHead);
  const costUsd = typeof j.total_cost_usd === 'number' && Number.isFinite(j.total_cost_usd) ? j.total_cost_usd : null;
  const model = modelOf(j);
  const text = typeof j.result === 'string' ? j.result : '';
  const out = { text, costUsd, model, stderrHead };
  if (/budget/i.test(String(j.subtype ?? ''))) return { ok: false, ...out, error: 'budget' };
  if (j.is_error === true) return { ok: false, ...out, error: 'is_error' };
  if (code !== 0) return { ok: false, ...out, error: 'exit' };
  if (typeof j.result !== 'string') return { ok: false, ...out, error: 'parse' };
  return { ok: true, ...out, error: null, stderrHead: '' };
}

/**
 * Starts `claude` once and waits for it.
 * @param {{stdin:string, policy:object, claude:{file:string, kind:string}, cwd:string, sessionUuid:string, spawn?:Function,
 *          timeoutMs?:number, signal?:AbortSignal, env?:object, graceMs?:number, platform?:string}} o
 *   timeoutMs: defaults to policy.timeoutSec; signal: the human stopped it (`centaur brief`'s Ctrl+C: cancelled), or a
 *   signal from outside did (aborted with STOPPED: stopped)
 * @returns {Promise<{ok:boolean, text:string, costUsd:number|null, model:string|null, ms:number,
 *   error:null|'timeout'|'budget'|'exit'|'parse'|'is_error'|'cancelled'|'stopped', stderrHead:string}>}
 */
export function runAssist({ stdin, policy, claude, cwd, sessionUuid, spawn = nodeSpawn, timeoutMs, signal, env = process.env, graceMs = GRACE_MS, platform = process.platform }) {
  const argv = assistArgv({ policy, sessionUuid });
  const limit = timeoutMs ?? policy.timeoutSec * 1000;
  const t0 = Date.now();
  return new Promise((resolve) => {
    if (!claude?.file) { resolve({ ...fail('exit', 'claude was not found'), ms: 0 }); return; }
    const cmd = commandFor(claude, argv);
    const options = { cwd, env, shell: cmd.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32' };
    let child;
    try {
      child = cmd.args ? spawn(cmd.file, cmd.args, options) : spawn(cmd.file, options);
    } catch (err) { resolve({ ...fail('exit', safeHead(err?.message)), ms: Date.now() - t0 }); return; }
    let out = '';
    let err = '';
    let ended = null;
    let done = false;
    let hard = null;
    const run = {
      kill(now = false) {
        terminate(child, platform, now);
        if (!now) { hard ??= setTimeout(() => terminate(child, platform, true), graceMs); hard.unref?.(); }
      },
      /** Ends it now, whatever it was doing: killed outright, and it ends as `why` unless it had already ended. */
      end(why) { if (done) return; ended ??= why; terminate(child, platform, true); },
    };
    const stop = (why) => { if (ended || done) return; ended = why; run.kill(false); };
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer); clearTimeout(hard);
      signal?.removeEventListener?.('abort', onAbort);
      live.delete(run);
      resolve({ ...result, ms: Date.now() - t0 });
    };
    const onAbort = () => stop(signal?.reason === STOPPED ? 'stopped' : 'cancelled');
    const timer = setTimeout(() => stop('timeout'), limit);
    live.add(run);
    hookExit();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c) => { if (out.length < OUT_MAX) out += c; });
    child.stderr?.on('data', (c) => { if (err.length < ERR_KEEP) err += c; });
    child.stdin?.on('error', () => { /* it ended before reading all of it: the exit says why */ });
    child.stdin?.end(stdin);
    child.on('error', (e) => finish(fail('exit', safeHead(e?.message))));
    child.on('close', (code) => finish(ended ? fail(ended, safeHead(err)) : interpret(code, out, err)));
  });
}

/** What a run leaves while it goes, all of it removed when it ends: its directory, its pid file, and what a hook made under its id. */
function removeRun(home, uuid) {
  const base = path.join(home, 'assist');
  // The pid file goes last: a directory without one is a run whose clean-up was cut short, and the next run removes it.
  for (const gone of [path.join(base, `run-${uuid}`), path.join(home, 'sessions', uuid), path.join(home, 'events', `${uuid}.jsonl`), path.join(base, `run-${uuid}.pid`)]) {
    try { fs.rmSync(gone, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* still held (Windows): the next run removes it, its owner gone by then */ }
  }
}

/** A pid a process can have. 0 and -1 are not one: asked about, they answer for a process group, or every process. */
const isPid = (pid) => Number.isSafeInteger(pid) && pid > 0;

/**
 * The process a run belongs to, as its pid file beside the run's directory names it (ownerHere: pid, start, pid
 * namespace; a bare pid from before those were kept); null when it says nothing readable, or names a pid no process
 * can have (0, -1, digits past the safe integers) — an owner that cannot be judged alive, so its run is swept.
 */
function ownerOf(home, uuid) {
  try {
    const bytes = readOwnFile(path.join(home, 'assist', `run-${uuid}.pid`));
    const text = bytes ? decodeText(bytes).trim() : '';
    const rec = /^\d+$/.test(text) ? { pid: Number(text) } : JSON.parse(text);
    return rec && typeof rec === 'object' && isPid(rec.pid) ? rec : null;
  } catch { return null; }
}

/**
 * Removes what earlier runs left in <home>/assist when the process that started them is gone: killed outright (SIGKILL,
 * a crash, the machine) before it could clean up — no process has its pid, or the one that has it started at another
 * time. A run of a process still alive is left alone, and so is one whose owner is in another pid namespace (it cannot
 * be judged from here); a run of this pid that this process is not running is an earlier process's.
 * @param {{isAlive:Function, procStartOf:Function, pidNamespace:Function}} judge
 */
function sweep(home, judge) {
  let names = [];
  try { names = fs.readdirSync(path.join(home, 'assist')); } catch { return; }
  const uuids = new Set();
  for (const name of names) { const m = /^run-(.+?)(\.pid)?$/.exec(name); if (m && UUID.test(m[1])) uuids.add(m[1]); }
  const mine = new Set([...onces].map((o) => o.uuid));
  for (const uuid of uuids) {
    if (mine.has(uuid)) continue;
    const owner = ownerOf(home, uuid);
    const seen = owner === null ? 'gone' : judgeOwner(owner, judge);
    if (seen === 'foreign' || (seen === 'alive' && owner.pid !== process.pid)) continue;
    removeRun(home, uuid);
  }
}

/**
 * A run from start to clean-up: a directory of its own (0700, holding only system.md) under <home>/assist, with the pid
 * of the process that owns it in run-<uuid>.pid beside it; a session id of its own; the assisting session told which
 * state directory is in use (CENTAUR_HOME = home), so a hook in it writes where this run cleans up, and given the
 * configuration folder its preview named (a relative CLAUDE_CONFIG_DIR as its whole path). Afterwards neither
 * the directory, nor its pid file, nor the state a hook made under that id (sessions/<uuid>/, events/<uuid>.jsonl) is
 * left — after a stop (killAll) too, synchronously. Before it starts, it removes what runs of gone processes left.
 * @param {{home:string, stdin:string, system:string, policy:object, claude:object, env?:object, signal?:AbortSignal,
 *          timeoutMs?:number, graceMs?:number, spawn?:Function, platform?:string, isAlive?:(pid:number)=>boolean,
 *          procStartOf?:(pid:number)=>string|null, pidNamespace?:()=>string|null, keep?:(result:object)=>void}} o
 *   isAlive, procStartOf, pidNamespace: how the owner of a run is named and judged (the index's own by default)
 *   keep: called once, synchronously, with how the run ended — when it ends, or when a stop ends it ('stopped') —
 *   for the caller to keep its record (and let go of its lock). Not called when the run could not be set up (it throws).
 * @returns {Promise<{uuid:string, result:object}>}
 */
export async function assistOnce({ home, stdin, system, policy, claude, env = process.env, signal, timeoutMs, graceMs, spawn, platform, isAlive = pidAlive, procStartOf = startOfPid, pidNamespace = namespaceHere, keep = () => {} }) {
  const judge = { isAlive, procStartOf, pidNamespace };
  const uuid = crypto.randomUUID();
  const base = path.join(home, 'assist');
  const dir = path.join(base, `run-${uuid}`);
  const t0 = Date.now();
  let kept = false;
  const keepOnce = (result) => { if (kept) return; kept = true; keep(result); };
  const entry = {
    uuid, closed: false,
    // A stop: everything this run left goes now, and its record says so. Nothing here may throw (it runs on 'exit').
    abandon() {
      if (entry.closed) return;
      entry.closed = true;
      onces.delete(entry);
      removeRun(home, uuid);
      try { keepOnce({ ok: false, text: '', costUsd: null, model: null, ms: Date.now() - t0, error: 'stopped', stderrHead: '' }); } catch { /* kept when it can be */ }
    },
  };
  let result;
  try {
    fs.mkdirSync(base, { recursive: true, mode: DIR_MODE });
    sweep(home, judge);
    onces.add(entry);
    hookExit();
    fs.writeFileSync(path.join(base, `run-${uuid}.pid`), `${JSON.stringify(ownerHere(judge))}\n`, { mode: FILE_MODE, flag: 'wx' });
    fs.mkdirSync(dir, { mode: DIR_MODE });
    try { fs.chmodSync(dir, DIR_MODE); } catch { /* Windows: no modes */ }
    fs.writeFileSync(path.join(dir, 'system.md'), system, { mode: FILE_MODE, flag: 'wx' });
    const childEnv = { ...(env ?? process.env), CENTAUR_HOME: path.resolve(home) };
    // It starts in `dir`: a CLAUDE_CONFIG_DIR that would be another folder from there is given as the one it is from here.
    const configDir = (env ?? process.env).CLAUDE_CONFIG_DIR;
    if (configDir && path.resolve(dir, configDir) !== path.resolve(configDir)) childEnv.CLAUDE_CONFIG_DIR = path.resolve(configDir);
    result = await runAssist({ stdin, policy, claude, cwd: dir, sessionUuid: uuid, env: childEnv, signal, timeoutMs, graceMs, spawn, platform });
  } finally {
    onces.delete(entry);
    if (!entry.closed) { entry.closed = true; removeRun(home, uuid); }
  }
  keepOnce(result);
  return { uuid, result };
}

// ── what a run is sent ─────────────────────────────────────────────────────────

/** Masks as the snapshot does with --redact-emails: every string of a value, its keys too, mail addresses (and whatever has their user@host shape) included, for everyone, the autopilot on or off (D114). */
const mask = (value) => redactDeep(value, { emails: true });

/**
 * The desk as a masked index may see it: what it reads, and nothing it would do. Observing prompts and deliveries,
 * and sweeping, are the tower's own index's to do; a second reader must not do them again.
 */
function deskView(desk) {
  if (!desk) return undefined;
  return {
    readOnly: true,
    listDirectives: (id) => desk.listDirectives(id),
    pendingCount: (id) => (typeof desk.pendingCount === 'function' ? desk.pendingCount(id) : 0),
    northStar: (id) => desk.northStar(id),
    approvalsFor: (id) => desk.approvalsFor(id),
    pendingApprovals: () => desk.pendingApprovals(),
    recentApprovals: (n) => desk.recentApprovals(n),
    overviewApprovals: () => desk.overviewApprovals(),
    observeDelivered() {},
    observePrompts() {},
    sweep: () => [],
  };
}

/**
 * One session as a masked index of its own reads it (the text it keeps masked before it is cut), masked again whole.
 * `id` may be the start of one. Null when no session has it.
 * @param {{roots:string[], state:object, desk?:object, id:string, now?:()=>number, isAlive?:Function, procStartOf?:Function,
 *          pidNamespace?:Function, uptime?:Function|null, recentDays?:number}} o
 */
export async function maskedSession({ roots, state, desk, id, now, isAlive, procStartOf, pidNamespace, uptime, recentDays }) {
  const index = new Index({ roots, state, desk: deskView(desk), now, isAlive, procStartOf, pidNamespace, uptime, recentDays, mask });
  index.readRegistry();
  index.discover();
  const e = index.entries.get(id) ?? [...index.entries.values()].filter((x) => typeof id === 'string' && id && x.id.startsWith(id)).sort((a, b) => b.mtime - a.mtime)[0];
  if (!e) return null;
  for (const other of [...index.entries.keys()]) if (other !== e.id) index.entries.delete(other);
  e.stub = false;
  await index.refresh(e);
  return mask(await index.detail(e.id));
}

/** Every session as a masked index reads them, as the overview lists them. */
export async function maskedFleet({ roots, state, desk, now, isAlive, procStartOf, pidNamespace, uptime, recentDays }) {
  const index = new Index({ roots, state, desk: deskView(desk), now, isAlive, procStartOf, pidNamespace, uptime, recentDays, mask });
  await index.scan();
  const o = index.overview();
  return mask({ sessions: o.sessions, approvals: o.approvals });
}

/** The system prompt for a kind and a language, as it is copied into a run's directory. */
export function systemPrompt(kind, lang = 'ko') {
  return fs.readFileSync(path.join(PROMPTS, `${kind}.${lang === 'en' ? 'en' : 'ko'}.md`), 'utf8');
}

/**
 * What the configuration folder whose login a run started with `env` uses is called: CLAUDE_CONFIG_DIR's there, else
 * ~/.claude — whichever account the session it is sent belongs to, for a run is handed that folder (assistOnce) and no
 * other is chosen for it. Called as the accounts are (folderNames) among the folders read here (`roots`), each by its
 * whole path. Only its path is looked at: nothing in it is read, a login least of all.
 */
function loginFolder(env, roots) {
  const root = path.resolve(claudeRoot(env));
  return folderNames([...roots.map((r) => path.resolve(r)), root], { win: process.platform === 'win32' }).get(root);
}

/**
 * Of the credential and provider variables (CREDENTIAL_VARS, GROUND-TRUTH §8), those that change where a run's requests
 * go or what they carry: a gateway's address, a socket they go through, and headers added to each. The others choose what
 * a run signs in with, or may.
 */
const GATEWAY_VARS = Object.freeze(['ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_CUSTOM_HEADERS']);
/**
 * The variables Claude Code does not use alone, each with those it counts beside, any one of them (GROUND-TRUTH §8): a
 * provider's own key and the switches that choose that provider, the federation rule and the organization it signs in to,
 * and the gateway switch and the gateway's address. People set a provider's key for other tools too, so each is named
 * only beside one of its own. One set in a settings file is not seen here, as nothing a settings file sets is (GUIDE).
 */
const COUNTS_BESIDE = Object.freeze({
  AWS_BEARER_TOKEN_BEDROCK: ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_MANTLE'],
  ANTHROPIC_FOUNDRY_API_KEY: ['CLAUDE_CODE_USE_FOUNDRY'],
  ANTHROPIC_FOUNDRY_AUTH_TOKEN: ['CLAUDE_CODE_USE_FOUNDRY'],
  ANTHROPIC_AWS_API_KEY: ['CLAUDE_CODE_USE_ANTHROPIC_AWS'],
  ANTHROPIC_FEDERATION_RULE_ID: ['ANTHROPIC_ORGANIZATION_ID'],
  CLAUDE_CODE_USE_GATEWAY: ['ANTHROPIC_BASE_URL'],
});
/**
 * What says where a cloud provider's requests go, each with the switch that chooses that provider (GROUND-TRUTH §8): the
 * provider's own address, and for Foundry also the resource whose name Claude Code builds that address from (it takes one
 * of the two). A project or a workspace is no part of the host and a region only picks among the provider's own, so none
 * is here. That one of these alone is not used is inferred: the documentation gives each beside its switch and does not
 * say what it does without. They sign nothing in, so they are no credential variables.
 */
const PROVIDER_ENDPOINT = Object.freeze({
  ANTHROPIC_BEDROCK_BASE_URL: 'CLAUDE_CODE_USE_BEDROCK',
  ANTHROPIC_BEDROCK_MANTLE_BASE_URL: 'CLAUDE_CODE_USE_MANTLE',
  ANTHROPIC_VERTEX_BASE_URL: 'CLAUDE_CODE_USE_VERTEX',
  ANTHROPIC_FOUNDRY_BASE_URL: 'CLAUDE_CODE_USE_FOUNDRY',
  ANTHROPIC_FOUNDRY_RESOURCE: 'CLAUDE_CODE_USE_FOUNDRY',
  ANTHROPIC_AWS_BASE_URL: 'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  ANTHROPIC_GOOGLE_CLOUD_BASE_URL: 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
});
/**
 * The values that switch a provider off, in any letter case (GROUND-TRUTH §8). The documentation does not say whether
 * Claude Code reads one with blanks around it as off: taking it so is this code's choice.
 */
const OFF = Object.freeze(['0', 'false', 'no', 'off']);
/**
 * The variables set in `env` that a run may use before the folder's login, and those that change where its requests go or
 * what they carry, by name: an empty one is not set, nor is a switch whose value says off. The value is read here alone:
 * what a program is given goes by the name (core/pilot/env.js).
 * @returns {{credentials:string[], gateway:string[]}}
 */
function sendingVars(env) {
  const win = process.platform === 'win32';
  const off = (key, value) => (win ? key.toUpperCase() : key).startsWith('CLAUDE_CODE_USE_') && OFF.includes(value.trim().toLowerCase());
  const set = Object.fromEntries(Object.entries(env).filter(([key, value]) => value && !off(key, value)));
  const names = credentialNames(set, { platform: win ? 'win32' : 'linux' });
  // The organization and what says where a provider's requests go are no credential variables, so they are looked for by
  // their own names: without case on Windows.
  const held = Object.keys(set).map((key) => (win ? key.toUpperCase() : key));
  const counts = (name) => !Object.hasOwn(COUNTS_BESIDE, name) || COUNTS_BESIDE[name].some((other) => held.includes(other));
  const endpoints = Object.keys(PROVIDER_ENDPOINT).filter((name) => held.includes(name) && held.includes(PROVIDER_ENDPOINT[name]));
  return { credentials: names.filter((name) => !GATEWAY_VARS.includes(name) && counts(name)), gateway: [...names.filter((name) => GATEWAY_VARS.includes(name)), ...endpoints] };
}

/**
 * What a run would send, exactly: the digest with the ask after it, masked (the ask too), and the system prompt; and
 * where to: `folder`, what the configuration folder whose login it uses is called, `credentials`, the names of the
 * variables it may use before that login, and `gateway`, of those that change where its requests go or what they carry.
 * `sha` is SHA-256 of the stdin bytes (UTF-8): a run sends the preview that has it, and nothing else.
 * @param {{detail:object, kind:string, ask?:string, lang?:string, now:number, policy:object, memos?:object[], env?:object, roots?:string[]}} o
 *   env: the environment the run will be started with, as assistOnce takes it · roots: the configuration folders read here
 */
export function previewOf({ detail, kind, ask = '', lang = 'ko', now, policy, memos, env = process.env, roots = [] }) {
  const fence = crypto.randomBytes(6).toString('hex');
  // Masked whole, then cut: a value that runs across the cut is masked whole, and no piece of it is left.
  const asked = redact(String(ask ?? ''), { emails: true }).slice(0, ASK_MAX * 2);
  const d = digestOf(detail, { now, kind, ask: asked, fence, lang: lang === 'en' ? 'en' : 'ko', include: { memos } });
  const stdin = d.text;
  const run = runValues(policy);
  return {
    kind, lang: lang === 'en' ? 'en' : 'ko', stdin, system: systemPrompt(kind, lang), chars: stdin.length, masked: d.masked,
    sha: crypto.createHash('sha256').update(stdin, 'utf8').digest('hex'), markers: d.markers, basis: d.basis,
    folder: loginFolder(env, roots), ...sendingVars(env), run, model: run.model, maxUsd: run.maxUsdPerRun,
  };
}

/** What a run takes from the policy — every value that reaches its command line, and its time cap. A preview fixes them (I4). */
const RUN_KEYS = Object.freeze(['model', 'maxUsdPerRun', 'timeoutSec', 'settingSources']);
/** @returns {{model:string, maxUsdPerRun:number|null, timeoutSec:number|null, settingSources:string|null}} */
function runValues(policy) {
  return {
    model: typeof policy?.model === 'string' ? policy.model : '',
    maxUsdPerRun: policy?.maxUsdPerRun ?? null, timeoutSec: policy?.timeoutSec ?? null, settingSources: policy?.settingSources ?? null,
  };
}
/** The keys whose value the policy has now differs from what a preview showed: empty when the run is the one shown. */
export function changedSince(shown, policy) {
  const now = runValues(policy);
  return RUN_KEYS.filter((k) => now[k] !== shown?.[k]);
}
