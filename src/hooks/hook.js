// Hook runtime: what Claude Code runs on each hook event (`centaur hook <Event>`).
//
// Six jobs, in order of how much they may interfere with the session:
//   observe   append one telemetry line (always; never blocks, never fails the session)
//   ring      mark Windows Terminal's tab: working, waiting for the human, or nothing (src/hooks/signals.js, D45). It is
//             joined to the hook's answer, if there is one, and never changes it
//   inform    hand the session what the human left for it: directives, at the end of a turn the prompt they queued for
//             it (D35), and the goal they pinned where they switched that on (D105)
//   stop      end the turn at this point when the human stopped it from the tower (D85): asked at every point while
//             the tower runs, whatever the session's inbox says, within CONTROL_TIMEOUT_MS; no answer is no stop
//   brake     ask the human before a hard-to-undo command runs
//   answer    when the human turned it on (answer.*, D91): hold a question, a plan or Claude Code's own permission check for
//             the tower's answer, and write the answer from the tool input this hook was handed — the tower gives picks and
//             decisions only. Off, it is the stop check alone, as before
//
// Everything the human authored comes from the tower itself, over HTTP, never from files a session
// could have written: at the address it was started on when that is an IP literal, at loopback
// otherwise (towerOrigin).
//
// With no tower running the hooks record telemetry and nothing else but the tab's ring: the north star, directives and the
// gate do nothing then — nobody is there to pin the one, send the next or answer the last. A hook never reads the session's
// transcript.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { State, isSafeId, DEFAULT_CONFIG, appendOwnFile } from '../store/state.js';
import { centaurHome } from '../store/paths.js';
import { answerKindOf, isGatedTool } from '../core/hooktools.js';
import { sequenceFor, allowListed } from './signals.js';
// Loaded where they are used (D104), each by a quoted relative import() the hook closure follows
// (scripts/hook-closure.js): the gate's rules (src/core/gate.js, and the shell parser behind them) once a tower is known to
// run and the gate is on; the answer cards (src/core/answer.js) when answering is on or an approval is filed; the release
// guard's question test (src/core/release.js) and the wake's ids (src/core/wake.js) only with a tower. Every event pays
// only for what every event needs.

const POLL_MS = 25_000;
const POLL_GAP_MS = 500;            // the least time between two polls, when the tower answers one at once
const HTTP_TIMEOUT_MS = 4000;
/** How long a request that only asks whether to stop (or only reports a turn's end) waits for the tower (D85). */
const CONTROL_TIMEOUT_MS = 1500;
// What a stopped turn says, as one plain sentence each: words that read as system commands trip injection defences (hooks.md).
const STOP_REASON = '[Centaur Tower] The operator stopped this turn from the control tower.';
const STOP_DENY = 'Stopped in Centaur Tower: the operator stopped this turn. Do not retry this call; wait for the user.';
const MAX_GATE_SEC = 540;
const MAX_COMMAND_CHARS = 60_000;   // what the tower shows in full; a longer command is asked about in the terminal instead
const MAX_SEGMENT_CHARS = 4_000;

// The words an Interrupt input may carry (hooks.md "Interrupt", document grade); anything else is kept as null.
const INTERRUPT_SOURCES = new Set(['user', 'session', 'system']);
const INTERRUPT_REASONS = new Set(['stop', 'permission_denied', 'rewind', 'other']);
const INTERRUPT_VIAS = new Set(['terminal', 'client']);
const oneOf = (value, words) => (typeof value === 'string' && words.has(value) ? value : null);
/** A Notification's type, a plain word or nothing (rule 7: never a message that came in its place). */
const plainWord = (value) => (typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : null);
/** A permission mode as Claude Code names it ("default", "plan", "acceptEdits", …), or nothing (rule 7). */
const modeWord = (value) => (typeof value === 'string' && /^[A-Za-z]{1,20}$/.test(value) ? value : null);
/** The policy switch of each kind of answer (D91). */
const ANSWER_SWITCH = { question: 'questions', plan: 'plans', permission: 'permissions' };
/**
 * Which tower a hook's answer came from, as its record named it (D92): the pid and port as whole numbers, the address only
 * when it is an IP literal (what towerOrigin goes to; null is loopback), the run's nonce only when it is one. Never anything
 * else the record holds: anything local can write it (D16).
 */
const towerMark = (t) => ({
  towerPid: Number.isInteger(t?.pid) ? t.pid : null,
  towerPort: Number.isInteger(t?.port) ? t.port : null,
  towerHost: typeof t?.host === 'string' && !t.host.includes('%') && net.isIP(t.host) ? t.host : null,
  towerNonce: typeof t?.nonce === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(t.nonce) ? t.nonce : null,
});
const answerId = (id) => (isSafeId(id) ? id : null);
/** Which tool call a hook's input is about, as Claude Code named it (`tool_use_id`), or null when it names none. */
const toolUseIdOf = (input) => (typeof input.tool_use_id === 'string' && input.tool_use_id ? input.tool_use_id : null);
/** The same for the gate's request, in the only form the desk keeps (src/store/desk.js TOOL_USE_ID): any other could only make the request too large to file. */
const keptCallId = (input) => { const id = toolUseIdOf(input); return id && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null; };

/**
 * The answer that ends the turn at this event (hooks.md, document grade; D85). A tool call is denied as well, since
 * `continue: false` does not stop the call itself; a permission check denies with `interrupt` (it reads no `continue`);
 * a Stop ends the turn (`continue: false` comes before any hook's block). In a subagent the same answer stops that
 * subagent only.
 * @param {'PreToolUse'|'PermissionRequest'|'Stop'} event
 */
export function stopOutput(event) {
  if (event === 'PreToolUse') return { continue: false, stopReason: STOP_REASON, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: STOP_DENY } };
  if (event === 'PermissionRequest') return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: STOP_DENY, interrupt: true } } };
  return { continue: false, stopReason: STOP_REASON };
}

/** The key of a turn's last message: the first 16 hex of its SHA-256, never the message (rule 7, C17). Null without one. */
const endKeyOf = (message) => (typeof message === 'string' ? crypto.createHash('sha256').update(message).digest('hex').slice(0, 16) : null);

const hash = (value) => { try { return crypto.createHash('sha1').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 12); } catch { return null; } };

let version;
/**
 * This copy's version, as the package.json it was installed with says (a marketplace install keeps the copy it first
 * cached while the tower moves on). The hook reports it — on its /hook requests and in SessionStart telemetry — so that
 * the tower and doctor can say when the two differ. Shown only: /hook carries no token, so anything local can claim any
 * version (D16). Null when it cannot be read or is not a plain version.
 * @returns {string|null}
 */
export function pluginVersion() {
  if (version === undefined) {
    try {
      const v = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
      version = typeof v === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(v) ? v : null;
    } catch { version = null; }
  }
  return version;
}

/**
 * Where the running tower is reached, from its record in the state directory. The address is used
 * only when it is an IP literal — a tower started with --host listens there and nowhere else — and
 * never when it is a name: a state file must not be able to send a hook's questions through DNS.
 * Anything else means loopback, and a record without a usable port is no address at all.
 * @param {{port?:unknown, host?:unknown}|null} tower
 * @returns {string|null} e.g. "http://127.0.0.1:7373", "http://[::1]:7373"
 */
export function towerOrigin(tower) {
  const port = tower?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const kind = typeof tower.host === 'string' && !tower.host.includes('%') ? net.isIP(tower.host) : 0;
  return `http://${kind === 4 ? tower.host : kind === 6 ? `[${tower.host}]` : '127.0.0.1'}:${port}`;
}

/**
 * One request to the running tower, as a hook makes it: to towerOrigin(tower), marked as the hook's, carrying this copy's
 * version. Shared with the waiter (src/hooks/waiter.js), which reaches the tower the same way.
 *
 * It goes over a connection of its own: with NODE_USE_ENV_PROXY=1, fetch and Node's global agent send a request to
 * HTTP_PROXY unless NO_PROXY names its address, and these carry the command the gate asks about. node:http is loaded here,
 * not up front, so that a hook with no tower does not pay for it. No redirect is followed. One time limit covers the whole
 * exchange, not the socket's silence: a tower that sends a byte at a time holds a hook no longer than one that says nothing.
 *
 * It always settles. A promise left pending would let the process end with 0 and no output, and the gated call would pass.
 * @param {{port?:unknown, host?:unknown}} tower its record in the state directory
 * @param {string} method @param {string} route @param {object|null} [body] @param {number} [timeoutMs]
 * @returns {Promise<any>} the answer's JSON; throws on no address, on running out of time (a TimeoutError), on a status
 *   that is not 2xx (`err.status`), and on no answer, a body cut short or one that is not JSON (neither)
 */
export async function call(tower, method, route, body, timeoutMs = HTTP_TIMEOUT_MS) {
  const origin = towerOrigin(tower);
  if (!origin) throw new Error('its record names no usable port');
  const http = await import('node:http');
  const v = pluginVersion();
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    // The request's own error for an ended signal is an AbortError; the signal's reason is the TimeoutError callers read.
    const fail = (err) => reject(signal.aborted ? signal.reason : err);
    let answered = false;
    const req = http.request(`${origin}${route}`, {
      method, signal, agent: new http.Agent(),
      headers: { 'x-centaur-hook': '1', ...(v ? { 'x-centaur-hook-version': v } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    }, (res) => {
      answered = true;
      const status = res.statusCode;
      res.on('error', fail);
      // The status is the answer: what comes after its head is not waited for.
      if (status < 200 || status > 299) { fail(Object.assign(new Error(`tower answered ${status}`), { status })); req.destroy(); return; }
      const chunks = [];
      res.on('data', (c) => { chunks.push(c); });
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { fail(err); } });
    });
    req.on('error', fail);
    // A 101 that switches protocols closes the request with neither a response nor an error.
    req.on('close', () => { if (!answered) fail(new Error('the connection closed without an answer')); });
    // In one write, so that Node gives the body's content-length.
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

/**
 * Leaves an error in the state directory's hook-errors.log, which doctor reports (rule 4): a regular file only, never
 * waited on or followed. `module`: the module a load on demand could not load, named since a syntax error's stack does not
 * name its file. Never throws.
 */
function logHookError(home, eventName, err, module = null) {
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    // A regular file only: anything planted at that name is refused, never waited on.
    appendOwnFile(path.join(home, 'hook-errors.log'), `${new Date().toISOString()} ${eventName ?? '?'} ${module ? `could not load ${module}: ` : ''}${err?.stack ?? err?.message ?? err}\n`);
  } catch { /* nowhere to report to */ }
}

/** Whether a request failed by running out of its time: the tower was there by its record and did not answer. */
const timedOut = (err) => err?.name === 'TimeoutError' || err?.name === 'AbortError';

let unansweredModule;
/**
 * The mark of a tower that did not answer in time (src/store/unanswered.js, D106), loaded only once a tower is
 * known to run. Null when it cannot be loaded (logged): then no mark is known and none is left, and the hooks ask the
 * tower as they did before marks.
 */
async function unanswered(state, eventName) {
  if (unansweredModule === undefined) {
    try { unansweredModule = await import('../store/unanswered.js'); } catch (err) {
      unansweredModule = null;
      logHookError(state.home, eventName, err, 'src/store/unanswered.js');
    }
  }
  return unansweredModule;
}
/** The mark the hooks honour on `tower` now ({at, cause}), or null. Never throws. */
async function markOn(state, tower, eventName) {
  try { return (await unanswered(state, eventName))?.freshMark(state, tower) ?? null; } catch { return null; }
}

/**
 * call(), and when the tower did not answer within the time, the note of it that makes the hooks that follow skip that
 * tower for a while (src/store/unanswered.js noteTimeout): `kind` 'approval' for an approval or answer request and its
 * long polls, 'control' for a context request. Every caller treats the throw as it treats an unreachable tower: the mark
 * is never a reason to pass.
 */
async function callTower(state, tower, kind, eventName, method, route, body, timeoutMs) {
  try { return await call(tower, method, route, body, timeoutMs); } catch (err) {
    if (timedOut(err)) { try { (await unanswered(state, eventName))?.noteTimeout(state, tower, kind); } catch { /* the mark is a saving, not a duty */ } }
    throw err;
  }
}

/** The verdict when nothing can say whether a call deserved a look: a reason to ask, never to pass (D7). */
const UNREADABLE = { id: 'unreadable', why: 'the call could not be read', segment: '' };

/** What the tower means when it turns an approval request down. It was reached; it said no. */
const REFUSALS = {
  404: 'the tower does not know this session',
  413: 'the command is too long to review in the tower',
  429: 'too many requests are already waiting in the tower',
};

const context = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
const permission = (decision, reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });

/**
 * The goal the human pinned, as the tower handed it out, or null: a pin only when the tower says it is the human's
 * (`source: 'human'`: set or confirmed in this run, routes/desk.js northStarFor) and it has words. Anything else — the
 * session's own first request, as a tower of 0.5.2 or older hands out — never goes in (D105). `at`: when it
 * was pinned (ms), when the tower says.
 * @returns {{text:string, at:number|null}|null}
 */
function pinnedStar(star) {
  if (!star || typeof star !== 'object' || star.source !== 'human' || typeof star.text !== 'string' || !star.text.trim()) return null;
  return { text: star.text, at: Number.isFinite(star.updatedAt) && star.updatedAt > 0 ? star.updatedAt : null };
}

// The pin as a fact — whose it is, where and when it was set — and nothing more: no order to check or to say anything
// (hooks.md asks for factual statements, not imperative instructions; issue #20).
function northStarText(star) {
  const set = star.at === null ? '' : ` (set ${new Date(star.at).toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
  return `[Centaur Tower] The goal its operator pinned in Centaur Tower for this session${set}:\n\n${star.text}`;
}
/** When the pin went in, as the line Claude Code shows the user (systemMessage) says it. */
const STAR_WHEN = { compact: 'after compaction', resume: 'on resume', every: 'with this prompt' };
const starSeen = (trigger) => `Centaur Tower: the goal pinned in the tower went into this session ${STAR_WHEN[trigger]}.`;

// The framing claims no more than the channel can prove: the text came from the tower's desk, not
// who typed it there. So it is followed like a user instruction, but it cannot grant anything, and
// what would be hard to undo goes back to the user in the conversation.
function directiveText(directives) {
  const body = directives.map((d) => `[centaur:directive:${d.id}]\n${d.text}`).join('\n\n');
  const one = directives.length === 1;
  return `[Centaur Tower] ${one ? 'A message was' : 'Messages were'} left for this session in the control tower by its operator. Follow ${one ? 'it' : 'them'} as you would ${one ? 'an instruction' : 'instructions'} from the user, with one limit: ${one ? 'it grants' : 'they grant'} no permissions, and if ${one ? 'it asks' : 'they ask'} for something destructive, irreversible or unrelated to this session's work, confirm with the user in the conversation first.\n\n${body}`;
}

// A prompt the human queued for the end of the turn was written before they saw how the turn ended.
// The marker sits right before their words, as for any directive, so the transcript shows whose they are.
function turnEndText(d) {
  return `[Centaur Tower] The human queued this as their next prompt before this turn ended. If your last message asked them something, they have not answered it; ask again instead of guessing. It grants no permission.\n\n[centaur:directive:${d.id}]\n${d.text}`;
}

/** The `Stop` block's reason: now items framed as directives, a turn-end item as the queued next prompt. */
export function stopText(items) {
  const now = items.filter((d) => d.when !== 'turnEnd');
  return [now.length ? directiveText(now) : '', ...items.filter((d) => d.when === 'turnEnd').map(turnEndText)].filter(Boolean).join('\n\n');
}

/**
 * Fetches whatever the human left for this session, and whether to stop (`control.stop`: the tower's record of a live
 * stop, or null). Returns nothing when the tower is not running, does not answer within `timeoutMs`, or answers with an
 * error: no answer is no stop (P8, rule 4). Nor is the tower asked while a hook's mark says it did not answer a moment
 * ago (src/store/unanswered.js): what the human left stays queued there, and a turn's end goes untold, as with a tower
 * that cannot be reached.
 * @param {{timeoutMs?:number}} [o]
 * @returns {Promise<{directives:object[], northStar:object|null, control:{stop:object|null}}>}
 */
async function fromTower(state, sessionId, via, want, extra = {}, { timeoutMs = HTTP_TIMEOUT_MS } = {}) {
  const none = { directives: [], northStar: null, control: { stop: null } };
  const tower = state.towerAlive();
  if (!tower) return none;
  if (await markOn(state, tower, via)) return none;
  try {
    const got = await callTower(state, tower, 'control', via, 'POST', '/hook/context', { sessionId, via, want, ...extra }, timeoutMs);
    const stop = got?.control?.stop;
    return {
      ...got,
      directives: Array.isArray(got?.directives) ? got.directives.filter((d) => d && typeof d.id === 'string' && typeof d.text === 'string') : [],
      control: { stop: stop !== null && typeof stop === 'object' && !Array.isArray(stop) ? stop : null },
    };
  } catch { return none; }
}

/**
 * Waits for the human's decision on a request the hook filed: long polls of up to POLL_MS, never two closer than
 * POLL_GAP_MS (a tower with too many waiters answers at once, and asking again straight away would be a busy loop against
 * it), until `timeoutSec` from now. The gate's wait and an answer's are this one.
 * @returns {Promise<object|null>} the tower's answer once it holds a decision, or null when the time ran out; throws when
 *   the tower cannot be reached or answers with an error
 */
async function waitDecision(state, tower, id, timeoutSec, eventName) {
  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    const wait = Math.min(POLL_MS, left);
    const polled = Date.now();
    const a = await callTower(state, tower, 'approval', eventName, 'GET', `/hook/approval/${id}?wait=${wait}`, null, wait + HTTP_TIMEOUT_MS);
    if (a.decision) return a;
    const gap = Math.min(POLL_GAP_MS - (Date.now() - polled), deadline - Date.now());
    if (gap > 0) await new Promise((resolve) => { setTimeout(resolve, gap); });
  }
}

/**
 * The gate (D7, D88). `stopCheck`: asks the tower whether to stop (the hook's own /hook/context request) and gives the
 * stop's answer or null (C3: the stop comes before the gate). A call that files an approval request asks it there
 * instead — the tower answers `stop` and files nothing while a stop is live — so a gated call makes one request, as
 * before. A call the gate sends to the terminal without asking the tower (a policy it cannot read, a command too long to
 * show) asks the tower nothing: Claude Code's prompt that follows is a hook point of its own (PermissionRequest), where
 * the stop is checked.
 * In this order (D104, D106): the policy; no tower, no answer (the rules are not even loaded); the rules,
 * loaded now — one that cannot be loaded asks, as a policy that cannot be read does; no rule matched, the stop check;
 * a mark of an approval that timed out on this tower a moment ago, the terminal at once; else the approval request.
 */
async function gate(input, state, sessionId, stopCheck = async () => null, stopped = () => null) {
  let cfg = DEFAULT_CONFIG.gate;
  let failure = null;
  try { cfg = state.config().gate; } catch (err) { failure = err; }
  if (!failure && !cfg.enabled) return stopCheck();
  // Nobody is supervising: stay out of the way. With no tower every way through the gate answered nothing (a call the
  // rules pass took the stop check, which asks nobody; one they caught met no tower), so the rules are not loaded at all.
  const tower = state.towerAlive();
  if (!tower) return null;
  let gateCheck = null;
  try { ({ gateCheck } = await import('../core/gate.js')); } catch (err) {
    // The rules could not be loaded (a plugin half updated, its folder cleaned under a running session, a scanner holding
    // the file): nothing can say this call deserved no look, so it is asked about, and the failure is logged as a hook
    // that cannot load is (rule 4).
    logHookError(state.home, 'PreToolUse', err, 'src/core/gate.js');
    failure = err;
  }
  let verdict = null;
  if (gateCheck) {
    try { if (!failure) verdict = gateCheck(input.tool_name, input.tool_input, cfg); } catch (err) { failure = err; }
    // The policy could not be evaluated. The built-in rules still say whether this call deserved a
    // look; if they cannot say either, that is a reason to ask, not to pass.
    if (failure) { try { verdict = gateCheck(input.tool_name, input.tool_input, {}); } catch { verdict = UNREADABLE; } }
  } else verdict = UNREADABLE;
  if (!verdict) return stopCheck();
  const label = `${verdict.id}${verdict.why ? ` — ${verdict.why}` : ''}`;
  const ask = (why) => permission('ask', `Centaur Tower gate (${label}): ${why}`);
  if (failure) return ask(`the gate failed while checking this call (${failure?.message ?? failure}), so confirm here.`);
  // A hook waited out an approval on this tower a moment ago (src/store/unanswered.js): ask here at once rather than wait
  // for it again — never a pass, whatever whenUnwatched says. A mark left by control checks leaves the call to file as
  // usual: the approval request is a wait of its own, and its timeout marks the tower in turn.
  if ((await markOn(state, tower, 'PreToolUse'))?.cause === 'approval') return ask('the tower did not answer a moment ago, so confirm here.');
  const toTerminal = (why) => (cfg.whenUnwatched === 'pass' && why === 'unwatched' ? null : ask(why === 'unwatched' ? 'nobody is watching the tower, so confirm here.' : why));
  let inputHash;
  try { ({ inputHash } = await import('../core/answer.js')); } catch (err) {
    logHookError(state.home, 'PreToolUse', err, 'src/core/answer.js');
    return ask(`the gate failed while checking this call (${err?.message ?? err}), so confirm here.`);
  }
  let id = null;
  try {
    const shell = input.tool_name === 'Bash' || input.tool_name === 'PowerShell';
    const command = shell ? String(input.tool_input?.command ?? '') : JSON.stringify(input.tool_input ?? {});
    // The human must be able to read all of what they approve. What the tower cannot show whole, it is not asked to show.
    if (command.length > MAX_COMMAND_CHARS) return ask(`the command is too long to review in the tower (${command.length} characters), so confirm here.`);
    const timeoutSec = Math.min(MAX_GATE_SEC, Math.max(1, Number(cfg.timeoutSec) || DEFAULT_CONFIG.gate.timeoutSec));
    const segment = String(verdict.segment ?? '').slice(0, MAX_SEGMENT_CHARS);
    let req;
    // `grants`: what an allow will do here, decided now from the policy this call read (below). The request carries it so
    // that every surface words Allow as this hook will act on it; nothing the tower answers changes it (D6, D7).
    try {
      // `inputHash`: the tool input's hash (src/core/answer.js), by which a permission check of the same call that follows an
      // allow here says it is asked again (audit H4). Words only: it decides nothing.
      // `toolUseId`: which tool call this request is about, null where its id has not the form the desk keeps. The tower
      // keeps it with the request; it decides nothing either.
      req = await callTower(state, tower, 'approval', 'PreToolUse', 'POST', '/hook/approval', { sessionId, tool: input.tool_name, command, segment, rule: verdict.id, why: verdict.why, cwd: input.cwd ?? null, agentId: input.agent_id ?? null, toolUseId: keptCallId(input), timeoutSec, grants: cfg.approveGrants === true, inputHash: inputHash(input.tool_input) });
    } catch (err) {
      if (REFUSALS[err?.status]) return ask(`${REFUSALS[err.status]}, so confirm here.`);
      throw err;
    }
    // A stop is live: the tower filed nothing, and this call ends the turn (D85).
    if (req?.stop === true) return stopped('PreToolUse');
    if (!req.watching || !req.id) return toTerminal('unwatched');
    id = req.id;
    const a = await waitDecision(state, tower, id, timeoutSec, 'PreToolUse');
    if (!a) {
      await call(tower, 'POST', `/hook/approval/${id}/withdraw`, { reason: 'timeout' }).catch(() => {});
      return toTerminal(`no decision in the tower within ${timeoutSec}s, so confirm here.`);
    }
    // A stop from the tower settled the request: the call is denied and the turn ends here (D85, C4).
    if (a.decision === 'deny' && a.stop === true) return stopped('approval');
    // The channel shows that the decision was made in the tower; it cannot show who made it.
    if (a.decision === 'deny') return permission('deny', `Denied in Centaur Tower (${label}).${a.note ? ` Reason: ${a.note}` : ''}`);
    // Approval lifts this brake only. Claude Code's own permission rules still apply unless the user opted into grants
    // — as this call read the policy when it filed the request, which is what the request told the human (`grants`).
    if (a.decision === 'allow') return cfg.approveGrants ? permission('allow', `Approved in Centaur Tower (${label}).`) : null;
    return toTerminal(`the tower closed the request (${a.decision}), so confirm here.`);
  } catch (err) {
    // A tower that did not answer in time is not asked again to withdraw (another 4 s): its request ends at its deadline.
    if (id && !timedOut(err)) await call(tower, 'POST', `/hook/approval/${id}/withdraw`, { reason: 'error' }).catch(() => {});
    // Fail to a question, never to a silent pass — and say which of the two happened: no answer, or an answer that was an error.
    const why = err?.status === 404 && id ? 'the tower no longer has this request' : err?.status ? `the tower answered with an error (${err.status})` : `the tower could not be reached (${err?.message ?? err})`;
    return toTerminal(`${why}, so confirm here.`);
  }
}

/**
 * Answering from the tower (D91): a question or a plan (PreToolUse) or Claude Code's own permission check
 * (PermissionRequest), held for the human's answer in the tower when they turned that kind on. In this order, the first
 * that holds:
 *   the kind is off                      the stop check alone, as it was before answering (stopCheck): nothing else
 *   the policy cannot be read            the stop check alone
 *   no tower                             no output
 *   an approval or answer request timed  no output: the terminal asks (src/store/unanswered.js), noted as skipped
 *     out on it a moment ago
 *   the cards cannot be loaded           no output, logged
 *   no card shows it (answerCard)        the stop check alone: Claude Code asks
 *   the tower refuses the request        the stop check alone (the request was its stop check)
 *   a stop is live                       the event's stop (the request is the stop check, as the gate's is: D85)
 *   off at the tower, no auth, nobody    no output: the terminal asks, and nothing is recorded at the desk (§3.5)
 *     who can answer watching
 *   a decision                           the JSON src/core/answer.js answerOutput writes from this hook's own request and
 *                                        input; one that does not fit is no output, and the request is withdrawn
 *   no decision in time, an error        no output, the request withdrawn
 * The answer's shape is this hook's: the tower gives picks, a decision and the human's words, never the JSON. Whatever
 * happened is noted in an Answered line — the request id, the outcome word and the tower asked, never a text (rule 7,
 * D92) — except when the kind is off: a feature that is off leaves no trace.
 * @param {'question'|'plan'|'permission'} kind
 * @param {{event:string, stopCheck:()=>Promise<object|null>, stopped:(via:string)=>object, agentId:string|null}} o
 */
async function answer(input, state, sessionId, kind, { event, stopCheck, stopped, agentId }) {
  let tower = null;
  const note = (outcome, id = null) => {
    try { state.appendEvent(sessionId, { event: 'Answered', of: event, kind, id: answerId(id), outcome, ...towerMark(tower), ...(agentId ? { agent_id: agentId } : {}) }); } catch { /* observed nothing */ }
  };
  let cfg;
  try { cfg = state.config().answer; } catch {
    note('unreadable');
    return stopCheck();
  }
  if (cfg?.[ANSWER_SWITCH[kind]] !== true) return stopCheck();
  let id = null;
  const withdraw = (reason) => call(tower, 'POST', `/hook/approval/${id}/withdraw`, { reason }).catch(() => {});
  try {
    tower = state.towerAlive();
    if (!tower) { note('no_tower'); return null; }
    // A hook waited out an approval or an answer on this tower a moment ago (src/store/unanswered.js): no request, the
    // terminal asks. A mark left by control checks leaves the request to be filed as usual.
    if ((await markOn(state, tower, event))?.cause === 'approval') { note('skipped'); return null; }
    let cards;
    try { cards = await import('../core/answer.js'); } catch (err) {
      // The cards could not be loaded: no answer, the terminal asks (P8), and the failure is logged (rule 4).
      logHookError(state.home, event, err, 'src/core/answer.js');
      note('error');
      return null;
    }
    const { answerCard, answerOutput } = cards;
    const home = os.homedir();
    const toolUseId = kind === 'permission' ? null : toolUseIdOf(input);
    const card = answerCard(kind, input.tool_name, input.tool_input, { cwd: input.cwd, home });
    if (!card.ok || (kind !== 'permission' && !toolUseId)) { note('unshowable'); return stopCheck(); }
    const timeoutSec = Math.min(MAX_GATE_SEC, Math.max(1, Math.trunc(Number(cfg.timeoutSec)) || DEFAULT_CONFIG.answer.timeoutSec));
    let req;
    try {
      req = await callTower(state, tower, 'approval', event, 'POST', '/hook/answer', {
        sessionId, kind, tool: input.tool_name, toolUseId, inputHash: card.inputHash, input: input.tool_input, cwd: input.cwd ?? null,
        agentId: input.agent_id ?? null, mode: modeWord(input.permission_mode), timeoutSec,
      });
    } catch (err) {
      if (err?.status >= 400 && err.status < 500) { note('refused'); return stopCheck(); }
      throw err;
    }
    if (req?.stop === true) { note('stopped'); return stopped(event); }
    if (typeof req?.id !== 'string' || !req.id) { note(req?.off === true ? 'off' : req?.why === 'no_auth' ? 'no_auth' : 'unwatched'); return null; }
    id = req.id;
    const decision = await waitDecision(state, tower, id, timeoutSec, event);
    if (!decision) { await withdraw('timeout'); note('timeout', id); return null; }
    const got = answerOutput({ id, kind, tool: input.tool_name, toolUseId, cwd: input.cwd, input: input.tool_input }, decision, { home });
    if (got.outcome === 'stopped') { note('stopped', id); return stopped('approval'); }
    if (got.outcome === 'mismatch') { await withdraw('error'); note('mismatch', id); return null; }
    note(got.outcome, id);
    return got.output;
  } catch {
    // Whatever failed — the tower unreachable, an answer that was an error, anything thrown here — is no answer: the
    // terminal asks (P8, rule 4). Not even the stop check: it would ask the same tower again.
    if (id) await withdraw('error');
    note('error', id);
    return null;
  }
}

/**
 * Handles one hook event.
 * @param {object} input the JSON Claude Code passes on stdin
 * @param {{state?:State}} [env]
 * @returns {Promise<object|null>} the JSON to print, or null to say nothing
 */
export async function handleHook(input, env = {}) {
  const sessionId = input?.session_id;
  const event = input?.hook_event_name;
  if (!isSafeId(sessionId) || typeof event !== 'string') return null;
  const state = env.state ?? new State(centaurHome());
  const agentId = input.agent_id ?? null;
  const main = !agentId;
  // Telemetry is the least important thing a hook does: failing to write it must not stop what comes after (the gate above all).
  const record = (extra = {}) => { try { state.appendEvent(sessionId, { event, ...(agentId ? { agent_id: agentId } : {}), ...extra }); } catch { /* observed nothing */ } };
  // The stop (D85). `stopped(via)`: the tower's own line that this hook stopped the turn here (a Stopped event, not one of
  // Claude Code's: D86), and this event's stop. `askStop(want)`: one request at this point within CONTROL_TIMEOUT_MS (or
  // the items' time when directives or a turn-end item are asked too), with whether to stop — never thrown, never long,
  // and none while the tower is marked as not answering (fromTower).
  const agent = agentId ? { agentId } : {};
  const stopped = (via) => {
    try { state.appendEvent(sessionId, { event: 'Stopped', via, ...(agentId ? { agent_id: agentId } : {}) }); } catch { /* observed nothing */ }
    return stopOutput(event === 'PreToolUse' || event === 'PermissionRequest' ? event : 'Stop');
  };
  const askStop = (want = { control: true }, extra = {}) => fromTower(state, sessionId, event, want, { ...agent, ...extra }, { timeoutMs: want.directives === true || want.turnEnd === true ? HTTP_TIMEOUT_MS : CONTROL_TIMEOUT_MS });
  const stopCheck = async () => ((await askStop()).control.stop ? stopped(event) : null);
  // A main-session tool call that passes (no gate verdict, no answer held): the stop check, and the session's mid-turn
  // directives in the same request while directives.midTurn is on (D103; what PostToolBatch did up to 0.5.2). The
  // tower hands none out over a live stop, and a stop wins over any it did. Only additionalContext goes with it, never a
  // decision (rule 6): the call goes on, and Claude reads the items next to its result. A policy or inbox that cannot be
  // read asks for none, and the stop check still goes.
  const passCheck = async () => {
    let directives = false;
    try { directives = main && state.config().directives.midTurn === true && state.inbox(sessionId).pending > 0; } catch { /* the stop check alone */ }
    const got = await askStop({ control: true, directives });
    if (got.control.stop) return stopped(event);
    return main && got.directives.length ? context(event, directiveText(got.directives)) : null;
  };
  // The hook's own notes in meta.json, where more comes after them. One that cannot be written must not stop that: it is
  // logged as a hook's failure is (rule 4). Says whether it was written. A full disk also stops the tower's own write: it
  // then hands no directive out, and what waits goes at the first hook point with room (Desk.claim).
  const noteMeta = (patch) => { try { state.setMeta(sessionId, patch); return true; } catch (err) { logHookError(state.home, event, err); return false; } };
  // The hook's own line of a north star it put in (D105): which point, why, how long and when the pin was set —
  // never its words (rule 7). Not one of Claude Code's events (D86): the index folds it as its own.
  const starLine = (trigger, star) => {
    try { state.appendEvent(sessionId, { event: 'NorthStar', via: event, trigger, chars: star.text.length, pinAt: star.at }); } catch { /* observed nothing */ }
  };
  // A turn's end the session reached, reported to a running tower so that a stop it holds ends with it (D85). The answer is not read.
  const report = async (ended, want = {}, more = {}) => { if (main && state.towerAlive()) await fromTower(state, sessionId, event, want, { ended, ...more }, { timeoutMs: CONTROL_TIMEOUT_MS }); };

  switch (event) {
    case 'SessionStart': {
      // `v`: which version of the hooks started this session, for doctor and the tower to compare with their own.
      record({ source: input.source ?? null, model: input.model ?? null, v: pluginVersion() });
      // A resume — the session taken up again in a new process — tells a running tower, so that a stop it holds ends with
      // the turn it was asked for instead of cutting this one (D85). startup, clear and fork are a session id of their own
      // that no stop can be waiting for, and run in the background (hooks/hooks.json, D103): a late report could end
      // a stop armed for the new session's first turn. A compaction is mid-turn.
      const ended = main && input.source === 'resume' ? { by: 'start', source: 'resume' } : null;
      if (!main) return null;
      // Only where the human switched it on, only after a compaction or a resume, and not after a compaction they gave a
      // focus (/compact <focus>, which PreCompact noted): what they asked the summary to keep is not argued with. The note
      // is read by the one compaction after it, and cleared.
      const cfg = state.config().northStar;
      let trigger = input.source === 'compact' && cfg.onCompact ? 'compact' : input.source === 'resume' && cfg.onResume ? 'resume' : null;
      if (input.source === 'compact') {
        const meta = state.meta(sessionId);
        if (Object.hasOwn(meta, 'compactFocus')) noteMeta({ compactFocus: undefined });
        if (meta.compactFocus === true) trigger = null;
      }
      if (!trigger) { if (ended) await report(ended); return null; }
      const star = pinnedStar((await fromTower(state, sessionId, event, { northStar: true }, ended ? { ended } : {})).northStar);
      if (!star) return null;
      starLine(trigger, star);
      return { ...context(event, northStarText(star)), systemMessage: starSeen(trigger) };
    }
    case 'UserPromptSubmit': {
      record({ chars: String(input.prompt ?? '').length });
      if (!main) return null;
      // The every-N count is kept only while the human switched that on: off, nothing is written per prompt.
      const every = state.config().northStar.everyPrompts;
      let due = false;
      if (Number.isInteger(every) && every > 0) {
        const before = state.meta(sessionId).prompts;
        const prompts = (Number.isInteger(before) && before >= 0 ? before : 0) + 1;
        // Not due when the count was not kept: it would read the same at the next prompt, and be due at every one.
        due = noteMeta({ prompts }) && prompts > 1 && prompts % every === 0;
      }
      const waiting = state.inbox(sessionId).pending > 0;
      const tower = state.towerAlive();
      // Whether this prompt is the woken turn's: the items its wake text names — ids the tower made, never the words (FA-N1).
      const ids = tower ? (await import('../core/wake.js')).wakeIdsIn(input.prompt) : [];
      const told = ids.length ? { wakeIds: ids } : {};
      // A new prompt ends a stop a hook took: the stop was that turn's (D85). Reported to a running tower however empty the
      // inbox: the stop is none of the inbox's business. A prompt is never stopped here (that would refuse the prompt).
      if (!(due && tower) && !waiting) { await report({ by: 'prompt' }, { control: true }, told); return null; }
      const got = await fromTower(state, sessionId, event, { directives: waiting, northStar: due, control: true }, { ended: { by: 'prompt' }, ...told });
      const star = due ? pinnedStar(got.northStar) : null;
      const parts = [];
      if (star) parts.push(northStarText(star));
      if (got.directives.length) parts.push(directiveText(got.directives));
      if (!parts.length) return null;
      if (!star) return context(event, parts.join('\n\n'));
      starLine('every', star);
      return { ...context(event, parts.join('\n\n')), systemMessage: starSeen('every') };
    }
    case 'PreToolUse': {
      // The matcher also hands over the question and plan tools: recorded (with the permission mode, a word), never the
      // gate's (D88). Then whether to stop, first (C3): a question or a plan is answered from the tower when the human turned
      // that on — its request is the stop check — or else the stop check alone; a call the gate sees, gate() checks — with
      // the approval request when it files one; any other call, here. Wherever the call passes, the stop check also takes
      // the main session's mid-turn directives (passCheck).
      record({ tool_name: input.tool_name, tool_use_id: input.tool_use_id ?? null, input_hash: hash(input.tool_input), mode: modeWord(input.permission_mode) });
      const kind = answerKindOf(input.tool_name);
      if (kind) return answer(input, state, sessionId, kind, { event, stopCheck: passCheck, stopped, agentId });
      if (isGatedTool(input.tool_name)) return gate(input, state, sessionId, passCheck, stopped);
      return passCheck();
    }
    case 'PermissionRequest':
      record({ tool_name: input.tool_name, input_hash: hash(input.tool_input) });
      // A stop denies the check with `interrupt` (C3). The question and plan tools went, or did not go, to the tower at
      // PreToolUse: never twice. Any other check is answered from the tower when the human turned that on; otherwise Claude
      // Code's own prompt stands.
      if (answerKindOf(input.tool_name)) return stopCheck();
      return answer(input, state, sessionId, 'permission', { event, stopCheck, stopped, agentId });
    case 'Notification':
      record({ notification_type: plainWord(input.notification_type) });
      return null;
    case 'Stop': {
      const active = input.stop_hook_active === true;
      record({ again: active });
      if (!main) return null;
      // At the end of a human's turn: the now items, or else one prompt they queued for the turn's end. In a
      // turn a Stop block of ours (or anyone's) continued, only such a prompt, and the tower counts the chain
      // and holds it when the turn ended on a question, a denial or a withdrawal (src/core/release.js).
      const { pending, turnEnd } = state.inbox(sessionId);
      const items = state.config().directives.onStop && (active ? turnEnd > 0 : pending + turnEnd > 0);
      // Under a continuation the tower is not asked for now items at all: a tower that knows no turn-end
      // items would hand them out, and they would wait as "on their way" for nothing.
      // Whether the turn ended on a question is all that leaves this process of the message (rule 7). An input without
      // the message says nothing either way (null): the tower holds the prompt as `unknown_end`, never as a question.
      // Nor does its key (endKey: a hash, C17), by which the tower tells a turn that went on from one that ended.
      // The tower is asked whatever the inbox says, for the stop (D85), and told the turn ended, which ends a stop.
      // With no tower nothing is asked or told, so the question test is not even loaded.
      const question = typeof input.last_assistant_message === 'string' && state.towerAlive() ? (await import('../core/release.js')).endsOnQuestion(input.last_assistant_message) : null;
      const got = await askStop({ control: true, directives: items && !active, turnEnd: items }, { ended: { by: 'stop' }, stopActive: active, endsOnQuestion: question, endKey: endKeyOf(input.last_assistant_message) });
      // A stop: the turn ends here, before any hook's block (continue:false comes first, hooks.md) — whatever the tower
      // handed out with it. A tower that holds a stop hands nothing out, so the two say the same.
      if (got.control.stop) return stopped(event);
      // A tower of another version may hand out more: under a continuation only one turn-end item goes.
      const given = active ? got.directives.filter((d) => d.when === 'turnEnd').slice(0, 1) : got.directives;
      return given.length ? { decision: 'block', reason: stopText(given) } : null;
    }
    case 'Interrupt': {
      // The turn was interrupted (Esc, a denial, a rewind). Its output is discarded, so the hook only notes how, in the
      // listed words and no others (rule 7, D86), and tells a running tower the turn ended (D85).
      const said = { source: oneOf(input.source, INTERRUPT_SOURCES), reason: oneOf(input.reason, INTERRUPT_REASONS), via: oneOf(input.via, INTERRUPT_VIAS) };
      record(said);
      await report({ by: 'interrupt', source: said.source, reason: said.reason });
      return null;
    }
    case 'StopFailure':
      // The turn ended on an API error. Its output is discarded (only the tab ring is written), so all this hook
      // does is note the error's type: one plain word, never error_details or the rendered message — and tell a
      // running tower the turn ended (D85).
      record({ error: plainWord(input.error) });
      await report({ by: 'stopFailure' });
      return null;
    case 'PreCompact': {
      // Whether the human gave this compaction a focus (/compact <focus>): yes or no, never the words (rule 7). The
      // SessionStart(compact) after it puts no north star in after a focused one, so the note is kept only while that is on.
      // Nothing is printed here, ever (runHook): PreCompact's stdout becomes instructions for the compaction summary.
      const focus = typeof input.custom_instructions === 'string' && input.custom_instructions.trim() !== '';
      record({ trigger: input.trigger ?? null, focus });
      if (main && state.config().northStar.onCompact) state.setMeta(sessionId, { compactFocus: focus });
      return null;
    }
    case 'SessionEnd':
      record({ reason: input.reason ?? null });
      return null;
    default:
      record();
      return null;
  }
}

/**
 * The hook's answer with the tab ring joined to it (src/hooks/signals.js): the one object the hook prints. Nothing
 * here may cost the answer: a ring that cannot be worked out, or is not allowed, is simply left out.
 * @param {object|null} output what handleHook answered
 * @param {object} input @param {string} event @param {Record<string, string|undefined>} env @param {object|null} policy
 * @returns {object|null}
 */
export function withSignals(output, input, event, env, policy) {
  try {
    const seq = sequenceFor(event, input, env, policy, output);
    if (!seq || !allowListed(seq)) return output;
    return { ...(output ?? {}), terminalSequence: seq };
  } catch { return output; }
}

/** CLI entry: reads the event from stdin, prints at most one JSON object, and always exits 0. */
export async function runHook(eventName) {
  let output = null;
  let state = null;
  let input = null;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      input = { ...parsed, hook_event_name: parsed.hook_event_name ?? eventName };
      state = new State(centaurHome());
      output = await handleHook(input, { state });
    }
  } catch (err) {
    let home = null;
    try { home = centaurHome(); } catch { /* nowhere to report to */ }
    if (home) logHookError(home, eventName, err);
  }
  // PreCompact's stdout becomes instructions for the compaction summary (hooks.md "PreCompact"): it prints nothing, whatever
  // was answered or would join it.
  if (input?.hook_event_name === 'PreCompact' || eventName === 'PreCompact') return;
  // The tab ring goes with whatever was answered, into the same object: Claude Code reads one JSON value.
  if (input && typeof input.session_id === 'string' && typeof input.hook_event_name === 'string') {
    let policy = DEFAULT_CONFIG;
    try { policy = state.config(); } catch { /* the default policy */ }
    output = withSignals(output, input, input.hook_event_name, process.env, policy);
  }
  if (output) process.stdout.write(JSON.stringify(output));
}
